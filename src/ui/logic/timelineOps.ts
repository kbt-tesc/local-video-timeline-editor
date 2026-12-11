// タイムラインのドラッグ計算（純関数）
import { MIN_SUBTITLE_US } from '../../model/defaults';
import type { Clip, Subtitle, Us } from '../../model/types';
import { snapRange, snapValue } from './snap';

/**
 * 挿入位置（0〜n）。区間の中点より右なら後ろに入れる。
 * starts/durs はレイアウト（µs または px、単位は x と揃える）。
 */
export function insertionIndex(starts: readonly number[], durs: readonly number[], x: number): number {
  let idx = 0;
  for (let i = 0; i < starts.length; i++) {
    if (x > starts[i] + durs[i] / 2) idx = i + 1;
  }
  return idx;
}

/**
 * 挿入位置 → moveClip の toIndex（取り出した後の最終位置）。
 * 動かない場合は null。
 */
export function moveTarget(fromIndex: number, insertAt: number): number | null {
  const to = insertAt > fromIndex ? insertAt - 1 : insertAt;
  return to === fromIndex ? null : to;
}

/** 挿入位置のタイムライン上の座標（インジケータ表示用） */
export function insertionPosition(starts: readonly number[], durs: readonly number[], insertAt: number): number {
  if (starts.length === 0) return 0;
  if (insertAt <= 0) return starts[0];
  if (insertAt >= starts.length) return starts[starts.length - 1] + durs[durs.length - 1];
  // 重なり（トランジション）があるときは前クリップの終端と次の開始の中間
  const prevEnd = starts[insertAt - 1] + durs[insertAt - 1];
  return (prevEnd + starts[insertAt]) / 2;
}

/**
 * 端のドラッグによるトリム。deltaUs はタイムライン上の移動量。
 * 左端: in を delta×speed 動かす。右端: out を delta×speed 動かす。素材の範囲に収める。
 */
export function trimEdges(
  clip: Pick<Clip, 'inUs' | 'outUs' | 'speed'>,
  edge: 'left' | 'right',
  deltaUs: Us,
  assetDurUs: Us,
): { inUs?: Us; outUs?: Us } {
  const d = Math.round(deltaUs * clip.speed);
  if (edge === 'left') return { inUs: Math.max(0, Math.min(clip.inUs + d, clip.outUs)) };
  const max = assetDurUs > 0 ? assetDurUs : Number.POSITIVE_INFINITY;
  return { outUs: Math.min(max, Math.max(clip.inUs, clip.outUs + d)) };
}

/**
 * 右端トリムの終端を吸着させた deltaUs。endUs はドラッグ開始時のクリップ終端（タイムライン）。
 */
export function snapTrimDelta(endUs: Us, deltaUs: Us, targets: readonly number[], threshold: number): Us {
  const r = snapValue(endUs + deltaUs, targets, threshold);
  return r.value - endUs;
}

export type SubtitleDragMode = 'move' | 'start' | 'end';

/**
 * 字幕のドラッグ（移動・開始の変更・終了の変更）。吸着込み。
 * 最短長 MIN_SUBTITLE_US を守る。
 */
export function dragSubtitle(
  sub: Pick<Subtitle, 'startUs' | 'durationUs'>,
  mode: SubtitleDragMode,
  deltaUs: Us,
  targets: readonly number[],
  threshold: number,
): { startUs: Us; durationUs: Us; snappedTo: number | null } {
  const end = sub.startUs + sub.durationUs;
  if (mode === 'move') {
    const r = snapRange(sub.startUs + deltaUs, sub.durationUs, targets, threshold);
    return { startUs: Math.round(r.value), durationUs: sub.durationUs, snappedTo: r.target };
  }
  if (mode === 'start') {
    const r = snapValue(sub.startUs + deltaUs, targets, threshold);
    const start = Math.max(0, Math.min(Math.round(r.value), end - MIN_SUBTITLE_US));
    return { startUs: start, durationUs: end - start, snappedTo: r.target };
  }
  const r = snapValue(end + deltaUs, targets, threshold);
  const newEnd = Math.max(sub.startUs + MIN_SUBTITLE_US, Math.round(r.value));
  return { startUs: sub.startUs, durationUs: newEnd - sub.startUs, snappedTo: r.target };
}

/** 時間が重なる字幕を段に分ける（貪欲法）。戻り値は items と同じ順の段番号と段数 */
export function subtitleLanes(items: readonly Pick<Subtitle, 'startUs' | 'durationUs'>[]): { lanes: number[]; count: number } {
  const order = items.map((_, i) => i).sort((a, b) => items[a].startUs - items[b].startUs || a - b);
  const laneEnd: number[] = [];
  const lanes = new Array<number>(items.length).fill(0);
  for (const i of order) {
    const s = items[i];
    let lane = laneEnd.findIndex((e) => e <= s.startUs);
    if (lane < 0) {
      lane = laneEnd.length;
      laneEnd.push(0);
    }
    laneEnd[lane] = s.startUs + s.durationUs;
    lanes[i] = lane;
  }
  return { lanes, count: Math.max(1, laneEnd.length) };
}

/**
 * フィルムストリップのコマ。クリップ幅 widthPx をコマ幅 tileW で割り、各コマ中央のソース時刻を返す。
 * ソース時刻は step（µs）に丸める（キャッシュが効くように）。
 */
export function filmstripTimes(
  clip: Pick<Clip, 'inUs' | 'outUs' | 'speed'>,
  widthPx: number,
  tileW: number,
  pxPerSec: number,
  maxTiles = 80,
): { srcUs: Us[]; step: Us } {
  if (!(widthPx > 0) || !(tileW > 0) || !(pxPerSec > 0)) return { srcUs: [], step: 1 };
  const n = Math.min(maxTiles, Math.max(1, Math.ceil(widthPx / tileW)));
  const tileTimelineUs = (tileW / pxPerSec) * 1_000_000;
  const tileSrcUs = tileTimelineUs * clip.speed;
  const step = niceStep(tileSrcUs);
  const last = Math.max(clip.inUs, clip.outUs - 1);
  const out: Us[] = [];
  for (let i = 0; i < n; i++) {
    const raw = clip.inUs + (i + 0.5) * tileSrcUs;
    const q = Math.round(raw / step) * step;
    out.push(Math.max(clip.inUs, Math.min(last, q)));
  }
  return { srcUs: out, step };
}

const STEPS = [33_333, 100_000, 250_000, 500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000, 30_000_000, 60_000_000];

/** v 以下で最大のきりのよい間隔 */
export function niceStep(v: number): Us {
  let s = STEPS[0];
  for (const c of STEPS) if (c <= v) s = c;
  return s;
}
