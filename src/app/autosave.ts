// 自動保存（1 秒デバウンス）と起動時の復元（spec 8章）
import { effect } from '@preact/signals';
import { normalizeProject } from '../model';
import { store } from '../state/store';
import { replaceProject } from './actions';
import { errorText, hasServices, svc } from './services';
import { saveState, toast } from './uiState';

const DEBOUNCE_MS = 1000;

/** 最後に保存したプロジェクトを復元する（なければ何もしない） */
export async function restoreLastProject(): Promise<boolean> {
  if (!hasServices()) return false;
  const { storage } = svc().platform;
  if (!storage.available) return false;
  try {
    const list = await storage.list();
    if (list.length === 0) return false;
    const latest = [...list].sort((a, b) => b.updatedAt - a.updatedAt)[0];
    const p = await storage.load(latest.id);
    if (!p) return false;
    await replaceProject(normalizeProject(p));
    const missing = p.assets.filter((a) => !svc().media.has(a.id)).length;
    toast(
      missing > 0
        ? `前回のプロジェクト「${p.name}」を復元しました。素材 ${missing} 件の再リンクが必要です`
        : `前回のプロジェクト「${p.name}」を復元しました`,
      'info',
      6000,
    );
    return true;
  } catch (e) {
    toast(`前回のプロジェクトを復元できませんでした: ${errorText(e)}`, 'error');
    return false;
  }
}

/** プロジェクトの変更を 1 秒後に保存する。戻り値で停止 */
export function startAutosave(): () => void {
  if (!hasServices()) return () => {};
  const { storage } = svc().platform;
  if (!storage.available) {
    saveState.value = 'unavailable';
    return () => {};
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  let first = true;
  const stop = effect(() => {
    const p = store.project.value;
    const previewing = store.isPreviewing.value;
    if (first) {
      first = false;
      return;
    }
    if (previewing) return; // ドラッグ中は確定まで待つ
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      saveState.value = 'saving';
      storage
        .save(p)
        .then(() => (saveState.value = 'saved'))
        .catch(() => (saveState.value = 'error'));
    }, DEBOUNCE_MS);
  });
  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
      storage.save(store.project.value).catch(() => {});
    }
  };
  addEventListener('pagehide', flush);
  return () => {
    stop();
    removeEventListener('pagehide', flush);
    if (timer) clearTimeout(timer);
  };
}
