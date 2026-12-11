// U6: プラットフォーム層（保存先・ファイル選択・プロジェクト保存・能力検出）
import type { Platform } from '../engine/interfaces';
import { detectSyncCaps, makeCaps, probeOpfs, safeGet } from './caps';
import { pickFiles } from './pick';
import { cleanupOpfsTemp, openSaveTarget, saveText, type SaveEnv } from './save';
import { createIdbStorage, createMemoryStorage, openDb } from './storage';

export { detectSyncCaps, isArtifact, isMobile, inIframe } from './caps';
export { downloadsErrorMessage, SaveError, toSaveError } from './downloads';
export { ensurePermission, createMemoryStorage, DB_NAME } from './storage';
export { anchorDownload, isAbortError } from './save';
export { openPickerTypes } from './pick';

export async function createPlatform(): Promise<Platform> {
  const g = globalThis as Record<string, any>;
  const base = detectSyncCaps(g);
  const [db, opfsRoot] = await Promise.all([openDb(safeGet(g, 'indexedDB') ?? null), probeOpfs(g)]);
  base.indexedDb = !!db;
  base.opfs = !!opfsRoot;
  const caps = makeCaps(base, g);
  const storage = db ? createIdbStorage(db) : createMemoryStorage();
  void cleanupOpfsTemp(opfsRoot);
  const env: SaveEnv = { g, opfsRoot: () => opfsRoot };
  return {
    caps,
    storage,
    openSaveTarget: (name, mime) => openSaveTarget(env, name, mime),
    saveText: (name, mime, text) => saveText(env, name, mime, text),
    pickFiles: (accept, multiple) => pickFiles(g, accept, multiple),
  };
}
