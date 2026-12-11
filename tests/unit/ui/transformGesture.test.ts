import { describe, expect, it } from 'vitest';
import {
  cropByHandle,
  handleCursor,
  handlePoint,
  handleSigns,
  hitHandle,
  moveTransform,
  pinchScale,
  placeVisible,
  pinchTransform,
  scaleAbout,
  scaleByHandle,
  showCorners,
  snapPos,
} from '../../../src/ui/logic/transformGesture';
import { layerRects } from '../../../src/render/geometry';
import type { ClipCrop, ClipTransform } from '../../../src/model/types';

const W = 800;
const H = 450;
const T0: ClipTransform = { scale: 1, x: 0, y: 0 };
const C0: ClipCrop = { l: 0, t: 0, r: 0, b: 0 };

/** 16:9 素材を W×H のプレビューに置いたときの見える枠と中心 */
function geom(t: ClipTransform, crop: ClipCrop = C0) {
  const r = layerRects(1280, 720, W, H, { fit: 'contain', transform: t, crop, offset: { x: 0, y: 0 } });
  return { ...r, center: { x: r.full.x + r.full.w / 2, y: r.full.y + r.full.h / 2 } };
}

describe('つまみ', () => {
  it('向きと位置', () => {
    expect(handleSigns('se')).toEqual({ sx: 1, sy: 1 });
    expect(handleSigns('n')).toEqual({ sx: 0, sy: -1 });
    expect(handleSigns('w')).toEqual({ sx: -1, sy: 0 });
    const r = { x: 10, y: 20, w: 100, h: 50 };
    expect(handlePoint(r, 'nw')).toEqual({ x: 10, y: 20 });
    expect(handlePoint(r, 'e')).toEqual({ x: 110, y: 45 });
    expect(handlePoint(r, 's')).toEqual({ x: 60, y: 70 });
  });

  it('四隅は枠が十分大きいときだけ（タッチはさらに大きく）', () => {
    expect(showCorners({ x: 0, y: 0, w: 200, h: 100 }, false)).toBe(true);
    expect(showCorners({ x: 0, y: 0, w: 200, h: 80 }, false)).toBe(false);
    expect(showCorners({ x: 0, y: 0, w: 200, h: 120 }, true)).toBe(false);
    expect(showCorners({ x: 0, y: 0, w: 200, h: 140 }, true)).toBe(true);
  });

  it('当たり判定: 角 → 辺 → 内側 → 外', () => {
    const r = { x: 100, y: 100, w: 200, h: 100 };
    const o = { tol: 7, corners: true, edges: true };
    expect(hitHandle(r, 103, 98, o)).toBe('nw');
    expect(hitHandle(r, 302, 204, o)).toBe('se');
    expect(hitHandle(r, 200, 101, o)).toBe('n');
    expect(hitHandle(r, 150, 199, o)).toBe('s');
    expect(hitHandle(r, 296, 150, o)).toBe('e');
    expect(hitHandle(r, 200, 150, o)).toBe('inside');
    expect(hitHandle(r, 50, 50, o)).toBeNull();
    // 角なし: 角の位置は辺になる
    expect(hitHandle(r, 103, 98, { ...o, corners: false })).toBe('n');
    // 辺なし（移動の道具）: 内側だけ
    expect(hitHandle(r, 200, 101, { tol: 7, corners: false, edges: false })).toBe('inside');
    // タッチの当たり幅（22px = 44px 四方）
    expect(hitHandle(r, 200, 80, { ...o, tol: 22 })).toBe('n');
  });

  it('カーソル', () => {
    expect(handleCursor('inside', 'transform')).toBe('move');
    expect(handleCursor('inside', 'crop')).toBe('');
    expect(handleCursor('e', 'transform')).toBe('ew-resize');
    expect(handleCursor('ne', 'crop')).toBe('nesw-resize');
    expect(handleCursor(null, 'transform')).toBe('');
  });
});

describe('移動', () => {
  it('表示 px を出力比に', () => {
    expect(moveTransform(T0, 80, -45, W, H)).toEqual({ scale: 1, x: 0.1, y: -0.1 });
  });
  it('範囲 −2〜2 に収める', () => {
    expect(moveTransform({ scale: 2, x: 1.9, y: 0 }, 800, 0, W, H).x).toBe(2);
  });
  it('中央吸着', () => {
    expect(snapPos(0.004, 0.01)).toEqual({ value: 0, snapped: true });
    expect(snapPos(0.02, 0.01)).toEqual({ value: 0.02, snapped: false });
  });
});

describe('拡大縮小（つまみ）', () => {
  it('右辺を左へ半分: 0.5 倍、左辺は動かない', () => {
    const g = geom(T0);
    const t = scaleByHandle(T0, 'e', -W / 2, 0, g.visible, g.center, W, H);
    expect(t.scale).toBeCloseTo(0.5);
    const g2 = geom(t);
    expect(g2.visible.x).toBeCloseTo(g.visible.x);
    expect(g2.visible.y + g2.visible.h / 2).toBeCloseTo(g.visible.y + g.visible.h / 2);
    expect(g2.visible.w).toBeCloseTo(W / 2);
  });

  it('上辺を上へ: 拡大、下辺が固定', () => {
    const t0 = { scale: 0.5, x: 0, y: 0 };
    const g = geom(t0);
    const t = scaleByHandle(t0, 'n', 0, -g.visible.h / 2, g.visible, g.center, W, H);
    expect(t.scale).toBeCloseTo(0.75);
    const g2 = geom(t);
    expect(g2.visible.y + g2.visible.h).toBeCloseTo(g.visible.y + g.visible.h);
  });

  it('右下の角: 対角線方向の移動で倍率、左上が固定', () => {
    const t0 = { scale: 0.5, x: 0.1, y: 0.05 };
    const g = geom(t0);
    const t = scaleByHandle(t0, 'se', g.visible.w, g.visible.h, g.visible, g.center, W, H);
    expect(t.scale).toBeCloseTo(1);
    const g2 = geom(t);
    expect(g2.visible.x).toBeCloseTo(g.visible.x);
    expect(g2.visible.y).toBeCloseTo(g.visible.y);
  });

  it('トリミング中でも見える枠の反対側が固定', () => {
    const crop = { l: 0.2, t: 0.1, r: 0.1, b: 0.3 };
    const g = geom(T0, crop);
    const t = scaleByHandle(T0, 'nw', 30, 20, g.visible, g.center, W, H);
    const g2 = geom(t, crop);
    expect(g2.visible.x + g2.visible.w).toBeCloseTo(g.visible.x + g.visible.w);
    expect(g2.visible.y + g2.visible.h).toBeCloseTo(g.visible.y + g.visible.h);
    expect(t.scale).toBeLessThan(1);
  });

  it('倍率は 0.1〜8 に収め、そのときも基準点は固定', () => {
    const g = geom(T0);
    const t = scaleByHandle(T0, 'w', W * 5, 0, g.visible, g.center, W, H);
    expect(t.scale).toBe(0.1);
    const g2 = geom(t);
    expect(g2.visible.x + g2.visible.w).toBeCloseTo(g.visible.x + g.visible.w);
    expect(scaleAbout(T0, 100, { x: 0, y: 0 }, g.center, W, H).scale).toBe(8);
  });
});

describe('ピンチ', () => {
  it('指の間隔 2 倍で 2 倍、中点の下の点は動かない', () => {
    const t0 = { scale: 0.5, x: 0, y: 0 };
    const g = geom(t0);
    const a = { x: 300, y: 200 };
    const b = { x: 400, y: 260 };
    const m = { x: 350, y: 230 };
    const a2 = { x: m.x + (a.x - m.x) * 2, y: m.y + (a.y - m.y) * 2 };
    const b2 = { x: m.x + (b.x - m.x) * 2, y: m.y + (b.y - m.y) * 2 };
    const t = pinchTransform(t0, [a, b], [a2, b2], g.center, W, H);
    expect(t.scale).toBeCloseTo(1);
    // 中点が映像のどこにあったか（full 内の比率）が変わらない
    const g2 = geom(t);
    expect((m.x - g2.full.x) / g2.full.w).toBeCloseTo((m.x - g.full.x) / g.full.w);
    expect((m.y - g2.full.y) / g2.full.h).toBeCloseTo((m.y - g.full.y) / g.full.h);
  });

  it('間隔が同じで中点が動けば平行移動だけ', () => {
    const t = pinchTransform(T0, [{ x: 100, y: 100 }, { x: 200, y: 100 }], [{ x: 180, y: 145 }, { x: 280, y: 145 }], geom(T0).center, W, H);
    expect(t.scale).toBeCloseTo(1);
    expect(t.x).toBeCloseTo(80 / W);
    expect(t.y).toBeCloseTo(45 / H);
  });

  it('開始時の指が重なっていたら倍率は変えない', () => {
    const t = pinchTransform(T0, [{ x: 100, y: 100 }, { x: 100, y: 100 }], [{ x: 0, y: 100 }, { x: 300, y: 100 }], geom(T0).center, W, H);
    expect(t.scale).toBe(1);
  });
});

describe('トリミング（つまみ）', () => {
  it('左辺を右へ: l が増える。右辺を左へ: r が増える', () => {
    expect(cropByHandle(C0, 'w', 80, 0, 800, 450).l).toBeCloseTo(0.1);
    expect(cropByHandle(C0, 'e', -160, 0, 800, 450).r).toBeCloseTo(0.2);
    expect(cropByHandle(C0, 'n', 0, 45, 800, 450).t).toBeCloseTo(0.1);
    expect(cropByHandle(C0, 's', 0, -90, 800, 450).b).toBeCloseTo(0.2);
  });
  it('角は 2 辺', () => {
    const c = cropByHandle(C0, 'ne', -80, 45, 800, 450);
    expect(c.r).toBeCloseTo(0.1);
    expect(c.t).toBeCloseTo(0.1);
    expect(c.l).toBe(0);
    expect(c.b).toBe(0);
  });
  it('0 未満にしない・向かいの辺との合計 0.95 まで', () => {
    expect(cropByHandle(C0, 'w', -100, 0, 800, 450).l).toBe(0);
    const c = cropByHandle({ l: 0, t: 0, r: 0.5, b: 0 }, 'w', 800, 0, 800, 450);
    expect(c.l).toBeCloseTo(0.45);
    expect(c.r).toBe(0.5);
    const d = cropByHandle({ l: 0, t: 0.9, r: 0, b: 0 }, 's', 0, -450, 800, 450);
    expect(d.b).toBeCloseTo(0.05);
  });
});

describe('2 本指の移動と拡大縮小', () => {
  it('指の間隔の変化が小さいうちは拡大縮小しない', () => {
    expect(pinchScale(1, 0.08)).toBe(1);
    expect(pinchScale(1.05, 0.08)).toBe(1);
    expect(pinchScale(0.95, 0.08)).toBe(1);
  });
  it('境目を越えると超えた分だけ拡大縮小し、倍率は飛ばない', () => {
    expect(pinchScale(1.08, 0.08)).toBeCloseTo(1, 6);
    expect(pinchScale(1.08 * 1.5, 0.08)).toBeCloseTo(1.5, 6);
    expect(pinchScale(0.92, 0.08)).toBeCloseTo(1, 6);
    expect(pinchScale(0.92 * 0.5, 0.08)).toBeCloseTo(0.5, 6);
    expect(pinchScale(2, 0)).toBe(2);
    expect(pinchScale(NaN, 0.08)).toBe(1);
  });
  it('2 本指をそろえて動かすと、倍率は変えずに動いた分だけ移動する', () => {
    const t = pinchTransform(T0, [{ x: 100, y: 100 }, { x: 200, y: 100 }], [{ x: 160, y: 130 }, { x: 263, y: 130 }], geom(T0).center, W, H, 0.08);
    expect(t.scale).toBeCloseTo(T0.scale, 6);
    expect(t.x).toBeCloseTo(T0.x + 61.5 / W, 6);
    expect(t.y).toBeCloseTo(T0.y + 30 / H, 6);
  });
});

describe('中央に揃える・画面にフィット', () => {
  // 1920×1080 の映像を 1920×1080 に出す
  const base = { fit: 'contain' as const, transform: { scale: 1.5, x: 0.3, y: -0.2 }, crop: { l: 0.2, r: 0, t: 0, b: 0.1 } };
  it('中央に揃える: 拡大率はそのまま、見えている部分の中心が画面の中央に来る', () => {
    const r = placeVisible(1920, 1080, 1920, 1080, base, 'center');
    expect(r.transform.scale).toBe(1.5);
    const full = layerRects(1920, 1080, 1920, 1080, { ...base, transform: r.transform, offset: { x: 0, y: 0 } }).visible;
    expect(full.x + full.w / 2).toBeCloseTo(960, 6);
    expect(full.y + full.h / 2).toBeCloseTo(540, 6);
  });
  it('画面にフィット: 見えている部分がはみ出さず、縦か横がちょうど画面いっぱいになる', () => {
    const r = placeVisible(1920, 1080, 1920, 1080, { ...base, fit: 'cover' }, 'fit');
    expect(r.fit).toBe('contain');
    const v = layerRects(1920, 1080, 1920, 1080, { fit: r.fit, transform: r.transform, crop: base.crop, offset: { x: 0, y: 0 } }).visible;
    expect(v.x).toBeGreaterThanOrEqual(-1e-6);
    expect(v.y).toBeGreaterThanOrEqual(-1e-6);
    expect(v.x + v.w).toBeLessThanOrEqual(1920 + 1e-6);
    expect(v.y + v.h).toBeLessThanOrEqual(1080 + 1e-6);
    expect(Math.max(v.w / 1920, v.h / 1080)).toBeCloseTo(1, 6);
    expect(v.x + v.w / 2).toBeCloseTo(960, 6);
    expect(v.y + v.h / 2).toBeCloseTo(540, 6);
  });
  it('縦長の映像を横長の画面にフィットすると、高さいっぱいになる', () => {
    const r = placeVisible(1080, 1920, 1920, 1080, { fit: 'contain', transform: { scale: 0.5, x: 0.1, y: 0 }, crop: { l: 0, r: 0, t: 0, b: 0 } }, 'fit');
    expect(r.transform).toEqual({ scale: 1, x: 0, y: 0 });
  });
});
