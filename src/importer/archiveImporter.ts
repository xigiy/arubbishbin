// 压缩包导入（文件夹导入的兜底）：直接读取 .zip / .tar / .tar.gz / .tgz，
// 解压为带相对路径的文件条目后交给文件夹扫描器统一识别（数字前缀、中场、角色、专属过场等语法完全一致）。
//
// 设计要点：
//   - ZIP 只读取中央目录，随后按条目 slice 压缩数据；优先用浏览器原生 DecompressionStream
//     （流式解压，不把整包或整个大文件读入内存），旧浏览器回退 fflate 纯 JS 解压。
//   - 不解压嵌套压缩包（压缩包内的 zip 会被当作不支持的文件忽略）。
//   - 跳过 __MACOSX、.DS_Store、._* 等系统垃圾；加密或使用了不支持压缩方法的条目会跳过并提示。

import { gunzipSync, inflateSync } from 'fflate';
import { parseFileNameSyntax } from '../naming';
import type { ImportProgress } from '../types';
import type { ImportPathEntry } from './folderImporter';

export interface ExtractArchiveOptions {
  onProgress: (progress: ImportProgress) => void;
  isCancelled: () => boolean;
}

export interface ExtractArchiveResult {
  entries: ImportPathEntry[];
  cancelled: boolean;
  /** 被跳过的条目数（加密、不支持的压缩方法、损坏等） */
  skipped: number;
}

class ArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArchiveError';
  }
}

type ArchiveKind = 'zip' | 'tar' | 'targz';

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const MAX_CENTRAL_BYTES = 256 * 1024 * 1024;

function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof (blob as any).arrayBuffer === 'function') {
    return (blob as any).arrayBuffer().then((buf: ArrayBuffer) => new Uint8Array(buf));
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error || new ArchiveError('读取文件失败'));
    reader.readAsArrayBuffer(blob);
  });
}

function errText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  const s = String(err == null ? '' : err);
  return s || '未知错误';
}

function decodeUtf8(bytes: Uint8Array, fatal: boolean): string | null {
  try {
    return new TextDecoder('utf-8', { fatal }).decode(bytes);
  } catch (err) {
    return null;
  }
}

/** ZIP 文件名解码：UTF-8 标记优先；否则先尝试严格 UTF-8，失败后按 GB18030 / GBK（Windows 中文压缩包常见） */
function decodeZipName(bytes: Uint8Array, utf8Flag: boolean): string {
  if (utf8Flag) {
    const s = decodeUtf8(bytes, false);
    if (s !== null) return s;
  } else {
    const strict = decodeUtf8(bytes, true);
    if (strict !== null) return strict;
    const labels = ['gb18030', 'gbk'];
    for (let i = 0; i < labels.length; i++) {
      try {
        return new TextDecoder(labels[i]).decode(bytes);
      } catch (err) {
        /* 尝试下一个编码 */
      }
    }
  }
  return decodeUtf8(bytes, false) || '';
}

function u16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function u32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

function u64(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return lo + hi * 4294967296;
}

/** 规范化压缩包内路径；含 `..` 或空路径返回 null（防目录穿越） */
function cleanArchivePath(raw: string): string | null {
  const segs = raw.replace(/\\/g, '/').replace(/\0/g, '').split('/');
  const out: string[] = [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i].trim();
    if (!seg || seg === '.') continue;
    if (seg === '..') return null;
    out.push(seg);
  }
  return out.length ? out.join('/') : null;
}

function isJunkPath(path: string): boolean {
  const parts = path.split('/');
  if (parts[0] === '__MACOSX') return true;
  const base = parts[parts.length - 1] || '';
  return base === '.DS_Store' || base === 'Thumbs.db' || base === 'desktop.ini' || base.indexOf('._') === 0;
}

function archiveRootName(fileName: string): string {
  let name = (fileName || '').replace(/\.(tar\.gz|tgz|zip|tar|gz)$/i, '').trim();
  name = name.replace(/[\\/:*?"<>|]+/g, '-').replace(/^\.+/, '').replace(/\.+$/, '');
  return name || '压缩包';
}

/**
 * 压缩包根目录整理：
 *   - 压缩包内只有一个顶层文件夹（常见于「压缩文件夹」）且它不是数字前缀节目文件夹时，把它当作所选根目录；
 *   - 其余情况（根目录直接有文件、多个顶层目录、或顶层文件夹本身是 `1-节目一/`）统一加一层压缩包名作为根目录，
 *     这样节目文件夹检测与分组规则和「选择文件夹导入」完全一致。
 */
function finalizeEntries(raw: ImportPathEntry[], archiveName: string): ImportPathEntry[] {
  if (!raw.length) return raw;
  const tops = new Set<string>();
  let hasTopFile = false;
  for (let i = 0; i < raw.length; i++) {
    const idx = raw[i].path.indexOf('/');
    if (idx === -1) hasTopFile = true;
    else tops.add(raw[i].path.slice(0, idx));
  }
  const single = tops.size === 1 && !hasTopFile ? Array.from(tops)[0] : '';
  const singleIsProgramFolder = !!single && parseFileNameSyntax(single).sortNumber !== null;
  if (single && !singleIsProgramFolder) return raw;
  const root = archiveRootName(archiveName) + '/';
  return raw.map((entry) => ({ file: entry.file, path: root + entry.path }));
}

// ================================================================ ZIP

interface ZipEntry {
  path: string;
  method: number;
  compSize: number;
  uncompSize: number;
  localOffset: number;
}

interface ZipDirectory {
  entries: ZipEntry[];
  skipped: number;
  bytesTotal: number;
}

async function readZipDirectory(file: File): Promise<ZipDirectory> {
  if (file.size < 22) throw new ArchiveError('不是有效的 ZIP 压缩包（文件过小）');
  const tailLen = Math.min(file.size, 65557);
  const tailStart = file.size - tailLen;
  const tail = await readBlobBytes(file.slice(tailStart));
  const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === EOCD_SIG) {
      const commentLen = u16(tv, i + 20);
      if (i + 22 + commentLen <= tail.length) {
        eocd = i;
        break;
      }
    }
  }
  if (eocd < 0) throw new ArchiveError('不是有效的 ZIP 压缩包（找不到中央目录）');

  let total = u16(tv, eocd + 10);
  let cdSize = u32(tv, eocd + 12);
  let cdOffset = u32(tv, eocd + 16);

  // ZIP64
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locRel = eocd - 20;
    if (locRel >= 0 && tv.getUint32(locRel, true) === ZIP64_LOCATOR_SIG) {
      const z64Off = u64(tv, locRel + 8);
      if (z64Off + 56 > file.size) throw new ArchiveError('ZIP64 目录偏移无效');
      const z64 = await readBlobBytes(file.slice(z64Off, z64Off + 56));
      const zv = new DataView(z64.buffer, z64.byteOffset, z64.byteLength);
      if (zv.byteLength >= 56 && zv.getUint32(0, true) === ZIP64_EOCD_SIG) {
        total = u64(zv, 32);
        cdSize = u64(zv, 40);
        cdOffset = u64(zv, 48);
      }
    }
  }

  if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > file.size) {
    throw new ArchiveError('ZIP 中央目录超出文件范围，压缩包可能已损坏');
  }
  if (cdSize > MAX_CENTRAL_BYTES) throw new ArchiveError('ZIP 中央目录过大，无法解析');
  if (total <= 0) return { entries: [], skipped: 0, bytesTotal: 0 };

  const cd = await readBlobBytes(file.slice(cdOffset, cdOffset + cdSize));
  const dv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const entries: ZipEntry[] = [];
  let skipped = 0;
  let bytesTotal = 0;
  let p = 0;

  for (let i = 0; i < total; i++) {
    if (p + 46 > cd.length || u32(dv, p) !== CENTRAL_SIG) {
      throw new ArchiveError('ZIP 中央目录损坏，压缩包可能不完整');
    }
    const flags = u16(dv, p + 8);
    const method = u16(dv, p + 10);
    let compSize = u32(dv, p + 20);
    let uncompSize = u32(dv, p + 24);
    const nameLen = u16(dv, p + 28);
    const extraLen = u16(dv, p + 30);
    const commentLen = u16(dv, p + 32);
    let localOffset = u32(dv, p + 42);
    const nameStart = p + 46;
    const extraStart = nameStart + nameLen;
    const next = extraStart + extraLen + commentLen;
    if (next > cd.length) throw new ArchiveError('ZIP 中央目录条目越界');

    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
      let ep = extraStart;
      const extraEnd = extraStart + extraLen;
      while (ep + 4 <= extraEnd) {
        const id = u16(dv, ep);
        const size = u16(dv, ep + 2);
        if (id === 0x0001) {
          let fp = ep + 4;
          const fend = Math.min(fp + size, extraEnd);
          if (uncompSize === 0xffffffff && fp + 8 <= fend) { uncompSize = u64(dv, fp); fp += 8; }
          if (compSize === 0xffffffff && fp + 8 <= fend) { compSize = u64(dv, fp); fp += 8; }
          if (localOffset === 0xffffffff && fp + 8 <= fend) { localOffset = u64(dv, fp); fp += 8; }
          break;
        }
        ep += 4 + size;
      }
    }

    const name = decodeZipName(cd.subarray(nameStart, extraStart), (flags & 0x800) !== 0);
    p = next;
    if (!name || name.charAt(name.length - 1) === '/') continue; // 目录条目
    const path = cleanArchivePath(name);
    if (!path || isJunkPath(path)) continue;
    if ((flags & 0x0001) !== 0 || (method !== 0 && method !== 8)) {
      skipped++;
      continue;
    }
    if (localOffset < 0 || localOffset + 30 > file.size || compSize < 0 || compSize > file.size) {
      skipped++;
      continue;
    }
    entries.push({ path, method, compSize, uncompSize, localOffset });
    bytesTotal += uncompSize;
  }

  return { entries, skipped, bytesTotal };
}

async function inflateWithFflate(blob: Blob): Promise<Blob> {
  const bytes = await readBlobBytes(blob);
  const out = inflateSync(bytes);
  return new Blob([out as any]);
}

async function extractZipEntry(file: File, entry: ZipEntry): Promise<Blob> {
  const header = await readBlobBytes(file.slice(entry.localOffset, entry.localOffset + 30));
  if (header.length < 30) throw new ArchiveError('ZIP 条目头不完整');
  const hv = new DataView(header.buffer, header.byteOffset, header.byteLength);
  if (hv.getUint32(0, true) !== LOCAL_SIG) throw new ArchiveError('ZIP 条目头签名错误');
  const nameLen = u16(hv, 26);
  const extraLen = u16(hv, 28);
  const start = entry.localOffset + 30 + nameLen + extraLen;
  const end = start + entry.compSize;
  if (start < 0 || end > file.size) throw new ArchiveError('ZIP 条目数据超出文件范围');
  const compressed = file.slice(start, end);

  if (entry.method === 0) {
    if (entry.uncompSize > 0 && compressed.size !== entry.uncompSize) {
      throw new ArchiveError('ZIP 存储条目大小不符');
    }
    return compressed;
  }

  const DS = (globalThis as any).DecompressionStream;
  let out: Blob | null = null;
  if (typeof DS === 'function') {
    try {
      const stream = compressed.stream().pipeThrough(new DS('deflate-raw'));
      out = await new Response(stream).blob();
    } catch (err) {
      out = null;
    }
  }
  if (!out) {
    try {
      out = await inflateWithFflate(compressed);
    } catch (err) {
      throw new ArchiveError('解压失败：' + errText(err));
    }
  }
  if (entry.uncompSize > 0 && out.size !== entry.uncompSize) {
    throw new ArchiveError('解压后大小与目录记录不符');
  }
  return out;
}

// ================================================================ TAR

function readTarString(bytes: Uint8Array, offset: number, length: number): string {
  let end = offset + length;
  for (let i = offset; i < offset + length; i++) {
    if (bytes[i] === 0) { end = i; break; }
  }
  const slice = bytes.subarray(offset, end);
  return decodeUtf8(slice, false) || '';
}

function readTarNumber(bytes: Uint8Array, offset: number, length: number): number {
  if ((bytes[offset] & 0x80) !== 0) {
    // GNU base-256（大文件）
    let value = bytes[offset] & 0x7f;
    for (let i = 1; i < length; i++) value = value * 256 + bytes[offset + i];
    return value;
  }
  const text = readTarString(bytes, offset, length).trim();
  if (!text) return 0;
  const value = parseInt(text, 8);
  return isFinite(value) && value >= 0 ? value : 0;
}

function parsePaxPath(bytes: Uint8Array): string {
  const text = decodeUtf8(bytes, false) || '';
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^\d+ path=(.*)$/.exec(lines[i]);
    if (m && m[1]) return m[1];
  }
  return '';
}

interface TarEntry {
  path: string;
  dataStart: number;
  size: number;
}

interface TarDirectory {
  entries: TarEntry[];
  bytesTotal: number;
}

async function readTarDirectory(tar: Blob): Promise<TarDirectory> {
  const entries: TarEntry[] = [];
  let bytesTotal = 0;
  let offset = 0;
  let pendingPath = '';

  while (offset + 512 <= tar.size) {
    const header = await readBlobBytes(tar.slice(offset, offset + 512));
    // 连续的 0 块表示归档结束
    let allZero = true;
    for (let i = 0; i < header.length; i++) {
      if (header[i] !== 0) { allZero = false; break; }
    }
    if (allZero) break;

    const typeByte = header[156];
    const type = String.fromCharCode(typeByte || 48);
    const size = readTarNumber(header, 124, 12);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (!isFinite(size) || size < 0 || dataEnd > tar.size) {
      throw new ArchiveError('TAR 条目超出文件范围，归档可能已损坏');
    }
    const nextOffset = dataStart + Math.ceil(size / 512) * 512;

    if (type === 'L') {
      const data = await readBlobBytes(tar.slice(dataStart, dataEnd));
      pendingPath = readTarString(data, 0, data.length);
      offset = nextOffset;
      continue;
    }
    if (type === 'x') {
      const data = await readBlobBytes(tar.slice(dataStart, dataEnd));
      const paxPath = parsePaxPath(data);
      if (paxPath) pendingPath = paxPath;
      offset = nextOffset;
      continue;
    }
    if (type === 'g' || type === 'K') {
      offset = nextOffset;
      continue;
    }

    let name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    if (prefix) name = prefix + '/' + name;
    if (pendingPath) {
      name = pendingPath;
      pendingPath = '';
    }

    const isFile = type === '0' || type === '\0' || type === '7';
    if (isFile && name) {
      const path = cleanArchivePath(name);
      if (path && !isJunkPath(path)) {
        entries.push({ path, dataStart, size });
        bytesTotal += size;
      }
    }
    offset = nextOffset;
  }

  return { entries, bytesTotal };
}

async function extractTar(
  tar: Blob,
  archiveName: string,
  opts: ExtractArchiveOptions,
  skippedIn: number
): Promise<ExtractArchiveResult> {
  const dir = await readTarDirectory(tar);
  const raw: ImportPathEntry[] = [];
  const skipped = skippedIn;
  if (!dir.entries.length) return { entries: [], cancelled: false, skipped };

  const total = dir.entries.length;
  let done = 0;
  let bytesDone = 0;
  opts.onProgress({ currentName: '正在解压…', done: 0, total, bytesDone: 0, bytesTotal: dir.bytesTotal });
  for (let i = 0; i < total; i++) {
    if (opts.isCancelled()) return { entries: [], cancelled: true, skipped };
    const entry = dir.entries[i];
    const base = entry.path.split('/').pop() || 'file';
    opts.onProgress({ currentName: base, done, total, bytesDone, bytesTotal: dir.bytesTotal });
    const blob = tar.slice(entry.dataStart, entry.dataStart + entry.size);
    raw.push({ file: new File([blob], base), path: entry.path });
    done++;
    bytesDone += entry.size;
    opts.onProgress({ currentName: base, done, total, bytesDone, bytesTotal: dir.bytesTotal });
  }
  return { entries: finalizeEntries(raw, archiveName), cancelled: false, skipped };
}

// ================================================================ 入口

async function decompressGzip(file: File): Promise<Blob> {
  const DS = (globalThis as any).DecompressionStream;
  if (typeof DS === 'function') {
    try {
      const stream = file.stream().pipeThrough(new DS('gzip'));
      return await new Response(stream).blob();
    } catch (err) {
      /* 回退 fflate */
    }
  }
  try {
    const bytes = await readBlobBytes(file);
    const out = gunzipSync(bytes);
    return new Blob([out as any]);
  } catch (err) {
    throw new ArchiveError('gzip 解压失败：' + errText(err));
  }
}

async function detectKind(file: File): Promise<ArchiveKind> {
  const magic = await readBlobBytes(file.slice(0, 512));
  const dv = new DataView(magic.buffer, magic.byteOffset, magic.byteLength);
  if (magic.length >= 4 && dv.getUint32(0, true) === LOCAL_SIG) return 'zip';
  if (magic.length >= 4 && dv.getUint32(0, true) === EOCD_SIG) return 'zip';
  if (magic.length >= 2 && magic[0] === 0x1f && magic[1] === 0x8b) return 'targz';
  if (magic.length >= 262 && readTarString(magic, 257, 5) === 'ustar') return 'tar';
  if (/\.zip$/i.test(file.name)) return 'zip';
  if (/\.(tar\.gz|tgz|gz)$/i.test(file.name)) return 'targz';
  if (/\.tar$/i.test(file.name)) return 'tar';
  throw new ArchiveError('无法识别的压缩包格式。支持 .zip、.tar、.tar.gz、.tgz');
}

/**
 * 解析压缩包为带路径的文件条目。
 * @param file 用户选择的压缩包
 */
export async function extractArchive(file: File, opts: ExtractArchiveOptions): Promise<ExtractArchiveResult> {
  const kind = await detectKind(file);
  if (kind === 'zip') {
    const dir = await readZipDirectory(file);
    if (!dir.entries.length) {
      return { entries: [], cancelled: false, skipped: dir.skipped };
    }
    if (opts.isCancelled()) return { entries: [], cancelled: true, skipped: dir.skipped };
    const total = dir.entries.length;
    const raw: ImportPathEntry[] = [];
    let done = 0;
    let bytesDone = 0;
    let skipped = dir.skipped;
    opts.onProgress({ currentName: '正在解压…', done: 0, total, bytesDone: 0, bytesTotal: dir.bytesTotal });
    for (let i = 0; i < dir.entries.length; i++) {
      if (opts.isCancelled()) return { entries: [], cancelled: true, skipped };
      const entry = dir.entries[i];
      const base = entry.path.split('/').pop() || 'file';
      opts.onProgress({ currentName: base, done, total, bytesDone, bytesTotal: dir.bytesTotal });
      let blob: Blob;
      try {
        blob = await extractZipEntry(file, entry);
      } catch (err) {
        // 单个条目损坏/解压失败：跳过并继续，避免整包作废
        skipped++;
        done++;
        bytesDone += entry.uncompSize;
        continue;
      }
      raw.push({ file: new File([blob], base), path: entry.path });
      done++;
      bytesDone += blob.size || entry.uncompSize;
      opts.onProgress({ currentName: base, done, total, bytesDone, bytesTotal: dir.bytesTotal });
    }
    return { entries: finalizeEntries(raw, file.name), cancelled: false, skipped };
  }

  if (kind === 'targz') {
    const tar = await decompressGzip(file);
    return extractTar(tar, file.name, opts, 0);
  }

  return extractTar(file, file.name, opts, 0);
}

export { ArchiveError };
