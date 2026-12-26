// 文件夹导入：类型识别、.url 解析、保留相对路径、分片写入与进度/取消支持。
// 不一次性读入整个文件：每次只对 5MB 的 slice 调用 arrayBuffer() 并立刻写入 IndexedDB。

import {
  CHUNK_SIZE,
  blobMimeFor,
  detectRoleFromPath,
  typeFromExt,
} from '../constants';
import { parseFileNameSyntax } from '../naming';
import type { ImportProgress, Program, ProgramType, WebOpenMode } from '../types';
import { normalizeHttpUrl, yieldToUi } from '../utils';
import { deleteProgramWithChunks, putChunk, putProgram } from '../storage/repository';

export interface ScanFileItem {
  kind: 'file';
  name: string;
  file: File;
  relativePath: string;
  ext: string;
  type: Exclude<ProgramType, 'web'>;
  group: string;
}

export interface ScanWebItem {
  kind: 'web';
  name: string;
  relativePath: string;
  ext: string;
  type: 'web';
  group: string;
  url: string;
  openMode: WebOpenMode;
}

export type ScanItem = ScanFileItem | ScanWebItem;

export interface ScanResult {
  items: ScanItem[];
  ignored: number;
  totalBytes: number;
}

export interface ImportOptions {
  startOrder: number;
  onProgress: (progress: ImportProgress) => void;
  /** 每处理完一片/一个文件检查一次，返回 true 立即中止并回滚本次写入 */
  isCancelled: () => boolean;
}

export interface ImportResult {
  programs: Program[];
  cancelled: boolean;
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

function parseUrlShortcut(text: string): string | null {
  const lineMatch = text.match(/^\s*URL\s*=\s*(.+?)\s*$/im);
  if (lineMatch && lineMatch[1]) {
    const normalized = normalizeHttpUrl(lineMatch[1].replace(/^["']|["']$/g, ''));
    if (normalized) return normalized;
  }
  // 兼容没有 [InternetShortcut] 头的极简文件：直接出现 http(s) 链接
  const fallback = text.match(/https?:\/\/[^\s"'<>]+/i);
  if (fallback) return normalizeHttpUrl(fallback[0]);
  return null;
}

interface ScanEntry {
  item: ScanItem;
  /** 所在文件夹（含所选根目录，不含文件名），用于同目录内排序 */
  dirKey: string;
  /** 原始文件名（含扩展名），用于同目录同序号时稳定排序 */
  baseName: string;
  sortNumber: number | null;
  isMidBreak: boolean;
  /** 角色音乐文件（音频/视频且命中角色规则），计算「中场」位置时不计入普通节目数量 */
  isRole: boolean;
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

  let normalCount = 0;
  for (let i = 0; i < nonMid.length; i++) {
    if (!nonMid[i].isRole) normalCount++;
  }
  if (normalCount === 0) return nonMid.concat(mids);

  // 找到第 round(normalCount / 2) 个普通节目之后的位置
  const target = Math.round(normalCount / 2);
  let idx = 0;
  let seen = 0;
  while (idx < nonMid.length && seen < target) {
    if (!nonMid[idx].isRole) seen++;
    idx++;
  }
  return nonMid.slice(0, idx).concat(mids, nonMid.slice(idx));
}

/**
 * 第一遍扫描：只读取文件名、大小与 .url 文本，不读取媒体内容，速度快且不占内存。
 */
export async function scanFolderFiles(files: File[]): Promise<ScanResult> {
  const entries: ScanEntry[] = [];
  let ignored = 0;
  let totalBytes = 0;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const rawPath = (file as any).webkitRelativePath;
    const relativePath = typeof rawPath === 'string' && rawPath ? rawPath : file.name;
    const ext = getExt(file.name);
    const type = typeFromExt(ext);
    if (!type) {
      ignored++;
      continue;
    }
    const segs = splitPath(relativePath);
    const baseFileName = segs.length ? segs[segs.length - 1] : file.name;
    const dirKey = segs.slice(0, -1).join('/');
    const group = computeGroup(relativePath);

    // 文件夹语法：去掉 `1-` 之类的数字前缀得到展示名，同时记录排序序号与是否「中场休息」
    const baseNoExt = stripExt(baseFileName) || baseFileName;
    const syntax = parseFileNameSyntax(baseNoExt);
    const displayName = syntax.displayBase || baseNoExt;
    const isMidBreak = syntax.isMidBreak;

    if (type === 'web') {
      // .url 快捷方式：尝试按「跳转新窗口」添加，避免大量网站禁止 iframe 嵌入
      let url: string | null = null;
      try {
        const text = await readTextSlice(file, 64 * 1024);
        url = parseUrlShortcut(text);
      } catch (err) {
        url = null;
      }
      if (!url) {
        ignored++;
        continue;
      }
      let name = displayName;
      if (!name) {
        try { name = new URL(url).hostname; } catch (err) { name = '网页'; }
      }
      entries.push({
        item: {
          kind: 'web',
          name,
          relativePath,
          ext,
          type: 'web',
          group,
          url,
          openMode: 'window',
        },
        dirKey,
        baseName: baseFileName,
        sortNumber: syntax.sortNumber,
        isMidBreak: false,
        isRole: false,
      });
      continue;
    }

    const name = displayName || baseFileName;
    totalBytes += file.size;
    const isRole = (type === 'audio' || type === 'video') && !!detectRoleFromPath(relativePath);
    entries.push({
      item: {
        kind: 'file',
        name,
        file,
        relativePath,
        ext,
        type: type as Exclude<ProgramType, 'web'>,
        group,
      },
      dirKey,
      baseName: baseFileName,
      sortNumber: syntax.sortNumber,
      isMidBreak: isMidBreak && !isRole,
      isRole,
    });
  }

  const ordered = orderEntries(entries);
  const items: ScanItem[] = ordered.map((e) => e.item);
  return { items, ignored, totalBytes };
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
  let done = 0;
  let bytesDone = 0;
  let order = options.startOrder;
  const programs: Program[] = [];
  const createdIds: string[] = [];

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
      const chunkCount = file.size <= 0 ? 0 : Math.ceil(file.size / CHUNK_SIZE);
      createdIds.push(id);
      let offset = 0;
      for (let idx = 0; idx < chunkCount; idx++) {
        if (options.isCancelled()) throw new ImportCancelledError();
        const end = Math.min(file.size, offset + CHUNK_SIZE);
        let buffer: ArrayBuffer;
        try {
          buffer = await readSlice(file, offset, end);
        } catch (err) {
          throw new Error(`读取文件「${item.name}」失败`);
        }
        if (options.isCancelled()) throw new ImportCancelledError();
        try {
          await putChunk(id, idx, buffer);
        } catch (err) {
          throw new Error(`写入缓存失败（可能是浏览器存储空间不足）：${String((err as any)?.message || err)}`);
        }
        bytesDone += buffer.byteLength;
        offset = end;
        progress(item.name);
        // 每写完一片让出一次主线程，确保进度条刷新与取消按钮可响应
        await yieldToUi();
      }
      if (options.isCancelled()) throw new ImportCancelledError();
      await putProgram(base);
      programs.push(base);
      done++;
      progress(item.name);
      await yieldToUi();
    }
    return { programs, cancelled: false };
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
