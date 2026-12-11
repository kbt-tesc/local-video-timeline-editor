// データモデル（docs/spec.md 1章・3章）
// 時間はすべて整数マイクロ秒（Us）。mediabunny（秒）とは境界で変換する。

export type Us = number;

export interface Project {
  id: string;
  name: string;
  version: 1;
  width: number;
  height: number;
  fps: number;
  background: '#000000';
  assets: MediaAsset[];
  mainTrack: VideoTrack;
  subtitleTrack: SubtitleTrack;
  subtitleDefaults: SubtitleStyle;
  /** 既定 true。クリップ編集に合わせて後続の字幕もずらす */
  rippleSubtitles: boolean;
}

export interface MediaAsset {
  id: string;
  name: string;
  size: number;
  lastModified: number;
  durationUs: Us;
  /** 符号化されたフレームの幅・高さ（回転前） */
  width: number;
  height: number;
  rotation: 0 | 90 | 180 | 270;
  fps: number;
  videoCodec: string;
  audioCodec?: string;
  hasAudio: boolean;
  decodable: boolean;
}

export interface VideoTrack {
  clips: Clip[];
}

export interface Clip {
  id: string;
  assetId: string;
  inUs: Us;
  outUs: Us;
  /** 0.25〜4.0 */
  speed: number;
  /** 0〜2 */
  volume: number;
  muted: boolean;
  /** 変速時に音の高さを保つ（既定 true） */
  preservePitch: boolean;
  fit: 'contain' | 'cover';
  effects: Effect[];
  fadeInUs: Us;
  fadeOutUs: Us;
  transitionToNext?: Transition;
  /** 拡大縮小・移動（プレビュー上の配置） */
  transform: ClipTransform;
  /** トリミング（画面の端を隠す） */
  crop: ClipCrop;
}

/**
 * クリップの配置。scale は fit 後の大きさに対する倍率（0.1〜8）。
 * x, y は映像の中心の位置ずれ（出力の幅・高さに対する比率。0 = 中央、−2〜2）。
 */
export interface ClipTransform {
  scale: number;
  x: number;
  y: number;
}

/**
 * トリミング。表示（回転後）フレームの左・上・右・下を隠す比率（各 0 以上、l+r ≤ 0.95、t+b ≤ 0.95）。
 * 隠すだけで映像は拡大しない（拡大は transform.scale）。
 */
export interface ClipCrop {
  l: number;
  t: number;
  r: number;
  b: number;
}

/**
 * brightness/contrast/saturate: 倍率（1 = 変化なし、0〜3）
 * grayscale/sepia: 強さ（0〜1）
 * blur: プロジェクト解像度でのピクセル半径（0〜50）
 */
export type Effect =
  | { type: 'brightness' | 'contrast' | 'saturate'; value: number }
  | { type: 'grayscale' | 'sepia'; value: number }
  | { type: 'blur'; px: number };

export type EffectType = Effect['type'];

export type TransitionType = 'crossfade' | 'dipToBlack' | 'wipe' | 'slide';
export type Direction = 'left' | 'right' | 'up' | 'down';

export interface Transition {
  type: TransitionType;
  durationUs: Us;
  /**
   * 動く向き。wipe は境界線が動く向き（既定 'right' = 左端から右へ B が現れる）。
   * slide は画面内容が動く向き（既定 'left' = B が右から入ってくる）。
   */
  direction?: Direction;
}

export interface SubtitleTrack {
  items: Subtitle[];
}

export interface Subtitle {
  id: string;
  text: string;
  startUs: Us;
  durationUs: Us;
  style?: Partial<SubtitleStyle>;
}

export interface SubtitleStyle {
  /** 出力の高さに対する比率 */
  fontSize: number;
  color: string;
  strokeColor: string;
  /** fontSize に対する比率 */
  strokeWidth: number;
  /** 文字ブロック中心（0〜1） */
  x: number;
  y: number;
  align: 'left' | 'center' | 'right';
  fontFamily: string;
  /** 背景（黒）の不透明度 0〜1 */
  bgOpacity: number;
}

// ---- 描画計画 ----

export interface Layer {
  clipId: string;
  assetId: string;
  /** ソース動画内の時刻 */
  srcUs: Us;
  /** 0〜1（フェード込み） */
  alpha: number;
  /** 0〜1。上に重ねる黒の不透明度（dipToBlack） */
  blackOverlay: number;
  /** 出力サイズに対する比率（x: 1 = 出力幅、y: 1 = 出力高さ） */
  offset: { x: number; y: number };
  /** 描画を許す領域（出力サイズに対する比率 0〜1）。なければ全面 */
  clipRect?: { x0: number; x1: number; y0: number; y1: number };
  effects: Effect[];
  fit: Clip['fit'];
  /** アセットの回転（度） */
  rotation: number;
  /** クリップの拡大縮小・移動（なければ等倍・中央） */
  transform?: ClipTransform;
  /** クリップのトリミング（なければなし） */
  crop?: ClipCrop;
}

export interface ResolvedSubtitle {
  id: string;
  text: string;
  /** subtitleDefaults とマージ済み */
  style: SubtitleStyle;
  alpha: number;
}

/** layers は下から上の順に描く。subtitles も配列順に描く（後勝ちで上） */
export interface RenderPlan {
  layers: Layer[];
  subtitles: ResolvedSubtitle[];
}

export interface GainPoint {
  /** タイムライン上の絶対時刻 */
  tUs: Us;
  /** volume・ミュート・フェード・トランジションを掛け合わせた最終ゲイン */
  gain: number;
}

/**
 * クリップ 1 つ分の音声予約情報。
 * タイムライン [startUs, startUs+durUs) で、ソース時刻 srcInUs から speed 倍速で再生する
 * （変速・ピッチ保持は audio/renderClipAudio が PCM に適用済みで、ノードは playbackRate=1）。
 * ゲインは points の間を線形補間する（GainNode.linearRampToValueAtTime 向け）。
 * points は tUs 昇順、先頭は startUs、末尾は startUs+durUs。
 */
export interface GainEnvelope {
  clipId: string;
  assetId: string;
  startUs: Us;
  durUs: Us;
  srcInUs: Us;
  srcOutUs: Us;
  speed: number;
  /** 変速時に音の高さを保つ（Clip.preservePitch）。true なら TimeStretcher、false なら再サンプリング */
  preservePitch: boolean;
  points: GainPoint[];
}

export interface TrackLayout {
  starts: Us[];
  durs: Us[];
  totalUs: Us;
}
