import { describe, expect, it } from 'vitest';
import { applyTransition } from '../../src/model/resolve';
import { defaultSubtitleStyle } from '../../src/model/defaults';
import type { Layer, RenderPlan, ResolvedSubtitle, SubtitleStyle } from '../../src/model/types';
import { clipRectPx, createCompositor, fitRect, layerFilter, layoutSubtitle, offsetPx, supportsFilter } from '../../src/render';
import { mockCtx, mockFrame } from './render-mockctx';

const W = 1920;
const H = 1080;
const size = { w: W, h: H };

function layer(over: Partial<Layer> = {}): Layer {
  return {
    clipId: 'c1', assetId: 'a1', srcUs: 0, alpha: 1, blackOverlay: 0,
    offset: { x: 0, y: 0 }, effects: [], fit: 'contain', rotation: 0, ...over,
  };
}

function sub(id: string, text: string, style: Partial<SubtitleStyle> = {}): ResolvedSubtitle {
  return { id, text, alpha: 1, style: { ...defaultSubtitleStyle, ...style } };
}

describe('fitRect', () => {
  it('contain: 縦長 9:16 を 16:9 に → 左右に余白', () => {
    const r = fitRect(1080, 1920, W, H, 'contain');
    expect(r.h).toBeCloseTo(1080);
    expect(r.w).toBeCloseTo(607.5);
    expect(r.x).toBeCloseTo((W - 607.5) / 2);
    expect(r.y).toBeCloseTo(0);
  });
  it('cover: 縦長を 16:9 に → 幅いっぱい・上下はみ出し', () => {
    const r = fitRect(1080, 1920, W, H, 'cover');
    expect(r.w).toBeCloseTo(1920);
    expect(r.h).toBeCloseTo(3413.333, 2);
    expect(r.x).toBeCloseTo(0);
    expect(r.y).toBeCloseTo((H - r.h) / 2);
  });
  it('同じアスペクトなら全面', () => {
    expect(fitRect(1280, 720, W, H, 'contain')).toEqual({ x: 0, y: 0, w: W, h: H });
    expect(fitRect(1280, 720, W, H, 'cover')).toEqual({ x: 0, y: 0, w: W, h: H });
  });
  it('サイズ 0 は全面', () => {
    expect(fitRect(0, 0, W, H, 'contain')).toEqual({ x: 0, y: 0, w: W, h: H });
  });
});

describe('トランジションの幾何', () => {
  const a = layer({ clipId: 'A' });
  const b = layer({ clipId: 'B' });
  it('wipe right: p=0.3 で B は x∈[0, 0.3W]', () => {
    const [, lb] = applyTransition({ type: 'wipe', durationUs: 1, direction: 'right' }, 0.3, a, b);
    const r = clipRectPx(lb, W, H)!;
    expect(r.x).toBeCloseTo(0);
    expect(r.w).toBeCloseTo(0.3 * W);
    expect(r.h).toBeCloseTo(H);
  });
  it('wipe up: p=0.25 で B は下 1/4', () => {
    const [, lb] = applyTransition({ type: 'wipe', durationUs: 1, direction: 'up' }, 0.25, a, b);
    const r = clipRectPx(lb, W, H)!;
    expect(r.y).toBeCloseTo(0.75 * H);
    expect(r.h).toBeCloseTo(0.25 * H);
  });
  it('clipRect なしは null', () => {
    expect(clipRectPx(layer(), W, H)).toBeNull();
  });
  it('slide left: A は −pW、B は (1−p)W', () => {
    const [la, lb] = applyTransition({ type: 'slide', durationUs: 1 }, 0.4, a, b);
    expect(offsetPx(la, W, H).dx).toBeCloseTo(-0.4 * W);
    expect(offsetPx(lb, W, H).dx).toBeCloseTo(0.6 * W);
    expect(offsetPx(lb, W, H).dy).toBe(0);
  });
  it('slide down: 縦方向に px 換算', () => {
    const [la, lb] = applyTransition({ type: 'slide', durationUs: 1, direction: 'down' }, 0.5, a, b);
    expect(offsetPx(la, W, H).dy).toBeCloseTo(0.5 * H);
    expect(offsetPx(lb, W, H).dy).toBeCloseTo(-0.5 * H);
  });
});

describe('render', () => {
  const comp = createCompositor();

  it('背景黒 → レイヤー描画、save/restore が釣り合う', () => {
    const m = mockCtx();
    const f = mockFrame(1280, 720);
    const plan: RenderPlan = { layers: [layer({ alpha: 0.5 })], subtitles: [] };
    comp.render(m.ctx, plan, new Map([['c1', f as any]]), size, 'export');
    const first = m.calls.find((c) => c.op === 'fillRect')!;
    expect(first.args).toEqual([0, 0, W, H]);
    expect(first.state.fill).toBe('#000000');
    expect(f.draws).toHaveLength(1);
    expect(f.draws[0].args).toEqual([0, 0, W, H]);
    expect(f.draws[0].alpha).toBe(0.5);
    expect(m.depth()).toBe(0);
    expect(m.ops().filter((o) => o === 'save').length).toBe(m.ops().filter((o) => o === 'restore').length);
    expect(f.closed).toBe(false); // close は呼び出し側の責任
  });

  it('filter: 効果を適用し、blur は出力/プロジェクトでスケール、preview は半分', () => {
    const effects = [{ type: 'blur' as const, px: 10 }, { type: 'brightness' as const, value: 1.2 }];
    const f1 = mockFrame(1280, 720);
    comp.render(mockCtx().ctx, { layers: [layer({ effects })], subtitles: [] }, new Map([['c1', f1 as any]]),
      { w: 960, h: 540, projectH: 1080 } as any, 'export');
    expect(f1.draws[0].filter).toBe('blur(5px) brightness(1.2)');
    const f2 = mockFrame(1280, 720);
    comp.render(mockCtx().ctx, { layers: [layer({ effects })], subtitles: [] }, new Map([['c1', f2 as any]]),
      { w: 960, h: 540, projectH: 1080 } as any, 'preview');
    expect(f2.draws[0].filter).toBe('blur(2.5px) brightness(1.2)');
    expect(layerFilter([], 1, 'preview')).toBe('none');
  });

  it('createCompositor の projectHeight を使う', () => {
    const c = createCompositor({ projectHeight: () => 2160 });
    const f = mockFrame(1280, 720);
    c.render(mockCtx().ctx, { layers: [layer({ effects: [{ type: 'blur', px: 8 }] })], subtitles: [] },
      new Map([['c1', f as any]]), size, 'export');
    expect(f.draws[0].filter).toBe('blur(4px)');
  });

  it('filter 非対応 ctx でも落ちず効果なしで描く', () => {
    const m = mockCtx({ filter: false });
    expect(supportsFilter(m.ctx)).toBe(false);
    const f = mockFrame(1280, 720);
    comp.render(m.ctx, { layers: [layer({ effects: [{ type: 'sepia', value: 1 }] })], subtitles: [] },
      new Map([['c1', f as any]]), size, 'export');
    expect(f.draws).toHaveLength(1);
    expect(m.ops().includes('set:filter')).toBe(false);
  });

  it('wipe: clip → 描画、clip 矩形は出力 px', () => {
    const m = mockCtx();
    const f = mockFrame(1280, 720);
    comp.render(m.ctx, { layers: [layer({ clipRect: { x0: 0, x1: 0.25, y0: 0, y1: 1 } })], subtitles: [] },
      new Map([['c1', f as any]]), size, 'export');
    const ops = m.ops();
    const rect = m.calls.find((c) => c.op === 'rect')!;
    expect(rect.args).toEqual([0, 0, W * 0.25, H]);
    expect(ops.indexOf('clip')).toBeLessThan(ops.lastIndexOf('restore'));
    expect(f.draws).toHaveLength(1);
  });

  it('slide: translate してから描く', () => {
    const m = mockCtx();
    const f = mockFrame(1280, 720);
    comp.render(m.ctx, { layers: [layer({ offset: { x: -0.5, y: 0 } })], subtitles: [] },
      new Map([['c1', f as any]]), size, 'export');
    const tr = m.calls.find((c) => c.op === 'translate')!;
    expect(tr.args).toEqual([-W / 2, 0]);
  });

  it('blackOverlay: フレームの後に黒を重ねる', () => {
    const m = mockCtx();
    const f = mockFrame(1280, 720);
    comp.render(m.ctx, { layers: [layer({ alpha: 0.8, blackOverlay: 0.5 })], subtitles: [] },
      new Map([['c1', f as any]]), size, 'export');
    const fills = m.calls.filter((c) => c.op === 'fillRect');
    expect(fills).toHaveLength(2);
    expect(fills[1].state.fill).toBe('#000000');
    expect(fills[1].state.alpha).toBeCloseTo(0.4);
  });

  it('frame null: preview はグレー＋文言、export は黒', () => {
    const m = mockCtx();
    comp.render(m.ctx, { layers: [layer()], subtitles: [] }, new Map([['c1', null]]), size, 'preview');
    expect(m.calls.filter((c) => c.op === 'fillRect')[1].state.fill).toBe('#2a2a2a');
    expect(m.calls.find((c) => c.op === 'fillText')!.args[0]).toBe('素材なし');
    const e = mockCtx();
    comp.render(e.ctx, { layers: [layer()], subtitles: [] }, new Map(), size, 'export');
    expect(e.calls.filter((c) => c.op === 'fillRect')[1].state.fill).toBe('#000000');
    expect(e.ops().includes('fillText')).toBe(false);
  });

  it('字幕: 背景 → stroke → fill の順、lineWidth と alpha', () => {
    const m = mockCtx();
    const s = { ...sub('s1', '一行目\n二行目', { fontSize: 0.05, strokeWidth: 0.1, bgOpacity: 0.5 }), alpha: 0.7 };
    comp.render(m.ctx, { layers: [], subtitles: [s] }, new Map(), size, 'export');
    const ops = m.ops();
    expect(ops.indexOf('fill')).toBeLessThan(ops.indexOf('strokeText'));
    expect(ops.filter((o) => o === 'strokeText')).toHaveLength(2);
    expect(ops.filter((o) => o === 'fillText')).toHaveLength(2);
    expect(ops.lastIndexOf('strokeText')).toBeLessThan(ops.indexOf('fillText'));
    const lw = m.calls.filter((c) => c.op === 'set:lineWidth').pop()!;
    expect(lw.args[0]).toBeCloseTo(0.05 * H * 0.1 * 2);
    const bg = m.calls.find((c) => c.op === 'fill')!;
    expect(bg.state.alpha).toBeCloseTo(0.35);
    expect(m.calls.find((c) => c.op === 'fillText')!.state.alpha).toBeCloseTo(0.7);
    expect(m.depth()).toBe(0);
  });
});

describe('字幕レイアウトと当たり判定', () => {
  it('行数・中心・行高 1.25', () => {
    const { ctx } = mockCtx();
    const L = layoutSubtitle(ctx, sub('s', 'ab\nabcd\nx', { fontSize: 0.1, x: 0.5, y: 0.8, align: 'center' }), size);
    const fp = 0.1 * H;
    expect(L.lines).toHaveLength(3);
    expect(L.lineHeight).toBeCloseTo(fp * 1.25);
    expect(L.block.h).toBeCloseTo(3 * fp * 1.25);
    expect(L.block.w).toBeCloseTo(4 * fp * 0.5);
    expect(L.block.x + L.block.w / 2).toBeCloseTo(0.5 * W);
    expect(L.block.y + L.block.h / 2).toBeCloseTo(0.8 * H);
    expect(L.lines[1].y).toBeCloseTo(0.8 * H); // 3 行の中央行がブロック中心
    expect(L.lines.every((l) => l.x === 0.5 * W)).toBe(true);
    expect(L.box.x + L.box.w / 2).toBeCloseTo(0.5 * W);
  });

  it('align left/right の基準 x', () => {
    const { ctx } = mockCtx();
    const l = layoutSubtitle(ctx, sub('s', 'ab\nabcd', { fontSize: 0.1, align: 'left', x: 0.5 }), size);
    expect(l.textAlign).toBe('left');
    expect(l.lines[0].x).toBeCloseTo(l.block.x);
    const r = layoutSubtitle(ctx, sub('s', 'ab\nabcd', { fontSize: 0.1, align: 'right', x: 0.5 }), size);
    expect(r.textAlign).toBe('right');
    expect(r.lines[0].x).toBeCloseTo(r.block.x + r.block.w);
  });

  it('CRLF も改行扱い', () => {
    const { ctx } = mockCtx();
    expect(layoutSubtitle(ctx, sub('s', 'a\r\nb'), size).lines).toHaveLength(2);
  });

  it('当たり判定は後勝ち、外れは null、bounds と一致', () => {
    const comp = createCompositor();
    const { ctx } = mockCtx();
    const plan: RenderPlan = {
      layers: [],
      subtitles: [sub('under', 'abcdefgh', { x: 0.5, y: 0.5 }), sub('over', 'ab', { x: 0.5, y: 0.5 }), sub('far', 'xy', { x: 0.1, y: 0.1 })],
    };
    expect(comp.hitTestSubtitle(ctx, plan, size, W / 2, H / 2)).toBe('over');
    const ub = comp.subtitleBounds(ctx, plan, size, 'under')!;
    const ob = comp.subtitleBounds(ctx, plan, size, 'over')!;
    // under だけの領域（over の外側）
    const x = (ub.x + ob.x) / 2;
    expect(comp.hitTestSubtitle(ctx, plan, size, x, H / 2)).toBe('under');
    expect(comp.hitTestSubtitle(ctx, plan, size, 0.1 * W, 0.1 * H)).toBe('far');
    expect(comp.hitTestSubtitle(ctx, plan, size, W - 1, H - 1)).toBeNull();
    expect(comp.subtitleBounds(ctx, plan, size, 'none')).toBeNull();
  });
});
