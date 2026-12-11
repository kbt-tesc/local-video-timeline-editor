// 書き出しで、描いたキャンバスをエンコーダーに渡すフレームにする。
//
// Android の Chrome では、キャンバス（GPU 上にある）からそのまま作った VideoFrame を
// ハードウェアエンコーダーに渡すと、映像が真っ黒になることがある。
// そこで Android では、キャンバスの画素を読み出して I420（YUV 4:2:0）に変換し、
// メモリ上のデータからフレームを作って渡す（遅くなるが確実）。
import { VideoSample } from 'mediabunny';
import type { Ctx2D } from '../engine/interfaces';

type G = Record<string, any>;

/** Android の端末か（ユーザーエージェントで判定） */
export function isAndroid(g: G = globalThis): boolean {
  try {
    const nav = g.navigator;
    if (!nav) return false;
    const plat = nav.userAgentData?.platform;
    if (typeof plat === 'string' && /android/i.test(plat)) return true;
    return /Android/i.test(String(nav.userAgent ?? ''));
  } catch {
    return false;
  }
}

/**
 * キャンバスの画素から作るか。テストや問題の切り分け用に、
 * globalThis.__exportReadback = true / false で強制できる。
 */
export function useReadback(g: G = globalThis): boolean {
  const force = g.__exportReadback;
  if (force === true || force === false) return force;
  return isAndroid(g);
}

function clamp8(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * RGBA（不透明前提）を I420（BT.709・リミテッドレンジ）に変換する。
 * w, h は偶数であること。out は w*h*3/2 バイト以上。色差は 2×2 の平均。
 */
export function rgbaToI420(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, out: Uint8Array): Uint8Array {
  const ySize = w * h;
  const cw = w >> 1;
  const ch = h >> 1;
  const uOff = ySize;
  const vOff = ySize + cw * ch;
  for (let y = 0; y < h; y++) {
    let si = y * w * 4;
    let yi = y * w;
    for (let x = 0; x < w; x++, si += 4, yi++) {
      const r = rgba[si];
      const g = rgba[si + 1];
      const b = rgba[si + 2];
      out[yi] = clamp8(16 + 0.1826 * r + 0.6142 * g + 0.062 * b);
    }
  }
  for (let cy = 0; cy < ch; cy++) {
    const row0 = cy * 2 * w * 4;
    const row1 = row0 + w * 4;
    for (let cx = 0; cx < cw; cx++) {
      const a = row0 + cx * 8;
      const c = row1 + cx * 8;
      const r = (rgba[a] + rgba[a + 4] + rgba[c] + rgba[c + 4]) / 4;
      const g = (rgba[a + 1] + rgba[a + 5] + rgba[c + 1] + rgba[c + 5]) / 4;
      const b = (rgba[a + 2] + rgba[a + 6] + rgba[c + 2] + rgba[c + 6]) / 4;
      const i = cy * cw + cx;
      out[uOff + i] = clamp8(128 - 0.1006 * r - 0.3386 * g + 0.4392 * b);
      out[vOff + i] = clamp8(128 + 0.4392 * r - 0.3989 * g - 0.0403 * b);
    }
  }
  return out;
}

export interface FrameCapture {
  /** いまのキャンバスの絵を、時刻 t 秒・長さ d 秒のフレームにする。使い終わったら close する */
  capture(t: number, d: number): VideoSample;
  readback: boolean;
}

export function createFrameCapture(
  canvas: OffscreenCanvas | HTMLCanvasElement, ctx: Ctx2D, w: number, h: number, readback: boolean,
): FrameCapture {
  if (!readback) {
    return { readback, capture: (t, d) => new VideoSample(canvas, { timestamp: t, duration: d }) };
  }
  return {
    readback,
    capture(t, d) {
      const img = ctx.getImageData(0, 0, w, h);
      // フレームごとに新しいバッファ（エンコーダーが読み終わる前に上書きしないため）
      const buf = rgbaToI420(img.data, w, h, new Uint8Array((w * h * 3) / 2));
      return new VideoSample(buf, {
        format: 'I420',
        codedWidth: w,
        codedHeight: h,
        timestamp: t,
        duration: d,
        colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false },
      });
    },
  };
}
