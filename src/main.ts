// 舞台播放器主应用：初始化、阶段状态机（OPENING → PLAYING ⇄ INTERLUDE → ENDING）、
// 角色音乐协调、导入、持久化恢复、缓存管理与全局快捷键。
//
// 单路音频约束：
//   1. 节目播放只使用 ProgramPlayer 内的一个 <video>；
//   2. 角色音乐只使用 RoleAudioPlayer 内的一个 <audio>；
//   3. 进入 PLAYING 前先 await rolePlayer.fadeOutAndStop()；进入过场/结束前先 release() 节目播放器；
//   4. 试听复用角色音乐 <audio>，期间不允许节目正在发声。

import type { AppApi, OpeningAudioUi, WarmupUi } from './appTypes';
import {
  ROLE_CONFIG_KEY,
  ROLE_LABEL,
  ROLE_ORDER,
  TYPE_LABEL,
  createDefaultFlowConfig,
  createDefaultState,
  detectHtmlScreenKind,
  detectRoleFromPath,
  getRoleConfig,
  isMediaProgram,
  isScreenAssetProgram,
  normalizeFlowConfig,
  normalizePersistedState,
} from './constants';
import { applyConfigEntries, parseCacheSettings, parseConfigText, resolveConfigText } from './configFile';
import type { TextResolveContext } from './configFile';
import { parseFileNameSyntax } from './naming';
import type {
  CacheMode,
  FlowConfig,
  ImportProgress,
  PanelMode,
  PanelSection,
  PersistedState,
  PlayerSnapshot,
  Program,
  RoleName,
  RoleTrackConfig,
  Stage,
  SupportInfo,
} from './types';
import * as repo from './storage/repository';
import { assembleBlobFromChunks, sanitizeProgramInterludes } from './storage/repository';
import { detectSupport } from './importer/capability';
import { importItems, scanFolderFiles } from './importer/folderImporter';
import type { ImportInput, ImportResult } from './importer/folderImporter';
import { extractArchive } from './importer/archiveImporter';
import { ProgramPlayer } from './player/playerManager';
import type { PlayerCallbacks } from './player/playerManager';
import { RoleAudioPlayer } from './flow/roleAudio';
import { StageView } from './ui/stage';
import { ProgramList } from './ui/programList';
import { PanelManager } from './ui/panels';
import { confirmDialog, isModalOpen, openWebDialog, promptDialog, toast } from './ui/feedback';
import { byId } from './ui/dom';
import { clamp, errMessage, formatBytes, isTypingTarget } from './utils';

class StageApp implements AppApi {
  // 业务状态
  private programs: Program[] = [];
  private programMap = new Map<string, Program>();
  private supportMap = new Map<string, SupportInfo>();
  private orderedCache: Program[] | null = null;
  private config: FlowConfig = createDefaultFlowConfig();
  private stage: Stage = 'OPENING';
  private currentProgramId: string | null = null;
  /** 过场屏的「当前位置」：由上一个 / 下一个箭头选中，按「下一个」开始播放 */
  private interludeCursorId: string | null = null;
  /** 最近一次播放 / 结束的节目 id（供结束屏标题占位符使用） */
  private lastProgramId: string | null = null;
  private endingClosed = false;
  private audioOnly = false;
  private state: PersistedState = createDefaultState();

  /** 当前过场音乐来源节目（该节目配置了专属过场音乐时优先使用其候选曲目） */
  private interludeOwnerId: string | null = null;
  /** 所有被引用为节目专属过场音乐的隐藏曲目 id（用于从节目单排除） */
  private interludeMarkerIds = new Set<string>();

  // 暖场屏（位于开场屏之前）：顺序播放、倒计时
  private warmupSeqIndex = 0;
  private warmupPlaylistDone = false;
  private warmupCountdownDone = false;
  private warmupPausedByCountdown = false;
  private warmupCountdownTotal = 0;
  private warmupCountdownRemaining = 0;
  private warmupCountdownEndAt = 0;
  private warmupCountdownTimer: number | null = null;

  /** 当前阶段已选中的角色曲目（多候选时只在进入该阶段时随机一次，调音量等不换曲） */
  private rolePick: { role: RoleName; program: Program } | null = null;
  /** 各角色上一次随机到的曲目，尽量不连续重复 */
  private lastRolePickId: Partial<Record<RoleName, string>> = {};

  // 界面状态（悬浮窗的 收起 / 简化 / 详细 三种模式由 PanelManager 管理）
  private initialized = false;
  private clearing = false;
  private playToken = 0;
  private lastEscAt = 0;
  private lastSeekToastAt = 0;
  private endConfirming = false;

  // 组件
  private player!: ProgramPlayer;
  private rolePlayer!: RoleAudioPlayer;
  private stageView!: StageView;
  private programList!: ProgramList;
  private panels!: PanelManager;

  // DOM
  private folderInput!: HTMLInputElement;
  private archiveInput!: HTMLInputElement;
  private folderPickerSupported = true;
  private importOverlay!: HTMLElement;
  private importFileEl!: HTMLElement;
  private importCountEl!: HTMLElement;
  private importBytesEl!: HTMLElement;
  private importBarFill!: HTMLElement;
  private importCancelBtn!: HTMLButtonElement;

  // 导入与预览
  private importing = false;
  private importCancel = false;
  private previewRole: RoleName | null = null;

  // 覆盖层图片 / HTML 的 objectURL 缓存（按需加载，不使用时立刻撤销）
  private imageUrls = new Map<string, string>();
  private imageLoading = new Map<string, Promise<void>>();
  private htmlUrls = new Map<string, string>();
  private htmlLoading = new Map<string, Promise<void>>();
  private assetEpoch = 0;

  // 持久化
  private saveConfigTimer: number | null = null;
  private lastStateSaveAt = 0;
  private idSeq = 0;

  // 播放器回调（箭头函数，始终指向当前 App 实例）
  private readonly playerCallbacks: PlayerCallbacks = {
    onState: () => this.handlePlayerState(),
    onTick: () => this.handlePlayerTick(),
    onEnded: (programId) => this.handleEnded(programId),
    onError: (message) => this.handlePlayerError(message),
    onNotice: (message) => this.toast(message, 'info'),
    onPlaybackStarted: () => { /* play 事件已由 onState 处理 */ },
  };

  // ================================================================ 初始化

  async init(): Promise<void> {
    this.cacheElements();

    this.player = new ProgramPlayer(
      byId<HTMLVideoElement>('program-media'),
      byId<HTMLImageElement>('program-image'),
      byId<HTMLIFrameElement>('program-frame'),
      this.playerCallbacks
    );
    this.rolePlayer = new RoleAudioPlayer({
      onBlockedChange: () => {
        if (this.initialized) {
          this.stageView.render();
          this.panels.updateChrome();
        }
      },
      onError: (message) => {
        this.toast(message, 'error', 6500);
      },
      onRoleEnded: (role) => this.handleRoleEnded(role),
    });
    this.stageView = new StageView(this);
    this.programList = new ProgramList(this, byId('program-list'), byId('program-count'), byId('program-summary'));
    this.panels = new PanelManager(
      this,
      byId('control-panel'),
      byId('panel-body'),
      byId('panel-close'),
      byId('panel-sections'),
      byId('panel-nav')
    );

    this.bindUi();
    await this.loadAndRestore();
  }

  private cacheElements(): void {
    this.folderInput = byId<HTMLInputElement>('folder-input');
    this.archiveInput = byId<HTMLInputElement>('archive-input');
    this.folderPickerSupported = typeof (this.folderInput as any).webkitdirectory !== 'undefined' || 'webkitdirectory' in this.folderInput;
    this.importOverlay = byId('import-overlay');
    this.importFileEl = byId('import-file');
    this.importCountEl = byId('import-count');
    this.importBytesEl = byId('import-bytes');
    this.importBarFill = byId('import-bar-fill');
    this.importCancelBtn = byId<HTMLButtonElement>('import-cancel');
  }

  private bindUi(): void {
    // 导入入口：引导页大按钮、节目单悬浮窗里的快捷导入；设置窗内的「导入」标签由 PanelManager 处理
    byId('btn-import-hero').addEventListener('click', () => this.triggerImport());
    byId('btn-import-quick').addEventListener('click', () => this.triggerImport());
    this.folderInput.addEventListener('change', () => {
      const files: File[] = [];
      const list = this.folderInput.files;
      if (list) {
        for (let i = 0; i < list.length; i++) {
          const f = list.item(i);
          if (f) files.push(f);
        }
      }
      // 清空 value 以便下次选择同一文件夹也能触发 change；File 对象仍保留 webkitRelativePath
      this.folderInput.value = '';
      void this.handleImportFiles(files);
    });
    this.archiveInput.addEventListener('change', () => {
      const list = this.archiveInput.files;
      const file = list && list.length ? list.item(0) : null;
      this.archiveInput.value = '';
      if (file) void this.handleImportArchive(file);
    });
    this.importCancelBtn.addEventListener('click', () => {
      this.importCancel = true;
      this.importCancelBtn.disabled = true;
      this.importCancelBtn.textContent = '正在取消…';
    });

    // 节目单底部的全屏显示 / 添加网页按钮（角落按钮已并入悬浮窗的简化 / 详细模式）
    byId('btn-fullscreen-side').addEventListener('click', () => this.toggleFullscreen());
    byId('btn-add-web').addEventListener('click', () => { void this.addWebProgram(); });

    // 首次用户交互：尝试解除浏览器自动播放限制
    window.addEventListener('pointerdown', this.onUserGesture, true);

    // 鼠标点击按钮后主动 blur，让空格快捷键回到「播放/暂停」而不是重复触发刚点击的按钮
    document.addEventListener('click', (ev) => {
      if (ev.detail > 0) {
        const target = ev.target instanceof Element ? ev.target : null;
        const btn = target ? target.closest('button') : null;
        if (btn && typeof (btn as HTMLElement).blur === 'function') {
          try { (btn as HTMLElement).blur(); } catch (err) { /* ignore */ }
        }
      }
    });

    document.addEventListener('keydown', this.handleKeyDown);

    // 全屏状态同步
    document.addEventListener('fullscreenchange', () => this.stageView.updateFullscreenLabels());
    document.addEventListener('webkitfullscreenchange', () => this.stageView.updateFullscreenLabels());

    // 页面隐藏/关闭前立即落盘
    window.addEventListener('pagehide', () => this.flushPersistence());
    window.addEventListener('beforeunload', () => this.flushPersistence());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.flushPersistence();
    });
  }

  private async loadAndRestore(): Promise<void> {
    let configDirty = false;
    let programsDirty = false;
    let loaded = false;
    try {
      const results = await Promise.all([
        repo.loadPrograms(),
        repo.loadMeta<FlowConfig>('flowConfig'),
        repo.loadMeta<PersistedState>('appState'),
      ]);
      this.programs = results[0];
      this.config = normalizeFlowConfig(results[1]);
      this.state = normalizePersistedState(results[2]);
      if (!results[1]) configDirty = true;
      if (repo.sanitizeFlowConfig(this.config, this.programs)) configDirty = true;
      if (sanitizeProgramInterludes(this.programs)) programsDirty = true;
      loaded = true;
    } catch (err) {
      console.error(err);
      this.programs = [];
      this.config = createDefaultFlowConfig();
      this.state = createDefaultState();
      toast('本地存储不可用，节目与设置将无法保存：' + errMessage(err), 'error', 7000);
    }

    this.sortPrograms();
    this.rebuildCaches();
    this.initialized = true;
    if (loaded && configDirty) {
      repo.saveMeta('flowConfig', this.config).catch(() => { /* 忽略持久化失败 */ });
    }
    if (loaded && programsDirty) {
      repo.putPrograms(this.programs).catch(() => { /* 忽略持久化失败 */ });
    }
    // 恢复悬浮窗上次的模式与位置（详细模式会挂载动态分区，之后 restoreStage 再按阶段调整）
    this.panels.restoreMode();
    this.restoreStage();
  }

  private restoreStage(): void {
    const saved = this.state;
    this.resetWarmupPlayback();
    this.interludeOwnerId = null;
    if (!this.programs.length) {
      this.stage = 'OPENING';
      this.currentProgramId = null;
      this.interludeCursorId = null;
      this.lastProgramId = null;
      this.endingClosed = false;
      this.audioOnly = false;
      this.rolePick = null;
      this.state = createDefaultState();
      this.renderAll();
      return;
    }

    // 开场 / 暖场阶段属于等待态，刷新后回到初始屏幕（暖场屏 → 开场屏）重新计时
    this.rolePick = null;
    let stage: Stage = saved.stage;
    if (stage === 'OPENING' || stage === 'WARMUP') stage = this.initialStage();
    const savedCurrent = saved.currentProgramId ? this.getProgram(saved.currentProgramId) || null : null;
    let current: Program | null = savedCurrent;
    if (stage === 'PLAYING' && (!current || !this.isPlayableProgram(current))) {
      // 上次正在播放的节目已不存在（或为外跳网页 / 角色音乐 / 屏幕素材），退回过场状态
      stage = 'INTERLUDE';
      current = null;
    }

    this.stage = stage;
    this.currentProgramId = stage === 'PLAYING' && current ? current.id : null;
    this.lastProgramId = current ? current.id : null;
    this.endingClosed = stage === 'ENDING' ? saved.endingClosed : false;
    this.audioOnly = !!saved.audioOnly;
    this.interludeCursorId = null;

    if (stage === 'PLAYING' && current) {
      // 先保存恢复点的进度，再启动播放；若被自动播放策略拦截，会停在原进度等待用户点击
      this.state = {
        stage: 'PLAYING',
        currentProgramId: current.id,
        currentTime: Math.max(0, saved.currentTime || 0),
        endingClosed: false,
        audioOnly: this.audioOnly,
        interludeOwnerId: null,
        pendingProgramId: null,
      };
      if (!this.clearing) repo.saveMeta('appState', this.state).catch(() => { /* ignore */ });
      this.renderAll();
      this.player.prepareLoading(current);
      void this.player.start(current, {
        startTime: saved.currentTime || 0,
        autoplay: true,
        audioOnly: current.type === 'video' ? this.audioOnly : false,
        useMSE: this.config.useMSE,
        outputId: this.config.audioOutputId,
        ffmpegFallback: this.config.ffmpegFallback,
      });
      return;
    }

    if (stage === 'INTERLUDE') {
      if (saved.interludeOwnerId && !this.getProgram(saved.interludeOwnerId)) this.interludeOwnerId = null;
      else this.interludeOwnerId = saved.interludeOwnerId || null;
      const savedPending = saved.pendingProgramId && this.isPlayableProgramId(saved.pendingProgramId)
        ? saved.pendingProgramId
        : null;
      this.interludeCursorId = savedPending;
      this.state = {
        stage: 'INTERLUDE', currentProgramId: null, currentTime: 0, endingClosed: false,
        audioOnly: this.audioOnly, interludeOwnerId: this.interludeOwnerId,
        pendingProgramId: this.interludeCursorId,
      };
      this.renderAll();
      this.persistStateNow();
      this.syncRoleForStage();
      return;
    }

    if (stage === 'ENDING') {
      this.state = {
        stage: 'ENDING', currentProgramId: null, currentTime: 0, endingClosed: this.endingClosed,
        audioOnly: this.audioOnly, interludeOwnerId: null, pendingProgramId: null,
      };
      this.renderAll();
      this.persistStateNow();
      this.syncOverlayAssets();
      this.syncRoleForStage();
      return;
    }

    // 暖场屏 / 开场屏
    this.stage = stage;
    this.currentProgramId = null;
    this.endingClosed = false;
    this.state = {
      stage, currentProgramId: null, currentTime: 0, endingClosed: false,
      audioOnly: this.audioOnly, interludeOwnerId: null, pendingProgramId: null,
    };
    if (stage === 'WARMUP') this.startWarmupCountdown();
    this.renderAll();
    this.persistStateNow({ currentTime: 0 });
    this.syncOverlayAssets();
    this.syncRoleForStage();
  }

  // ================================================================ AppApi：只读状态

  getPrograms(): Program[] {
    return this.programs;
  }

  getOrderedPrograms(): Program[] {
    if (this.orderedCache) return this.orderedCache;
    // this.programs 已按 order 升序；分组顺序由组内最小 order 决定，组内按 order 展开
    const groups = new Map<string, Program[]>();
    for (let i = 0; i < this.programs.length; i++) {
      const p = this.programs[i];
      const arr = groups.get(p.group);
      if (arr) arr.push(p);
      else groups.set(p.group, [p]);
    }
    const out: Program[] = [];
    groups.forEach((items) => {
      for (let i = 0; i < items.length; i++) out.push(items[i]);
    });
    this.orderedCache = out;
    return out;
  }

  getStagePrograms(): Program[] {
    const all = this.getOrderedPrograms();
    const out: Program[] = [];
    for (let i = 0; i < all.length; i++) {
      const p = all[i];
      // 角色音乐与自动识别的自定义屏幕 HTML（暖场屏 / 开场屏 / 过场屏 / 结束屏等）不是节目
      if (this.isRoleMusicProgram(p) || isScreenAssetProgram(p)) continue;
      out.push(p);
    }
    return out;
  }

  /** 角色音乐（路径识别为角色文件夹/文件名、被配置为任一角色曲目，或为节目专属过场隐藏曲目）不进节目单 */
  private isRoleMusicProgram(program: Program): boolean {
    if (!isMediaProgram(program)) return false;
    if (program.scopedRole === 'interlude' || this.interludeMarkerIds.has(program.id)) return true;
    if (detectRoleFromPath(program.relativePath)) return true;
    for (let i = 0; i < ROLE_ORDER.length; i++) {
      const track = getRoleConfig(this.config, ROLE_ORDER[i]);
      if (track.programIds.indexOf(program.id) !== -1) return true;
    }
    return false;
  }

  getProgram(id: string): Program | undefined {
    return this.programMap.get(id);
  }

  getConfig(): FlowConfig {
    return this.config;
  }

  getStage(): Stage {
    return this.stage;
  }

  hasPrograms(): boolean {
    return this.programs.length > 0;
  }

  getCurrentProgram(): Program | null {
    return this.currentProgramId ? this.programMap.get(this.currentProgramId) || null : null;
  }

  getCursorProgram(): Program | null {
    if (this.stage === 'PLAYING') return this.getCurrentProgram();
    if (this.stage === 'INTERLUDE' && this.interludeCursorId) {
      const p = this.getProgram(this.interludeCursorId);
      return p && this.isPlayableProgram(p) ? p : null;
    }
    return null;
  }

  /** 可用于上一曲 / 下一曲 / 自动连播 / 过场当前位置的节目（节目单普通节目，跳过「跳转新窗口」网页） */
  private getPlayablePrograms(): Program[] {
    const list = this.getStagePrograms();
    const out: Program[] = [];
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (!(p.type === 'web' && p.openMode === 'window')) out.push(p);
    }
    return out;
  }

  private isPlayableProgram(p: Program | null | undefined): boolean {
    if (!p) return false;
    if (p.type === 'web' && p.openMode === 'window') return false;
    if (isScreenAssetProgram(p) || this.isRoleMusicProgram(p)) return false;
    return true;
  }

  private isPlayableProgramId(id: string | null | undefined): boolean {
    return !!id && this.isPlayableProgram(this.getProgram(id));
  }

  private firstPlayableId(): string | null {
    const list = this.getPlayablePrograms();
    return list.length ? list[0].id : null;
  }

  /** 为屏幕标题 / 副标题占位符（%节目名% 等）提供当前上下文 */
  private buildTextContext(): TextResolveContext {
    const list = this.getPlayablePrograms();
    const total = list.length;
    let target: Program | null = null;
    if (this.stage === 'PLAYING') {
      target = this.getCurrentProgram();
    } else if (this.stage === 'INTERLUDE') {
      target = this.getCursorProgram()
        || (this.interludeOwnerId ? this.getProgram(this.interludeOwnerId) || null : null)
        || (this.lastProgramId ? this.getProgram(this.lastProgramId) || null : null);
    } else if (this.stage === 'OPENING' || this.stage === 'WARMUP') {
      target = list.length ? list[0] : null;
    } else if (this.stage === 'ENDING') {
      target = (this.lastProgramId ? this.getProgram(this.lastProgramId) || null : null)
        || (list.length ? list[list.length - 1] : null);
    }
    let idx = -1;
    if (target) {
      for (let i = 0; i < list.length; i++) {
        if (list[i].id === target.id) { idx = i; break; }
      }
    }
    const next = idx !== -1 && idx + 1 < list.length ? list[idx + 1] : null;
    const prev = idx > 0 ? list[idx - 1] : null;
    return {
      programName: target ? target.name : '',
      programIndex: idx !== -1 ? idx + 1 : null,
      programTotal: total,
      nextProgramName: next ? next.name : '',
      prevProgramName: prev ? prev.name : '',
      programTypeLabel: target ? TYPE_LABEL[target.type] : '',
    };
  }

  renderText(template: string): string {
    return resolveConfigText(template || '', this.buildTextContext());
  }

  isEndingClosed(): boolean {
    return this.endingClosed;
  }

  getSupport(program: Program): SupportInfo {
    const info = this.supportMap.get(program.id);
    if (info) return info;
    const computed = detectSupport(program);
    this.supportMap.set(program.id, computed);
    return computed;
  }

  getRoleLabels(programId: string): string[] {
    const labels: string[] = [];
    const p = this.getProgram(programId);
    if (p && p.scopedRole === 'interlude') labels.push('节目过场');
    if (this.config.warmupHtmlId === programId) labels.push('暖场屏');
    if (this.config.openingHtmlId === programId) labels.push('开场屏');
    if (this.config.interludeHtmlId === programId) labels.push('过场屏');
    if (this.config.endingHtmlId === programId) labels.push('结束屏');
    for (let i = 0; i < ROLE_ORDER.length; i++) {
      const role = ROLE_ORDER[i];
      const track = this.config[ROLE_CONFIG_KEY[role]];
      if (track.programIds.indexOf(programId) !== -1) labels.push(ROLE_LABEL[role]);
    }
    return labels;
  }

  getProgramInterludes(programId: string): Program[] {
    const owner = this.getProgram(programId);
    if (!owner || !Array.isArray(owner.interludeIds)) return [];
    const out: Program[] = [];
    for (let i = 0; i < owner.interludeIds.length; i++) {
      const p = this.getProgram(owner.interludeIds[i]);
      if (p && isMediaProgram(p) && out.indexOf(p) === -1) out.push(p);
    }
    return out;
  }

  getRoleProgram(role: RoleName): Program | null {
    // 优先返回当前阶段已选中的曲目；否则返回首个有效候选
    if (this.rolePick && this.rolePick.role === role) {
      const picked = this.getProgram(this.rolePick.program.id);
      if (picked && isMediaProgram(picked)) return picked;
    }
    const candidates = this.roleCandidates(role);
    return candidates.length ? candidates[0] : null;
  }

  getRolePool(role: RoleName): Program[] {
    return this.roleCandidates(role).slice();
  }

  /** 某角色当前可用的全部候选曲目（按配置顺序） */
  private roleCandidates(role: RoleName): Program[] {
    const track = getRoleConfig(this.config, role);
    const list: Program[] = [];
    for (let i = 0; i < track.programIds.length; i++) {
      const p = this.getProgram(track.programIds[i]);
      if (p && isMediaProgram(p)) list.push(p);
    }
    return list;
  }

  private hasRoleTrack(role: RoleName): boolean {
    return this.roleCandidates(role).length > 0;
  }

  canMoveProgram(id: string, dir: -1 | 1): boolean {
    const program = this.getProgram(id);
    if (!program) return false;
    const members = this.getStagePrograms().filter((p) => p.group === program.group);
    const idx = members.findIndex((p) => p.id === id);
    if (idx === -1) return false;
    const target = idx + dir;
    return target >= 0 && target < members.length;
  }

  getPanelMode(): PanelMode {
    return this.panels.getMode();
  }

  isPanelOpen(): boolean {
    return this.panels.isOpen();
  }

  getActiveRole(): RoleName | null {
    if (this.previewRole) return this.previewRole;
    return this.rolePlayer.getCurrentRole();
  }

  getOpeningAudioUi(): OpeningAudioUi {
    // 暖场屏已独立位于开场屏之前；开场屏只负责开场音乐（未配置时静音等待点击「开始晚会」）。
    const cfg = getRoleConfig(this.config, 'opening');
    return {
      hasTrack: this.stage === 'OPENING' && this.hasRoleTrack('opening'),
      hint: this.stage === 'OPENING' && this.rolePlayer.isBlockedFor('opening'),
      muted: this.rolePlayer.isMuted(),
      volume: cfg.volume,
      role: 'opening',
      roleLabel: ROLE_LABEL.opening,
      openingMusicActive: false,
      warmupActive: false,
    };
  }

  getWarmupUi(): WarmupUi {
    const cfg = getRoleConfig(this.config, 'warmup');
    const candidates = this.roleCandidates('warmup');
    const picked = this.rolePick && this.rolePick.role === 'warmup' ? this.rolePick.program : null;
    const hasTrack = this.stage === 'WARMUP' && candidates.length > 0;
    const blocked = this.stage === 'WARMUP' && this.rolePlayer.isBlockedFor('warmup');
    const paused = hasTrack && this.rolePlayer.isMediaPaused() && !blocked;
    return {
      hasTrack,
      hint: blocked && !this.warmupCountdownDone,
      muted: this.rolePlayer.isMuted(),
      volume: cfg.volume,
      roleLabel: ROLE_LABEL.warmup,
      countdownTotal: this.warmupCountdownTotal,
      countdownRemaining: this.warmupCountdownRemaining,
      countdownDone: this.warmupCountdownDone,
      musicPaused: paused && (this.warmupPausedByCountdown || this.warmupPlaylistDone),
      musicPlaying: hasTrack && this.rolePlayer.getCurrentRole() === 'warmup' && !paused && !blocked && !this.warmupPlaylistDone,
      trackCount: candidates.length,
      playlistDone: this.warmupPlaylistDone,
      currentName: picked ? picked.name : '',
    };
  }

  isEndingAudioHintVisible(): boolean {
    return this.stage === 'ENDING' && !this.endingClosed && this.rolePlayer.isBlockedFor('ending');
  }

  getImageUrlFor(id: string | null): string | null {
    if (!id) return null;
    return this.imageUrls.get(id) || null;
  }

  getOpeningHtmlUrl(): string | null {
    const id = this.config.openingHtmlId;
    if (!id) return null;
    return this.htmlUrls.get(id) || null;
  }

  getWarmupHtmlUrl(): string | null {
    const id = this.config.warmupHtmlId;
    if (!id) return null;
    return this.htmlUrls.get(id) || null;
  }

  getEndingHtmlUrl(): string | null {
    const id = this.config.endingHtmlId;
    if (!id) return null;
    return this.htmlUrls.get(id) || null;
  }

  getInterludeHtmlUrl(): string | null {
    const id = this.config.interludeHtmlId;
    if (!id) return null;
    return this.htmlUrls.get(id) || null;
  }

  getPreviewRole(): RoleName | null {
    return this.previewRole;
  }

  getSnapshot(): PlayerSnapshot {
    const snap = this.player.getSnapshot();
    if (this.stage === 'WARMUP') {
      // 暖场屏视作节目 0：不可再往前，下一个进入开场屏
      snap.hasPrev = false;
      snap.hasNext = this.programs.length > 0;
    } else if (this.stage === 'OPENING') {
      // 开场屏同样视作节目 0：上一个回暖场屏（若启用），下一个开始晚会
      snap.hasPrev = this.hasWarmupScreen();
      snap.hasNext = this.programs.length > 0;
    } else if (this.stage === 'PLAYING' && this.currentProgramId) {
      // 第一个节目的上一个目标是开场屏（节目 0），因此始终可回退
      const list = this.getPlayablePrograms();
      const idx = list.findIndex((p) => p.id === this.currentProgramId);
      snap.hasPrev = idx >= 0;
      snap.hasNext = idx >= 0 && idx < list.length - 1;
    } else if (this.stage === 'INTERLUDE') {
      const cursor = this.getCursorProgram();
      if (cursor) {
        snap.hasPrev = true;
        snap.hasNext = true;
      }
    }
    return snap;
  }

  // ================================================================ AppApi：阶段与播放控制

  /** 触发导入：folder = 选择文件夹（默认，不支持时自动回退压缩包）；archive = 选择压缩包 */
  triggerImport(source: 'folder' | 'archive' = 'folder'): void {
    if (this.importing) return;
    const useArchive = source === 'archive' || !this.folderPickerSupported;
    if (source === 'folder' && !this.folderPickerSupported) {
      this.toast('当前浏览器不支持选择文件夹，已改为选择压缩包导入（支持 .zip / .tar / .tar.gz / .tgz）。', 'info', 5200);
    }
    try {
      if (useArchive) this.archiveInput.click();
      else this.folderInput.click();
    } catch (err) {
      this.toast((useArchive ? '无法打开压缩包选择框：' : '无法打开文件夹选择框：') + errMessage(err), 'error');
    }
  }

  isFolderImportSupported(): boolean {
    return this.folderPickerSupported;
  }

  /** 错误界面手动触发：让 ffmpeg.wasm 解析当前视频 */
  retryWithFFmpeg(): void {
    if (this.stage !== 'PLAYING') return;
    const program = this.getCurrentProgram();
    if (!program || program.type !== 'video') return;
    this.player.retryWithFFmpeg();
  }

  /** 暖场屏 → 开场屏（淡出暖场音乐，开始开场音乐） */
  enterOpeningScreen(): void {
    if (this.stage !== 'WARMUP' || !this.programs.length) return;
    if (this.previewRole) this.abortPreview();
    this.resetWarmupPlayback();
    this.rolePick = null;
    this.stage = 'OPENING';
    this.currentProgramId = null;
    this.interludeCursorId = null;
    this.endingClosed = false;
    this.interludeOwnerId = null;
    this.lastEscAt = 0;
    this.persistStateNow({ currentTime: 0 });
    this.renderAll();
    this.syncRoleForStage();
  }

  /** 开场屏 → 暖场屏（节目 0 之间的回退：重新开始暖场音乐与倒计时） */
  private enterWarmupScreen(): void {
    if (this.stage !== 'OPENING' || !this.hasWarmupScreen()) return;
    if (this.previewRole) this.abortPreview();
    this.playToken++;
    this.player.release();
    this.resetWarmupPlayback();
    this.rolePick = null;
    this.stage = 'WARMUP';
    this.currentProgramId = null;
    this.interludeCursorId = null;
    this.endingClosed = false;
    this.interludeOwnerId = null;
    this.lastEscAt = 0;
    this.startWarmupCountdown();
    this.persistStateNow({ currentTime: 0 });
    this.renderAll();
    this.syncRoleForStage();
  }

  /** 从节目 / 过场回退到开场屏（开场屏视作节目 0，不占用节目序号） */
  private enterOpeningFromNav(): void {
    if (this.stage !== 'INTERLUDE' && this.stage !== 'PLAYING') return;
    if (this.previewRole) this.abortPreview();
    this.playToken++;
    this.stage = 'OPENING';
    this.currentProgramId = null;
    this.interludeOwnerId = null;
    this.interludeCursorId = null;
    this.endingClosed = false;
    this.rolePick = null;
    this.lastEscAt = 0;
    this.resetWarmupPlayback();
    this.player.release();
    this.persistStateNow({ currentTime: 0 });
    this.renderAll();
    this.syncRoleForStage();
  }

  /** 暖场倒计时结束暂停音乐后，用户手动继续播放 */
  resumeWarmupMusic(): void {
    if (this.stage !== 'WARMUP' || !this.hasRoleTrack('warmup')) return;
    if (!this.warmupPausedByCountdown && !this.warmupPlaylistDone) return;
    if (this.warmupPlaylistDone) {
      this.resetWarmupSequence();
      this.warmupSeqIndex = 0;
    }
    this.warmupPausedByCountdown = false;
    if (this.rolePlayer.isMediaPaused()) {
      void this.rolePlayer.resumeCurrent().then((ok) => {
        if (!ok && this.stage === 'WARMUP') {
          // 音源不可用或被释放时重新加载当前暖场曲目
          this.rolePick = null;
          this.syncRoleForStage();
        }
        if (this.initialized) {
          this.stageView.render();
          this.panels.updateChrome();
        }
      });
    } else {
      this.rolePick = null;
      this.syncRoleForStage();
    }
    this.stageView.render();
    this.panels.updateChrome();
  }

  startShow(): void {
    if (this.stage !== 'OPENING' || !this.programs.length) return;
    this.rolePick = null;
    // 第一个节目带 (n) 标记时，开始晚会后直接进入该节目（不经过场）
    const first = this.getPlayablePrograms()[0] || null;
    if (first && first.noInterlude) {
      this.lastEscAt = 0;
      void this.playProgram(first.id);
      return;
    }
    this.playToken++;
    this.stage = 'INTERLUDE';
    this.currentProgramId = null;
    this.endingClosed = false;
    this.interludeOwnerId = null;
    this.interludeCursorId = this.firstPlayableId();
    this.lastEscAt = 0;
    // 进入过场时保持当前悬浮窗模式（简化条 / 详细窗口 / 收起），不自动展开详细窗口
    this.persistStateNow({ currentTime: 0 });
    this.renderAll();
    // 开场音乐淡出 → 过场音乐以配置的低音量循环（RolePlayer.setRole 内部先淡出旧曲目）
    this.syncRoleForStage();
  }

  async playProgram(id: string, opts: { resumeTime?: number; audioOnly?: boolean; autoplay?: boolean } = {}): Promise<void> {
    const program = this.getProgram(id);
    if (!program || !this.programs.length) return;
    if (program.type === 'web' && program.openMode === 'window') {
      this.openExternalProgram(program);
      return;
    }
    if (this.previewRole) this.abortPreview();
    // 从开场屏 / 过场 / 结束屏开始播放时，把详细控制台折叠为简化控制条，避免遮挡画面；
    // 已经在演出中、从展开的详细控制台里连续切歌时保持展开，方便继续换节目
    if (this.stage !== 'PLAYING' && this.panels.getMode() === 'full') {
      this.panels.showMini({ notify: false });
    }
    const token = ++this.playToken;
    this.currentProgramId = program.id;
    this.lastProgramId = program.id;
    this.stage = 'PLAYING';
    this.endingClosed = false;
    this.interludeOwnerId = null;
    this.interludeCursorId = null;
    this.resetWarmupPlayback();
    // 离开当前角色阶段后清空已选曲目，下次再过场时重新随机
    this.rolePick = null;
    this.lastEscAt = 0;
    if (opts.audioOnly !== undefined) this.audioOnly = !!opts.audioOnly;

    // 先展示加载态并清理上一个节目（ProgramPlayer.prepareLoading 内部会 pause / 清空 src / revokeObjectURL）
    this.player.prepareLoading(program);
    this.persistStateNow({ currentTime: opts.resumeTime || 0 });
    this.stageView.render();
    this.programList.render();

    // 下一个节目开始前：过场/开场音乐淡出并停止（约 0.55 秒，期间允许短暂淡出重叠）
    await this.rolePlayer.fadeOutAndStop(550);
    if (token !== this.playToken) return;

    try {
      // 进入节目是否自动播放由配置决定（默认关闭：停在 00:00 暂停，点击播放键后才播放）；
      // 自动连播 / 刷新恢复等场景可显式传 autoplay 覆盖
      const autoplay = opts.autoplay !== undefined ? !!opts.autoplay : this.config.autoplayOnEnter;
      await this.player.start(program, {
        startTime: opts.resumeTime || 0,
        autoplay,
        audioOnly: program.type === 'video' ? this.audioOnly : false,
        useMSE: this.config.useMSE,
        outputId: this.config.audioOutputId,
        ffmpegFallback: this.config.ffmpegFallback,
      });
    } catch (err) {
      // ProgramPlayer 内部已把错误转成 error 状态；这里只记录日志
      console.error(err);
    }
  }

  /**
   * 上一个：演出中点击后不直接切节目，而是把「当前位置」移到上一个节目并进入过场屏；
   * 过场屏中点击则把当前位置再往前移一个节目（仍停在过场屏，不直接播放）。
   */
  prevProgram(): void {
    if (this.stage === 'WARMUP') return;
    if (this.stage === 'OPENING') {
      // 开场屏（节目 0）的上一个 = 暖场屏（节目 0，若启用）
      if (this.hasWarmupScreen()) this.enterWarmupScreen();
      return;
    }
    if (this.stage === 'PLAYING') {
      if (!this.currentProgramId) return;
      const prev = this.getAdjacent(this.currentProgramId, -1);
      // 第一个节目的上一个目标 = 开场屏（视作节目 0）
      if (prev) this.enterAdjacentFromPlaying(this.currentProgramId, prev);
      else this.enterOpeningFromNav();
      return;
    }
    if (this.stage === 'INTERLUDE') {
      const cursor = this.getCursorProgram();
      if (!cursor) return;
      const prev = this.getAdjacent(cursor.id, -1);
      // 过场当前位置在第一个节目时，继续「上一个」回到开场屏（节目 0）
      if (!prev) {
        this.enterOpeningFromNav();
        return;
      }
      this.interludeCursorId = prev.id;
      this.persistStateNow({ currentTime: 0 });
      this.renderAll();
    }
  }

  /**
   * 下一个：演出中点击后不直接切节目，而是把「当前位置」移到下一个节目并进入过场屏；
   * 过场屏中点击则开始播放「当前位置」对应的节目（节目1 → 过场屏 → 节目2 → 过场屏 …）。
   */
  nextProgram(): void {
    if (this.stage === 'WARMUP') {
      // 暖场屏（节目 0）的下一个 = 开场屏（节目 0）
      this.enterOpeningScreen();
      return;
    }
    if (this.stage === 'OPENING') {
      // 开场屏的下一个 = 开始晚会（进入节目 1 前的过场）
      this.startShow();
      return;
    }
    if (this.stage === 'PLAYING') {
      if (!this.currentProgramId) return;
      const next = this.getAdjacent(this.currentProgramId, 1);
      if (next) this.enterAdjacentFromPlaying(this.currentProgramId, next);
      return;
    }
    if (this.stage === 'INTERLUDE') {
      const cursor = this.getCursorProgram();
      if (cursor) void this.playProgram(cursor.id);
    }
  }

  stopCurrent(): void {
    if (this.stage !== 'PLAYING') return;
    const next = this.currentProgramId ? this.getAdjacent(this.currentProgramId, 1) : null;
    if (next) {
      this.enterAdjacentFromPlaying(this.currentProgramId, next);
      return;
    }
    this.enterInterlude(this.currentProgramId);
  }

  retryCurrent(): void {
    const program = this.getCurrentProgram();
    if (this.stage === 'PLAYING' && program) {
      // 用户主动点击重试 / 重新加载：直接开始播放
      void this.playProgram(program.id, { audioOnly: this.audioOnly, autoplay: true });
    }
  }

  togglePlay(): void {
    void this.togglePlayInternal();
  }

  private async togglePlayInternal(): Promise<void> {
    const snap = this.player.getSnapshot();
    if (this.stage !== 'PLAYING' || (snap.kind !== 'audio' && snap.kind !== 'video')) return;
    await this.player.togglePlay();
    if (this.stage === 'PLAYING') this.persistStateThrottled(0);
  }

  seekTo(time: number): void {
    if (this.stage !== 'PLAYING') return;
    const ok = this.player.seek(time);
    if (!ok && this.getSnapshot().seekLimited) {
      const now = Date.now();
      if (now - this.lastSeekToastAt > 2000) {
        this.lastSeekToastAt = now;
        this.toast('流式播放中只支持拖到已缓冲的区间；播过并清理的片段无法回拖。', 'info', 2600);
      }
    } else if (ok) {
      this.persistStateThrottled(300);
    }
  }

  toggleMute(): void {
    const snap = this.player.getSnapshot();
    if (this.stage !== 'PLAYING' || (snap.kind !== 'audio' && snap.kind !== 'video')) return;
    this.player.toggleMute();
  }

  setVolume(volume: number): void {
    const snap = this.player.getSnapshot();
    if (this.stage !== 'PLAYING' || (snap.kind !== 'audio' && snap.kind !== 'video')) return;
    this.player.setVolume(clamp(volume, 0, 1));
  }

  toggleAudioOnly(): void {
    const program = this.getCurrentProgram();
    const snap = this.player.getSnapshot();
    if (this.stage !== 'PLAYING' || !program || program.type !== 'video' || snap.loading || snap.error) return;
    this.audioOnly = !this.audioOnly;
    this.player.setAudioOnly(this.audioOnly);
    this.persistStateNow();
    this.stageView.render();
  }

  async requestEndShow(): Promise<void> {
    if (this.endConfirming || !this.programs.length || this.stage === 'ENDING') return;
    this.endConfirming = true;
    try {
      const ok = await confirmDialog({
        title: '结束晚会？',
        message: this.stage === 'PLAYING'
          ? '当前节目将立即停止并释放，随后循环播放结束音乐并全屏显示结束屏。'
          : '将循环播放结束音乐并全屏显示结束屏。',
        confirmText: '确认结束',
        cancelText: '继续演出',
        danger: true,
      });
      if (!ok) return;
      // 等待确认框期间状态可能已变化，这里重新读取，避免重复进入结束屏
      if (!this.programs.length || this.getStage() === 'ENDING') return;
      this.enterEnding();
    } finally {
      this.endConfirming = false;
    }
  }

  returnFromEnding(): void {
    if (this.stage !== 'ENDING') return;
    if (this.previewRole) this.abortPreview();
    // 第一个节目带 (n) 标记时，从结束屏返回后直接进入该节目（不经过场）
    const first = this.getPlayablePrograms()[0] || null;
    if (first && first.noInterlude) {
      this.lastEscAt = 0;
      void this.playProgram(first.id);
      return;
    }
    this.endingClosed = false;
    this.stage = 'INTERLUDE';
    this.currentProgramId = null;
    this.interludeOwnerId = null;
    this.interludeCursorId = this.firstPlayableId();
    this.rolePick = null;
    this.lastEscAt = 0;
    // 返回过场时保持当前悬浮窗模式，不自动展开详细窗口
    this.persistStateNow({ currentTime: 0 });
    this.renderAll();
    this.syncRoleForStage();
  }

  closeEnding(): void {
    if (this.stage !== 'ENDING') return;
    if (this.previewRole) this.abortPreview();
    this.endingClosed = true;
    this.persistStateNow({ currentTime: 0 });
    this.renderAll();
    // 停止结束音乐并回到黑屏静音
    this.syncRoleForStage();
  }

  reopenEnding(): void {
    if (this.stage !== 'ENDING' || !this.endingClosed) return;
    this.endingClosed = false;
    this.persistStateNow({ currentTime: 0 });
    this.syncOverlayAssets();
    this.renderAll();
    this.syncRoleForStage();
  }

  /**
   * 从当前节目切到相邻节目：
   * 目标节目带 `(n)` 标记时不经过场屏，直接进入该节目（是否自动播放仍由 autoplayOnEnter 决定）；
   * 否则按原有导航语义：把「当前位置」移到目标节目并进入过场屏。
   */
  private enterAdjacentFromPlaying(ownerProgramId: string | null, target: Program): void {
    if (target.noInterlude) {
      void this.playProgram(target.id);
      return;
    }
    this.enterInterlude(ownerProgramId, target.id);
  }

  /**
   * 进入过场屏：ownerProgramId = 刚结束 / 停止的节目（决定专属过场音乐），
   * pendingProgramId = 过场屏的「当前位置」目标节目（不传时默认取 owner 的下一个可播放节目）。
   */
  private enterInterlude(ownerProgramId: string | null = null, pendingProgramId?: string | null): void {
    this.playToken++;
    this.currentProgramId = null;
    this.stage = 'INTERLUDE';
    this.endingClosed = false;
    this.interludeOwnerId = ownerProgramId && this.getProgram(ownerProgramId) ? ownerProgramId : null;
    let pending: string | null = null;
    if (pendingProgramId !== undefined) {
      if (pendingProgramId && this.isPlayableProgramId(pendingProgramId)) pending = pendingProgramId;
    } else if (this.interludeOwnerId) {
      const next = this.getAdjacent(this.interludeOwnerId, 1);
      pending = next ? next.id : null;
    } else {
      pending = this.firstPlayableId();
    }
    this.interludeCursorId = pending;
    this.resetWarmupPlayback();
    this.rolePick = null;
    // 回到过场时保持当前悬浮窗模式（简化条不自动变成详细窗口）
    this.player.release();
    this.persistStateNow({ currentTime: 0 });
    this.renderAll();
    // 节目结束 / 手动停止 / 点击开始后：恢复低音量过场音乐（总开关关闭则静音）
    this.syncRoleForStage();
  }

  private enterEnding(): void {
    if (this.previewRole) this.abortPreview();
    this.playToken++;
    this.currentProgramId = null;
    this.stage = 'ENDING';
    this.endingClosed = false;
    this.interludeOwnerId = null;
    this.interludeCursorId = null;
    this.resetWarmupPlayback();
    this.rolePick = null;
    this.lastEscAt = 0;
    // 结束屏时收起控制台
    this.panels.dismiss();
    // 当前节目立即停止并释放全部资源
    this.player.release();
    this.persistStateNow({ currentTime: 0 });
    this.syncOverlayAssets();
    this.renderAll();
    this.syncRoleForStage();
  }

  private handleEnded(programId: string): void {
    if (this.stage !== 'PLAYING' || this.currentProgramId !== programId) return;
    if (this.config.autoplayNext) {
      const next = this.getAdjacent(programId, 1);
      if (next) {
        // 自动连播：不进入过场，直接播放列表中的下一个可播放节目（即使关闭「进入节目自动播放」也直接开始）
        void this.playProgram(next.id, { autoplay: true });
        return;
      }
    }
    // 默认行为：播放结束把进度归零到 00:00 并暂停在当前节目，等待人工操作
    this.resetCurrentToStartPaused(programId);
  }

  /** 节目自然播完后复位到 00:00 并保持暂停；MediaSource 流式播放无法回拖时重新加载到 0 秒暂停 */
  private resetCurrentToStartPaused(programId: string): void {
    const program = this.getProgram(programId);
    if (!program || this.stage !== 'PLAYING' || this.currentProgramId !== programId) return;
    if (this.player.rewindToStart()) {
      this.persistStateNow({ currentTime: 0 });
      return;
    }
    this.playToken++;
    this.player.prepareLoading(program);
    this.persistStateNow({ currentTime: 0 });
    this.stageView.render();
    this.programList.render();
    void this.player.start(program, {
      startTime: 0,
      autoplay: false,
      audioOnly: program.type === 'video' ? this.audioOnly : false,
      useMSE: this.config.useMSE,
      outputId: this.config.audioOutputId,
      ffmpegFallback: this.config.ffmpegFallback,
    }).catch((err) => { console.error(err); });
  }

  private openExternalProgram(program: Program): void {
    const url = program.url || program.relativePath;
    let win: Window | null = null;
    try {
      win = window.open(url, '_blank');
    } catch (err) {
      win = null;
    }
    if (win) {
      try { win.opener = null; } catch (err) { /* ignore */ }
      this.toast(`已在新窗口打开：${program.name}`, 'info', 2400);
    } else {
      this.toast('浏览器拦截了新窗口，请允许本站弹出窗口后再次点击该节目。', 'warn');
    }
  }

  // ================================================================ AppApi：角色音乐与试听

  updateRole(role: RoleName, patch: Partial<RoleTrackConfig>): void {
    if (!this.initialized) return;
    if (this.previewRole) this.abortPreview();
    const key = ROLE_CONFIG_KEY[role];
    const prev = this.config[key];
    let nextIds: string[];
    let candidatesChanged = false;
    if (patch.programIds !== undefined) {
      nextIds = [];
      for (let i = 0; i < patch.programIds.length; i++) {
        const id = patch.programIds[i];
        if (typeof id !== 'string' || !id || nextIds.indexOf(id) !== -1) continue;
        const p = this.getProgram(id);
        if (p && isMediaProgram(p)) nextIds.push(id);
      }
      candidatesChanged = true;
    } else if (patch.programId !== undefined) {
      if (patch.programId === null || patch.programId === '') {
        nextIds = [];
      } else {
        const program = this.getProgram(patch.programId);
        if (!program || !isMediaProgram(program)) return;
        nextIds = [patch.programId];
      }
      candidatesChanged = true;
    } else {
      nextIds = prev.programIds.slice();
    }
    const next: RoleTrackConfig = {
      programId: nextIds.length ? nextIds[0] : null,
      programIds: nextIds,
      loop: patch.loop !== undefined ? !!patch.loop : prev.loop,
      volume: patch.volume !== undefined ? clamp(Math.round(patch.volume), 0, 100) : prev.volume,
    };
    this.config = { ...this.config, [key]: next } as FlowConfig;
    this.saveConfigSoon();
    if (candidatesChanged) {
      // 候选列表变化后重新选曲（若原曲仍在候选中则保留）；暖场曲目池变化时顺序播放重新从第一首开始
      if (role === 'warmup') {
        this.resetWarmupSequence();
        this.rolePick = null;
      } else if (this.rolePick && this.rolePick.role === role && nextIds.indexOf(this.rolePick.program.id) === -1) {
        this.rolePick = null;
      }
      this.programList.render();
      this.panels.refreshIfOpen();
    }
    // 若当前正在播放该角色，RolePlayer 会原地更新音量/循环，不重新加载
    this.syncInitialStage();
    this.syncRoleForStage();
    this.stageView.render();
    this.panels.updateChrome();
  }

  toggleRoleMute(): void {
    this.rolePlayer.toggleMuted();
    this.stageView.render();
    this.panels.updateChrome();
  }

  togglePreview(role: RoleName): void {
    if (this.previewRole === role) {
      this.abortPreview();
      this.syncRoleForStage();
      this.stageView.render();
      this.panels.updateChrome();
      return;
    }
    if (this.previewRole) this.abortPreview();
    const candidates = this.roleCandidates(role);
    if (!candidates.length) {
      this.toast(`请先为${ROLE_LABEL[role]}选择至少一首音乐`, 'warn');
      return;
    }
    const snap = this.player.getSnapshot();
    if (this.stage === 'PLAYING' && snap.loading) {
      this.toast('节目正在加载，请稍候再试听', 'info');
      return;
    }
    if (this.stage === 'PLAYING' && (snap.kind === 'audio' || snap.kind === 'video') && !snap.paused && !snap.error) {
      this.toast('节目正在播放，请先暂停或停止节目后再试听', 'info');
      return;
    }
    this.previewRole = role;
    this.panels.setPreviewRole(role);
    this.stageView.render();
    this.panels.updateChrome();
    const cfg = getRoleConfig(this.config, role);
    // 多候选时试听也随机选一首（不占用正式播放的已选曲目）
    let program = candidates[0];
    if (candidates.length > 1) {
      const last = this.lastRolePickId[role];
      const pool = candidates.filter((p) => p.id !== last);
      const source = pool.length ? pool : candidates;
      program = source[Math.floor(Math.random() * source.length)];
    }
    void this.rolePlayer.startPreview(program, cfg.volume, () => this.handlePreviewEnded());
  }

  private handlePreviewEnded = (): void => {
    if (!this.previewRole) return;
    this.previewRole = null;
    this.panels.setPreviewRole(null);
    this.syncRoleForStage();
    this.stageView.render();
    this.panels.updateChrome();
  };

  private abortPreview(): void {
    if (!this.previewRole) return;
    this.previewRole = null;
    this.panels.setPreviewRole(null);
    this.rolePlayer.stopPreview();
    this.panels.updateChrome();
  }

  private readonly handleRoleEnded = (role: RoleName): void => {
    if (role === 'warmup' && this.stage === 'WARMUP') {
      this.handleWarmupTrackEnded();
      return;
    }
    // 开场 / 过场 / 结束未开启循环时停在静音状态，等待人工操作
    this.stageView.render();
    this.panels.updateChrome();
  };

  /** 暖场音乐按顺序播放：单首播完推进到下一首（循环开启时回到第一首） */
  private handleWarmupTrackEnded(): void {
    const cfg = getRoleConfig(this.config, 'warmup');
    const candidates = this.roleCandidates('warmup');
    if (this.config.warmupSequential && candidates.length > 1) {
      const pickedId = this.rolePick ? this.rolePick.program.id : '';
      let idx = -1;
      for (let i = 0; i < candidates.length; i++) {
        if (candidates[i].id === pickedId) { idx = i; break; }
      }
      if (idx < 0) idx = this.warmupSeqIndex;
      let next = idx + 1;
      if (next >= candidates.length) {
        if (!cfg.loop) {
          this.warmupPlaylistDone = true;
          this.rolePick = null;
          void this.rolePlayer.setRole(null, null, null);
          this.stageView.render();
          this.panels.updateChrome();
          return;
        }
        next = 0;
      }
      this.warmupSeqIndex = next;
      this.rolePick = null;
      this.syncRoleForStage();
      this.stageView.render();
      this.panels.updateChrome();
      return;
    }
    if (!cfg.loop) {
      this.warmupPlaylistDone = true;
      this.rolePick = null;
      void this.rolePlayer.setRole(null, null, null);
    }
    this.stageView.render();
    this.panels.updateChrome();
  }

  private pickFromPool(role: RoleName, list: Program[]): Program | null {
    if (!list.length) return null;
    let pick = list[0];
    if (list.length > 1) {
      const last = this.lastRolePickId[role];
      const pool = list.filter((p) => p.id !== last);
      const source = pool.length ? pool : list;
      pick = source[Math.floor(Math.random() * source.length)];
    }
    this.lastRolePickId[role] = pick.id;
    return pick;
  }

  private stopRolePlayback(): void {
    this.rolePick = null;
    void this.rolePlayer.setRole(null, null, null);
    this.panels.updateChrome();
  }

  private syncSingleRole(role: RoleName, candidates: Program[]): void {
    if (!candidates.length) {
      this.stopRolePlayback();
      return;
    }
    let program: Program | null = null;
    if (this.rolePick && this.rolePick.role === role) {
      const pickedId = this.rolePick.program.id;
      for (let i = 0; i < candidates.length; i++) {
        if (candidates[i].id === pickedId) { program = candidates[i]; break; }
      }
    }
    if (!program) {
      program = this.pickFromPool(role, candidates);
      if (!program) {
        this.stopRolePlayback();
        return;
      }
      this.rolePick = { role, program };
    }
    const cfg = getRoleConfig(this.config, role);
    void this.rolePlayer.setRole(role, program, {
      loop: cfg.loop,
      volume: cfg.volume,
      outputId: this.config.audioOutputId,
    });
    this.panels.updateChrome();
  }

  /** 暖场屏角色音乐：支持按顺序播放下一条 / 随机；倒计时结束时由 tick 暂停 */
  private syncWarmupMusic(): void {
    const candidates = this.roleCandidates('warmup');
    if (!candidates.length || this.warmupPlaylistDone) {
      this.stopRolePlayback();
      return;
    }
    const cfg = getRoleConfig(this.config, 'warmup');
    let program: Program | null = null;
    if (this.rolePick && this.rolePick.role === 'warmup') {
      const pickedId = this.rolePick.program.id;
      for (let i = 0; i < candidates.length; i++) {
        if (candidates[i].id === pickedId) { program = candidates[i]; break; }
      }
    }
    if (!program) {
      if (this.config.warmupSequential) {
        let idx = this.warmupSeqIndex;
        if (idx < 0 || idx >= candidates.length) idx = 0;
        this.warmupSeqIndex = idx;
        program = candidates[idx];
      } else {
        program = this.pickFromPool('warmup', candidates);
      }
      if (!program) {
        this.stopRolePlayback();
        return;
      }
      this.rolePick = { role: 'warmup', program };
    }
    const loop = this.config.warmupSequential && candidates.length > 1 ? false : cfg.loop;
    void this.rolePlayer.setRole('warmup', program, {
      loop,
      volume: cfg.volume,
      outputId: this.config.audioOutputId,
    }).then(() => {
      // 若倒计时在加载期间已结束，加载完成后立即暂停（保持当前曲目与进度）
      if (this.stage === 'WARMUP' && this.warmupPausedByCountdown) this.rolePlayer.pauseCurrent();
      if (this.initialized) this.panels.updateChrome();
    });
    this.panels.updateChrome();
  }

  /** 过场角色音乐：当前节目配置了专属过场音乐时优先使用其候选曲目，否则回退全局过场 */
  private syncInterludeMusic(): void {
    const cfg = getRoleConfig(this.config, 'interlude');
    let candidates: Program[] = [];
    if (this.interludeOwnerId) candidates = this.getProgramInterludes(this.interludeOwnerId);
    if (!candidates.length) candidates = this.roleCandidates('interlude');
    if (!candidates.length) {
      this.stopRolePlayback();
      return;
    }
    let program: Program | null = null;
    if (this.rolePick && this.rolePick.role === 'interlude') {
      const pickedId = this.rolePick.program.id;
      for (let i = 0; i < candidates.length; i++) {
        if (candidates[i].id === pickedId) { program = candidates[i]; break; }
      }
    }
    if (!program) {
      program = this.pickFromPool('interlude', candidates);
      if (!program) {
        this.stopRolePlayback();
        return;
      }
      this.rolePick = { role: 'interlude', program };
    }
    void this.rolePlayer.setRole('interlude', program, {
      loop: cfg.loop,
      volume: cfg.volume,
      outputId: this.config.audioOutputId,
    });
    this.panels.updateChrome();
  }

  private syncRoleForStage(): void {
    if (!this.initialized || this.previewRole) return;
    let role: RoleName | null = null;
    if (this.programs.length) {
      if (this.stage === 'WARMUP') {
        role = 'warmup';
      } else if (this.stage === 'OPENING') {
        role = this.hasRoleTrack('opening') ? 'opening' : null;
      } else if (this.stage === 'INTERLUDE' && this.config.interludeEnabled) {
        role = 'interlude';
      } else if (this.stage === 'ENDING' && !this.endingClosed) {
        role = 'ending';
      }
    }
    if (!role) {
      this.stopRolePlayback();
      return;
    }
    if (role === 'warmup') {
      this.syncWarmupMusic();
      return;
    }
    if (role === 'interlude') {
      this.syncInterludeMusic();
      return;
    }
    this.syncSingleRole(role, this.roleCandidates(role));
  }

  // ================================================================ 暖场屏：初始阶段与倒计时

  private hasWarmupScreen(): boolean {
    if (!this.programs.length) return false;
    if (this.hasRoleTrack('warmup')) return true;
    const id = this.config.warmupHtmlId;
    if (id) {
      const p = this.getProgram(id);
      if (p && p.type === 'html') return true;
    }
    return false;
  }

  private initialStage(): Stage {
    return this.hasWarmupScreen() ? 'WARMUP' : 'OPENING';
  }

  private resetWarmupSequence(): void {
    this.warmupSeqIndex = 0;
    this.warmupPlaylistDone = false;
  }

  private stopWarmupCountdown(): void {
    if (this.warmupCountdownTimer !== null) {
      window.clearInterval(this.warmupCountdownTimer);
      this.warmupCountdownTimer = null;
    }
  }

  private resetWarmupPlayback(): void {
    this.stopWarmupCountdown();
    this.resetWarmupSequence();
    this.warmupCountdownDone = false;
    this.warmupPausedByCountdown = false;
    this.warmupCountdownTotal = 0;
    this.warmupCountdownRemaining = 0;
    this.warmupCountdownEndAt = 0;
  }

  private startWarmupCountdown(): void {
    const wasPaused = this.warmupPausedByCountdown;
    this.stopWarmupCountdown();
    const total = clamp(Math.round(this.config.warmupCountdownSec || 0), 0, 86400);
    this.warmupCountdownTotal = total;
    this.warmupCountdownDone = false;
    this.warmupPausedByCountdown = false;
    if (total <= 0) {
      this.warmupCountdownRemaining = 0;
      this.warmupCountdownEndAt = 0;
    } else {
      this.warmupCountdownEndAt = Date.now() + total * 1000;
      this.warmupCountdownRemaining = total;
      this.warmupCountdownTimer = window.setInterval(() => this.tickWarmupCountdown(), 250);
    }
    if (wasPaused && this.rolePlayer.isMediaPaused()) {
      void this.rolePlayer.resumeCurrent().then((ok) => {
        if (ok && this.initialized) {
          this.stageView.render();
          this.panels.updateChrome();
        }
      });
    }
  }

  private tickWarmupCountdown(): void {
    if (this.stage !== 'WARMUP') {
      this.stopWarmupCountdown();
      return;
    }
    const ms = this.warmupCountdownEndAt - Date.now();
    const remain = Math.max(0, Math.ceil(ms / 1000));
    if (remain !== this.warmupCountdownRemaining) {
      this.warmupCountdownRemaining = remain;
      this.stageView.render();
      this.panels.updateChrome();
    }
    if (ms <= 0) {
      this.warmupCountdownRemaining = 0;
      this.warmupCountdownDone = true;
      this.stopWarmupCountdown();
      if (this.hasRoleTrack('warmup')) {
        this.warmupPausedByCountdown = true;
        if (this.rolePlayer.getCurrentRole() === 'warmup') this.rolePlayer.pauseCurrent();
      }
      this.stageView.render();
      this.panels.updateChrome();
    }
  }

  /** 在暖场屏 / 开场屏等待阶段，配置变化后让初始屏幕与「是否配置暖场」保持一致 */
  private syncInitialStage(): void {
    if (!this.initialized || !this.programs.length) return;
    if (this.stage !== 'WARMUP' && this.stage !== 'OPENING') return;
    const target = this.initialStage();
    if (target === this.stage) return;
    this.stage = target;
    this.currentProgramId = null;
    this.endingClosed = false;
    this.interludeOwnerId = null;
    this.rolePick = null;
    this.lastEscAt = 0;
    this.resetWarmupPlayback();
    if (target === 'WARMUP') this.startWarmupCountdown();
    this.persistStateNow({ currentTime: 0 });
    this.renderAll();
    this.syncRoleForStage();
  }

  // ================================================================ AppApi：配置与音频输出

  updateConfig(patch: Partial<FlowConfig>): void {
    if (!this.initialized) return;
    this.config = { ...this.config, ...patch };
    this.saveConfigSoon();
    this.syncOverlayAssets();
    if (Object.prototype.hasOwnProperty.call(patch, 'warmupSequential') && this.stage === 'WARMUP') {
      this.resetWarmupSequence();
      this.rolePick = null;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'warmupCountdownSec') && this.stage === 'WARMUP') {
      this.startWarmupCountdown();
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'interludeEnabled')
      || Object.prototype.hasOwnProperty.call(patch, 'warmupSequential')) {
      this.syncRoleForStage();
    }
    this.syncInitialStage();
    this.stageView.render();
    this.panels.updateChrome();
  }

  async setAudioOutput(deviceId: string): Promise<void> {
    const prev = this.config.audioOutputId;
    this.config = { ...this.config, audioOutputId: deviceId };
    this.saveConfigSoon();
    try {
      await this.player.setOutputDevice(deviceId);
    } catch (err) {
      // 节目播放器切换失败：回滚配置并抛给面板提示
      this.config = { ...this.config, audioOutputId: prev };
      this.saveConfigSoon();
      this.stageView.render();
      throw err;
    }
    try {
      await this.rolePlayer.setOutputDevice(deviceId);
    } catch (err) {
      this.toast('角色音乐切换输出设备失败：' + errMessage(err), 'warn');
    }
    this.toast(deviceId ? '已切换音频输出设备' : '已恢复系统默认输出', 'info', 2400);
    this.stageView.render();
  }

  // ================================================================ AppApi：节目管理

  moveProgram(id: string, dir: -1 | 1): void {
    const program = this.getProgram(id);
    if (!program || !this.canMoveProgram(id, dir)) return;
    const members = this.getStagePrograms().filter((p) => p.group === program.group);
    const idx = members.findIndex((p) => p.id === id);
    const other = members[idx + dir];
    if (!other) return;
    const tmp = program.order;
    program.order = other.order;
    other.order = tmp;
    this.sortPrograms();
    this.renderAll();
    repo.putPrograms([program, other]).catch((err) => this.toast('保存排序失败：' + errMessage(err), 'warn'));
    this.panels.refreshIfOpen();
  }

  async renameProgram(id: string): Promise<void> {
    const program = this.getProgram(id);
    if (!program) return;
    const value = await promptDialog({
      title: '重命名节目',
      label: '节目名称',
      value: program.name,
      placeholder: '输入新的节目名称',
      confirmText: '保存',
      maxLength: 80,
    });
    if (value === null) return;
    const name = value.trim();
    if (!name) {
      this.toast('名称不能为空', 'warn');
      return;
    }
    if (name === program.name) return;
    const updated: Program = { ...program, name };
    try {
      await repo.putProgram(updated);
    } catch (err) {
      this.toast('重命名失败：' + errMessage(err), 'error');
      return;
    }
    program.name = name; // programMap 与 programs 持有同一对象引用
    this.renderAll();
    this.panels.refreshIfOpen();
    this.toast(`已重命名为「${name}」`, 'success', 2200);
  }

  async addWebProgram(): Promise<void> {
    const result = await openWebDialog({});
    if (!result) return;
    const wasEmpty = this.programs.length === 0;
    const program: Program = {
      id: this.makeProgramId(),
      name: result.name,
      type: 'web',
      ext: '',
      relativePath: result.url,
      group: '手动添加',
      size: 0,
      order: this.maxOrder() + 1,
      addedAt: Date.now(),
      url: result.url,
      openMode: result.openMode,
    };
    try {
      await repo.putProgram(program);
    } catch (err) {
      this.toast('保存网页节目失败：' + errMessage(err), 'error');
      return;
    }
    this.programs.push(program);
    this.sortPrograms();
    this.rebuildCaches();
    if (wasEmpty) {
      this.interludeOwnerId = null;
      this.rolePick = null;
      this.resetWarmupPlayback();
      this.stage = this.initialStage();
      this.currentProgramId = null;
      this.endingClosed = false;
      if (this.stage === 'WARMUP') this.startWarmupCountdown();
      this.persistStateNow({ currentTime: 0 });
      this.renderAll();
      this.syncOverlayAssets();
      this.syncRoleForStage();
    } else {
      if (this.stage === 'OPENING' || this.stage === 'WARMUP') this.syncInitialStage();
      this.renderAll();
      this.panels.refreshIfOpen();
      this.syncRoleForStage();
    }
    this.toast(`已添加网页节目「${program.name}」`, 'success');
  }

  async editWebProgram(id: string): Promise<void> {
    const program = this.getProgram(id);
    if (!program || program.type !== 'web') return;
    const oldUrl = program.url || program.relativePath;
    const result = await openWebDialog({
      title: '编辑网页节目',
      isEdit: true,
      initial: { name: program.name, url: oldUrl, openMode: program.openMode || 'iframe' },
    });
    if (!result) return;
    const urlOrModeChanged = result.url !== oldUrl || result.openMode !== program.openMode;
    const active = this.stage === 'PLAYING' && this.currentProgramId === id;
    const updated: Program = { ...program, name: result.name, url: result.url, openMode: result.openMode };
    if (program.relativePath === oldUrl) updated.relativePath = result.url;
    try {
      await repo.putProgram(updated);
    } catch (err) {
      this.toast('保存网页节目失败：' + errMessage(err), 'error');
      return;
    }
    program.name = updated.name;
    program.url = updated.url;
    program.openMode = updated.openMode;
    program.relativePath = updated.relativePath;
    if (active && urlOrModeChanged) {
      this.enterInterlude(id, id);
    } else {
      this.renderAll();
      this.syncRoleForStage();
    }
    this.panels.refreshIfOpen();
    this.toast('已更新网页节目', 'success', 2400);
  }

  async deleteProgram(id: string): Promise<void> {
    const program = this.getProgram(id);
    if (!program) return;
    const sizeNote = program.size > 0 ? `\n将同时释放约 ${formatBytes(program.size)} 的本地缓存。` : '';
    const ok = await confirmDialog({
      title: '删除节目',
      message: `确定删除「${program.name}」吗？节目将从列表移除，其本地缓存也会一并清除。${sizeNote}`,
      confirmText: '删除',
      cancelText: '取消',
      danger: true,
    });
    if (!ok) return;
    await this.performDelete(id);
  }

  private async performDelete(id: string): Promise<void> {
    const program = this.getProgram(id);
    if (!program) return;
    if (this.previewRole) this.abortPreview();

    // 同时删除该节目专属的过场音乐（除非被其它节目共享）
    const delIds: string[] = [id];
    const extras = Array.isArray(program.interludeIds) ? program.interludeIds : [];
    for (let i = 0; i < extras.length; i++) {
      const extraId = extras[i];
      if (!extraId || delIds.indexOf(extraId) !== -1) continue;
      if (!this.getProgram(extraId)) continue;
      let shared = false;
      for (let j = 0; j < this.programs.length; j++) {
        const other = this.programs[j];
        if (other.id === id || !Array.isArray(other.interludeIds)) continue;
        if (other.interludeIds.indexOf(extraId) !== -1) { shared = true; break; }
      }
      if (!shared) delIds.push(extraId);
    }
    const delSet = new Set<string>(delIds);
    try {
      for (let i = 0; i < delIds.length; i++) {
        await repo.deleteProgramWithChunks(delIds[i]);
      }
    } catch (err) {
      this.toast('删除失败：' + errMessage(err), 'error');
      return;
    }
    const wasCurrent = this.currentProgramId !== null && delSet.has(this.currentProgramId);
    this.programs = this.programs.filter((p) => !delSet.has(p.id));
    for (let i = 0; i < delIds.length; i++) this.revokeAssetFor(delIds[i]);
    this.rebuildCaches();

    // 其它节目若仍引用已删除的专属过场曲目，一并移除引用
    let programsChanged = false;
    const dirtyOwners: Program[] = [];
    for (let i = 0; i < this.programs.length; i++) {
      const p = this.programs[i];
      if (!Array.isArray(p.interludeIds)) continue;
      const next = p.interludeIds.filter((x) => !delSet.has(x));
      if (next.length === p.interludeIds.length) continue;
      programsChanged = true;
      if (next.length) p.interludeIds = next;
      else delete p.interludeIds;
      dirtyOwners.push(p);
    }
    if (dirtyOwners.length) repo.putPrograms(dirtyOwners).catch(() => { /* ignore */ });

    // 清理流程配置中对该节目（及其隐藏过场曲目）的引用
    let configChanged = false;
    for (let i = 0; i < ROLE_ORDER.length; i++) {
      const role = ROLE_ORDER[i];
      const key = ROLE_CONFIG_KEY[role];
      const track = this.config[key];
      const ids = track.programIds.filter((x) => !delSet.has(x));
      if (ids.length === track.programIds.length && (!track.programId || !delSet.has(track.programId))) continue;
      this.config = {
        ...this.config,
        [key]: { ...track, programIds: ids, programId: ids.length ? ids[0] : null },
      } as FlowConfig;
      if (this.rolePick && this.rolePick.role === role && delSet.has(this.rolePick.program.id)) this.rolePick = null;
      configChanged = true;
    }
    if (this.config.openingBgImageId && delSet.has(this.config.openingBgImageId)) {
      this.config = { ...this.config, openingBgImageId: null };
      configChanged = true;
    }
    if (this.config.warmupBgImageId && delSet.has(this.config.warmupBgImageId)) {
      this.config = { ...this.config, warmupBgImageId: null };
      configChanged = true;
    }
    if (this.config.endingBgImageId && delSet.has(this.config.endingBgImageId)) {
      this.config = { ...this.config, endingBgImageId: null };
      configChanged = true;
    }
    if (this.config.openingHtmlId && delSet.has(this.config.openingHtmlId)) {
      this.config = { ...this.config, openingHtmlId: null };
      configChanged = true;
    }
    if (this.config.warmupHtmlId && delSet.has(this.config.warmupHtmlId)) {
      this.config = { ...this.config, warmupHtmlId: null };
      configChanged = true;
    }
    if (this.config.endingHtmlId && delSet.has(this.config.endingHtmlId)) {
      this.config = { ...this.config, endingHtmlId: null };
      configChanged = true;
    }
    if (this.config.interludeBgImageId && delSet.has(this.config.interludeBgImageId)) {
      this.config = { ...this.config, interludeBgImageId: null };
      configChanged = true;
    }
    if (this.config.interludeHtmlId && delSet.has(this.config.interludeHtmlId)) {
      this.config = { ...this.config, interludeHtmlId: null };
      configChanged = true;
    }
    if (this.interludeOwnerId && delSet.has(this.interludeOwnerId)) this.interludeOwnerId = null;
    if (this.interludeCursorId && delSet.has(this.interludeCursorId)) this.interludeCursorId = this.firstPlayableId();
    if (configChanged) this.saveConfigSoon();
    this.syncOverlayAssets();

    if (!this.programs.length) {
      this.goOnboarding();
    } else if (wasCurrent && this.stage === 'PLAYING') {
      this.enterInterlude(null);
    } else {
      if (this.stage === 'OPENING' || this.stage === 'WARMUP') this.syncInitialStage();
      this.renderAll();
      this.syncRoleForStage();
      this.persistStateNow({ currentTime: 0 });
    }
    this.panels.refreshIfOpen();
    if (configChanged || programsChanged) {
      this.toast('已同时清空引用该节目的角色音乐 / 专属过场 / 屏幕配置', 'info', 3200);
    }
  }

  async clearAll(): Promise<void> {
    const ok = await confirmDialog({
      title: '清空全部缓存？',
      message: '将删除所有节目及其缓存，并把暖场 / 开场 / 过场 / 结束音乐、开场屏与结束屏配置恢复为默认值，回到初始导入状态。\n此操作无法撤销。',
      confirmText: '确认清空',
      cancelText: '取消',
      danger: true,
    });
    if (!ok) return;

    this.clearing = true;
    if (this.saveConfigTimer !== null) {
      window.clearTimeout(this.saveConfigTimer);
      this.saveConfigTimer = null;
    }
    this.playToken++;
    if (this.previewRole) {
      this.previewRole = null;
      this.rolePlayer.stopPreview();
    }
    this.player.release();
    await this.rolePlayer.fadeOutAndStop(0);
    this.revokeAllAssets();
    try {
      await repo.clearAllData();
    } catch (err) {
      this.clearing = false;
      this.toast('清空失败：' + errMessage(err), 'error');
      return;
    }

    this.programs = [];
    this.programMap.clear();
    this.supportMap.clear();
    this.invalidateOrder();
    this.config = createDefaultFlowConfig();
    this.stage = 'OPENING';
    this.currentProgramId = null;
    this.interludeCursorId = null;
    this.lastProgramId = null;
    this.endingClosed = false;
    this.audioOnly = false;
    this.interludeOwnerId = null;
    this.resetWarmupPlayback();
    this.rolePick = null;
    this.lastRolePickId = {};
    this.state = createDefaultState();
    this.lastEscAt = 0;
    this.clearing = false;

    this.panels.dismiss(); // 收起控制台并刷新界面
    this.renderAll();
    this.toast('缓存与流程配置已全部清空，已回到初始导入状态。', 'success', 3800);
  }

  private goOnboarding(): void {
    this.playToken++;
    this.currentProgramId = null;
    this.interludeCursorId = null;
    this.lastProgramId = null;
    this.stage = 'OPENING';
    this.endingClosed = false;
    this.audioOnly = false;
    this.interludeOwnerId = null;
    this.resetWarmupPlayback();
    this.rolePick = null;
    this.panels.dismiss();
    this.player.release();
    this.persistStateNow({ currentTime: 0 });
    this.renderAll();
    this.syncRoleForStage();
  }

  // ================================================================ AppApi：面板 / 窗口

  openPanel(section?: PanelSection): void {
    this.panels.open(section);
    this.stageView.render();
  }

  closePanel(): void {
    this.panels.close();
    this.stageView.render();
  }

  togglePanel(section?: PanelSection): void {
    this.panels.toggle(section || this.panels.getActiveSection());
    this.stageView.render();
  }

  onPanelClosed(): void {
    if (!this.initialized) return;
    if (this.previewRole) this.abortPreview();
    this.syncRoleForStage();
    this.stageView.render();
    this.panels.updateChrome();
  }

  onPanelOpened(): void {
    if (!this.initialized) return;
    this.programList.render();
    this.stageView.render();
    this.panels.updateChrome();
  }

  toggleFullscreen(): void {
    const doc = document as any;
    const appEl = document.getElementById('app');
    const isFs = !!(doc.fullscreenElement || doc.webkitFullscreenElement);
    if (isFs) {
      const exit = doc.exitFullscreen || doc.webkitExitFullscreen;
      if (!exit) {
        this.toast('当前浏览器不支持退出全屏 API，请按 Esc。', 'warn');
        return;
      }
      try {
        const ret = exit.call(document);
        if (ret && typeof ret.catch === 'function') ret.catch(() => { /* ignore */ });
      } catch (err) {
        this.toast('退出全屏失败，请按 Esc。', 'warn');
      }
      return;
    }
    if (!appEl) return;
    const request = (appEl as any).requestFullscreen || (appEl as any).webkitRequestFullscreen;
    if (typeof request !== 'function') {
      this.toast('当前浏览器不支持全屏显示（Fullscreen API 不可用）。', 'warn');
      return;
    }
    try {
      const ret = request.call(appEl);
      if (ret && typeof ret.catch === 'function') {
        ret.catch(() => this.toast('进入全屏失败，可能被浏览器或页面权限限制。', 'warn'));
      }
    } catch (err) {
      this.toast('进入全屏失败，可能被浏览器限制。', 'warn');
    }
  }

  toast(message: string, kind: 'info' | 'success' | 'warn' | 'error' = 'info', durationMs?: number): void {
    toast(message, kind, durationMs);
  }

  // ================================================================ 导入

  /** 文件夹选择导入（webkitdirectory） */
  private async handleImportFiles(files: File[]): Promise<void> {
    if (this.importing || this.clearing) return;
    if (!files.length) return;
    this.importing = true;
    try {
      await this.importEntries(files);
    } finally {
      this.importing = false;
    }
  }

  /** 压缩包导入（文件夹选择的兜底）：先解压为带路径的文件，再走同一套扫描 / 写入流程 */
  private async handleImportArchive(file: File): Promise<void> {
    if (this.importing || this.clearing) return;
    this.importing = true;
    this.importCancel = false;
    try {
      this.prepareImportOverlay(1);
      let extracted;
      try {
        extracted = await extractArchive(file, {
          onProgress: (p) => this.updateImportOverlay(p),
          isCancelled: () => this.importCancel,
        });
      } catch (err) {
        this.hideImportOverlay();
        this.toast('压缩包解压失败：' + errMessage(err), 'error', 7000);
        return;
      }
      if (extracted.cancelled || this.importCancel) {
        this.hideImportOverlay();
        this.toast('已取消导入，本次未写入任何内容。', 'info', 3600);
        return;
      }
      if (extracted.skipped > 0) {
        this.toast(`压缩包内有 ${extracted.skipped} 个条目无法解压（加密、不支持的压缩方式或已损坏），已跳过。`, 'warn', 4600);
      }
      if (!extracted.entries.length) {
        this.hideImportOverlay();
        this.toast('压缩包内没有可导入的文件。支持 .zip / .tar / .tar.gz / .tgz，且文件名需为受支持的音视频、HTML、图片或 .url。', 'warn', 6000);
        return;
      }
      await this.importEntries(extracted.entries);
    } finally {
      this.hideImportOverlay();
      this.importing = false;
    }
  }

  /** 扫描并写入：文件夹与压缩包共用 */
  private async importEntries(inputs: ImportInput[]): Promise<void> {
    try {
      // 扫描期间先隐藏解压进度窗（压缩包路径），避免误以为已经写入
      this.hideImportOverlay();
      // 第一遍：仅扫描文件名/大小与 .url 文本
      const scan = await scanFolderFiles(inputs);
      if (!scan.items.length) {
        this.toast('没有找到可导入的文件。支持音频、视频、HTML、图片与 .url 快捷方式。', 'warn', 5600);
        return;
      }

      // config.txt 中的缓存设置（cache.mode / cache.maxFileMB）对本次导入立即生效，优先于应用内当前设置
      const sortedConfigs = scan.configs.slice().sort((a, b) => {
        const da = a.relativePath.split(/[\\/]+/).filter(Boolean).length;
        const db = b.relativePath.split(/[\\/]+/).filter(Boolean).length;
        return da - db;
      });
      let effectiveCacheMode: CacheMode = this.config.cacheMode;
      let effectiveCacheMaxMB = this.config.cacheMaxFileMB;
      let configParseFailed = false;
      if (sortedConfigs.length) {
        try {
          const preview = parseCacheSettings(parseConfigText(sortedConfigs[0].text).entries);
          if (preview.mode) effectiveCacheMode = preview.mode;
          if (preview.maxFileMB !== null) effectiveCacheMaxMB = preview.maxFileMB;
        } catch (err) {
          configParseFailed = true;
        }
      }
      const cacheMaxBytes = effectiveCacheMaxMB > 0 ? effectiveCacheMaxMB * 1024 * 1024 : 0;
      let cacheBytes = 0;
      if (effectiveCacheMode !== 'none') {
        for (let i = 0; i < scan.items.length; i++) {
          const it = scan.items[i];
          if (it.kind !== 'file') continue;
          if (cacheMaxBytes > 0 && it.file.size > cacheMaxBytes) continue;
          cacheBytes += it.file.size;
        }
      }

      // 空间检查：navigator.storage.estimate() 可用时，在导入前提示空间不足（不缓存 / 超限未缓存的文件不计入）
      const estimate = cacheBytes > 0 ? await repo.getStorageEstimate() : null;
      if (estimate && estimate.quota > 0) {
        const free = Math.max(0, estimate.quota - estimate.usage);
        const margin = 16 * 1024 * 1024;
        if (free < cacheBytes + margin) {
          const ok = await confirmDialog({
            title: '存储空间可能不足',
            message: `本次要缓存的内容约 ${formatBytes(cacheBytes)}（导入总量 ${formatBytes(scan.totalBytes)}），而浏览器当前可用空间约 ${formatBytes(free)}（配额 ${formatBytes(estimate.quota)}，已使用 ${formatBytes(estimate.usage)}）。\n继续导入可能因空间不足而失败，是否仍要继续？`,
            confirmText: '仍然导入',
            cancelText: '取消',
            danger: true,
          });
          if (!ok) return;
        }
      }

      const hadPrograms = this.programs.length > 0;
      const startOrder = this.maxOrder() + 1;
      this.importCancel = false;
      this.prepareImportOverlay(scan.items.length);

      let result: ImportResult;
      try {
        result = await importItems(scan.items, {
          startOrder,
          onProgress: (p) => this.updateImportOverlay(p),
          isCancelled: () => this.importCancel,
          cacheMode: effectiveCacheMode,
          cacheMaxBytes,
        });
      } catch (err) {
        this.hideImportOverlay();
        this.toast('导入失败：' + errMessage(err), 'error', 7000);
        return;
      } finally {
        this.hideImportOverlay();
      }

      if (result.cancelled) {
        this.toast('已取消导入，本次已写入的分片与节目已全部回滚。', 'info', 3600);
        return;
      }
      if (!result.programs.length) {
        this.toast('没有导入任何节目。', 'warn');
        return;
      }

      this.programs.push(...result.programs);
      this.sortPrograms();
      this.rebuildCaches();

      // 角色音乐自动识别：按角色文件夹 / 文件名前缀归类；只填充当前为空的角色，不覆盖用户已有配置。
      // 同一角色识别到多首（如 过场音乐/ 文件夹内多首）时全部记为候选，每次进入该阶段随机选一首。
      // 节目文件夹展开的主文件与其专属过场隐藏曲目不参与全局角色识别。
      const detected = new Map<RoleName, Program[]>();
      for (let i = 0; i < result.programs.length; i++) {
        const p = result.programs[i];
        if (!isMediaProgram(p)) continue;
        if (p.scopedRole || p.fromFolder) continue;
        const role = detectRoleFromPath(p.relativePath);
        if (!role) continue;
        const list = detected.get(role);
        if (list) list.push(p);
        else detected.set(role, [p]);
      }
      const autoRoles: string[] = [];
      for (let i = 0; i < ROLE_ORDER.length; i++) {
        const role = ROLE_ORDER[i];
        const list = detected.get(role);
        if (!list || !list.length) continue;
        const key = ROLE_CONFIG_KEY[role];
        const cur = this.config[key];
        const ids = cur.programIds.slice();
        // 角色文件夹里的新曲目追加进候选池；已有主曲目保持不变，不覆盖用户选择
        let added = 0;
        for (let j = 0; j < list.length; j++) {
          if (ids.indexOf(list[j].id) === -1) {
            ids.push(list[j].id);
            added++;
          }
        }
        if (!added) continue;
        const keepPrimary = cur.programId && ids.indexOf(cur.programId) !== -1 ? cur.programId : ids[0];
        this.config = { ...this.config, [key]: { ...cur, programId: keepPrimary, programIds: ids } } as FlowConfig;
        if (this.rolePick && this.rolePick.role === role) this.rolePick = null;
        const multiMode = role === 'warmup' && this.config.warmupSequential ? '按顺序' : '每次随机';
        const label = ids.length > 1
          ? `${ROLE_LABEL[role]}《${list[0].name}》等 ${ids.length} 首（${multiMode}）`
          : `${ROLE_LABEL[role]}《${list[0].name}》`;
        autoRoles.push(label);
      }

      // 自定义屏幕 HTML 自动识别：暖场屏.html / 开场屏.html / 结束屏.html 等
      const autoScreens: string[] = [];
      for (let i = 0; i < result.programs.length; i++) {
        const p = result.programs[i];
        if (p.type !== 'html') continue;
        const fileName = (p.relativePath || '').split('/').pop() || p.name;
        const fileBase = parseFileNameSyntax(fileName.replace(/\.[^.]+$/, '')).displayBase || p.name;
        const kind = detectHtmlScreenKind(fileBase);
        if (!kind) continue;
        if (kind === 'warmup' && !this.config.warmupHtmlId) {
          this.config = { ...this.config, warmupHtmlId: p.id };
          autoScreens.push(`暖场屏《${p.name}》`);
        } else if (kind === 'opening' && !this.config.openingHtmlId) {
          this.config = { ...this.config, openingHtmlId: p.id };
          autoScreens.push(`开场屏《${p.name}》`);
        } else if (kind === 'interlude' && !this.config.interludeHtmlId) {
          this.config = { ...this.config, interludeHtmlId: p.id };
          autoScreens.push(`过场屏《${p.name}》`);
        } else if (kind === 'ending' && !this.config.endingHtmlId) {
          this.config = { ...this.config, endingHtmlId: p.id };
          autoScreens.push(`结束屏《${p.name}》`);
        }
      }

      // config.txt（放在导入根目录）：应用常用配置与 %节目名% 等占位符模板
      let configApplied = 0;
      const configWarnings: string[] = [];
      if (scan.configs.length && !configParseFailed) {
        if (sortedConfigs.length > 1) {
          configWarnings.push(`发现 ${sortedConfigs.length} 个 config.txt，仅应用路径最浅的「${sortedConfigs[0].relativePath}」`);
        }
        const parsed = parseConfigText(sortedConfigs[0].text);
        const appliedRes = applyConfigEntries(this.config, parsed.entries, {
          resolveHtml: (ref) => this.resolveProgramRef(ref, 'html'),
          resolveImage: (ref) => this.resolveProgramRef(ref, 'image'),
        });
        this.config = appliedRes.config;
        configApplied = appliedRes.applied;
        if (parsed.invalidLines > 0) configWarnings.push(`有 ${parsed.invalidLines} 行不是有效的 key=value，已忽略`);
        if (appliedRes.unknown.length) {
          configWarnings.push(`未识别的配置项：${appliedRes.unknown.slice(0, 4).join('、')}${appliedRes.unknown.length > 4 ? ' 等' : ''}`);
        }
        for (let i = 0; i < appliedRes.warnings.length && i < 3; i++) configWarnings.push(appliedRes.warnings[i]);
        if (appliedRes.warnings.length > 3) configWarnings.push(`另有 ${appliedRes.warnings.length - 3} 条配置提示`);
        if (configApplied > 0) this.config = { ...this.config };
      }
      if (autoRoles.length || autoScreens.length || configApplied > 0) this.saveConfigSoon();

      if (!hadPrograms) {
        this.interludeOwnerId = null;
        this.rolePick = null;
        this.resetWarmupPlayback();
        this.stage = this.initialStage();
        this.currentProgramId = null;
        this.endingClosed = false;
        this.audioOnly = false;
        if (this.stage === 'WARMUP') this.startWarmupCountdown();
        this.panels.dismiss();
        this.persistStateNow({ currentTime: 0 });
        this.renderAll();
        this.panels.refreshIfOpen();
        this.syncOverlayAssets();
        this.syncRoleForStage();
      } else {
        if (this.stage === 'OPENING' || this.stage === 'WARMUP') this.syncInitialStage();
        if (configApplied > 0 && this.stage === 'WARMUP') this.startWarmupCountdown();
        this.syncOverlayAssets();
        this.renderAll();
        this.panels.refreshIfOpen();
        if (this.stage !== 'PLAYING') this.syncRoleForStage();
      }

      if (scan.ignored > 0) {
        this.toast(`已忽略 ${scan.ignored} 个不支持的文件（或无效的 .url 快捷方式）。`, 'info', 3600);
      }
      if (autoRoles.length) {
        this.toast('已自动识别角色音乐：' + autoRoles.join('、') + '。可在「流程设置」中修改。', 'success', 5200);
      }
      if (autoScreens.length) {
        this.toast('已自动配置自定义屏幕：' + autoScreens.join('、') + '。可在「流程设置」中更换。', 'success', 5200);
      }
      if (configApplied > 0) {
        this.toast(`已应用 config.txt：${configApplied} 项配置（标题中的 %节目名% 等占位符会随当前节目动态解析）。`, 'success', 5200);
      }
      if (configWarnings.length) {
        this.toast('config.txt 提示：' + configWarnings.join('；'), 'warn', 7000);
      }
      // 缓存方式相关提示：OPFS 回退、未缓存文件
      if (result.opfsFallback && effectiveCacheMode === 'opfs') {
        this.toast('当前浏览器不支持 OPFS 整文件写入（或写入失败），已自动回退为 IndexedDB 分片缓存。', 'warn', 6500);
      }
      const memoryCount = result.storeCounts ? result.storeCounts.memory : 0;
      if (memoryCount > 0) {
        const memoryBytes = result.programs.reduce((sum, p) => sum + (p.cacheStore === 'memory' ? p.size : 0), 0);
        const reason = effectiveCacheMode === 'none'
          ? '「不缓存」模式'
          : `超过缓存大小上限（${effectiveCacheMaxMB} MB）`;
        this.toast(`${reason}：有 ${memoryCount} 个文件（约 ${formatBytes(memoryBytes)}）未写入本地缓存，仅在本次会话可用，刷新或重开页面后需重新导入。`, 'warn', 7500);
      }

      const importedBytes = result.programs.reduce((sum, p) => sum + p.size, 0);
      const importedIds = new Set(result.programs.map((p) => p.id));
      const importedScreen = result.programs.filter((p) => isScreenAssetProgram(p)).length;
      const importedNormal = this.getStagePrograms().filter((p) => importedIds.has(p.id)).length;
      const importedRole = Math.max(0, result.programs.length - importedNormal - importedScreen);
      const importParts = [`普通节目 ${importedNormal} 个`];
      if (importedRole > 0) importParts.push(`角色音乐 ${importedRole} 首`);
      if (importedScreen > 0) importParts.push(`屏幕素材 ${importedScreen} 个`);
      this.toast(`导入完成：${importParts.join('、')}，共 ${formatBytes(importedBytes)}。`, 'success', 4200);
    } catch (err) {
      console.error(err);
      this.toast('导入失败：' + errMessage(err), 'error', 7000);
    }
  }

  /** 解析 config.txt 里的 HTML / 图片引用（支持相对路径、带根目录路径、文件名或展示名） */
  private resolveProgramRef(ref: string, type: 'html' | 'image'): string | null {
    const raw = String(ref || '').trim().replace(/\\/g, '/');
    if (!raw) return null;
    const lower = raw.replace(/^\.\//, '').toLowerCase();
    const base = lower.split('/').pop() || lower;
    const baseNoExt = base.replace(/\.[^.]+$/, '');
    for (let i = 0; i < this.programs.length; i++) {
      const p = this.programs[i];
      if (p.type !== type) continue;
      const rp = (p.relativePath || '').replace(/\\/g, '/').toLowerCase();
      const rpBase = rp.split('/').pop() || rp;
      const rpBaseNoExt = rpBase.replace(/\.[^.]+$/, '');
      if (rp === lower || rp.endsWith('/' + lower) || rpBase === base || rpBaseNoExt === base || rpBaseNoExt === baseNoExt || p.name.toLowerCase() === lower) {
        return p.id;
      }
    }
    return null;
  }

  private prepareImportOverlay(total: number): void {
    this.importFileEl.textContent = '准备写入…';
    this.importCountEl.textContent = `已完成 0 / ${total}`;
    this.importBytesEl.textContent = '正在统计…';
    this.importBarFill.style.width = '0%';
    this.importCancelBtn.disabled = false;
    this.importCancelBtn.textContent = '取消导入';
    this.importOverlay.classList.remove('is-hidden');
    this.importOverlay.setAttribute('aria-hidden', 'false');
    try { this.importCancelBtn.focus(); } catch (err) { /* ignore */ }
  }

  private updateImportOverlay(p: ImportProgress): void {
    this.importFileEl.textContent = p.currentName || '准备写入…';
    this.importCountEl.textContent = `已完成 ${p.done} / ${p.total}`;
    this.importBytesEl.textContent = `${formatBytes(p.bytesDone)} / ${formatBytes(p.bytesTotal)}`;
    let percent = 0;
    if (p.bytesTotal > 0) percent = Math.round((p.bytesDone / p.bytesTotal) * 100);
    else if (p.total > 0) percent = Math.round((p.done / p.total) * 100);
    percent = Math.max(0, Math.min(100, percent));
    this.importBarFill.style.width = percent + '%';
  }

  private hideImportOverlay(): void {
    this.importOverlay.classList.add('is-hidden');
    this.importOverlay.setAttribute('aria-hidden', 'true');
  }

  // ================================================================ 覆盖层素材（图片 / HTML）按需加载

  private syncOverlayAssets(): void {
    if (!this.initialized) return;
    const cfg = this.config;
    const wantedImages = new Set<string>();
    const wantedHtml = new Set<string>();
    const htmlIds = [cfg.warmupHtmlId, cfg.openingHtmlId, cfg.interludeHtmlId, cfg.endingHtmlId];
    for (let i = 0; i < htmlIds.length; i++) {
      const id = htmlIds[i];
      if (!id) continue;
      const p = this.getProgram(id);
      if (p && p.type === 'html') wantedHtml.add(p.id);
    }
    const imageIds = [cfg.warmupBgImageId, cfg.openingBgImageId, cfg.interludeBgImageId, cfg.endingBgImageId];
    for (let i = 0; i < imageIds.length; i++) {
      const id = imageIds[i];
      if (!id) continue;
      const p = this.getProgram(id);
      if (p && p.type === 'image') wantedImages.add(p.id);
    }
    // 回收不再需要的 objectURL，避免切换背景多次后内存累积
    this.imageUrls.forEach((url, id) => {
      if (!wantedImages.has(id)) {
        try { URL.revokeObjectURL(url); } catch (err) { /* ignore */ }
        this.imageUrls.delete(id);
      }
    });
    this.htmlUrls.forEach((url, id) => {
      if (!wantedHtml.has(id)) {
        try { URL.revokeObjectURL(url); } catch (err) { /* ignore */ }
        this.htmlUrls.delete(id);
      }
    });
    wantedImages.forEach((id) => this.ensureOverlayAsset(id, 'image'));
    wantedHtml.forEach((id) => this.ensureOverlayAsset(id, 'html'));
  }

  private ensureOverlayAsset(id: string, kind: 'image' | 'html'): void {
    const urls = kind === 'image' ? this.imageUrls : this.htmlUrls;
    const loading = kind === 'image' ? this.imageLoading : this.htmlLoading;
    if (urls.has(id) || loading.has(id)) return;
    const program = this.getProgram(id);
    if (!program) return;
    const epoch = this.assetEpoch;
    const task: Promise<void> = assembleBlobFromChunks(program).then(
      (blob) => {
        loading.delete(id);
        if (epoch !== this.assetEpoch || !this.getProgram(id)) return;
        const c = this.config;
        const stillNeeded = kind === 'html'
          ? (c.warmupHtmlId === id || c.openingHtmlId === id || c.interludeHtmlId === id || c.endingHtmlId === id)
          : (c.warmupBgImageId === id || c.openingBgImageId === id || c.interludeBgImageId === id || c.endingBgImageId === id);
        if (!stillNeeded) return;
        const url = URL.createObjectURL(blob);
        urls.set(id, url);
        this.stageView.render();
      },
      (err) => {
        loading.delete(id);
        if (epoch !== this.assetEpoch) return;
        this.toast(`${kind === 'image' ? '背景图片' : '自定义屏幕 HTML'}「${program.name}」加载失败：${errMessage(err)}`, 'warn', 5600);
        let changed = false;
        if (kind === 'html') {
          if (this.config.warmupHtmlId === id) { this.config = { ...this.config, warmupHtmlId: null }; changed = true; }
          if (this.config.openingHtmlId === id) { this.config = { ...this.config, openingHtmlId: null }; changed = true; }
          if (this.config.interludeHtmlId === id) { this.config = { ...this.config, interludeHtmlId: null }; changed = true; }
          if (this.config.endingHtmlId === id) { this.config = { ...this.config, endingHtmlId: null }; changed = true; }
        } else {
          if (this.config.warmupBgImageId === id) { this.config = { ...this.config, warmupBgImageId: null }; changed = true; }
          if (this.config.openingBgImageId === id) { this.config = { ...this.config, openingBgImageId: null }; changed = true; }
          if (this.config.interludeBgImageId === id) { this.config = { ...this.config, interludeBgImageId: null }; changed = true; }
          if (this.config.endingBgImageId === id) { this.config = { ...this.config, endingBgImageId: null }; changed = true; }
        }
        if (changed) {
          this.saveConfigSoon();
          this.syncInitialStage();
        }
        this.stageView.render();
      }
    );
    loading.set(id, task);
  }

  private revokeAssetFor(id: string): void {
    const img = this.imageUrls.get(id);
    if (img) {
      try { URL.revokeObjectURL(img); } catch (err) { /* ignore */ }
      this.imageUrls.delete(id);
    }
    const html = this.htmlUrls.get(id);
    if (html) {
      try { URL.revokeObjectURL(html); } catch (err) { /* ignore */ }
      this.htmlUrls.delete(id);
    }
    this.imageLoading.delete(id);
    this.htmlLoading.delete(id);
  }

  private revokeAllAssets(): void {
    this.assetEpoch++;
    this.imageUrls.forEach((url) => { try { URL.revokeObjectURL(url); } catch (err) { /* ignore */ } });
    this.imageUrls.clear();
    this.htmlUrls.forEach((url) => { try { URL.revokeObjectURL(url); } catch (err) { /* ignore */ } });
    this.htmlUrls.clear();
    this.imageLoading.clear();
    this.htmlLoading.clear();
  }

  // ================================================================ 播放器 / 角色音乐回调

  private handlePlayerState(): void {
    if (!this.initialized) return;
    this.stageView.render();
    this.panels.updateChrome();
    const snap = this.player.getSnapshot();
    if (this.stage === 'PLAYING' && !snap.loading && !snap.error) this.persistStateThrottled(800);
    if (this.stage === 'PLAYING' && snap.blocked) {
      this.stageView.updatePlaybackUi();
    }
  }

  private handlePlayerTick(): void {
    if (!this.initialized) return;
    this.stageView.updatePlaybackUi();
    this.panels.updateChrome();
    if (this.stage === 'PLAYING') this.persistStateThrottled(900);
  }

  private handlePlayerError(message: string): void {
    this.toast(message, 'error', 7000);
  }

  private readonly onUserGesture = (): void => {
    if (!this.initialized) return;
    if (this.rolePlayer.isBlocked() && !(this.stage === 'WARMUP' && this.warmupPausedByCountdown)) {
      void this.rolePlayer.retryBlocked();
    }
    if (this.player.getSnapshot().blocked) {
      void this.player.retryIfBlocked();
    }
  };

  // ================================================================ 键盘快捷键

  private readonly handleKeyDown = (ev: KeyboardEvent): void => {
    if (!this.initialized) return;
    if (isModalOpen()) return;

    if (this.panels.isOpen()) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        this.panels.showMini();
      }
      return;
    }

    const target = ev.target;
    const tag = target instanceof Element ? target.tagName : '';
    const typing = isTypingTarget(target) || tag === 'SELECT';

    if (ev.key === 'Escape') {
      // 文本输入中按 Esc 不触发结束晚会（避免误触）
      if (typing) return;
      const now = Date.now();
      if (now - this.lastEscAt <= 1500) {
        this.lastEscAt = 0;
        ev.preventDefault();
        void this.requestEndShow();
      } else {
        this.lastEscAt = now;
        this.toast('再按一次 Esc 结束晚会（或按 Ctrl+E）', 'info', 1900);
      }
      return;
    }

    if (typing) return;

    // Ctrl+E / ⌘+E：结束晚会
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && (ev.key === 'e' || ev.key === 'E')) {
      ev.preventDefault();
      void this.requestEndShow();
      return;
    }
    if (ev.altKey || ev.ctrlKey || ev.metaKey) return;

    const onButtonOrLink = target instanceof Element ? !!target.closest('button, a') : false;

    // < / >（以及未按 Shift 的 , / .）：上一个 / 下一个，可跨暖场屏、开场屏与节目导航
    if (ev.key === '<' || ev.key === ',') {
      ev.preventDefault();
      this.prevProgram();
      return;
    }
    if (ev.key === '>' || ev.key === '.') {
      ev.preventDefault();
      this.nextProgram();
      return;
    }

    if (ev.key === ' ' || ev.code === 'Space' || ev.key === 'Spacebar') {
      if (onButtonOrLink) return; // 键盘用户聚焦按钮时保留原生空格激活
      if (this.stage === 'WARMUP') {
        ev.preventDefault();
        this.enterOpeningScreen();
      } else if (this.stage === 'OPENING') {
        ev.preventDefault();
        this.startShow();
      } else if (this.stage === 'PLAYING') {
        ev.preventDefault();
        this.togglePlay();
      }
      return;
    }

    if (ev.key === 'Enter') {
      if (onButtonOrLink) return;
      if (this.stage === 'WARMUP') {
        ev.preventDefault();
        this.enterOpeningScreen();
      } else if (this.stage === 'OPENING') {
        ev.preventDefault();
        this.startShow();
      }
    }
  };

  // ================================================================ 持久化与数据辅助

  private saveConfigSoon(): void {
    if (!this.initialized || this.clearing) return;
    if (this.saveConfigTimer !== null) window.clearTimeout(this.saveConfigTimer);
    this.saveConfigTimer = window.setTimeout(() => {
      this.saveConfigTimer = null;
      this.saveConfigNow();
    }, 250);
  }

  private saveConfigNow(): void {
    if (this.saveConfigTimer !== null) {
      window.clearTimeout(this.saveConfigTimer);
      this.saveConfigTimer = null;
    }
    if (this.clearing) return;
    repo.saveMeta('flowConfig', this.config).catch((err) => {
      console.warn('保存流程配置失败', err);
    });
  }

  private persistStateNow(overrides?: { currentTime?: number }): void {
    if (!this.initialized || this.clearing) return;
    const snap = this.player.getSnapshot();
    const mediaActive = this.stage === 'PLAYING'
      && !!this.currentProgramId
      && snap.programId === this.currentProgramId
      && (snap.kind === 'audio' || snap.kind === 'video')
      && !snap.loading && !snap.error;
    let currentTime = 0;
    if (overrides && overrides.currentTime !== undefined) currentTime = overrides.currentTime;
    else if (mediaActive) currentTime = snap.currentTime || 0;
    this.state = {
      stage: this.stage,
      currentProgramId: this.stage === 'PLAYING' ? this.currentProgramId : null,
      currentTime,
      endingClosed: this.stage === 'ENDING' ? this.endingClosed : false,
      audioOnly: this.audioOnly,
      interludeOwnerId: this.stage === 'INTERLUDE' ? this.interludeOwnerId : null,
      pendingProgramId: this.stage === 'INTERLUDE' ? this.interludeCursorId : null,
    };
    this.lastStateSaveAt = Date.now();
    repo.saveMeta('appState', this.state).catch(() => { /* 忽略持久化失败 */ });
  }

  private persistStateThrottled(minIntervalMs: number): void {
    if (!this.initialized || this.clearing) return;
    const now = Date.now();
    if (now - this.lastStateSaveAt < minIntervalMs) return;
    this.persistStateNow();
  }

  private flushPersistence(): void {
    if (!this.initialized || this.clearing) return;
    this.saveConfigNow();
    this.persistStateNow();
  }

  private sortPrograms(): void {
    this.programs.sort((a, b) => a.order - b.order || a.addedAt - b.addedAt);
    this.orderedCache = null;
  }

  private invalidateOrder(): void {
    this.orderedCache = null;
  }

  private rebuildCaches(): void {
    this.programMap.clear();
    this.supportMap.clear();
    this.interludeMarkerIds.clear();
    for (let i = 0; i < this.programs.length; i++) {
      const p = this.programs[i];
      this.programMap.set(p.id, p);
      this.supportMap.set(p.id, detectSupport(p));
      if (Array.isArray(p.interludeIds)) {
        for (let j = 0; j < p.interludeIds.length; j++) this.interludeMarkerIds.add(p.interludeIds[j]);
      }
    }
    this.orderedCache = null;
  }

  private maxOrder(): number {
    let max = 0;
    for (let i = 0; i < this.programs.length; i++) {
      if (this.programs[i].order > max) max = this.programs[i].order;
    }
    return max;
  }

  private makeProgramId(): string {
    this.idSeq++;
    return 'p_' + Date.now().toString(36) + '_' + this.idSeq.toString(36) + '_' + Math.floor(Math.random() * 0xffffff).toString(36);
  }

  /** 播放顺序中的前后可播放节目（跳过「跳转新窗口」类型的网页节目） */
  private getAdjacent(id: string, dir: -1 | 1): Program | null {
    const list = this.getPlayablePrograms();
    const idx = list.findIndex((p) => p.id === id);
    if (idx === -1) return null;
    const target = idx + dir;
    return target >= 0 && target < list.length ? list[target] : null;
  }

  private renderAll(): void {
    if (!this.initialized) return;
    this.stageView.render();
    this.programList.render();
    this.panels.updateChrome();
  }

  /** 兼容未使用的导入辅助引用（保持 tree-shaking 明确） */
  static describeStage(stage: Stage): string {
    const labels: Record<Stage, string> = { WARMUP: '暖场屏', OPENING: '开场屏', PLAYING: '演出中', INTERLUDE: '过场', ENDING: '结束屏' };
    return labels[stage];
  }
}

const application = new StageApp();
// 暴露实例便于调试与自动化验证（不影响正常使用）
(window as any).__stageApp = application;
void application.init().catch((err) => {
  console.error(err);
  toast('初始化失败：' + errMessage(err), 'error', 8000);
});
