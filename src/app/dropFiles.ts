// ドロップされたファイルの振り分け（動画 / プロジェクト JSON / SRT）
import { deserializeProject, importSubtitles, parseSrt } from '../model';
import { store } from '../state/store';
import { addFiles, replaceProject } from './actions';
import { errorText } from './services';
import { toast } from './uiState';

const VIDEO_EXT = /\.(mp4|mov|webm|mkv|m4v|avi|3gp|ts|mts|m2ts)$/i;

export interface DroppedFile {
  file: File;
  handle?: FileSystemFileHandle;
}

export function hasFiles(dt: DataTransfer | null | undefined): boolean {
  return !!dt && Array.from(dt.types ?? []).includes('Files');
}

/**
 * drop イベント中に同期的に呼ぶこと（DataTransfer は await の後に空になる）。
 * Chrome では FileSystemFileHandle も取る（自動再リンク用）。
 */
export function collectDropped(dt: DataTransfer): Promise<DroppedFile[]> {
  const items = Array.from(dt.items ?? []).filter((it) => it.kind === 'file');
  const jobs = items.map((it) => {
    const file = it.getAsFile();
    const getHandle = (it as unknown as { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> }).getAsFileSystemHandle;
    const hp = typeof getHandle === 'function' ? getHandle.call(it).catch(() => null) : Promise.resolve(null);
    return hp.then((h): DroppedFile | null => {
      if (!file) return null;
      const out: DroppedFile = { file };
      if (h && (h as FileSystemHandle).kind === 'file') out.handle = h as FileSystemFileHandle;
      return out;
    });
  });
  if (jobs.length === 0) {
    return Promise.resolve(Array.from(dt.files ?? []).map((file) => ({ file })));
  }
  return Promise.all(jobs).then((list) => list.filter((x): x is DroppedFile => x !== null));
}

export function isVideoFile(f: File): boolean {
  return f.type.startsWith('video/') || VIDEO_EXT.test(f.name);
}

/** ドロップされたファイルを処理する。insertAt は動画の挿入位置 */
export async function handleDropped(list: DroppedFile[], insertAt?: number) {
  const videos = list.filter((x) => isVideoFile(x.file));
  const others = list.filter((x) => !isVideoFile(x.file));
  for (const { file } of others) {
    const name = file.name.toLowerCase();
    try {
      if (name.endsWith('.srt')) {
        const items = parseSrt(await file.text());
        if (items.length === 0) throw new Error('字幕が見つかりません');
        store.commit(importSubtitles(store.project.value, items, 'append'), '字幕を読み込み');
        toast(`${items.length} 件の字幕を読み込みました`, 'success');
      } else if (name.endsWith('.json')) {
        const p = deserializeProject(await file.text());
        await replaceProject(p);
        toast(`「${p.name}」を開きました`, 'success');
      } else {
        toast(`「${file.name}」は動画ファイルではないため追加できません`, 'error');
      }
    } catch (e) {
      toast(`「${file.name}」を読み込めませんでした: ${errorText(e)}`, 'error');
    }
  }
  if (videos.length > 0) await addFiles(videos, insertAt);
}
