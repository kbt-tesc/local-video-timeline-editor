// 時刻 ⇔ 画面座標の変換と時刻表示（純関数）。時刻は整数マイクロ秒。
import type { Us } from '../../model/types';

export const US_PER_SEC = 1_000_000;

/** µs → px（zoom は px/秒） */
export function usToPx(us: Us, pxPerSec: number): number {
  return (us / US_PER_SEC) * pxPerSec;
}

/** px → µs（整数に丸める） */
export function pxToUs(px: number, pxPerSec: number): Us {
  if (!(pxPerSec > 0)) return 0;
  return Math.round((px / pxPerSec) * US_PER_SEC);
}

export function clampUs(t: Us, lo: Us, hi: Us): Us {
  if (!Number.isFinite(t)) return lo;
  return Math.min(Math.max(t, lo), Math.max(lo, hi));
}

/** 1 フレームの長さ（µs） */
export function frameUs(fps: number): Us {
  return Math.round(US_PER_SEC / (fps > 0 ? fps : 30));
}

/** フレーム格子に揃えて n フレーム進める（負で戻る） */
export function stepFrames(tUs: Us, fps: number, n: number): Us {
  const f = fps > 0 ? fps : 30;
  const idx = Math.round((tUs * f) / US_PER_SEC) + n;
  return Math.max(0, Math.round((idx * US_PER_SEC) / f));
}

/** フレーム格子に丸める */
export function snapToFrame(tUs: Us, fps: number): Us {
  return stepFrames(tUs, fps, 0);
}

const p2 = (n: number) => String(n).padStart(2, '0');

/** 00:00.00 形式（1 時間以上は 1:00:00.00） */
export function formatTime(us: Us): string {
  const cs = Math.max(0, Math.floor(Math.round(us) / 10_000)); // 1/100 秒
  const c = cs % 100;
  const totalS = Math.floor(cs / 100);
  const s = totalS % 60;
  const m = Math.floor(totalS / 60) % 60;
  const h = Math.floor(totalS / 3600);
  return h > 0 ? `${h}:${p2(m)}:${p2(s)}.${p2(c)}` : `${p2(m)}:${p2(s)}.${p2(c)}`;
}

/** 秒の数値表示（入力欄用、小数 2 桁まで・末尾 0 は省く） */
export function usToSecText(us: Us, digits = 2): string {
  const v = Math.round((us / US_PER_SEC) * 10 ** digits) / 10 ** digits;
  return String(v);
}

/** 秒の文字列 → µs。「1:23.5」形式も受け付ける。読めなければ null */
export function parseSecText(text: string): Us | null {
  const t = text.trim().replace(/，/g, ',').replace(/[：]/g, ':');
  if (!t) return null;
  const parts = t.split(':');
  if (parts.length > 3) return null;
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    const s = parts[i].replace(',', '.');
    if (!/^\d*\.?\d*$/.test(s) || s === '' || s === '.') return null;
    const v = Number(s);
    if (!Number.isFinite(v)) return null;
    if (i < parts.length - 1 && !Number.isInteger(v)) return null;
    total = total * 60 + v;
  }
  return Math.round(total * US_PER_SEC);
}

/** 速度の表示（2× / 0.5× / 1.25×） */
export function formatSpeed(speed: number): string {
  const v = Math.round(speed * 100) / 100;
  return `${v}×`;
}

/** 全体表示のズーム（px/秒）。durationUs が 0 なら null */
export function fitZoom(durationUs: Us, viewportPx: number, paddingPx = 32): number | null {
  if (!(durationUs > 0) || !(viewportPx > 0)) return null;
  const avail = Math.max(40, viewportPx - paddingPx);
  return avail / (durationUs / US_PER_SEC);
}

export const ZOOM_STEP = 1.5;

/**
 * ズーム変更後、anchorUs が画面上の同じ位置（viewportX: スクロール領域左端からの px）に来るスクロール量。
 * originPx はコンテンツ内の時刻 0 の位置（左余白）。
 */
export function scrollForZoom(anchorUs: Us, viewportX: number, newZoom: number, originPx = 0): number {
  return Math.max(0, originPx + usToPx(anchorUs, newZoom) - viewportX);
}

/** ピンチ・ホイールのズーム量 */
export function zoomFromPinch(startZoom: number, startDist: number, dist: number): number {
  if (!(startDist > 0) || !(dist > 0)) return startZoom;
  return startZoom * (dist / startDist);
}

export function zoomFromWheel(zoom: number, deltaY: number, deltaMode = 0): number {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  const clamped = Math.max(-200, Math.min(200, px));
  return zoom * Math.exp(-clamped * 0.01);
}
