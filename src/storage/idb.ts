// 轻量 IndexedDB Promise 封装：不依赖任何第三方库。
// 对象仓库：
//   programs（keyPath: id）       节目元数据
//   chunks  （keyPath: key）      文件分片（每片 5MB），带 programId 索引便于按节目删除
//   meta    （keyPath: key）      流程配置 flowConfig / 播放状态 appState

import { DB_NAME, DB_VERSION } from '../constants';

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  const promise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前浏览器不支持 IndexedDB，无法保存节目缓存'));
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('programs')) {
        db.createObjectStore('programs', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('chunks')) {
        const chunks = db.createObjectStore('chunks', { keyPath: 'key' });
        chunks.createIndex('programId', 'programId', { unique: false });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // 其他标签页升级数据库时关闭当前连接，避免阻塞
      db.onversionchange = () => {
        try { db.close(); } catch (err) { /* ignore */ }
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('打开本地数据库失败'));
    request.onblocked = () => reject(new Error('本地数据库被其他标签页占用，请关闭其他页面后重试'));
  });
  dbPromise = promise;
  promise.catch(() => {
    if (dbPromise === promise) dbPromise = null;
  });
  return promise;
}

export function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB 请求失败'));
  });
}

/** 等待事务提交完成；任何 request 错误都会让事务中止并触发 reject */
export function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    tx.onerror = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('IndexedDB 事务失败'));
    };
    tx.onabort = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('IndexedDB 事务已中止（可能是存储空间不足）'));
    };
  });
}

export async function getRecord<T>(store: string, key: IDBValidKey): Promise<T | undefined> {
  const db = await openDB();
  return new Promise<T | undefined>((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(store, 'readonly');
    } catch (err) {
      reject(err);
      return;
    }
    const req = tx.objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error || new Error('读取本地数据失败'));
  });
}

export async function getAllRecords<T>(store: string): Promise<T[]> {
  const db = await openDB();
  return new Promise<T[]>((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(store, 'readonly');
    } catch (err) {
      reject(err);
      return;
    }
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => resolve((req.result as T[]) || []);
    req.onerror = () => reject(req.error || new Error('读取本地数据失败'));
  });
}

/** 写入/覆盖一条记录，等待事务完成后返回（保证落盘） */
export async function putRecord(store: string, value: unknown): Promise<void> {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  const done = txDone(tx);
  tx.objectStore(store).put(value);
  await done;
}

export async function deleteRecord(store: string, key: IDBValidKey): Promise<void> {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  const done = txDone(tx);
  tx.objectStore(store).delete(key);
  await done;
}

export async function clearStore(store: string): Promise<void> {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  const done = txDone(tx);
  tx.objectStore(store).clear();
  await done;
}
