// デコード済み音声バッファ → 48kHz ステレオ PCM（[fromUs, toUs) ちょうど）への変換。
// WebCodecs に依存しない純粋なロジック（単体テスト対象）。
//
// - モノラルは L/R に複製、3ch 以上は先頭 2ch を使う
// - サンプルレートが 48kHz でなければ線形補間で再サンプリング
// - fromUs より前から始まるバッファ（AAC の負の先頭タイムスタンプを含む）は切り詰め
// - fromUs より後から始まる場合・途中の隙間・素材の終端以降は無音で埋める
// - 出力の合計は round((toUs - fromUs) × 48000 / 1e6) サンプルちょうど
import { StreamResampler } from '../audio/resample';
import type { PcmChunk } from '../engine/interfaces';
import type { Us } from '../model/types';

export const PCM_RATE = 48000;

export interface DecodedAudio {
  /** チャンネルごとのサンプル（AudioBuffer.getChannelData 相当） */
  channels: Float32Array[];
  sampleRate: number;
  /** 先頭サンプルの時刻（秒、負もありうる） */
  timestamp: number;
}

/** 隙間とみなさない時刻のずれ（入力サンプル数） */
const JITTER_SAMPLES = 2;
/** 無音で埋めるときの 1 チャンクの最大サンプル数（巨大な確保を避ける） */
const ZERO_BLOCK = 48000;

export class PcmAssembler {
  readonly fromUs: Us;
  readonly toUs: Us;
  /** 出力すべき合計サンプル数（48kHz） */
  readonly total: number;
  private produced = 0;
  private inRate = 0;
  /** fromUs から数えた、入力レートでの次のサンプル位置 */
  private nextIdx = 0;
  private needIn = 0;
  private resampler: StreamResampler | null = null;
  private first = true;

  constructor(fromUs: Us, toUs: Us) {
    this.fromUs = fromUs;
    this.toUs = Math.max(fromUs, toUs);
    this.total = Math.max(0, Math.round(((this.toUs - fromUs) * PCM_RATE) / 1e6));
  }

  get done(): boolean {
    return this.produced >= this.total;
  }

  /** これ以上入力が要らないか（入力レートでの必要量に達した） */
  get inputSatisfied(): boolean {
    return this.done || (this.inRate > 0 && this.nextIdx >= this.needIn);
  }

  /** 1 バッファ分を受け取り、出せる分を返す（空配列もありうる） */
  push(buf: DecodedAudio): PcmChunk[] {
    const out: PcmChunk[] = [];
    if (this.done) return out;
    const ch = buf.channels;
    if (ch.length === 0 || !(buf.sampleRate > 0)) return out;
    let n = Infinity;
    for (const c of ch) n = Math.min(n, c.length);
    if (!(n > 0)) return out;
    if (this.inRate === 0) {
      this.inRate = buf.sampleRate;
      this.needIn = Math.ceil(((this.toUs - this.fromUs) * this.inRate) / 1e6) + 4;
      if (this.inRate !== PCM_RATE) this.resampler = new StreamResampler(this.inRate / PCM_RATE, 'linear');
    } else if (buf.sampleRate !== this.inRate) {
      console.warn('[media] 音声のサンプルレートが途中で変わりました（無視します）', this.inRate, buf.sampleRate);
    }
    const L = ch[0];
    const R = ch.length > 1 ? ch[1] : ch[0];

    const startIdx = Math.round(((buf.timestamp * 1e6 - this.fromUs) * this.inRate) / 1e6);
    let skip = 0;
    let zeros = 0;
    const diff = startIdx - this.nextIdx;
    if (this.first) {
      if (diff > 0) zeros = diff;
      else skip = -diff;
    } else if (diff > JITTER_SAMPLES) zeros = diff;
    else if (diff < -JITTER_SAMPLES) skip = -diff;
    this.first = false;

    let zleft = Math.min(zeros, Math.max(0, this.needIn - this.nextIdx));
    while (zleft > 0 && !this.done) {
      const z = new Float32Array(Math.min(zleft, ZERO_BLOCK));
      zleft -= z.length;
      this.nextIdx += z.length;
      const c = this.emit([[z, z]], false);
      if (c) out.push(c);
    }
    if (skip < n) {
      const room = Math.max(0, this.needIn - this.nextIdx);
      const len = Math.min(n - skip, room);
      if (len > 0) {
        this.nextIdx += len;
        const c = this.emit([[L.subarray(skip, skip + len), R.subarray(skip, skip + len)]], false);
        if (c) out.push(c);
      }
    }
    return out;
  }

  /** 入力終端。残りを（必要なら無音で埋めて）ZERO_BLOCK 以下のチャンクに分けて返す */
  *finish(): Generator<PcmChunk> {
    if (this.done) return;
    const c = this.emit([], true, ZERO_BLOCK);
    if (c) yield c;
    while (!this.done) {
      const z = new Float32Array(Math.min(ZERO_BLOCK, this.total - this.produced));
      const zc: PcmChunk = {
        srcUs: this.fromUs + Math.round((this.produced * 1e6) / PCM_RATE),
        sampleRate: PCM_RATE,
        channels: [z, new Float32Array(z.length)],
      };
      this.produced += z.length;
      yield zc;
    }
  }

  /** final のときは残りを最大 padTo サンプルまで無音で埋める（それ以上は finish が続きを出す） */
  private emit(parts: [Float32Array, Float32Array][], final: boolean, padTo = 0): PcmChunk | null {
    let outL: Float32Array;
    let outR: Float32Array;
    if (this.resampler) {
      const ls: Float32Array[] = [];
      const rs: Float32Array[] = [];
      for (const [l, r] of parts) this.resampler.push(l, r);
      const [a, b] = final ? this.resampler.flush() : this.resampler.pull();
      ls.push(a);
      rs.push(b);
      outL = cat(ls);
      outR = cat(rs);
    } else {
      outL = cat(parts.map((p) => p[0]));
      outR = cat(parts.map((p) => p[1]));
    }
    const remain = this.total - this.produced;
    let n = Math.min(outL.length, remain);
    const want = final ? Math.min(remain, Math.max(n, padTo)) : n;
    if (want > n) {
      const l = new Float32Array(want);
      const r = new Float32Array(want);
      l.set(outL.subarray(0, n));
      r.set(outR.subarray(0, n));
      outL = l;
      outR = r;
      n = want;
    } else if (n < outL.length) {
      outL = outL.subarray(0, n);
      outR = outR.subarray(0, n);
    }
    if (n === 0) return null;
    const chunk: PcmChunk = {
      srcUs: this.fromUs + Math.round((this.produced * 1e6) / PCM_RATE),
      sampleRate: PCM_RATE,
      channels: [outL, outR],
    };
    this.produced += n;
    return chunk;
  }
}

function cat(parts: Float32Array[]): Float32Array {
  if (parts.length === 0) return new Float32Array(0);
  if (parts.length === 1) return parts[0].slice();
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

/** 一括変換（テスト用）。buffers を順に流して [fromUs, toUs) の PCM を返す */
export function assemblePcm(buffers: Iterable<DecodedAudio>, fromUs: Us, toUs: Us): PcmChunk[] {
  const asm = new PcmAssembler(fromUs, toUs);
  const out: PcmChunk[] = [];
  for (const b of buffers) {
    out.push(...asm.push(b));
    if (asm.inputSatisfied) break;
  }
  out.push(...asm.finish());
  return out;
}
