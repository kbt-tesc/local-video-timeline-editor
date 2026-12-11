import { describe, expect, it } from 'vitest';
import { ProjectFormatError, deserializeProject, serializeProject } from '../../src/model/serialize';
import { addSubtitle } from '../../src/model/subtitles';
import { setTransition } from '../../src/model/timeline';
import { S, threeClips } from './fixtures';

describe('serialize', () => {
  it('往復', () => {
    let p = setTransition(threeClips(), 'ca', { type: 'slide', durationUs: S, direction: 'up' });
    p = addSubtitle(p, S, 'x', { id: 's', style: { color: '#f00' } });
    expect(deserializeProject(serializeProject(p))).toEqual(p);
    expect(deserializeProject(JSON.parse(serializeProject(p, true)))).toEqual(p);
  });

  it('バージョン・形式チェック', () => {
    const p = threeClips();
    expect(() => deserializeProject('{')).toThrow(ProjectFormatError);
    expect(() => deserializeProject(JSON.stringify({ ...p, version: 2 }))).toThrow(/バージョン/);
    expect(() => deserializeProject('[]')).toThrow(ProjectFormatError);
    const broken = structuredClone(p);
    broken.mainTrack.clips[0].assetId = 'missing';
    expect(() => deserializeProject(JSON.stringify(broken))).toThrow(ProjectFormatError);
  });

  it('欠けた値を補い丸める', () => {
    const p = threeClips();
    const raw = JSON.parse(serializeProject(p));
    delete raw.subtitleDefaults;
    delete raw.subtitleTrack;
    raw.mainTrack.clips[0].speed = 99;
    const q = deserializeProject(raw);
    expect(q.subtitleDefaults).toEqual(p.subtitleDefaults);
    expect(q.subtitleTrack.items).toEqual([]);
    expect(q.mainTrack.clips[0].speed).toBe(4);
  });
});
