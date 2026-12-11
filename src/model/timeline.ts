// タイムライン編集（spec 1章）。すべて純関数で、新しい Project を返す（入力は変更しない）。
// 何も変わらない操作（存在しない ID・分割できない位置など）は入力と同じ参照を返す。
import { MIN_CLIP_US, newClipFromAsset, newId } from './defaults';
import { clamp, clipDur, normalizeProject, normalizeSpeed } from './normalize';
import type { Clip, MediaAsset, Project, TrackLayout, Transition, Us, VideoTrack } from './types';

export {
  clamp,
  clipDur,
  normalizeClip,
  normalizeClips,
  normalizeCrop,
  normalizeEffect,
  normalizeProject,
  normalizeSpeed,
  normalizeSubtitle,
  normalizeSubtitleStyle,
  normalizeTransition,
  normalizeTransform,
} from './normalize';

// ---------------------------------------------------------------- 位置計算

export function layout(track: VideoTrack): TrackLayout {
  const starts: Us[] = [];
  const durs: Us[] = [];
  let s = 0;
  let totalUs = 0;
  track.clips.forEach((c, i) => {
    const d = clipDur(c);
    starts.push(s);
    durs.push(d);
    totalUs = Math.max(totalUs, s + d);
    if (i < track.clips.length - 1) s = s + d - (c.transitionToNext?.durationUs ?? 0);
  });
  return { starts, durs, totalUs };
}

export function projectDurationUs(p: Project): Us {
  return layout(p.mainTrack).totalUs;
}

export interface ClipHit {
  index: number;
  clip: Clip;
  startUs: Us;
  durUs: Us;
  srcUs: Us;
  /** 前後のクリップとのトランジション重なり区間内か */
  inOverlap: boolean;
}

/**
 * 時刻 tUs を含むクリップ（区間 [start, start+dur)）。
 * トランジションの重なり区間では先行クリップ（A）を返し、inOverlap = true。
 */
export function clipAt(p: Project, tUs: Us): ClipHit | null {
  const clips = p.mainTrack.clips;
  const { starts, durs } = layout(p.mainTrack);
  for (let i = 0; i < clips.length; i++) {
    if (tUs >= starts[i] && tUs < starts[i] + durs[i]) {
      const inNext = i + 1 < clips.length && tUs >= starts[i + 1];
      const inPrev = i > 0 && tUs < starts[i - 1] + durs[i - 1];
      return {
        index: i,
        clip: clips[i],
        startUs: starts[i],
        durUs: durs[i],
        srcUs: srcTime(clips[i], starts[i], tUs),
        inOverlap: inNext || inPrev,
      };
    }
  }
  return null;
}

/** src(t) = in + (t - start) * speed。[inUs, outUs - 1] に収める */
export function srcTime(c: Clip, startUs: Us, tUs: Us): Us {
  const s = c.inUs + Math.round((tUs - startUs) * c.speed);
  return clamp(s, c.inUs, Math.max(c.inUs, c.outUs - 1));
}

export function clipIndex(p: Project, clipId: string): number {
  return p.mainTrack.clips.findIndex((c) => c.id === clipId);
}

// ---------------------------------------------------------------- 内部ヘルパー

function withClips(p: Project, clips: Clip[]): Project {
  return normalizeProject({ ...p, mainTrack: { clips } });
}

function cloneClip(c: Clip): Clip {
  const out: Clip = {
    ...c,
    effects: c.effects.map((e) => ({ ...e })),
    transform: { ...c.transform },
    crop: { ...c.crop },
  };
  if (c.transitionToNext) out.transitionToNext = { ...c.transitionToNext };
  return out;
}

function dropTransition(c: Clip): Clip {
  if (!c.transitionToNext) return c;
  const { transitionToNext: _t, ...rest } = c;
  return rest;
}

/** startUs >= pivotUs の字幕を deltaUs ずらす（rippleSubtitles のときだけ） */
export function rippleSubtitlesFrom(p: Project, pivotUs: Us, deltaUs: Us): Project {
  if (!p.rippleSubtitles || deltaUs === 0) return p;
  return {
    ...p,
    subtitleTrack: {
      items: p.subtitleTrack.items.map((s) =>
        s.startUs >= pivotUs ? { ...s, startUs: Math.max(0, s.startUs + deltaUs) } : s,
      ),
    },
  };
}

/** クリップ index の「後続の開始位置」。後続がなければクリップの終端 */
function followStart(l: TrackLayout, index: number): Us {
  if (index + 1 < l.starts.length) return l.starts[index + 1];
  if (index >= 0 && index < l.starts.length) return l.starts[index] + l.durs[index];
  return l.totalUs;
}

/**
 * clips[index] を変更した後、後続クリップの移動量だけ字幕をずらす。
 * 旧レイアウトでの後続開始位置（なければ終端）以降の字幕が対象。
 */
function rippleFollowing(oldP: Project, newP: Project, oldIndex: number, newFollowIndex: number): Project {
  const oldL = layout(oldP.mainTrack);
  const newL = layout(newP.mainTrack);
  const pivot = followStart(oldL, oldIndex);
  const newPos =
    newFollowIndex < newL.starts.length ? newL.starts[newFollowIndex] : newL.totalUs;
  return rippleSubtitlesFrom(newP, pivot, newPos - pivot);
}

function editClip(p: Project, clipId: string, fn: (c: Clip) => Clip): Project {
  const i = clipIndex(p, clipId);
  if (i < 0) return p;
  const clips = p.mainTrack.clips.slice();
  clips[i] = fn(cloneClip(clips[i]));
  const next = withClips(p, clips);
  return rippleFollowing(p, next, i, i + 1);
}

// ---------------------------------------------------------------- アセット

/**
 * アセットを追加（同じ ID があれば置き換え）。
 * プロジェクトにアセットもクリップもないときは、最初のアセットの表示サイズ（回転考慮・偶数化）と fps を採用する。
 */
export function addAsset(p: Project, asset: MediaAsset, opts: { adoptFormat?: boolean } = {}): Project {
  const exists = p.assets.some((a) => a.id === asset.id);
  const assets = exists ? p.assets.map((a) => (a.id === asset.id ? asset : a)) : [...p.assets, asset];
  let next: Project = { ...p, assets };
  const adopt = opts.adoptFormat ?? (p.assets.length === 0 && p.mainTrack.clips.length === 0);
  if (adopt && asset.width > 0 && asset.height > 0) {
    const rotated = asset.rotation === 90 || asset.rotation === 270;
    const w = rotated ? asset.height : asset.width;
    const h = rotated ? asset.width : asset.height;
    next = {
      ...next,
      width: Math.max(2, Math.round(w / 2) * 2),
      height: Math.max(2, Math.round(h / 2) * 2),
      fps: asset.fps > 0 ? asset.fps : p.fps,
    };
  }
  return normalizeProject(next);
}

/** アセットを削除し、それを使うクリップもリップル削除する */
export function removeAsset(p: Project, assetId: string): Project {
  let next: Project = { ...p, assets: p.assets.filter((a) => a.id !== assetId) };
  for (const c of p.mainTrack.clips) if (c.assetId === assetId) next = deleteClip(next, c.id);
  return normalizeProject(next);
}

/** 末尾にクリップを追加（字幕はずらさない） */
export function appendClipFromAsset(p: Project, assetId: string, clipId: string = newId()): Project {
  return insertClipFromAsset(p, assetId, p.mainTrack.clips.length, clipId);
}

/**
 * index の位置にクリップを挿入。直前クリップのトランジションは消す。
 * 後続があれば、挿入点以降の字幕を後続の移動量だけずらす。
 */
export function insertClipFromAsset(
  p: Project,
  assetId: string,
  index: number,
  clipId: string = newId(),
): Project {
  const asset = p.assets.find((a) => a.id === assetId);
  if (!asset) return p;
  const n = p.mainTrack.clips.length;
  const at = clamp(Math.round(index), 0, n);
  const clips = p.mainTrack.clips.slice();
  if (at > 0) clips[at - 1] = dropTransition(clips[at - 1]);
  clips.splice(at, 0, newClipFromAsset(asset, clipId));
  const next = withClips(p, clips);
  if (at >= n) return next;
  const oldL = layout(p.mainTrack);
  const pivot = oldL.starts[at];
  return rippleSubtitlesFrom(next, pivot, layout(next.mainTrack).starts[at + 1] - pivot);
}

// ---------------------------------------------------------------- クリップ操作

/**
 * 複製して直後（index+1）に挿入。元の transitionToNext は複製側へ移し、元と複製の間はなし。
 * 挿入点（旧レイアウトでの後続開始位置。なければ終端）以降の字幕を dur(copy) ずらす。
 */
export function duplicateClip(p: Project, clipId: string, copyId: string = newId()): Project {
  const i = clipIndex(p, clipId);
  if (i < 0) return p;
  const orig = p.mainTrack.clips[i];
  const copy: Clip = { ...cloneClip(orig), id: copyId };
  const clips = p.mainTrack.clips.slice();
  clips[i] = dropTransition(cloneClip(orig));
  clips.splice(i + 1, 0, copy);
  const next = withClips(p, clips);
  return rippleFollowing(p, next, i, i + 2);
}

/**
 * 時刻 tUs でクリップを 2 分割。左: out=s, fadeOut=0, トランジションなし。右: in=s, fadeIn=0, 元のトランジションを引き継ぐ。
 * トランジションの重なり区間内・クリップ端・最短長未満になる位置では分割しない（入力をそのまま返す）。
 */
export function splitAt(p: Project, tUs: Us, rightId: string = newId()): Project {
  const hit = clipAt(p, tUs);
  if (!hit || hit.inOverlap) return p;
  const c = hit.clip;
  const s = c.inUs + Math.round((tUs - hit.startUs) * c.speed);
  const minSpan = Math.ceil(MIN_CLIP_US * c.speed);
  if (s - c.inUs < minSpan || c.outUs - s < minSpan) return p;
  const left: Clip = { ...dropTransition(cloneClip(c)), outUs: s, fadeOutUs: 0 };
  const right: Clip = { ...cloneClip(c), id: rightId, inUs: s, fadeInUs: 0 };
  const clips = p.mainTrack.clips.slice();
  clips.splice(hit.index, 1, left, right);
  return withClips(p, clips);
}

/** リップル削除。前クリップの transitionToNext を消し、後続以降の字幕を後続の移動量だけずらす */
export function deleteClip(p: Project, clipId: string): Project {
  const i = clipIndex(p, clipId);
  if (i < 0) return p;
  const clips = p.mainTrack.clips.slice();
  if (i > 0) clips[i - 1] = dropTransition(clips[i - 1]);
  clips.splice(i, 1);
  const next = withClips(p, clips);
  return rippleFollowing(p, next, i, i);
}

/** in/out を変更（後続はずれる）。指定した側だけを動かし、最短長・素材長で止める */
export function trimClip(p: Project, clipId: string, edges: { inUs?: Us; outUs?: Us }): Project {
  return editClip(p, clipId, (c) => {
    const minSpan = Math.ceil(MIN_CLIP_US * c.speed);
    let { inUs, outUs } = c;
    if (edges.outUs !== undefined) outUs = Math.round(edges.outUs);
    if (edges.inUs !== undefined) inUs = Math.min(Math.round(edges.inUs), outUs - minSpan);
    if (edges.outUs !== undefined) outUs = Math.max(outUs, inUs + minSpan);
    return { ...c, inUs: Math.max(0, inUs), outUs };
  });
}

/**
 * 並べ替え。fromIndex のクリップを取り出し、最終的に toIndex に来るよう挿入する。
 * 移動前・移動後それぞれで「前クリップ → 動かしたクリップ」のトランジションを消す。字幕は動かさない。
 */
export function moveClip(p: Project, fromIndex: number, toIndex: number): Project {
  const n = p.mainTrack.clips.length;
  if (fromIndex < 0 || fromIndex >= n) return p;
  const to = clamp(Math.round(toIndex), 0, n - 1);
  if (to === fromIndex) return p;
  const clips = p.mainTrack.clips.slice();
  if (fromIndex > 0) clips[fromIndex - 1] = dropTransition(clips[fromIndex - 1]);
  const [moved] = clips.splice(fromIndex, 1);
  clips.splice(to, 0, moved);
  if (to > 0) clips[to - 1] = dropTransition(clips[to - 1]);
  return withClips(p, clips);
}

/** 速度を変更（0.25〜4 に丸め）。in/out はそのまま、タイムライン上の長さが変わる */
export function setSpeed(p: Project, clipId: string, speed: number): Project {
  return editClip(p, clipId, (c) => ({ ...c, speed: normalizeSpeed(speed) }));
}

/** 次のクリップへのトランジションを設定（undefined で解除）。長さは min(durA,durB)*0.5 に丸め */
export function setTransition(p: Project, clipId: string, t: Transition | undefined): Project {
  return editClip(p, clipId, (c) => (t ? { ...c, transitionToNext: { ...t } } : dropTransition(c)));
}

/** フェードイン/アウトの長さを設定（合計がクリップ長を超えると比例で丸め） */
export function setFade(p: Project, clipId: string, fade: { inUs?: Us; outUs?: Us }): Project {
  return editClip(p, clipId, (c) => ({
    ...c,
    fadeInUs: fade.inUs ?? c.fadeInUs,
    fadeOutUs: fade.outUs ?? c.fadeOutUs,
  }));
}

export type ClipPatch = Partial<Omit<Clip, 'id' | 'assetId'>>;

/** 任意のプロパティを変更。transitionToNext: undefined を明示すると解除 */
export function updateClip(p: Project, clipId: string, patch: ClipPatch): Project {
  return editClip(p, clipId, (c) => {
    const next: Clip = { ...c, ...patch, id: c.id, assetId: c.assetId };
    if ('transitionToNext' in patch && patch.transitionToNext === undefined) return dropTransition(next);
    return next;
  });
}

/** スナップ用の境界一覧（0・各クリップの開始と終了・全体の終端）。昇順・重複なし */
export function clipEdges(p: Project): Us[] {
  const { starts, durs, totalUs } = layout(p.mainTrack);
  const set = new Set<Us>([0, totalUs]);
  starts.forEach((s, i) => {
    set.add(s);
    set.add(s + durs[i]);
  });
  return [...set].sort((a, b) => a - b);
}
