// 吸着（スナップ）の計算（純関数）
import type { Us } from '../../model/types';
import { pxToUs } from './time';

/** 画面上 px 相当の吸着しきい値（µs） */
export function snapThresholdUs(pxPerSec: number, px = 8): Us {
  return pxToUs(px, pxPerSec);
}

export interface SnapResult {
  value: number;
  /** 吸着した先（なければ null） */
  target: number | null;
}

/** value に最も近い target が threshold 以内ならそこへ */
export function snapValue(value: number, targets: readonly number[], threshold: number): SnapResult {
  let best: number | null = null;
  let bestD = Infinity;
  for (const t of targets) {
    const d = Math.abs(t - value);
    if (d <= threshold && d < bestD) {
      best = t;
      bestD = d;
    }
  }
  return best === null ? { value, target: null } : { value: best, target: best };
}

/**
 * 区間 [start, start+dur) を動かすとき、開始か終了のうち近い方を吸着させた開始位置。
 * 0 未満にはしない。
 */
export function snapRange(start: Us, dur: Us, targets: readonly number[], threshold: number): SnapResult {
  const a = snapValue(start, targets, threshold);
  const b = snapValue(start + dur, targets, threshold);
  const da = a.target === null ? Infinity : Math.abs(a.target - start);
  const db = b.target === null ? Infinity : Math.abs(b.target - (start + dur));
  let out: SnapResult;
  if (da === Infinity && db === Infinity) out = { value: start, target: null };
  else if (da <= db) out = { value: a.value, target: a.target };
  else out = { value: b.value - dur, target: b.target };
  if (out.value < 0) return { value: 0, target: 0 };
  return out;
}

/** 0〜1 の正規化座標を中央（0.5）に吸着 */
export function snapCenter(v: number, threshold: number, center = 0.5): { value: number; snapped: boolean } {
  if (Math.abs(v - center) <= threshold) return { value: center, snapped: true };
  return { value: v, snapped: false };
}

/** 重複を除いて昇順に */
export function uniqueSorted(values: Iterable<number>): number[] {
  return [...new Set(values)].filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
}
