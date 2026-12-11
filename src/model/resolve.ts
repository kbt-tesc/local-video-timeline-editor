// 描画計画と音声ゲイン（spec 3章）。プレビューと書き出しで共通の純関数。
import { clamp } from './normalize';
import { resolveStyle, subtitlesAt } from './subtitles';
import { layout, srcTime } from './timeline';
import type {
  Clip,
  Effect,
  GainEnvelope,
  GainPoint,
  Layer,
  MediaAsset,
  Project,
  RenderPlan,
  Transition,
  Us,
} from './types';

/** fade = min(1, (t−start)/fadeIn, (end−t)/fadeOut)。0〜1 */
export function fadeFactor(c: Clip, startUs: Us, durUs: Us, tUs: Us): number {
  let f = 1;
  if (c.fadeInUs > 0) f = Math.min(f, (tUs - startUs) / c.fadeInUs);
  if (c.fadeOutUs > 0) f = Math.min(f, (startUs + durUs - tUs) / c.fadeOutUs);
  return clamp(f, 0, 1);
}

function baseLayer(c: Clip, asset: MediaAsset | undefined, startUs: Us, durUs: Us, tUs: Us): Layer {
  return {
    clipId: c.id,
    assetId: c.assetId,
    srcUs: srcTime(c, startUs, tUs),
    alpha: fadeFactor(c, startUs, durUs, tUs),
    blackOverlay: 0,
    offset: { x: 0, y: 0 },
    effects: c.effects.map((e) => ({ ...e })),
    fit: c.fit,
    rotation: asset?.rotation ?? 0,
    transform: { ...c.transform },
    crop: { ...c.crop },
  };
}

/** トランジション中の映像レイヤー（下 → 上）。p は 0〜1 */
export function applyTransition(t: Transition, p: number, a: Layer, b: Layer): Layer[] {
  switch (t.type) {
    case 'crossfade':
      return [a, { ...b, alpha: b.alpha * p }];
    case 'dipToBlack':
      return p < 0.5 ? [{ ...a, blackOverlay: 2 * p }] : [{ ...b, blackOverlay: 2 * (1 - p) }];
    case 'wipe': {
      const dir = t.direction ?? 'right';
      const rect =
        dir === 'right'
          ? { x0: 0, x1: p, y0: 0, y1: 1 }
          : dir === 'left'
            ? { x0: 1 - p, x1: 1, y0: 0, y1: 1 }
            : dir === 'down'
              ? { x0: 0, x1: 1, y0: 0, y1: p }
              : { x0: 0, x1: 1, y0: 1 - p, y1: 1 };
      return [a, { ...b, clipRect: rect }];
    }
    case 'slide': {
      const dir = t.direction ?? 'left';
      const sign = dir === 'left' || dir === 'up' ? -1 : 1;
      const horiz = dir === 'left' || dir === 'right';
      const ao = sign * p;
      const bo = -sign * (1 - p);
      return [
        { ...a, offset: horiz ? { x: ao, y: 0 } : { x: 0, y: ao } },
        { ...b, offset: horiz ? { x: bo, y: 0 } : { x: 0, y: bo } },
      ];
    }
  }
}

/** 時刻 tUs の描画計画。範囲外（t < 0 または t >= 全長）では layers は空 */
export function resolveFrame(p: Project, tUs: Us): RenderPlan {
  const clips = p.mainTrack.clips;
  const { starts, durs } = layout(p.mainTrack);
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const active: number[] = [];
  for (let i = 0; i < clips.length; i++) {
    if (tUs >= starts[i] && tUs < starts[i] + durs[i]) active.push(i);
  }
  const mk = (i: number) => baseLayer(clips[i], assets.get(clips[i].assetId), starts[i], durs[i], tUs);

  let layers: Layer[] = [];
  if (active.length === 1) {
    layers = [mk(active[0])];
  } else if (active.length >= 2) {
    const ia = active[0];
    const ib = active[1];
    const t = clips[ia].transitionToNext;
    if (t && t.durationUs > 0 && ib === ia + 1) {
      const prog = clamp((tUs - starts[ib]) / t.durationUs, 0, 1);
      layers = applyTransition(t, prog, mk(ia), mk(ib));
    } else {
      layers = active.map(mk);
    }
  }

  const subtitles = subtitlesAt(p, tUs).map((s) => ({
    id: s.id,
    text: s.text,
    style: resolveStyle(p.subtitleDefaults, s.style),
    alpha: 1,
  }));
  return { layers, subtitles };
}

// ---------------------------------------------------------------- 音声

/** トランジション中の音声ゲイン（表の「音声」列） */
export function transitionGain(type: Transition['type'], p: number, side: 'A' | 'B'): number {
  const q = clamp(p, 0, 1);
  if (type === 'dipToBlack') return side === 'A' ? Math.max(0, 1 - 2 * q) : Math.max(0, 2 * q - 1);
  return side === 'A' ? Math.cos((q * Math.PI) / 2) : Math.sin((q * Math.PI) / 2);
}

/** トランジション区間をこの数に分割して等パワー曲線を折れ線近似する */
const CURVE_STEPS = 16;

/**
 * クリップごとの音声ゲイン包絡。ミュート・音量 0・音声なし・アセット不明のクリップは含めない。
 * gain = volume × fade × トランジション（入り側は B、出側は A のゲイン）。
 */
export function resolveAudioGains(p: Project): GainEnvelope[] {
  const clips = p.mainTrack.clips;
  const { starts, durs } = layout(p.mainTrack);
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const out: GainEnvelope[] = [];

  clips.forEach((c, i) => {
    const asset = assets.get(c.assetId);
    if (!asset || !asset.hasAudio || c.muted || c.volume <= 0 || durs[i] <= 0) return;
    const start = starts[i];
    const dur = durs[i];
    const end = start + dur;
    const tin = i > 0 ? clips[i - 1].transitionToNext : undefined;
    const tout = i < clips.length - 1 ? c.transitionToNext : undefined;
    const dIn = tin?.durationUs ?? 0;
    const dOut = tout?.durationUs ?? 0;

    const gainAt = (t: Us): number => {
      let g = c.volume * fadeFactor(c, start, dur, t);
      if (tin && dIn > 0 && t < start + dIn) g *= transitionGain(tin.type, (t - start) / dIn, 'B');
      if (tout && dOut > 0 && t > end - dOut) g *= transitionGain(tout.type, (t - (end - dOut)) / dOut, 'A');
      return g;
    };

    const times = new Set<Us>([start, end]);
    if (c.fadeInUs > 0) times.add(start + c.fadeInUs);
    if (c.fadeOutUs > 0) times.add(end - c.fadeOutUs);
    for (let k = 0; k <= CURVE_STEPS; k++) {
      if (dIn > 0) times.add(Math.round(start + (dIn * k) / CURVE_STEPS));
      if (dOut > 0) times.add(Math.round(end - dOut + (dOut * k) / CURVE_STEPS));
    }
    const points: GainPoint[] = [...times]
      .filter((t) => t >= start && t <= end)
      .sort((a, b) => a - b)
      .map((t) => ({ tUs: t, gain: gainAt(t) }));

    out.push({
      clipId: c.id,
      assetId: c.assetId,
      startUs: start,
      durUs: dur,
      srcInUs: c.inUs,
      srcOutUs: c.outUs,
      speed: c.speed,
      preservePitch: c.preservePitch !== false,
      points,
    });
  });
  return out;
}

/** 包絡のゲインを時刻 tUs で線形補間（範囲外は 0） */
export function gainAtTime(env: GainEnvelope, tUs: Us): number {
  const pts = env.points;
  if (pts.length === 0 || tUs < pts[0].tUs || tUs > pts[pts.length - 1].tUs) return 0;
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1];
    const b = pts[k];
    if (tUs <= b.tUs) {
      if (b.tUs === a.tUs) return b.gain;
      return a.gain + ((b.gain - a.gain) * (tUs - a.tUs)) / (b.tUs - a.tUs);
    }
  }
  return pts[pts.length - 1].gain;
}

// ---------------------------------------------------------------- 効果

function fmt(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

/**
 * ctx.filter 用の文字列。scale は出力解像度 / プロジェクト解像度（blur 半径に掛ける）。
 * 効果なし・すべて無効値なら 'none'。
 */
export function filterString(effects: Effect[], scale = 1): string {
  const parts: string[] = [];
  for (const e of effects) {
    switch (e.type) {
      case 'brightness':
      case 'contrast':
      case 'saturate':
        if (e.value !== 1) parts.push(`${e.type}(${fmt(e.value)})`);
        break;
      case 'grayscale':
      case 'sepia':
        if (e.value > 0) parts.push(`${e.type}(${fmt(e.value)})`);
        break;
      case 'blur':
        if (e.px * scale > 0) parts.push(`blur(${fmt(e.px * scale)}px)`);
        break;
    }
  }
  return parts.length ? parts.join(' ') : 'none';
}
