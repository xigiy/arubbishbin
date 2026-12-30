// config.txt 文本配置：解析 key=value、映射到 FlowConfig，并在显示时解析 %节目名% 等占位符。
//
// 示例（放在导入根目录的 config.txt）：
//   title=%节目名%
//   interlude.subtitle=下一个节目即将开始
//   ending.title=感谢观看
//   music.interlude.volume=30
//   cache.mode=opfs          # idb（默认）/ opfs / none
//   cache.maxFileMB=800      # 超过 800MB 的文件不缓存（仅本次会话）

import type { CacheMode, FlowConfig, RoleTrackConfig } from './types';
import { CACHE_MAX_FILE_MB_LIMIT } from './constants';
import { clamp } from './utils';

export interface ConfigEntry {
  key: string;
  /** 已去掉首尾空白与成对引号 */
  value: string;
  line: number;
}

export interface ParsedConfigText {
  entries: ConfigEntry[];
  /** 无法解析为 key=value 的非空行（不含注释） */
  invalidLines: number;
}

export interface ConfigRefResolver {
  /** 按相对路径 / 文件名 / 节目名解析 HTML 节目；找不到返回 null */
  resolveHtml(ref: string): string | null;
  /** 按相对路径 / 文件名 / 节目名解析图片节目；找不到返回 null */
  resolveImage(ref: string): string | null;
}

export interface ConfigApplyResult {
  config: FlowConfig;
  /** 成功应用的配置条目数 */
  applied: number;
  /** 被忽略的未知键（保留原样，不视为错误） */
  unknown: string[];
  /** 无效值 / 找不到引用等警告（中文，可直接展示） */
  warnings: string[];
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function normalizeColor(value: string): string | null {
  const v = value.trim();
  if (HEX_COLOR_RE.test(v)) return v.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(v)) {
    return ('#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3]).toLowerCase();
  }
  return null;
}

function parseBool(value: string): boolean | null {
  const v = value.trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'on' || v === 'yes' || v === '是' || v === '开' || v === '开启') return true;
  if (v === 'false' || v === '0' || v === 'off' || v === 'no' || v === '否' || v === '关' || v === '关闭') return false;
  return null;
}

function parseNumber(value: string): number | null {
  const v = value.trim();
  if (!v) return null;
  const n = Number(v);
  return typeof n === 'number' && isFinite(n) ? n : null;
}

/** 解析缓存方式取值：idb / opfs / none（兼容常见别名与中文） */
export function parseCacheModeValue(value: string): CacheMode | null {
  const v = value.trim().toLowerCase();
  if (!v) return null;
  if (v === 'idb' || v === 'indexeddb' || v === 'indexed-db' || v === 'chunk' || v === 'chunks' || v === '分片' || v === '默认') return 'idb';
  if (v === 'opfs' || v === 'opfs整文件' || v === 'opfs-whole' || v === 'opfs-file') return 'opfs';
  if (v === 'none' || v === 'off' || v === 'no' || v === 'memory' || v === 'mem' || v === 'nocache' || v === 'no-cache' || v === '不缓存' || v === '关闭') return 'none';
  return null;
}

/** 解析 config.txt 文本；纯文本 UTF-8，忽略空行与 # / ; / // 开头的整行注释 */
export function parseConfigText(text: string): ParsedConfigText {
  const clean = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = clean.split('\n');
  const entries: ConfigEntry[] = [];
  let invalidLines = 0;
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (trimmed.charAt(0) === '#' || trimmed.charAt(0) === ';' || trimmed.indexOf('//') === 0) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) {
      invalidLines++;
      continue;
    }
    const key = trimmed.slice(0, eq).trim().toLowerCase();
    if (!key) {
      invalidLines++;
      continue;
    }
    let value = trimmed.slice(eq + 1).trim();
    if (value.length >= 2) {
      const first = value.charAt(0);
      const last = value.charAt(value.length - 1);
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
        value = value.slice(1, -1);
      }
    }
    entries.push({ key, value, line: lineNo });
  }
  return { entries, invalidLines };
}

type ConfigField =
  | 'openingTitle' | 'openingSubtitle' | 'openingBgColor' | 'openingBgImage' | 'openingHtml'
  | 'interludeTitle' | 'interludeSubtitle' | 'interludeBgColor' | 'interludeBgImage' | 'interludeHtml'
  | 'endingTitle' | 'endingSubtitle' | 'endingBgColor' | 'endingBgImage' | 'endingHtml'
  | 'warmupTitle' | 'warmupSubtitle' | 'warmupBgColor' | 'warmupBgImage' | 'warmupHtml'
  | 'warmupSequential' | 'warmupCountdownSec'
  | 'musicWarmupVolume' | 'musicOpeningVolume' | 'musicInterludeVolume' | 'musicEndingVolume'
  | 'musicWarmupLoop' | 'musicOpeningLoop' | 'musicInterludeLoop' | 'musicEndingLoop'
  | 'interludeEnabled' | 'autoplayNext' | 'autoplayOnEnter' | 'gridAnim' | 'useMSE' | 'ffmpegFallback'
  | 'cacheMode' | 'cacheMaxFileMB';

const KEY_MAP: Record<string, ConfigField> = {
  // 无前缀 title / subtitle 等价于开场屏主 / 副标题；过场屏未单独配置 interlude.title 时沿用
  title: 'openingTitle',
  subtitle: 'openingSubtitle',
  'opening.title': 'openingTitle',
  'opening.subtitle': 'openingSubtitle',
  'opening.bgcolor': 'openingBgColor',
  'opening.backgroundcolor': 'openingBgColor',
  'opening.color': 'openingBgColor',
  'opening.bgimage': 'openingBgImage',
  'opening.backgroundimage': 'openingBgImage',
  'opening.html': 'openingHtml',

  'interlude.title': 'interludeTitle',
  'interlude.subtitle': 'interludeSubtitle',
  'interlude.bgcolor': 'interludeBgColor',
  'interlude.backgroundcolor': 'interludeBgColor',
  'interlude.color': 'interludeBgColor',
  'interlude.bgimage': 'interludeBgImage',
  'interlude.backgroundimage': 'interludeBgImage',
  'interlude.html': 'interludeHtml',

  'ending.title': 'endingTitle',
  'ending.subtitle': 'endingSubtitle',
  'ending.bgcolor': 'endingBgColor',
  'ending.backgroundcolor': 'endingBgColor',
  'ending.color': 'endingBgColor',
  'ending.bgimage': 'endingBgImage',
  'ending.backgroundimage': 'endingBgImage',
  'ending.html': 'endingHtml',

  'warmup.title': 'warmupTitle',
  'warmup.subtitle': 'warmupSubtitle',
  'warmup.bgcolor': 'warmupBgColor',
  'warmup.backgroundcolor': 'warmupBgColor',
  'warmup.color': 'warmupBgColor',
  'warmup.bgimage': 'warmupBgImage',
  'warmup.backgroundimage': 'warmupBgImage',
  'warmup.html': 'warmupHtml',
  'warmup.sequential': 'warmupSequential',
  'warmup.sequentialplay': 'warmupSequential',
  'warmup.countdownsec': 'warmupCountdownSec',
  'warmup.countdown': 'warmupCountdownSec',

  'music.warmup.volume': 'musicWarmupVolume',
  'music.opening.volume': 'musicOpeningVolume',
  'music.interlude.volume': 'musicInterludeVolume',
  'music.ending.volume': 'musicEndingVolume',
  'music.warmup.loop': 'musicWarmupLoop',
  'music.opening.loop': 'musicOpeningLoop',
  'music.interlude.loop': 'musicInterludeLoop',
  'music.ending.loop': 'musicEndingLoop',

  'music.interlude.enabled': 'interludeEnabled',
  'interlude.enabled': 'interludeEnabled',
  autoplaynext: 'autoplayNext',
  'flow.autoplaynext': 'autoplayNext',
  autoplayonenter: 'autoplayOnEnter',
  autoplayenter: 'autoplayOnEnter',
  'flow.autoplayonenter': 'autoplayOnEnter',
  'autoplay.onenter': 'autoplayOnEnter',
  'flow.autoplay.onenter': 'autoplayOnEnter',
  'enter.autoplay': 'autoplayOnEnter',
  gridanim: 'gridAnim',
  'flow.gridanim': 'gridAnim',
  usemse: 'useMSE',
  'play.usemse': 'useMSE',
  ffmpegfallback: 'ffmpegFallback',
  'play.ffmpegfallback': 'ffmpegFallback',

  'cache.mode': 'cacheMode',
  cache: 'cacheMode',
  'cache.type': 'cacheMode',
  cachetype: 'cacheMode',
  'storage.mode': 'cacheMode',
  'cache.maxfilemb': 'cacheMaxFileMB',
  'cache.maxsizemb': 'cacheMaxFileMB',
  'cache.maxfilesizemb': 'cacheMaxFileMB',
  'cache.maxfilesize': 'cacheMaxFileMB',
  'cache.limitmb': 'cacheMaxFileMB',
  'cache.maxsize': 'cacheMaxFileMB',
};

function cloneTrack(t: RoleTrackConfig): RoleTrackConfig {
  return { programId: t.programId, programIds: t.programIds.slice(), loop: t.loop, volume: t.volume };
}

function withTrack(cfg: FlowConfig, key: 'warmupMusic' | 'openingMusic' | 'interludeMusic' | 'endingMusic', patch: Partial<RoleTrackConfig>): FlowConfig {
  return { ...cfg, [key]: { ...cloneTrack(cfg[key]), ...patch } };
}

/** 把 config.txt 条目应用到 FlowConfig（不修改入参；引用 HTML / 图片时通过 resolver 解析为节目 id） */
export function applyConfigEntries(base: FlowConfig, entries: ConfigEntry[], resolver: ConfigRefResolver): ConfigApplyResult {
  let cfg: FlowConfig = {
    ...base,
    warmupMusic: cloneTrack(base.warmupMusic),
    openingMusic: cloneTrack(base.openingMusic),
    interludeMusic: cloneTrack(base.interludeMusic),
    endingMusic: cloneTrack(base.endingMusic),
  };
  const warnings: string[] = [];
  const unknown: string[] = [];
  const seenUnknown = new Set<string>();
  let applied = 0;

  const warn = (entry: ConfigEntry, message: string): void => {
    warnings.push(`第 ${entry.line} 行「${entry.key}」${message}`);
  };

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const field = KEY_MAP[entry.key];
    if (!field) {
      if (!seenUnknown.has(entry.key)) {
        seenUnknown.add(entry.key);
        unknown.push(entry.key);
      }
      continue;
    }
    const raw = entry.value;

    switch (field) {
      case 'openingTitle':
      case 'openingSubtitle':
      case 'interludeTitle':
      case 'interludeSubtitle':
      case 'endingTitle':
      case 'endingSubtitle':
      case 'warmupTitle':
      case 'warmupSubtitle': {
        if (raw.length > 120) warn(entry, '过长，已截断为 120 个字符');
        cfg = { ...cfg, [field]: raw.slice(0, 120) };
        applied++;
        break;
      }
      case 'openingBgColor':
      case 'interludeBgColor':
      case 'endingBgColor':
      case 'warmupBgColor': {
        const color = normalizeColor(raw);
        if (!color) {
          warn(entry, '不是有效的 #RRGGBB 颜色');
          break;
        }
        cfg = { ...cfg, [field]: color };
        applied++;
        break;
      }
      case 'openingBgImage':
      case 'interludeBgImage':
      case 'endingBgImage':
      case 'warmupBgImage': {
        const target = field.replace('BgImage', 'BgImageId') as 'openingBgImageId' | 'interludeBgImageId' | 'endingBgImageId' | 'warmupBgImageId';
        if (!raw) {
          cfg = { ...cfg, [target]: null };
          applied++;
          break;
        }
        const id = resolver.resolveImage(raw);
        if (!id) {
          warn(entry, `找不到对应的图片节目「${raw}」（需随本次导入或已在缓存中）`);
          break;
        }
        cfg = { ...cfg, [target]: id };
        applied++;
        break;
      }
      case 'openingHtml':
      case 'interludeHtml':
      case 'endingHtml':
      case 'warmupHtml': {
        const target = field.replace('Html', 'HtmlId') as 'openingHtmlId' | 'interludeHtmlId' | 'endingHtmlId' | 'warmupHtmlId';
        if (!raw) {
          cfg = { ...cfg, [target]: null };
          applied++;
          break;
        }
        const id = resolver.resolveHtml(raw);
        if (!id) {
          warn(entry, `找不到对应的 HTML 节目「${raw}」（需随本次导入或已在缓存中）`);
          break;
        }
        cfg = { ...cfg, [target]: id };
        applied++;
        break;
      }
      case 'warmupSequential': {
        const b = parseBool(raw);
        if (b === null) { warn(entry, '应为 true / false'); break; }
        cfg = { ...cfg, warmupSequential: b };
        applied++;
        break;
      }
      case 'warmupCountdownSec': {
        const n = parseNumber(raw);
        if (n === null) { warn(entry, '应为数字（秒）'); break; }
        cfg = { ...cfg, warmupCountdownSec: clamp(Math.round(n), 0, 86400) };
        applied++;
        break;
      }
      case 'musicWarmupVolume':
      case 'musicOpeningVolume':
      case 'musicInterludeVolume':
      case 'musicEndingVolume': {
        const key = field === 'musicWarmupVolume' ? 'warmupMusic'
          : field === 'musicOpeningVolume' ? 'openingMusic'
          : field === 'musicInterludeVolume' ? 'interludeMusic' : 'endingMusic';
        const n = parseNumber(raw);
        if (n === null) { warn(entry, '应为 0–100 的数字'); break; }
        cfg = withTrack(cfg, key, { volume: clamp(Math.round(n), 0, 100) });
        applied++;
        break;
      }
      case 'musicWarmupLoop':
      case 'musicOpeningLoop':
      case 'musicInterludeLoop':
      case 'musicEndingLoop': {
        const key = field === 'musicWarmupLoop' ? 'warmupMusic'
          : field === 'musicOpeningLoop' ? 'openingMusic'
          : field === 'musicInterludeLoop' ? 'interludeMusic' : 'endingMusic';
        const b = parseBool(raw);
        if (b === null) { warn(entry, '应为 true / false'); break; }
        cfg = withTrack(cfg, key, { loop: b });
        applied++;
        break;
      }
      case 'interludeEnabled':
      case 'autoplayNext':
      case 'autoplayOnEnter':
      case 'gridAnim':
      case 'useMSE':
      case 'ffmpegFallback': {
        const b = parseBool(raw);
        if (b === null) { warn(entry, '应为 true / false'); break; }
        cfg = { ...cfg, [field]: b };
        applied++;
        break;
      }
      case 'cacheMode': {
        const mode = parseCacheModeValue(raw);
        if (!mode) { warn(entry, '应为 idb / opfs / none'); break; }
        cfg = { ...cfg, cacheMode: mode };
        applied++;
        break;
      }
      case 'cacheMaxFileMB': {
        const n = parseNumber(raw);
        if (n === null || n < 0) { warn(entry, '应为不小于 0 的数字（单位 MB，0 = 不限制）'); break; }
        cfg = { ...cfg, cacheMaxFileMB: clamp(Math.round(n), 0, CACHE_MAX_FILE_MB_LIMIT) };
        applied++;
        break;
      }
    }
  }
  return { config: cfg, applied, unknown, warnings };
}

export interface TextResolveContext {
  programName: string;
  programIndex: number | null;
  programTotal: number;
  nextProgramName: string;
  prevProgramName: string;
  programTypeLabel: string;
}

/** 导入前即可读取的缓存设置（让本次导入立即按 config.txt 里的 cache.* 执行，无需等导入结束） */
export interface CacheSettingsPreview {
  mode: CacheMode | null;
  maxFileMB: number | null;
}

/** 从 config.txt 条目中只提取缓存相关设置；未出现的项返回 null（沿用当前配置） */
export function parseCacheSettings(entries: ConfigEntry[]): CacheSettingsPreview {
  let mode: CacheMode | null = null;
  let maxFileMB: number | null = null;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const field = KEY_MAP[entry.key];
    if (field === 'cacheMode') {
      const parsed = parseCacheModeValue(entry.value);
      if (parsed) mode = parsed;
    } else if (field === 'cacheMaxFileMB') {
      const n = parseNumber(entry.value);
      if (n !== null && n >= 0) maxFileMB = clamp(Math.round(n), 0, CACHE_MAX_FILE_MB_LIMIT);
    }
  }
  return { mode, maxFileMB };
}

/** 解析屏幕标题 / 副标题中的占位符：%节目名% %节目序号% %节目总数% %下一节目名% %上一节目名% %节目类型% */
export function resolveConfigText(template: string, ctx: TextResolveContext): string {
  if (!template) return template;
  if (template.indexOf('%') === -1) return template;
  return template.replace(/%([^%\r\n]+)%/g, (whole, rawKey) => {
    const key = String(rawKey).trim();
    if (key === '节目名' || key === '当前节目' || key === 'program') return ctx.programName;
    if (key === '节目序号' || key === 'index') return ctx.programIndex !== null ? String(ctx.programIndex) : '';
    if (key === '节目总数' || key === 'total') return String(ctx.programTotal || 0);
    if (key === '下一节目名' || key === '下一个节目' || key === 'next') return ctx.nextProgramName;
    if (key === '上一节目名' || key === '上一个节目' || key === 'prev') return ctx.prevProgramName;
    if (key === '节目类型' || key === 'type') return ctx.programTypeLabel;
    return whole;
  });
}

/** 供编辑器 / 文档复用：支持的占位符说明 */
export const CONFIG_PLACEHOLDER_HINTS: Array<{ token: string; desc: string }> = [
  { token: '%节目名%', desc: '当前上下文节目名：演出中为当前节目；过场屏为当前位置（下一个）节目；开场屏 / 暖场屏为首个节目；结束屏为最后播放的节目' },
  { token: '%节目序号%', desc: '当前节目在节目单中的序号（从 1 开始）' },
  { token: '%节目总数%', desc: '可播放普通节目总数' },
  { token: '%下一节目名%', desc: '当前节目的下一个可播放节目名' },
  { token: '%上一节目名%', desc: '当前节目的上一个可播放节目名' },
  { token: '%节目类型%', desc: '当前节目类型（音频 / 视频 / HTML / 图片 / 网页）' },
];
