// 書き出し音声のミックス・リミッタ・進捗の純粋ロジック。
import type { TimelinePcm } from '../engine/interfaces';
import type { Us } from '../model/types';
import { SAMPLE_RATE, usToSample } from './plan';

/**
 * src（タイムライン上のサンプル位置 srcStart から）を out（位置 outStart から）に加算する。
 * 重なる部分だけを足し、加算したサンプル数を返す。
 */
export function mixAt(
  outL: Float32Array, outR: Float32Array, outStart: number,
  srcL: Float32Array, srcR: Float32Array, srcStart: number,
): number {
  const n = Math.min(srcL.length, srcR.length);
  const from = Math.max(outStart, srcStart);
  const to = Math.min(outStart + outL.length, srcStart + n);
  if (to <= from) return 0;
  const o = from - outStart;
  const s = from - srcStart;
  const len = to - from;
  for (let k = 0; k < len; k++) {
    outL[o + k] += srcL[s + k];
    outR[o + k] += srcR[s + k];
  }
  return len;
}

/**
 * しきい値までは素通し、それ以上は tanh で LIMIT_CEILING 未満へ滑らかに圧縮する
 * （しきい値で連続かつ傾き 1）。上限を 1 より少し下げて Float32 に丸めても 1 を超えないようにする。
 */
export const LIMIT_THRESHOLD = 0.89;
export const LIMIT_CEILING = 0.99;

export function softLimit(x: number, threshold = LIMIT_THRESHOLD, ceiling = LIMIT_CEILING): number {
  if (x !== x) return 0; // NaN
  const a = Math.abs(x);
  if (a <= threshold) return x;
  const head = ceiling - threshold;
  const y = threshold + head * Math.tanh((a - threshold) / head);
  return x < 0 ? -y : y;
}

export function softLimitInPlace(buf: Float32Array, threshold = LIMIT_THRESHOLD, ceiling = LIMIT_CEILING): void {
  for (let k = 0; k < buf.length; k++) {
    const x = buf[k];
    if (x > threshold || x < -threshold || x !== x) buf[k] = softLimit(x, threshold, ceiling);
  }
}

/** 隣り合うチャンクの丸め誤差（数サンプル）はつなぎ目に寄せて、隙間・二重加算のクリックを防ぐ */
const SNAP_SAMPLES = 2;

/**
 * クリップ 1 本の TimelinePcm ストリームを、ブロック単位で読み進めるカーソル。
 * ブロックをはみ出したチャンクの残りは次のブロックに持ち越す。
 */
export class PcmCursor {
  private pending: { start: number; l: Float32Array; r: Float32Array } | null = null;
  private nextExpected: number | null = null;
  private ended = false;

  constructor(
    private readonly it: AsyncIterator<TimelinePcm>,
    private readonly sampleRate = SAMPLE_RATE,
  ) {}

  get finished(): boolean {
    return this.ended && this.pending === null;
  }

  private place(chunk: TimelinePcm): { start: number; l: Float32Array; r: Float32Array } {
    let start = usToSample(chunk.tUs as Us, this.sampleRate);
    if (this.nextExpected !== null && Math.abs(start - this.nextExpected) <= SNAP_SAMPLES) start = this.nextExpected;
    const [l, r] = chunk.channels;
    this.nextExpected = start + Math.min(l.length, r.length);
    return { start, l, r };
  }

  /** out（タイムライン上 blockStart から out.length サンプル）に、この区間の音を加算する */
  async mixInto(outL: Float32Array, outR: Float32Array, blockStart: number): Promise<void> {
    const blockEnd = blockStart + outL.length;
    for (;;) {
      if (!this.pending) {
        if (this.ended) return;
        const r = await this.it.next();
        if (r.done) {
          this.ended = true;
          return;
        }
        this.pending = this.place(r.value);
      }
      const { start, l, r } = this.pending;
      const end = start + Math.min(l.length, r.length);
      if (start >= blockEnd) return; // 次のブロックの分
      mixAt(outL, outR, blockStart, l, r, start);
      if (end > blockEnd) return; // 残りは次のブロックで
      this.pending = null;
    }
  }

  async close(): Promise<void> {
    this.pending = null;
    if (this.ended) return;
    this.ended = true;
    try {
      await this.it.return?.();
    } catch {
      /* 解放時のエラーは無視 */
    }
  }
}

// ---------------------------------------------------------------- 進捗

/** 音声 1 フレーム分の仕事量（映像 1 フレーム = 1） */
export const AUDIO_WEIGHT = 0.15;
/** finalize 前までに到達する割合 */
export const PRE_FINALIZE = 0.98;

export function progressRatio(framesDone: number, totalFrames: number, audioDone01: number, hasAudio: boolean): number {
  if (totalFrames <= 0) return 0;
  const w = hasAudio ? AUDIO_WEIGHT : 0;
  const done = framesDone + w * totalFrames * Math.min(1, Math.max(0, audioDone01));
  const r = done / (totalFrames * (1 + w));
  return Math.min(PRE_FINALIZE, Math.max(0, r * PRE_FINALIZE));
}

/** 経過時間と進捗率から残り秒数を推定。序盤（2% 未満・1 秒未満）は推定しない */
export function estimateEta(elapsedSec: number, ratio: number): number | null {
  if (!(ratio >= 0.02) || !(elapsedSec >= 1)) return null;
  if (ratio >= 1) return 0;
  return Math.max(0, Math.round((elapsedSec * (1 - ratio)) / ratio));
}
