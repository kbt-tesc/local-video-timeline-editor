// 書き出しの純粋ロジック（時間格子・クリップごとのソース時刻列・ブロック分割）。
// ブラウザ API に依存しないので vitest でテストする。
import { resolveFrame } from '../model/resolve';
import { layout } from '../model/timeline';
import type { Project, Us } from '../model/types';

export const SAMPLE_RATE = 48_000;
/** 映像・音声を交互に進める単位（秒） */
export const BLOCK_SEC = 30;

/** 偶数に丸める（H.264 などは奇数解像度を受け付けない）。最小 2 */
export function evenSize(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 2;
  return Math.max(2, Math.round(n / 2) * 2);
}

/** 出力フレーム数 N = ceil(total * fps)。浮動小数の誤差で 1 枚増えないよう少しだけ許容する */
export function frameCount(totalUs: Us, fps: number): number {
  if (!(totalUs > 0) || !(fps > 0)) return 0;
  return Math.max(0, Math.ceil((totalUs * fps) / 1e6 - 1e-6));
}

/** フレーム i の時刻（タイムライン µs、フレーム先頭） */
export function frameTimeUs(i: number, fps: number): Us {
  return Math.round((i * 1e6) / fps);
}

/** frameTimeUs(i) >= tUs となる最小の i（i >= 0） */
export function firstFrameAtOrAfter(tUs: Us, fps: number): number {
  let i = Math.max(0, Math.ceil((tUs * fps) / 1e6));
  while (i > 0 && frameTimeUs(i - 1, fps) >= tUs) i--;
  while (frameTimeUs(i, fps) < tUs) i++;
  return i;
}

/** タイムライン µs → 48kHz のサンプル位置 */
export function usToSample(us: Us, sampleRate = SAMPLE_RATE): number {
  return Math.round((us * sampleRate) / 1e6);
}

/** フレーム番号 → 音声サンプル位置（映像と音声の境界を揃えるため） */
export function frameToSample(i: number, fps: number, sampleRate = SAMPLE_RATE): number {
  return Math.round((i * sampleRate) / fps);
}

export interface FrameRange {
  /** 最初のフレーム（含む） */
  first: number;
  /** 終わり（含まない） */
  end: number;
}

/**
 * クリップが画面に出うるフレーム範囲（タイムライン区間 [start, start+dur) に入るフレーム）。
 * 範囲が空のクリップは含めない。
 */
export function clipFrameRanges(p: Project, fps: number, n: number): Map<string, FrameRange> {
  const { starts, durs } = layout(p.mainTrack);
  const out = new Map<string, FrameRange>();
  p.mainTrack.clips.forEach((c, i) => {
    const first = Math.min(n, firstFrameAtOrAfter(starts[i], fps));
    const end = Math.min(n, firstFrameAtOrAfter(starts[i] + durs[i], fps));
    if (end > first) out.set(c.id, { first, end });
  });
  return out;
}

/**
 * クリップ clipId が実際に描かれるフレーム（resolveFrame の layers に現れるフレーム）について、
 * ソース時刻を順に返す。単調非減少（重複可）。framesAt にそのまま渡せる。
 * フレームループ側も同じ resolveFrame を見て「layers にあるフレームだけ」iterator を進めるので 1 対 1 で対応する。
 */
export function* clipSourceTimes(p: Project, clipId: string, fps: number, range: FrameRange): Generator<Us> {
  let prev = -Infinity;
  for (let i = range.first; i < range.end; i++) {
    const layer = resolveFrame(p, frameTimeUs(i, fps)).layers.find((l) => l.clipId === clipId);
    if (!layer) continue;
    const s = Math.max(prev, layer.srcUs);
    prev = s;
    yield s;
  }
}

export interface Block {
  index: number;
  /** フレーム [frame0, frame1) */
  frame0: number;
  frame1: number;
  /** 音声サンプル [sample0, sample1)（48kHz） */
  sample0: number;
  sample1: number;
}

/** N フレームを約 blockSec 秒ごとに分割。音声サンプル境界はフレーム境界に揃える */
export function splitBlocks(n: number, fps: number, blockSec = BLOCK_SEC, sampleRate = SAMPLE_RATE): Block[] {
  const per = Math.max(1, Math.round(blockSec * fps));
  const out: Block[] = [];
  for (let f0 = 0, k = 0; f0 < n; f0 += per, k++) {
    const f1 = Math.min(n, f0 + per);
    out.push({
      index: k,
      frame0: f0,
      frame1: f1,
      sample0: frameToSample(f0, fps, sampleRate),
      sample1: frameToSample(f1, fps, sampleRate),
    });
  }
  return out;
}

/**
 * MP4 + fastStart 'reserve' 用の最大パケット数。
 * 映像は 1 フレーム 1 パケット。音声は mediabunny の推奨どおり 512 サンプル/パケットを仮定し 33% 上乗せ
 * （AAC は 1024、Opus は 960 サンプルなので実際は半分以下に収まる）。
 */
export function maxPacketCounts(n: number, fps: number, sampleRate = SAMPLE_RATE): { video: number; audio: number } {
  const samples = frameToSample(n, fps, sampleRate);
  return {
    video: n + 16,
    audio: Math.ceil((samples / 512) * 1.34) + 64,
  };
}
