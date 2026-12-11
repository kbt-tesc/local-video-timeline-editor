// UI から呼ぶ操作。プロジェクトの変更は必ず store.commit / preview を通す。
import { batch } from '@preact/signals';
import {
  addAsset,
  addSubtitle,
  appendClipFromAsset,
  deleteClip,
  deleteSubtitle,
  deserializeProject,
  duplicateClip,
  formatSrt,
  importSubtitles,
  insertClipFromAsset,
  newId,
  newProject,
  parseSrt,
  serializeProject,
  splitAt,
  updateSubtitle,
  type MediaAsset,
  type Project,
} from '../model';
import { isAbortError } from '../platform';
import { isInstalledApp } from '../platform/pwa';
import { store, ZOOM_MAX, ZOOM_MIN } from '../state/store';
import { exportFileName } from '../ui/logic/exportSettings';
import { clampUs, fitZoom, frameUs, stepFrames, US_PER_SEC, ZOOM_STEP } from '../ui/logic/time';
import { errorText, hasServices, svc } from './services';
import {
  askConfirm,
  bumpLink,
  fitRequest,
  importing,
  isMobileLayout,
  pendingHandles,
  requestSubtitleFocus,
  setPoster,
  timelineView,
  toast,
} from './uiState';

export const VIDEO_ACCEPT = 'video/*,.mp4,.mov,.webm,.mkv,.m4v';

// ───────────── 再生

export function seek(tUs: number) {
  const end = store.durationUs.value;
  const t = clampUs(Math.round(tUs), 0, Math.max(0, end));
  store.setPlayhead(t);
  // プレイヤーは store.playheadUs を監視してシークする。追従していなければ明示的にシーク
  if (hasServices()) {
    const { player } = svc();
    if (player.currentUs.value !== store.playheadUs.value) player.seek(store.playheadUs.value);
  }
}

export function togglePlay() {
  if (!hasServices()) return;
  const { player } = svc();
  const dur = store.durationUs.value;
  if (dur <= 0) return;
  if (!player.playing.value && store.playheadUs.value >= dur - frameUs(store.project.value.fps)) seek(0);
  player.toggle();
}

export function pause() {
  if (hasServices() && svc().player.playing.value) svc().player.pause();
}

export function stepFrame(n: number) {
  pause();
  seek(stepFrames(store.playheadUs.value, store.project.value.fps, n));
}

export function stepSeconds(sec: number) {
  pause();
  seek(store.playheadUs.value + sec * US_PER_SEC);
}

export function goHome() {
  pause();
  seek(0);
}

export function goEnd() {
  pause();
  const dur = store.durationUs.value;
  seek(Math.max(0, dur - frameUs(store.project.value.fps)));
}

// ───────────── 編集

export function undo() {
  // 入力途中（字幕テキストなど）の仮反映は確定してから戻す
  if (store.isPreviewing.value) store.commitPreview('編集');
  if (!store.undo()) toast('元に戻す操作はありません');
}

export function redo() {
  if (!store.redo()) toast('やり直す操作はありません');
}

/** 編集のあとに「元に戻す」ボタン付きのお知らせを出す */
function undoableToast(text: string) {
  toast(text, 'info', 5000, { label: '元に戻す', run: undo });
}

export function splitAtPlayhead() {
  const p = store.project.value;
  if (p.mainTrack.clips.length === 0) return;
  const rightId = newId();
  const next = splitAt(p, store.playheadUs.value, rightId);
  if (next === p) {
    toast('ここでは分割できません（クリップの端やトランジションの重なりの中）');
    return;
  }
  store.commit(next, '分割');
  undoableToast('分割しました');
  const sel = store.selection.value;
  if (!sel || sel.kind !== 'clip') store.select({ kind: 'clip', id: rightId });
}

export function duplicateSelection() {
  const sel = store.selection.value;
  const p = store.project.value;
  if (!sel) return;
  if (sel.kind === 'clip') {
    const copyId = newId();
    const next = duplicateClip(p, sel.id, copyId);
    if (next === p) return;
    store.commit(next, '複製');
    undoableToast('複製して直後に置きました');
    store.select({ kind: 'clip', id: copyId });
  } else {
    const s = p.subtitleTrack.items.find((x) => x.id === sel.id);
    if (!s) return;
    const id = newId();
    const next = addSubtitle(p, s.startUs + s.durationUs, s.text, {
      id,
      durationUs: s.durationUs,
      style: s.style ? { ...s.style } : undefined,
    });
    store.commit(next, '字幕を複製');
    store.select({ kind: 'subtitle', id });
  }
}

export function deleteSelection() {
  const sel = store.selection.value;
  if (!sel) return;
  const p = store.project.value;
  const next = sel.kind === 'clip' ? deleteClip(p, sel.id) : deleteSubtitle(p, sel.id);
  if (next === p) return;
  store.commit(next, sel.kind === 'clip' ? 'クリップを削除' : '字幕を削除');
  undoableToast(sel.kind === 'clip' ? 'クリップを削除しました' : '字幕を削除しました');
  store.select(null);
}

export function addSubtitleAtPlayhead(focus = true) {
  const id = newId();
  const p = store.project.value;
  store.commit(addSubtitle(p, store.playheadUs.value, '字幕', { id }), '字幕を追加');
  store.select({ kind: 'subtitle', id });
  if (focus && !isMobileLayout.value) requestSubtitleFocus(id);
}

// ───────────── ズーム

export function zoomBy(factor: number) {
  store.setZoom(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, store.zoom.value * factor)));
}
export const zoomIn = () => zoomBy(ZOOM_STEP);
export const zoomOut = () => zoomBy(1 / ZOOM_STEP);
export function zoomFit() {
  const z = fitZoom(store.durationUs.value, timelineView.value.width);
  if (z !== null) store.setZoom(z);
  fitRequest.value = fitRequest.value + 1;
}

// ───────────── 素材

/** 名前・サイズで未リンク素材と照合 */
export function findUnlinkedMatch(p: Project, file: File): MediaAsset | null {
  if (!hasServices()) return null;
  const { media } = svc();
  return p.assets.find((a) => !media.has(a.id) && a.name === file.name && a.size === file.size) ?? null;
}

/**
 * ファイルを読み込んで素材に追加し、タイムラインに並べる。
 * insertAt を指定するとその位置に挿入（なければ末尾）。未リンク素材と一致するファイルは再リンクする。
 */
export async function addFiles(files: { file: File; handle?: FileSystemFileHandle }[], insertAt?: number) {
  if (!hasServices() || files.length === 0) return;
  const { media, platform } = svc();
  const wasEmpty = store.project.value.mainTrack.clips.length === 0;
  let at = insertAt;
  for (const { file, handle } of files) {
    const match = findUnlinkedMatch(store.project.value, file);
    if (match) {
      await relinkAsset(match.id, file, handle);
      continue;
    }
    importing.value = [...importing.value, file.name];
    try {
      const r = await media.probe(file);
      setPoster(r.asset.id, r.posterUrl);
      let p = addAsset(store.project.value, r.asset);
      if (r.asset.decodable) {
        if (at === undefined) p = appendClipFromAsset(p, r.asset.id);
        else {
          p = insertClipFromAsset(p, r.asset.id, at);
          at++;
        }
      } else {
        toast(`「${file.name}」はこのブラウザで再生できない形式のため、タイムラインには追加しませんでした`, 'error', 7000);
      }
      store.commit(p, '動画を追加');
      bumpLink();
      // ハンドルを残すのはアプリとして入れたときだけ（それ以外は毎回新しいプロジェクトで始める）
      if (handle) rememberHandle(r.asset.id, handle);
      if (handle && platform.storage.saveHandle && isInstalledApp()) {
        platform.storage.saveHandle(r.asset.id, handle).catch(() => {});
      }
    } catch (e) {
      toast(`「${file.name}」を読み込めませんでした: ${errorText(e)}`, 'error', 7000);
    } finally {
      const i = importing.value.indexOf(file.name);
      const list = importing.value.slice();
      if (i >= 0) list.splice(i, 1);
      importing.value = list;
    }
  }
  if (wasEmpty && store.project.value.mainTrack.clips.length > 0) zoomFitSoon();
}

export async function pickAndAddFiles(insertAt?: number) {
  if (!hasServices()) return;
  try {
    const files = await svc().platform.pickFiles(VIDEO_ACCEPT, true);
    await addFiles(files, insertAt);
  } catch (e) {
    if (!isAbortError(e)) toast(`ファイルを開けませんでした: ${errorText(e)}`, 'error');
  }
}

/** 素材をタイムラインへ（index 省略で末尾） */
export function placeAsset(assetId: string, index?: number) {
  const p = store.project.value;
  const a = p.assets.find((x) => x.id === assetId);
  if (!a) return;
  if (!a.decodable) {
    toast('この素材はこのブラウザで再生できないため、タイムラインに追加できません', 'error');
    return;
  }
  const id = newId();
  const next = index === undefined ? appendClipFromAsset(p, assetId, id) : insertClipFromAsset(p, assetId, index, id);
  if (next === p) return;
  store.commit(next, 'クリップを追加');
  store.select({ kind: 'clip', id });
}

/** このセッションで開いたファイルのハンドル（アプリとして入れた瞬間に引き継ぐため） */
const sessionHandles = new Map<string, FileSystemFileHandle>();
function rememberHandle(assetId: string, handle: FileSystemFileHandle) {
  sessionHandles.set(assetId, handle);
}

/** ブラウザで作業中にアプリとして入れたとき: 今のプロジェクトとファイルのハンドルを保存して、アプリで続きから開けるようにする */
export async function persistSessionForApp(): Promise<void> {
  if (!hasServices()) return;
  const { storage } = svc().platform;
  if (!storage.available) return;
  const p = store.project.value;
  if (p.mainTrack.clips.length === 0 && p.subtitleTrack.items.length === 0) return;
  try {
    await storage.save(p);
    if (storage.saveHandle) {
      for (const a of p.assets) {
        const h = sessionHandles.get(a.id);
        if (h) await storage.saveHandle(a.id, h).catch(() => {});
      }
    }
  } catch {
    /* 保存できなくてもインストール自体は済んでいる */
  }
}

async function relinkAsset(assetId: string, file: File, handle?: FileSystemFileHandle) {
  const { media, platform } = svc();
  try {
    await media.attach(assetId, file);
    bumpLink();
    loadPosterFor(assetId);
    if (handle) rememberHandle(assetId, handle);
    if (handle && platform.storage.saveHandle && isInstalledApp()) platform.storage.saveHandle(assetId, handle).catch(() => {});
    toast(`「${file.name}」を再リンクしました`, 'success');
    if (hasServices()) svc().player.invalidate();
  } catch (e) {
    toast(`「${file.name}」を再リンクできませんでした: ${errorText(e)}`, 'error');
  }
}

/** 素材 1 件の再リンク（ファイル選択） */
export async function relinkOne(assetId: string) {
  if (!hasServices()) return;
  const asset = store.project.value.assets.find((a) => a.id === assetId);
  if (!asset) return;
  let files: { file: File; handle?: FileSystemFileHandle }[];
  try {
    files = await svc().platform.pickFiles(VIDEO_ACCEPT, false);
  } catch (e) {
    if (!isAbortError(e)) toast(`ファイルを開けませんでした: ${errorText(e)}`, 'error');
    return;
  }
  const f = files[0];
  if (!f) return;
  if (f.file.name !== asset.name || f.file.size !== asset.size) {
    const ok = await askConfirm(
      `選んだファイル「${f.file.name}」は元の素材「${asset.name}」と名前またはサイズが一致しません。\nこのファイルで再リンクしますか？（内容が違うと表示がずれることがあります）`,
    );
    if (!ok) return;
  }
  await relinkAsset(assetId, f.file, f.handle);
}

/** 複数ファイルを選んで、名前・サイズが一致する未リンク素材にまとめて再リンク */
export async function relinkMany() {
  if (!hasServices()) return;
  let files: { file: File; handle?: FileSystemFileHandle }[];
  try {
    files = await svc().platform.pickFiles(VIDEO_ACCEPT, true);
  } catch (e) {
    if (!isAbortError(e)) toast(`ファイルを開けませんでした: ${errorText(e)}`, 'error');
    return;
  }
  let n = 0;
  for (const f of files) {
    const m = findUnlinkedMatch(store.project.value, f.file);
    if (m) {
      await relinkAsset(m.id, f.file, f.handle);
      n++;
    }
  }
  if (files.length > 0 && n === 0) toast('名前とサイズが一致する未リンクの素材はありませんでした', 'error');
}

/** 未リンク素材のポスターを作る（thumbnails を流用） */
export function loadPosterFor(assetId: string) {
  if (!hasServices()) return;
  const { media } = svc();
  const a = store.project.value.assets.find((x) => x.id === assetId);
  if (!a || !media.has(assetId)) return;
  const t = Math.min(Math.round(a.durationUs * 0.1), 1_000_000);
  media
    .thumbnails(assetId, [t], 120)
    .then(([url]) => {
      if (url) setPoster(assetId, url);
    })
    .catch(() => {});
}

/**
 * 保存済みのファイルハンドルで自動再リンクを試みる。
 * 許可が要るもの（ユーザー操作が必要）は pendingHandles に積む。
 */
export async function tryHandleRelink(p: Project) {
  if (!hasServices()) return;
  // アプリとして入れていないときは、前回のファイルへの再リンクを求めない
  if (!isInstalledApp()) {
    pendingHandles.value = [];
    return;
  }
  const { media, platform } = svc();
  const load = platform.storage.loadHandle;
  if (!load) return;
  const pending: { assetId: string; handle: FileSystemFileHandle }[] = [];
  for (const a of p.assets) {
    if (media.has(a.id)) continue;
    let h: FileSystemFileHandle | null = null;
    try {
      h = await load.call(platform.storage, a.id);
    } catch {
      h = null;
    }
    if (!h) continue;
    const granted = await queryGranted(h);
    if (granted) {
      try {
        const file = await h.getFile();
        await media.attach(a.id, file);
        bumpLink();
        loadPosterFor(a.id);
      } catch {
        // ファイルが移動・削除された
      }
    } else {
      pending.push({ assetId: a.id, handle: h });
    }
  }
  pendingHandles.value = pending;
  if (pending.length === 0 && p.assets.length > 0) svc().player.invalidate();
}

async function queryGranted(h: FileSystemFileHandle): Promise<boolean> {
  const q = (h as unknown as { queryPermission?: (o: { mode: string }) => Promise<string> }).queryPermission;
  if (typeof q !== 'function') return false;
  try {
    return (await q.call(h, { mode: 'read' })) === 'granted';
  } catch {
    return false;
  }
}

type PermHandle = FileSystemFileHandle & {
  queryPermission?: (o: { mode: string }) => Promise<string>;
  requestPermission?: (o: { mode: string }) => Promise<string>;
};

/**
 * 許可の確認はクリック直後（ユーザー操作の有効期間内）にしか出せない。
 * 1 件ずつ await すると、最初の確認ダイアログに答えている間に期限が切れて 2 件目以降が失敗するので、
 * すべての requestPermission をクリックの同期処理の中でまとめて呼ぶ。
 */
export function requestAllPermissions(handles: FileSystemFileHandle[]): Promise<PromiseSettledResult<string>[]> {
  return Promise.allSettled(
    handles.map((h) => {
      const ph = h as PermHandle;
      if (typeof ph.requestPermission === 'function') return ph.requestPermission({ mode: 'read' });
      return Promise.resolve(typeof ph.queryPermission === 'function' ? 'prompt' : 'granted');
    }),
  );
}

/** クリック時に呼ぶ: 保留中のハンドルの許可を求めて再リンク */
export function grantPendingHandles(): Promise<void> {
  if (!hasServices()) return Promise.resolve();
  const list = pendingHandles.value;
  if (list.length === 0) return Promise.resolve();
  // ここまで await なし（ユーザー操作の有効期間内に確認を出す）
  const perms = requestAllPermissions(list.map((it) => it.handle));
  return (async () => {
    const { media } = svc();
    const results = await perms;
    /** 拒否されただけのもの（もう一度押せば確認が出る）はボタンに残す */
    const keep: typeof list = [];
    let n = 0;
    let denied = 0;
    let blocked = 0;
    let missing = 0;
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      const r = results[i];
      if (r.status === 'rejected') {
        const name = (r.reason as { name?: string } | null)?.name;
        if (name === 'NotFoundError') missing++;
        else blocked++;
        continue;
      }
      if (r.value !== 'granted') {
        denied++;
        keep.push(it);
        continue;
      }
      try {
        const file = await it.handle.getFile();
        await media.attach(it.assetId, file);
        bumpLink();
        loadPosterFor(it.assetId);
        n++;
      } catch (e) {
        if ((e as { name?: string } | null)?.name === 'NotFoundError') missing++;
        else blocked++;
      }
    }
    // 見つからない・許可できないものは次に押しても同じなので、ボタンからは外す（拒否だけ残す）
    pendingHandles.value = keep;
    if (n > 0) {
      toast(`${n} 件の素材を再リンクしました`, 'success');
      svc().player.invalidate();
    }
    const msgs: string[] = [];
    if (missing > 0) msgs.push(`${missing} 件は元の場所にファイルが見つかりません（移動・名前変更・削除された可能性があります）`);
    if (denied > 0) msgs.push(`${denied} 件はアクセスが許可されませんでした`);
    if (blocked > 0) msgs.push(`${blocked} 件はこのブラウザで許可を求められませんでした`);
    if (msgs.length > 0) {
      toast(`${msgs.join('。')}。メディア一覧の「ファイルを再リンク」から選び直してください`, 'error', 9000);
    }
  })();
}

// ───────────── プロジェクト保存・読み込み

export async function saveProjectJson() {
  if (!hasServices()) return;
  const p = store.project.value;
  try {
    await svc().platform.saveText(exportFileName(p.name, 'mp4').replace(/\.mp4$/, '.json'), 'application/json', serializeProject(p, true));
  } catch (e) {
    if (!isAbortError(e)) toast(`保存できませんでした: ${errorText(e)}`, 'error');
  }
}

/** プロジェクトを差し替え（素材の後始末・再リンクの試行込み） */
export async function replaceProject(p: Project) {
  if (!hasServices()) {
    store.reset(p);
    return;
  }
  const { media, player } = svc();
  const old = store.project.value;
  const keep = new Set(p.assets.map((a) => a.id));
  for (const a of old.assets) {
    if (!keep.has(a.id)) {
      media.dispose(a.id);
      setPoster(a.id, null);
    }
  }
  player.pause();
  batch(() => {
    store.reset(p);
    pendingHandles.value = [];
  });
  player.seek(0);
  bumpLink();
  await tryHandleRelink(p);
  zoomFitSoon();
}

function zoomFitSoon() {
  setTimeout(() => zoomFit(), 50);
}

export async function openProjectJson() {
  if (!hasServices()) return;
  let files: { file: File }[];
  try {
    files = await svc().platform.pickFiles('.json,application/json', false);
  } catch (e) {
    if (!isAbortError(e)) toast(`ファイルを開けませんでした: ${errorText(e)}`, 'error');
    return;
  }
  const f = files[0];
  if (!f) return;
  try {
    const p = deserializeProject(await f.file.text());
    await replaceProject(p);
    const missing = p.assets.filter((a) => !svc().media.has(a.id)).length;
    toast(
      missing > 0
        ? `「${p.name}」を開きました。${missing} 件の素材を再リンクしてください`
        : `「${p.name}」を開きました`,
      missing > 0 ? 'info' : 'success',
      6000,
    );
  } catch (e) {
    toast(`プロジェクトを読み込めませんでした: ${errorText(e)}`, 'error', 7000);
  }
}

export async function newProjectConfirm() {
  const p = store.project.value;
  if ((p.assets.length > 0 || p.subtitleTrack.items.length > 0) && !(await askConfirm('新しいプロジェクトを作りますか？ 今のプロジェクトは自動保存されています。', '新しく作る'))) return;
  await replaceProject(newProject());
}

// ───────────── SRT

export async function exportSrt() {
  if (!hasServices()) return;
  const p = store.project.value;
  if (p.subtitleTrack.items.length === 0) {
    toast('書き出す字幕がありません');
    return;
  }
  const text = formatSrt(
    [...p.subtitleTrack.items]
      .sort((a, b) => a.startUs - b.startUs)
      .map((s) => ({ startUs: s.startUs, durationUs: s.durationUs, text: s.text })),
  );
  try {
    await svc().platform.saveText(exportFileName(p.name, 'mp4').replace(/\.mp4$/, '.srt'), 'application/x-subrip', text);
  } catch (e) {
    if (!isAbortError(e)) toast(`保存できませんでした: ${errorText(e)}`, 'error');
  }
}

export async function importSrt(mode: 'append' | 'replace') {
  if (!hasServices()) return;
  let files: { file: File }[];
  try {
    files = await svc().platform.pickFiles('.srt,application/x-subrip,text/plain', false);
  } catch (e) {
    if (!isAbortError(e)) toast(`ファイルを開けませんでした: ${errorText(e)}`, 'error');
    return;
  }
  const f = files[0];
  if (!f) return;
  try {
    const items = parseSrt(await f.file.text());
    if (items.length === 0) {
      toast('字幕が見つかりませんでした（SRT 形式か確認してください）', 'error');
      return;
    }
    if (mode === 'replace' && store.project.value.subtitleTrack.items.length > 0 && !(await askConfirm('今ある字幕をすべて置き換えますか？', '置き換える'))) return;
    store.commit(importSubtitles(store.project.value, items, mode), mode === 'replace' ? '字幕を置き換え' : '字幕を読み込み');
    toast(`${items.length} 件の字幕を読み込みました`, 'success');
  } catch (e) {
    toast(`SRT を読み込めませんでした: ${errorText(e)}`, 'error');
  }
}

// ───────────── 字幕スタイル

export function subtitleUpdate(id: string, patch: Parameters<typeof updateSubtitle>[2], label: string) {
  store.commit(updateSubtitle(store.project.value, id, patch), label);
}
