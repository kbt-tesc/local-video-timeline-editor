// WSOLA（Waveform Similarity Overlap-Add）による、音の高さを保った変速。
// 48kHz ステレオ前提。L/R は同じ分析結果（モノラル和で類似度探索）で切り出すので位相がずれない。
//
// 座標の約束:
// - 入力の先頭に Hs 個の 0 を仮想的に足した「パディング座標」p で入力を数える（先頭のフェードインを避けるため）。
// - フレーム m はパディング座標 p_m（≈ m·Ha ± 探索幅）から N サンプルを切り出し、Hann 窓を掛けて
//   仮想出力 [m·Hs, m·Hs + N) に重ね合わせる。仮想出力の先頭 Hs 個は捨てる。
// - これで「実出力 j」⇔「実入力 j·speed」がフレーム中心で一致し、全体の出力長は round(入力長 / speed)。
// - フレームを処理するかどうかは入力の量だけで決まり、捨てる量も決定的なので、
//   push をどう細かく分けても一括処理と同じ結果になる。
import type { TimeStretcher } from '../engine/interfaces';
import { FloatFifo } from './fifo';

export const STRETCH_SAMPLE_RATE = 48000;

export interface WsolaParams {
  /** 窓長 N（サンプル）。偶数 */
  frame: number;
  /** 合成ホップ Hs（= N/2、オーバーラップ 50%） */
  hop: number;
  /** 類似度探索の幅 ±Δ（サンプル） */
  tolerance: number;
}

/** 窓 32ms・オーバーラップ 50%・探索 ±10ms（48kHz） */
export const WSOLA_PARAMS: Readonly<WsolaParams> = Object.freeze({
  frame: 1536,
  hop: 768,
  tolerance: 480,
});

export const SPEED_LIMITS = { min: 0.25, max: 4 } as const;

const COARSE_LAG_STEP = 3;
const COARSE_SAMPLE_STEP = 2;
const EPS = 1e-9;

function periodicHann(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let k = 0; k < n; k++) w[k] = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / n);
  return w;
}

const windowCache = new Map<number, Float32Array>();
function hann(n: number): Float32Array {
  let w = windowCache.get(n);
  if (!w) {
    w = periodicHann(n);
    windowCache.set(n, w);
  }
  return w;
}

/** speed===1 用。入力をそのまま出力に回す */
export class PassThroughStretcher implements TimeStretcher {
  private l: Float32Array[] = [];
  private r: Float32Array[] = [];

  push(l: Float32Array, r: Float32Array): void {
    const n = Math.min(l.length, r.length);
    if (n === 0) return;
    this.l.push(l.slice(0, n));
    this.r.push(r.slice(0, n));
  }

  pull(): [Float32Array, Float32Array] {
    const out: [Float32Array, Float32Array] = [concat(this.l), concat(this.r)];
    this.l = [];
    this.r = [];
    return out;
  }

  flush(): [Float32Array, Float32Array] {
    return this.pull();
  }

  reset(): void {
    this.l = [];
    this.r = [];
  }
}

function concat(parts: Float32Array[]): Float32Array {
  if (parts.length === 1) return parts[0];
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Float32Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export class WsolaStretcher implements TimeStretcher {
  readonly speed: number;
  private readonly N: number;
  private readonly Hs: number;
  private readonly Ha: number;
  private readonly tol: number;
  private readonly win: Float32Array;

  // 入力（パディング座標 inBase から）
  private inL = new FloatFifo(16384);
  private inR = new FloatFifo(16384);
  private inM = new FloatFifo(16384);
  private inBase = 0;
  private totalIn = 0;
  private started = false;

  // 合成状態
  private m = 0;
  private prevP = 0;
  private accL: Float32Array;
  private accR: Float32Array;
  private discardLeft: number;
  private totalOut = 0;
  private outL = new FloatFifo(16384);
  private outR = new FloatFifo(16384);

  constructor(speed: number, params: WsolaParams = WSOLA_PARAMS) {
    this.speed = Math.min(SPEED_LIMITS.max, Math.max(SPEED_LIMITS.min, speed));
    this.N = params.frame;
    this.Hs = params.hop;
    this.Ha = this.Hs * this.speed;
    this.tol = params.tolerance;
    this.win = hann(this.N);
    this.accL = new Float32Array(this.N);
    this.accR = new Float32Array(this.N);
    this.discardLeft = this.Hs;
  }

  reset(): void {
    this.inL.clear();
    this.inR.clear();
    this.inM.clear();
    this.inBase = 0;
    this.totalIn = 0;
    this.started = false;
    this.m = 0;
    this.prevP = 0;
    this.accL.fill(0);
    this.accR.fill(0);
    this.discardLeft = this.Hs;
    this.totalOut = 0;
    this.outL.clear();
    this.outR.clear();
  }

  push(l: Float32Array, r: Float32Array): void {
    const n = Math.min(l.length, r.length);
    if (n === 0) return;
    if (!this.started) {
      this.started = true;
      this.inL.pushZeros(this.Hs);
      this.inR.pushZeros(this.Hs);
      this.inM.pushZeros(this.Hs);
    }
    const ls = l.length === n ? l : l.subarray(0, n);
    const rs = r.length === n ? r : r.subarray(0, n);
    this.inL.push(ls);
    this.inR.push(rs);
    const mono = new Float32Array(n);
    for (let i = 0; i < n; i++) mono[i] = 0.5 * (ls[i] + rs[i]);
    this.inM.push(mono);
    this.totalIn += n;
    this.process(Infinity);
  }

  pull(): [Float32Array, Float32Array] {
    return [this.outL.takeAll(), this.outR.takeAll()];
  }

  flush(): [Float32Array, Float32Array] {
    if (!this.started) {
      this.reset();
      return [new Float32Array(0), new Float32Array(0)];
    }
    const target = Math.round(this.totalIn / this.speed);
    // 最後のフレームまで計算できるよう 0 を足す
    const pad = this.tol + this.N + Math.ceil(this.Ha) + this.Hs + 16;
    let guard = 0;
    while (this.totalOut < target && guard++ < 1000) {
      this.inL.pushZeros(pad);
      this.inR.pushZeros(pad);
      this.inM.pushZeros(pad);
      this.process(target);
    }
    // 出力を target ちょうどに切り詰める（pull 済みの分は必ず target 以下）
    const excess = this.totalOut - target;
    let l = this.outL.takeAll();
    let r = this.outR.takeAll();
    if (excess > 0) {
      l = l.subarray(0, Math.max(0, l.length - excess));
      r = r.subarray(0, Math.max(0, r.length - excess));
    }
    this.reset();
    return [l, r];
  }

  /** 入力が足りる限りフレームを処理。maxOut に達したら止める */
  private process(maxOut: number): void {
    const { N, Hs, tol } = this;
    while (this.totalOut < maxOut) {
      const avail = this.inBase + this.inM.length; // パディング座標での終端（含まない）
      const c = Math.round(this.m * this.Ha);
      let p: number;
      if (this.m === 0) {
        if (avail < N) return;
        p = 0;
      } else {
        if (avail < c + tol + N) return;
        p = this.search(c);
      }
      this.overlapAdd(p);
      this.prevP = p;
      this.m++;
      // 次のフレームで要る範囲より前の入力を捨てる
      const nextLo = Math.round(this.m * this.Ha) - tol;
      const keepFrom = Math.max(0, Math.min(nextLo, this.prevP + Hs));
      const drop = keepFrom - this.inBase;
      if (drop > 0) {
        this.inL.discard(drop);
        this.inR.discard(drop);
        this.inM.discard(drop);
        this.inBase += drop;
      }
    }
  }

  /** 前フレームの自然な続き（prevP + Hs から Hs サンプル）にもっとも似た切り出し位置 */
  private search(c: number): number {
    const { Hs, tol } = this;
    const M = this.inM.view();
    const base = this.inBase;
    const lo = Math.max(c - tol, base);
    const hi = c + tol;
    const t0 = this.prevP + Hs - base;
    const L = Hs;

    let tEnergy = 0;
    for (let k = 0; k < L; k++) tEnergy += M[t0 + k] * M[t0 + k];
    if (tEnergy < 1e-10) return Math.min(Math.max(c, lo), hi); // 無音なら探索しない

    const score = (p: number, step: number): number => {
      const o = p - base;
      let xc = 0;
      let e = 0;
      for (let k = 0; k < L; k += step) {
        const v = M[o + k];
        xc += M[t0 + k] * v;
        e += v * v;
      }
      return xc / Math.sqrt(e + EPS);
    };

    let best = lo;
    let bestScore = -Infinity;
    for (let p = lo; p <= hi; p += COARSE_LAG_STEP) {
      const s = score(p, COARSE_SAMPLE_STEP);
      if (s > bestScore) {
        bestScore = s;
        best = p;
      }
    }
    const fLo = Math.max(lo, best - COARSE_LAG_STEP + 1);
    const fHi = Math.min(hi, best + COARSE_LAG_STEP - 1);
    let fine = best;
    let fineScore = -Infinity;
    for (let p = fLo; p <= fHi; p++) {
      const s = score(p, 1);
      if (s > fineScore) {
        fineScore = s;
        fine = p;
      }
    }
    return fine;
  }

  private overlapAdd(p: number): void {
    const { N, Hs, win, accL, accR } = this;
    const o = p - this.inBase;
    const L = this.inL.view();
    const R = this.inR.view();
    for (let k = 0; k < N; k++) {
      const w = win[k];
      accL[k] += w * L[o + k];
      accR[k] += w * R[o + k];
    }
    // 先頭 Hs 個は確定
    let start = 0;
    if (this.discardLeft > 0) {
      start = Math.min(Hs, this.discardLeft);
      this.discardLeft -= start;
    }
    if (start < Hs) {
      this.outL.push(accL.subarray(start, Hs));
      this.outR.push(accR.subarray(start, Hs));
      this.totalOut += Hs - start;
    }
    accL.copyWithin(0, Hs, N);
    accR.copyWithin(0, Hs, N);
    accL.fill(0, N - Hs);
    accR.fill(0, N - Hs);
  }
}
