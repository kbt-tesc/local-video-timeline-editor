import { describe, expect, it } from 'vitest';
import { filterString, gainAtTime, resolveAudioGains, resolveFrame, transitionGain } from '../../src/model/resolve';
import { addSubtitle, updateSubtitle } from '../../src/model/subtitles';
import { addAsset, setFade, setTransition, updateClip } from '../../src/model/timeline';
import type { Project, Transition } from '../../src/model/types';
import { S, asset, threeClips } from './fixtures';

// ca: 0..10s, cb: 8..16s（2s 重なり）
function withT(t: Omit<Transition, 'durationUs'>): Project {
  return setTransition(threeClips(), 'ca', { ...t, durationUs: 2 * S });
}
const MID = 9 * S; // 重なり区間の中央 p=0.5

describe('resolveFrame 基本', () => {
  it('単独クリップ', () => {
    const plan = resolveFrame(threeClips(), 12 * S);
    expect(plan.layers).toHaveLength(1);
    const l = plan.layers[0];
    expect(l).toMatchObject({ clipId: 'cb', assetId: 'b', srcUs: 2 * S, alpha: 1, blackOverlay: 0, offset: { x: 0, y: 0 }, fit: 'contain', rotation: 0 });
    expect(l.clipRect).toBeUndefined();
  });

  it('範囲外は空', () => {
    expect(resolveFrame(threeClips(), 24 * S).layers).toEqual([]);
    expect(resolveFrame(threeClips(), -1).layers).toEqual([]);
  });

  it('効果と回転を引き継ぐ', () => {
    let p = addAsset(threeClips(), asset('a', 10 * S, { rotation: 90 }));
    p = updateClip(p, 'ca', { effects: [{ type: 'blur', px: 4 }], fit: 'cover' });
    const l = resolveFrame(p, S).layers[0];
    expect(l.effects).toEqual([{ type: 'blur', px: 4 }]);
    expect(l.fit).toBe('cover');
    expect(l.rotation).toBe(90);
  });
});

describe('トランジション', () => {
  it('crossfade: A α=1、その上に B α=p', () => {
    const { layers } = resolveFrame(withT({ type: 'crossfade' }), MID);
    expect(layers.map((l) => l.clipId)).toEqual(['ca', 'cb']);
    expect(layers[0].alpha).toBe(1);
    expect(layers[1].alpha).toBeCloseTo(0.5, 6);
    expect(layers[1].srcUs).toBe(1 * S);
    expect(layers[0].srcUs).toBe(9 * S);
    expect(resolveFrame(withT({ type: 'crossfade' }), 8 * S + S / 2).layers[1].alpha).toBeCloseTo(0.25, 6);
  });

  it('dipToBlack: 前半は A に黒 2p、後半は B に黒 2(1-p)', () => {
    const p = withT({ type: 'dipToBlack' });
    const a = resolveFrame(p, 8 * S + S / 2).layers; // p=0.25
    expect(a).toHaveLength(1);
    expect(a[0].clipId).toBe('ca');
    expect(a[0].blackOverlay).toBeCloseTo(0.5, 6);
    const b = resolveFrame(p, 9 * S + S / 2).layers; // p=0.75
    expect(b[0].clipId).toBe('cb');
    expect(b[0].blackOverlay).toBeCloseTo(0.5, 6);
    expect(resolveFrame(p, MID).layers[0]).toMatchObject({ clipId: 'cb', blackOverlay: 1 });
  });

  it('wipe: 既定 right は x∈[0,p]、方向ごとの矩形', () => {
    const rect = (dir?: Transition['direction']) =>
      resolveFrame(withT({ type: 'wipe', direction: dir }), 8 * S + S / 2).layers[1].clipRect;
    expect(resolveFrame(withT({ type: 'wipe' }), MID).layers[0].clipRect).toBeUndefined();
    expect(rect()).toEqual({ x0: 0, x1: 0.25, y0: 0, y1: 1 });
    expect(rect('left')).toEqual({ x0: 0.75, x1: 1, y0: 0, y1: 1 });
    expect(rect('down')).toEqual({ x0: 0, x1: 1, y0: 0, y1: 0.25 });
    expect(rect('up')).toEqual({ x0: 0, x1: 1, y0: 0.75, y1: 1 });
  });

  it('slide: 既定 left は A x=-p、B x=1-p', () => {
    const off = (dir?: Transition['direction']) =>
      resolveFrame(withT({ type: 'slide', direction: dir }), 8 * S + S / 2).layers.map((l) => l.offset);
    expect(off()).toEqual([{ x: -0.25, y: 0 }, { x: 0.75, y: 0 }]);
    expect(off('right')).toEqual([{ x: 0.25, y: 0 }, { x: -0.75, y: 0 }]);
    expect(off('up')).toEqual([{ x: 0, y: -0.25 }, { x: 0, y: 0.75 }]);
    expect(off('down')).toEqual([{ x: 0, y: 0.25 }, { x: 0, y: -0.75 }]);
  });
});

describe('フェード', () => {
  it('映像 α にフェードを掛ける', () => {
    const p = setFade(threeClips(), 'ca', { inUs: 2 * S, outUs: 4 * S });
    expect(resolveFrame(p, 0).layers[0].alpha).toBe(0);
    expect(resolveFrame(p, 1 * S).layers[0].alpha).toBeCloseTo(0.5, 6);
    expect(resolveFrame(p, 5 * S).layers[0].alpha).toBe(1);
    expect(resolveFrame(p, 8 * S).layers[0].alpha).toBeCloseTo(0.5, 6);
  });

  it('トランジション中は fade と p を掛け合わせる', () => {
    let p = withT({ type: 'crossfade' });
    p = setFade(p, 'cb', { inUs: 4 * S });
    const b = resolveFrame(p, MID).layers[1];
    expect(b.alpha).toBeCloseTo(0.25 * 0.5, 6);
  });
});

describe('字幕', () => {
  it('表示中の字幕を既定スタイルとマージして返す', () => {
    let p = addSubtitle(threeClips(), 1 * S, 'こんにちは', { id: 's1' });
    p = addSubtitle(p, 2 * S, '上', { id: 's2', style: { fontSize: 0.1, y: 0.2 } });
    const subs = resolveFrame(p, 2.5 * S).subtitles;
    expect(subs.map((s) => s.id)).toEqual(['s1', 's2']);
    expect(subs[0].style).toEqual(p.subtitleDefaults);
    expect(subs[1].style.fontSize).toBe(0.1);
    expect(subs[1].style.y).toBe(0.2);
    expect(subs[1].style.x).toBe(0.5);
    expect(subs[1].alpha).toBe(1);
    expect(resolveFrame(p, 4 * S).subtitles.map((s) => s.id)).toEqual(['s2']);
    expect(resolveFrame(p, 5 * S).subtitles).toEqual([]);
    p = updateSubtitle(p, 's2', { style: { y: undefined } });
    expect(resolveFrame(p, 2.5 * S).subtitles[1].style.y).toBe(0.88);
  });
});

describe('resolveAudioGains', () => {
  it('トランジションなしは平坦で volume 倍', () => {
    const p = updateClip(threeClips(), 'cb', { volume: 0.5 });
    const envs = resolveAudioGains(p);
    expect(envs.map((e) => e.clipId)).toEqual(['ca', 'cb', 'cc']);
    const e = envs[1];
    expect(e).toMatchObject({ startUs: 10 * S, durUs: 8 * S, srcInUs: 0, srcOutUs: 8 * S, speed: 1, assetId: 'b' });
    expect(e.points[0].tUs).toBe(10 * S);
    expect(e.points.at(-1)!.tUs).toBe(18 * S);
    expect(e.points.every((pt) => pt.gain === 0.5)).toBe(true);
  });

  it('crossfade は等パワー（中央で両方 cos(π/4)）', () => {
    const envs = resolveAudioGains(withT({ type: 'crossfade' }));
    expect(gainAtTime(envs[0], MID)).toBeCloseTo(Math.SQRT1_2, 6);
    expect(gainAtTime(envs[1], MID)).toBeCloseTo(Math.SQRT1_2, 6);
    expect(gainAtTime(envs[0], 10 * S)).toBeCloseTo(0, 6);
    expect(gainAtTime(envs[1], 8 * S)).toBeCloseTo(0, 6);
    expect(gainAtTime(envs[0], 5 * S)).toBe(1);
    // 区間内の任意点でもパワーはほぼ 1
    const t = 8 * S + 0.3 * 2 * S;
    const pw = gainAtTime(envs[0], t) ** 2 + gainAtTime(envs[1], t) ** 2;
    expect(pw).toBeGreaterThan(0.98);
    expect(pw).toBeLessThan(1.02);
  });

  it('dipToBlack は線形で中央 0', () => {
    const envs = resolveAudioGains(withT({ type: 'dipToBlack' }));
    expect(gainAtTime(envs[0], MID)).toBeCloseTo(0, 6);
    expect(gainAtTime(envs[1], MID)).toBeCloseTo(0, 6);
    expect(gainAtTime(envs[0], 8 * S + S / 2)).toBeCloseTo(0.5, 6);
    expect(gainAtTime(envs[1], 9 * S + S / 2)).toBeCloseTo(0.5, 6);
  });

  it('フェードを gain に掛ける', () => {
    const envs = resolveAudioGains(setFade(threeClips(), 'ca', { inUs: 2 * S, outUs: 2 * S }));
    expect(gainAtTime(envs[0], 0)).toBe(0);
    expect(gainAtTime(envs[0], 1 * S)).toBeCloseTo(0.5, 6);
    expect(gainAtTime(envs[0], 10 * S)).toBe(0);
  });

  it('ミュート・音声なしは含めない', () => {
    let p = updateClip(threeClips(), 'ca', { muted: true });
    p = addAsset(p, asset('c', 6 * S, { hasAudio: false }));
    expect(resolveAudioGains(p).map((e) => e.clipId)).toEqual(['cb']);
  });

  it('transitionGain の表', () => {
    expect(transitionGain('wipe', 0.5, 'A')).toBeCloseTo(Math.SQRT1_2);
    expect(transitionGain('slide', 1, 'B')).toBeCloseTo(1);
    expect(transitionGain('dipToBlack', 0.25, 'A')).toBeCloseTo(0.5);
    expect(transitionGain('dipToBlack', 0.25, 'B')).toBe(0);
  });
});

describe('filterString', () => {
  it('ctx.filter 文字列を作る', () => {
    expect(filterString([])).toBe('none');
    expect(
      filterString([
        { type: 'brightness', value: 1.2 },
        { type: 'contrast', value: 1 },
        { type: 'grayscale', value: 0.5 },
        { type: 'blur', px: 4 },
      ]),
    ).toBe('brightness(1.2) grayscale(0.5) blur(4px)');
    expect(filterString([{ type: 'blur', px: 4 }], 0.5)).toBe('blur(2px)');
    expect(filterString([{ type: 'sepia', value: 0 }])).toBe('none');
  });
});
