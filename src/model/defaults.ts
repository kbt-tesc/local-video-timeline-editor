import type { Clip, ClipCrop, ClipTransform, MediaAsset, Project, SubtitleStyle } from './types';

export const SPEED_MIN = 0.25;
export const SPEED_MAX = 4;
export const VOLUME_MIN = 0;
export const VOLUME_MAX = 2;
/** クリップのタイムライン上の最短長 */
export const MIN_CLIP_US = 40_000;
/** 字幕の最短長 */
export const MIN_SUBTITLE_US = 100_000;
/** 字幕を追加するときの既定の長さ */
export const DEFAULT_SUBTITLE_US = 3_000_000;
export const DEFAULT_SUBTITLE_TEXT = '字幕';

/** 拡大率の範囲 */
export const SCALE_MIN = 0.1;
export const SCALE_MAX = 8;
/** 位置（出力の幅・高さに対する比率）の範囲 */
export const POS_LIMIT = 2;
/** トリミングで左右・上下それぞれ合計で隠せる最大の比率 */
export const CROP_MAX_SUM = 0.95;

export function defaultTransform(): ClipTransform {
  return { scale: 1, x: 0, y: 0 };
}

export function defaultCrop(): ClipCrop {
  return { l: 0, t: 0, r: 0, b: 0 };
}

export const defaultSubtitleStyle: SubtitleStyle = Object.freeze({
  fontSize: 0.06,
  color: '#ffffff',
  strokeColor: '#000000',
  strokeWidth: 0.08,
  x: 0.5,
  y: 0.88,
  align: 'center',
  fontFamily: "'Hiragino Sans','Yu Gothic UI','Meiryo','Noto Sans CJK JP',sans-serif",
  bgOpacity: 0,
}) as SubtitleStyle;

export function newId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function newProject(
  opts: Partial<Pick<Project, 'name' | 'width' | 'height' | 'fps'>> = {},
): Project {
  return {
    id: newId(),
    name: opts.name ?? '無題のプロジェクト',
    version: 1,
    width: opts.width ?? 1920,
    height: opts.height ?? 1080,
    fps: opts.fps ?? 30,
    background: '#000000',
    assets: [],
    mainTrack: { clips: [] },
    subtitleTrack: { items: [] },
    subtitleDefaults: { ...defaultSubtitleStyle },
    rippleSubtitles: true,
  };
}

export function newClipFromAsset(asset: MediaAsset, id: string = newId()): Clip {
  return {
    id,
    assetId: asset.id,
    inUs: 0,
    outUs: Math.max(0, Math.round(asset.durationUs)),
    speed: 1,
    volume: 1,
    muted: false,
    preservePitch: true,
    fit: 'contain',
    effects: [],
    fadeInUs: 0,
    fadeOutUs: 0,
    transform: defaultTransform(),
    crop: defaultCrop(),
  };
}
