// UI 组件与主应用之间的契约接口。UI 只通过 AppApi 读写状态，不直接操作 IndexedDB 或播放器。

import type {
  FlowConfig,
  PanelName,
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

export interface AppApi {
  // ---------- 只读状态 ----------
  getPrograms(): Program[];
  /** 按分组展示顺序展开后的节目顺序（上一曲/下一曲、自动连播都以此为准） */
  getOrderedPrograms(): Program[];
  getProgram(id: string): Program | undefined;
  getConfig(): FlowConfig;
  getStage(): Stage;
  hasPrograms(): boolean;
  getCurrentProgram(): Program | null;
  /** 结束屏点击「关闭晚会」后的黑屏状态 */
  isEndingClosed(): boolean;
  getSnapshot(): PlayerSnapshot;
  getSupport(program: Program): SupportInfo;
  getRoleLabels(programId: string): string[];
  getRoleProgram(role: RoleName): Program | null;
  canMoveProgram(id: string, dir: -1 | 1): boolean;
  isSidebarHidden(): boolean;
  getOpeningAudioUi(): OpeningAudioUi;
  isEndingAudioHintVisible(): boolean;
  getImageUrlFor(id: string | null): string | null;
  getOpeningHtmlUrl(): string | null;
  getPreviewRole(): RoleName | null;

  // ---------- 阶段与播放控制 ----------
  startShow(): void;
  playProgram(id: string, opts?: { resumeTime?: number; audioOnly?: boolean }): void;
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

  // ---------- 面板与窗口 ----------
  openPanel(name: PanelName): void;
  closeDrawer(): void;
  onPanelClosed(): void;
  toggleSidebar(): void;
  toggleFullscreen(): void;
  triggerImport(): void;

  toast(message: string, kind?: 'info' | 'success' | 'warn' | 'error', durationMs?: number): void;
}
