// 描画矩形の計算（純関数）。座標はすべてキャンバス px。
import type { Layer } from '../model/types';

export interface Rect { x: number; y: number; w: number; h: number }

/** フレーム（表示サイズ fw×fh）を出力 W×H に contain / cover で配置した矩形（中央揃え） */
export function fitRect(fw: number, fh: number, W: number, H: number, fit: Layer['fit']): Rect {
  if (!(fw > 0) || !(fh > 0)) return { x: 0, y: 0, w: W, h: H };
  const s = fit === 'cover' ? Math.max(W / fw, H / fh) : Math.min(W / fw, H / fh);
  const w = fw * s;
  const h = fh * s;
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}

/** clipRect（出力比 0〜1）をキャンバス px に。なければ null（全面） */
export function clipRectPx(layer: Pick<Layer, 'clipRect'>, W: number, H: number): Rect | null {
  const r = layer.clipRect;
  if (!r) return null;
  const x0 = Math.max(0, Math.min(1, r.x0));
  const x1 = Math.max(0, Math.min(1, r.x1));
  const y0 = Math.max(0, Math.min(1, r.y0));
  const y1 = Math.max(0, Math.min(1, r.y1));
  return { x: x0 * W, y: y0 * H, w: Math.max(0, x1 - x0) * W, h: Math.max(0, y1 - y0) * H };
}

/** offset（出力比）をキャンバス px に */
export function offsetPx(layer: Pick<Layer, 'offset'>, W: number, H: number): { dx: number; dy: number } {
  return { dx: (layer.offset?.x ?? 0) * W, dy: (layer.offset?.y ?? 0) * H };
}

/** 矩形が出力 W×H と交わるか */
export function intersects(r: Rect, W: number, H: number): boolean {
  return r.w > 0 && r.h > 0 && r.x < W && r.y < H && r.x + r.w > 0 && r.y + r.h > 0;
}

export interface LayerRects {
  /** フレーム全体を描く矩形（fit → 拡大縮小 → 移動 済み） */
  full: Rect;
  /** トリミング後に見える部分（full の内側） */
  visible: Rect;
}

function fin(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/**
 * レイヤーの描画矩形。
 * full = fitRect を transform.scale 倍（自身の中心基準）し、中心を (W/2 + x·W, H/2 + y·H) へ
 * （includeOffset ならトランジションの offset も足す）。
 * visible = full からトリミングの比率分を除いた矩形。トリミングでは拡大しない。
 */
export function layerRects(
  fw: number, fh: number, W: number, H: number,
  layer: Pick<Layer, 'fit' | 'transform' | 'crop' | 'offset'>,
  includeOffset = true,
): LayerRects {
  const base = fitRect(fw, fh, W, H, layer.fit);
  const t = layer.transform;
  const s = Math.max(0, fin(t?.scale, 1));
  const w = base.w * s;
  const h = base.h * s;
  let cx = W / 2 + fin(t?.x, 0) * W;
  let cy = H / 2 + fin(t?.y, 0) * H;
  if (includeOffset) {
    cx += fin(layer.offset?.x, 0) * W;
    cy += fin(layer.offset?.y, 0) * H;
  }
  const full: Rect = { x: cx - w / 2, y: cy - h / 2, w, h };
  const c = layer.crop;
  const l = Math.max(0, fin(c?.l, 0));
  const r = Math.max(0, fin(c?.r, 0));
  const tp = Math.max(0, fin(c?.t, 0));
  const b = Math.max(0, fin(c?.b, 0));
  const visible: Rect = {
    x: full.x + l * w,
    y: full.y + tp * h,
    w: Math.max(0, (1 - l - r) * w),
    h: Math.max(0, (1 - tp - b) * h),
  };
  return { full, visible };
}

/** 2 つの矩形の共通部分（交わらなければ幅か高さが 0） */
export function intersectRect(a: Rect, b: Rect): Rect {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

/** アセット情報（符号化サイズ・回転）から表示（回転後）のサイズ */
export function displaySize(
  asset: { width: number; height: number; rotation?: number } | undefined | null,
): { w: number; h: number } {
  if (!asset) return { w: 0, h: 0 };
  const rot = asset.rotation === 90 || asset.rotation === 270;
  return rot ? { w: asset.height, h: asset.width } : { w: asset.width, h: asset.height };
}
