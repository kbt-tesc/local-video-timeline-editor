import { describe, expect, it } from 'vitest';
import { History } from '../../src/state/history';
import { createStore } from '../../src/state/store';
import { addSubtitle } from '../../src/model/subtitles';
import { deleteClip, duplicateClip, trimClip } from '../../src/model/timeline';
import { S, ids, threeClips } from './fixtures';

describe('History', () => {
  it('上限を超えたら古いものから捨てる', () => {
    const h = new History<number>(3);
    for (let i = 0; i < 5; i++) h.record(i, `op${i}`);
    expect(h.size.past).toBe(3);
    expect(h.undo(5)).toBe(4);
    expect(h.undo(4)).toBe(3);
    expect(h.undo(3)).toBe(2);
    expect(h.undo(2)).toBeNull();
    expect(h.redo(2)).toBe(3);
  });

  it('スナップショットは複製', () => {
    const h = new History<{ v: number }>();
    const o = { v: 1 };
    h.record(o, 'x');
    o.v = 2;
    expect(h.undo({ v: 3 })).toEqual({ v: 1 });
  });
});

describe('store', () => {
  it('commit / undo / redo', () => {
    const s = createStore(threeClips());
    expect(s.canUndo.value).toBe(false);
    s.commit(duplicateClip(s.project.value, 'ca', 'dup'), '複製');
    expect(ids(s.project.value)).toEqual(['ca', 'dup', 'cb', 'cc']);
    expect(s.canUndo.value).toBe(true);
    expect(s.undoLabel.value).toBe('複製');
    expect(s.durationUs.value).toBe(34 * S);
    expect(s.undo()).toBe(true);
    expect(ids(s.project.value)).toEqual(['ca', 'cb', 'cc']);
    expect(s.canRedo.value).toBe(true);
    expect(s.redo()).toBe(true);
    expect(ids(s.project.value)).toEqual(['ca', 'dup', 'cb', 'cc']);
    expect(s.redo()).toBe(false);
  });

  it('同じ参照の commit は履歴に積まない、新しい commit で redo は消える', () => {
    const s = createStore(threeClips());
    s.commit(deleteClip(s.project.value, 'nope'), 'noop');
    expect(s.canUndo.value).toBe(false);
    s.commit(deleteClip(s.project.value, 'cc'), 'del');
    s.undo();
    s.commit(deleteClip(s.project.value, 'cb'), 'del2');
    expect(s.canRedo.value).toBe(false);
  });

  it('preview は履歴に積まず commitPreview で 1 件', () => {
    const s = createStore(threeClips());
    const base = s.project.value;
    s.preview(trimClip(base, 'ca', { outUs: 9 * S }));
    s.preview(trimClip(base, 'ca', { outUs: 8 * S }));
    expect(s.isPreviewing.value).toBe(true);
    expect(s.canUndo.value).toBe(false);
    s.commitPreview('トリム');
    expect(s.isPreviewing.value).toBe(false);
    expect(s.project.value.mainTrack.clips[0].outUs).toBe(8 * S);
    s.undo();
    expect(s.project.value.mainTrack.clips[0].outUs).toBe(10 * S);
  });

  it('cancelPreview で元に戻る', () => {
    const s = createStore(threeClips());
    const base = s.project.value;
    s.preview(trimClip(base, 'ca', { outUs: 5 * S }));
    s.cancelPreview();
    expect(s.project.value).toBe(base);
    expect(s.canUndo.value).toBe(false);
  });

  it('undo で消えた選択は外す・最大 100 件', () => {
    const s = createStore(threeClips());
    s.commit(addSubtitle(s.project.value, 0, 'x', { id: 'sub' }), 'add');
    s.select({ kind: 'subtitle', id: 'sub' });
    s.undo();
    expect(s.selection.value).toBeNull();
    for (let i = 0; i < 120; i++) s.commit(addSubtitle(s.project.value, i * S, `t${i}`), 'add');
    let n = 0;
    while (s.undo()) n++;
    expect(n).toBe(100);
  });

  it('playhead と zoom の丸め', () => {
    const s = createStore(threeClips());
    s.setPlayhead(-5);
    expect(s.playheadUs.value).toBe(0);
    s.setPlayhead(1.6);
    expect(s.playheadUs.value).toBe(2);
    s.setZoom(1e9);
    expect(s.zoom.value).toBe(2000);
    s.setZoom(0);
    expect(s.zoom.value).toBe(5);
  });
});
