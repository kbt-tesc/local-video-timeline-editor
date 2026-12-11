// タイムライン目盛り（純関数）
import type { Us } from '../../model/types';
import { US_PER_SEC } from './time';

/** 目盛りの候補（秒） */
const NICE_SEC = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
/** 細かい目盛りの分割数 */
const DIVISIONS: Record<number, number> = {
  0.1: 5, 0.2: 4, 0.5: 5, 1: 5, 2: 4, 5: 5, 10: 5, 15: 3, 30: 3, 60: 4, 120: 4, 300: 5, 600: 5, 900: 3, 1800: 3, 3600: 4,
};

export interface TickSpec {
  /** 数字付きの目盛り間隔 */
  majorUs: Us;
  /** 細かい目盛り間隔 */
  minorUs: Us;
}

/** 数字ラベルの間隔が minLabelPx 以上になる最小の間隔 */
export function tickInterval(pxPerSec: number, minLabelPx = 72): TickSpec {
  let major = NICE_SEC[NICE_SEC.length - 1];
  for (const s of NICE_SEC) {
    if (s * pxPerSec >= minLabelPx) {
      major = s;
      break;
    }
  }
  const majorUs = Math.round(major * US_PER_SEC);
  const div = DIVISIONS[major] ?? 5;
  return { majorUs, minorUs: Math.round(majorUs / div) };
}

export interface Tick {
  tUs: Us;
  major: boolean;
}

/** [fromUs, toUs] の目盛り一覧 */
export function ticksInRange(fromUs: Us, toUs: Us, spec: TickSpec, maxCount = 2000): Tick[] {
  const out: Tick[] = [];
  if (!(spec.minorUs > 0) || toUs < fromUs) return out;
  const start = Math.max(0, Math.floor(fromUs / spec.minorUs) * spec.minorUs);
  for (let t = start; t <= toUs && out.length < maxCount; t += spec.minorUs) {
    out.push({ tUs: t, major: t % spec.majorUs === 0 });
  }
  return out;
}

/** 目盛りの数字（1 秒未満の間隔なら小数 1 桁） */
export function formatTick(tUs: Us, majorUs: Us): string {
  const sec = tUs / US_PER_SEC;
  const m = Math.floor(sec / 60);
  const h = Math.floor(m / 60);
  const fine = majorUs < US_PER_SEC;
  const sVal = sec - m * 60;
  const s = fine ? (Math.round(sVal * 10) / 10).toFixed(1).padStart(4, '0') : String(Math.round(sVal)).padStart(2, '0');
  if (h > 0) return `${h}:${String(m % 60).padStart(2, '0')}:${s}`;
  return `${m}:${s}`;
}
