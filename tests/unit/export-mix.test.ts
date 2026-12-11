import { describe, expect, it } from 'vitest';
import type { TimelinePcm } from '../../src/engine/interfaces';
import { PcmCursor, estimateEta, mixAt, progressRatio, softLimit, softLimitInPlace, LIMIT_THRESHOLD, LIMIT_CEILING } from '../../src/export/mix';
import { guardWritable } from '../../src/export/stream';

const f32 = (a: number[]) => Float32Array.from(a);

describe('mixAt', () => {
  it('重なる部分だけ加算', () => {
    const L = new Float32Array(4).fill(0.1);
    const R = new Float32Array(4);
    const n = mixAt(L, R, 10, f32([1, 2, 3]), f32([4, 5, 6]), 12);
    expect(n).toBe(2);
    expect([...L].map((x) => +x.toFixed(3))).toEqual([0.1, 0.1, 1.1, 2.1]);
    expect([...R]).toEqual([0, 0, 4, 5]);
  });

  it('前にはみ出す・重ならない', () => {
    const L = new Float32Array(3);
    const R = new Float32Array(3);
    expect(mixAt(L, R, 10, f32([1, 2, 3]), f32([1, 2, 3]), 8)).toBe(1);
    expect([...L]).toEqual([3, 0, 0]);
    expect(mixAt(L, R, 10, f32([1]), f32([1]), 13)).toBe(0);
    expect(mixAt(L, R, 10, f32([1]), f32([1]), 5)).toBe(0);
  });
});

describe('softLimit', () => {
  it('しきい値以下は素通し', () => {
    for (const x of [0, 0.5, -0.5, LIMIT_THRESHOLD, -LIMIT_THRESHOLD]) expect(softLimit(x)).toBe(x);
  });

  it('大きな値でも |y| < 1、奇関数、単調増加、しきい値で連続', () => {
    let prev = -Infinity;
    for (let x = -10; x <= 10; x += 0.01) {
      const y = softLimit(x);
      expect(Math.abs(y)).toBeLessThanOrEqual(LIMIT_CEILING);
      expect(softLimit(-x)).toBeCloseTo(-y, 12);
      expect(y).toBeGreaterThanOrEqual(prev);
      prev = y;
    }
    expect(softLimit(LIMIT_THRESHOLD + 1e-6)).toBeCloseTo(LIMIT_THRESHOLD + 1e-6, 6);
    expect(softLimit(100)).toBeLessThanOrEqual(LIMIT_CEILING);
    expect(softLimit(1.0)).toBeGreaterThan(LIMIT_THRESHOLD);
    expect(softLimit(1.0)).toBeLessThan(1.0);
  });

  it('NaN / Infinity は 0 / 上限内', () => {
    expect(softLimit(Number.NaN)).toBe(0);
    expect(softLimit(Number.POSITIVE_INFINITY)).toBeCloseTo(LIMIT_CEILING, 12);
    const buf = f32([Number.NaN, 2, -2, 0.3, 1e30]);
    softLimitInPlace(buf);
    expect(buf[0]).toBe(0);
    expect(buf[1]).toBeLessThan(1);
    expect(buf[1]).toBeGreaterThan(LIMIT_THRESHOLD);
    expect(buf[2]).toBeCloseTo(-buf[1], 6);
    expect(buf[3]).toBeCloseTo(0.3, 6);
    expect(buf[4]).toBeLessThan(1);
  });
});

function fakeIterator(chunks: TimelinePcm[]) {
  let i = 0;
  const state = { returned: false, pulled: 0 };
  const it: AsyncIterator<TimelinePcm> = {
    async next() {
      if (i >= chunks.length) return { done: true, value: undefined };
      state.pulled++;
      return { done: false, value: chunks[i++] };
    },
    async return() {
      state.returned = true;
      return { done: true, value: undefined };
    },
  };
  return { it, state };
}

/** sampleRate 1000Hz（1 サンプル = 1000µs）で読みやすくする */
const chunk = (startSample: number, vals: number[]): TimelinePcm => ({
  tUs: startSample * 1000,
  channels: [f32(vals), f32(vals.map((v) => -v))],
});

describe('PcmCursor', () => {
  it('ブロックをまたぐチャンクを持ち越す', async () => {
    const { it } = fakeIterator([chunk(2, [1, 2, 3, 4]), chunk(6, [5, 6, 7, 8, 9])]);
    const cur = new PcmCursor(it, 1000);
    const a = [new Float32Array(5), new Float32Array(5)] as const;
    await cur.mixInto(a[0], a[1], 0);
    expect([...a[0]]).toEqual([0, 0, 1, 2, 3]);
    expect([...a[1]]).toEqual([0, 0, -1, -2, -3]);
    const b = [new Float32Array(5), new Float32Array(5)] as const;
    await cur.mixInto(b[0], b[1], 5);
    expect([...b[0]]).toEqual([4, 5, 6, 7, 8]);
    const c = [new Float32Array(5), new Float32Array(5)] as const;
    await cur.mixInto(c[0], c[1], 10);
    expect([...c[0]]).toEqual([9, 0, 0, 0, 0]);
    expect(cur.finished).toBe(true);
  });

  it('先のブロックのチャンクは読んでも保留する', async () => {
    const { it, state } = fakeIterator([chunk(20, [1, 1])]);
    const cur = new PcmCursor(it, 1000);
    const L = new Float32Array(10);
    await cur.mixInto(L, new Float32Array(10), 0);
    expect([...L].every((x) => x === 0)).toBe(true);
    expect(state.pulled).toBe(1);
    const L2 = new Float32Array(10);
    await cur.mixInto(L2, new Float32Array(10), 15);
    expect([...L2]).toEqual([0, 0, 0, 0, 0, 1, 1, 0, 0, 0]);
  });

  it('丸め誤差の 1〜2 サンプルのずれはつなぎ目に寄せる', async () => {
    const { it } = fakeIterator([chunk(0, [1, 1, 1]), chunk(4, [2, 2]), chunk(4, [3])]);
    const cur = new PcmCursor(it, 1000);
    const L = new Float32Array(8);
    await cur.mixInto(L, new Float32Array(8), 0);
    // 2 番目は 4→3 に寄せる、3 番目は 4→5 に寄せる（隙間・重複なし）
    expect([...L]).toEqual([1, 1, 1, 2, 2, 3, 0, 0]);
  });

  it('close で iterator を return する', async () => {
    const { it, state } = fakeIterator([chunk(0, [1]), chunk(1, [1])]);
    const cur = new PcmCursor(it, 1000);
    await cur.mixInto(new Float32Array(1), new Float32Array(1), 0);
    await cur.close();
    expect(state.returned).toBe(true);
    expect(cur.finished).toBe(true);
  });
});

describe('進捗', () => {
  it('progressRatio は 0〜0.98 で単調', () => {
    expect(progressRatio(0, 100, 0, true)).toBe(0);
    expect(progressRatio(100, 100, 1, true)).toBeCloseTo(0.98, 10);
    expect(progressRatio(100, 100, 0, false)).toBeCloseTo(0.98, 10);
    expect(progressRatio(50, 100, 0.5, true)).toBeCloseTo(0.49, 10);
    expect(progressRatio(10, 0, 0, true)).toBe(0);
  });

  it('estimateEta', () => {
    expect(estimateEta(0.5, 0.5)).toBeNull();
    expect(estimateEta(10, 0.01)).toBeNull();
    expect(estimateEta(10, 0.5)).toBe(10);
    expect(estimateEta(30, 0.25)).toBe(90);
    expect(estimateEta(30, 1)).toBe(0);
  });
});

function sinkStream() {
  const st = { chunks: [] as unknown[], closed: false, aborted: false };
  const ws = new WritableStream({
    write(c) { st.chunks.push(c); },
    close() { st.closed = true; },
    abort() { st.aborted = true; },
  });
  return { ws, st };
}

describe('guardWritable', () => {
  const chunkOf = (pos: number) => ({ type: 'write' as const, data: new Uint8Array([pos]), position: pos });

  it('commit 後の close は本物を close', async () => {
    const { ws, st } = sinkStream();
    const g = guardWritable(ws);
    const w = g.writable.getWriter();
    await w.write(chunkOf(0));
    await w.write(chunkOf(1));
    g.commit();
    await w.close();
    expect(st.chunks).toHaveLength(2);
    expect(st.closed).toBe(true);
    expect(ws.locked).toBe(false);
  });

  it('commit 前の close（cancel）は本物を close せず lock を解放（後で abort できる）', async () => {
    const { ws, st } = sinkStream();
    const g = guardWritable(ws);
    const w = g.writable.getWriter();
    await w.write(chunkOf(0));
    await w.close();
    expect(st.closed).toBe(false);
    expect(ws.locked).toBe(false);
    await ws.abort();
    expect(st.aborted).toBe(true);
  });

  it('release は書かずに lock だけ外す', () => {
    const { ws, st } = sinkStream();
    const g = guardWritable(ws);
    expect(ws.locked).toBe(true);
    g.release();
    g.release();
    expect(ws.locked).toBe(false);
    expect(st.closed).toBe(false);
  });

  it('uncommit で元に戻る', async () => {
    const { ws, st } = sinkStream();
    const g = guardWritable(ws);
    g.commit();
    g.uncommit();
    await g.writable.getWriter().close();
    expect(st.closed).toBe(false);
  });
});
