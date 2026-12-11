// U1: メディアの読み込み・デコード（mediabunny 1.66.5）。
// - Input は assetId ごとに 1 つ共有、sink は用途（シーク・ストリーム・書き出し・サムネ・音声）ごとに別。
// - メタデータは async getter のみ使う（同期 getter は deprecated で throw しうる）。
// - デコードできない素材（例: HEVC 非対応環境）も asset として返し、フレーム要求には null を返す。
import {
  ALL_FORMATS,
  AudioBufferSink,
  BlobSource,
  CanvasSink,
  Input,
  VideoSampleSink,
  type InputAudioTrack,
  type InputVideoTrack,
  type VideoSample,
} from 'mediabunny';
import type {
  AudioSource,
  Drawable,
  FrameStream,
  FramesAtOptions,
  MediaService,
  PcmChunk,
  ProbeResult,
  VideoSource,
} from '../engine/interfaces';
import { newId } from '../model/defaults';
import type { MediaAsset, Us } from '../model/types';
import { SampleDrawable, toCpuSample } from './drawable';
import { PcmAssembler } from './pcm';

interface VideoInfo {
  track: InputVideoTrack;
  decodable: boolean;
  /** 先頭フレームの時刻（秒）。これより前を要求されたら先頭フレームを返す */
  firstTs: number;
}

interface AudioInfo {
  track: InputAudioTrack;
  decodable: boolean;
}

function warn(msg: string, ...rest: unknown[]): void {
  console.warn(`[media] ${msg}`, ...rest);
}

async function safe<T>(p: Promise<T>, fallback: T): Promise<T> {
  try {
    return await p;
  } catch {
    return fallback;
  }
}

class Entry {
  readonly input: Input;
  disposed = false;
  readonly thumbs = new Map<string, Promise<string | null>>();
  readonly urls = new Set<string>();
  private videoP: Promise<VideoInfo | null> | null = null;
  private audioP: Promise<AudioInfo | null> | null = null;

  constructor(
    readonly id: string,
    readonly file: File,
  ) {
    this.input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  }

  video(): Promise<VideoInfo | null> {
    if (!this.videoP) {
      this.videoP = (async () => {
        const track = await this.input.getPrimaryVideoTrack();
        if (!track) return null;
        const decodable = await safe(track.canDecode(), false);
        const firstTs = await safe(track.getFirstTimestamp(), 0);
        return { track, decodable, firstTs: Number.isFinite(firstTs) ? firstTs : 0 };
      })().catch((e) => {
        warn('映像トラックを開けません', this.id, e);
        return null;
      });
    }
    return this.videoP;
  }

  audio(): Promise<AudioInfo | null> {
    if (!this.audioP) {
      this.audioP = (async () => {
        const track = await this.input.getPrimaryAudioTrack();
        if (!track) return null;
        const decodable = await safe(track.canDecode(), false);
        return { track, decodable };
      })().catch((e) => {
        warn('音声トラックを開けません', this.id, e);
        return null;
      });
    }
    return this.audioP;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.input.dispose();
    } catch (e) {
      warn('Input の破棄に失敗', e);
    }
    for (const u of this.urls) URL.revokeObjectURL(u);
    this.urls.clear();
    this.thumbs.clear();
  }
}

type Lookup = (assetId: string) => Entry | undefined;

/* ───────────────────────── 画像化 ───────────────────────── */

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;

async function canvasToUrl(canvas: AnyCanvas, quality = 0.75): Promise<string | null> {
  let blob: Blob | null = null;
  if ('convertToBlob' in canvas) {
    blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  } else {
    blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', quality));
  }
  return blob ? URL.createObjectURL(blob) : null;
}

/* ───────────────────────── フレームストリーム ───────────────────────── */

/** 先読みするフレーム数 */
export const STREAM_AHEAD = 4;
/** frameFor で「srcUs 以下」とみなす誤差（µs） */
const FRAME_TOLERANCE_US = 1000;

type VideoCtx = { entry: Entry; info: VideoInfo };

export class SampleFrameStream implements FrameStream {
  private queue: SampleDrawable[] = [];
  private current: SampleDrawable | null = null;
  /** current がストリームの最初のフレームで、要求開始位置より後の時刻を持つ */
  private currentIsHead = false;
  private disposed = false;
  private wake: (() => void) | null = null;
  private iter: AsyncIterator<VideoSample> | null = null;
  /** デコードが終端に達した、またはエラーで止まった */
  ended = false;
  /** エラーで止まった（デコーダーを作れない・途中で落ちた） */
  failed = false;
  /** 最初のフレームが届いた時刻（performance.now）。まだなら null */
  firstSampleAt: number | null = null;
  readonly createdAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  readonly fromUs: Us;

  /**
   * @param open 連続デコードの iterator を開く（null ならデコード不可）。テストでは偽物を渡せる
   */
  constructor(
    open: () => Promise<AsyncIterator<VideoSample> | null>,
    fromUs: Us,
    private readonly onDispose: () => void = () => {},
  ) {
    this.fromUs = fromUs;
    void this.pump(open);
  }

  /** 先読み済みの枚数 */
  get buffered(): number {
    return this.queue.length;
  }

  private async pump(open: () => Promise<AsyncIterator<VideoSample> | null>): Promise<void> {
    try {
      const it = await open();
      if (!it) {
        this.failed = true;
        return;
      }
      if (this.disposed) {
        await it.return?.();
        return;
      }
      this.iter = it;
      while (!this.disposed) {
        if (this.queue.length >= STREAM_AHEAD) {
          await new Promise<void>((res) => (this.wake = res));
          this.wake = null;
          continue;
        }
        const r = await it.next();
        if (r.done) break;
        if (this.disposed) {
          r.value.close();
          break;
        }
        this.queue.push(new SampleDrawable(r.value));
        if (this.firstSampleAt === null) this.firstSampleAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
      }
    } catch (e) {
      if (!this.disposed) {
        this.failed = true;
        warn('連続デコードが止まりました', e);
      }
    } finally {
      this.ended = true;
      if (this.disposed) this.cleanup();
    }
  }

  frameFor(srcUs: Us): Drawable | null {
    if (this.disposed) return null;
    const tol = FRAME_TOLERANCE_US;
    let advanced = false;
    while (this.queue.length > 0 && this.queue[0].timestampUs <= srcUs + tol) {
      this.current?.close();
      this.current = this.queue.shift()!;
      this.currentIsHead = false;
      advanced = true;
    }
    // 要求開始位置が先頭フレームより前だった場合（例: 先頭フレームの時刻が 0 でない素材で srcUs=0）は
    // 先頭フレームを返す（getFrame と同じく「先頭より前 → 先頭フレーム」）
    if (!this.current && this.queue.length > 0 && srcUs >= this.fromUs - tol) {
      this.current = this.queue.shift()!;
      this.currentIsHead = true;
      advanced = true;
    }
    if (advanced && this.wake) this.wake();
    const c = this.current;
    if (!c) return null;
    if (c.timestampUs <= srcUs + tol) return c;
    return this.currentIsHead && srcUs >= this.fromUs - tol ? c : null;
  }

  private cleanup(): void {
    for (const d of this.queue) d.close();
    this.queue = [];
    this.current?.close();
    this.current = null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.wake?.();
    const it = this.iter;
    this.iter = null;
    if (it?.return) it.return().catch(() => undefined);
    this.cleanup();
    this.onDispose();
  }
}

/* ───────────────────────── 映像ソース ───────────────────────── */

/**
 * next だけを持つ async iterable を作る。返す iterator 自身も async iterable にしておく
 * （mediabunny は内部で yield* iterator とするため、[Symbol.asyncIterator] が無いと
 * 「is not async iterable」で止まり、書き出しの映像が真っ黒になっていた）。
 */
export function timeSeconds(next: () => Promise<IteratorResult<number, undefined>>): AsyncIterable<number> {
  const iter: AsyncIterableIterator<number> = {
    next: () => next() as Promise<IteratorResult<number>>,
    [Symbol.asyncIterator]() {
      return iter;
    },
  };
  return { [Symbol.asyncIterator]: () => iter };
}

function iteratorOf<T>(x: Iterable<T> | AsyncIterable<T>): AsyncIterator<T> | Iterator<T> {
  if (Symbol.asyncIterator in x) return (x as AsyncIterable<T>)[Symbol.asyncIterator]();
  return (x as Iterable<T>)[Symbol.iterator]();
}

class VideoSourceImpl implements VideoSource {
  private closed = false;
  private seek: { entry: Entry; sink: VideoSampleSink } | null = null;
  private readonly streams = new Set<SampleFrameStream>();

  constructor(
    private readonly assetId: string,
    private readonly lookup: Lookup,
  ) {}

  /** 現在の Entry（再リンクで差し替わっていれば新しい方）と映像情報。デコード不可なら null */
  private async ctx(): Promise<VideoCtx | null> {
    if (this.closed) return null;
    const entry = this.lookup(this.assetId);
    if (!entry || entry.disposed) return null;
    const info = await entry.video();
    if (!info || !info.decodable || entry.disposed || this.closed) return null;
    return { entry, info };
  }

  async getFrame(srcUs: Us): Promise<Drawable | null> {
    try {
      const c = await this.ctx();
      if (!c) return null;
      if (!this.seek || this.seek.entry !== c.entry) {
        this.seek = { entry: c.entry, sink: new VideoSampleSink(c.info.track) };
      }
      const t = Math.max(srcUs / 1e6, c.info.firstTs);
      const s = await this.seek.sink.getSample(t);
      if (!s) return null;
      if (this.closed || c.entry.disposed) {
        s.close();
        return null;
      }
      return new SampleDrawable(s);
    } catch (e) {
      warn('フレームを取得できません', this.assetId, srcUs, e);
      return null;
    }
  }

  stream(fromUs: Us): FrameStream {
    const open = async (): Promise<AsyncIterator<VideoSample> | null> => {
      const c = await this.ctx();
      if (!c) return null;
      const sink = new VideoSampleSink(c.info.track);
      return sink.samples(Math.max(fromUs / 1e6, c.info.firstTs))[Symbol.asyncIterator]();
    };
    const st: SampleFrameStream = new SampleFrameStream(open, fromUs, () => this.streams.delete(st));
    this.streams.add(st);
    return st;
  }

  framesAt(srcUs: Iterable<Us> | AsyncIterable<Us>, opts: FramesAtOptions = {}): AsyncIterable<Drawable | null> {
    return this.framesAtGen(srcUs, opts);
  }

  private async *framesAtGen(times: Iterable<Us> | AsyncIterable<Us>, opts: FramesAtOptions): AsyncGenerator<Drawable | null> {
    const it = iteratorOf(times);
    let pulled = 0;
    let yielded = 0;
    let finished = false;
    const issue = (msg: string, e?: unknown) => {
      warn(msg, this.assetId, e);
      try {
        opts.onIssue?.(e ? `${msg}（${e instanceof Error ? e.message : String(e)}）` : msg);
      } catch {
        /* ignore */
      }
    };
    const wrap = async (s: VideoSample): Promise<Drawable> =>
      new SampleDrawable(opts.cpuCopy ? await toCpuSample(s) : s);
    try {
      const c = await this.ctx().catch(() => null);
      if (!c) issue('素材を読めないため、空のフレームにします');
      if (c) {
        const first = c.info.firstTs;
        const decoderOptions = opts.decode && opts.decode !== 'no-preference' ? { hardwareAcceleration: opts.decode } : undefined;
        const sink = new VideoSampleSink(c.info.track, decoderOptions);
        if (opts.method === 'sequential') {
          // プレビューと同じく頭から順にデコードし、各時刻に「その時刻以下で最後のフレーム」を返す
          let src: AsyncGenerator<VideoSample, void, unknown> | null = null;
          let cur: VideoSample | null = null;
          let next: VideoSample | null = null;
          let ended = false;
          try {
            while (true) {
              const r = await it.next();
              if (r.done) {
                finished = true;
                break;
              }
              pulled++;
              const t = Math.max(r.value / 1e6, first);
              try {
                src ??= sink.samples(t);
                while (!ended) {
                  if (!next) {
                    const n = await src.next();
                    if (n.done) {
                      ended = true;
                      break;
                    }
                    next = n.value;
                  }
                  if (next.timestamp <= t + 0.001 || !cur) {
                    cur?.close();
                    cur = next;
                    next = null;
                  } else break;
                }
              } catch (e) {
                issue('書き出し用デコードに失敗しました。以降は空フレームにします', e);
                ended = true;
                cur?.close();
                cur = null;
              }
              yielded++;
              yield cur ? await wrap(cur.clone()) : null;
            }
          } finally {
            cur?.close();
            next?.close();
            if (src) await src.return(undefined).catch(() => undefined);
          }
        } else {
          // mediabunny に渡す時刻列。return() されても元の iterator は閉じない（エラー後に続きを読むため）
          const secs = timeSeconds(async () => {
            const r = await it.next();
            if (r.done) {
              finished = true;
              return { done: true, value: undefined };
            }
            pulled++;
            return { done: false, value: Math.max(r.value / 1e6, first) };
          });
          try {
            for await (const s of sink.samplesAtTimestamps(secs)) {
              yielded++;
              yield s ? await wrap(s) : null;
            }
          } catch (e) {
            issue('書き出し用デコードに失敗しました。以降は空フレームにします', e);
          }
        }
      }
      // 取り出し済みで未応答の分と、残りの時刻はすべて null
      while (yielded < pulled) {
        yielded++;
        yield null;
      }
      while (!finished) {
        const r = await it.next();
        if (r.done) break;
        yield null;
      }
      finished = true;
    } finally {
      if (!finished) {
        try {
          await it.return?.();
        } catch {
          /* ignore */
        }
      }
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const s of [...this.streams]) s.dispose();
    this.streams.clear();
    this.seek = null;
  }
}

/* ───────────────────────── 音声ソース ───────────────────────── */

class AudioSourceImpl implements AudioSource {
  constructor(
    private readonly assetId: string,
    private readonly lookup: Lookup,
  ) {}

  pcm(fromUs: Us, toUs: Us): AsyncIterable<PcmChunk> {
    return this.pcmGen(fromUs, toUs);
  }

  private async *pcmGen(fromUs: Us, toUs: Us): AsyncGenerator<PcmChunk> {
    const asm = new PcmAssembler(fromUs, toUs);
    if (asm.total === 0) return;
    const entry = this.lookup(this.assetId);
    const info = entry && !entry.disposed ? await entry.audio() : null;
    if (entry && info && info.decodable && !entry.disposed) {
      try {
        const sink = new AudioBufferSink(info.track);
        for await (const wb of sink.buffers(fromUs / 1e6, toUs / 1e6)) {
          const b = wb.buffer;
          const channels: Float32Array[] = [];
          for (let c = 0; c < Math.min(2, b.numberOfChannels); c++) channels.push(b.getChannelData(c));
          for (const chunk of asm.push({ channels, sampleRate: b.sampleRate, timestamp: wb.timestamp })) {
            yield chunk;
          }
          if (asm.inputSatisfied) break;
        }
      } catch (e) {
        warn('音声のデコードに失敗しました。残りは無音にします', this.assetId, e);
      }
    }
    yield* asm.finish();
  }
}

/* ───────────────────────── サービス ───────────────────────── */

const POSTER_BOX = { w: 320, h: 180 };

function roundFps(f: number): number {
  return Number.isFinite(f) && f > 0 ? Math.round(f * 1000) / 1000 : 0;
}

class MediaServiceImpl implements MediaService {
  private readonly entries = new Map<string, Entry>();
  private readonly lookup: Lookup = (id) => this.entries.get(id);

  private register(assetId: string, file: File): Entry {
    this.entries.get(assetId)?.dispose();
    const e = new Entry(assetId, file);
    this.entries.set(assetId, e);
    return e;
  }

  private drop(entry: Entry): void {
    entry.dispose();
    if (this.entries.get(entry.id) === entry) this.entries.delete(entry.id);
  }

  async probe(file: File, assetId: string = newId()): Promise<ProbeResult> {
    const entry = this.register(assetId, file);
    const input = entry.input;
    let v: InputVideoTrack | null;
    let a: InputAudioTrack | null;
    try {
      [v, a] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
    } catch (e) {
      this.drop(entry);
      throw new Error(`この形式のファイルは読み込めません: ${file.name}`, { cause: e });
    }
    if (!v && !a) {
      this.drop(entry);
      throw new Error(`映像・音声が見つかりません: ${file.name}`);
    }

    const durationSec = await safe(input.computeDuration(), 0);
    const vinfo = v ? await entry.video() : null;
    const ainfo = a ? await entry.audio() : null;

    let width = 0;
    let height = 0;
    let dispW = 0;
    let dispH = 0;
    let rotation: MediaAsset['rotation'] = 0;
    let fps = 0;
    let videoCodec = '';
    if (v) {
      width = await safe(v.getCodedWidth(), 0);
      height = await safe(v.getCodedHeight(), 0);
      dispW = await safe(v.getDisplayWidth(), width);
      dispH = await safe(v.getDisplayHeight(), height);
      const rot = await safe(v.getRotation(), 0);
      rotation = rot === 90 || rot === 180 || rot === 270 ? rot : 0;
      fps = roundFps((await safe(v.computeFrameRateMetrics(), null))?.bestGuessFrameRate ?? 0);
      if (!fps) fps = roundFps((await safe(v.computePacketStats(), null))?.averagePacketRate ?? 0);
      const codecStr = await safe(v.getCodecParameterString(), null);
      const codec = await safe(v.getCodec(), null);
      videoCodec = codecStr ?? codec ?? 'unknown';
    }
    let audioCodec: string | undefined;
    if (a) {
      audioCodec = (await safe(a.getCodecParameterString(), null)) ?? (await safe(a.getCodec(), null)) ?? 'unknown';
    }

    const asset: MediaAsset = {
      id: assetId,
      name: file.name,
      size: file.size,
      lastModified: file.lastModified,
      durationUs: Math.max(0, Math.round(durationSec * 1e6)),
      width,
      height,
      rotation,
      fps: fps || 30,
      videoCodec,
      hasAudio: a !== null,
      decodable: !!vinfo?.decodable,
    };
    if (audioCodec !== undefined) asset.audioCodec = audioCodec;
    if (ainfo && !ainfo.decodable) warn('この環境では音声をデコードできません（無音として扱います）', file.name);

    let posterUrl: string | null = null;
    if (vinfo?.decodable && dispW > 0 && dispH > 0) {
      try {
        const wide = dispW / dispH >= POSTER_BOX.w / POSTER_BOX.h;
        const sink = new CanvasSink(vinfo.track, wide ? { width: POSTER_BOX.w } : { height: POSTER_BOX.h });
        const t = vinfo.firstTs + Math.min(1, Math.max(0, durationSec - vinfo.firstTs) * 0.1);
        const wc = (await sink.getCanvas(t)) ?? (await sink.getCanvas(vinfo.firstTs));
        if (wc) posterUrl = await canvasToUrl(wc.canvas, 0.8);
      } catch (e) {
        warn('サムネイルを作れませんでした', file.name, e);
      }
    }
    return { asset, posterUrl };
  }

  async attach(assetId: string, file: File): Promise<void> {
    const entry = this.register(assetId, file);
    try {
      const [v, a] = await Promise.all([entry.input.getPrimaryVideoTrack(), entry.input.getPrimaryAudioTrack()]);
      if (!v && !a) throw new Error('映像・音声が見つかりません');
    } catch (e) {
      this.drop(entry);
      throw new Error(`このファイルは読み込めません: ${file.name}`, { cause: e });
    }
  }

  has(assetId: string): boolean {
    const e = this.entries.get(assetId);
    return !!e && !e.disposed;
  }

  openVideo(assetId: string): VideoSource | null {
    if (!this.has(assetId)) return null;
    return new VideoSourceImpl(assetId, this.lookup);
  }

  openAudio(assetId: string): AudioSource | null {
    if (!this.has(assetId)) return null;
    return new AudioSourceImpl(assetId, this.lookup);
  }

  async thumbnails(assetId: string, srcUs: Us[], height: number): Promise<(string | null)[]> {
    const entry = this.entries.get(assetId);
    if (!entry || entry.disposed) return srcUs.map(() => null);
    const h = Math.max(8, Math.round(height));
    const keyOf = (t: Us) => `${Math.round(t)}|${h}`;

    // まだ要求していない時刻をまとめて 1 回でデコード
    const missing = [...new Set(srcUs.map((t) => Math.max(0, Math.round(t))))]
      .filter((t) => !entry.thumbs.has(keyOf(t)))
      .sort((x, y) => x - y);
    if (missing.length > 0) {
      const resolvers = new Map<Us, (u: string | null) => void>();
      for (const t of missing) {
        entry.thumbs.set(keyOf(t), new Promise<string | null>((res) => resolvers.set(t, res)));
      }
      void this.renderThumbs(entry, missing, h, resolvers);
    }
    return Promise.all(srcUs.map((t) => entry.thumbs.get(keyOf(Math.max(0, Math.round(t)))) ?? Promise.resolve(null)));
  }

  private async renderThumbs(
    entry: Entry,
    times: Us[],
    h: number,
    resolvers: Map<Us, (u: string | null) => void>,
  ): Promise<void> {
    let i = 0;
    try {
      const info = await entry.video();
      if (info?.decodable && !entry.disposed) {
        const sink = new CanvasSink(info.track, { height: h, poolSize: 0 });
        const secs = times.map((t) => Math.max(t / 1e6, info.firstTs));
        for await (const wc of sink.canvasesAtTimestamps(secs)) {
          const t = times[i++];
          let url: string | null = null;
          if (wc && !entry.disposed) {
            url = await canvasToUrl(wc.canvas);
            if (url) {
              if (entry.disposed) {
                URL.revokeObjectURL(url);
                url = null;
              } else entry.urls.add(url);
            }
          }
          resolvers.get(t)?.(url);
          resolvers.delete(t);
          if (entry.disposed) break;
        }
      }
    } catch (e) {
      warn('フィルムストリップを作れませんでした', entry.id, e);
    } finally {
      for (const res of resolvers.values()) res(null);
    }
  }

  dispose(assetId: string): void {
    const e = this.entries.get(assetId);
    if (e) this.drop(e);
  }
}

export function createMediaService(): MediaService {
  return new MediaServiceImpl();
}
