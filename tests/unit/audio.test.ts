import { describe, expect, it } from 'vitest';
import {
  applyGainPoints,
  createResampler,
  createTimeStretcher,
  renderClipAudio,
  resampleArray,
  WSOLA_PARAMS,
} from '../../src/audio/index';
import type { AudioSource, PcmChunk, TimeStretcher, TimelinePcm } from '../../src/engine/interfaces';
import type { GainEnvelope } from '../../src/model/types';

const SR = 48000;

function sine(freq: number, seconds: number, amp = 0.5, phase = 0): Float32Array {
  const n = Math.round(seconds * SR);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR + phase);
  return x;
}

function cat(parts: Float32Array[]): Float32Array {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const out = new Float32Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** 一括で push して flush */
function runBatch(st: TimeStretcher, l: Float32Array, r: Float32Array): [Float32Array, Float32Array] {
  st.push(l, r);
  const a = st.pull();
  const b = st.flush();
  return [cat([a[0], b[0]]), cat([a[1], b[1]])];
}

/** 細かいチャンク（疑似乱数の長さ）で push / pull */
function runChunked(st: TimeStretcher, l: Float32Array, r: Float32Array, seed = 1): [Float32Array, Float32Array] {
  let s = seed;
  const rnd = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const outL: Float32Array[] = [];
  const outR: Float32Array[] = [];
  let i = 0;
  while (i < l.length) {
    const n = Math.min(l.length - i, 1 + Math.floor(rnd() * 700));
    st.push(l.subarray(i, i + n), r.subarray(i, i + n));
    i += n;
    const [a, b] = st.pull();
    outL.push(a);
    outR.push(b);
  }
  const [a, b] = st.flush();
  outL.push(a);
  outR.push(b);
  return [cat(outL), cat(outR)];
}

/** 区間 [from, to) の正方向ゼロ交差から周波数を推定 */
function zeroCrossFreq(x: Float32Array, from = 0, to = x.length): number {
  let first = -1;
  let last = -1;
  let count = 0;
  for (let i = Math.max(1, from); i < to; i++) {
    if (x[i - 1] < 0 && x[i] >= 0) {
      // 線形補間で交差位置
      const pos = i - 1 + -x[i - 1] / (x[i] - x[i - 1]);
      if (first < 0) first = pos;
      else count++;
      last = pos;
    }
  }
  return count > 0 ? (count * SR) / (last - first) : 0;
}

/** Goertzel で周波数 f の振幅 */
function amplitudeAt(x: Float32Array, f: number, from = 0, to = x.length): number {
  const w = (2 * Math.PI * f) / SR;
  let re = 0;
  let im = 0;
  for (let i = from; i < to; i++) {
    re += x[i] * Math.cos(w * i);
    im -= x[i] * Math.sin(w * i);
  }
  return (2 * Math.hypot(re, im)) / (to - from);
}

function maxStep(x: Float32Array, from = 0, to = x.length): number {
  let m = 0;
  for (let i = Math.max(1, from); i < to; i++) m = Math.max(m, Math.abs(x[i] - x[i - 1]));
  return m;
}

function rms(x: Float32Array, from = 0, to = x.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, to - from));
}

describe('createTimeStretcher (WSOLA)', () => {
  const input = sine(1000, 2);
  const AMP = 0.5;
  /** 入力の 1 サンプルあたりの最大変化（振幅 0.5, 1kHz） */
  const inputMaxStep = (2 * Math.PI * 1000 * AMP) / SR;

  for (const speed of [0.5, 2, 0.25, 4]) {
    it(`speed ${speed}: 長さ ≈ 入力/speed、1kHz のまま、不連続なし`, () => {
      const [l, r] = runBatch(createTimeStretcher(speed), input, input);
      const expected = input.length / speed;
      expect(Math.abs(l.length - expected) / expected).toBeLessThan(0.02);
      expect(r.length).toBe(l.length);
      // 先頭・末尾の 50ms を除いて評価
      const a = Math.round(0.05 * SR);
      const b = l.length - a;
      const f = zeroCrossFreq(l, a, b);
      expect(Math.abs(f - 1000)).toBeLessThan(5);
      expect(amplitudeAt(l, 1000, a, b)).toBeGreaterThan(0.45);
      expect(amplitudeAt(l, 1000 / speed, a, b)).toBeLessThan(0.02);
      expect(amplitudeAt(l, 1000 * speed, a, b)).toBeLessThan(0.02);
      // 振幅が保たれている（Hann 50% の重ね合わせは和が 1）
      expect(Math.abs(rms(l, a, b) - AMP / Math.SQRT2)).toBeLessThan(0.02);
      // 波形の飛び（クリック）がない
      expect(maxStep(l, 1, l.length)).toBeLessThan(inputMaxStep * 1.3);
    });
  }

  it('細かいチャンクで push しても一括処理と同じ結果（境界でクリックなし）', () => {
    for (const speed of [0.5, 0.8, 1.5, 2]) {
      const [bl, br] = runBatch(createTimeStretcher(speed), input, input);
      const [cl, cr] = runChunked(createTimeStretcher(speed), input, input, 7);
      expect(cl.length).toBe(bl.length);
      let maxDiff = 0;
      for (let i = 0; i < bl.length; i++) maxDiff = Math.max(maxDiff, Math.abs(bl[i] - cl[i]), Math.abs(br[i] - cr[i]));
      expect(maxDiff).toBeLessThan(1e-6);
      expect(maxStep(cl)).toBeLessThan(inputMaxStep * 1.3);
    }
  });

  it('複合音（440Hz + 1320Hz）でも成分の周波数が保たれる', () => {
    const a = sine(440, 2, 0.3);
    const b = sine(1320, 2, 0.2);
    const x = new Float32Array(a.length);
    for (let i = 0; i < x.length; i++) x[i] = a[i] + b[i];
    const [l] = runBatch(createTimeStretcher(1.5), x, x);
    const s = Math.round(0.05 * SR);
    const e = l.length - s;
    expect(amplitudeAt(l, 440, s, e)).toBeGreaterThan(0.25);
    expect(amplitudeAt(l, 1320, s, e)).toBeGreaterThan(0.15);
    expect(amplitudeAt(l, 660, s, e)).toBeLessThan(0.03);
  });

  it('L/R は同じ切り出し位置（位相がずれない）', () => {
    const l0 = sine(1000, 1);
    const r0 = l0.map((v) => v * 0.5);
    const [l, r] = runBatch(createTimeStretcher(0.7), l0, r0);
    let maxDiff = 0;
    for (let i = 0; i < l.length; i++) maxDiff = Math.max(maxDiff, Math.abs(r[i] - 0.5 * l[i]));
    expect(maxDiff).toBeLessThan(1e-6);
  });

  it('speed 1 は素通し', () => {
    const x = sine(300, 0.5);
    const [l, r] = runChunked(createTimeStretcher(1), x, x);
    expect(Array.from(l)).toEqual(Array.from(x));
    expect(Array.from(r)).toEqual(Array.from(x));
  });

  it('flush 後は再利用できる', () => {
    const st = createTimeStretcher(2);
    const first = runBatch(st, input, input)[0];
    const second = runBatch(st, input, input)[0];
    expect(second.length).toBe(first.length);
    expect(Math.abs(second[5000] - first[5000])).toBeLessThan(1e-9);
  });

  it('パラメータ: 窓 32ms・オーバーラップ 50%・探索 ±10ms', () => {
    expect(WSOLA_PARAMS.frame / SR).toBeCloseTo(0.032, 3);
    expect(WSOLA_PARAMS.hop * 2).toBe(WSOLA_PARAMS.frame);
    expect(WSOLA_PARAMS.tolerance / SR).toBeCloseTo(0.01, 3);
  });
});

describe('resample（ピッチを保たない変速）', () => {
  it('2 倍速で長さ半分・周波数 2 倍', () => {
    const x = sine(1000, 1);
    const y = resampleArray(x, 2);
    expect(y.length).toBe(x.length / 2);
    expect(Math.abs(zeroCrossFreq(y, 100, y.length - 100) - 2000)).toBeLessThan(5);
  });

  it('0.5 倍速の 4 点補間は解析解とほぼ一致', () => {
    const x = sine(1000, 0.5);
    const y = resampleArray(x, 0.5, 'cubic');
    expect(y.length).toBe(x.length * 2);
    let maxErr = 0;
    for (let j = 10; j < y.length - 10; j++) {
      const expected = 0.5 * Math.sin((2 * Math.PI * 1000 * (j * 0.5)) / SR);
      maxErr = Math.max(maxErr, Math.abs(y[j] - expected));
    }
    expect(maxErr).toBeLessThan(2e-3);
  });

  it('チャンク分割しても一括と同じ', () => {
    const x = sine(700, 0.5);
    for (const ratio of [0.37, 1.7, 44100 / 48000]) {
      const batch = runBatch(createResampler(ratio), x, x)[0];
      const chunked = runChunked(createResampler(ratio), x, x, 3)[0];
      expect(chunked.length).toBe(batch.length);
      let d = 0;
      for (let i = 0; i < batch.length; i++) d = Math.max(d, Math.abs(batch[i] - chunked[i]));
      expect(d).toBeLessThan(1e-7);
    }
  });
});

describe('applyGainPoints', () => {
  it('点の間を線形補間、範囲外は 0', () => {
    const l = new Float32Array(5).fill(1);
    const r = new Float32Array(5).fill(2);
    applyGainPoints(
      [
        { tUs: 10, gain: 0 },
        { tUs: 30, gain: 1 },
        { tUs: 40, gain: 0.5 },
      ],
      0,
      10,
      l,
      r,
    );
    expect(Array.from(l)).toEqual([0, 0, 0.5, 1, 0.5]);
    expect(Array.from(r)).toEqual([0, 0, 1, 2, 1]);
  });
});

/* ───────────── renderClipAudio ───────────── */

/** ソース時刻 t(秒) の値が f(t) になる 48kHz ステレオの擬似 AudioSource */
function mockSource(f: (tSec: number) => number, opts: { chunk?: number; failAfterUs?: number } = {}): AudioSource & { calls: [number, number][] } {
  const calls: [number, number][] = [];
  return {
    calls,
    async *pcm(fromUs: number, toUs: number): AsyncGenerator<PcmChunk> {
      calls.push([fromUs, toUs]);
      const total = Math.round(((toUs - fromUs) * SR) / 1e6);
      const step = opts.chunk ?? 1000;
      for (let o = 0; o < total; o += step) {
        const n = Math.min(step, total - o);
        const l = new Float32Array(n);
        for (let i = 0; i < n; i++) l[i] = f(fromUs / 1e6 + (o + i) / SR);
        const srcUs = fromUs + Math.round((o * 1e6) / SR);
        if (opts.failAfterUs !== undefined && srcUs > opts.failAfterUs) throw new Error('broken');
        yield { srcUs, sampleRate: SR, channels: [l, l.slice()] };
      }
    },
  };
}

function env(extra: Partial<GainEnvelope> = {}): GainEnvelope {
  const startUs = extra.startUs ?? 1_000_000;
  const durUs = extra.durUs ?? 2_000_000;
  return {
    clipId: 'c',
    assetId: 'a',
    startUs,
    durUs,
    srcInUs: 500_000,
    srcOutUs: 500_000 + durUs * (extra.speed ?? 1),
    speed: 1,
    preservePitch: true,
    points: [
      { tUs: startUs, gain: 1 },
      { tUs: startUs + durUs, gain: 1 },
    ],
    ...extra,
  };
}

async function collect(it: AsyncIterable<TimelinePcm>): Promise<{ chunks: TimelinePcm[]; l: Float32Array; r: Float32Array }> {
  const chunks: TimelinePcm[] = [];
  for await (const c of it) chunks.push(c);
  return { chunks, l: cat(chunks.map((c) => c.channels[0])), r: cat(chunks.map((c) => c.channels[1])) };
}

describe('renderClipAudio', () => {
  it('speed 1: タイムライン時刻 → ソース時刻の対応が正しい', async () => {
    const e = env();
    const src = mockSource((t) => t); // 値 = ソース時刻（秒）
    const { chunks, l } = await collect(renderClipAudio(e, src, 0, 10_000_000));
    expect(chunks[0].tUs).toBe(e.startUs);
    expect(l.length).toBe(2 * SR);
    for (const k of [0, 1000, 47999, 95999]) {
      const tUs = e.startUs + (k * 1e6) / SR;
      expect(l[k]).toBeCloseTo((e.srcInUs + (tUs - e.startUs)) / 1e6, 4);
    }
  });

  it('ピッチ保持なし 2 倍速: 再サンプリングされ、値はソース時刻と一致', async () => {
    const e = env({ speed: 2, preservePitch: false, durUs: 1_000_000 });
    const src = mockSource((t) => t);
    const { l } = await collect(renderClipAudio(e, src, e.startUs, e.startUs + e.durUs));
    expect(l.length).toBe(SR);
    for (const k of [10, 2000, 30000, SR - 20]) {
      const tUs = e.startUs + (k * 1e6) / SR;
      expect(l[k]).toBeCloseTo((e.srcInUs + (tUs - e.startUs) * 2) / 1e6, 4);
    }
  });

  it('ピッチ保持なし 2 倍速: 1kHz は 2kHz になる', async () => {
    const e = env({ speed: 2, preservePitch: false, durUs: 1_000_000 });
    const src = mockSource((t) => 0.5 * Math.sin(2 * Math.PI * 1000 * t));
    const { l } = await collect(renderClipAudio(e, src, e.startUs, e.startUs + e.durUs));
    expect(Math.abs(zeroCrossFreq(l, 100, l.length - 100) - 2000)).toBeLessThan(5);
  });

  for (const speed of [0.5, 2]) {
    it(`ピッチ保持 ${speed} 倍速: 長さ = 区間、1kHz のまま、チャンク境界で飛びなし`, async () => {
      const e = env({ speed, durUs: 1_500_000 });
      const src = mockSource((t) => 0.5 * Math.sin(2 * Math.PI * 1000 * t), { chunk: 777 });
      const { chunks, l } = await collect(renderClipAudio(e, src, e.startUs, e.startUs + e.durUs));
      expect(l.length).toBe(Math.round(1.5 * SR));
      // チャンクの tUs は連続
      let expectT = e.startUs;
      for (const c of chunks) {
        expect(Math.abs(c.tUs - expectT)).toBeLessThanOrEqual(1);
        expectT += (c.channels[0].length * 1e6) / SR;
      }
      const a = Math.round(0.05 * SR);
      expect(Math.abs(zeroCrossFreq(l, a, l.length - a) - 1000)).toBeLessThan(5);
      expect(maxStep(l, 1, l.length - a)).toBeLessThan(((2 * Math.PI * 1000 * 0.5) / SR) * 1.3);
    });
  }

  it('途中から開始: 先頭は fromUs、ソースは少し前（プリロール）から読む', async () => {
    const e = env({ speed: 2, durUs: 1_500_000 });
    const src = mockSource((t) => 0.5 * Math.sin(2 * Math.PI * 1000 * t));
    const from = e.startUs + 600_000;
    const { chunks, l } = await collect(renderClipAudio(e, src, from, e.startUs + e.durUs));
    expect(chunks[0].tUs).toBe(from);
    expect(l.length).toBe(Math.round(0.9 * SR));
    const srcFrom = e.srcInUs + 600_000 * 2;
    expect(src.calls[0][0]).toBeLessThan(srcFrom);
    expect(src.calls[0][0]).toBeGreaterThanOrEqual(e.srcInUs);
    // 立ち上がりから振幅が出ている（プリロールで定常状態）
    expect(rms(l, 0, 2000)).toBeGreaterThan(0.3);
    expect(Math.abs(zeroCrossFreq(l, 0, l.length - 2400) - 1000)).toBeLessThan(5);
    // 一続きで処理した場合と、立ち上がり直後から近い音になる（位相は WSOLA の履歴で僅かにずれうる）
    const whole = (await collect(renderClipAudio(e, mockSource((t) => 0.5 * Math.sin(2 * Math.PI * 1000 * t)), e.startUs, e.startUs + e.durUs))).l;
    const off = Math.round(0.6 * SR);
    expect(Math.abs(rms(l, 0, 4800) - rms(whole, off, off + 4800))).toBeLessThan(0.02);
  });

  it('GainEnvelope を線形補間して掛ける（フェードイン）', async () => {
    const e = env({
      points: [
        { tUs: 1_000_000, gain: 0 },
        { tUs: 1_500_000, gain: 1 },
        { tUs: 3_000_000, gain: 0.5 },
      ],
    });
    const src = mockSource(() => 1);
    const { l, r } = await collect(renderClipAudio(e, src, e.startUs, e.startUs + e.durUs));
    expect(l[0]).toBeCloseTo(0, 5);
    expect(l[Math.round(0.25 * SR)]).toBeCloseTo(0.5, 3);
    expect(l[Math.round(0.5 * SR)]).toBeCloseTo(1, 3);
    expect(l[Math.round(1.25 * SR)]).toBeCloseTo(0.75, 3);
    expect(r[Math.round(1.25 * SR)]).toBeCloseTo(0.75, 3);
  });

  it('ソースが途中で壊れても例外にせず、長さを保って無音で埋める', async () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      const e = env();
      const src = mockSource(() => 1, { failAfterUs: 1_000_000 });
      const { l } = await collect(renderClipAudio(e, src, e.startUs, e.startUs + e.durUs));
      expect(l.length).toBe(2 * SR);
      expect(l[10]).toBe(1);
      expect(l[l.length - 10]).toBe(0);
    } finally {
      console.warn = warn;
    }
  });

  it('区間がクリップ外なら何も出さない', async () => {
    const e = env();
    const { chunks } = await collect(renderClipAudio(e, mockSource(() => 1), 0, e.startUs));
    expect(chunks.length).toBe(0);
  });
});
