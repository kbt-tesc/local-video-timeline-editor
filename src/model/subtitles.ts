// 字幕トラック編集（spec 5章）。純関数。字幕の配列順 = 描画順（後勝ちで上）。
import { DEFAULT_SUBTITLE_TEXT, DEFAULT_SUBTITLE_US, newId } from './defaults';
import { normalizeStylePatch, normalizeSubtitle, normalizeSubtitleStyle } from './normalize';
import type { Project, Subtitle, SubtitleStyle, Us } from './types';

function withItems(p: Project, items: Subtitle[]): Project {
  return { ...p, subtitleTrack: { items: items.map(normalizeSubtitle) } };
}

/** 開始時刻で安定ソート */
export function sortSubtitles(p: Project): Project {
  const items = p.subtitleTrack.items
    .map((s, i) => ({ s, i }))
    .sort((a, b) => a.s.startUs - b.s.startUs || a.i - b.i)
    .map((x) => x.s);
  return { ...p, subtitleTrack: { items } };
}

/** startUs に既定 3 秒の字幕を追加し、開始時刻順に並べ直す */
export function addSubtitle(
  p: Project,
  startUs: Us,
  text: string = DEFAULT_SUBTITLE_TEXT,
  opts: { id?: string; durationUs?: Us; style?: Partial<SubtitleStyle> } = {},
): Project {
  const item: Subtitle = {
    id: opts.id ?? newId(),
    text,
    startUs,
    durationUs: opts.durationUs ?? DEFAULT_SUBTITLE_US,
  };
  if (opts.style) item.style = opts.style;
  return sortSubtitles(withItems(p, [...p.subtitleTrack.items, item]));
}

export type SubtitlePatch = Partial<Omit<Subtitle, 'id'>>;

/**
 * 字幕を変更。style は既存の部分スタイルにマージ（値に undefined を入れたキーは既定に戻す）。
 * style: undefined を明示すると部分スタイルを全部消す。startUs を変えたら並べ直す。
 */
export function updateSubtitle(p: Project, id: string, patch: SubtitlePatch): Project {
  const idx = p.subtitleTrack.items.findIndex((s) => s.id === id);
  if (idx < 0) return p;
  const old = p.subtitleTrack.items[idx];
  const next: Subtitle = { ...old, ...patch, id: old.id };
  if ('style' in patch) {
    if (patch.style === undefined) delete next.style;
    else {
      const merged: Partial<SubtitleStyle> = { ...old.style, ...patch.style };
      for (const k of Object.keys(merged) as (keyof SubtitleStyle)[]) {
        if (merged[k] === undefined) delete merged[k];
      }
      next.style = merged;
    }
  }
  const items = p.subtitleTrack.items.slice();
  items[idx] = next;
  const out = withItems(p, items);
  return patch.startUs !== undefined ? sortSubtitles(out) : out;
}

export function deleteSubtitle(p: Project, id: string): Project {
  if (!p.subtitleTrack.items.some((s) => s.id === id)) return p;
  return { ...p, subtitleTrack: { items: p.subtitleTrack.items.filter((s) => s.id !== id) } };
}

/** 開始時刻を移動（長さは保つ、0 未満は 0） */
export function moveSubtitle(p: Project, id: string, startUs: Us): Project {
  return updateSubtitle(p, id, { startUs: Math.max(0, Math.round(startUs)) });
}

/** SRT などからまとめて追加。mode='replace' で既存を置き換え */
export function importSubtitles(
  p: Project,
  items: { startUs: Us; durationUs: Us; text: string }[],
  mode: 'append' | 'replace' = 'append',
): Project {
  const added: Subtitle[] = items.map((it) => ({
    id: newId(),
    text: it.text,
    startUs: it.startUs,
    durationUs: it.durationUs,
  }));
  const base = mode === 'replace' ? [] : p.subtitleTrack.items;
  return sortSubtitles(withItems(p, [...base, ...added]));
}

/** 時刻 tUs に表示中の字幕（配列順） */
export function subtitlesAt(p: Project, tUs: Us): Subtitle[] {
  return p.subtitleTrack.items.filter((s) => tUs >= s.startUs && tUs < s.startUs + s.durationUs);
}

/** プロジェクト既定と字幕ごとの部分スタイルをマージ */
export function resolveStyle(defaults: SubtitleStyle, style?: Partial<SubtitleStyle>): SubtitleStyle {
  return { ...normalizeSubtitleStyle(defaults), ...normalizeStylePatch(style) };
}

/** プロジェクト既定スタイルを変更 */
export function updateSubtitleDefaults(p: Project, patch: Partial<SubtitleStyle>): Project {
  return { ...p, subtitleDefaults: { ...p.subtitleDefaults, ...normalizeStylePatch(patch) } };
}
