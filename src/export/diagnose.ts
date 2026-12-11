// 書き出し前の確認。端末によって書き出した映像が真っ黒になる問題を避けるため、
// 実際に少しだけ処理してみて、映像が残る方法を選ぶ。
//
// 1. エンコードの確認: 模様を描いたキャンバスを数コマだけエンコードし、
//    できたファイルをデコードし直して明るさを測る（キャンバスの渡し方 × エンコーダーの指定）。
// 2. 素材の確認: 最初の動画クリップの 1 コマを、取り出し方を変えて書き出し用キャンバスに描き、明るさを測る。
import {
  ALL_FORMATS,
  BufferSource,
  BufferTarget,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  VideoSampleSink,
  VideoSampleSource,
  WebMOutputFormat,
} from 'mediabunny';
import type { Ctx2D, FramesAtOptions, VideoCodecId } from '../engine/interfaces';
import { lumaStats, measureSample } from '../media/drawable';
import { createFrameCapture } from './frames';

export type EncodeAccel = 'no-preference' | 'prefer-software';
export type CheckResult = 'ok' | 'black' | 'error' | 'skipped';

export interface EncodeRoute {
  readback: boolean;
  accel: EncodeAccel;
}

export interface FrameRoute extends Pick<FramesAtOptions, 'method' | 'decode' | 'cpuCopy'> {
  label: string;
}

/** 素材フレームの取り出し方の候補（上から順に試す） */
export const FRAME_ROUTES: FrameRoute[] = [
  { label: '標準', method: 'timestamps', decode: 'no-preference', cpuCopy: false },
  { label: '順にデコード', method: 'sequential', decode: 'no-preference', cpuCopy: false },
  { label: '順にデコード＋画素コピー', method: 'sequential', decode: 'no-preference', cpuCopy: true },
  { label: 'ソフトウェアデコード＋画素コピー', method: 'sequential', decode: 'prefer-software', cpuCopy: true },
];
/** 互換モードで使う取り出し方 */
export const SAFE_FRAME_ROUTE = FRAME_ROUTES[3];

/** 黒とみなす明るさ（最大値がこれ未満） */
export const BLACK_MAX = 24;

export function isBlack(s: { max: number } | null): boolean {
  return !s || s.max < BLACK_MAX;
}

export function encodeRouteLabel(r: EncodeRoute): string {
  return `${r.readback ? '画素読み出し' : 'キャンバス直接'}・${r.accel === 'prefer-software' ? 'ソフトウェアエンコード' : 'エンコーダー自動'}`;
}

/** エンコードの確認で試す順 */
export function encodeRoutes(defaultReadback: boolean): EncodeRoute[] {
  return [
    { readback: defaultReadback, accel: 'no-preference' },
    { readback: !defaultReadback, accel: 'no-preference' },
    { readback: true, accel: 'prefer-software' },
    { readback: false, accel: 'prefer-software' },
  ];
}

export async function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new Error(`${what}が ${Math.round(ms / 1000)} 秒以内に終わりませんでした`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function makeCanvas(w: number, h: number, readback: boolean): { canvas: OffscreenCanvas | HTMLCanvasElement; ctx: Ctx2D } {
  const opts: CanvasRenderingContext2DSettings = { alpha: false, willReadFrequently: readback };
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', opts);
    if (ctx) return { canvas, ctx };
  }
  if (typeof document === 'undefined') throw new Error('Canvas を作れません（OffscreenCanvas も document もありません）');
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', opts);
  if (!ctx) throw new Error('Canvas 2D を取得できません');
  return { canvas, ctx };
}

/** キャンバスの明るさ。getImageData で間引いて測る */
export function measureCanvas(ctx: Ctx2D, w: number, h: number): { mean: number; max: number } {
  const img = ctx.getImageData(0, 0, w, h);
  return lumaStats(img.data, Math.max(1, Math.floor((w * h) / 20000)));
}

/** 確認用の模様（明るい灰色の地に色の帯） */
export function drawPattern(ctx: Ctx2D, w: number, h: number, i: number): void {
  ctx.fillStyle = '#a0a0a0';
  ctx.fillRect(0, 0, w, h);
  const colors = ['#ff3030', '#30ff30', '#3030ff', '#ffffff'];
  const bw = Math.max(2, Math.floor(w / 8));
  colors.forEach((c, k) => {
    ctx.fillStyle = c;
    ctx.fillRect(((k * 2 + i) % 8) * bw, 0, bw, h);
  });
}

/**
 * 模様を数コマだけエンコードし、デコードし直して明るさを返す。
 * 映像が残れば ok、真っ黒なら black。
 */
export async function encodeRoundTrip(
  codec: VideoCodecId, w: number, h: number, fps: number, route: EncodeRoute,
): Promise<{ result: CheckResult; luma: number | null; detail?: string }> {
  let input: Input | null = null;
  try {
    const { canvas, ctx } = makeCanvas(w, h, route.readback);
    const cap = createFrameCapture(canvas, ctx, w, h, route.readback);
    const target = new BufferTarget();
    const format = codec === 'vp9' ? new WebMOutputFormat() : new Mp4OutputFormat();
    const out = new Output({ format, target });
    const src = new VideoSampleSource({
      codec,
      quality: new Quality('medium'),
      keyFrameInterval: 1,
      ...(route.accel !== 'no-preference' ? { hardwareAcceleration: route.accel } : {}),
    });
    out.addVideoTrack(src, { frameRate: fps });
    await out.start();
    const frames = 4;
    for (let i = 0; i < frames; i++) {
      drawPattern(ctx, w, h, i);
      const s = cap.capture(i / fps, 1 / fps);
      try {
        await src.add(s);
      } finally {
        s.close();
      }
    }
    await out.finalize();
    const buf = target.buffer;
    if (!buf || buf.byteLength === 0) return { result: 'error', luma: null, detail: '出力が空' };
    input = new Input({ source: new BufferSource(buf), formats: ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track) return { result: 'error', luma: null, detail: '映像トラックなし' };
    const sink = new VideoSampleSink(track);
    const first = await track.getFirstTimestamp();
    const s = await sink.getSample(first + 1.5 / fps);
    if (!s) return { result: 'error', luma: null, detail: 'デコード結果なし' };
    try {
      const st = await measureSample(s);
      return { result: isBlack(st) ? 'black' : 'ok', luma: Math.round(st.mean) };
    } finally {
      s.close();
    }
  } catch (e) {
    return { result: 'error', luma: null, detail: e instanceof Error ? e.message : String(e) };
  } finally {
    try {
      input?.dispose();
    } catch {
      /* ignore */
    }
  }
}

/** 診断用の短い端末情報 */
export function platformLabel(g: Record<string, any> = globalThis): string {
  try {
    const ua = String(g.navigator?.userAgent ?? '');
    const android = /Android\s[\d.]+/.exec(ua)?.[0];
    const chrome = /Chrome\/\d+/.exec(ua)?.[0];
    const os = android ?? (/Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '不明');
    return [os, chrome].filter(Boolean).join(' / ') || '不明';
  } catch {
    return '不明';
  }
}

export function resultLabel(r: CheckResult): string {
  return r === 'ok' ? 'OK' : r === 'black' ? '黒' : r === 'error' ? '失敗' : '省略';
}
