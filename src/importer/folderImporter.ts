// 文件夹导入：类型识别、.url 解析、保留相对路径、多种缓存方式写入与进度/取消支持。
// 缓存方式：indexedDB 5MB 分片（默认）/ OPFS 整文件不分片 / 不缓存（仅本次会话内存引用）。
//
// 文件夹语法（节选）：
//   - `1-节目一/` 这类数字前缀文件夹作为一个节目（文件夹内主文件为节目内容，名称为去掉前缀的文件夹名）；
//   - 节目文件夹内的 `interlude/` `过场/` `warmup/` `暖场/` 等标记子文件夹（或其内带同名前缀的文件）
//     作为该节目的专属过场音乐，不进入节目单。

import {
  CHUNK_SIZE,
  blobMimeFor,
  detectHtmlScreenKind,
  detectRoleFromPath,
  isScopedInterludeBaseName,
  isScopedInterludeFolderName,
  typeFromExt,
} from '../constants';
import { parseFileNameSyntax } from '../naming';
import type { CacheMode, ImportProgress, Program, ProgramCacheStore, ProgramType, WebOpenMode } from '../types';
import { normalizeHttpUrl, yieldToUi } from '../utils';
import {
  deleteProgramWithChunks,
  isOpfsSupported,
  putChunk,
  putMemoryFile,
  putProgram,
  writeOpfsFile,
} from '../storage/repository';

export interface ScanFileItem {
  kind: 'file';
  name: string;
  file: File;
  relativePath: string;
  ext: string;
  type: Exclude<ProgramType, 'web'>;
  group: string;
  /** 所属节目文件夹（`1-节目一/`）的完整相对路径；主节目使用 */
  folderKey?: string;
  /** 节目专属过场音乐标记：导入为隐藏曲目 */
  scopedRole?: 'interlude';
  /** 标记曲目所属的节目文件夹 */
  ownerFolderKey?: string;
  /** 由节目文件夹展开得到 */
  fromFolder?: boolean;
  /** 文件名带 `(n)` 标记：进入该节目前跳过过场屏 */
  noInterlude?: boolean;
}

/** 压缩包解压得到的文件条目：显式携带解压后的相对路径（压缩包内路径或加上归档名根目录） */
export interface ImportPathEntry {
  file: File;
  path: string;
}

/** 扫描输入：文件夹选择得到的 File（读取 webkitRelativePath），或带显式路径的压缩包条目 */
export type ImportInput = File | ImportPathEntry;

export interface ScanWebItem {
  kind: 'web';
  name: string;
  relativePath: string;
  ext: string;
  type: 'web';
  group: string;
  url: string;
  openMode: WebOpenMode;
  folderKey?: string;
  fromFolder?: boolean;
  /** 文件名带 `(n)` 标记：进入该节目前跳过过场屏 */
  noInterlude?: boolean;
}

export type ScanItem = ScanFileItem | ScanWebItem;

export interface ScannedConfigFile {
  relativePath: string;
  text: string;
}

export interface ScanResult {
  items: ScanItem[];
  ignored: number;
  totalBytes: number;
  /** 顶层 config.txt 内容（只读文本，不写入缓存；导入后应用到流程配置） */
  configs: ScannedConfigFile[];
}

export interface ImportOptions {
  startOrder: number;
  onProgress: (progress: ImportProgress) => void;
  /** 每处理完一片/一个文件检查一次，返回 true 立即中止并回滚本次写入 */
  isCancelled: () => boolean;
  /** 缓存方式（默认 idb：IndexedDB 5MB 分片） */
  cacheMode?: CacheMode;
  /** 单个文件超过该字节数时跳过缓存，仅保留本次会话内存引用；0 = 不限制 */
  cacheMaxBytes?: number;
}

export interface CacheStoreCounts {
  idb: number;
  opfs: number;
  memory: number;
}

export interface ImportResult {
  programs: Program[];
  cancelled: boolean;
  /** 本批次各缓存位置的文件数量（网页快捷方式不计入） */
  storeCounts?: CacheStoreCounts;
  /** 请求了 OPFS 但浏览器不支持或写入失败，已回退为 IndexedDB 分片 */
  opfsFallback?: boolean;
}

let idSeq = 0;

function makeId(): string {
  idSeq++;
  return 'p_' + Date.now().toString(36) + '_' + idSeq.toString(36) + '_' + Math.floor(Math.random() * 0xffffff).toString(36);
}

function splitPath(path: string): string[] {
  return path.split(/[\\/]+/).filter((s) => s.length > 0);
}

function getExt(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0 || dot === fileName.length - 1) return '';
  return fileName.slice(dot + 1).toLowerCase();
}

function stripExt(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

/**
 * 分组名：去掉浏览器提供的第一段根目录名与文件名，保留中间子文件夹。
 * 例：联欢会/音乐/开场曲.mp3 → 音乐；联欢会/舞蹈/第一支/节目.mp4 → 舞蹈 / 第一支；联欢会/根目录文件.mp3 → 根目录。
 */
export function computeGroup(relativePath: string): string {
  const segs = splitPath(relativePath);
  if (segs.length <= 2) return '根目录';
  const dirs = segs.slice(1, -1);
  return dirs.length ? dirs.join(' / ') : '根目录';
}

/** 读取 .url 快捷方式文本（仅截取前 64KB，避免大文件进入内存） */
async function readTextSlice(file: File, maxBytes: number): Promise<string> {
  const slice = file.slice(0, Math.min(file.size, maxBytes));
  if (typeof (slice as any).text === 'function') {
    return (slice as any).text() as Promise<string>;
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取快捷方式失败'));
    reader.readAsText(slice);
  });
}

export interface ParsedUrlShortcut {
  url: string;
  openMode: WebOpenMode;
}

/**
 * 解析 .url 快捷方式：
 *   URL=https://example.com/
 *   type=iframe        （最后一行加这一句即改为 iframe 内嵌；不写则默认跳转新窗口）
 */
function parseUrlShortcut(text: string): ParsedUrlShortcut | null {
  let url: string | null = null;
  const lineMatch = text.match(/^\s*URL\s*=\s*(.+?)\s*$/im);
  if (lineMatch && lineMatch[1]) {
    url = normalizeHttpUrl(lineMatch[1].replace(/^["']|["']$/g, ''));
  }
  if (!url) {
    // 兼容没有 [InternetShortcut] 头的极简文件：直接出现 http(s) 链接
    const fallback = text.match(/https?:\/\/[^\s"'<>]+/i);
    if (fallback) url = normalizeHttpUrl(fallback[0]);
  }
  if (!url) return null;
  const iframeMode = /^[ \t]*type[ \t]*=[ \t]*iframe[ \t]*$/im.test(text.replace(/\r\n?/g, '\n'));
  return { url, openMode: iframeMode ? 'iframe' : 'window' };
}

interface RawFile {
  file: File;
  relativePath: string;
  dirSegs: string[];
  fileName: string;
  baseNoExt: string;
  ext: string;
  type: ProgramType;
}

interface ScanEntry {
  item: ScanItem;
  /** 所在文件夹（含所选根目录，不含文件名），用于同目录内排序 */
  dirKey: string;
  /** 原始文件名（含扩展名）/ 文件夹标记，用于同目录同序号时稳定排序 */
  baseName: string;
  sortNumber: number | null;
  isMidBreak: boolean;
  /** 角色音乐文件（音频/视频且命中角色规则），计算「中场」位置时不计入普通节目数量 */
  isRole: boolean;
  /** 自动识别为自定义屏幕的 HTML（开场屏.html / 暖场屏.html 等），计算「中场」位置时不计入节目数量 */
  isScreenAsset?: boolean;
  /** 节目文件夹主条目：展开时在它之前插入该文件夹的专属过场标记曲目 */
  folderKey?: string;
}

function naturalCompare(a: string, b: string): number {
  try {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  } catch (err) {
    return a < b ? -1 : a > b ? 1 : 0;
  }
}

/**
 * 文件夹语法排序：
 * 1) 先按所在文件夹自然排序；
 * 2) 同一文件夹内，带数字前缀（1-、2_ 等）的排在前面并按数字升序，其余按文件名自然排序；
 * 3) 文件名匹配「中场休息」的节目，插入普通节目数量的中点位置。
 */
function orderEntries(entries: ScanEntry[]): ScanEntry[] {
  entries.sort((a, b) => {
    const d = naturalCompare(a.dirKey, b.dirKey);
    if (d !== 0) return d;
    if (a.sortNumber !== null && b.sortNumber !== null) {
      if (a.sortNumber !== b.sortNumber) return a.sortNumber - b.sortNumber;
    } else if (a.sortNumber !== null) {
      return -1;
    } else if (b.sortNumber !== null) {
      return 1;
    }
    return naturalCompare(a.baseName, b.baseName) || naturalCompare(a.item.relativePath, b.item.relativePath);
  });

  const nonMid = entries.filter((e) => !e.isMidBreak);
  const mids = entries.filter((e) => e.isMidBreak);
  if (!mids.length) return nonMid;

  const isCounted = (e: ScanEntry): boolean => !e.isRole && !e.isScreenAsset;
  let normalCount = 0;
  for (let i = 0; i < nonMid.length; i++) {
    if (isCounted(nonMid[i])) normalCount++;
  }
  if (normalCount === 0) return nonMid.concat(mids);

  // 找到第 ceil(normalCount / 2) 个可计数节目之后的位置（如 6 个节目 → 第 3 个之后：1 2 3 过场 4 5 6）
  const target = Math.ceil(normalCount / 2);
  let idx = 0;
  let seen = 0;
  while (idx < nonMid.length && seen < target) {
    if (isCounted(nonMid[idx])) seen++;
    idx++;
  }
  return nonMid.slice(0, idx).concat(mids, nonMid.slice(idx));
}

function isPathEntry(input: ImportInput): input is ImportPathEntry {
  return typeof (input as ImportPathEntry).path === 'string' && !!(input as ImportPathEntry).file;
}

async function readRawFile(input: ImportInput): Promise<RawFile | null> {
  const file = isPathEntry(input) ? input.file : input;
  const rawPath = isPathEntry(input) ? input.path : (file as any).webkitRelativePath;
  const relativePath = typeof rawPath === 'string' && rawPath ? rawPath : file.name;
  const ext = getExt(file.name);
  const type = typeFromExt(ext);
  if (!type) return null;
  const segs = splitPath(relativePath);
  const fileName = segs.length ? segs[segs.length - 1] : file.name;
  const baseNoExt = stripExt(fileName) || fileName;
  return { file, relativePath, dirSegs: segs.slice(0, -1), fileName, baseNoExt, ext, type };
}

function compareRawMains(a: RawFile, b: RawFile): number {
  const sa = parseFileNameSyntax(a.baseNoExt).sortNumber;
  const sb = parseFileNameSyntax(b.baseNoExt).sortNumber;
  if (sa !== null && sb !== null && sa !== sb) return sa - sb;
  if (sa !== null && sb === null) return -1;
  if (sa === null && sb !== null) return 1;
  return naturalCompare(a.fileName, b.fileName) || naturalCompare(a.relativePath, b.relativePath);
}

interface FolderMeta {
  leaf: string;
  display: string;
  sortNumber: number;
  isMidBreak: boolean;
  /** 文件夹名带 `(n)` 标记：其中的节目进入前跳过过场屏 */
  noInterlude: boolean;
  /** 父目录（含根目录），作为排序键 */
  dirKey: string;
  group: string;
}

/**
 * 第一遍扫描：只读取文件名、大小与 .url 文本，不读取媒体内容，速度快且不占内存。
 */
export async function scanFolderFiles(inputs: ImportInput[]): Promise<ScanResult> {
  let ignored = 0;
  let totalBytes = 0;
  const normalRaw: RawFile[] = [];
  const folderMeta = new Map<string, FolderMeta>();
  const folderMains = new Map<string, RawFile[]>();
  const folderMarkers = new Map<string, RawFile[]>();

  const configs: ScannedConfigFile[] = [];

  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i];
    // 顶层 config.txt：读取文本用于应用流程配置，不写入缓存；子文件夹里的 config.txt 仍按不支持文件忽略
    const inputFile = isPathEntry(input) ? input.file : input;
    const inputPathRaw = isPathEntry(input) ? input.path : ((inputFile as any).webkitRelativePath as string | undefined);
    const inputPath = typeof inputPathRaw === 'string' && inputPathRaw ? inputPathRaw : inputFile.name;
    const inputSegs = splitPath(inputPath);
    const inputName = inputSegs.length ? inputSegs[inputSegs.length - 1] : inputFile.name;
    if (inputName.toLowerCase() === 'config.txt') {
      const dirs = inputSegs.slice(0, -1);
      if (dirs.length <= 1) {
        try {
          const text = await readTextSlice(inputFile, 256 * 1024);
          configs.push({ relativePath: inputPath, text });
        } catch (err) {
          ignored++;
        }
      } else {
        ignored++;
      }
      continue;
    }
    const raw = await readRawFile(input);
    if (!raw) {
      ignored++;
      continue;
    }
    // 寻找最近的数字前缀文件夹（`1-节目一/`）作为节目文件夹
    let folderIdx = -1;
    for (let d = 1; d < raw.dirSegs.length; d++) {
      if (parseFileNameSyntax(raw.dirSegs[d]).sortNumber !== null) {
        folderIdx = d;
        break;
      }
    }
    if (folderIdx === -1) {
      normalRaw.push(raw);
      continue;
    }
    const folderPath = raw.dirSegs.slice(0, folderIdx + 1).join('/');
    if (!folderMeta.has(folderPath)) {
      const leaf = raw.dirSegs[folderIdx];
      const syn = parseFileNameSyntax(leaf);
      folderMeta.set(folderPath, {
        leaf,
        display: syn.displayBase || leaf,
        sortNumber: syn.sortNumber !== null ? syn.sortNumber : 0,
        isMidBreak: syn.isMidBreak,
        noInterlude: syn.noInterlude,
        dirKey: raw.dirSegs.slice(0, folderIdx).join('/'),
        group: computeGroup(folderPath),
      });
    }
    const subSegs = raw.dirSegs.slice(folderIdx + 1);
    const isMarker = (raw.type === 'audio' || raw.type === 'video')
      && (subSegs.some((seg) => isScopedInterludeFolderName(seg))
        || (subSegs.length === 0 && isScopedInterludeBaseName(raw.baseNoExt)));
    const target = isMarker ? folderMarkers : folderMains;
    const arr = target.get(folderPath);
    if (arr) arr.push(raw);
    else target.set(folderPath, [raw]);
  }

  const entries: ScanEntry[] = [];
  const markerItemsByFolder = new Map<string, ScanItem[]>();

  // ------------------------------------------------------------ 普通文件（不在节目文件夹内）
  for (let i = 0; i < normalRaw.length; i++) {
    const raw = normalRaw[i];
    const group = computeGroup(raw.relativePath);
    const dirKey = raw.dirSegs.join('/');
    const syn = parseFileNameSyntax(raw.baseNoExt);
    const displayName = syn.displayBase || raw.baseNoExt || raw.fileName;
    if (raw.type === 'web') {
      let parsed: ParsedUrlShortcut | null = null;
      try {
        const text = await readTextSlice(raw.file, 64 * 1024);
        parsed = parseUrlShortcut(text);
      } catch (err) {
        parsed = null;
      }
      if (!parsed) {
        ignored++;
        continue;
      }
      let name = displayName;
      if (!name) {
        try { name = new URL(parsed.url).hostname; } catch (err) { name = '网页'; }
      }
      entries.push({
        item: {
          kind: 'web',
          name,
          relativePath: raw.relativePath,
          ext: raw.ext,
          type: 'web',
          group,
          url: parsed.url,
          openMode: parsed.openMode,
          noInterlude: syn.noInterlude,
        },
        dirKey,
        baseName: raw.fileName,
        sortNumber: syn.sortNumber,
        isMidBreak: false,
        isRole: false,
      });
      continue;
    }
    totalBytes += raw.file.size;
    const isRole = (raw.type === 'audio' || raw.type === 'video') && !!detectRoleFromPath(raw.relativePath);
    const isScreenAsset = raw.type === 'html' && !!detectHtmlScreenKind(displayName);
    entries.push({
      item: {
        kind: 'file',
        name: displayName,
        file: raw.file,
        relativePath: raw.relativePath,
        ext: raw.ext,
        type: raw.type as Exclude<ProgramType, 'web'>,
        group,
        noInterlude: syn.noInterlude,
      },
      dirKey,
      baseName: raw.fileName,
      sortNumber: syn.sortNumber,
      isMidBreak: syn.isMidBreak && !isRole,
      isRole,
      isScreenAsset,
    });
  }

  // ------------------------------------------------------------ 节目文件夹（`1-节目一/`）
  for (const [folderPath, meta] of folderMeta) {
    const mains = (folderMains.get(folderPath) || []).slice().sort(compareRawMains);
    const markers = (folderMarkers.get(folderPath) || []).slice().sort(compareRawMains);
    if (!mains.length && !markers.length) continue;
    // 只有过场标记音乐、没有主文件时：用第一首标记音乐作为节目主内容，保证节目可见可播
    let entryMains = mains;
    if (!entryMains.length && markers.length) {
      entryMains = [markers.shift() as RawFile];
    }
    // 剩余标记音乐 → 专属过场隐藏曲目
    const markerItems: ScanItem[] = [];
    for (let i = 0; i < markers.length; i++) {
      const m = markers[i];
      const msyn = parseFileNameSyntax(m.baseNoExt);
      const mname = msyn.displayBase || m.baseNoExt || m.fileName;
      totalBytes += m.file.size;
      markerItems.push({
        kind: 'file',
        name: mname,
        file: m.file,
        relativePath: m.relativePath,
        ext: m.ext,
        type: m.type as Exclude<ProgramType, 'web'>,
        group: computeGroup(m.relativePath),
        scopedRole: 'interlude',
        ownerFolderKey: folderPath,
        fromFolder: true,
      });
    }
    markerItemsByFolder.set(folderPath, markerItems);

    let idx = 0;
    for (let i = 0; i < entryMains.length; i++) {
      const raw = entryMains[i];
      const fileSyn = parseFileNameSyntax(raw.baseNoExt);
      const fileDisp = fileSyn.displayBase || raw.baseNoExt || raw.fileName;
      const itemNoInterlude = meta.noInterlude || fileSyn.noInterlude;
      const name = entryMains.length === 1 ? meta.display : `${meta.display} · ${fileDisp}`;
      const folderTag = folderPath;
      const single = entryMains.length === 1;
      if (raw.type === 'web') {
        let parsed: ParsedUrlShortcut | null = null;
        try {
          const text = await readTextSlice(raw.file, 64 * 1024);
          parsed = parseUrlShortcut(text);
        } catch (err) {
          parsed = null;
        }
        if (!parsed) {
          ignored++;
          idx++;
          continue;
        }
        entries.push({
          item: {
            kind: 'web',
            name,
            relativePath: raw.relativePath,
            ext: raw.ext,
            type: 'web',
            group: meta.group,
            url: parsed.url,
            openMode: parsed.openMode,
            folderKey: folderTag,
            fromFolder: true,
            noInterlude: itemNoInterlude,
          },
          dirKey: meta.dirKey,
          baseName: meta.leaf + '_' + idx,
          sortNumber: meta.sortNumber + idx * 0.001,
          isMidBreak: meta.isMidBreak && single,
          isRole: false,
          folderKey: folderTag,
        });
      } else {
        totalBytes += raw.file.size;
        entries.push({
          item: {
            kind: 'file',
            name,
            file: raw.file,
            relativePath: raw.relativePath,
            ext: raw.ext,
            type: raw.type as Exclude<ProgramType, 'web'>,
            group: meta.group,
            folderKey: folderTag,
            fromFolder: true,
            noInterlude: itemNoInterlude,
          },
          dirKey: meta.dirKey,
          baseName: meta.leaf + '_' + idx,
          sortNumber: meta.sortNumber + idx * 0.001,
          isMidBreak: meta.isMidBreak && single,
          isRole: false,
          folderKey: folderTag,
        });
      }
      idx++;
    }
  }

  const ordered = orderEntries(entries);
  const items: ScanItem[] = [];
  const inserted = new Set<string>();
  for (let i = 0; i < ordered.length; i++) {
    const e = ordered[i];
    if (e.folderKey && !inserted.has(e.folderKey)) {
      inserted.add(e.folderKey);
      const markers = markerItemsByFolder.get(e.folderKey);
      if (markers && markers.length) {
        for (let m = 0; m < markers.length; m++) items.push(markers[m]);
      }
    }
    items.push(e.item);
  }
  return { items, ignored, totalBytes, configs };
}

async function writeIdbChunks(
  id: string,
  file: File,
  name: string,
  options: ImportOptions,
  onBytes: (bytes: number) => void
): Promise<void> {
  const chunkCount = file.size <= 0 ? 0 : Math.ceil(file.size / CHUNK_SIZE);
  let offset = 0;
  for (let idx = 0; idx < chunkCount; idx++) {
    if (options.isCancelled()) throw new ImportCancelledError();
    const end = Math.min(file.size, offset + CHUNK_SIZE);
    let buffer: ArrayBuffer;
    try {
      buffer = await readSlice(file, offset, end);
    } catch (err) {
      throw new Error(`读取文件「${name}」失败`);
    }
    if (options.isCancelled()) throw new ImportCancelledError();
    try {
      await putChunk(id, idx, buffer);
    } catch (err) {
      throw new Error(`写入缓存失败（可能是浏览器存储空间不足）：${String((err as any)?.message || err)}`);
    }
    onBytes(buffer.byteLength);
    offset = end;
    // 每写完一片让出一次主线程，确保进度条刷新与取消按钮可响应
    await yieldToUi();
  }
}

async function readSlice(file: File, start: number, end: number): Promise<ArrayBuffer> {
  const slice = file.slice(start, end);
  if (typeof (slice as any).arrayBuffer === 'function') {
    return (slice as any).arrayBuffer() as Promise<ArrayBuffer>;
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error || new Error('文件读取失败'));
    reader.readAsArrayBuffer(slice);
  });
}

class ImportCancelledError extends Error {
  constructor() {
    super('import cancelled');
    this.name = 'ImportCancelledError';
  }
}

/**
 * 第二遍：逐文件分片写入 IndexedDB。
 * 取消或出错时会回滚本批次已写入的所有节目与分片，保证节目列表不出现半成品。
 */
export async function importItems(items: ScanItem[], options: ImportOptions): Promise<ImportResult> {
  const total = items.length;
  const totalBytes = items.reduce((sum, it) => sum + (it.kind === 'file' ? it.file.size : 0), 0);
  const cacheMode: CacheMode = options.cacheMode || 'idb';
  const cacheMaxBytes = options.cacheMaxBytes && options.cacheMaxBytes > 0 ? options.cacheMaxBytes : 0;
  let opfsAllowed = cacheMode === 'opfs' && isOpfsSupported();
  let opfsFallback = false;
  const storeCounts: CacheStoreCounts = { idb: 0, opfs: 0, memory: 0 };
  let done = 0;
  let bytesDone = 0;
  let order = options.startOrder;
  const programs: Program[] = [];
  const createdIds: string[] = [];
  /** 节目文件夹 → 已导入的专属过场曲目 id（标记曲目排在其主节目前面） */
  const folderInterludes = new Map<string, string[]>();

  const progress = (currentName: string) => {
    options.onProgress({ currentName, done, total, bytesDone, bytesTotal: totalBytes });
  };

  const cleanup = async () => {
    // 逆序清理，忽略单个清理失败，尽量不留下孤儿记录
    for (let i = createdIds.length - 1; i >= 0; i--) {
      try {
        await deleteProgramWithChunks(createdIds[i]);
      } catch (err) {
        /* 清理失败不阻断其他条目 */
      }
    }
    createdIds.length = 0;
  };

  progress('');
  try {
    for (let i = 0; i < total; i++) {
      if (options.isCancelled()) throw new ImportCancelledError();
      const item = items[i];
      progress(item.name);

      const id = makeId();
      const base: Program = {
        id,
        name: item.name,
        type: item.type,
        ext: item.ext,
        relativePath: item.relativePath,
        group: item.group,
        size: item.kind === 'file' ? item.file.size : 0,
        order,
        addedAt: Date.now(),
      };
      order++;
      if (item.fromFolder) base.fromFolder = true;
      if (item.kind === 'file' && item.scopedRole) base.scopedRole = item.scopedRole;
      if (item.noInterlude && !(item.kind === 'file' && item.scopedRole)) base.noInterlude = true;
      const mainFolder = item.kind === 'web' ? item.folderKey : (item.scopedRole ? undefined : item.folderKey);
      if (mainFolder) {
        const attached = folderInterludes.get(mainFolder);
        if (attached && attached.length) base.interludeIds = attached.slice();
      }

      if (item.kind === 'web') {
        base.url = item.url;
        base.openMode = item.openMode;
        createdIds.push(id);
        await putProgram(base);
        programs.push(base);
        done++;
        progress(item.name);
        await yieldToUi();
        continue;
      }

      const file = item.file;
      createdIds.push(id);
      const tooLarge = cacheMaxBytes > 0 && file.size > cacheMaxBytes;
      let store: ProgramCacheStore = 'idb';
      const onBytes = (bytes: number): void => {
        bytesDone += bytes;
        progress(item.name);
      };

      if (cacheMode === 'none' || tooLarge) {
        // 不缓存 / 超过大小上限：只保留本次会话的 File 引用，不写入持久存储
        if (options.isCancelled()) throw new ImportCancelledError();
        putMemoryFile(id, file);
        store = 'memory';
        bytesDone += file.size;
        progress(item.name);
        await yieldToUi();
      } else if (cacheMode === 'opfs' && opfsAllowed) {
        try {
          await writeOpfsFile(id, file, {
            onBytes,
            isCancelled: () => options.isCancelled(),
          });
          store = 'opfs';
        } catch (err) {
          if (options.isCancelled() || (err && (err as any).name === 'ImportCancelledError')) {
            throw new ImportCancelledError();
          }
          // OPFS 写入失败（不支持 / 空间不足等）：回退到 IndexedDB 分片继续导入
          opfsAllowed = false;
          opfsFallback = true;
          await writeIdbChunks(id, file, item.name, options, onBytes);
          store = 'idb';
        }
      } else {
        if (cacheMode === 'opfs' && !opfsAllowed) opfsFallback = true;
        await writeIdbChunks(id, file, item.name, options, onBytes);
        store = 'idb';
      }
      if (options.isCancelled()) throw new ImportCancelledError();
      base.cacheStore = store;
      storeCounts[store]++;
      await putProgram(base);
      programs.push(base);
      if (item.scopedRole && item.ownerFolderKey) {
        const list = folderInterludes.get(item.ownerFolderKey);
        if (list) list.push(id);
        else folderInterludes.set(item.ownerFolderKey, [id]);
      }
      done++;
      progress(item.name);
      await yieldToUi();
    }
    return { programs, cancelled: false, storeCounts, opfsFallback };
  } catch (err) {
    await cleanup();
    if (err instanceof ImportCancelledError || (err && (err as any).name === 'ImportCancelledError')) {
      return { programs: [], cancelled: true };
    }
    throw err;
  }
}

/** 仅用于展示的 MIME 提示（调试/扩展） */
export function previewMime(item: ScanItem): string {
  return blobMimeFor(item.type, item.ext);
}
