// 字幕のレイアウトと描画。描画・当たり判定・選択枠で同じレイアウト関数を使う。
import type { Ctx2D } from '../engine/interfaces';
import type { ResolvedSubtitle } from '../model/types';
import type { Rect } from './geometry';

export const LINE_HEIGHT = 1.25;
/** 背景・当たり判定の余白（fontPx 比） */
export const PAD_X = 0.35;
export const PAD_Y = 0.12;
export const RADIUS = 0.25;

export interface SubtitleLine {
  text: string;
  /** fillText の x（textAlign に対応する基準点） */
  x: number;
  /** 行の中心 y（textBaseline = 'middle'） */
  y: number;
  width: number;
}

export interface SubtitleLayout {
  font: string;
  fontPx: number;
  lineHeight: number;
  textAlign: CanvasTextAlign;
  lines: SubtitleLine[];
  /** 文字ブロック（余白なし） */
  block: Rect;
  /** 余白込みの矩形（背景・当たり判定・選択枠） */
  box: Rect;
}

export function fontString(fontPx: number, family: string): string {
  return `${Math.max(1, Math.round(fontPx * 100) / 100)}px ${family || 'sans-serif'}`;
}

export function splitLines(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split('\n');
}

/** 字幕ブロックのレイアウト。ctx.font を設定して measureText する（状態は呼び出し側で save/restore） */
export function layoutSubtitle(ctx: Ctx2D, sub: ResolvedSubtitle, size: { w: number; h: number }): SubtitleLayout {
  const st = sub.style;
  const fontPx = Math.max(1, st.fontSize * size.h);
  const lineHeight = fontPx * LINE_HEIGHT;
  const font = fontString(fontPx, st.fontFamily);
  ctx.font = font;
  const texts = splitLines(sub.text);
  const widths = texts.map((t) => (t ? ctx.measureText(t).width : 0));
  const blockW = Math.max(0, ...widths);
  const blockH = texts.length * lineHeight;
  const cx = st.x * size.w;
  const cy = st.y * size.h;
  const left = cx - blockW / 2;
  const top = cy - blockH / 2;
  const textAlign: CanvasTextAlign = st.align === 'left' ? 'left' : st.align === 'right' ? 'right' : 'center';
  const ax = st.align === 'left' ? left : st.align === 'right' ? left + blockW : cx;
  const lines = texts.map((text, i) => ({ text, x: ax, y: top + (i + 0.5) * lineHeight, width: widths[i] }));
  const padX = fontPx * PAD_X;
  const padY = fontPx * PAD_Y;
  const block = { x: left, y: top, w: blockW, h: blockH };
  // 空文字でも選択できるよう最小幅を持たせる
  const bw = Math.max(blockW, fontPx * 0.5);
  const box = { x: cx - bw / 2 - padX, y: top - padY, w: bw + padX * 2, h: blockH + padY * 2 };
  return { font, fontPx, lineHeight, textAlign, lines, block, box };
}

function roundRectPath(ctx: Ctx2D, r: Rect, radius: number): void {
  const rad = Math.max(0, Math.min(radius, r.w / 2, r.h / 2));
  const { x, y, w, h } = r;
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.arcTo(x + w, y, x + w, y + rad, rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.arcTo(x + w, y + h, x + w - rad, y + h, rad);
  ctx.lineTo(x + rad, y + h);
  ctx.arcTo(x, y + h, x, y + h - rad, rad);
  ctx.lineTo(x, y + rad);
  ctx.arcTo(x, y, x + rad, y, rad);
  ctx.closePath();
}

export function drawSubtitle(ctx: Ctx2D, sub: ResolvedSubtitle, size: { w: number; h: number }): void {
  if (!(sub.alpha > 0) || sub.text.trim() === '') return;
  const st = sub.style;
  ctx.save();
  try {
    const L = layoutSubtitle(ctx, sub, size);
    ctx.globalAlpha = Math.min(1, sub.alpha);
    if (st.bgOpacity > 0) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, sub.alpha) * Math.min(1, st.bgOpacity);
      ctx.fillStyle = '#000000';
      roundRectPath(ctx, L.box, L.fontPx * RADIUS);
      ctx.fill();
      ctx.restore();
    }
    ctx.font = L.font;
    ctx.textAlign = L.textAlign;
    ctx.textBaseline = 'middle';
    const lw = L.fontPx * st.strokeWidth * 2;
    if (lw > 0) {
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      ctx.lineWidth = lw;
      ctx.strokeStyle = st.strokeColor;
      for (const ln of L.lines) if (ln.text) ctx.strokeText(ln.text, ln.x, ln.y);
    }
    ctx.fillStyle = st.color;
    for (const ln of L.lines) if (ln.text) ctx.fillText(ln.text, ln.x, ln.y);
  } finally {
    ctx.restore();
  }
}

function measure(ctx: Ctx2D, sub: ResolvedSubtitle, size: { w: number; h: number }): Rect {
  ctx.save();
  try {
    return layoutSubtitle(ctx, sub, size).box;
  } finally {
    ctx.restore();
  }
}

export function subtitleBox(ctx: Ctx2D, subs: ResolvedSubtitle[], size: { w: number; h: number }, id: string): Rect | null {
  const s = subs.find((x) => x.id === id);
  return s ? measure(ctx, s, size) : null;
}

/** 後に描いたもの（配列の後ろ）を優先 */
export function hitSubtitle(ctx: Ctx2D, subs: ResolvedSubtitle[], size: { w: number; h: number }, x: number, y: number): string | null {
  for (let i = subs.length - 1; i >= 0; i--) {
    const r = measure(ctx, subs[i], size);
    if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return subs[i].id;
  }
  return null;
}
