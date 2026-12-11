import { describe, expect, it } from 'vitest';
import {
  BLACK_MAX,
  FRAME_ROUTES,
  SAFE_FRAME_ROUTE,
  encodeRouteLabel,
  encodeRoutes,
  isBlack,
  platformLabel,
  resultLabel,
  withTimeout,
} from '../../src/export/diagnose';
import { lumaStats } from '../../src/media/drawable';

describe('lumaStats / isBlack', () => {
  it('真っ黒は黒、灰色は黒でない', () => {
    const black = new Uint8Array(4 * 100);
    const gray = new Uint8Array(4 * 100).fill(128);
    expect(isBlack(lumaStats(black))).toBe(true);
    const g = lumaStats(gray);
    expect(Math.round(g.mean)).toBe(128);
    expect(isBlack(g)).toBe(false);
  });
  it('ほぼ黒（最大値が閾値未満）は黒、一部でも明るければ黒でない', () => {
    const dark = new Uint8Array(4 * 100).fill(BLACK_MAX - 5);
    expect(isBlack(lumaStats(dark))).toBe(true);
    const spot = new Uint8Array(4 * 100);
    spot.set([200, 200, 200, 255], 40);
    expect(isBlack(lumaStats(spot))).toBe(false);
  });
  it('null は黒扱い', () => {
    expect(isBlack(null)).toBe(true);
  });
});

describe('確認の順番', () => {
  it('エンコードはいつもの方法 → 渡し方を変える → ソフトウェアの順', () => {
    const r = encodeRoutes(true);
    expect(r[0]).toEqual({ readback: true, accel: 'no-preference' });
    expect(r[1]).toEqual({ readback: false, accel: 'no-preference' });
    expect(r.slice(2).every((x) => x.accel === 'prefer-software')).toBe(true);
    expect(encodeRouteLabel(r[2])).toContain('ソフトウェア');
  });
  it('素材は標準が先、互換モードはソフトウェアデコード＋画素コピー', () => {
    expect(FRAME_ROUTES[0].method).toBe('timestamps');
    expect(SAFE_FRAME_ROUTE.cpuCopy).toBe(true);
    expect(SAFE_FRAME_ROUTE.decode).toBe('prefer-software');
  });
  it('結果の表示', () => {
    expect(resultLabel('ok')).toBe('OK');
    expect(resultLabel('black')).toBe('黒');
  });
});

describe('platformLabel', () => {
  it('Android と Chrome の版を出す', () => {
    const ua = 'Mozilla/5.0 (Linux; Android 17; SM-S938Q) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Mobile Safari/537.36';
    expect(platformLabel({ navigator: { userAgent: ua } })).toBe('Android 17 / Chrome/146');
  });
});

describe('withTimeout', () => {
  it('時間内なら結果を返し、超えたらエラー', async () => {
    await expect(withTimeout(Promise.resolve(1), 100, '確認')).resolves.toBe(1);
    await expect(withTimeout(new Promise(() => {}), 10, '確認')).rejects.toThrow('確認');
  });
});

import { timeSeconds } from '../../src/media/service';

describe('timeSeconds', () => {
  it('mediabunny と同じく iterator を yield* しても読める', async () => {
    let i = 0;
    const src = timeSeconds(async () => (i < 3 ? { done: false, value: i++ } : { done: true, value: undefined }));
    async function* viaYieldStar(s: AsyncIterable<number>) {
      yield* s[Symbol.asyncIterator]() as AsyncIterableIterator<number>;
    }
    const out: number[] = [];
    for await (const v of viaYieldStar(src)) out.push(v);
    expect(out).toEqual([0, 1, 2]);
  });
});
