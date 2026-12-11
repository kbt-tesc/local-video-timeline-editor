// 再サンプリング（ストリーミング）。
// - ピッチを保たない変速（ratio = speed。音の高さも speed 倍になる）
// - 素材のサンプルレート → 48kHz の変換（ratio = 入力レート / 48000）
// 出力 j は入力位置 j·ratio を補間した値。全体の出力長は round(入力長 / ratio)。
// 状態は入力の量だけで決まるので、push をどう分けても一括処理と同じ結果になる。
import type { TimeStretcher } from '../engine/interfaces';
import { FloatFifo } from './fifo';

export type InterpolationMode = 'linear' | 'cubic';

/** 4 点（Catmull-Rom）補間 */
export function cubic(xm1: number, x0: number, x1: number, x2: number, t: number): number {
  const a = -0.5 * xm1 + 1.5 * x0 - 1.5 * x1 + 0.5 * x2;
  const b = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
  const c = -0.5 * xm1 + 0.5 * x1;
  return ((a * t + b) * t + c) * t + x0;
}

export class StreamResampler implements TimeStretcher {
  /** 出力 1 サンプルあたりに進む入力サンプル数 */
  readonly ratio: number;
  readonly mode: InterpolationMode;
  private inL = new FloatFifo(8192);
  private inR = new FloatFifo(8192);
  /** inL[0] の入力インデックス */
  private inBase = 0;
  private totalIn = 0;
  private j = 0;
  private outL = new FloatFifo(8192);
  private outR = new FloatFifo(8192);
  private lastL = 0;
  private lastR = 0;

  constructor(ratio: number, mode: InterpolationMode = 'cubic') {
    if (!(ratio > 0) || !Number.isFinite(ratio)) throw new RangeError(`invalid ratio ${ratio}`);
    this.ratio = ratio;
    this.mode = mode;
  }

  reset(): void {
    this.inL.clear();
    this.inR.clear();
    this.inBase = 0;
    this.totalIn = 0;
    this.j = 0;
    this.outL.clear();
    this.outR.clear();
    this.lastL = this.lastR = 0;
  }

  push(l: Float32Array, r: Float32Array): void {
    const n = Math.min(l.length, r.length);
    if (n === 0) return;
    this.inL.push(l.length === n ? l : l.subarray(0, n));
    this.inR.push(r.length === n ? r : r.subarray(0, n));
    this.totalIn += n;
    this.lastL = l[n - 1];
    this.lastR = r[n - 1];
    this.process(false);
  }

  pull(): [Float32Array, Float32Array] {
    return [this.outL.takeAll(), this.outR.takeAll()];
  }

  flush(): [Float32Array, Float32Array] {
    this.process(true);
    const out = this.pull();
    this.reset();
    return out;
  }

  private process(final: boolean): void {
    const ratio = this.ratio;
    const reach = this.mode === 'cubic' ? 2 : 1;
    const target = final ? Math.round(this.totalIn / ratio) : Infinity;
    const L = this.inL.view();
    const R = this.inR.view();
    const base = this.inBase;
    const end = base + L.length;
    const total = this.totalIn;
    // 範囲外は端の値を保持（i < 0 になるのは inBase === 0 のときだけ）
    const firstL = L.length ? L[0] : 0;
    const firstR = R.length ? R[0] : 0;
    const lastL = this.lastL;
    const lastR = this.lastR;
    const sl = (i: number): number => (i < base ? firstL : i >= total ? lastL : L[i - base]);
    const sr = (i: number): number => (i < base ? firstR : i >= total ? lastR : R[i - base]);
    const outL: number[] = [];
    const outR: number[] = [];
    while (this.j < target) {
      const pos = this.j * ratio;
      const i = Math.floor(pos);
      if (!final && i + reach >= end) break;
      const t = pos - i;
      if (this.mode === 'cubic') {
        outL.push(cubic(sl(i - 1), sl(i), sl(i + 1), sl(i + 2), t));
        outR.push(cubic(sr(i - 1), sr(i), sr(i + 1), sr(i + 2), t));
      } else {
        const l0 = sl(i);
        const r0 = sr(i);
        outL.push(l0 + (sl(i + 1) - l0) * t);
        outR.push(r0 + (sr(i + 1) - r0) * t);
      }
      this.j++;
    }
    if (outL.length) {
      this.outL.push(outL);
      this.outR.push(outR);
    }
    // 次の出力で要る位置（floor(j·ratio) - 1）より前を捨てる
    const keepFrom = Math.max(0, Math.floor(this.j * ratio) - 1);
    const drop = Math.min(keepFrom - base, L.length);
    if (drop > 0) {
      this.inL.discard(drop);
      this.inR.discard(drop);
      this.inBase += drop;
    }
  }
}

/** ピッチを保たない変速（4 点補間）。speed===1 でもそのまま使える */
export function createResampler(speed: number, mode: InterpolationMode = 'cubic'): StreamResampler {
  return new StreamResampler(speed, mode);
}

/** 一括版（テスト・小さなバッファ用） */
export function resampleArray(x: Float32Array, ratio: number, mode: InterpolationMode = 'cubic'): Float32Array {
  const rs = new StreamResampler(ratio, mode);
  rs.push(x, x);
  return rs.flush()[0];
}
