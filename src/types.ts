// 全局领域模型与类型定义

/** 晚会阶段状态机：暖场屏 → 开场屏 → 节目播放 ⇄ 过场 → 结束屏 */
export type Stage = 'WARMUP' | 'OPENING' | 'PLAYING' | 'INTERLUDE' | 'ENDING';

export type ProgramType = 'audio' | 'video' | 'html' | 'image' | 'web';

export type WebOpenMode = 'iframe' | 'window';

/** 角色音乐：暖场（开场屏等待）、开场（点击开始后）、过场、结束 */
export type RoleName = 'warmup' | 'opening' | 'interlude' | 'ending';

/** 缓存方式：IndexedDB 5MB 分片（默认） / OPFS 整文件（不分片） / 不缓存（仅本次会话内存引用） */
export type CacheMode = 'idb' | 'opfs' | 'none';

/** 单个节目文件实际所在的缓存位置：memory 表示未写入持久存储，仅本次会话有效 */
export type ProgramCacheStore = 'idb' | 'opfs' | 'memory';

/** 浏览器对某个节目格式/编码的支持程度 */
export type SupportLevel = 'yes' | 'maybe' | 'no';

export interface SupportInfo {
  level: SupportLevel;
  /** 列表中最终展示的短标签：可播放 / 可能不支持 */
  label: string;
  /** 悬浮提示与播放失败提示使用的详细说明 */
  detail: string;
  mime: string;
}

/** 单个节目的元数据（保存在 IndexedDB 的 programs 表） */
export interface Program {
  id: string;
  /** 展示名称（通常为去掉扩展名的文件名，可重命名） */
  name: string;
  type: ProgramType;
  /** 小写扩展名；手动添加的网页为空字符串 */
  ext: string;
  /** 原始相对路径（含所选根文件夹）；手动添加的网页为网址 */
  relativePath: string;
  /** 列表分组名（相对所选根目录的子文件夹路径；手动添加为「手动添加」） */
  group: string;
  /** 文件字节数；网页快捷方式与手动添加的网址为 0 */
  size: number;
  /** 排序序号（同一分组内按此升序） */
  order: number;
  addedAt: number;
  /** 仅 type === 'web' 使用 */
  url?: string;
  openMode?: WebOpenMode;
  /** 该节目专属的过场音乐（隐藏媒体节目 id；来自节目文件夹内 interlude/warmup/暖场 等标记子文件夹或前缀文件） */
  interludeIds?: string[];
  /** 作为某节目专属过场音乐导入的隐藏节目标记（不在节目单、不参与全局角色识别） */
  scopedRole?: 'interlude';
  /** 由数字前缀文件夹（节目文件夹）展开得到的节目：不参与全局角色音乐前缀自动识别 */
  fromFolder?: boolean;
  /** 文件名带 `(n)` 标记（如 `(n)节目二.mp4`）：进入该节目前不需要过场屏 */
  noInterlude?: boolean;
  /** 文件缓存位置（旧版缓存没有该字段，按 IndexedDB 分片处理）；web 节目无文件缓存，不设置 */
  cacheStore?: ProgramCacheStore;
}

export interface RoleTrackConfig {
  /** 主曲目（始终等于 programIds[0]，无曲目为 null；保留用于兼容旧版缓存） */
  programId: string | null;
  /** 全部候选曲目；来自角色文件夹时可能有多个，每次进入该阶段随机选一首 */
  programIds: string[];
  /** 是否循环（默认 true） */
  loop: boolean;
  /** 0–100 */
  volume: number;
}

/** 流程、屏幕与角色音乐配置（保存在 IndexedDB 的 meta.flowConfig） */
export interface FlowConfig {
  /** 暖场屏（位于开场屏之前）：自定义 HTML 优先于默认标题 / 背景 */
  warmupTitle: string;
  warmupSubtitle: string;
  warmupBgColor: string;
  warmupBgImageId: string | null;
  warmupHtmlId: string | null;

  openingTitle: string;
  openingSubtitle: string;
  openingBgColor: string;
  openingBgImageId: string | null;
  /** 高级选项：以已导入的 HTML 文件作为开场屏内容（优先于默认标题/背景图） */
  openingHtmlId: string | null;

  /** 过场屏：标题留空时沿用开场屏主标题；支持 %节目名% 等占位符 */
  interludeTitle: string;
  interludeSubtitle: string;
  interludeBgColor: string;
  interludeBgImageId: string | null;
  /** 高级选项：以已导入的 HTML 文件作为过场屏内容 */
  interludeHtmlId: string | null;

  endingTitle: string;
  endingSubtitle: string;
  endingBgColor: string;
  endingBgImageId: string | null;
  /** 高级选项：以已导入的 HTML 文件作为结束屏内容（保留返回节目 / 关闭晚会按钮） */
  endingHtmlId: string | null;

  /** 开场屏等待时优先播放暖场音乐；未配置暖场时由开场音乐顶上 */
  warmupMusic: RoleTrackConfig;
  openingMusic: RoleTrackConfig;
  interludeMusic: RoleTrackConfig;
  endingMusic: RoleTrackConfig;

  /** 暖场音乐是否按顺序播放（默认 true；关闭时多首随机） */
  warmupSequential: boolean;
  /** 暖场倒计时秒数（0 = 不启用；倒计时结束暂停暖场音乐） */
  warmupCountdownSec: number;

  /** 过场音乐总开关 */
  interludeEnabled: boolean;
  /** 节目自然结束后是否自动播放下一个节目（自动接续的下一节目直接开始播放） */
  autoplayNext: boolean;
  /** 进入节目后是否自动开始播放（默认 false：进入节目停在 00:00 暂停状态，需点击播放键） */
  autoplayOnEnter: boolean;
  /** 网格背景动画（网格向左下方无限平移） */
  gridAnim: boolean;
  /** 大视频是否优先使用 MediaSource 分片流式播放（不支持或失败时自动回退 Blob） */
  useMSE: boolean;
  /** 视频无法被浏览器直接播放时，是否自动用 ffmpeg.wasm 兜底解析（首次需加载约 31MB 核心） */
  ffmpegFallback: boolean;
  /** 导入时的缓存方式：idb（IndexedDB 分片，默认）/ opfs（OPFS 整文件，不分片）/ none（不缓存，仅本次会话） */
  cacheMode: CacheMode;
  /** 单个文件超过该大小（MB）时跳过缓存，仅保留本次会话内存引用；0 = 不限制 */
  cacheMaxFileMB: number;
  /** 音频输出设备 ID；空字符串表示系统默认。浏览器不支持 setSinkId 时忽略 */
  audioOutputId: string;
}

/** 播放状态记忆（保存在 meta.appState），用于刷新/重开后恢复 */
export interface PersistedState {
  stage: Stage;
  currentProgramId: string | null;
  /** 当前音/视频播放进度（秒） */
  currentTime: number;
  /** 结束屏「关闭晚会」后是否处于黑屏状态 */
  endingClosed: boolean;
  /** 视频是否处于「仅播放音轨」模式 */
  audioOnly: boolean;
  /** 当前过场音乐是否来自刚结束节目的专属过场配置（节目 id） */
  interludeOwnerId?: string | null;
  /** 过场阶段的「当前位置」节目 id（由上一个 / 下一个箭头移动） */
  pendingProgramId?: string | null;
}

/** 单个表单式控制台内的分区（也是滚动定位的锚点） */
export type PanelSection = 'programs' | 'import' | 'flow' | 'settings' | 'cache';

/** 舞台悬浮窗模式：收起贴边 / 简化控制条 / 详细控制台 */
export type PanelMode = 'collapsed' | 'mini' | 'full';

export type PlayerKind = 'idle' | 'audio' | 'video' | 'image' | 'html' | 'web';

/** 播放器运行快照：UI 只读此对象渲染播放区状态 */
export interface PlayerSnapshot {
  programId: string | null;
  kind: PlayerKind;
  loading: boolean;
  error: string | null;
  /** 浏览器自动播放限制拦截了 play()，需要用户点击/按键后重试 */
  blocked: boolean;
  currentTime: number;
  /** 未知或非媒体时为 NaN */
  duration: number;
  paused: boolean;
  ended: boolean;
  muted: boolean;
  /** 0–1 */
  volume: number;
  audioOnly: boolean;
  /** MediaSource 流式播放中，只能拖动到已缓冲区间 */
  seekLimited: boolean;
  hasPrev: boolean;
  hasNext: boolean;
  /** 正在用 ffmpeg.wasm 兜底解析视频（加载核心 / 转码） */
  fallbackActive: boolean;
  /** ffmpeg 转码进度 0–1；-1 表示尚不可估计 */
  fallbackProgress: number;
  /** ffmpeg 当前阶段的中文说明（显示在加载界面） */
  fallbackLabel: string;
  /** 当前播放的是 ffmpeg 转换后的浏览器友好格式 */
  fallbackUsed: boolean;
  /** 视频播放失败且 ffmpeg 兜底可用，可手动点击「用 ffmpeg 解析播放」重试 */
  fallbackRetryable: boolean;
}

export interface WebFormResult {
  name: string;
  url: string;
  openMode: WebOpenMode;
}

export interface ImportProgress {
  currentName: string;
  done: number;
  total: number;
  bytesDone: number;
  bytesTotal: number;
}
