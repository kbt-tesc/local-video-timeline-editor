import { describe, expect, it } from 'vitest';
import { addSubtitle } from '../../src/model/subtitles';
import {
  addAsset,
  clipAt,
  deleteClip,
  duplicateClip,
  insertClipFromAsset,
  layout,
  moveClip,
  normalizeProject,
  setFade,
  setSpeed,
  setTransition,
  splitAt,
  srcTime,
  trimClip,
  updateClip,
} from '../../src/model/timeline';
import { newProject } from '../../src/model/defaults';
import { S, asset, ids, threeClips } from './fixtures';

describe('layout', () => {
  it('並べたクリップの開始位置と全長', () => {
    const l = layout(threeClips().mainTrack);
    expect(l.starts).toEqual([0, 10 * S, 18 * S]);
    expect(l.durs).toEqual([10 * S, 8 * S, 6 * S]);
    expect(l.totalUs).toBe(24 * S);
  });

  it('トランジション分だけ重なる', () => {
    const p = setTransition(threeClips(), 'ca', { type: 'crossfade', durationUs: S });
    const l = layout(p.mainTrack);
    expect(l.starts).toEqual([0, 9 * S, 17 * S]);
    expect(l.totalUs).toBe(23 * S);
  });

  it('速度で長さが変わる', () => {
    const p = setSpeed(threeClips(), 'ca', 2);
    expect(layout(p.mainTrack).durs[0]).toBe(5 * S);
  });

  it('空トラック', () => {
    expect(layout({ clips: [] })).toEqual({ starts: [], durs: [], totalUs: 0 });
  });
});

describe('clipAt / srcTime', () => {
  it('時刻からクリップとソース時刻', () => {
    const p = threeClips();
    const hit = clipAt(p, 12 * S)!;
    expect(hit.clip.id).toBe('cb');
    expect(hit.srcUs).toBe(2 * S);
    expect(hit.inOverlap).toBe(false);
    expect(clipAt(p, 24 * S)).toBeNull();
  });

  it('速度とイン点を考慮', () => {
    let p = trimClip(threeClips(), 'cb', { inUs: 1 * S });
    p = setSpeed(p, 'cb', 2);
    const hit = clipAt(p, 11 * S)!;
    expect(hit.clip.id).toBe('cb');
    expect(hit.srcUs).toBe(1 * S + 2 * S);
    expect(srcTime(hit.clip, hit.startUs, hit.startUs + 100 * S)).toBe(hit.clip.outUs - 1);
  });

  it('重なり区間は A を返し inOverlap', () => {
    const p = setTransition(threeClips(), 'ca', { type: 'crossfade', durationUs: 2 * S });
    const hit = clipAt(p, 9 * S)!;
    expect(hit.clip.id).toBe('ca');
    expect(hit.inOverlap).toBe(true);
  });
});

describe('duplicateClip', () => {
  it('直後に挿入して後続がずれる', () => {
    const p = duplicateClip(threeClips(), 'cb', 'cb2');
    expect(ids(p)).toEqual(['ca', 'cb', 'cb2', 'cc']);
    expect(layout(p.mainTrack).starts).toEqual([0, 10 * S, 18 * S, 26 * S]);
    expect(p.mainTrack.clips[2].assetId).toBe('b');
  });

  it('トランジションは複製側へ移る', () => {
    let p = setTransition(threeClips(), 'cb', { type: 'wipe', durationUs: S, direction: 'left' });
    p = duplicateClip(p, 'cb', 'cb2');
    expect(p.mainTrack.clips[1].transitionToNext).toBeUndefined();
    expect(p.mainTrack.clips[2].transitionToNext).toEqual({ type: 'wipe', durationUs: S, direction: 'left' });
  });

  it('効果などは独立したコピー', () => {
    let p = updateClip(threeClips(), 'cb', { effects: [{ type: 'sepia', value: 0.5 }] });
    p = duplicateClip(p, 'cb', 'cb2');
    expect(p.mainTrack.clips[2].effects).toEqual([{ type: 'sepia', value: 0.5 }]);
    expect(p.mainTrack.clips[2].effects).not.toBe(p.mainTrack.clips[1].effects);
  });

  it('挿入点以降の字幕を dur(copy) ずらす', () => {
    let p = threeClips();
    p = addSubtitle(p, 5 * S, 'before', { id: 's1' });
    p = addSubtitle(p, 19 * S, 'after', { id: 's2' });
    p = duplicateClip(p, 'cb', 'cb2');
    const st = Object.fromEntries(p.subtitleTrack.items.map((s) => [s.id, s.startUs]));
    expect(st.s1).toBe(5 * S);
    expect(st.s2).toBe(27 * S);
  });

  it('rippleSubtitles=false なら字幕は動かない', () => {
    let p = { ...threeClips(), rippleSubtitles: false };
    p = addSubtitle(p, 19 * S, 'after', { id: 's2' });
    p = duplicateClip(p, 'cb', 'cb2');
    expect(p.subtitleTrack.items[0].startUs).toBe(19 * S);
  });

  it('入力を変更しない', () => {
    const p = threeClips();
    const before = structuredClone(p);
    duplicateClip(p, 'ca');
    expect(p).toEqual(before);
  });
});

describe('splitAt', () => {
  it('2 分割して属性を振り分ける', () => {
    let p = setFade(threeClips(), 'cb', { inUs: S, outUs: S });
    p = setTransition(p, 'cb', { type: 'crossfade', durationUs: S });
    p = splitAt(p, 13 * S, 'cbR');
    expect(ids(p)).toEqual(['ca', 'cb', 'cbR', 'cc']);
    const [, l, r] = p.mainTrack.clips;
    expect([l.inUs, l.outUs, l.fadeInUs, l.fadeOutUs]).toEqual([0, 3 * S, S, 0]);
    expect(l.transitionToNext).toBeUndefined();
    expect([r.inUs, r.outUs, r.fadeInUs, r.fadeOutUs]).toEqual([3 * S, 8 * S, 0, S]);
    expect(r.transitionToNext).toEqual({ type: 'crossfade', durationUs: S });
    expect(layout(p.mainTrack).totalUs).toBe(23 * S);
  });

  it('速度付きクリップはソース時刻で分割', () => {
    let p = setSpeed(threeClips(), 'ca', 2); // 0..5s
    p = splitAt(p, 2 * S, 'r');
    expect(p.mainTrack.clips[0].outUs).toBe(4 * S);
    expect(p.mainTrack.clips[1].inUs).toBe(4 * S);
  });

  it('重なり区間・境界では分割しない', () => {
    const p = setTransition(threeClips(), 'ca', { type: 'crossfade', durationUs: 2 * S });
    expect(splitAt(p, 9 * S)).toBe(p);
    const q = threeClips();
    expect(splitAt(q, 10 * S)).toBe(q); // cb の先頭
    expect(splitAt(q, 99 * S)).toBe(q);
  });
});

describe('deleteClip', () => {
  it('リップル削除して前クリップのトランジションを消す', () => {
    let p = setTransition(threeClips(), 'ca', { type: 'crossfade', durationUs: S });
    p = deleteClip(p, 'cb');
    expect(ids(p)).toEqual(['ca', 'cc']);
    expect(p.mainTrack.clips[0].transitionToNext).toBeUndefined();
    expect(layout(p.mainTrack).starts).toEqual([0, 10 * S]);
  });

  it('字幕を後続の移動量（トランジションなしなら -dur）だけずらす', () => {
    let p = addSubtitle(threeClips(), 20 * S, 'x', { id: 's' });
    p = addSubtitle(p, 3 * S, 'y', { id: 't' });
    p = deleteClip(p, 'cb');
    const st = Object.fromEntries(p.subtitleTrack.items.map((s) => [s.id, s.startUs]));
    expect(st.s).toBe(12 * S);
    expect(st.t).toBe(3 * S);
  });

  it('存在しない ID は同じ参照', () => {
    const p = threeClips();
    expect(deleteClip(p, 'nope')).toBe(p);
  });
});

describe('trimClip', () => {
  it('イン/アウトを変えると後続がずれる', () => {
    const p = trimClip(threeClips(), 'ca', { inUs: 2 * S, outUs: 7 * S });
    expect(p.mainTrack.clips[0].inUs).toBe(2 * S);
    expect(p.mainTrack.clips[0].outUs).toBe(7 * S);
    expect(layout(p.mainTrack).starts).toEqual([0, 5 * S, 13 * S]);
  });

  it('素材長と最短長で止める', () => {
    let p = trimClip(threeClips(), 'ca', { outUs: 99 * S });
    expect(p.mainTrack.clips[0].outUs).toBe(10 * S);
    p = trimClip(p, 'ca', { inUs: 99 * S });
    const c = p.mainTrack.clips[0];
    expect(c.outUs).toBe(10 * S);
    expect(c.outUs - c.inUs).toBe(40_000);
    p = trimClip(p, 'ca', { inUs: -5 });
    expect(p.mainTrack.clips[0].inUs).toBe(0);
  });

  it('字幕もリップル', () => {
    let p = addSubtitle(threeClips(), 11 * S, 'x', { id: 's' });
    p = trimClip(p, 'ca', { outUs: 8 * S });
    expect(p.subtitleTrack.items[0].startUs).toBe(9 * S);
  });
});

describe('moveClip', () => {
  it('並べ替え', () => {
    expect(ids(moveClip(threeClips(), 0, 2))).toEqual(['cb', 'cc', 'ca']);
    expect(ids(moveClip(threeClips(), 2, 0))).toEqual(['cc', 'ca', 'cb']);
    const p = threeClips();
    expect(moveClip(p, 1, 1)).toBe(p);
  });

  it('動かしたクリップと前クリップのトランジションを消す', () => {
    let p = setTransition(threeClips(), 'ca', { type: 'crossfade', durationUs: S });
    p = setTransition(p, 'cb', { type: 'slide', durationUs: S });
    // cb を末尾へ: 旧位置の前（ca→cb）と新位置の前（cc→cb）が消える
    p = moveClip(p, 1, 2);
    expect(ids(p)).toEqual(['ca', 'cc', 'cb']);
    expect(p.mainTrack.clips[0].transitionToNext).toBeUndefined();
    expect(p.mainTrack.clips[1].transitionToNext).toBeUndefined();
    // 最後のクリップのトランジションは normalize で消える
    expect(p.mainTrack.clips[2].transitionToNext).toBeUndefined();
  });

  it('動かしたクリップ自身のトランジションは残る', () => {
    let p = setTransition(threeClips(), 'ca', { type: 'crossfade', durationUs: S });
    p = moveClip(p, 0, 1);
    expect(ids(p)).toEqual(['cb', 'ca', 'cc']);
    expect(p.mainTrack.clips[0].transitionToNext).toBeUndefined();
    expect(p.mainTrack.clips[1].transitionToNext?.type).toBe('crossfade');
  });
});

describe('setSpeed / normalize', () => {
  it('速度は 0.25〜4 に丸める', () => {
    expect(setSpeed(threeClips(), 'ca', 10).mainTrack.clips[0].speed).toBe(4);
    expect(setSpeed(threeClips(), 'ca', 0.01).mainTrack.clips[0].speed).toBe(0.25);
    expect(setSpeed(threeClips(), 'ca', NaN).mainTrack.clips[0].speed).toBe(1);
  });

  it('速度変更で後続と字幕がずれる', () => {
    let p = addSubtitle(threeClips(), 12 * S, 'x', { id: 's' });
    p = setSpeed(p, 'ca', 0.5);
    expect(layout(p.mainTrack).starts[1]).toBe(20 * S);
    expect(p.subtitleTrack.items[0].startUs).toBe(22 * S);
  });

  it('音量・フェードを丸める', () => {
    let p = updateClip(threeClips(), 'cc', { volume: 5 });
    expect(p.mainTrack.clips[2].volume).toBe(2);
    p = setFade(p, 'cc', { inUs: 6 * S, outUs: 6 * S }); // dur 6s
    const c = p.mainTrack.clips[2];
    expect(c.fadeInUs + c.fadeOutUs).toBeLessThanOrEqual(6 * S);
    expect(c.fadeInUs).toBe(3 * S);
  });
});

describe('setTransition の制約', () => {
  it('d <= min(durA, durB) * 0.5', () => {
    const p = setTransition(threeClips(), 'cb', { type: 'crossfade', durationUs: 10 * S });
    expect(p.mainTrack.clips[1].transitionToNext?.durationUs).toBe(3 * S); // min(8,6)/2
  });

  it('最後のクリップには付かない・0 以下は解除', () => {
    expect(setTransition(threeClips(), 'cc', { type: 'crossfade', durationUs: S }).mainTrack.clips[2].transitionToNext).toBeUndefined();
    expect(setTransition(threeClips(), 'ca', { type: 'crossfade', durationUs: 0 }).mainTrack.clips[0].transitionToNext).toBeUndefined();
    let p = setTransition(threeClips(), 'ca', { type: 'crossfade', durationUs: S });
    p = setTransition(p, 'ca', undefined);
    expect(p.mainTrack.clips[0].transitionToNext).toBeUndefined();
  });

  it('トリムで短くなると丸め直す', () => {
    let p = setTransition(threeClips(), 'ca', { type: 'crossfade', durationUs: 4 * S });
    expect(p.mainTrack.clips[0].transitionToNext?.durationUs).toBe(4 * S);
    p = trimClip(p, 'cb', { outUs: 2 * S });
    expect(p.mainTrack.clips[0].transitionToNext?.durationUs).toBe(1 * S);
  });

  it('不正な direction は落とす', () => {
    const p = setTransition(threeClips(), 'ca', { type: 'wipe', durationUs: S, direction: 'diag' as never });
    expect(p.mainTrack.clips[0].transitionToNext).toEqual({ type: 'wipe', durationUs: S });
  });
});

describe('アセット', () => {
  it('最初のアセットで解像度と fps を採用（回転考慮）', () => {
    const p = addAsset(newProject(), asset('v', S, { width: 1920, height: 1080, rotation: 90, fps: 60 }));
    expect([p.width, p.height, p.fps]).toEqual([1080, 1920, 60]);
    const q = addAsset(p, asset('w', S, { width: 640, height: 480 }));
    expect([q.width, q.height]).toEqual([1080, 1920]);
  });

  it('insertClipFromAsset は指定位置に挿入し前のトランジションを消す', () => {
    let p = setTransition(threeClips(), 'ca', { type: 'crossfade', durationUs: S });
    p = addSubtitle(p, 20 * S, 'x', { id: 's' });
    p = insertClipFromAsset(p, 'c', 1, 'new');
    expect(ids(p)).toEqual(['ca', 'new', 'cb', 'cc']);
    expect(p.mainTrack.clips[0].transitionToNext).toBeUndefined();
    expect(layout(p.mainTrack).starts).toEqual([0, 10 * S, 16 * S, 24 * S]);
    // 旧 cb 開始(9s)以降の字幕は cb の移動量(+7s)だけずれる
    expect(p.subtitleTrack.items[0].startUs).toBe(27 * S);
  });

  it('normalizeProject は冪等', () => {
    const p = setTransition(threeClips(), 'ca', { type: 'crossfade', durationUs: S });
    expect(normalizeProject(normalizeProject(p))).toEqual(normalizeProject(p));
  });
});
