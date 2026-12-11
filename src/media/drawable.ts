// VideoSample を Drawable として包む
import { VideoSample } from 'mediabunny';
import type { Ctx2D, Drawable } from '../engine/interfaces';
import type { Us } from '../model/types';

export class SampleDrawable implements Drawable {
  readonly width: number;
  readonly height: number;
  readonly timestampUs: Us;
  /** フレームの長さ（µs）。不明なら 0 */
  readonly durationUs: Us;
  private sample: VideoSample | null;

  constructor(sample: VideoSample) {
    this.sample = sample;
    // displayWidth/Height は回転メタデータ適用後
    this.width = sample.displayWidth;
    this.height = sample.displayHeight;
    this.timestampUs = Math.round(sample.timestamp * 1e6);
    this.durationUs = Math.max(0, Math.round((sample.duration || 0) * 1e6));
  }

  get closed(): boolean {
    return this.sample === null;
  }

  draw(ctx: Ctx2D, dx: number, dy: number, dw: number, dh: number): void {
    const s = this.sample;
    if (!s) return;
    try {
      // draw は回転・反転メタデータを自動適用。dw/dh は表示（回転後）基準
      s.draw(ctx, dx, dy, dw, dh);
    } catch (e) {
      console.warn('[media] フレームの描画に失敗しました', e);
    }
  }

  close(): void {
    const s = this.sample;
    this.sample = null;
    if (s) {
      try {
        s.close();
      } catch {
        /* 既に閉じている */
      }
    }
  }
}

/**
 * デコードしたフレームを、メモリ上の画素（RGBA）にしてからキャンバスに描き直したフレームにする。
 * 端末によっては、デコーダーが出したフレームを書き出し用キャンバスに直接描くと真っ黒になるため、
 * 画素を一度 CPU 側に取り出してから描く（遅いが確実）。元の sample は閉じる。
 */
export async function toCpuSample(sample: VideoSample): Promise<VideoSample> {
  try {
    const vr = sample.visibleRect;
    const w = Math.max(1, Math.round(vr.width));
    const h = Math.max(1, Math.round(vr.height));
    const buf = new Uint8ClampedArray(w * h * 4);
    await sample.copyTo(buf, { format: 'RGBA', colorSpace: 'srgb' } as VideoFrameCopyToOptions);
    const img = new ImageData(buf, w, h);
    let canvas: OffscreenCanvas | HTMLCanvasElement;
    if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(w, h);
    else {
      canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d') as Ctx2D | null;
    if (!ctx) throw new Error('Canvas 2D を取得できません');
    ctx.putImageData(img, 0, 0);
    return new VideoSample(canvas, {
      timestamp: sample.timestamp,
      duration: sample.duration,
      rotation: sample.rotation,
      flip: sample.flip,
      displayWidth: sample.displayWidth,
      displayHeight: sample.displayHeight,
    });
  } finally {
    sample.close();
  }
}

/** RGBA の明るさ（0〜255）。step ごとに間引いて見る */
export function lumaStats(rgba: ArrayLike<number>, step = 1): { mean: number; max: number } {
  let sum = 0;
  let max = 0;
  let n = 0;
  const stride = 4 * Math.max(1, Math.floor(step));
  for (let i = 0; i + 2 < rgba.length; i += stride) {
    const y = 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
    sum += y;
    if (y > max) max = y;
    n++;
  }
  return { mean: n ? sum / n : 0, max };
}

/** フレームの明るさをメモリ上の画素で測る（キャンバスを通さない） */
export async function measureSample(sample: VideoSample): Promise<{ mean: number; max: number }> {
  const vr = sample.visibleRect;
  const w = Math.max(1, Math.round(vr.width));
  const h = Math.max(1, Math.round(vr.height));
  const buf = new Uint8Array(w * h * 4);
  await sample.copyTo(buf, { format: 'RGBA', colorSpace: 'srgb' } as VideoFrameCopyToOptions);
  return lumaStats(buf, Math.max(1, Math.floor((w * h) / 20000)));
}
