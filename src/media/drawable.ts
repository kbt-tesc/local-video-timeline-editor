// VideoSample を Drawable として包む
import type { VideoSample } from 'mediabunny';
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
