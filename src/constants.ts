import type {
  FlowConfig,
  PersistedState,
  Program,
  ProgramType,
  RoleName,
  RoleTrackConfig,
  Stage,
} from './types';
import { clamp } from './utils';

/** 分片大小：每个 IndexedDB record 保存 5MB 文件片段 */
export const CHUNK_SIZE = 5 * 1024 * 1024;

/** 超过该大小的视频优先尝试 MediaSource 流式播放，避免整文件拼接导致内存峰值 */
export const MSE_MIN_BYTES = 64 * 1024 * 1024;

export const DB_NAME = 'stage-player-db';
export const DB_VERSION = 1;

export const AUDIO_EXTS = ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac'];
export const VIDEO_EXTS = ['mp4', 'webm', 'mov', 'mkv'];
export const HTML_EXTS = ['html', 'htm'];
export const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp'];
export const WEB_SHORTCUT_EXTS = ['url'];

/** 按扩展名（已转小写）识别节目类型，不支持则返回 null */
export function typeFromExt(ext: string): ProgramType | null {
  if (AUDIO_EXTS.indexOf(ext) !== -1) return 'audio';
  if (VIDEO_EXTS.indexOf(ext) !== -1) return 'video';
  if (HTML_EXTS.indexOf(ext) !== -1) return 'html';
  if (IMAGE_EXTS.indexOf(ext) !== -1) return 'image';
  if (WEB_SHORTCUT_EXTS.indexOf(ext) !== -1) return 'web';
  return null;
}

/** 生成 Blob 时使用的 MIME 类型 */
export function blobMimeFor(type: ProgramType, ext: string): string {
  if (type === 'audio') {
    switch (ext) {
      case 'mp3': return 'audio/mpeg';
      case 'wav': return 'audio/wav';
      case 'ogg': return 'audio/ogg';
      case 'flac': return 'audio/flac';
      case 'm4a': return 'audio/mp4';
      case 'aac': return 'audio/aac';
      default: return 'application/octet-stream';
    }
  }
  if (type === 'video') {
    switch (ext) {
      case 'mp4': return 'video/mp4';
      case 'webm': return 'video/webm';
      case 'mov': return 'video/quicktime';
      case 'mkv': return 'video/x-matroska';
      default: return 'application/octet-stream';
    }
  }
  if (type === 'html') return 'text/html;charset=utf-8';
  if (type === 'web') return 'text/html;charset=utf-8';
  if (type === 'image') {
    switch (ext) {
      case 'jpg':
      case 'jpeg': return 'image/jpeg';
      case 'png': return 'image/png';
      case 'gif': return 'image/gif';
      case 'webp': return 'image/webp';
      default: return 'application/octet-stream';
    }
  }
  return 'application/octet-stream';
}

export const TYPE_LABEL: Record<ProgramType, string> = {
  audio: '音频',
  video: '视频',
  html: 'HTML',
  image: '图片',
  web: '网页',
};

export const ROLE_ORDER: RoleName[] = ['opening', 'interlude', 'ending'];

export const ROLE_LABEL: Record<RoleName, string> = {
  opening: '开场音乐',
  interlude: '过场音乐',
  ending: '结束音乐',
};

export type RoleConfigKey = 'openingMusic' | 'interludeMusic' | 'endingMusic';

export const ROLE_CONFIG_KEY: Record<RoleName, RoleConfigKey> = {
  opening: 'openingMusic',
  interlude: 'interludeMusic',
  ending: 'endingMusic',
};

export const ROLE_AUTO_HINT: Record<RoleName, string> = {
  opening: '文件名以「开场 / opening / intro」开头，或位于同名子文件夹（如 开场/、_opening/）',
  interlude: '文件名以「过场 / interlude / transition / bgm」开头，或位于同名子文件夹',
  ending: '文件名以「结束 / ending / outro / finale」开头，或位于同名子文件夹',
};

/** 角色音乐自动识别规则：文件名前缀与同名文件夹（不区分大小写） */
export const ROLE_RULES: Array<{ role: RoleName; prefixes: string[]; folders: string[] }> = [
  { role: 'opening', prefixes: ['开场', 'opening', 'intro'], folders: ['开场', 'opening', 'intro'] },
  { role: 'interlude', prefixes: ['过场', 'interlude', 'transition', 'bgm'], folders: ['过场', 'interlude', 'transition', 'bgm'] },
  { role: 'ending', prefixes: ['结束', 'ending', 'outro', 'finale'], folders: ['结束', 'ending', 'outro', 'finale'] },
];

export const STAGE_LABEL: Record<Stage, string> = {
  OPENING: '开场屏',
  PLAYING: '演出中',
  INTERLUDE: '过场',
  ENDING: '结束屏',
};

export function createDefaultRoleTrack(volume: number): RoleTrackConfig {
  return { programId: null, loop: true, volume };
}

export function createDefaultFlowConfig(): FlowConfig {
  return {
    openingTitle: 'XX 联欢会',
    openingSubtitle: '欢迎各位',
    openingBgColor: '#1a1328',
    openingBgImageId: null,
    openingHtmlId: null,
    endingTitle: '感谢观看',
    endingSubtitle: '我们来年再会',
    endingBgColor: '#1c1114',
    endingBgImageId: null,
    openingMusic: createDefaultRoleTrack(100),
    interludeMusic: createDefaultRoleTrack(30),
    endingMusic: createDefaultRoleTrack(100),
    interludeEnabled: true,
    autoplayNext: false,
    useMSE: true,
    audioOutputId: '',
  };
}

export function createDefaultState(): PersistedState {
  return {
    stage: 'OPENING',
    currentProgramId: null,
    currentTime: 0,
    endingClosed: false,
    audioOnly: false,
  };
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function normalizeRoleTrack(raw: any, fallback: RoleTrackConfig): RoleTrackConfig {
  const src = raw && typeof raw === 'object' ? raw : {};
  const id = typeof src.programId === 'string' && src.programId ? src.programId : null;
  const loop = typeof src.loop === 'boolean' ? src.loop : fallback.loop;
  const vol = typeof src.volume === 'number' && isFinite(src.volume) ? clamp(Math.round(src.volume), 0, 100) : fallback.volume;
  return { programId: id, loop, volume: vol };
}

/** 将 IndexedDB 中读出的任意配置补齐/纠偏为完整 FlowConfig */
export function normalizeFlowConfig(raw: any): FlowConfig {
  const d = createDefaultFlowConfig();
  if (!raw || typeof raw !== 'object') return d;
  const r = raw;
  const str = (v: any, fb: string): string => (typeof v === 'string' ? v : fb);
  const color = (v: any, fb: string): string => (typeof v === 'string' && HEX_COLOR_RE.test(v) ? v : fb);
  const idOrNull = (v: any): string | null => (typeof v === 'string' && v ? v : null);
  const bool = (v: any, fb: boolean): boolean => (typeof v === 'boolean' ? v : fb);
  return {
    openingTitle: str(r.openingTitle, d.openingTitle),
    openingSubtitle: str(r.openingSubtitle, d.openingSubtitle),
    openingBgColor: color(r.openingBgColor, d.openingBgColor),
    openingBgImageId: idOrNull(r.openingBgImageId),
    openingHtmlId: idOrNull(r.openingHtmlId),
    endingTitle: str(r.endingTitle, d.endingTitle),
    endingSubtitle: str(r.endingSubtitle, d.endingSubtitle),
    endingBgColor: color(r.endingBgColor, d.endingBgColor),
    endingBgImageId: idOrNull(r.endingBgImageId),
    openingMusic: normalizeRoleTrack(r.openingMusic, d.openingMusic),
    interludeMusic: normalizeRoleTrack(r.interludeMusic, d.interludeMusic),
    endingMusic: normalizeRoleTrack(r.endingMusic, d.endingMusic),
    interludeEnabled: bool(r.interludeEnabled, d.interludeEnabled),
    autoplayNext: bool(r.autoplayNext, d.autoplayNext),
    useMSE: bool(r.useMSE, d.useMSE),
    audioOutputId: str(r.audioOutputId, d.audioOutputId),
  };
}

export function normalizePersistedState(raw: any): PersistedState {
  const d = createDefaultState();
  if (!raw || typeof raw !== 'object') return d;
  const r = raw;
  const stages: Stage[] = ['OPENING', 'PLAYING', 'INTERLUDE', 'ENDING'];
  const stage = typeof r.stage === 'string' && (stages as string[]).indexOf(r.stage) !== -1 ? (r.stage as Stage) : d.stage;
  const currentProgramId = typeof r.currentProgramId === 'string' && r.currentProgramId ? r.currentProgramId : null;
  const ct = typeof r.currentTime === 'number' && isFinite(r.currentTime) && r.currentTime >= 0 ? r.currentTime : 0;
  return {
    stage,
    currentProgramId,
    currentTime: ct,
    endingClosed: typeof r.endingClosed === 'boolean' ? r.endingClosed : false,
    audioOnly: typeof r.audioOnly === 'boolean' ? r.audioOnly : false,
  };
}

export function getRoleConfig(cfg: FlowConfig, role: RoleName): RoleTrackConfig {
  return cfg[ROLE_CONFIG_KEY[role]];
}

/** 取节目所在路径的每个文件夹片段（不含文件名），并做小写与去首尾下划线/空格处理 */
export function pathFolderTokens(relativePath: string): string[] {
  const segs = relativePath.split(/[\\/]+/).filter(Boolean);
  return segs.slice(0, -1).map((seg) => seg.toLowerCase().replace(/^[_\-\s.]+|[_\-\s.]+$/g, ''));
}

/**
 * 角色音乐自动识别：
 * 1) 先看文件名前缀（不区分大小写）；
 * 2) 再看所在文件夹是否与角色同名（支持 开场/、_opening/ 等）。
 */
export function detectRoleFromPath(relativePath: string): RoleName | null {
  const segs = relativePath.split(/[\\/]+/).filter(Boolean);
  if (!segs.length) return null;
  const file = segs[segs.length - 1];
  const dot = file.lastIndexOf('.');
  const baseLower = (dot > 0 ? file.slice(0, dot) : file).toLowerCase();
  for (const rule of ROLE_RULES) {
    for (const prefix of rule.prefixes) {
      if (baseLower.indexOf(prefix) === 0) return rule.role;
    }
  }
  const folders = pathFolderTokens(relativePath);
  for (const folder of folders) {
    for (const rule of ROLE_RULES) {
      if (rule.folders.indexOf(folder) !== -1) return rule.role;
    }
  }
  return null;
}

export function isMediaProgram(p: Program | null | undefined): p is Program {
  return !!p && (p.type === 'audio' || p.type === 'video');
}
