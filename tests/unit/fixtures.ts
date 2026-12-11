import { addAsset, appendClipFromAsset } from '../../src/model/timeline';
import { newProject } from '../../src/model/defaults';
import type { MediaAsset, Project } from '../../src/model/types';

export const S = 1_000_000;

export function asset(id: string, durationUs = 10 * S, extra: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id,
    name: `${id}.mp4`,
    size: 1000,
    lastModified: 0,
    durationUs,
    width: 1280,
    height: 720,
    rotation: 0,
    fps: 30,
    videoCodec: 'avc1.42001f',
    audioCodec: 'mp4a.40.2',
    hasAudio: true,
    decodable: true,
    ...extra,
  };
}

/** 素材 a(10s), b(8s), c(6s) をクリップ ca, cb, cc として並べたプロジェクト */
export function threeClips(): Project {
  let p = newProject();
  p = addAsset(p, asset('a', 10 * S));
  p = addAsset(p, asset('b', 8 * S));
  p = addAsset(p, asset('c', 6 * S));
  p = appendClipFromAsset(p, 'a', 'ca');
  p = appendClipFromAsset(p, 'b', 'cb');
  p = appendClipFromAsset(p, 'c', 'cc');
  return p;
}

export function ids(p: Project): string[] {
  return p.mainTrack.clips.map((c) => c.id);
}
