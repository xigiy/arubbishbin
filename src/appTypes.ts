// UI 组件与主应用之间的契约接口。UI 只通过 AppApi 读写状态，不直接操作 IndexedDB 或播放器。

import type {
  FlowConfig,
  PanelMode,
  PanelSection,
  PlayerSnapshot,
  Program,
  RoleName,
  RoleTrackConfig,
  Stage,
  SupportInfo,
} from './types';

export interface OpeningAudioUi {
  hasTrack: boolean;
  hint: boolean;
  muted: boolean;
  volume: number;
  /** 当前开场屏实际播放的角色：暖场音乐或开场音乐 */
  role: RoleName;
  roleLabel: string;
  /** 已点击「开始晚会」并正在播放开场音乐（再次点击 / 播完进入过场） */
  openingMusicActive: boolean;
  /** 正在播放暖场音乐（等待开始） */
  warmupActive: boolean;
}

/** 暖场屏（位于开场屏之前）运行状态 */
export interface WarmupUi {
  hasTrack: boolean;
  hint: boolean;
  muted: boolean;
  volume: number;
  roleLabel: string;
  /** 倒计时配置秒数（0 = 未启用） */
  countdownTotal: number;
  /** 倒计时剩余秒数 */
  countdownRemaining: number;
  /** 倒计时已结束（已暂停音乐或等待手动继续） */
  countdownDone: boolean;
  /** 暖场音乐当前暂停（倒计时结束暂停或自动播放被拦截之外的用户级暂停） */
  musicPaused: boolean;
  /** 暖场音乐正在出声 */
  musicPlaying: boolean;
  /** 暖场音乐候选首数 */
  trackCount: number;
  /** 顺序播放模式已播完整个列表（未开循环） */
  playlistDone: boolean;
  /** 当前播放的暖场曲名（没有则为空字符串） */
  currentName: string;
}

export interface AppApi {
  // ---------- 只读状态 ----------
  getPrograms(): Program[];
  /** 按分组展示顺序展开后的全部节目（含角色音乐，用于缓存管理、角色选择等） */
  getOrderedPrograms(): Program[];
  /** 节目单中实际展示的普通节目（已排除角色音乐；上一曲/下一曲、自动连播以此为准） */
  getStagePrograms(): Program[];
  getProgram(id: string): Program | undefined;
  getConfig(): FlowConfig;
  getStage(): Stage;
  hasPrograms(): boolean;
  getCurrentProgram(): Program | null;
  /** 当前高亮位置：演出中为正在播放的节目；过场中为上一个 / 下一个箭头选中的待播节目；其他阶段为 null */
  getCursorProgram(): Program | null;
  /** 结束屏点击「关闭晚会」后的黑屏状态 */
  isEndingClosed(): boolean;
  getSnapshot(): PlayerSnapshot;
  getSupport(program: Program): SupportInfo;
  getRoleLabels(programId: string): string[];
  getRoleProgram(role: RoleName): Program | null;
  /** 某角色当前的全部候选曲目（用于节目单上的开场屏 / 结束屏摘要） */
  getRolePool(role: RoleName): Program[];
  canMoveProgram(id: string, dir: -1 | 1): boolean;
  /** 当前悬浮窗模式：收起贴边 / 简化 / 详细 */
  getPanelMode(): PanelMode;
  /** 是否处于详细模式（全屏表单打开；简化与收起时为 false） */
  isPanelOpen(): boolean;
  /** 当前实际在播的角色音乐（试听优先）；没有则为 null */
  getActiveRole(): RoleName | null;
  getOpeningAudioUi(): OpeningAudioUi;
  getWarmupUi(): WarmupUi;
  isEndingAudioHintVisible(): boolean;
  getImageUrlFor(id: string | null): string | null;
  getOpeningHtmlUrl(): string | null;
  getWarmupHtmlUrl(): string | null;
  getEndingHtmlUrl(): string | null;
  getInterludeHtmlUrl(): string | null;
  /** 解析屏幕标题 / 副标题中的占位符（%节目名% 等） */
  renderText(template: string): string;
  /** 节目专属过场音乐候选（来自节目文件夹内标记子文件夹/标记前缀文件） */
  getProgramInterludes(programId: string): Program[];
  getPreviewRole(): RoleName | null;

  // ---------- 阶段与播放控制 ----------
  /** 暖场屏 → 开场屏 */
  enterOpeningScreen(): void;
  /** 倒计时暂停后继续播放暖场音乐 */
  resumeWarmupMusic(): void;
  startShow(): void;
  playProgram(id: string, opts?: { resumeTime?: number; audioOnly?: boolean; autoplay?: boolean }): void;
  prevProgram(): void;
  nextProgram(): void;
  stopCurrent(): void;
  retryCurrent(): void;
  togglePlay(): void;
  seekTo(time: number): void;
  toggleMute(): void;
  setVolume(volume: number): void;
  toggleAudioOnly(): void;
  requestEndShow(): Promise<void>;
  returnFromEnding(): void;
  closeEnding(): void;
  reopenEnding(): void;

  // ---------- 角色音乐与试听 ----------
  updateRole(role: RoleName, patch: Partial<RoleTrackConfig>): void;
  toggleRoleMute(): void;
  togglePreview(role: RoleName): void;

  // ---------- 配置 ----------
  updateConfig(patch: Partial<FlowConfig>): void;
  setAudioOutput(deviceId: string): Promise<void>;

  // ---------- 节目管理 ----------
  moveProgram(id: string, dir: -1 | 1): void;
  renameProgram(id: string): Promise<void>;
  deleteProgram(id: string): Promise<void>;
  addWebProgram(): Promise<void>;
  editWebProgram(id: string): Promise<void>;
  /** 二次确认后清空全部节目、缓存、流程配置与播放状态 */
  clearAll(): Promise<void>;

  // ---------- 表单式悬浮窗 ----------
  /** 打开控制台；传入分区则滚动定位到对应表单分区 */
  openPanel(section?: PanelSection): void;
  /** 用户关闭控制台（停止试听并恢复当前阶段音乐） */
  closePanel(): void;
  /** 角落入口：未打开则打开并定位；已打开且停留在该分区则收起 */
  togglePanel(section?: PanelSection): void;
  /** 由控制台在离开详细模式时回调：停止试听并恢复当前阶段音乐 */
  onPanelClosed(): void;
  /** 由控制台在进入详细模式时回调：刷新节目单与界面 */
  onPanelOpened(): void;
  toggleFullscreen(): void;
  /** 触发导入：folder = 文件夹（默认；浏览器不支持时自动回退压缩包）；archive = 压缩包兜底 */
  triggerImport(source?: 'folder' | 'archive'): void;
  /** 当前浏览器是否支持 webkitdirectory 文件夹选择 */
  isFolderImportSupported(): boolean;
  /** 播放错误时手动让 ffmpeg.wasm 解析当前视频 */
  retryWithFFmpeg(): void;

  toast(message: string, kind?: 'info' | 'success' | 'warn' | 'error', durationMs?: number): void;
}
