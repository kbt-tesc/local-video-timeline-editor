// UI だけの状態（プロジェクトに入らないもの）
import { computed, signal } from '@preact/signals';

export type MobileTab = 'media' | 'edit' | 'subtitle' | 'export';

/** モバイルの下部タブ（null = シートを閉じている） */
export const mobileTab = signal<MobileTab | null>(null);
/** プレビュー上でクリップを操作する道具（移動 / 拡大縮小 / トリミング） */
/** プレビュー上の道具: 移動・拡大縮小（ひとまとめ） / トリミング */
export const transformTool = signal<'transform' | 'crop'>('transform');
/** 書き出しダイアログ（デスクトップ） */
export const exportOpen = signal(false);
/** 画面幅 < 900px */
export const isMobileLayout = signal(
  typeof matchMedia === 'function' ? matchMedia('(max-width: 899.98px)').matches : false,
);
if (typeof matchMedia === 'function') {
  const mq = matchMedia('(max-width: 899.98px)');
  const on = () => (isMobileLayout.value = mq.matches);
  if (typeof mq.addEventListener === 'function') mq.addEventListener('change', on);
}
/** 粗いポインタ（タッチ） */
export const coarsePointer = signal(
  typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)').matches : false,
);

export const isMac =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '');

/** アセットごとのポスター画像 URL */
export const posters = signal<ReadonlyMap<string, string>>(new Map());
export function setPoster(assetId: string, url: string | null) {
  const m = new Map(posters.value);
  if (url) m.set(assetId, url);
  else m.delete(assetId);
  posters.value = m;
}

/** media.has が変わったら上げる（media.has はシグナルではないため） */
export const linkRev = signal(0);
export function bumpLink() {
  linkRev.value = linkRev.value + 1;
}

/** 読み込み中のファイル名 */
export const importing = signal<string[]>([]);

/** 前回のファイルへのアクセス許可待ちのハンドル（クリックで requestPermission） */
export const pendingHandles = signal<{ assetId: string; handle: FileSystemFileHandle }[]>([]);

/** 自動保存の状態 */
export const saveState = signal<'idle' | 'saving' | 'saved' | 'error' | 'unavailable'>('idle');

/** 字幕テキスト欄へのフォーカス要求（値が変わったらフォーカス） */
export const focusSubtitleText = signal<{ id: string; n: number } | null>(null);
let focusN = 0;
export function requestSubtitleFocus(id: string) {
  focusSubtitleText.value = { id, n: ++focusN };
}

/** プロパティの特定セクションへのスクロール要求 */
export const focusSection = signal<{ section: 'transition'; n: number } | null>(null);
export function requestSection(section: 'transition') {
  focusSection.value = { section, n: ++focusN };
}

/** トースト */
export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error' | 'success';
  action?: { label: string; run: () => void };
}
/** 表示中のお知らせ（常に 1 つまで。新しいものが来たら置き換える） */
export const toasts = signal<Toast[]>([]);
/** これまでのお知らせ（新しい順、最大 100 件） */
export interface ToastLogEntry {
  id: number;
  text: string;
  kind: Toast['kind'];
  at: number;
}
export const toastLog = signal<ToastLogEntry[]>([]);
/** 一覧を開いてから増えたお知らせの数 */
export const toastUnread = signal(0);
export const toastLogOpen = signal(false);
const TOAST_LOG_MAX = 100;
let toastId = 0;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
export function toast(text: string, kind: Toast['kind'] = 'info', ms = 4500, action?: Toast['action']) {
  const t: Toast = { id: ++toastId, text, kind, action };
  toasts.value = [t];
  toastLog.value = [{ id: t.id, text, kind, at: Date.now() }, ...toastLog.value].slice(0, TOAST_LOG_MAX);
  if (!toastLogOpen.value) toastUnread.value = toastUnread.value + 1;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => dismissToast(t.id), ms);
}
export function dismissToast(id: number) {
  if (toasts.value.some((t) => t.id === id)) toasts.value = [];
}
export function openToastLog(open: boolean) {
  toastLogOpen.value = open;
  if (open) {
    toastUnread.value = 0;
    toasts.value = [];
  }
}
export function clearToastLog() {
  toastLog.value = [];
  toastUnread.value = 0;
}

/** タイムラインの表示領域（スクロール位置と幅） */
export const timelineView = signal({ scrollLeft: 0, width: 800 });
/** 全体表示の要求 */
export const fitRequest = signal(0);

/** ファイルをウィンドウにドラッグ中 */
export const fileDragOver = signal(false);

export const busy = computed(() => importing.value.length > 0);

/** ページ内の確認ダイアログ（sandbox iframe では window.confirm が使えないため） */
export interface ConfirmRequest {
  message: string;
  okLabel: string;
  /** お知らせだけ（キャンセルなし） */
  info?: boolean;
  title?: string;
  resolve: (ok: boolean) => void;
}
export const confirmRequest = signal<ConfirmRequest | null>(null);
/** OK だけのお知らせダイアログ */
export function showInfo(title: string, message: string): Promise<void> {
  confirmRequest.value?.resolve(false);
  return new Promise((resolve) => {
    confirmRequest.value = {
      message,
      okLabel: 'OK',
      info: true,
      title,
      resolve: () => {
        confirmRequest.value = null;
        resolve();
      },
    };
  });
}
export function askConfirm(message: string, okLabel = 'OK'): Promise<boolean> {
  confirmRequest.value?.resolve(false);
  return new Promise((resolve) => {
    confirmRequest.value = {
      message,
      okLabel,
      resolve: (ok) => {
        confirmRequest.value = null;
        resolve(ok);
      },
    };
  });
}
