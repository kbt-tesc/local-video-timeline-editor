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
  ExportDiagnostics,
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
  FRAME_ROUTES,
  SAFE_FRAME_ROUTE,
  encodeRoundTrip,
  encodeRouteLabel,
  encodeRoutes,
  isBlack,
  makeCanvas,
  platformLabel,
  resultLabel,
  withTimeout,
  type EncodeRoute,
  type FrameRoute,
} from './diagnose';
import { measureSample } from '../media/drawable';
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
/** 書き出し中に映像の明るさを確かめる間隔（秒） */
const BLACK_CHECK_INTERVAL_SEC = 2;
const CHECK_TIMEOUT_MS = 20_000;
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

interface ClipStream {
  source: VideoSource | null;
  it: AsyncIterator<Drawable | null> | null;
  range: FrameRange;
}

function finalLines(
  black: { black: number; total: number }, missing: { missing: number; total: number },
): string[] {
  const out = [`書き出し中の確認: 真っ黒だったのは ${black.total} 回中 ${black.black} 回`];
  if (missing.total > 0) out.push(`素材のコマが取れなかった: ${missing.total} コマ中 ${missing.missing} コマ`);
  return out;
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

      // ---- 書き出し前の確認（映像が真っ黒にならない方法を選ぶ） ----
      const diagLines: string[] = [`端末: ${platformLabel()}`];
      const issues: string[] = [];
      const onIssue = (m: string) => {
        if (issues.length < 5 && !issues.includes(m)) issues.push(m);
      };
      const blackChecks = { black: 0, total: 0 };
      const missingFrames = { missing: 0, total: 0 };
      const makeDiag = (extra: string[] = []): ExportDiagnostics => ({
        lines: [
          ...diagLines,
          ...extra,
          ...(issues.length ? [`デコードの問題: ${issues.join(' / ')}`] : []),
        ],
        blackChecks: { ...blackChecks },
        missingFrames: { ...missingFrames },
      });
      const sendDiag = (diag: ExportDiagnostics, phase: ExportProgress['phase'], ratio: number) => {
        try {
          onProgress({ ratio, phase, etaSec: null, diag });
        } catch {
          /* UI 側の例外で書き出しを止めない */
        }
      };
      sendDiag(makeDiag(), 'check', 0);
      if (opts.compat) diagLines.push('互換モード: 確実な方法で書き出します（遅くなります）');

      // 1) エンコードの確認
      const defaultReadback = useReadback();
      const routes = opts.compat
        ? encodeRoutes(true).filter((r) => r.accel === 'prefer-software').concat(encodeRoutes(true).filter((r) => r.accel !== 'prefer-software'))
        : encodeRoutes(defaultReadback);
      let encodeRoute: EncodeRoute = routes[0];
      let encodeOk = false;
      const encLog: string[] = [];
      for (const r of routes) {
        if (signal.aborted) throw abortError();
        const res = await withTimeout(encodeRoundTrip(opts.videoCodec, width, height, fps, r), CHECK_TIMEOUT_MS, 'エンコードの確認').catch(
          (e) => ({ result: 'error' as const, luma: null, detail: e instanceof Error ? e.message : String(e) }),
        );
        encLog.push(`${encodeRouteLabel(r)}=${resultLabel(res.result)}${res.luma !== null ? `(${res.luma})` : ''}${res.detail ? `[${res.detail}]` : ''}`);
        if (res.result === 'ok') {
          encodeRoute = r;
          encodeOk = true;
          break;
        }
      }
      diagLines.push(`エンコードの確認: ${encLog.join('、')}`);
      if (!encodeOk) diagLines.push('エンコードの確認で映像が残る方法が見つからなかったため、最初の方法で書き出します');

      const readback = encodeRoute.readback;
      const { canvas, ctx } = makeCanvas(width, height, readback);
      const frameCapture = createFrameCapture(canvas, ctx, width, height, readback);

      // 2) 素材の確認（最初の動画クリップの真ん中の 1 コマ）
      const ranges = clipFrameRanges(p, fps, n);
      let frameRoute: FrameRoute = opts.compat ? SAFE_FRAME_ROUTE : FRAME_ROUTES[0];
      if (!opts.compat) {
        const candidates = p.mainTrack.clips
          .filter((c) => ranges.has(c.id) && media.has(c.assetId))
          .sort((x, y) => ranges.get(x.id)!.first - ranges.get(y.id)!.first);
        const clip = candidates[0];
        if (!clip) {
          diagLines.push('素材の確認: 省略（動画クリップなし）');
        } else {
          const r = ranges.get(clip.id)!;
          const mid = Math.floor((r.first + r.end - 1) / 2);
          const plan = resolveFrame(p, frameTimeUs(mid, fps));
          const layer = plan.layers.find((l) => l.clipId === clip.id);
          if (!layer) {
            diagLines.push('素材の確認: 省略（確認するコマがない）');
          } else {
            const onePlan = { ...plan, layers: [{ ...layer, alpha: 1, blackOverlay: 0 }], subtitles: [] };
            const log: string[] = [];
            let found: FrameRoute | null = null;
            for (const route of FRAME_ROUTES) {
              if (signal.aborted) throw abortError();
              const src = media.openVideo(clip.assetId);
              let d: Drawable | null = null;
              let label = '';
              try {
                if (!src) throw new Error('素材を開けません');
                const iter = src
                  .framesAt(clipSourceTimes(p, clip.id, fps, { first: mid, end: mid + 1 }), { ...route, onIssue })
                  [Symbol.asyncIterator]();
                const got = await withTimeout(iter.next(), CHECK_TIMEOUT_MS, '素材の確認');
                d = got.done ? null : got.value;
                await iter.return?.(undefined);
                if (!d) {
                  label = '失敗(コマなし)';
                } else {
                  const frames = new Map<string, Drawable | null>([[clip.id, d]]);
                  compositor.render(ctx, onePlan, frames, { w: width, h: height }, 'export');
                  const sample = frameCapture.capture(0, 1 / fps);
                  try {
                    const st = await measureSample(sample);
                    label = `${isBlack(st) ? '黒' : 'OK'}(${Math.round(st.mean)})`;
                    if (!isBlack(st)) found = route;
                  } finally {
                    sample.close();
                  }
                }
              } catch (e) {
                label = `失敗[${e instanceof Error ? e.message : String(e)}]`;
              } finally {
                d?.close();
                try {
                  src?.close();
                } catch {
                  /* noop */
                }
              }
              log.push(`${route.label}=${label}`);
              if (found) break;
            }
            diagLines.push(`素材の確認: ${log.join('、')}`);
            if (found) frameRoute = found;
            else diagLines.push('素材の確認でどの方法も暗かったため（暗い場面の可能性もあります）、標準の方法で書き出します');
          }
        }
      }
      diagLines.push(`使った方法: 素材=${frameRoute.label}、エンコード=${encodeRouteLabel(encodeRoute)}`);
      sendDiag(makeDiag(), 'check', 0);
      const framesOpts = { method: frameRoute.method, decode: frameRoute.decode, cpuCopy: frameRoute.cpuCopy, onIssue };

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

      const canvasSource = new VideoSampleSource({
        codec: opts.videoCodec,
        quality: videoQuality(opts.quality),
        keyFrameInterval: 2,
        ...(encodeRoute.accel !== 'no-preference' ? { hardwareAcceleration: encodeRoute.accel } : {}),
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
        const it = source ? source.framesAt(clipSourceTimes(p, clipId, fps, range), framesOpts)[Symbol.asyncIterator]() : null;
        const st: ClipStream = { source, it, range };
        streams.set(clipId, st);
        return st;
      };

      let nextBlackCheck = 0;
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
            let gotVideo = false;
            for (const layer of plan.layers) {
              const clip = clipsById.get(layer.clipId);
              if (!clip || !media.has(clip.assetId)) continue;
              missingFrames.total++;
              if (frames.get(layer.clipId)) gotVideo = true;
              else missingFrames.missing++;
            }
            compositor.render(ctx, plan, frames, { w: width, h: height }, 'export');
            // フレームは描いた時点の絵を写し取るので、エンコードを待つ前に Drawable を閉じてよい
            const sample = frameCapture.capture(i / fps, 1 / fps);
            for (const d of frames.values()) d?.close();
            frames.clear();
            try {
              // 時々、エンコーダーに渡す絵が真っ黒になっていないか確かめる（診断用）
              if (gotVideo && i >= nextBlackCheck) {
                nextBlackCheck = i + Math.max(1, Math.round(fps * BLACK_CHECK_INTERVAL_SEC));
                try {
                  const st = await measureSample(sample);
                  blackChecks.total++;
                  if (isBlack(st)) blackChecks.black++;
                } catch {
                  /* 測れなくても書き出しは続ける */
                }
              }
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
        onProgress({ ratio: 1, phase: 'finalize', etaSec: 0, diag: makeDiag(finalLines(blackChecks, missingFrames)) });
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
