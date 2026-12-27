// 业务数据仓库：节目清单、分片文件、分片拼接、流程配置/播放状态 meta 与存储空间估算。

import { CHUNK_SIZE, getRoleConfig, isMediaProgram, ROLE_ORDER, blobMimeFor } from '../constants';
import type { FlowConfig, PersistedState, Program } from '../types';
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
  list.sort((a, b) => a.order - b.order || a.addedAt - b.addedAt);
  return list;
}

export async function putProgram(program: Program): Promise<void> {
  await putRecord('programs', program);
}

export async function putPrograms(programs: Program[]): Promise<void> {
  if (!programs.length) return;
  const db = await openDB();
  const tx = db.transaction('programs', 'readwrite');
  const done = txDone(tx);
  const store = tx.objectStore('programs');
  for (let i = 0; i < programs.length; i++) store.put(programs[i]);
  await done;
}

/** 写入单个 5MB 分片（ArrayBuffer 作为结构化克隆数据存入 IndexedDB） */
export async function putChunk(programId: string, index: number, data: ArrayBuffer): Promise<void> {
  const record: ChunkRecord = { key: chunkKey(programId, index), programId, index, data };
  await putRecord('chunks', record);
}

export async function readChunk(programId: string, index: number): Promise<ArrayBuffer | undefined> {
  const rec = await getRecord<ChunkRecord>('chunks', chunkKey(programId, index));
  return rec ? rec.data : undefined;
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

/** 删除节目元数据与所有分片（同一事务，保证不会留下孤儿分片） */
export async function deleteProgramWithChunks(programId: string): Promise<void> {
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

/** 清空全部对象仓库：用于「一键清空缓存」 */
export async function clearAllData(): Promise<void> {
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
