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
import { parseFileNameSyntax } from './naming';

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

export const ROLE_ORDER: RoleName[] = ['warmup', 'opening', 'interlude', 'ending'];

export const ROLE_LABEL: Record<RoleName, string> = {
  warmup: '暖场音乐',
  opening: '开场音乐',
  interlude: '过场音乐',
  ending: '结束音乐',
};

export type RoleConfigKey = 'warmupMusic' | 'openingMusic' | 'interludeMusic' | 'endingMusic';

export const ROLE_CONFIG_KEY: Record<RoleName, RoleConfigKey> = {
  warmup: 'warmupMusic',
  opening: 'openingMusic',
  interlude: 'interludeMusic',
  ending: 'endingMusic',
};

export const ROLE_AUTO_HINT: Record<RoleName, string> = {
  warmup: '文件名以「暖场 / warmup / prelude」开头，或位于 暖场音乐/、暖场/ 等子文件夹（多首时每次进入随机选一首）',
  opening: '文件名以「开场 / opening / intro」开头，或位于 开场音乐/、开场/ 等子文件夹（多首时随机选一首）',
  interlude: '文件名以「过场 / interlude / transition / bgm」开头，或位于 过场音乐/、过场/ 等子文件夹（多首时每次过场随机选一首）',
  ending: '文件名以「结束 / ending / outro / finale」开头，或位于 结束音乐/、结束/ 等子文件夹（多首时随机选一首）',
};

/**
 * 角色音乐自动识别规则：文件名前缀与同名文件夹（不区分大小写）。
 * 文件夹按「路径中的任意一段文件夹名」匹配，因此 `开场音乐/`、`过场音乐/`、`暖场音乐/` 等文件夹里的所有音频/视频都会成为该角色的候选曲目。
 */
export const ROLE_RULES: Array<{ role: RoleName; prefixes: string[]; folders: string[] }> = [
  { role: 'warmup', prefixes: ['暖场', 'warmup', 'prelude'], folders: ['暖场音乐', '暖场', 'warmup', 'prelude'] },
  { role: 'opening', prefixes: ['开场', 'opening', 'intro'], folders: ['开场音乐', '开场', 'opening', 'intro'] },
  { role: 'interlude', prefixes: ['过场', 'interlude', 'transition', 'bgm'], folders: ['过场音乐', '过场', 'interlude', 'transition', 'bgm'] },
  { role: 'ending', prefixes: ['结束', 'ending', 'outro', 'finale'], folders: ['结束音乐', '结束', 'ending', 'outro', 'finale'] },
];

/** 中文角色前缀后面允许紧跟的词（如 开场曲 / 开场音乐 / 过场bgm），避免把「开场舞.mp4」误判成角色音乐 */
const ROLE_CN_TAILS = ['音乐', '配乐', '伴奏', '曲', '歌', '乐', 'bgm', 'music', 'song', 'track', 'theme', 'audio', 'sound'];
/** 英文角色前缀后面允许紧跟的词（如 openingtheme / endingmusic） */
const ROLE_EN_TAILS = ['music', 'theme', 'song', 'track', 'bgm', 'sound', 'audio', 'tune'];

function matchRolePrefix(baseLower: string, prefix: string): boolean {
  if (baseLower.indexOf(prefix) !== 0) return false;
  const rest = baseLower.slice(prefix.length);
  if (!rest) return true;
  const asciiPrefix = /^[a-z0-9_-]+$/.test(prefix);
  if (asciiPrefix) {
    if (!/^[a-z]/.test(rest)) return true;
    for (let i = 0; i < ROLE_EN_TAILS.length; i++) {
      if (rest.indexOf(ROLE_EN_TAILS[i]) === 0) return true;
    }
    return false;
  }
  // 中文前缀：后接分隔符 / 数字 / 括号，或接「音乐 / 曲 / 歌 / 乐」等词才视为角色音乐
  if (/^[\s\-_.、．)）（(0-9]/.test(rest)) return true;
  for (let i = 0; i < ROLE_CN_TAILS.length; i++) {
    if (rest.indexOf(ROLE_CN_TAILS[i]) === 0) return true;
  }
  return false;
}

export const STAGE_LABEL: Record<Stage, string> = {
  OPENING: '开场屏',
  PLAYING: '演出中',
  INTERLUDE: '过场',
  ENDING: '结束屏',
};

export function createDefaultRoleTrack(volume: number): RoleTrackConfig {
  return { programId: null, programIds: [], loop: true, volume };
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
    warmupMusic: createDefaultRoleTrack(70),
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
  // 新字段 programIds 优先；旧版只有 programId 时迁移为单元素数组
  const ids: string[] = [];
  if (Array.isArray(src.programIds)) {
    for (let i = 0; i < src.programIds.length; i++) {
      const id = src.programIds[i];
      if (typeof id === 'string' && id && ids.indexOf(id) === -1) ids.push(id);
    }
  }
  const legacyId = typeof src.programId === 'string' && src.programId ? src.programId : null;
  if (!ids.length && legacyId) ids.push(legacyId);
  const loop = typeof src.loop === 'boolean' ? src.loop : fallback.loop;
  const vol = typeof src.volume === 'number' && isFinite(src.volume) ? clamp(Math.round(src.volume), 0, 100) : fallback.volume;
  return { programId: ids.length ? ids[0] : null, programIds: ids, loop, volume: vol };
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
    warmupMusic: normalizeRoleTrack(r.warmupMusic, d.warmupMusic),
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
 * 1) 先看文件名前缀（不区分大小写；`1-开场曲.mp3` 之类的数字前缀会先去掉）；
 * 2) 再看所在文件夹是否与角色同名（支持 开场音乐/、过场音乐/、暖场音乐/、_opening/ 等）。
 */
export function detectRoleFromPath(relativePath: string): RoleName | null {
  const segs = relativePath.split(/[\\/]+/).filter(Boolean);
  if (!segs.length) return null;
  const file = segs[segs.length - 1];
  const dot = file.lastIndexOf('.');
  const baseNoExt = dot > 0 ? file.slice(0, dot) : file;
  const baseLower = parseFileNameSyntax(baseNoExt).displayBase.toLowerCase();
  for (const rule of ROLE_RULES) {
    for (const prefix of rule.prefixes) {
      if (matchRolePrefix(baseLower, prefix)) return rule.role;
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
