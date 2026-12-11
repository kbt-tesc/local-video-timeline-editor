// クリップの拡大縮小・移動・トリミング: モデル・描画計画・描画矩形・合成
import { describe, expect, it } from 'vitest';
import { resolveFrame } from '../../src/model/resolve';
import { deserializeProject, serializeProject } from '../../src/model/serialize';
import {
  duplicateClip,
  normalizeCrop,
  normalizeProject,
  normalizeTransform,
  splitAt,
  updateClip,
} from '../../src/model/timeline';
import type { Layer } from '../../src/model/types';
import { createCompositor, displaySize, intersectRect, layerRects } from '../../src/render';
import { mockCtx, mockFrame } from './render-mockctx';
import { S, threeClips } from './fixtures';

const W = 1920;
const H = 1080;

function layer(over: Partial<Layer> = {}): Layer {
  return {
    clipId: 'c1', assetId: 'a1', srcUs: 0, alpha: 1, blackOverlay: 0,
    offset: { x: 0, y: 0 }, effects: [], fit: 'contain', rotation: 0, ...over,
  };
}

describe('モデル: transform / crop', () => {
  it('新しいクリップは等倍・中央・トリミングなし', () => {
    const c = threeClips().mainTrack.clips[0];
    expect(c.transform).toEqual({ scale: 1, x: 0, y: 0 });
    expect(c.crop).toEqual({ l: 0, t: 0, r: 0, b: 0 });
  });

  it('古い保存データ（項目なし）は既定で補う', () => {
    const p = threeClips();
    const json = JSON.parse(serializeProject(p));
    for (const c of json.mainTrack.clips) {
      delete c.transform;
      delete c.crop;
    }
    const q = deserializeProject(json);
    for (const c of q.mainTrack.clips) {
      expect(c.transform).toEqual({ scale: 1, x: 0, y: 0 });
      expect(c.crop).toEqual({ l: 0, t: 0, r: 0, b: 0 });
    }
  });

  it('値の丸め: 拡大率 0.1〜8、位置 −2〜2、トリミングは各辺 0 以上・向かい合う合計 0.95 まで', () => {
    expect(normalizeTransform({ scale: 100, x: 5, y: -9 })).toEqual({ scale: 8, x: 2, y: -2 });
    expect(normalizeTransform({ scale: 0, x: NaN as number })).toEqual({ scale: 0.1, x: 0, y: 0 });
    expect(normalizeTransform(undefined)).toEqual({ scale: 1, x: 0, y: 0 });
    const c = normalizeCrop({ l: 0.6, r: 0.6, t: -1, b: 0.2 });
    expect(c.l + c.r).toBeCloseTo(0.95);
    expect(c.l).toBeCloseTo(c.r);
    expect(c.t).toBe(0);
    expect(c.b).toBeCloseTo(0.2);
    expect(normalizeCrop(null)).toEqual({ l: 0, t: 0, r: 0, b: 0 });
  });

  it('updateClip で設定でき、normalizeProject で丸まる', () => {
    let p = updateClip(threeClips(), 'ca', { transform: { scale: 2, x: 0.25, y: -0.1 }, crop: { l: 0.1, t: 0, r: 0.2, b: 0 } });
    const c = p.mainTrack.clips[0];
    expect(c.transform).toEqual({ scale: 2, x: 0.25, y: -0.1 });
    expect(c.crop).toEqual({ l: 0.1, t: 0, r: 0.2, b: 0 });
    p = normalizeProject({
      ...p,
      mainTrack: { clips: p.mainTrack.clips.map((x, i) => (i === 0 ? { ...x, transform: { scale: 99, x: 0, y: 0 } } : x)) },
    });
    expect(p.mainTrack.clips[0].transform.scale).toBe(8);
  });

  it('分割すると左右とも同じ transform / crop。複製も引き継ぐ（別オブジェクト）', () => {
    const base = updateClip(threeClips(), 'ca', { transform: { scale: 1.5, x: 0.1, y: 0.2 }, crop: { l: 0.1, t: 0.05, r: 0, b: 0.2 } });
    const sp = splitAt(base, 4 * S, 'right');
    const [l, r] = sp.mainTrack.clips;
    expect(r.id).toBe('right');
    expect(l.transform).toEqual({ scale: 1.5, x: 0.1, y: 0.2 });
    expect(r.transform).toEqual(l.transform);
    expect(r.crop).toEqual({ l: 0.1, t: 0.05, r: 0, b: 0.2 });
    expect(r.crop).toEqual(l.crop);
    expect(r.transform).not.toBe(l.transform);
    const dup = duplicateClip(base, 'ca', 'copy');
    const copy = dup.mainTrack.clips.find((c) => c.id === 'copy')!;
    expect(copy.transform).toEqual({ scale: 1.5, x: 0.1, y: 0.2 });
    expect(copy.crop).toEqual({ l: 0.1, t: 0.05, r: 0, b: 0.2 });
  });

  it('resolveFrame のレイヤーに transform / crop が入る', () => {
    const p = updateClip(threeClips(), 'ca', { transform: { scale: 0.5, x: -0.25, y: 0 }, crop: { l: 0, t: 0.1, r: 0, b: 0.1 } });
    const l = resolveFrame(p, 1 * S).layers[0];
    expect(l.transform).toEqual({ scale: 0.5, x: -0.25, y: 0 });
    expect(l.crop).toEqual({ l: 0, t: 0.1, r: 0, b: 0.1 });
  });
});

describe('layerRects', () => {
  it('既定は fitRect と同じ（full = visible）', () => {
    const r = layerRects(1280, 720, W, H, layer());
    expect(r.full).toEqual({ x: 0, y: 0, w: W, h: H });
    expect(r.visible).toEqual(r.full);
  });

  it('拡大縮小は自身の中心基準、位置は出力比で中心をずらす', () => {
    const r = layerRects(1280, 720, W, H, layer({ transform: { scale: 0.5, x: 0.25, y: -0.1 } }));
    expect(r.full.w).toBeCloseTo(W / 2);
    expect(r.full.h).toBeCloseTo(H / 2);
    expect(r.full.x + r.full.w / 2).toBeCloseTo(W / 2 + 0.25 * W);
    expect(r.full.y + r.full.h / 2).toBeCloseTo(H / 2 - 0.1 * H);
  });

  it('縦長素材の contain に拡大率を掛ける', () => {
    const r = layerRects(1080, 1920, W, H, layer({ transform: { scale: 2, x: 0, y: 0 } }));
    expect(r.full.h).toBeCloseTo(2 * H);
    expect(r.full.w).toBeCloseTo(2 * 607.5);
    expect(r.full.x + r.full.w / 2).toBeCloseTo(W / 2);
  });

  it('トリミングは full を変えず visible だけ削る', () => {
    const crop = { l: 0.1, t: 0.2, r: 0.3, b: 0 };
    const r = layerRects(1280, 720, W, H, layer({ crop }));
    expect(r.full).toEqual({ x: 0, y: 0, w: W, h: H });
    expect(r.visible.x).toBeCloseTo(0.1 * W);
    expect(r.visible.y).toBeCloseTo(0.2 * H);
    expect(r.visible.w).toBeCloseTo(0.6 * W);
    expect(r.visible.h).toBeCloseTo(0.8 * H);
  });

  it('トランジションの offset を足す（includeOffset=false なら足さない）', () => {
    const l = layer({ offset: { x: -0.5, y: 0 }, transform: { scale: 1, x: 0.1, y: 0 } });
    const a = layerRects(1280, 720, W, H, l);
    expect(a.full.x).toBeCloseTo(-0.5 * W + 0.1 * W);
    const b = layerRects(1280, 720, W, H, l, false);
    expect(b.full.x).toBeCloseTo(0.1 * W);
  });

  it('display px で計算しても比率は同じ（線形）', () => {
    const l = layer({ transform: { scale: 1.3, x: 0.2, y: 0.1 }, crop: { l: 0.1, t: 0, r: 0, b: 0.25 } });
    const big = layerRects(1080, 1920, W, H, l).visible;
    const small = layerRects(1080, 1920, W / 4, H / 4, l).visible;
    expect(small.x * 4).toBeCloseTo(big.x);
    expect(small.y * 4).toBeCloseTo(big.y);
    expect(small.w * 4).toBeCloseTo(big.w);
    expect(small.h * 4).toBeCloseTo(big.h);
  });

  it('intersectRect と displaySize', () => {
    expect(intersectRect({ x: -10, y: 5, w: 30, h: 30 }, { x: 0, y: 0, w: 15, h: 100 })).toEqual({ x: 0, y: 5, w: 15, h: 30 });
    expect(intersectRect({ x: 0, y: 0, w: 5, h: 5 }, { x: 10, y: 10, w: 5, h: 5 }).w).toBe(0);
    expect(displaySize({ width: 1920, height: 1080, rotation: 90 })).toEqual({ w: 1080, h: 1920 });
    expect(displaySize({ width: 1920, height: 1080, rotation: 180 })).toEqual({ w: 1920, h: 1080 });
    expect(displaySize(undefined)).toEqual({ w: 0, h: 0 });
  });
});

describe('合成: transform / crop', () => {
  const comp = createCompositor();
  const size = { w: W, h: H };

  it('拡大縮小・移動した矩形に描く。トリミングなしなら clip しない', () => {
    const m = mockCtx();
    const f = mockFrame(1280, 720);
    comp.render(m.ctx, { layers: [layer({ transform: { scale: 0.5, x: 0.25, y: 0 } })], subtitles: [] },
      new Map([['c1', f as any]]), size, 'export');
    expect(f.draws[0].args).toEqual([W / 2 - W / 4 + 0.25 * W, H / 4, W / 2, H / 2]);
    expect(m.ops().includes('clip')).toBe(false);
    expect(m.depth()).toBe(0);
  });

  it('トリミングは見える部分に clip して、フレーム全体の矩形に描く', () => {
    const m = mockCtx();
    const f = mockFrame(1280, 720);
    comp.render(m.ctx, { layers: [layer({ crop: { l: 0.25, t: 0, r: 0, b: 0.5 } })], subtitles: [] },
      new Map([['c1', f as any]]), size, 'export');
    const rect = m.calls.find((c) => c.op === 'rect')!;
    expect(rect.args).toEqual([0.25 * W, 0, 0.75 * W, 0.5 * H]);
    expect(f.draws[0].args).toEqual([0, 0, W, H]);
    expect(m.ops().filter((o) => o === 'clip')).toHaveLength(1);
    expect(m.depth()).toBe(0);
  });

  it('ワイプの clip と併用: 先にワイプ、次にトリミング', () => {
    const m = mockCtx();
    const f = mockFrame(1280, 720);
    comp.render(m.ctx, {
      layers: [layer({ clipRect: { x0: 0, x1: 0.5, y0: 0, y1: 1 }, crop: { l: 0, t: 0.1, r: 0, b: 0 } })],
      subtitles: [],
    }, new Map([['c1', f as any]]), size, 'export');
    const rects = m.calls.filter((c) => c.op === 'rect');
    expect(rects).toHaveLength(2);
    expect(rects[0].args).toEqual([0, 0, 0.5 * W, H]);
    expect(rects[1].args[1]).toBeCloseTo(0.1 * H);
    expect(m.ops().filter((o) => o === 'clip')).toHaveLength(2);
  });

  it('黒フェードの黒はトリミングに関係なく全面', () => {
    const m = mockCtx();
    const f = mockFrame(1280, 720);
    comp.render(m.ctx, {
      layers: [layer({ blackOverlay: 0.5, crop: { l: 0.2, t: 0.2, r: 0.2, b: 0.2 }, transform: { scale: 0.5, x: 0, y: 0 } })],
      subtitles: [],
    }, new Map([['c1', f as any]]), size, 'export');
    const fills = m.calls.filter((c) => c.op === 'fillRect');
    expect(fills[fills.length - 1].args).toEqual([0, 0, W, H]);
    // 黒を塗る時点ではトリミングの clip は restore 済み（save/restore の深さが外側に戻っている）
    const ops = m.ops();
    const lastFill = ops.lastIndexOf('fillRect');
    const opens = ops.slice(0, lastFill).filter((o) => o === 'save').length;
    const closes = ops.slice(0, lastFill).filter((o) => o === 'restore').length;
    expect(opens - closes).toBe(2); // render の save + レイヤーの save
  });

  it('全部隠れる（幅 0）なら描かない', () => {
    const f = mockFrame(1280, 720);
    comp.render(mockCtx().ctx, { layers: [layer({ transform: { scale: 0, x: 0, y: 0 } })], subtitles: [] },
      new Map([['c1', f as any]]), size, 'export');
    expect(f.draws).toHaveLength(0);
  });
});
