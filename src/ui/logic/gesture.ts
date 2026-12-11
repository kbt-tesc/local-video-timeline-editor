// ポインタ操作の判定（純関数）

/** タッチの長押しでドラッグを始めるまでの時間 */
export const LONG_PRESS_MS = 300;
/** 長押し判定中にこれ以上動いたらスクロールとみなす（px） */
export const TOUCH_SLOP_PX = 10;
/** マウスでドラッグとみなす移動量（px） */
export const MOUSE_DRAG_PX = 4;
/** ダブルタップの間隔 */
export const DOUBLE_TAP_MS = 320;

export type GestureState = 'pending' | 'drag' | 'scroll' | 'tap';

/**
 * 押してから elapsedMs 経過、移動量 (dx, dy) のときの状態。
 * マウス・ペン: 少し動けばドラッグ。タッチ: 300ms 動かずに押し続けたらドラッグ、その前に動いたらスクロール。
 */
export function classifyGesture(pointerType: string, elapsedMs: number, dx: number, dy: number): GestureState {
  const dist = Math.hypot(dx, dy);
  if (pointerType !== 'touch') return dist >= MOUSE_DRAG_PX ? 'drag' : 'pending';
  if (elapsedMs < LONG_PRESS_MS) return dist > TOUCH_SLOP_PX ? 'scroll' : 'pending';
  return 'drag';
}

/** 2 点間の距離 */
export function distance(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

/** ダブルタップか */
export function isDoubleTap(
  prev: { t: number; x: number; y: number } | null,
  cur: { t: number; x: number; y: number },
  maxMs = DOUBLE_TAP_MS,
  maxDist = 30,
): boolean {
  if (!prev) return false;
  return cur.t - prev.t <= maxMs && distance(prev.x, prev.y, cur.x, cur.y) <= maxDist;
}

/** 端に近いときの自動スクロール量（px/イベント） */
export function edgeScrollDelta(x: number, left: number, right: number, zone = 40, maxStep = 24): number {
  if (x < left + zone) return -Math.ceil(((left + zone - x) / zone) * maxStep);
  if (x > right - zone) return Math.ceil(((x - (right - zone)) / zone) * maxStep);
  return 0;
}

/** ハンドルの当たり幅（クリップが狭いときは幅の 1/3 まで） */
export function handleWidth(clipWidthPx: number, coarse: boolean): number {
  const base = coarse ? 24 : 10;
  return Math.max(4, Math.min(base, Math.floor(clipWidthPx / 3)));
}
