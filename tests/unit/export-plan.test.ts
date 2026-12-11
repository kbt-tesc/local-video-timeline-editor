import { describe, expect, it } from 'vitest';
import { resolveFrame } from '../../src/model/resolve';
import { setTransition, updateClip } from '../../src/model/timeline';
import { projectDurationUs } from '../../src/model/timeline';
import type { Project } from '../../src/model/types';
import {
  clipFrameRanges,
  clipSourceTimes,
  evenSize,
  firstFrameAtOrAfter,
  frameCount,
  frameTimeUs,
  frameToSample,
  maxPacketCounts,
  splitBlocks,
  usToSample,
} from '../../src/export/plan';
import { S, threeClips } from './fixtures';

describe('evenSize', () => {
  it('偶数に丸める（最小 2）', () => {
    expect(evenSize(1920)).toBe(1920);
    expect(evenSize(1081)).toBe(1082);
    expect(evenSize(853)).toBe(854);
    expect(evenSize(3)).toBe(4);
    expect(evenSize(1)).toBe(2);
    expect(evenSize(0)).toBe(2);
    expect(evenSize(Number.NaN)).toBe(2);
  });
});

describe('フレーム格子', () => {
  it('frameCount = ceil(total*fps)', () => {
    expect(frameCount(24 * S, 30)).toBe(720);
    expect(frameCount(10 * S + 1, 30)).toBe(301);
    expect(frameCount(1 * S, 29.97)).toBe(30);
    expect(frameCount(0, 30)).toBe(0);
    expect(frameCount(10 * S, 0)).toBe(0);
  });

  it('最後のフレームは全長より前', () => {
    for (const fps of [24, 25, 29.97, 30, 59.94, 60]) {
      for (const total of [1 * S, 3 * S + 333, 10 * S, 7_777_777]) {
        const n = frameCount(total, fps);
        expect(frameTimeUs(n - 1, fps)).toBeLessThan(total);
        expect(frameTimeUs(n, fps)).toBeGreaterThanOrEqual(total);
      }
    }
  });

  it('firstFrameAtOrAfter', () => {
    expect(firstFrameAtOrAfter(0, 30)).toBe(0);
    expect(firstFrameAtOrAfter(1, 30)).toBe(1);
    expect(firstFrameAtOrAfter(10 * S, 30)).toBe(300);
    expect(firstFrameAtOrAfter(10 * S + 1, 30)).toBe(301);
    for (const fps of [23.976, 29.97, 59.94]) {
      for (let t = 0; t < 2 * S; t += 12_345) {
        const i = firstFrameAtOrAfter(t, fps);
        expect(frameTimeUs(i, fps)).toBeGreaterThanOrEqual(t);
        if (i > 0) expect(frameTimeUs(i - 1, fps)).toBeLessThan(t);
      }
    }
  });

  it('サンプル位置', () => {
    expect(usToSample(1 * S)).toBe(48_000);
    expect(frameToSample(30, 30)).toBe(48_000);
    expect(frameToSample(1, 29.97)).toBe(1602);
  });
});

describe('clipFrameRanges', () => {
  it('トランジションなし: ca 0-10s, cb 10-18s, cc 18-24s', () => {
    const p = threeClips();
    const n = frameCount(projectDurationUs(p), 30);
    const r = clipFrameRanges(p, 30, n);
    expect(r.get('ca')).toEqual({ first: 0, end: 300 });
    expect(r.get('cb')).toEqual({ first: 300, end: 540 });
    expect(r.get('cc')).toEqual({ first: 540, end: 720 });
  });

  it('2 秒のトランジションで重なる', () => {
    const p = setTransition(threeClips(), 'ca', { type: 'crossfade', durationUs: 2 * S });
    const r = clipFrameRanges(p, 30, frameCount(projectDurationUs(p), 30));
    expect(r.get('ca')).toEqual({ first: 0, end: 300 });
    expect(r.get('cb')).toEqual({ first: 240, end: 480 });
  });
});

/** 各フレームの layers と、各クリップのソース時刻列が 1 対 1 で対応すること */
function checkConsistency(p: Project, fps: number) {
  const n = frameCount(projectDurationUs(p), fps);
  const ranges = clipFrameRanges(p, fps, n);
  const gens = new Map([...ranges].map(([id, r]) => [id, clipSourceTimes(p, id, fps, r)]));
  for (let i = 0; i < n; i++) {
    const plan = resolveFrame(p, frameTimeUs(i, fps));
    for (const l of plan.layers) {
      const g = gens.get(l.clipId);
      expect(g, `frame ${i} clip ${l.clipId}`).toBeDefined();
      const r = g!.next();
      expect(r.done).toBe(false);
      expect(r.value).toBe(l.srcUs);
    }
  }
  for (const g of gens.values()) expect(g.next().done).toBe(true);
}

describe('clipSourceTimes', () => {
  it('単独クリップ: 先頭からフレーム間隔で単調増加', () => {
    const p = threeClips();
    const r = clipFrameRanges(p, 30, 720).get('cb')!;
    const ts = [...clipSourceTimes(p, 'cb', 30, r)];
    expect(ts).toHaveLength(240);
    expect(ts[0]).toBe(0);
    expect(ts[1]).toBe(33_333);
    expect(ts[30]).toBe(1 * S);
    for (let k = 1; k < ts.length; k++) expect(ts[k]).toBeGreaterThan(ts[k - 1]);
  });

  it('2 倍速は 2 倍の間隔、0.25 倍速は同じ時刻にならず単調非減少', () => {
    let p = updateClip(threeClips(), 'ca', { speed: 2 });
    let r = clipFrameRanges(p, 30, frameCount(projectDurationUs(p), 30)).get('ca')!;
    let ts = [...clipSourceTimes(p, 'ca', 30, r)];
    expect(ts).toHaveLength(150);
    expect(ts[1]).toBe(66_666);
    p = updateClip(threeClips(), 'ca', { speed: 0.25 });
    r = clipFrameRanges(p, 30, frameCount(projectDurationUs(p), 30)).get('ca')!;
    ts = [...clipSourceTimes(p, 'ca', 30, r)];
    expect(ts).toHaveLength(1200);
    for (let k = 1; k < ts.length; k++) expect(ts[k]).toBeGreaterThanOrEqual(ts[k - 1]);
    expect(ts[ts.length - 1]).toBeLessThan(10 * S);
  });

  it('crossfade 中は 2 本とも出る', () => {
    const p = setTransition(threeClips(), 'ca', { type: 'crossfade', durationUs: 2 * S });
    const r = clipFrameRanges(p, 30, frameCount(projectDurationUs(p), 30));
    expect([...clipSourceTimes(p, 'ca', 30, r.get('ca')!)]).toHaveLength(300);
    expect([...clipSourceTimes(p, 'cb', 30, r.get('cb')!)]).toHaveLength(240);
  });

  it('dipToBlack では前半 A・後半 B だけ', () => {
    const p = setTransition(threeClips(), 'ca', { type: 'dipToBlack', durationUs: 2 * S });
    const r = clipFrameRanges(p, 30, frameCount(projectDurationUs(p), 30));
    // ca は t < 9s（p < 0.5）まで = 270 枚、cb は 9s から 16s まで = 210 枚
    expect([...clipSourceTimes(p, 'ca', 30, r.get('ca')!)]).toHaveLength(270);
    const cb = [...clipSourceTimes(p, 'cb', 30, r.get('cb')!)];
    expect(cb).toHaveLength(210);
    expect(cb[0]).toBe(1 * S);
  });

  it.each([
    ['crossfade', 30],
    ['dipToBlack', 29.97],
    ['wipe', 24],
    ['slide', 60],
  ] as const)('layers との対応（%s, %f fps）', (type, fps) => {
    let p = setTransition(threeClips(), 'ca', { type, durationUs: 2 * S });
    p = setTransition(p, 'cb', { type: 'crossfade', durationUs: 1 * S });
    p = updateClip(p, 'cb', { speed: 1.5 });
    checkConsistency(p, fps);
  });
});

describe('splitBlocks', () => {
  it('30 秒ごと、音声境界はフレーム境界に一致', () => {
    const b = splitBlocks(2000, 30);
    expect(b.map((x) => [x.frame0, x.frame1])).toEqual([[0, 900], [900, 1800], [1800, 2000]]);
    expect(b.map((x) => [x.sample0, x.sample1])).toEqual([[0, 1_440_000], [1_440_000, 2_880_000], [2_880_000, 3_200_000]]);
  });

  it('29.97fps でも隙間なく連続', () => {
    const b = splitBlocks(5000, 29.97, 30);
    for (let k = 1; k < b.length; k++) {
      expect(b[k].frame0).toBe(b[k - 1].frame1);
      expect(b[k].sample0).toBe(b[k - 1].sample1);
    }
    expect(b[b.length - 1].frame1).toBe(5000);
    expect(b[b.length - 1].sample1).toBe(frameToSample(5000, 29.97));
  });

  it('0 フレームなら空', () => {
    expect(splitBlocks(0, 30)).toEqual([]);
  });
});

describe('maxPacketCounts', () => {
  it('実際のパケット数より十分大きい', () => {
    const n = 1800; // 60s @30fps
    const c = maxPacketCounts(n, 30);
    expect(c.video).toBeGreaterThanOrEqual(n);
    // AAC: 1024 サンプル/パケット、Opus: 960 サンプル/パケット
    expect(c.audio).toBeGreaterThan(Math.ceil((60 * 48_000) / 960) * 1.5);
  });
});
