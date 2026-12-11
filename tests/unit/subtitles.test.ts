import { describe, expect, it } from 'vitest';
import { defaultSubtitleStyle, newProject } from '../../src/model/defaults';
import {
  addSubtitle,
  deleteSubtitle,
  importSubtitles,
  moveSubtitle,
  resolveStyle,
  sortSubtitles,
  updateSubtitle,
  updateSubtitleDefaults,
} from '../../src/model/subtitles';
import { S } from './fixtures';

describe('subtitles', () => {
  it('追加は既定 3 秒・開始順', () => {
    let p = addSubtitle(newProject(), 5 * S, undefined, { id: 'b' });
    p = addSubtitle(p, 1 * S, 'first', { id: 'a' });
    expect(p.subtitleTrack.items.map((s) => s.id)).toEqual(['a', 'b']);
    expect(p.subtitleTrack.items[1]).toMatchObject({ text: '字幕', durationUs: 3 * S });
  });

  it('更新・移動・削除', () => {
    let p = addSubtitle(newProject(), 1 * S, 'x', { id: 'a' });
    p = addSubtitle(p, 2 * S, 'y', { id: 'b' });
    p = updateSubtitle(p, 'a', { text: 'X', durationUs: 10, style: { color: '#ff0000' } });
    expect(p.subtitleTrack.items[0]).toMatchObject({ text: 'X', durationUs: 100_000, style: { color: '#ff0000' } });
    p = updateSubtitle(p, 'a', { style: { x: 2 } });
    expect(p.subtitleTrack.items[0].style).toEqual({ color: '#ff0000', x: 1 });
    p = moveSubtitle(p, 'a', 5 * S);
    expect(p.subtitleTrack.items.map((s) => s.id)).toEqual(['b', 'a']);
    p = moveSubtitle(p, 'a', -3);
    expect(p.subtitleTrack.items[0]).toMatchObject({ id: 'a', startUs: 0 });
    p = deleteSubtitle(p, 'a');
    expect(p.subtitleTrack.items.map((s) => s.id)).toEqual(['b']);
    expect(deleteSubtitle(p, 'zzz')).toBe(p);
  });

  it('sortSubtitles は安定', () => {
    const base = newProject();
    const p = {
      ...base,
      subtitleTrack: {
        items: [
          { id: '1', text: '', startUs: 5, durationUs: S },
          { id: '2', text: '', startUs: 1, durationUs: S },
          { id: '3', text: '', startUs: 5, durationUs: S },
        ],
      },
    };
    expect(sortSubtitles(p).subtitleTrack.items.map((s) => s.id)).toEqual(['2', '1', '3']);
  });

  it('resolveStyle と既定スタイル', () => {
    expect(resolveStyle(defaultSubtitleStyle)).toEqual(defaultSubtitleStyle);
    expect(resolveStyle(defaultSubtitleStyle, { align: 'left', fontSize: 9 })).toMatchObject({ align: 'left', fontSize: 0.5 });
    expect(defaultSubtitleStyle.fontFamily).toBe("'Hiragino Sans','Yu Gothic UI','Meiryo','Noto Sans CJK JP',sans-serif");
    expect([defaultSubtitleStyle.x, defaultSubtitleStyle.y]).toEqual([0.5, 0.88]);
    const p = updateSubtitleDefaults(newProject(), { color: '#ffff00' });
    expect(p.subtitleDefaults.color).toBe('#ffff00');
  });

  it('importSubtitles', () => {
    let p = addSubtitle(newProject(), 0, 'keep', { id: 'k' });
    p = importSubtitles(p, [{ startUs: 2 * S, durationUs: S, text: 'a' }]);
    expect(p.subtitleTrack.items.map((s) => s.text)).toEqual(['keep', 'a']);
    p = importSubtitles(p, [{ startUs: 0, durationUs: S, text: 'b' }], 'replace');
    expect(p.subtitleTrack.items.map((s) => s.text)).toEqual(['b']);
  });
});
