// 書き出しの保存先とテキスト保存（spec 6章の出力先）。
import type { SaveTarget } from '../engine/interfaces';
import { isArtifact } from './caps';
import { saveViaDownloads } from './downloads';

type G = Record<string, any>;

export const OPFS_TMP_DIR = 'export-tmp';
/** blob URL / OPFS 一時ファイルを片付けるまでの時間 */
export const CLEANUP_DELAY_MS = 120_000;

export function extOf(name: string): string | null {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(name);
  return m ? `.${m[1].toLowerCase()}` : null;
}

const MIME_DESC: Record<string, string> = {
  'video/mp4': 'MP4 動画',
  'video/webm': 'WebM 動画',
  'application/json': 'JSON',
  'application/x-subrip': 'SRT 字幕',
  'text/plain': 'テキスト',
};

/** showSaveFilePicker の types */
export function savePickerTypes(name: string, mime: string): { description: string; accept: Record<string, string[]> }[] | undefined {
  const ext = extOf(name);
  const m = (mime || '').split(';')[0].trim();
  if (!ext || !/^[a-z]+\/[a-z0-9.+-]+$/i.test(m)) return undefined;
  return [{ description: MIME_DESC[m] ?? ext.slice(1).toUpperCase(), accept: { [m]: [ext] } }];
}

export function isAbortError(e: unknown): boolean {
  return (e as any)?.name === 'AbortError';
}

/** <a download> でダウンロードさせる。URL は delay 後に revoke */
export function anchorDownload(blob: Blob, name: string, g: G = globalThis, delay = CLEANUP_DELAY_MS): void {
  const doc = g.document as Document;
  const url = (g.URL as typeof URL).createObjectURL(blob);
  const a = doc.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  a.style.display = 'none';
  doc.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => (g.URL as typeof URL).revokeObjectURL(url), delay);
}

/**
 * 実体の書き込みストリームを包む。mediabunny は finalize / cancel のどちらでも writer.close() を呼ぶため、
 * そのまま渡すと中断時にも不完全なファイルが確定してしまう。包んだ側の close は何もしないで、
 * 実体の close / abort は finish / abort で行う。
 */
export function wrapWritable(inner: WritableStream): { writable: WritableStream; commit(): Promise<void>; discard(): Promise<void> } {
  const w = inner.getWriter();
  let settled = false;
  let failed: unknown = null;
  const writable = new WritableStream<unknown>({
    async write(chunk) {
      try {
        await w.write(chunk);
      } catch (e) {
        failed = e;
        throw e;
      }
    },
    close() {},
    abort() {},
  });
  return {
    writable,
    async commit() {
      if (settled) return;
      settled = true;
      if (failed) throw failed;
      await w.close();
    },
    async discard() {
      if (settled) return;
      settled = true;
      try {
        await w.abort();
      } catch {
        /* 既に閉じている */
      }
    },
  };
}

function bufferTarget(onBuffer: (buf: ArrayBuffer) => Promise<void>): SaveTarget {
  let done = false;
  return {
    kind: 'buffer',
    async finish(result) {
      if (done) return;
      if (!result) throw new Error('保存するデータがありません');
      done = true;
      await onBuffer(result);
    },
    async abort() {
      done = true;
    },
  };
}

function streamTarget(inner: WritableStream, hooks: { afterCommit?: () => Promise<void>; afterDiscard?: () => Promise<void> } = {}): SaveTarget {
  const w = wrapWritable(inner);
  let done = false;
  return {
    kind: 'stream',
    writable: w.writable,
    async finish() {
      if (done) return;
      done = true;
      await w.commit();
      await hooks.afterCommit?.();
    },
    async abort() {
      if (done) return;
      done = true;
      await w.discard();
      await hooks.afterDiscard?.().catch(() => {});
    },
  };
}

async function removeLater(dir: FileSystemDirectoryHandle, name: string, delay: number): Promise<void> {
  setTimeout(() => {
    dir.removeEntry(name).catch(() => {});
  }, delay);
}

async function opfsTarget(root: FileSystemDirectoryHandle, name: string, mime: string, g: G): Promise<SaveTarget | null> {
  try {
    const dir = await root.getDirectoryHandle(OPFS_TMP_DIR, { create: true });
    const tmpName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${extOf(name) ?? ''}`;
    const fh = await dir.getFileHandle(tmpName, { create: true });
    if (typeof (fh as any).createWritable !== 'function') {
      await dir.removeEntry(tmpName).catch(() => {});
      return null; // Safari は OPFS の createWritable が無い
    }
    const inner = (await (fh as any).createWritable()) as WritableStream;
    return streamTarget(inner, {
      async afterCommit() {
        const file = await fh.getFile();
        const blob = file.type === mime ? file : new Blob([file], { type: mime });
        anchorDownload(blob, name, g);
        void removeLater(dir, tmpName, CLEANUP_DELAY_MS);
      },
      async afterDiscard() {
        await dir.removeEntry(tmpName);
      },
    });
  } catch {
    return null;
  }
}

/** 前回の残骸（1 時間以上前の一時ファイル）を消す。失敗は無視 */
export async function cleanupOpfsTemp(root: FileSystemDirectoryHandle | null, maxAgeMs = 3_600_000): Promise<void> {
  if (!root) return;
  try {
    const dir = await root.getDirectoryHandle(OPFS_TMP_DIR, { create: false });
    const now = Date.now();
    for await (const [n, h] of (dir as any).entries() as AsyncIterable<[string, FileSystemHandle]>) {
      if (h.kind !== 'file') continue;
      const f = await (h as FileSystemFileHandle).getFile();
      if (now - f.lastModified > maxAgeMs) await dir.removeEntry(n).catch(() => {});
    }
  } catch {
    /* ディレクトリなし等 */
  }
}

export interface SaveEnv {
  g: G;
  /** OPFS ルート（使えなければ null） */
  opfsRoot: () => FileSystemDirectoryHandle | null;
}

export async function openSaveTarget(env: SaveEnv, name: string, mime: string): Promise<SaveTarget> {
  const g = env.g;
  // 1. アーティファクト内: downloads
  if (isArtifact(g)) {
    return bufferTarget((buf) => saveViaDownloads(name, new Blob([buf], { type: mime }), g));
  }
  // 2. File System Access
  if (typeof g.showSaveFilePicker === 'function') {
    let handle: FileSystemFileHandle | null = null;
    try {
      handle = await g.showSaveFilePicker({ suggestedName: name, types: savePickerTypes(name, mime) });
    } catch (e) {
      if (isAbortError(e)) throw e;
      handle = null; // SecurityError（iframe 等）→ 次の方式へ
    }
    if (handle) {
      const inner = (await (handle as any).createWritable()) as WritableStream;
      return streamTarget(inner);
    }
  }
  // 3. OPFS 一時ファイル → <a download>
  const root = env.opfsRoot();
  if (root) {
    const t = await opfsTarget(root, name, mime, g);
    if (t) return t;
  }
  // 4. メモリ → <a download>
  return bufferTarget(async (buf) => anchorDownload(new Blob([buf], { type: mime }), name, g));
}

/** テキスト保存。ファイル選択でキャンセルされた場合は何もせず resolve する */
export async function saveText(env: SaveEnv, name: string, mime: string, text: string): Promise<void> {
  const g = env.g;
  const blob = new Blob([text], { type: mime });
  if (isArtifact(g)) {
    await saveViaDownloads(name, blob, g);
    return;
  }
  if (typeof g.showSaveFilePicker === 'function') {
    let handle: FileSystemFileHandle | null = null;
    try {
      handle = await g.showSaveFilePicker({ suggestedName: name, types: savePickerTypes(name, mime) });
    } catch (e) {
      if (isAbortError(e)) return;
      handle = null;
    }
    if (handle) {
      const w = await (handle as any).createWritable();
      try {
        await w.write(blob);
        await w.close();
      } catch (e) {
        await w.abort?.().catch?.(() => {});
        throw e;
      }
      return;
    }
  }
  anchorDownload(blob, name, g);
}
