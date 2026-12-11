// プレビュー上の移動・拡大縮小・トリミング操作の計算（純関数）。
// 座標はすべてプレビュー枠内の表示 px（W×H = 枠の大きさ）。
import { CROP_MAX_SUM, POS_LIMIT, SCALE_MAX, SCALE_MIN } from '../../model/defaults';
import type { Clip, ClipCrop, ClipTransform } from '../../model/types';
import { fitRect } from '../../render/geometry';

/** 道具: 移動・拡大縮小をひとまとめにした transform と、トリミング */
export type TransformTool = 'transform' | 'crop';

/** 枠のつまみ。n=上 s=下 e=右 w=左、2 文字は四隅 */
export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export interface Pt { x: number; y: number }
export interface RectLike { x: number; y: number; w: number; h: number }

export const EDGE_HANDLES: readonly Handle[] = ['n', 's', 'e', 'w'];
export const CORNER_HANDLES: readonly Handle[] = ['nw', 'ne', 'sw', 'se'];

/** 四隅のつまみを出す最小の枠の大きさ（表示 px）。マウス / タッチ */
export const CORNER_MIN_PX = 96;
export const CORNER_MIN_PX_TOUCH = 132;
/** つまみの当たり幅（中心からの距離 px）。タッチは 44px 四方以上 */
export const HANDLE_TOL_PX = 7;
export const HANDLE_TOL_PX_TOUCH = 22;

function clamp(v: number, lo: number, hi: number): number {
  if (Number.isNaN(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

/** つまみの向き。sx: 右 +1 / 左 −1 / なし 0、sy: 下 +1 / 上 −1 / なし 0 */
export function handleSigns(h: Handle): { sx: -1 | 0 | 1; sy: -1 | 0 | 1 } {
  const sx = h.includes('e') ? 1 : h.includes('w') ? -1 : 0;
  const sy = h.includes('s') ? 1 : h.includes('n') ? -1 : 0;
  return { sx, sy };
}

/** つまみの位置（矩形の辺の中点・角） */
export function handlePoint(r: RectLike, h: Handle): Pt {
  const { sx, sy } = handleSigns(h);
  return { x: r.x + r.w / 2 + (sx * r.w) / 2, y: r.y + r.h / 2 + (sy * r.h) / 2 };
}

/** 四隅のつまみを出すか（枠が十分大きいときだけ） */
export function showCorners(r: RectLike, touch: boolean): boolean {
  const min = touch ? CORNER_MIN_PX_TOUCH : CORNER_MIN_PX;
  return r.w >= min && r.h >= min;
}

export function clampTransform(t: ClipTransform): ClipTransform {
  return {
    scale: clamp(t.scale, SCALE_MIN, SCALE_MAX),
    x: clamp(t.x, -POS_LIMIT, POS_LIMIT),
    y: clamp(t.y, -POS_LIMIT, POS_LIMIT),
  };
}

/**
 * 当たり判定。四隅（corners のとき）→ 辺 → 内側 の順。どれでもなければ null。
 * 辺は辺全体（両端から tol まで）が当たり。近い方を優先する。
 */
export function hitHandle(
  r: RectLike, x: number, y: number,
  opts: { tol: number; corners: boolean; edges: boolean },
): Handle | 'inside' | null {
  const { tol } = opts;
  if (opts.corners) {
    let best: Handle | null = null;
    let bestD = Infinity;
    for (const h of CORNER_HANDLES) {
      const p = handlePoint(r, h);
      const d = Math.max(Math.abs(x - p.x), Math.abs(y - p.y));
      if (d <= tol && d < bestD) {
        best = h;
        bestD = d;
      }
    }
    if (best) return best;
  }
  if (opts.edges) {
    const x0 = r.x;
    const x1 = r.x + r.w;
    const y0 = r.y;
    const y1 = r.y + r.h;
    const inX = x >= x0 - tol && x <= x1 + tol;
    const inY = y >= y0 - tol && y <= y1 + tol;
    const cands: [Handle, number][] = [];
    if (inX) {
      cands.push(['n', Math.abs(y - y0)]);
      cands.push(['s', Math.abs(y - y1)]);
    }
    if (inY) {
      cands.push(['w', Math.abs(x - x0)]);
      cands.push(['e', Math.abs(x - x1)]);
    }
    let best: Handle | null = null;
    let bestD = Infinity;
    for (const [h, d] of cands) {
      if (d <= tol && d < bestD) {
        best = h;
        bestD = d;
      }
    }
    if (best) return best;
  }
  if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return 'inside';
  return null;
}

/** 移動: 表示 px の移動量 (dx, dy) を位置（出力比）に足す */
export function moveTransform(t0: ClipTransform, dx: number, dy: number, W: number, H: number): ClipTransform {
  return clampTransform({
    scale: t0.scale,
    x: t0.x + dx / Math.max(1, W),
    y: t0.y + dy / Math.max(1, H),
  });
}

/** 中央への吸着（位置 0 の近く threshold 以内なら 0） */
export function snapPos(v: number, threshold: number): { value: number; snapped: boolean } {
  return Math.abs(v) <= threshold ? { value: 0, snapped: true } : { value: v, snapped: false };
}

/**
 * 点 anchor を固定して倍率 k で拡大縮小したときの transform。
 * center0 は操作開始時の映像中心（表示 px）。倍率は SCALE_MIN〜SCALE_MAX に収め、実際の倍率で位置を合わせる。
 */
export function scaleAbout(
  t0: ClipTransform, k: number, anchor: Pt, center0: Pt, W: number, H: number, shift: Pt = { x: 0, y: 0 },
): ClipTransform {
  const s0 = t0.scale > 0 ? t0.scale : 1;
  const s = clamp(s0 * (Number.isFinite(k) ? k : 1), SCALE_MIN, SCALE_MAX);
  const kk = s / s0;
  const cx = anchor.x + (center0.x - anchor.x) * kk + shift.x;
  const cy = anchor.y + (center0.y - anchor.y) * kk + shift.y;
  return clampTransform({
    scale: s,
    x: t0.x + (cx - center0.x) / Math.max(1, W),
    y: t0.y + (cy - center0.y) / Math.max(1, H),
  });
}

/**
 * 拡大縮小のつまみをドラッグ（等倍率）。反対側の辺・角を固定する。
 * rect0: 操作開始時に見えている枠（トリミング後）、center0: 開始時の映像中心、(dx, dy): ポインタの移動量。
 * 角は対角線方向への移動量で倍率を決める。
 */
export function scaleByHandle(
  t0: ClipTransform, h: Handle, dx: number, dy: number,
  rect0: RectLike, center0: Pt, W: number, H: number,
): ClipTransform {
  const { sx, sy } = handleSigns(h);
  const w = Math.max(1e-6, rect0.w);
  const hh = Math.max(1e-6, rect0.h);
  const den = sx * sx * w * w + sy * sy * hh * hh;
  const k = den > 0 ? 1 + (sx * dx * w + sy * dy * hh) / den : 1;
  const anchor = {
    x: rect0.x + rect0.w / 2 - (sx * rect0.w) / 2,
    y: rect0.y + rect0.h / 2 - (sy * rect0.h) / 2,
  };
  return scaleAbout(t0, Math.max(0, k), anchor, center0, W, H);
}

/** 2 本指で動かすとき、指の間隔がこの比率まで変わっても拡大縮小しない（移動だけにする） */
export const PINCH_DEADZONE = 0.08;

/**
 * 指の間隔の比 r から倍率を出す。|r−1| が dead 以内なら 1（移動だけ）、
 * 超えたら超えた分だけ拡大縮小する（境目で倍率が飛ばない）。
 */
export function pinchScale(r: number, dead: number): number {
  if (!Number.isFinite(r) || r <= 0) return 1;
  if (dead <= 0) return r;
  if (r > 1 + dead) return r / (1 + dead);
  if (r < 1 - dead) return r / (1 - dead);
  return 1;
}

/**
 * 2 本指のピンチ。開始時の 2 点の中点を基準に、指の間隔の比で拡大縮小し、中点の移動分だけ動かす。
 * dead を渡すと、間隔の変化が小さいうちは拡大縮小せず移動だけにする。
 */
export function pinchTransform(
  t0: ClipTransform, start: [Pt, Pt], cur: [Pt, Pt], center0: Pt, W: number, H: number, dead = 0,
): ClipTransform {
  const d0 = Math.hypot(start[0].x - start[1].x, start[0].y - start[1].y);
  const d1 = Math.hypot(cur[0].x - cur[1].x, cur[0].y - cur[1].y);
  const k = d0 > 1 ? pinchScale(d1 / d0, dead) : 1;
  const m0 = { x: (start[0].x + start[1].x) / 2, y: (start[0].y + start[1].y) / 2 };
  const m1 = { x: (cur[0].x + cur[1].x) / 2, y: (cur[0].y + cur[1].y) / 2 };
  return scaleAbout(t0, k, m0, center0, W, H, { x: m1.x - m0.x, y: m1.y - m0.y });
}

/**
 * トリミングのつまみをドラッグ。辺はその辺、角は 2 辺を動かす。
 * fullW, fullH: フレーム全体（トリミング前）の表示サイズ。各辺 0 以上、左右・上下の合計 CROP_MAX_SUM まで。
 */
export function cropByHandle(
  c0: ClipCrop, h: Handle, dx: number, dy: number, fullW: number, fullH: number,
): ClipCrop {
  const { sx, sy } = handleSigns(h);
  const fx = dx / Math.max(1e-6, fullW);
  const fy = dy / Math.max(1e-6, fullH);
  const out = { ...c0 };
  if (sx < 0) out.l = clamp(c0.l + fx, 0, Math.max(0, CROP_MAX_SUM - c0.r));
  if (sx > 0) out.r = clamp(c0.r - fx, 0, Math.max(0, CROP_MAX_SUM - c0.l));
  if (sy < 0) out.t = clamp(c0.t + fy, 0, Math.max(0, CROP_MAX_SUM - c0.b));
  if (sy > 0) out.b = clamp(c0.b - fy, 0, Math.max(0, CROP_MAX_SUM - c0.t));
  return out;
}

/** つまみ・操作に合うカーソル */
export function handleCursor(h: Handle | 'inside' | null, tool: TransformTool): string {
  if (h === null) return '';
  if (h === 'inside') return tool === 'transform' ? 'move' : '';
  switch (h) {
    case 'n':
    case 's':
      return 'ns-resize';
    case 'e':
    case 'w':
      return 'ew-resize';
    case 'ne':
    case 'sw':
      return 'nesw-resize';
    case 'nw':
    case 'se':
      return 'nwse-resize';
  }
}

/**
 * 便利ボタン用。いまの見た目（トリミング後に見えている部分）を基準に配置を決める。
 * center: 拡大率はそのままで、見えている部分を画面の中央に置く。
 * fit: 見えている部分が画面いっぱいに収まる（はみ出さない）最大の拡大率にして、中央に置く。
 * fw, fh: 映像の表示サイズ（回転後）、W, H: 出力の大きさ。
 */
export function placeVisible(
  fw: number, fh: number, W: number, H: number,
  clip: Pick<Clip, 'fit' | 'transform' | 'crop'>,
  mode: 'center' | 'fit',
): { fit: Clip['fit']; transform: ClipTransform } {
  const fit: Clip['fit'] = mode === 'fit' ? 'contain' : clip.fit;
  const base = fitRect(fw, fh, W, H, fit);
  const c = clip.crop;
  const visW = Math.max(1e-6, 1 - c.l - c.r);
  const visH = Math.max(1e-6, 1 - c.t - c.b);
  let s = clip.transform.scale > 0 ? clip.transform.scale : 1;
  if (mode === 'fit' && base.w > 0 && base.h > 0) {
    s = clamp(Math.min(W / (base.w * visW), H / (base.h * visH)), SCALE_MIN, SCALE_MAX);
  }
  // 見えている部分の中心は、映像の中心からトリミングの左右差・上下差の半分ずれる
  const dx = ((c.l - c.r) / 2) * base.w * s;
  const dy = ((c.t - c.b) / 2) * base.h * s;
  return {
    fit,
    transform: clampTransform({ scale: s, x: -dx / Math.max(1, W) || 0, y: -dy / Math.max(1, H) || 0 }),
  };
}
