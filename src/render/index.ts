// U2: 描画合成。プレビューと書き出しで共通。
import type { Compositor, Ctx2D, Drawable } from '../engine/interfaces';
import { filterString } from '../model/resolve';
import type { Effect, Layer, RenderPlan } from '../model/types';
import { clipRectPx, layerRects, offsetPx } from './geometry';
import { drawSubtitle, hitSubtitle, subtitleBox } from './subtitle';

export { fitRect, clipRectPx, offsetPx, layerRects, intersectRect, displaySize } from './geometry';
export type { Rect, LayerRects } from './geometry';
export { layoutSubtitle, LINE_HEIGHT } from './subtitle';
export type { SubtitleLayout, SubtitleLine } from './subtitle';

/**
 * render の size に任意で projectH（プロジェクトの高さ px）を付けられる。
 * blur 半径のスケール = size.h / projectH。省略時は createCompositor の projectHeight、どちらもなければ 1。
 */
export interface RenderSize { w: number; h: number; projectH?: number }

export interface CompositorOptions {
  /** プロジェクトの高さを返す（blur のスケール計算用）。render の size.projectH が優先 */
  projectHeight?: () => number | null | undefined;
}

/** プレビュー時の blur 半径の倍率 */
export const PREVIEW_BLUR_FACTOR = 0.5;

const filterSupport = new WeakMap<object, boolean>();

/** ctx.filter が使えるか（古い Safari は未実装）。初回に判定してキャッシュ */
export function supportsFilter(ctx: Ctx2D): boolean {
  const cached = filterSupport.get(ctx);
  if (cached !== undefined) return cached;
  let ok = false;
  try {
    // 未実装環境ではプロパティ自体が無い（代入すると単なる独自プロパティになるので代入前に判定）
    if (typeof (ctx as { filter?: unknown }).filter === 'string') {
      const prev = ctx.filter;
      ctx.filter = 'blur(1px)';
      ok = ctx.filter === 'blur(1px)';
      ctx.filter = prev;
    }
  } catch {
    ok = false;
  }
  filterSupport.set(ctx, ok);
  return ok;
}

/** レイヤーに適用する filter 文字列（quality 反映済み） */
export function layerFilter(effects: Effect[], scale: number, quality: 'preview' | 'export'): string {
  if (quality === 'export') return filterString(effects, scale);
  const lighter = effects.map((e) => (e.type === 'blur' ? { ...e, px: e.px * PREVIEW_BLUR_FACTOR } : e));
  return filterString(lighter, scale);
}

function drawPlaceholder(ctx: Ctx2D, W: number, H: number, quality: 'preview' | 'export'): void {
  if (quality === 'export') {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, W, H);
    return;
  }
  ctx.fillStyle = '#2a2a2a';
  ctx.fillRect(0, 0, W, H);
  const px = Math.max(10, Math.round(H * 0.05));
  ctx.font = `${px}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#9a9a9a';
  ctx.fillText('素材なし', W / 2, H / 2);
}

function drawLayer(
  ctx: Ctx2D, layer: Layer, frame: Drawable | null, W: number, H: number,
  scale: number, quality: 'preview' | 'export', canFilter: boolean,
): void {
  const alpha = Math.max(0, Math.min(1, layer.alpha));
  if (alpha <= 0) return;
  const clip = clipRectPx(layer, W, H);
  if (clip && (clip.w <= 0 || clip.h <= 0)) return;
  ctx.save();
  try {
    ctx.globalAlpha = alpha;
    if (clip) {
      ctx.beginPath();
      ctx.rect(clip.x, clip.y, clip.w, clip.h);
      ctx.clip();
    }
    const { dx, dy } = offsetPx(layer, W, H);
    if (dx !== 0 || dy !== 0) ctx.translate(dx, dy);
    if (frame) {
      // offset は translate 済みなので含めない。トリミングは映像と一緒に動く
      const { full, visible } = layerRects(frame.width, frame.height, W, H, layer, false);
      if (visible.w > 0 && visible.h > 0 && full.w > 0 && full.h > 0) {
        const cropped = visible.w < full.w || visible.h < full.h;
        ctx.save();
        try {
          if (cropped) {
            ctx.beginPath();
            ctx.rect(visible.x, visible.y, visible.w, visible.h);
            ctx.clip();
          }
          const f = canFilter ? layerFilter(layer.effects, scale, quality) : 'none';
          if (canFilter) ctx.filter = f;
          frame.draw(ctx, full.x, full.y, full.w, full.h);
          if (canFilter) ctx.filter = 'none';
        } finally {
          ctx.restore();
        }
      }
    } else {
      drawPlaceholder(ctx, W, H, quality);
    }
    if (layer.blackOverlay > 0) {
      ctx.globalAlpha = alpha * Math.min(1, layer.blackOverlay);
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, W, H);
    }
  } finally {
    ctx.restore();
  }
}

export function createCompositor(opts: CompositorOptions = {}): Compositor {
  const blurScale = (size: RenderSize): number => {
    const ph = size.projectH ?? opts.projectHeight?.() ?? null;
    return ph && ph > 0 ? size.h / ph : 1;
  };
  return {
    render(ctx, plan: RenderPlan, frames, size: RenderSize, quality) {
      const W = size.w;
      const H = size.h;
      const canFilter = supportsFilter(ctx);
      const scale = blurScale(size);
      ctx.save();
      try {
        ctx.globalAlpha = 1;
        if (canFilter) ctx.filter = 'none';
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, W, H);
        for (const layer of plan.layers) {
          drawLayer(ctx, layer, frames.get(layer.clipId) ?? null, W, H, scale, quality, canFilter);
        }
        for (const s of plan.subtitles) drawSubtitle(ctx, s, size);
      } finally {
        ctx.restore();
      }
    },
    hitTestSubtitle(ctx, plan, size, x, y) {
      return hitSubtitle(ctx, plan.subtitles, size, x, y);
    },
    subtitleBounds(ctx, plan, size, id) {
      return subtitleBox(ctx, plan.subtitles, size, id);
    },
  };
}
