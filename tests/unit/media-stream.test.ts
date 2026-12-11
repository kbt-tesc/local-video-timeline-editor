// SampleFrameStream（先読みキュー）と SampleDrawable を偽の VideoSample で確認する。
import type { VideoSample } from 'mediabunny';
import { describe, expect, it } from 'vitest';
import { SampleDrawable, SampleFrameStream, STREAM_AHEAD } from '../../src/media/index';

const FRAME_S = 1 / 30;

interface FakeSample {
  timestamp: number;
  duration: number;
  displayWidth: number;
  displayHeight: number;
  closed: boolean;
  drawn: unknown[][];
  draw(...args: unknown[]): void;
  close(): void;
}

function fakeSample(ts: number): FakeSample {
  return {
    timestamp: ts,
    duration: FRAME_S,
    displayWidth: 180,
    displayHeight: 320,
    closed: false,
    drawn: [],
    draw(...args: unknown[]) {
      this.drawn.push(args);
    },
    close() {
      this.closed = true;
    },
  };
}

/** firstTs から 30fps のフレームを返す偽 iterator。pulled で何枚取り出されたか見る */
function fakeIter(firstTs: number, count: number) {
  const made: FakeSample[] = [];
  let i = 0;
  let returned = false;
  const it: AsyncIterator<VideoSample> = {
    async next() {
      await Promise.resolve();
      if (returned || i >= count) return { done: true, value: undefined };
      const s = fakeSample(firstTs + i++ * FRAME_S);
      made.push(s);
      return { done: false, value: s as unknown as VideoSample };
    },
    async return() {
      returned = true;
      return { done: true, value: undefined };
    },
  };
  return { it, made, pulled: () => i, returned: () => returned };
}

const tick = () => new Promise((r) => setTimeout(r, 5));
const us = (s: number) => Math.round(s * 1e6);

describe('SampleDrawable', () => {
  it('表示サイズ・時刻を持ち、draw は sample.draw に委ね、close は 1 回だけ', () => {
    const s = fakeSample(1.5);
    const d = new SampleDrawable(s as unknown as VideoSample);
    expect([d.width, d.height, d.timestampUs]).toEqual([180, 320, 1_500_000]);
    d.draw({} as CanvasRenderingContext2D, 1, 2, 3, 4);
    expect(s.drawn[0].slice(1)).toEqual([1, 2, 3, 4]);
    d.close();
    d.close();
    expect(s.closed).toBe(true);
    d.draw({} as CanvasRenderingContext2D, 0, 0, 1, 1);
    expect(s.drawn.length).toBe(1);
  });
});

describe('SampleFrameStream', () => {
  it(`先読みは ${STREAM_AHEAD} 枚まで。frameFor は srcUs 以下の最新を返し、古いものを close`, async () => {
    const f = fakeIter(0, 100);
    const st = new SampleFrameStream(async () => f.it, 0);
    for (let k = 0; k < 10; k++) await tick();
    expect(f.pulled()).toBe(STREAM_AHEAD);
    const a = st.frameFor(0)!;
    expect(a.timestampUs).toBe(0);
    const b = st.frameFor(us(2.5 * FRAME_S))!;
    expect(b.timestampUs).toBe(us(2 * FRAME_S));
    expect(f.made[0].closed).toBe(true);
    expect(f.made[1].closed).toBe(true);
    expect(f.made[2].closed).toBe(false);
    // 同じ時刻なら同じフレーム（所有権は stream 側）
    expect(st.frameFor(us(2.5 * FRAME_S))).toBe(b);
    // 消費したので先読みが進む
    for (let k = 0; k < 10; k++) await tick();
    expect(f.pulled()).toBe(3 + STREAM_AHEAD);
    st.dispose();
    expect(f.returned()).toBe(true);
    expect(f.made.every((s) => s.closed)).toBe(true);
    expect(st.frameFor(us(3 * FRAME_S))).toBeNull();
  });

  it('後ろの時刻を要求されたら null（作り直しの合図）', async () => {
    const f = fakeIter(1, 100);
    const st = new SampleFrameStream(async () => f.it, us(1));
    for (let k = 0; k < 10; k++) await tick();
    expect(st.frameFor(us(1.2))?.timestampUs).toBe(us(1 + 3 * FRAME_S));
    expect(st.frameFor(us(0.5))).toBeNull();
    st.dispose();
  });

  it('先頭フレームが要求開始位置より後（先頭時刻が 0 でない素材）でも先頭フレームを返す', async () => {
    const f = fakeIter(0.04, 100);
    const st = new SampleFrameStream(async () => f.it, 0);
    for (let k = 0; k < 10; k++) await tick();
    expect(st.frameFor(0)?.timestampUs).toBe(us(0.04));
    expect(st.frameFor(us(0.05))?.timestampUs).toBe(us(0.04));
    expect(st.frameFor(us(0.08))?.timestampUs).toBe(us(0.04 + FRAME_S));
    st.dispose();
  });

  it('デコード不可（open が null）・終端・dispose で onDispose', async () => {
    let disposed = 0;
    const st = new SampleFrameStream(async () => null, 0, () => disposed++);
    await tick();
    expect(st.ended).toBe(true);
    expect(st.frameFor(0)).toBeNull();
    st.dispose();
    st.dispose();
    expect(disposed).toBe(1);

    const f = fakeIter(0, 2);
    const st2 = new SampleFrameStream(async () => f.it, 0);
    for (let k = 0; k < 10; k++) await tick();
    expect(st2.ended).toBe(true);
    expect(st2.frameFor(10_000_000)?.timestampUs).toBe(us(FRAME_S)); // 最後のフレームを保持
    st2.dispose();
  });

  it('open 待ちの間に dispose されたら iterator を閉じる', async () => {
    const f = fakeIter(0, 10);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const st = new SampleFrameStream(async () => {
      await gate;
      return f.it;
    }, 0);
    st.dispose();
    release();
    for (let k = 0; k < 5; k++) await tick();
    expect(f.returned()).toBe(true);
    expect(f.pulled()).toBe(0);
  });
});
