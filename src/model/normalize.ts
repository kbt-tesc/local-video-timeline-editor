// 不正値の丸め（spec 1章「違反は確定時に丸める」）。すべて新しいオブジェクトを返す。
import {
  CROP_MAX_SUM,
  MIN_CLIP_US,
  POS_LIMIT,
  SCALE_MAX,
  SCALE_MIN,
  MIN_SUBTITLE_US,
  SPEED_MAX,
  SPEED_MIN,
  VOLUME_MAX,
  VOLUME_MIN,
  defaultSubtitleStyle,
} from './defaults';
import type {
  Clip,
  ClipCrop,
  ClipTransform,
  Direction,
  Effect,
  MediaAsset,
  Project,
  Subtitle,
  SubtitleStyle,
  Transition,
  TransitionType,
  Us,
} from './types';

export function clamp(v: number, lo: number, hi: number): number {
  if (Number.isNaN(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function int(v: unknown, fallback = 0): Us {
  return Math.round(num(v, fallback));
}

/** タイムライン上の長さ dur(c) = round((out - in) / speed) */
export function clipDur(c: Pick<Clip, 'inUs' | 'outUs' | 'speed'>): Us {
  return Math.round((c.outUs - c.inUs) / c.speed);
}

const TRANSITION_TYPES: TransitionType[] = ['crossfade', 'dipToBlack', 'wipe', 'slide'];
const DIRECTIONS: Direction[] = ['left', 'right', 'up', 'down'];

export function normalizeEffect(e: Effect): Effect | null {
  switch (e?.type) {
    case 'brightness':
    case 'contrast':
    case 'saturate':
      return { type: e.type, value: clamp(num(e.value, 1), 0, 3) };
    case 'grayscale':
    case 'sepia':
      return { type: e.type, value: clamp(num(e.value, 1), 0, 1) };
    case 'blur':
      return { type: 'blur', px: clamp(num(e.px, 0), 0, 50) };
    default:
      return null;
  }
}

/** 拡大率・位置を丸める。欠けていれば既定（等倍・中央） */
export function normalizeTransform(t: Partial<ClipTransform> | undefined | null): ClipTransform {
  return {
    scale: clamp(num(t?.scale, 1), SCALE_MIN, SCALE_MAX),
    x: clamp(num(t?.x, 0), -POS_LIMIT, POS_LIMIT),
    y: clamp(num(t?.y, 0), -POS_LIMIT, POS_LIMIT),
  };
}

/** 向かい合う 2 辺の合計が max を超えたら、比例で縮める */
function fitPair(a: number, b: number, max: number): [number, number] {
  if (a + b <= max) return [a, b];
  const k = max / (a + b);
  return [a * k, b * k];
}

/** トリミングを丸める（各 0〜0.95、左右・上下それぞれ合計 0.95 まで）。欠けていればなし */
export function normalizeCrop(c: Partial<ClipCrop> | undefined | null): ClipCrop {
  const g = (v: unknown) => clamp(num(v, 0), 0, CROP_MAX_SUM);
  const [l, r] = fitPair(g(c?.l), g(c?.r), CROP_MAX_SUM);
  const [t, b] = fitPair(g(c?.t), g(c?.b), CROP_MAX_SUM);
  return { l, t, r, b };
}

export function normalizeSpeed(speed: number): number {
  return clamp(num(speed, 1), SPEED_MIN, SPEED_MAX);
}

/**
 * クリップ単体を丸める（速度・音量・in/out・フェード・効果）。
 * トランジション長は隣接クリップが要るので normalizeProject で丸める。
 */
export function normalizeClip(clip: Clip, asset?: MediaAsset): Clip {
  const speed = normalizeSpeed(clip.speed);
  const maxSrc = asset ? Math.max(0, int(asset.durationUs)) : Number.POSITIVE_INFINITY;
  const minSpan = Math.min(Math.ceil(MIN_CLIP_US * speed), maxSrc);
  let inUs = Math.max(0, int(clip.inUs));
  let outUs = int(clip.outUs, inUs + minSpan);
  if (inUs > maxSrc - minSpan) inUs = Math.max(0, maxSrc - minSpan);
  outUs = clamp(outUs, inUs + minSpan, maxSrc);
  const dur = Math.round((outUs - inUs) / speed);

  let fadeInUs = Math.max(0, int(clip.fadeInUs));
  let fadeOutUs = Math.max(0, int(clip.fadeOutUs));
  if (fadeInUs + fadeOutUs > dur) {
    const total = fadeInUs + fadeOutUs;
    fadeInUs = Math.floor((fadeInUs * dur) / total);
    fadeOutUs = Math.min(fadeOutUs, dur - fadeInUs);
  }

  const out: Clip = {
    id: clip.id,
    assetId: clip.assetId,
    inUs,
    outUs,
    speed,
    volume: clamp(num(clip.volume, 1), VOLUME_MIN, VOLUME_MAX),
    muted: !!clip.muted,
    preservePitch: clip.preservePitch !== false,
    fit: clip.fit === 'cover' ? 'cover' : 'contain',
    effects: (clip.effects ?? []).map(normalizeEffect).filter((e): e is Effect => e !== null),
    fadeInUs,
    fadeOutUs,
    transform: normalizeTransform(clip.transform),
    crop: normalizeCrop(clip.crop),
  };
  if (clip.transitionToNext) out.transitionToNext = { ...clip.transitionToNext };
  return out;
}

/** トランジション長を d <= floor(min(durA, durB) * 0.5) に丸める。0 以下なら undefined */
export function normalizeTransition(
  t: Transition | undefined,
  durA: Us,
  durB: Us | undefined,
): Transition | undefined {
  if (!t || durB === undefined) return undefined;
  if (!TRANSITION_TYPES.includes(t.type)) return undefined;
  const max = Math.floor(Math.min(durA, durB) * 0.5);
  const d = Math.min(int(t.durationUs), max);
  if (d <= 0) return undefined;
  const out: Transition = { type: t.type, durationUs: d };
  if (t.direction && DIRECTIONS.includes(t.direction)) out.direction = t.direction;
  return out;
}

export function normalizeClips(clips: Clip[], assets: MediaAsset[]): Clip[] {
  const byId = new Map(assets.map((a) => [a.id, a]));
  const norm = clips.map((c) => normalizeClip(c, byId.get(c.assetId)));
  const durs = norm.map(clipDur);
  return norm.map((c, i) => {
    const t = normalizeTransition(c.transitionToNext, durs[i], durs[i + 1]);
    if (t) return { ...c, transitionToNext: t };
    const { transitionToNext: _drop, ...rest } = c;
    return rest;
  });
}

/** 部分スタイルの値を丸める（未指定のキーはそのまま未指定） */
export function normalizeStylePatch(s: Partial<SubtitleStyle> | undefined): Partial<SubtitleStyle> {
  const out: Partial<SubtitleStyle> = {};
  if (!s) return out;
  if (s.fontSize !== undefined) out.fontSize = clamp(num(s.fontSize, defaultSubtitleStyle.fontSize), 0.01, 0.5);
  if (s.strokeWidth !== undefined) out.strokeWidth = clamp(num(s.strokeWidth, 0), 0, 0.5);
  if (s.x !== undefined) out.x = clamp(num(s.x, 0.5), 0, 1);
  if (s.y !== undefined) out.y = clamp(num(s.y, 0.88), 0, 1);
  if (s.bgOpacity !== undefined) out.bgOpacity = clamp(num(s.bgOpacity, 0), 0, 1);
  if (s.align !== undefined) out.align = s.align === 'left' || s.align === 'right' ? s.align : 'center';
  if (typeof s.color === 'string') out.color = s.color;
  if (typeof s.strokeColor === 'string') out.strokeColor = s.strokeColor;
  if (typeof s.fontFamily === 'string' && s.fontFamily.trim()) out.fontFamily = s.fontFamily;
  return out;
}

export function normalizeSubtitleStyle(s: Partial<SubtitleStyle> | undefined): SubtitleStyle {
  return { ...defaultSubtitleStyle, ...normalizeStylePatch(s) };
}

export function normalizeSubtitle(s: Subtitle): Subtitle {
  const out: Subtitle = {
    id: s.id,
    text: typeof s.text === 'string' ? s.text : String(s.text ?? ''),
    startUs: Math.max(0, int(s.startUs)),
    durationUs: Math.max(MIN_SUBTITLE_US, int(s.durationUs, MIN_SUBTITLE_US)),
  };
  if (s.style) {
    const st = normalizeStylePatch(s.style);
    if (Object.keys(st).length > 0) out.style = st;
  }
  return out;
}

/** プロジェクト全体を丸める。編集関数はすべて最後にこれを通す */
export function normalizeProject(p: Project): Project {
  return {
    ...p,
    version: 1,
    width: Math.max(2, int(p.width, 1920)),
    height: Math.max(2, int(p.height, 1080)),
    fps: clamp(num(p.fps, 30), 1, 240),
    background: '#000000',
    mainTrack: { clips: normalizeClips(p.mainTrack.clips, p.assets) },
    subtitleTrack: { items: p.subtitleTrack.items.map(normalizeSubtitle) },
    subtitleDefaults: normalizeSubtitleStyle(p.subtitleDefaults),
    rippleSubtitles: p.rippleSubtitles !== false,
  };
}
