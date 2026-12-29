// 业务数据仓库：节目清单、文件缓存（IndexedDB 分片 / OPFS 整文件 / 会话内存）、
// 分片读取与拼接、流程配置/播放状态 meta 与存储空间估算。

import { CHUNK_SIZE, getRoleConfig, isMediaProgram, ROLE_ORDER, blobMimeFor } from '../constants';
import type { FlowConfig, PersistedState, Program, ProgramCacheStore } from '../types';
import { openDB, txDone, getRecord, getAllRecords, putRecord, deleteRecord } from './idb';

export interface ChunkRecord {
  key: string;
  programId: string;
  index: number;
  data: ArrayBuffer;
}

export interface MetaRecord<T = unknown> {
  key: string;
  value: T;
}

export interface StorageEstimateInfo {
  usage: number;
  quota: number;
}

// ================================================================ 文件缓存后端
//  - idb   ：5MB 分片写入 IndexedDB（默认，兼容旧版缓存）
//  - opfs  ：整文件写入 Origin Private File System，不分片；读取时按需 slice
//  - memory：不写入持久存储，只保留本次会话的 File 引用（不缓存模式 / 超过大小上限）

const OPFS_DIR_NAME = 'stage-player-files';

/** 节目文件当前会话内的缓存位置（loadPrograms / putProgram / 写入成功时登记） */
const programStores = new Map<string, ProgramCacheStore>();
/** 不缓存与超过上限的文件：仅本次会话有效，刷新后自动清理元数据 */
const memoryFiles = new Map<string, File>();
/** OPFS 读取到的 File 快照（同一会话内复用，避免反复打开文件） */
const opfsFileCache = new Map<string, File>();
let opfsDirPromise: Promise<any> | null = null;

export interface CacheWriteHooks {
  /** 已写入字节数回调（用于导入进度） */
  onBytes?: (bytes: number) => void;
  /** 返回 true 时中止写入并清理半成品 */
  isCancelled?: () => boolean;
}

function createCacheAbortError(): Error {
  const err = new Error('import cancelled');
  err.name = 'ImportCancelledError';
  return err;
}

/** 当前浏览器是否支持 OPFS 整文件写入（navigator.storage.getDirectory + createWritable） */
export function isOpfsSupported(): boolean {
  if (typeof navigator === 'undefined') return false;
  const storage = (navigator as any).storage;
  if (!storage || typeof storage.getDirectory !== 'function') return false;
  const ctor: any = typeof (globalThis as any).FileSystemFileHandle !== 'undefined' ? (globalThis as any).FileSystemFileHandle : null;
  if (ctor && ctor.prototype && typeof ctor.prototype.createWritable !== 'function') return false;
  return typeof (globalThis as any).FileSystemWritableFileStream !== 'undefined' || !ctor;
}

async function getOpfsDir(create: boolean): Promise<any | null> {
  if (!isOpfsSupported()) return null;
  if (!create) {
    try {
      const root = await (navigator as any).storage.getDirectory();
      return await root.getDirectoryHandle(OPFS_DIR_NAME, { create: false });
    } catch (err) {
      return null;
    }
  }
  if (!opfsDirPromise) {
    const pending = (async () => {
      const root = await (navigator as any).storage.getDirectory();
      return await root.getDirectoryHandle(OPFS_DIR_NAME, { create: true });
    })();
    opfsDirPromise = pending;
    pending.catch(() => {
      if (opfsDirPromise === pending) opfsDirPromise = null;
    });
  }
  return opfsDirPromise;
}

function sliceFileChunk(file: File, index: number): Promise<ArrayBuffer | undefined> {
  if (!file || index < 0) return Promise.resolve(undefined);
  const start = index * CHUNK_SIZE;
  if (start >= file.size) return Promise.resolve(undefined);
  const end = Math.min(file.size, start + CHUNK_SIZE);
  const slice = file.slice(start, end);
  if (typeof (slice as any).arrayBuffer === 'function') {
    return ((slice as any).arrayBuffer() as Promise<ArrayBuffer>);
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsArrayBuffer(slice);
  });
}

async function getOpfsFile(programId: string): Promise<File | null> {
  const cached = opfsFileCache.get(programId);
  if (cached) return cached;
  const dir = await getOpfsDir(false);
  if (!dir) return null;
  try {
    const handle = await dir.getFileHandle(programId);
    const file = (await handle.getFile()) as File;
    if (file && typeof file.size === 'number') {
      opfsFileCache.set(programId, file);
      return file;
    }
  } catch (err) {
    /* 文件不存在 */
  }
  return null;
}

/** 将整个文件写入 OPFS（单文件单句柄、不分片），支持进度回调与取消 */
export async function writeOpfsFile(programId: string, file: File, hooks: CacheWriteHooks = {}): Promise<void> {
  const dir = await getOpfsDir(true);
  if (!dir) throw new Error('当前浏览器不支持 OPFS');
  const handle = await dir.getFileHandle(programId, { create: true });
  const writable = (await handle.createWritable()) as any;
  try {
    if (typeof (file as any).stream === 'function') {
      const reader = (file.stream() as ReadableStream<Uint8Array>).getReader();
      try {
        for (;;) {
          if (hooks.isCancelled && hooks.isCancelled()) throw createCacheAbortError();
          const step = await reader.read();
          if (step.done) break;
          const value = step.value;
          if (!value || !value.byteLength) continue;
          await writable.write(value);
          if (hooks.onBytes) hooks.onBytes(value.byteLength);
        }
      } finally {
        try { const p = reader.cancel(); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch (err) { /* ignore */ }
        try { reader.releaseLock(); } catch (err) { /* ignore */ }
      }
    } else {
      const buffer = await file.arrayBuffer();
      if (hooks.isCancelled && hooks.isCancelled()) throw createCacheAbortError();
      await writable.write(buffer);
      if (hooks.onBytes) hooks.onBytes(buffer.byteLength);
    }
    await writable.close();
    programStores.set(programId, 'opfs');
    opfsFileCache.set(programId, file);
  } catch (err) {
    try { await writable.abort(); } catch (e) { /* ignore */ }
    try { await dir.removeEntry(programId); } catch (e) { /* ignore */ }
    throw err;
  }
}

/** 登记一个仅本次会话有效的文件引用（不缓存模式 / 超过缓存大小上限） */
export function putMemoryFile(programId: string, file: File): void {
  memoryFiles.set(programId, file);
  programStores.set(programId, 'memory');
}

export function registerProgramStore(programId: string, store: ProgramCacheStore): void {
  programStores.set(programId, store);
}

export function getProgramStore(programId: string): ProgramCacheStore {
  return programStores.get(programId) || 'idb';
}

/** 分片记录的主键：programId + 6 位补零序号（同一节目内可排序、便于定位） */
export function chunkKey(programId: string, index: number): string {
  const n = index < 0 ? 0 : Math.floor(index);
  return `${programId}:${('000000' + n).slice(-6)}`;
}

export function chunkCountForSize(size: number): number {
  return size <= 0 ? 0 : Math.ceil(size / CHUNK_SIZE);
}

export async function loadPrograms(): Promise<Program[]> {
  const list = await getAllRecords<Program>('programs');
  const kept: Program[] = [];
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const store: ProgramCacheStore = p.cacheStore === 'opfs' || p.cacheStore === 'memory' ? p.cacheStore : 'idb';
    if (store === 'memory') {
      // 上次会话「不缓存 / 超过大小上限」的节目只有内存引用，刷新后已失效：清理元数据，避免留下无法播放的条目
      try { await deleteRecord('programs', p.id); } catch (err) { /* 清理失败不阻断启动 */ }
      continue;
    }
    programStores.set(p.id, store);
    kept.push(p);
  }
  kept.sort((a, b) => a.order - b.order || a.addedAt - b.addedAt);
  return kept;
}

export async function putProgram(program: Program): Promise<void> {
  await putRecord('programs', program);
  programStores.set(program.id, program.cacheStore || programStores.get(program.id) || 'idb');
}

export async function putPrograms(programs: Program[]): Promise<void> {
  if (!programs.length) return;
  const db = await openDB();
  const tx = db.transaction('programs', 'readwrite');
  const done = txDone(tx);
  const store = tx.objectStore('programs');
  for (let i = 0; i < programs.length; i++) {
    const p = programs[i];
    store.put(p);
    programStores.set(p.id, p.cacheStore || programStores.get(p.id) || 'idb');
  }
  await done;
}

/** 写入单个 5MB 分片（ArrayBuffer 作为结构化克隆数据存入 IndexedDB） */
export async function putChunk(programId: string, index: number, data: ArrayBuffer): Promise<void> {
  const record: ChunkRecord = { key: chunkKey(programId, index), programId, index, data };
  await putRecord('chunks', record);
}

async function readIdbChunk(programId: string, index: number): Promise<ArrayBuffer | undefined> {
  const rec = await getRecord<ChunkRecord>('chunks', chunkKey(programId, index));
  return rec ? rec.data : undefined;
}

/**
 * 按节目实际缓存位置读取第 index 片（每片 CHUNK_SIZE 字节）：
 * IndexedDB 分片直接读记录；OPFS / 会话内存按需从整文件 slice。找不到返回 undefined。
 */
export async function readChunk(programId: string, index: number): Promise<ArrayBuffer | undefined> {
  const store = programStores.get(programId);
  if (store === 'opfs') {
    const file = await getOpfsFile(programId);
    return file ? sliceFileChunk(file, index) : undefined;
  }
  if (store === 'memory') {
    const file = memoryFiles.get(programId);
    return file ? sliceFileChunk(file, index) : undefined;
  }
  const data = await readIdbChunk(programId, index);
  if (data || store) return data;
  // 未登记（极少见）：再按会话内存、OPFS 兜底查找
  const mem = memoryFiles.get(programId);
  if (mem) return sliceFileChunk(mem, index);
  const opfs = await getOpfsFile(programId);
  if (opfs) return sliceFileChunk(opfs, index);
  return undefined;
}

/** 通过 programId 索引游标删除某节目的所有分片 */
export async function deleteChunksForProgram(programId: string): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('chunks', 'readwrite');
  const done = txDone(tx);
  const store = tx.objectStore('chunks');
  const req = store.index('programId').openKeyCursor(IDBKeyRange.only(programId));
  req.onsuccess = () => {
    const cursor = req.result;
    if (cursor) {
      store.delete(cursor.primaryKey);
      cursor.continue();
    }
  };
  await done;
}

/** 删除节目元数据与所有文件缓存（IndexedDB 分片 / OPFS 文件 / 会话内存引用） */
export async function deleteProgramWithChunks(programId: string): Promise<void> {
  memoryFiles.delete(programId);
  opfsFileCache.delete(programId);
  programStores.delete(programId);
  try {
    const dir = await getOpfsDir(false);
    if (dir) await dir.removeEntry(programId);
  } catch (err) {
    /* OPFS 中不存在该文件或浏览器不支持时忽略 */
  }
  const db = await openDB();
  const tx = db.transaction(['programs', 'chunks'], 'readwrite');
  const done = txDone(tx);
  tx.objectStore('programs').delete(programId);
  const chunkStore = tx.objectStore('chunks');
  const req = chunkStore.index('programId').openKeyCursor(IDBKeyRange.only(programId));
  req.onsuccess = () => {
    const cursor = req.result;
    if (cursor) {
      chunkStore.delete(cursor.primaryKey);
      cursor.continue();
    }
  };
  await done;
}

/** 清空全部对象仓库与 OPFS 文件：用于「一键清空缓存」 */
export async function clearAllData(): Promise<void> {
  memoryFiles.clear();
  opfsFileCache.clear();
  programStores.clear();
  try {
    const root = typeof navigator !== 'undefined' ? (navigator as any).storage : null;
    if (root && typeof root.getDirectory === 'function') {
      const rootDir = await root.getDirectory();
      if (rootDir && typeof rootDir.removeEntry === 'function') {
        // 从根目录递归删除整个缓存目录（对目录句柄自身调用 remove() 会抛 InvalidModificationError）
        await rootDir.removeEntry(OPFS_DIR_NAME, { recursive: true });
      }
    }
  } catch (err) {
    /* 目录不存在或浏览器不支持时忽略，不阻断 IndexedDB 清空 */
  }
  opfsDirPromise = null;
  const db = await openDB();
  const tx = db.transaction(['programs', 'chunks', 'meta'], 'readwrite');
  const done = txDone(tx);
  tx.objectStore('programs').clear();
  tx.objectStore('chunks').clear();
  tx.objectStore('meta').clear();
  await done;
}

/**
 * 分片读取并按顺序拼接为 Blob（回退路径，以及音频/图片/HTML/角色音乐加载）。
 * 每次只读一片，拼完即释放 ArrayBuffer 引用；大文件走 MediaSource 流式路径以避免峰值。
 */
export async function assembleBlobFromChunks(program: Program): Promise<Blob> {
  const mime = blobMimeFor(program.type, program.ext);
  const store = program.cacheStore || programStores.get(program.id) || 'idb';
  if (store === 'opfs') {
    const file = await getOpfsFile(program.id);
    if (!file) throw new Error(`读取 OPFS 缓存失败：找不到「${program.name}」的文件，请重新导入该文件`);
    return new Blob([file], { type: mime });
  }
  if (store === 'memory') {
    const file = memoryFiles.get(program.id);
    if (!file) throw new Error(`节目「${program.name}」未缓存到本地存储（不缓存模式或超过缓存大小上限），刷新后请重新导入`);
    return new Blob([file], { type: mime });
  }
  const total = chunkCountForSize(program.size);
  if (total === 0) return new Blob([], { type: mime });
  const parts: ArrayBuffer[] = [];
  for (let i = 0; i < total; i++) {
    let data: ArrayBuffer | undefined;
    try {
      data = await readChunk(program.id, i);
    } catch (err) {
      throw new Error(`读取本地缓存分片失败（第 ${i + 1}/${total} 片）`);
    }
    if (!data) {
      throw new Error(`本地缓存不完整（缺少第 ${i + 1}/${total} 片），请重新导入该文件`);
    }
    parts.push(data);
  }
  return new Blob(parts, { type: mime });
}

export async function saveMeta<T>(key: string, value: T): Promise<void> {
  const record: MetaRecord<T> = { key, value };
  await putRecord('meta', record);
}

export async function loadMeta<T>(key: string): Promise<T | undefined> {
  const record = await getRecord<MetaRecord<T>>('meta', key);
  return record ? record.value : undefined;
}

export async function deleteMeta(key: string): Promise<void> {
  await deleteRecord('meta', key);
}

/** navigator.storage.estimate() 特性检测；不可用或失败返回 null */
export async function getStorageEstimate(): Promise<StorageEstimateInfo | null> {
  const storage = typeof navigator !== 'undefined' ? (navigator as any).storage : null;
  if (!storage || typeof storage.estimate !== 'function') return null;
  try {
    const est = await storage.estimate();
    if (!est) return null;
    return { usage: Number(est.usage) || 0, quota: Number(est.quota) || 0 };
  } catch (err) {
    return null;
  }
}

/** 查询当前源是否已获得持久化存储；不支持则返回 null */
export async function getPersistedStatus(): Promise<boolean | null> {
  const storage = typeof navigator !== 'undefined' ? (navigator as any).storage : null;
  if (!storage || typeof storage.persisted !== 'function') return null;
  try {
    return !!(await storage.persisted());
  } catch (err) {
    return null;
  }
}

/** 请求持久化存储（降低浏览器在空间紧张时自动清理缓存的概率）；不支持返回 null */
export async function requestPersistentStorage(): Promise<boolean | null> {
  const storage = typeof navigator !== 'undefined' ? (navigator as any).storage : null;
  if (!storage || typeof storage.persist !== 'function') return null;
  try {
    if (typeof storage.persisted === 'function') {
      const already = await storage.persisted();
      if (already) return true;
    }
    return !!(await storage.persist());
  } catch (err) {
    return null;
  }
}

/**
 * 清理流程配置中已失效的引用（被删除的节目、类型不匹配的背景图/HTML/角色音乐）。
 * 返回是否发生了修改，调用方负责保存与提示。
 */
export function sanitizeFlowConfig(config: FlowConfig, programs: Program[]): boolean {
  const byId = new Map<string, Program>();
  for (let i = 0; i < programs.length; i++) byId.set(programs[i].id, programs[i]);
  let changed = false;

  for (const role of ROLE_ORDER) {
    const track = getRoleConfig(config, role);
    // 收集有效候选（存在且为音频/视频），去重并保持原顺序
    const srcIds = Array.isArray(track.programIds) ? track.programIds : [];
    const valid: string[] = [];
    for (let i = 0; i < srcIds.length; i++) {
      const id = srcIds[i];
      if (valid.indexOf(id) !== -1) {
        changed = true;
        continue;
      }
      const p = byId.get(id);
      if (p && isMediaProgram(p)) valid.push(id);
      else changed = true;
    }
    const nextPrimary = valid.length ? valid[0] : null;
    if (valid.length !== srcIds.length || nextPrimary !== track.programId) {
      track.programIds = valid;
      track.programId = nextPrimary;
      changed = true;
    }
  }
  if (config.openingBgImageId) {
    const p = byId.get(config.openingBgImageId);
    if (!p || p.type !== 'image') {
      config.openingBgImageId = null;
      changed = true;
    }
  }
  if (config.openingHtmlId) {
    const p = byId.get(config.openingHtmlId);
    if (!p || p.type !== 'html') {
      config.openingHtmlId = null;
      changed = true;
    }
  }
  if (config.warmupBgImageId) {
    const p = byId.get(config.warmupBgImageId);
    if (!p || p.type !== 'image') {
      config.warmupBgImageId = null;
      changed = true;
    }
  }
  if (config.warmupHtmlId) {
    const p = byId.get(config.warmupHtmlId);
    if (!p || p.type !== 'html') {
      config.warmupHtmlId = null;
      changed = true;
    }
  }
  if (config.endingBgImageId) {
    const p = byId.get(config.endingBgImageId);
    if (!p || p.type !== 'image') {
      config.endingBgImageId = null;
      changed = true;
    }
  }
  if (config.endingHtmlId) {
    const p = byId.get(config.endingHtmlId);
    if (!p || p.type !== 'html') {
      config.endingHtmlId = null;
      changed = true;
    }
  }
  if (config.interludeBgImageId) {
    const p = byId.get(config.interludeBgImageId);
    if (!p || p.type !== 'image') {
      config.interludeBgImageId = null;
      changed = true;
    }
  }
  if (config.interludeHtmlId) {
    const p = byId.get(config.interludeHtmlId);
    if (!p || p.type !== 'html') {
      config.interludeHtmlId = null;
      changed = true;
    }
  }
  return changed;
}

/**
 * 清理节目上失效的专属过场引用（被删除或非音视频），并识别被引用但缺少 scopedRole 的隐藏曲目。
 * 返回是否发生修改。
 */
export function sanitizeProgramInterludes(programs: Program[]): boolean {
  const byId = new Map<string, Program>();
  for (let i = 0; i < programs.length; i++) byId.set(programs[i].id, programs[i]);
  let changed = false;
  const referenced = new Set<string>();
  for (let i = 0; i < programs.length; i++) {
    const p = programs[i];
    if (!Array.isArray(p.interludeIds)) continue;
    const next: string[] = [];
    for (let j = 0; j < p.interludeIds.length; j++) {
      const id = p.interludeIds[j];
      if (typeof id !== 'string' || !id || id === p.id || next.indexOf(id) !== -1) {
        changed = true;
        continue;
      }
      const m = byId.get(id);
      if (!m || !isMediaProgram(m)) {
        changed = true;
        continue;
      }
      next.push(id);
      referenced.add(id);
    }
    if (next.length !== p.interludeIds.length) {
      if (next.length) p.interludeIds = next;
      else delete p.interludeIds;
      changed = true;
    }
  }
  return changed;
}
