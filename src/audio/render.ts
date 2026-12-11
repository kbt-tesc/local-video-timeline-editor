// クリップ 1 本分の音声レンダリング（プレビューと書き出しで共通）。
// タイムライン区間 → ソース区間に変換して AudioSource.pcm で読み、
// preservePitch なら WSOLA、そうでなければ再サンプリングで変速し、最後に GainEnvelope を掛ける。
//
// 出力はタイムライン時刻 [max(fromUs, start), min(toUs, end)) をちょうど round(長さ × 48kHz) サンプル。
// 読み込みが失敗した部分は無音で埋める（console.warn だけ出して止めない）。
//
// 連続性について: 1 回の呼び出しの中ではチャンク境界に不連続はない。区間を分けて何度も呼ぶと、
// WSOLA の切り出し位置の履歴が呼び出しごとに独立するので境界でわずかにずれうる。
// 連続再生・書き出しでは、クリップごとに 1 回呼んで逐次取り出すこと。
import type { AudioSource, ClipAudioRenderer, TimeStretcher, TimelinePcm } from '../engine/interfaces';
import type { GainEnvelope, GainPoint, Us } from '../model/types';
import { FloatFifo } from './fifo';
import { createResampler } from './resample';
import { PassThroughStretcher, SPEED_LIMITS, STRETCH_SAMPLE_RATE, WSOLA_PARAMS, WsolaStretcher } from './wsola';

const SR = STRETCH_SAMPLE_RATE;
/** 1 回に yield するサンプル数の目安（約 100ms） */
export const RENDER_BLOCK = 4800;
/** 途中開始時、WSOLA を定常状態にするため前から読む量（出力サンプル数換算） */
const STRETCH_PREROLL_OUT = 2 * WSOLA_PARAMS.frame;

const usToSamples = (us: number): number => Math.round((us * SR) / 1e6);
const samplesToUs = (n: number): number => (n * 1e6) / SR;

export function createTimeStretcher(speed: number): TimeStretcher {
  if (!Number.isFinite(speed) || Math.abs(speed - 1) < 1e-9) return new PassThroughStretcher();
  return new WsolaStretcher(speed);
}

/**
 * points を線形補間したゲインを掛ける（その場で書き換え）。
 * サンプル k の時刻は t0Us + k·dtUs。範囲外のゲインは 0（gainAtTime と同じ）。
 */
export function applyGainPoints(
  points: GainPoint[],
  t0Us: number,
  dtUs: number,
  l: Float32Array,
  r: Float32Array,
): void {
  const n = Math.min(l.length, r.length);
  if (points.length === 0) {
    l.fill(0, 0, n);
    r.fill(0, 0, n);
    return;
  }
  const first = points[0].tUs;
  const last = points[points.length - 1].tUs;
  let seg = 1;
  for (let k = 0; k < n; k++) {
    const t = t0Us + k * dtUs;
    let g: number;
    if (t < first || t > last) g = 0;
    else {
      while (seg < points.length - 1 && t > points[seg].tUs) seg++;
      const a = points[seg - 1] ?? points[0];
      const b = points[Math.min(seg, points.length - 1)];
      g = b.tUs === a.tUs ? b.gain : a.gain + ((b.gain - a.gain) * (t - a.tUs)) / (b.tUs - a.tUs);
    }
    l[k] *= g;
    r[k] *= g;
  }
}

function clampSpeed(s: number): number {
  if (!Number.isFinite(s) || s <= 0) return 1;
  return Math.min(SPEED_LIMITS.max, Math.max(SPEED_LIMITS.min, s));
}

export const renderClipAudio: ClipAudioRenderer = function (
  env: GainEnvelope,
  source: AudioSource,
  fromUs: Us,
  toUs: Us,
): AsyncIterable<TimelinePcm> {
  return renderClipAudioGen(env, source, fromUs, toUs);
};

async function* renderClipAudioGen(
  env: GainEnvelope,
  source: AudioSource,
  fromUs: Us,
  toUs: Us,
): AsyncGenerator<TimelinePcm> {
  const clipEnd = env.startUs + env.durUs;
  const a = Math.max(fromUs, env.startUs);
  const b = Math.min(toUs, clipEnd);
  const nOut = usToSamples(b - a);
  if (!(b > a) || nOut <= 0) return;

  const speed = clampSpeed(env.speed);
  const isUnity = Math.abs(speed - 1) < 1e-9;
  const stretch = env.preservePitch !== false && !isUnity;
  const proc: TimeStretcher = isUnity
    ? new PassThroughStretcher()
    : stretch
      ? new WsolaStretcher(speed)
      : createResampler(speed, 'cubic');

  const srcAt = (t: number): number => env.srcInUs + (t - env.startUs) * speed;
  const srcFrom = srcAt(a);
  const srcTo = srcAt(b);
  const srcFloor = Math.max(0, env.srcInUs);

  // 前後の余白（ソース µs）
  let preUs = 0;
  let postUs: number;
  if (stretch) {
    preUs = Math.max(0, Math.min(srcFrom - srcFloor, samplesToUs(STRETCH_PREROLL_OUT * speed)));
    const p = WSOLA_PARAMS;
    postUs = samplesToUs(p.tolerance + p.frame + p.hop * speed + p.hop);
  } else {
    postUs = samplesToUs(4 * speed + 4);
  }
  const readFrom = Math.max(0, Math.round(srcFrom - preUs));
  const readTo = Math.max(readFrom, Math.round(Math.min(Math.max(env.srcOutUs, srcTo), srcTo + postUs)));
  // 先頭で捨てる出力サンプル数（出力 j ⇔ 入力 j·speed）
  let skip = Math.max(0, Math.round(((srcFrom - readFrom) * SR) / 1e6 / (isUnity ? 1 : speed)));

  const pendL = new FloatFifo(RENDER_BLOCK * 2);
  const pendR = new FloatFifo(RENDER_BLOCK * 2);
  let emitted = 0;
  const dtUs = 1e6 / SR;

  const accept = (l: Float32Array, r: Float32Array): void => {
    let n = Math.min(l.length, r.length);
    let o = 0;
    if (skip > 0) {
      const k = Math.min(skip, n);
      skip -= k;
      o = k;
    }
    const room = nOut - emitted - pendL.length;
    n = Math.min(n - o, Math.max(0, room));
    if (n <= 0) return;
    pendL.push(l.subarray(o, o + n));
    pendR.push(r.subarray(o, o + n));
  };

  const makeChunk = (n: number): TimelinePcm => {
    const l = pendL.take(n);
    const r = pendR.take(n);
    const t0 = a + emitted * dtUs;
    applyGainPoints(env.points, t0, dtUs, l, r);
    const chunk: TimelinePcm = { tUs: a + Math.round(emitted * dtUs), channels: [l, r] };
    emitted += l.length;
    return chunk;
  };

  let failed = false;
  try {
    for await (const pc of source.pcm(readFrom, readTo)) {
      proc.push(pc.channels[0], pc.channels[1]);
      const [l, r] = proc.pull();
      accept(l, r);
      while (pendL.length >= RENDER_BLOCK) yield makeChunk(RENDER_BLOCK);
      if (emitted + pendL.length >= nOut) break;
    }
  } catch (e) {
    failed = true;
    console.warn('[audio] 音声の読み込みに失敗しました。無音で続けます', env.assetId, e);
  }

  if (!failed && emitted + pendL.length < nOut) {
    try {
      const [l, r] = proc.flush();
      accept(l, r);
    } catch (e) {
      console.warn('[audio] 変速処理に失敗しました', e);
    }
  }
  // 足りない分は無音
  const missing = nOut - emitted - pendL.length;
  if (missing > 0) {
    pendL.pushZeros(missing);
    pendR.pushZeros(missing);
  }
  while (pendL.length > 0) yield makeChunk(Math.min(RENDER_BLOCK, pendL.length));
}
