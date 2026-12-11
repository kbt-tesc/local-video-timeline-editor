// プロジェクト保存（spec 8章）。IndexedDB、使えなければメモリ（available=false）。
import type { ProjectStorage } from '../engine/interfaces';
import { deserializeProject, serializeProject } from '../model/serialize';
import type { Project } from '../model/types';
import { safeGet, withTimeout } from './caps';

export const DB_NAME = 'local-video-editor';
export const DB_VERSION = 1;
const PROJECTS = 'projects';
const HANDLES = 'handles';

interface ProjectRecord { id: string; name: string; updatedAt: number; json: string }

/** メモリ実装。永続化されないので available=false */
export function createMemoryStorage(): ProjectStorage {
  const recs = new Map<string, ProjectRecord>();
  const handles = new Map<string, FileSystemFileHandle>();
  return {
    available: false,
    async save(p) {
      recs.set(p.id, { id: p.id, name: p.name, updatedAt: Date.now(), json: serializeProject(p) });
    },
    async load(id) {
      const r = recs.get(id);
      return r ? deserializeProject(r.json) : null;
    },
    async list() {
      return [...recs.values()].map(({ id, name, updatedAt }) => ({ id, name, updatedAt })).sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async remove(id) {
      recs.delete(id);
    },
    async saveHandle(assetId, h) {
      handles.set(assetId, h);
    },
    async loadHandle(assetId) {
      return handles.get(assetId) ?? null;
    },
  };
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** DB を開く。opaque origin などで例外・失敗なら null */
export function openDb(factory?: IDBFactory | null): Promise<IDBDatabase | null> {
  // 引数省略時のみ globalThis から取る（sandbox iframe では getter 自体が例外を投げる）。
  // createPlatform は safeGet の結果（取れなければ null）を渡すので、ここで再取得して例外にならないようにする
  if (factory === undefined) factory = safeGet(globalThis, 'indexedDB') as IDBFactory | undefined;
  if (!factory || typeof factory.open !== 'function') return Promise.resolve(null);
  const p = new Promise<IDBDatabase | null>((resolve) => {
    let r: IDBOpenDBRequest;
    try {
      r = factory.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains(PROJECTS)) db.createObjectStore(PROJECTS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(HANDLES)) db.createObjectStore(HANDLES);
    };
    r.onsuccess = () => {
      const db = r.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    r.onerror = () => resolve(null);
    r.onblocked = () => resolve(null);
  });
  return withTimeout(p, 3000, null);
}

export function createIdbStorage(db: IDBDatabase): ProjectStorage {
  const store = (name: string, mode: IDBTransactionMode) => db.transaction(name, mode).objectStore(name);
  return {
    available: true,
    async save(p: Project) {
      const rec: ProjectRecord = { id: p.id, name: p.name, updatedAt: Date.now(), json: serializeProject(p) };
      await req(store(PROJECTS, 'readwrite').put(rec));
    },
    async load(id) {
      const rec = (await req(store(PROJECTS, 'readonly').get(id))) as ProjectRecord | undefined;
      if (!rec) return null;
      try {
        return deserializeProject(rec.json);
      } catch (e) {
        console.warn('プロジェクトの読み込みに失敗', e);
        return null;
      }
    },
    async list() {
      const all = (await req(store(PROJECTS, 'readonly').getAll())) as ProjectRecord[];
      return all.map(({ id, name, updatedAt }) => ({ id, name, updatedAt })).sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async remove(id) {
      await req(store(PROJECTS, 'readwrite').delete(id));
    },
    async saveHandle(assetId, h) {
      await req(store(HANDLES, 'readwrite').put(h, assetId));
    },
    async loadHandle(assetId) {
      const h = await req(store(HANDLES, 'readonly').get(assetId));
      return (h as FileSystemFileHandle | undefined) ?? null;
    },
  };
}

/**
 * ハンドルの読み取り許可を確認・要求する。requestPermission はユーザー操作（クリック）中に呼ぶこと。
 * 非対応環境（queryPermission が無い）は true。
 */
export async function ensurePermission(handle: FileSystemFileHandle, mode: 'read' | 'readwrite' = 'read'): Promise<boolean> {
  const h = handle as any;
  try {
    if (typeof h.queryPermission === 'function' && (await h.queryPermission({ mode })) === 'granted') return true;
    if (typeof h.requestPermission === 'function') return (await h.requestPermission({ mode })) === 'granted';
    return typeof h.queryPermission !== 'function';
  } catch {
    return false;
  }
}
