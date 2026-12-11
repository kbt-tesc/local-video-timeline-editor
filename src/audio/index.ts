// 音声処理の入口（変速・ピッチ保持・クリップ音声レンダリング）
import type { ClipAudioRenderer, TimeStretcherFactory } from '../engine/interfaces';
import { createTimeStretcher as makeStretcher, renderClipAudio as render } from './render';

/** speed 倍速（0.25〜4）、ピッチ保持（WSOLA）。speed===1 は素通し */
export const createTimeStretcher: TimeStretcherFactory = makeStretcher;
/** クリップ 1 本分の音声（変速・ピッチ保持・ゲイン適用済み）をタイムライン時刻で返す */
export const renderClipAudio: ClipAudioRenderer = render;

export { applyGainPoints, RENDER_BLOCK } from './render';
export { createResampler, cubic, resampleArray, StreamResampler, type InterpolationMode } from './resample';
export { PassThroughStretcher, SPEED_LIMITS, STRETCH_SAMPLE_RATE, WSOLA_PARAMS, WsolaStretcher } from './wsola';
export { FloatFifo, concatFloat } from './fifo';
