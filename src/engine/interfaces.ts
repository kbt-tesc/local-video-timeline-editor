// 各モジュール間の契約。実装者はこのファイルの型に合わせる。
// 変更が必要な場合は最小限にし、報告に書くこと。
import type { ReadonlySignal } from '@preact/signals';
import type { MediaAsset, Project, RenderPlan, Us } from '../model/types';

export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** 描画可能な 1 フレーム。使い終わったら必ず close() */
export interface Drawable {
  /** 回転メタデータ適用済みの表示サイズ */
  readonly width: number;
  readonly height: number;
  /** ソース側の時刻 */
  readonly timestampUs: Us;
  /** (dx,dy,dw,dh) に回転を適用して描く。ctx の filter / globalAlpha はそのまま効く */
  draw(ctx: Ctx2D, dx: number, dy: number, dw: number, dh: number): void;
  close(): void;
}

/* ───────── U1: media ───────── */

export interface ProbeResult {
  asset: MediaAsset;
  /** 表示用のサムネイル（小さい JPEG の blob: URL など）。失敗時 null */
  posterUrl: string | null;
}

export interface MediaService {
  /** ファイルを読み、アセット情報を返す（assetId は内部で採番 or 引数） */
  probe(file: File, assetId?: string): Promise<ProbeResult>;
  /** probe 済みファイルを登録（再リンク・プロジェクト読み込み時） */
  attach(assetId: string, file: File): Promise<void>;
  has(assetId: string): boolean;
  openVideo(assetId: string): VideoSource | null;
  openAudio(assetId: string): AudioSource | null;
  /** タイムライン用フィルムストリップ。srcUs ごとに小さな画像 URL */
  thumbnails(assetId: string, srcUs: Us[], height: number): Promise<(string | null)[]>;
  dispose(assetId: string): void;
}

export interface VideoSource {
  /** シーク用。t 以下で最後のフレーム */
  getFrame(srcUs: Us): Promise<Drawable | null>;
  /** 連続再生用ストリーム（fromUs から順にデコードして先読み） */
  stream(fromUs: Us): FrameStream;
  /** 書き出し用。単調増加の時刻列（重複可）に 1 対 1 で返す */
  framesAt(srcUs: Iterable<Us> | AsyncIterable<Us>, opts?: FramesAtOptions): AsyncIterable<Drawable | null>;
  close(): void;
}

/** 書き出し用フレームの取り出し方（端末によって映像が真っ黒になる問題の回避用） */
export interface FramesAtOptions {
  /** timestamps: 時刻ごとに取り出す（標準） / sequential: 頭から順にデコード（プレビューと同じ方法） */
  method?: 'timestamps' | 'sequential';
  /** デコーダーの指定 */
  decode?: 'no-preference' | 'prefer-software';
  /** デコードしたフレームを一度メモリ上の画素にしてから描く（遅いが確実） */
  cpuCopy?: boolean;
  /** デコードの問題を知らせる（診断用） */
  onIssue?: (message: string) => void;
}

export interface FrameStream {
  /** srcUs 以下で最新のデコード済みフレーム（所有権は stream 側。close しない）。なければ null */
  frameFor(srcUs: Us): Drawable | null;
  dispose(): void;
}

/** 48kHz・ステレオに揃えた PCM のチャンク */
export interface PcmChunk {
  /** ソース時刻（チャンク先頭） */
  srcUs: Us;
  sampleRate: number; // 常に 48000
  channels: [Float32Array, Float32Array];
}

export interface AudioSource {
  /** [fromUs, toUs) のソース音声を 48kHz ステレオで順に返す */
  pcm(fromUs: Us, toUs: Us): AsyncIterable<PcmChunk>;
}

/* ───────── 音声の変速（ピッチ保持） ───────── */

export interface TimeStretcher {
  /** 入力 PCM を流し込む（48kHz ステレオ） */
  push(l: Float32Array, r: Float32Array): void;
  /** 取り出せる分だけ出力（長さ0もありうる） */
  pull(): [Float32Array, Float32Array];
  /** 入力終端。残りを出す */
  flush(): [Float32Array, Float32Array];
  reset(): void;
}
/** speed 倍速（0.25〜4）、ピッチ保持。speed===1 は素通し */
export type TimeStretcherFactory = (speed: number) => TimeStretcher;

/* ───────── U2: render ───────── */

export interface Compositor {
  render(
    ctx: Ctx2D,
    plan: RenderPlan,
    frames: Map<string /* clipId */, Drawable | null>,
    size: { w: number; h: number },
    quality: 'preview' | 'export',
  ): void;
  /** 字幕の当たり判定（キャンバス座標 px）。最上位の字幕 id */
  hitTestSubtitle(ctx: Ctx2D, plan: RenderPlan, size: { w: number; h: number }, x: number, y: number): string | null;
  /** 字幕ブロックの矩形（キャンバス px）。選択枠表示用 */
  subtitleBounds(ctx: Ctx2D, plan: RenderPlan, size: { w: number; h: number }, id: string): { x: number; y: number; w: number; h: number } | null;
}

/* ───────── U3: playback ───────── */

export interface Player {
  readonly currentUs: ReadonlySignal<Us>;
  readonly playing: ReadonlySignal<boolean>;
  /** プレビュー描画先 */
  attachCanvas(canvas: HTMLCanvasElement): void;
  play(): void;
  pause(): void;
  toggle(): void;
  seek(tUs: Us): void;
  /** プロジェクト変更時に再描画（再生中は音声を組み直す） */
  invalidate(): void;
  dispose(): void;
}

/* ───────── U4: export ───────── */

export type VideoCodecId = 'avc' | 'hevc' | 'av1' | 'vp9';
export type AudioCodecId = 'aac' | 'opus';

export interface ExportOptions {
  width: number; height: number; fps: number;
  videoCodec: VideoCodecId;
  audioCodec: AudioCodecId | null; // null = 音声なし
  container: 'mp4' | 'webm';
  quality: 'high' | 'medium' | 'low' | { videoBitrate: number };
  /** 互換モード: 確認を省いて、いちばん確実な（遅い）方法で書き出す */
  compat?: boolean;
}

export interface CodecSupport {
  video: { codec: VideoCodecId; label: string; ok: boolean }[];
  audio: { codec: AudioCodecId; ok: boolean }[];
}

export interface SaveTarget {
  kind: 'stream' | 'buffer';
  /** kind==='stream' のとき mediabunny StreamTarget に渡す WritableStream */
  writable?: WritableStream;
  /** 完了時に呼ぶ。buffer の場合は結果を渡す */
  finish(result: ArrayBuffer | null): Promise<void>;
  abort(): Promise<void>;
}

export interface ExportProgress {
  ratio: number;
  phase: 'check' | 'video' | 'audio' | 'finalize';
  etaSec: number | null;
  /** 映像の処理方法と確認結果（書き出し前の確認が終わったら付く） */
  diag?: ExportDiagnostics;
}

/** 書き出しの診断情報。画面に出して、問題の切り分けに使う */
export interface ExportDiagnostics {
  /** 人が読める行 */
  lines: string[];
  /** 書き出した映像を時々確認して、真っ黒だった回数 / 確認した回数 */
  blackChecks: { black: number; total: number };
  /** 素材のフレームが取れなかった回数 / 映像のあるフレーム数 */
  missingFrames: { missing: number; total: number };
}

export interface Exporter {
  support(width: number, height: number): Promise<CodecSupport>;
  run(p: Project, opts: ExportOptions, target: SaveTarget, signal: AbortSignal,
      onProgress: (pr: ExportProgress) => void): Promise<void>;
}

/* ───────── U6: platform ───────── */

export interface Caps {
  secureContext: boolean;
  webCodecs: boolean;
  fileSystemAccess: boolean; // showSaveFilePicker
  opfs: boolean;
  indexedDb: boolean;
  /** claude.ai アーティファクト内（downloads ケイパビリティ経由で保存） */
  artifact: boolean;
  mobile: boolean;
}

export interface ProjectStorage {
  available: boolean;
  save(p: Project): Promise<void>;
  load(id: string): Promise<Project | null>;
  list(): Promise<{ id: string; name: string; updatedAt: number }[]>;
  remove(id: string): Promise<void>;
  /** FileSystemFileHandle の保存（対応環境のみ） */
  saveHandle?(assetId: string, h: FileSystemFileHandle): Promise<void>;
  loadHandle?(assetId: string): Promise<FileSystemFileHandle | null>;
}

export interface Platform {
  caps: Caps;
  storage: ProjectStorage;
  /** 書き出し保存先を開く */
  openSaveTarget(suggestedName: string, mime: string): Promise<SaveTarget>;
  /** テキストファイル（SRT/JSON）の保存 */
  saveText(name: string, mime: string, text: string): Promise<void>;
  pickFiles(accept: string, multiple: boolean): Promise<{ file: File; handle?: FileSystemFileHandle }[]>;
}

/* ───────── 音声レンダリング（プレビューと書き出しで共通） ───────── */

import type { GainEnvelope } from '../model/types';

/** タイムライン時間軸の 48kHz ステレオ PCM（ゲイン・変速・ピッチ保持を適用済み） */
export interface TimelinePcm { tUs: Us; channels: [Float32Array, Float32Array] }

/**
 * クリップ 1 本分の音声を [fromUs, toUs)（タイムライン時刻）について順に返す。
 * env.preservePitch が true なら TimeStretcher で音の高さを保ったまま変速、false なら再サンプリング（高さも変わる）。
 */
export type ClipAudioRenderer = (
  env: GainEnvelope, source: AudioSource, fromUs: Us, toUs: Us,
) => AsyncIterable<TimelinePcm>;

/* ───────── 各モジュールの入口（この名前で export すること） ─────────
 * src/media/index.ts    : export function createMediaService(): MediaService
 * src/audio/index.ts    : export const createTimeStretcher: TimeStretcherFactory
 *                         export const renderClipAudio: ClipAudioRenderer
 * src/playback/index.ts : export function createPlayer(deps: { store: AppStore; media: MediaService; compositor: Compositor }): Player
 * src/export/index.ts   : export function createExporter(deps: { media: MediaService; compositor: Compositor }): Exporter
 * src/render/index.ts   : export function createCompositor(): Compositor
 * src/platform/index.ts : export async function createPlatform(): Promise<Platform>
 */
export type AppStore = ReturnType<typeof import('../state/store').createStore>;
