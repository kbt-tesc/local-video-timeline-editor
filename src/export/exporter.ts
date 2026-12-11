// U4: 書き出し（docs/spec.md 6章、docs/mediabunny-notes.md 5章）。
import {
  AudioBufferSource,
  BufferTarget,
  VideoSampleSource,
  Mp4OutputFormat,
  Output,
  Quality,
  StreamTarget,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
  type IsobmffOutputFormatOptions,
  type OutputFormat,
  type Target,
  type VideoTrackMetadata,
} from 'mediabunny';
import { renderClipAudio } from '../audio/index';
import type {
  AudioCodecId,
  CodecSupport,
  Compositor,
  Ctx2D,
  Drawable,
  ExportOptions,
  ExportProgress,
  Exporter,
  MediaService,
  SaveTarget,
  VideoCodecId,
  VideoSource,
} from '../engine/interfaces';
import { resolveAudioGains, resolveFrame } from '../model/resolve';
import { projectDurationUs } from '../model/timeline';
import type { GainEnvelope, Project } from '../model/types';
import { PcmCursor, estimateEta, progressRatio, softLimitInPlace, PRE_FINALIZE } from './mix';
import { guardWritable } from './stream';
import { createFrameCapture, useReadback } from './frames';
import {
  SAMPLE_RATE,
  clipFrameRanges,
  clipSourceTimes,
  evenSize,
  frameCount,
  frameTimeUs,
  maxPacketCounts,
  splitBlocks,
  usToSample,
  type FrameRange,
} from './plan';

export const VIDEO_CODECS: { codec: VideoCodecId; label: string }[] = [
  { codec: 'avc', label: 'H.264（互換性重視）' },
  { codec: 'hevc', label: 'H.265（高圧縮）' },
  { codec: 'av1', label: 'AV1（最高圧縮・遅い）' },
  { codec: 'vp9', label: 'VP9' },
];
export const AUDIO_CODECS: AudioCodecId[] = ['aac', 'opus'];

/** コンテナごとに入れられるコーデック（mediabunny-notes 0章-6） */
export const CONTAINER_CODECS: Record<ExportOptions['container'], { video: VideoCodecId[]; audio: AudioCodecId[] }> = {
  mp4: { video: ['avc', 'hevc', 'av1', 'vp9'], audio: ['aac', 'opus'] },
  webm: { video: ['vp9', 'av1'], audio: ['opus'] },
};

export function videoQuality(q: ExportOptions['quality']): Quality {
  if (typeof q === 'object') return new Quality({ bitrate: Math.max(1, Math.round(q.videoBitrate)) });
  return new Quality(q); // 'high' | 'medium' | 'low'（QUALITY_HIGH 等と同じ。定数の方は deprecated）
}

export function audioBitrate(q: ExportOptions['quality']): number {
  if (typeof q === 'object') return 160_000;
  return q === 'high' ? 192_000 : q === 'medium' ? 128_000 : 96_000;
}

const PROGRESS_INTERVAL_MS = 100;
const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function abortError(): DOMException {
  return new DOMException('書き出しを中止しました', 'AbortError');
}

async function safeCanEncodeVideo(codec: VideoCodecId, width: number, height: number, frameRate?: number): Promise<boolean> {
  try {
    return await canEncodeVideo(codec, { width, height, ...(frameRate ? { frameRate } : {}) });
  } catch {
    return false;
  }
}

async function safeCanEncodeAudio(codec: AudioCodecId): Promise<boolean> {
  try {
    return await canEncodeAudio(codec, { numberOfChannels: 2, sampleRate: SAMPLE_RATE });
  } catch {
    return false;
  }
}

function createCanvas(
  w: number, h: number, readback = false,
): { canvas: OffscreenCanvas | HTMLCanvasElement; ctx: Ctx2D } {
  // 画素を毎フレーム読み出すときは、読み出しが速い（メモリ上の）キャンバスにする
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

interface ClipStream {
  source: VideoSource | null;
  it: AsyncIterator<Drawable | null> | null;
  range: FrameRange;
}

export function createExporter(deps: { media: MediaService; compositor: Compositor }): Exporter {
  const { media, compositor } = deps;

  async function support(width: number, height: number): Promise<CodecSupport> {
    const w = evenSize(width);
    const h = evenSize(height);
    const video = await Promise.all(
      VIDEO_CODECS.map(async (v) => ({ codec: v.codec, label: v.label, ok: await safeCanEncodeVideo(v.codec, w, h) })),
    );
    const audio = await Promise.all(AUDIO_CODECS.map(async (codec) => ({ codec, ok: await safeCanEncodeAudio(codec) })));
    return { video, audio };
  }

  async function run(
    p: Project,
    opts: ExportOptions,
    target: SaveTarget,
    signal: AbortSignal,
    onProgress: (pr: ExportProgress) => void,
  ): Promise<void> {
    if (signal.aborted) {
      await target.abort().catch(() => {});
      throw abortError();
    }

    const width = evenSize(opts.width);
    const height = evenSize(opts.height);
    const fps = opts.fps;
    const totalUs = projectDurationUs(p);
    const n = frameCount(totalUs, fps);

    // 後始末の対象
    const streams = new Map<string, ClipStream>();
    const cursors = new Map<string, PcmCursor>();
    let output: Output<OutputFormat, Target> | null = null;
    let guard: ReturnType<typeof guardWritable> | null = null;
    let cancelPromise: Promise<void> | null = null;
    const cancelOutput = (): Promise<void> => {
      if (!output || output.state === 'canceled' || output.state === 'finalized') return Promise.resolve();
      cancelPromise ??= output.cancel().catch(() => {});
      return cancelPromise;
    };
    const onAbort = () => void cancelOutput();
    signal.addEventListener('abort', onAbort, { once: true });

    const closeStream = async (id: string) => {
      const st = streams.get(id);
      if (!st) return;
      streams.delete(id);
      try {
        await st.it?.return?.();
      } catch {
        /* noop */
      }
      try {
        st.source?.close();
      } catch {
        /* noop */
      }
    };
    const releaseAll = async () => {
      await Promise.all([...streams.keys()].map(closeStream));
      await Promise.all([...cursors.values()].map((c) => c.close()));
      cursors.clear();
    };

    try {
      if (!(fps > 0) || !Number.isFinite(fps)) throw new Error(`fps が不正です: ${fps}`);
      if (n <= 0) throw new Error('書き出すクリップがありません');

      // ---- コーデック確認 ----
      const allowed = CONTAINER_CODECS[opts.container];
      if (!allowed.video.includes(opts.videoCodec)) {
        throw new Error(`${opts.container.toUpperCase()} には ${opts.videoCodec} を入れられません（${allowed.video.join(' / ')} のみ）`);
      }
      if (!(await safeCanEncodeVideo(opts.videoCodec, width, height, fps))) {
        throw new Error(`この環境では ${opts.videoCodec} を ${width}×${height} でエンコードできません`);
      }
      const envelopes: GainEnvelope[] = opts.audioCodec === null ? [] : resolveAudioGains(p);
      let audioCodec: AudioCodecId | null = envelopes.length > 0 ? opts.audioCodec : null;
      if (audioCodec) {
        const candidates = [audioCodec, ...AUDIO_CODECS.filter((c) => c !== audioCodec)].filter((c) =>
          allowed.audio.includes(c),
        );
        let chosen: AudioCodecId | null = null;
        for (const c of candidates) {
          if (await safeCanEncodeAudio(c)) {
            chosen = c; // AAC が使えなければ Opus（spec 6章）
            break;
          }
        }
        if (!chosen) throw new Error('この環境では音声（AAC / Opus）をエンコードできません');
        audioCodec = chosen;
      }
      const hasAudio = audioCodec !== null;

      // ---- Output ----
      const isStream = target.kind === 'stream';
      let bufferTarget: BufferTarget | null = null;
      let mbTarget: Target;
      if (isStream) {
        if (!target.writable) throw new Error('保存先（WritableStream）がありません');
        guard = guardWritable(target.writable);
        mbTarget = new StreamTarget(guard.writable, { chunked: true });
      } else {
        bufferTarget = new BufferTarget();
        mbTarget = bufferTarget;
      }
      const counts = maxPacketCounts(n, fps);
      const useReserve = isStream && opts.container === 'mp4';
      let format: OutputFormat;
      if (opts.container === 'webm') {
        format = new WebMOutputFormat();
      } else {
        const fmtOpts: IsobmffOutputFormatOptions = { fastStart: isStream ? 'reserve' : 'in-memory' };
        format = new Mp4OutputFormat(fmtOpts);
      }
      output = new Output({ format, target: mbTarget });

      const readback = useReadback();
      const { canvas, ctx } = createCanvas(width, height, readback);
      const frameCapture = createFrameCapture(canvas, ctx, width, height, readback);
      const canvasSource = new VideoSampleSource({
        codec: opts.videoCodec,
        quality: videoQuality(opts.quality),
        keyFrameInterval: 2,
      });
      const videoMeta: VideoTrackMetadata = { frameRate: fps };
      if (useReserve) videoMeta.maximumPacketCount = counts.video;
      output.addVideoTrack(canvasSource, videoMeta);

      let audioSource: AudioBufferSource | null = null;
      if (audioCodec) {
        audioSource = new AudioBufferSource({
          codec: audioCodec,
          quality: new Quality({ bitrate: audioBitrate(opts.quality) }),
        });
        output.addAudioTrack(audioSource, useReserve ? { maximumPacketCount: counts.audio } : {});
      }

      if (signal.aborted) throw abortError();
      await output.start();

      // ---- ループ ----
      const ranges = clipFrameRanges(p, fps, n);
      const clipsById = new Map(p.mainTrack.clips.map((c) => [c.id, c]));
      const blocks = splitBlocks(n, fps);
      const totalSamples = blocks.length ? blocks[blocks.length - 1].sample1 : 0;
      const envRanges = envelopes.map((env) => ({
        env,
        s0: usToSample(env.startUs),
        s1: usToSample(env.startUs + env.durUs),
      }));

      const t0 = now();
      let lastReport = -Infinity;
      let framesDone = 0;
      let samplesDone = 0;
      const report = (phase: ExportProgress['phase'], force = false) => {
        const tNow = now();
        if (!force && tNow - lastReport < PROGRESS_INTERVAL_MS) return;
        lastReport = tNow;
        const ratio = phase === 'finalize'
          ? PRE_FINALIZE
          : progressRatio(framesDone, n, totalSamples ? samplesDone / totalSamples : 1, hasAudio);
        try {
          onProgress({ ratio, phase, etaSec: estimateEta((tNow - t0) / 1000, ratio) });
        } catch {
          /* UI 側の例外で書き出しを止めない */
        }
      };
      report(hasAudio ? 'audio' : 'video', true);

      const openStream = (clipId: string): ClipStream | null => {
        const range = ranges.get(clipId);
        const clip = clipsById.get(clipId);
        if (!range || !clip) return null;
        const source = media.openVideo(clip.assetId);
        const it = source ? source.framesAt(clipSourceTimes(p, clipId, fps, range))[Symbol.asyncIterator]() : null;
        const st: ClipStream = { source, it, range };
        streams.set(clipId, st);
        return st;
      };

      for (const b of blocks) {
        // 音声 1 ブロック → 映像 1 ブロック（muxer の待ち行列を小さく保つ）
        if (audioSource) {
          const len = b.sample1 - b.sample0;
          if (len > 0) {
            const L = new Float32Array(len);
            const R = new Float32Array(len);
            for (const { env, s0, s1 } of envRanges) {
              if (signal.aborted) throw abortError();
              if (s1 <= b.sample0 || s0 >= b.sample1) continue;
              let cur = cursors.get(env.clipId);
              if (!cur) {
                const src = media.openAudio(env.assetId);
                if (!src) continue;
                const it = renderClipAudio(env, src, env.startUs, env.startUs + env.durUs)[Symbol.asyncIterator]();
                cur = new PcmCursor(it);
                cursors.set(env.clipId, cur);
              }
              await cur.mixInto(L, R, b.sample0);
              if (s1 <= b.sample1) {
                await cur.close();
                cursors.delete(env.clipId);
              }
            }
            softLimitInPlace(L);
            softLimitInPlace(R);
            const ab = new AudioBuffer({ length: len, numberOfChannels: 2, sampleRate: SAMPLE_RATE });
            ab.copyToChannel(L, 0);
            ab.copyToChannel(R, 1);
            if (signal.aborted) throw abortError();
            await audioSource.add(ab);
            samplesDone = b.sample1;
            report('audio');
          }
        }

        for (let i = b.frame0; i < b.frame1; i++) {
          if (signal.aborted) throw abortError();
          // 区間を抜けたクリップの iterator を解放
          for (const [id, st] of streams) if (i >= st.range.end) await closeStream(id);

          const plan = resolveFrame(p, frameTimeUs(i, fps));
          const frames = new Map<string, Drawable | null>();
          try {
            for (const layer of plan.layers) {
              const st = streams.get(layer.clipId) ?? openStream(layer.clipId);
              let d: Drawable | null = null;
              if (st?.it) {
                const r = await st.it.next();
                d = r.done ? null : r.value;
              }
              frames.set(layer.clipId, d);
            }
            if (signal.aborted) throw abortError();
            compositor.render(ctx, plan, frames, { w: width, h: height }, 'export');
            // フレームは描いた時点の絵を写し取るので、エンコードを待つ前に Drawable を閉じてよい
            const sample = frameCapture.capture(i / fps, 1 / fps);
            for (const d of frames.values()) d?.close();
            frames.clear();
            try {
              await canvasSource.add(sample);
            } finally {
              sample.close();
            }
          } finally {
            for (const d of frames.values()) d?.close();
          }
          framesDone = i + 1;
          report('video');
        }
      }

      await releaseAll();
      if (signal.aborted) throw abortError();
      report('finalize', true);
      guard?.commit();
      await output.finalize();

      if (bufferTarget) {
        const buf = bufferTarget.buffer;
        if (!buf) throw new Error('書き出し結果が空です');
        (globalThis as any).__lastExport = new Uint8Array(buf);
        await target.finish(buf);
      } else {
        await target.finish(null);
      }
      try {
        onProgress({ ratio: 1, phase: 'finalize', etaSec: 0 });
      } catch {
        /* noop */
      }
    } catch (e) {
      await releaseAll();
      guard?.uncommit(); // finalize 途中の失敗でも途中のファイルを確定させない
      await cancelOutput();
      guard?.release(); // start 前に失敗した場合も SaveTarget が自分で abort できるように
      await target.abort().catch(() => {});
      if (signal.aborted) throw abortError();
      throw e;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  return { support, run };
}
