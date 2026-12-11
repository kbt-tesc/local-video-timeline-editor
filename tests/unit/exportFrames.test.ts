import { describe, expect, it } from 'vitest';
import { isAndroid, rgbaToI420, useReadback } from '../../src/export/frames';

function solid(w: number, h: number, r: number, g: number, b: number): Uint8ClampedArray {
  const a = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) a.set([r, g, b, 255], i * 4);
  return a;
}

function i420(rgba: Uint8ClampedArray, w: number, h: number) {
  const out = rgbaToI420(rgba, w, h, new Uint8Array((w * h * 3) / 2));
  const ySize = w * h;
  const cSize = (w / 2) * (h / 2);
  return { y: out.subarray(0, ySize), u: out.subarray(ySize, ySize + cSize), v: out.subarray(ySize + cSize) };
}

describe('RGBA → I420 変換（Android の書き出し用）', () => {
  it('白・黒・灰色はリミテッドレンジの値になり、色差は 128', () => {
    const white = i420(solid(4, 2, 255, 255, 255), 4, 2);
    expect([...white.y]).toEqual(Array(8).fill(235));
    expect([...white.u]).toEqual([128, 128]);
    expect([...white.v]).toEqual([128, 128]);
    const black = i420(solid(4, 2, 0, 0, 0), 4, 2);
    expect([...black.y]).toEqual(Array(8).fill(16));
    const gray = i420(solid(2, 2, 128, 128, 128), 2, 2);
    expect(gray.y[0]).toBe(126);
    expect(gray.u[0]).toBe(128);
  });
  it('赤は輝度が低く、V が大きい（BT.709）', () => {
    const red = i420(solid(2, 2, 255, 0, 0), 2, 2);
    expect(red.y[0]).toBe(63);
    expect(red.u[0]).toBe(102);
    expect(red.v[0]).toBe(240);
  });
  it('色差は 2×2 の平均', () => {
    const a = solid(2, 2, 0, 0, 0);
    a.set([255, 255, 255, 255], 0); // 左上だけ白
    const r = i420(a, 2, 2);
    expect([...r.y]).toEqual([235, 16, 16, 16]);
    expect(r.u[0]).toBe(128);
  });
});

describe('Android の判定', () => {
  it('ユーザーエージェントに Android があれば Android', () => {
    expect(isAndroid({ navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/143.0' } })).toBe(true);
    expect(isAndroid({ navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0' } })).toBe(false);
    expect(isAndroid({ navigator: { userAgentData: { platform: 'Android' }, userAgent: '' } })).toBe(true);
    expect(isAndroid({})).toBe(false);
  });
  it('画素の読み出しは Android で使い、__exportReadback で切り替えられる', () => {
    const android = { navigator: { userAgent: 'Android' } };
    const pc = { navigator: { userAgent: 'Windows' } };
    expect(useReadback(android)).toBe(true);
    expect(useReadback(pc)).toBe(false);
    expect(useReadback({ ...pc, __exportReadback: true })).toBe(true);
    expect(useReadback({ ...android, __exportReadback: false })).toBe(false);
  });
});
