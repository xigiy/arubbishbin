// 舞台悬浮窗：一个可拖动的悬浮窗支持三种模式：
//   collapsed 收起（贴边把手）：只露出一条贴边小手柄，点击展开到上次模式；
//   mini      简化（迷你控制条）：只保留上一个 / 播放暂停 / 下一个等按钮，以及「详细」「收起」；
//   full      详细（表单控制台）：实时运行概览 + 节目单 / 导入 / 流程设置 / 播放设置 / 缓存管理。
// 简化与详细共用同一个窗口元素，各自记住拖动位置；贴边把手单独记住贴在哪一侧与高度。

import type { AppApi } from '../appTypes';
import { ROLE_CONFIG_KEY, ROLE_LABEL, STAGE_LABEL, TYPE_LABEL, isScreenAssetProgram } from '../constants';
import type { PanelMode, PanelSection, Program, RoleName, Stage } from '../types';
import { formatBytes, formatTime, setText } from '../utils';
import { byId, clearNode, E } from './dom';
import { bindEdgeHandle, bindFloatWindow, type EdgeHandle, type FloatWindowHandle } from './floatWindow';
import { renderImportPanel } from './importPanel';
import { renderFlowPanel } from './flowPanel';
import { renderCachePanel } from './cachePanel';
import { renderSettingsPanel } from './settingsPanel';

export interface PanelController {
  /** 缓存面板：外部删除节目后重新渲染 */
  refresh?: () => void;
  /** 流程面板：同步「试听 / 停止试听」按钮状态 */
  setPreviewRole?: (role: RoleName | null) => void;
  /** 面板内容被销毁时的清理钩子（如卸载设备列表监听） */
  onClose?: () => void;
}

export const FORM_SECTIONS: Array<{ name: PanelSection; label: string }> = [
  { name: 'programs', label: '节目单' },
  { name: 'import', label: '导入' },
  { name: 'flow', label: '流程设置' },
  { name: 'settings', label: '播放设置' },
  { name: 'cache', label: '缓存管理' },
];

const FORM_TITLES: Record<PanelSection, string> = {
  programs: '节目单',
  import: '导入节目',
  flow: '流程设置',
  settings: '播放设置',
  cache: '缓存管理',
};

const MODE_STORAGE_KEY = 'stage-player.panel.mode';
const LAST_STORAGE_KEY = 'stage-player.panel.last';
const MINI_FLOAT_KEY = 'stage-player.float.mini';
const FULL_FLOAT_KEY = 'stage-player.float.full';
const PEEK_STORAGE_KEY = 'stage-player.float.peek';

interface MiniRefs {
  prev: HTMLButtonElement;
  play: HTMLButtonElement;
  next: HTMLButtonElement;
  openFull: HTMLButtonElement;
  collapse: HTMLButtonElement;
  badge: HTMLElement;
  title: HTMLElement;
  sub: HTMLElement;
}

interface StatusRefs {
  stage: HTMLElement;
  state: HTMLElement;
  progressText: HTMLElement;
  volume: HTMLElement;
  progressFill: HTMLElement;
  current: HTMLElement;
  currentPath: HTMLElement;
  nextNote: HTMLElement;
  role: HTMLElement;
  prev: HTMLButtonElement;
  play: HTMLButtonElement;
  nextBtn: HTMLButtonElement;
  stop: HTMLButtonElement;
  mute: HTMLButtonElement;
  counts: HTMLElement;
}

export class PanelManager {
  /** 当前模式 */
  private mode: PanelMode;
  /** 收起后点击贴边把手要展开到的模式 */
  private lastExpanded: 'mini' | 'full';
  private mounted = false;
  /** 当前高亮 / 最近停留的表单分区（由滚动位置与目录点击共同维护） */
  private active: PanelSection = 'programs';
  private controllers: PanelController[] = [];
  private readonly float: { mini: FloatWindowHandle; full: FloatWindowHandle };
  private readonly peekHandle: EdgeHandle;
  private readonly mini: MiniRefs;
  private readonly status: StatusRefs;
  private readonly peekEl: HTMLElement;
  private readonly fullDrag: HTMLElement;
  private readonly miniDrag: HTMLElement;
  private lastProgressWidth = -1;
  private lastMiniKey = '';

  constructor(
    private readonly app: AppApi,
    private readonly win: HTMLElement,
    private readonly body: HTMLElement,
    private readonly closeBtn: HTMLElement,
    private readonly sectionsEl: HTMLElement,
    private readonly navEl: HTMLElement
  ) {
    this.mode = this.readStoredMode();
    this.lastExpanded = this.readStoredLast(this.mode);
    this.peekEl = byId('panel-peek');
    this.fullDrag = (win.querySelector('[data-full-drag]') as HTMLElement | null) || win;
    this.miniDrag = (win.querySelector('[data-mini-drag]') as HTMLElement | null) || win;

    this.mini = {
      prev: byId<HTMLButtonElement>('mini-prev'),
      play: byId<HTMLButtonElement>('mini-play'),
      next: byId<HTMLButtonElement>('mini-next'),
      openFull: byId<HTMLButtonElement>('mini-open-full'),
      collapse: byId<HTMLButtonElement>('mini-collapse'),
      badge: byId('mini-stage-badge'),
      title: byId('mini-title'),
      sub: byId('mini-sub'),
    };
    this.status = {
      stage: byId('status-stage'),
      state: byId('status-state'),
      progressText: byId('status-progress-text'),
      volume: byId('status-volume'),
      progressFill: byId('status-progress-fill'),
      current: byId('status-current'),
      currentPath: byId('status-current-path'),
      nextNote: byId('status-next-note'),
      role: byId('status-role'),
      prev: byId<HTMLButtonElement>('status-prev'),
      play: byId<HTMLButtonElement>('status-play'),
      nextBtn: byId<HTMLButtonElement>('status-next-btn'),
      stop: byId<HTMLButtonElement>('status-stop'),
      mute: byId<HTMLButtonElement>('status-mute'),
      counts: byId('status-counts'),
    };

    // 简化与详细共用窗口元素，但分别记忆位置（切换模式时窗口尺寸不同）
    this.float = {
      mini: bindFloatWindow(win, this.miniDrag, MINI_FLOAT_KEY),
      full: bindFloatWindow(win, this.fullDrag, FULL_FLOAT_KEY),
    };
    this.peekHandle = bindEdgeHandle(this.peekEl, {
      storageKey: PEEK_STORAGE_KEY,
      defaultSide: 'right',
      onActivate: () => this.expandFromPeek(),
    });

    // 模式切换
    this.closeBtn.addEventListener('click', () => this.collapse());
    byId('panel-to-mini').addEventListener('click', () => this.showMini());
    this.mini.openFull.addEventListener('click', () => this.open());
    this.mini.collapse.addEventListener('click', () => this.collapse());

    // 简化控制条：上一个 / 播放暂停 / 下一个
    this.mini.prev.addEventListener('click', () => this.app.prevProgram());
    this.mini.play.addEventListener('click', () => this.handlePlayAction());
    this.mini.next.addEventListener('click', () => this.app.nextProgram());

    // 详细模式实时概览里的快捷控制
    this.status.prev.addEventListener('click', () => this.app.prevProgram());
    this.status.play.addEventListener('click', () => this.handlePlayAction());
    this.status.nextBtn.addEventListener('click', () => this.app.nextProgram());
    this.status.stop.addEventListener('click', () => this.app.stopCurrent());
    this.status.mute.addEventListener('click', () => this.app.toggleMute());

    // 表单顶部的目录：点击后滚动到对应分区（所有分区始终同时存在于同一个表单里）
    this.navEl.addEventListener('click', (ev) => {
      const target = ev.target instanceof Element ? ev.target.closest('[data-jump]') : null;
      if (!target) return;
      const name = target.getAttribute('data-jump') as PanelSection | null;
      if (name && FORM_SECTIONS.some((s) => s.name === name)) this.jumpTo(name);
    });
    // 滚动时同步目录高亮
    this.body.addEventListener('scroll', () => this.syncActiveFromScroll(), { passive: true });

    this.applyModeDom();
    this.updateChrome();
  }

  // ---------------------------------------------------------------- 模式与对外接口

  getMode(): PanelMode {
    return this.mode;
  }

  /** 是否处于详细模式（键盘 Esc 拦截等旧语义仍以「详细窗口打开」为准） */
  isOpen(): boolean {
    return this.mode === 'full';
  }

  getActiveSection(): PanelSection {
    return this.active;
  }

  /** 初次加载时恢复上次模式（完整模式会挂载动态表单分区）；在 App 初始化完成后调用 */
  restoreMode(): void {
    this.applyModeDom();
    if (this.mode === 'full') {
      this.mountSections();
      this.float.full.applyStored();
      this.scrollToSection(this.active);
    } else if (this.mode === 'mini') {
      this.float.mini.applyStored();
    } else {
      this.peekHandle.applyStored();
    }
    this.updateChrome();
  }

  /** 切换到详细模式并定位到指定分区（已打开时只滚动，不重建内容） */
  open(section?: PanelSection): void {
    const target = section || this.active || 'programs';
    this.setMode('full', { section: target });
  }

  /** 切换到简化控制条；notify=false 用于程序性切换（如开始播放节目） */
  showMini(opts: { notify?: boolean } = {}): void {
    this.setMode('mini', opts);
  }

  /** 收起为贴边把手 */
  collapse(opts: { notify?: boolean } = {}): void {
    this.setMode('collapsed', opts);
  }

  /** 兼容旧入口：关闭详细窗口（回到简化控制条） */
  close(): void {
    this.showMini();
  }

  /** 程序性收起：详细模式折叠为简化条，其他模式保持不变 */
  dismiss(): void {
    if (this.mode === 'full') this.setMode('mini', { notify: false });
    else this.updateChrome();
  }

  /** 节目单入口语义：详细模式且停在该分区时折叠为简化条；否则展开并定位 */
  toggle(section: PanelSection): void {
    if (this.mode === 'full' && this.active === section) {
      this.showMini();
      return;
    }
    this.open(section);
  }

  /** 节目列表或配置变化后，重新渲染窗口内的动态表单分区并保留滚动位置 */
  refreshIfOpen(): void {
    if (this.mode === 'full' && this.mounted) {
      const scroll = this.body.scrollTop;
      this.mountSections();
      this.body.scrollTop = scroll;
    }
    this.updateChrome();
  }

  setPreviewRole(role: RoleName | null): void {
    for (let i = 0; i < this.controllers.length; i++) {
      const ctrl = this.controllers[i];
      if (ctrl.setPreviewRole) ctrl.setPreviewRole(role);
    }
    this.updateChrome();
  }

  /** 刷新简化控制条、详细概览与贴边把手的状态显示（cheap：只在文本变化时写 DOM） */
  updateChrome(): void {
    const app = this.app;
    const stage = app.getStage();
    const hasPrograms = app.getPrograms().length > 0;
    const config = app.getConfig();
    const snap = app.getSnapshot();
    const current = app.getCurrentProgram();
    const endingClosed = app.isEndingClosed();

    const stagePrograms = app.getStagePrograms();
    // 可播放节目（跳过「跳转新窗口」型网页），供节目序号、上一个 / 下一个与节目 0 衔接使用
    const playablePrograms = stagePrograms.filter((p) => !(p.type === 'web' && p.openMode === 'window'));
    const hasWarmupStage = app.getRolePool('warmup').length > 0 || !!config.warmupHtmlId;
    const ordered = app.getOrderedPrograms();
    const screenCount = ordered.filter(isScreenAssetProgram).length;
    const roleCount = Math.max(0, ordered.length - stagePrograms.length - screenCount);
    let cacheBytes = 0;
    for (let i = 0; i < ordered.length; i++) cacheBytes += ordered[i].size || 0;
    const groupSet: Record<string, true> = {};
    let groupCount = 0;
    for (let i = 0; i < stagePrograms.length; i++) {
      const g = stagePrograms[i].group;
      if (!groupSet[g]) {
        groupSet[g] = true;
        groupCount++;
      }
    }

    const mediaActive = stage === 'PLAYING' && (snap.kind === 'audio' || snap.kind === 'video');
    const mediaReady = mediaActive && !snap.loading && !snap.error;
    const duration = mediaReady && isFinite(snap.duration) && snap.duration > 0 ? snap.duration : 0;
    const curTime = mediaReady ? snap.currentTime : 0;
    const isPlaying = mediaReady && !snap.paused && !snap.ended;

    let stateText = '等待导入';
    let miniTitle = '舞台播放器';
    let miniSub = '未导入节目';
    let currentTitle = '暂无节目';
    let currentPath = '先导入文件夹或压缩包，或添加网页节目';
    let progressText = '--:-- / --:--';
    let progressPct = 0;
    let volumeText = '音量 —';
    let nextNote = '上一个 / 下一个：—';
    let playGlyph = '▶︎';
    let playLabel = stage === 'WARMUP' ? '进入开场屏' : stage === 'INTERLUDE' ? '等待点播' : stage === 'ENDING' ? '已结束' : '播放';
    let playAction: 'import' | 'start' | 'toggle' | null = null;
    let canPrev = snap.hasPrev;
    let canNext = snap.hasNext;
    let canStop = false;
    let canMute = false;
    let muteText = '静音';

    if (!hasPrograms) {
      stateText = '等待导入';
      miniSub = '未导入节目，点击「详细」导入';
      playAction = 'import';
      playLabel = '导入素材';
      playGlyph = '＋';
    } else if (stage === 'WARMUP') {
      const ui = app.getWarmupUi();
      if (ui.hint) stateText = '点击任意处开启声音';
      else if (ui.musicPlaying) stateText = '暖场音乐播放中';
      else if (ui.musicPaused && ui.countdownDone) stateText = '倒计时结束 · 暖场音乐已暂停';
      else if (ui.playlistDone) stateText = '暖场音乐已播完';
      else if (ui.musicPaused) stateText = '暖场音乐已暂停';
      else stateText = '等待进入开场屏';
      const warmTitle = app.renderText(config.warmupTitle) || '暖场屏';
      miniTitle = warmTitle;
      miniSub = `暖场屏（节目 0） · ${stateText}`;
      currentTitle = `${warmTitle}（暖场屏 · 节目 0）`;
      currentPath = '暖场屏视作节目 0（不占节目序号）· 下一个进入开场屏；可在「流程设置」调整标题、背景、顺序播放、倒计时与自定义 HTML';
      if (ui.hasTrack) volumeText = `暖场音量 ${ui.volume}%${ui.muted ? '（已静音）' : ''}`;
      else if (ui.countdownTotal > 0) volumeText = '暖场音量 —';
      playAction = 'start';
      playLabel = '进入开场屏';
      const warmParts: string[] = [];
      if (ui.countdownTotal > 0) warmParts.push(ui.countdownDone ? '倒计时已结束' : `倒计时剩 ${formatTime(ui.countdownRemaining)}`);
      if (ui.trackCount > 0) warmParts.push(`暖场曲目 ${ui.trackCount} 首${ui.currentName ? ' · 当前「' + ui.currentName + '」' : ''}`);
      warmParts.push('下一个：进入开场屏（节目 0）');
      nextNote = warmParts.join(' · ');
    } else if (stage === 'OPENING') {
      const audioUi = app.getOpeningAudioUi();
      if (audioUi.hint) stateText = '点击任意处开启声音';
      else if (audioUi.hasTrack) stateText = '开场音乐播放中';
      else stateText = '等待开始';
      const openTitle = app.renderText(config.openingTitle) || '开场屏';
      miniTitle = openTitle;
      miniSub = `开场屏（节目 0） · ${stateText}`;
      currentTitle = `${openTitle}（开场屏 · 节目 0）`;
      currentPath = '开场屏视作节目 0（不占节目序号）· 上一个回暖场屏（若启用），下一个开始晚会；可在「流程设置」调整标题、背景、自定义 HTML 与角色音乐';
      if (audioUi.hasTrack) {
        volumeText = `${ROLE_LABEL[audioUi.role].replace('音乐', '')}音量 ${audioUi.volume}%${audioUi.muted ? '（已静音）' : ''}`;
      }
      playAction = 'start';
      playLabel = '开始晚会';
      const firstPlayable = playablePrograms[0] || null;
      nextNote = `节目 0（不计入序号） · 上一个：${hasWarmupStage ? '暖场屏（节目 0）' : '—'} · 下一个：开始晚会${firstPlayable ? ` → 「${firstPlayable.name}」` : ''} · 普通节目 ${stagePrograms.length} 个`;
    } else if (stage === 'PLAYING') {
      canStop = true;
      canPrev = snap.hasPrev;
      canNext = snap.hasNext;
      const name = current ? current.name : '—';
      const typeLabel = current ? TYPE_LABEL[current.type] : '';
      if (!current) {
        stateText = '等待节目';
        miniTitle = '演出中';
        miniSub = '未选择节目';
        currentTitle = '—';
        currentPath = '';
      } else {
        if (snap.loading) stateText = snap.fallbackActive ? 'ffmpeg 解析中…' : '加载中…';
        else if (snap.error) stateText = '播放失败';
        else if (snap.blocked) stateText = '等待点击继续';
        else if (!mediaActive) stateText = current.type === 'image' ? '图片展示中' : current.type === 'html' ? 'HTML 展示中' : '网页展示中';
        else if (snap.ended) stateText = '已播完';
        else if (snap.paused) stateText = '已暂停';
        else stateText = snap.fallbackUsed ? '正在播放（ffmpeg 解析）' : '正在播放';

        miniTitle = name;
        miniSub = snap.loading
          ? (snap.fallbackActive
            ? `${typeLabel} · ffmpeg 解析中${snap.fallbackProgress > 0 && snap.fallbackProgress < 1 ? ' ' + Math.round(snap.fallbackProgress * 100) + '%' : '…'}`
            : `${typeLabel} · 加载中…`)
          : snap.error
            ? `${typeLabel} · 播放失败`
            : (mediaReady && duration > 0
              ? `${typeLabel} · ${formatTime(curTime)} / ${formatTime(duration)}`
              : `${typeLabel} · ${stateText}`);
        currentTitle = `${name}（${typeLabel}${current.size > 0 ? ' · ' + formatBytes(current.size) : ''}）`;
        currentPath = current.type === 'web' ? (current.url || current.relativePath || '—') : (current.relativePath || '—');
        if (mediaReady) {
          progressText = `${formatTime(curTime)} / ${duration > 0 ? formatTime(duration) : '--:--'}`;
          progressPct = duration > 0 ? Math.min(100, Math.max(0, (curTime / duration) * 100)) : 0;
          playAction = 'toggle';
          playGlyph = isPlaying ? '❚❚' : '▶︎';
          playLabel = isPlaying ? '暂停' : '播放';
          canMute = true;
          muteText = snap.muted ? '取消静音' : '静音';
          volumeText = snap.muted ? '音量 已静音' : `音量 ${Math.round(snap.volume * 100)}%`;
        } else {
          playGlyph = '▶︎';
          playLabel = '播放';
          volumeText = '音量 —';
        }
      }

      // 前 / 后相邻节目（跳过「跳转新窗口」网页，与上一曲 / 下一曲逻辑一致）
      let prevP: Program | null = null;
      let nextP: Program | null = null;
      let positionText = '';
      let currentIdx = -1;
      if (current) {
        currentIdx = playablePrograms.findIndex((p) => p.id === current.id);
        if (currentIdx !== -1) {
          prevP = currentIdx > 0 ? playablePrograms[currentIdx - 1] : null;
          nextP = currentIdx < playablePrograms.length - 1 ? playablePrograms[currentIdx + 1] : null;
          positionText = `第 ${currentIdx + 1} / ${playablePrograms.length} 个`;
        }
      }
      const prevLabel = prevP ? prevP.name : (currentIdx === 0 ? '开场屏（节目 0）' : '—');
      nextNote = `上一个：${prevLabel} · 下一个：${nextP ? nextP.name : '—'}${positionText ? ' · ' + positionText : ''}`;
    } else if (stage === 'INTERLUDE') {
      canPrev = snap.hasPrev;
      canNext = snap.hasNext;
      const cursor = app.getCursorProgram();
      const interludeTitle = app.renderText(config.interludeTitle || config.openingTitle) || '晚会';
      stateText = app.getActiveRole() === 'interlude' ? '过场音乐播放中' : '等待点播节目';
      miniTitle = '过场';
      currentTitle = '过场画面';
      if (cursor) {
        const idx = playablePrograms.findIndex((p) => p.id === cursor.id);
        const position = idx !== -1 ? `第 ${idx + 1} / ${playablePrograms.length} 个` : '';
        const prevHint = idx === 0 ? '返回开场屏（节目 0）' : '移回上一节目';
        miniSub = `${interludeTitle} · 当前位置：${cursor.name}`;
        currentTitle = `过场画面 · 当前位置：${cursor.name}（${TYPE_LABEL[cursor.type]}）`;
        currentPath = `下一个将播放：${cursor.url || cursor.relativePath}${position ? ' · ' + position : ''}`;
        nextNote = `当前位置：${cursor.name}${position ? '（' + position + '）' : ''} · 「下一个」开始播放 · 「上一个」${prevHint}`;
      } else {
        miniSub = `${interludeTitle} · 等待点播节目`;
        currentPath = '过场画面正在显示 · 在节目单中点击节目开始播放';
        nextNote = `节目单：${stagePrograms.length} 个普通节目待点播（点选节目或点「下一个」）`;
      }
    } else {
      // ENDING
      stateText = endingClosed ? '晚会已关闭' : '结束屏';
      const endTitle = app.renderText(config.endingTitle) || '结束屏';
      miniTitle = endTitle;
      miniSub = endingClosed ? '晚会已关闭 · 黑屏' : '结束屏';
      currentTitle = endTitle;
      currentPath = endingClosed ? '已关闭晚会（黑屏），可点击「显示结束屏」重新打开' : '结束屏 · 播放结束音乐';
      nextNote = `全部 ${stagePrograms.length} 个节目已播完`;
    }

    // 当前正在播放的角色音乐（试听优先）
    const activeRole: RoleName | null = app.getActiveRole();
    let roleText = '角色音乐：未播放';
    if (activeRole) {
      const previewing = app.getPreviewRole() === activeRole;
      const track = app.getRoleProgram(activeRole);
      roleText = `${previewing ? '试听中' : '角色音乐'}：${ROLE_LABEL[activeRole]}${track ? '《' + track.name + '》' : ''}`;
      if (volumeText === '音量 —') {
        const v = config[ROLE_CONFIG_KEY[activeRole]].volume;
        volumeText = `${ROLE_LABEL[activeRole].replace('音乐', '')}音量 ${v}%`;
      }
    }

    const countsText = `普通节目 ${stagePrograms.length} 个 · 分组 ${groupCount} 个${screenCount ? ` · 屏幕素材 ${screenCount} 个` : ''} · 角色音乐 ${roleCount} 首 · 缓存 ${formatBytes(cacheBytes)}`;

    // 上一个 / 下一个按钮提示：暖场屏与开场屏视作节目 0，与节目 1 前后衔接
    let prevTitle = '将当前位置移到上一个节目并进入过场屏';
    let nextTitle = '将当前位置移到下一个节目并进入过场屏';
    if (stage === 'WARMUP') {
      prevTitle = '已是第一个环节（暖场屏，节目 0）';
      nextTitle = '下一个：进入开场屏（节目 0）';
    } else if (stage === 'OPENING') {
      prevTitle = hasWarmupStage ? '上一个：返回暖场屏（节目 0）' : '已是第一个环节（开场屏，节目 0）';
      nextTitle = '下一个：开始晚会';
    } else if (stage === 'INTERLUDE') {
      const cursor = app.getCursorProgram();
      const cidx = cursor ? playablePrograms.findIndex((p) => p.id === cursor.id) : -1;
      prevTitle = cidx === 0 ? '上一个：返回开场屏（节目 0）' : '把当前位置移到上一个节目（仍停在过场屏）';
      nextTitle = '开始播放当前位置节目';
    } else if (stage === 'PLAYING') {
      const pidx = current ? playablePrograms.findIndex((p) => p.id === current.id) : -1;
      prevTitle = pidx === 0 ? '上一个：返回开场屏（节目 0）' : '将当前位置移到上一个节目并进入过场屏';
      nextTitle = '将当前位置移到下一个节目并进入过场屏';
    }

    // ---- 应用：简化控制条
    this.applyStagePill(this.mini.badge, hasPrograms, stage);
    setText(this.mini.title, miniTitle);
    setText(this.mini.sub, miniSub);
    this.mini.prev.disabled = !canPrev;
    this.mini.next.disabled = !canNext;
    this.mini.prev.title = prevTitle;
    this.mini.next.title = nextTitle;
    this.mini.prev.setAttribute('aria-label', prevTitle);
    this.mini.next.setAttribute('aria-label', nextTitle);
    this.mini.play.disabled = !playAction;
    setText(this.mini.play, playGlyph);
    const playHint = playAction === 'import'
      ? '导入文件夹或压缩包'
      : playAction === 'start'
        ? `${playLabel}（空格）`
        : playAction === 'toggle'
          ? (isPlaying ? '暂停（空格）' : '播放（空格）')
          : '当前阶段无播放控制';
    this.mini.play.title = playHint;
    this.mini.play.setAttribute('aria-label', playHint);

    // ---- 应用：详细概览
    this.applyStagePill(this.status.stage, hasPrograms, stage);
    setText(this.status.state, stateText);
    setText(this.status.progressText, progressText);
    setText(this.status.volume, volumeText);
    setText(this.status.current, currentTitle);
    setText(this.status.currentPath, currentPath);
    setText(this.status.nextNote, nextNote);
    setText(this.status.role, roleText);
    setText(this.status.counts, countsText);
    const pct = Math.round(progressPct * 10) / 10;
    if (pct !== this.lastProgressWidth) {
      this.lastProgressWidth = pct;
      this.status.progressFill.style.width = pct + '%';
    }
    this.status.prev.disabled = !canPrev;
    this.status.nextBtn.disabled = !canNext;
    this.status.prev.title = prevTitle;
    this.status.nextBtn.title = nextTitle;
    this.status.prev.setAttribute('aria-label', prevTitle);
    this.status.nextBtn.setAttribute('aria-label', nextTitle);
    this.status.stop.disabled = !canStop;
    this.status.mute.disabled = !canMute;
    setText(this.status.mute, muteText);
    this.status.play.disabled = !playAction;
    setText(this.status.play, `${playGlyph} ${playLabel}`);
    this.status.play.title = playHint;
    this.status.play.setAttribute('aria-label', playHint);

    // ---- 应用：贴边把手阶段圆点
    this.peekEl.dataset.stage = hasPrograms ? stage : 'EMPTY';
    this.peekEl.setAttribute('aria-label', `展开舞台控制台（${hasPrograms ? STAGE_LABEL[stage] : '待导入'}）`);

    // 简化条默认停靠右下；开场屏底部有音量工具条、视频播放时底部有视频控制条，需要抬高默认位置避免遮挡
    const lift = stage === 'PLAYING' && snap.kind === 'video' && !snap.loading && !snap.error
      ? 'video'
      : ((stage === 'OPENING' || stage === 'WARMUP') && hasPrograms ? 'opening' : '');
    if ((this.win.dataset.lift || '') !== lift) this.win.dataset.lift = lift;

    // 简化条是自适应宽度：内容变化导致变宽时，若之前被拖到靠近右边缘，需要重新拉回视口内
    const miniKey = this.mode + '|' + (this.mini.badge.textContent || '') + '|' + miniTitle + '|' + miniSub + '|' + playGlyph;
    if (miniKey !== this.lastMiniKey) {
      this.lastMiniKey = miniKey;
      if (this.mode === 'mini') this.float.mini.clamp();
    }
  }

  // ---------------------------------------------------------------- 内部

  private handlePlayAction(): void {
    const app = this.app;
    if (!app.hasPrograms()) {
      app.triggerImport();
      return;
    }
    const stage = app.getStage();
    if (stage === 'WARMUP') {
      app.enterOpeningScreen();
      return;
    }
    if (stage === 'OPENING') {
      app.startShow();
      return;
    }
    if (stage === 'PLAYING') app.togglePlay();
  }

  private applyStagePill(el: HTMLElement, hasPrograms: boolean, stage: Stage): void {
    el.classList.remove('stage-empty', 'stage-warmup', 'stage-opening', 'stage-playing', 'stage-interlude', 'stage-ending');
    if (!hasPrograms) {
      setText(el, '待导入');
      el.classList.add('stage-empty');
      return;
    }
    setText(el, STAGE_LABEL[stage]);
    el.classList.add('stage-' + stage.toLowerCase());
  }

  private expandFromPeek(): void {
    if (this.mode !== 'collapsed') return;
    if (this.lastExpanded === 'full') this.setMode('full', { section: this.active });
    else this.setMode('mini');
  }

  private setMode(mode: PanelMode, opts: { section?: PanelSection; notify?: boolean } = {}): void {
    const prev = this.mode;
    const notify = opts.notify !== false;

    if (prev === mode) {
      if (mode === 'full') {
        if (!this.mounted) {
          this.mountSections();
          if (notify) this.app.onPanelOpened();
        }
        const target = opts.section || this.active;
        this.setActive(target);
        this.scrollToSection(target);
        this.float.full.applyStored();
        this.updateChrome();
      }
      return;
    }

    // 离开详细模式：先通知应用停止试听 / 恢复阶段音乐，再销毁动态表单分区
    if (prev === 'full') {
      if (notify) this.app.onPanelClosed();
      this.destroyControllers();
      clearNode(this.sectionsEl);
      this.mounted = false;
    }

    if (mode === 'mini' || mode === 'full') {
      this.lastExpanded = mode;
      this.saveLast(mode);
    }
    this.mode = mode;
    this.saveMode(mode);
    this.applyModeDom();

    if (mode === 'full') {
      this.mountSections();
      const target = opts.section || this.active;
      this.setActive(target);
      // 内容挂载后窗口尺寸才稳定，此时再恢复 / 限制位置
      this.float.full.applyStored();
      this.scrollToSection(target);
      this.updateChrome();
      if (notify) this.app.onPanelOpened();
    } else if (mode === 'mini') {
      this.float.mini.applyStored();
      this.updateChrome();
    } else {
      this.peekHandle.applyStored();
      this.updateChrome();
    }
  }

  private applyModeDom(): void {
    this.win.dataset.mode = this.mode;
    const visible = this.mode === 'mini' || this.mode === 'full';
    this.win.classList.toggle('is-open', visible);
    this.win.setAttribute('aria-hidden', visible ? 'false' : 'true');
    const peekVisible = this.mode === 'collapsed';
    this.peekEl.classList.toggle('is-hidden', !peekVisible);
    this.peekEl.setAttribute('aria-hidden', peekVisible ? 'false' : 'true');
  }

  private readStoredMode(): PanelMode {
    try {
      const raw = window.localStorage.getItem(MODE_STORAGE_KEY);
      if (raw === 'collapsed' || raw === 'mini' || raw === 'full') return raw;
    } catch (err) {
      /* ignore */
    }
    return 'mini';
  }

  private readStoredLast(mode: PanelMode): 'mini' | 'full' {
    if (mode === 'full') return 'full';
    if (mode === 'mini') return 'mini';
    try {
      const raw = window.localStorage.getItem(LAST_STORAGE_KEY);
      if (raw === 'full' || raw === 'mini') return raw;
    } catch (err) {
      /* ignore */
    }
    return 'mini';
  }

  private saveMode(mode: PanelMode): void {
    try {
      window.localStorage.setItem(MODE_STORAGE_KEY, mode);
    } catch (err) {
      /* ignore */
    }
  }

  private saveLast(mode: 'mini' | 'full'): void {
    try {
      window.localStorage.setItem(LAST_STORAGE_KEY, mode);
    } catch (err) {
      /* ignore */
    }
  }

  private destroyControllers(): void {
    const list = this.controllers;
    this.controllers = [];
    for (let i = 0; i < list.length; i++) {
      const ctrl = list[i];
      if (ctrl && ctrl.onClose) {
        try { ctrl.onClose(); } catch (err) { /* ignore */ }
      }
    }
  }

  /** 重建动态表单分区（导入 / 流程设置 / 播放设置 / 缓存管理）；节目单分区是静态骨架，由 ProgramList 自己更新 */
  private mountSections(): void {
    this.destroyControllers();
    clearNode(this.sectionsEl);
    this.controllers = [];

    const defs: Array<{
      name: PanelSection;
      render: (app: AppApi, body: HTMLElement) => PanelController;
    }> = [
      { name: 'import', render: renderImportPanel },
      { name: 'flow', render: renderFlowPanel },
      { name: 'settings', render: renderSettingsPanel },
      { name: 'cache', render: renderCachePanel },
    ];

    for (let i = 0; i < defs.length; i++) {
      const def = defs[i];
      const step = (i + 2 < 10 ? '0' : '') + (i + 2);
      const section = E('section', {
        class: 'form-section',
        id: 'section-' + def.name,
        'data-section': def.name,
        'aria-label': FORM_TITLES[def.name],
      },
        E('div', { class: 'form-section-head' },
          E('span', { class: 'form-step', text: step, 'aria-hidden': 'true' }),
          E('h2', { class: 'form-section-title', text: FORM_TITLES[def.name] })
        )
      );
      const content = E('div', { class: 'form-section-content' });
      section.appendChild(content);
      this.sectionsEl.appendChild(section);
      const ctrl = def.render(this.app, content);
      if (ctrl) this.controllers.push(ctrl);
    }

    this.mounted = true;
    this.setPreviewRole(this.app.getPreviewRole());
    this.applyNavState();
  }

  private scrollToSection(name: PanelSection): void {
    const el = this.win.querySelector('#section-' + name) as HTMLElement | null;
    if (!el) return;
    const maxScroll = Math.max(0, this.body.scrollHeight - this.body.clientHeight);
    const top = Math.min(maxScroll, Math.max(0, el.offsetTop - 6));
    this.body.scrollTop = top;
  }

  private jumpTo(name: PanelSection): void {
    this.setActive(name);
    this.scrollToSection(name);
  }

  private setActive(name: PanelSection): void {
    if (this.active === name) {
      this.applyNavState();
      return;
    }
    this.active = name;
    this.applyNavState();
  }

  private applyNavState(): void {
    const btns = this.navEl.querySelectorAll('[data-jump]');
    for (let i = 0; i < btns.length; i++) {
      const btn = btns[i] as HTMLElement;
      const active = btn.getAttribute('data-jump') === this.active;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-current', active ? 'true' : 'false');
    }
  }

  private syncActiveFromScroll(): void {
    if (this.mode !== 'full') return;
    const bodyTop = this.body.scrollTop + 28;
    let current: PanelSection = 'programs';
    for (let i = 0; i < FORM_SECTIONS.length; i++) {
      const name = FORM_SECTIONS[i].name;
      const el = this.win.querySelector('#section-' + name) as HTMLElement | null;
      if (el && el.offsetTop <= bodyTop) current = name;
    }
    // 滚动到最底部时高亮最后一个分区（末尾分区可能因为窗口高度限制无法顶到最上方）
    if (this.body.clientHeight > 0 && this.body.scrollTop + this.body.clientHeight >= this.body.scrollHeight - 4) {
      current = FORM_SECTIONS[FORM_SECTIONS.length - 1].name;
    }
    if (current !== this.active) {
      this.active = current;
      this.applyNavState();
    }
  }
}
