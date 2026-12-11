// エディタの状態（@preact/signals）。プロジェクトの変更は必ず commit / preview を通す。
import { batch, computed, signal, type ReadonlySignal, type Signal } from '@preact/signals';
import { newProject } from '../model/defaults';
import { projectDurationUs } from '../model/timeline';
import type { Project, Us } from '../model/types';
import { History, HISTORY_LIMIT } from './history';

export type Selection = { kind: 'clip' | 'subtitle'; id: string } | null;

export const ZOOM_MIN = 5;
export const ZOOM_MAX = 2000;
export const ZOOM_DEFAULT = 100;

export interface EditorStore {
  project: Signal<Project>;
  selection: Signal<Selection>;
  playheadUs: Signal<Us>;
  /** タイムラインの拡大率（px/秒） */
  zoom: Signal<number>;

  durationUs: ReadonlySignal<Us>;
  canUndo: ReadonlySignal<boolean>;
  canRedo: ReadonlySignal<boolean>;
  undoLabel: ReadonlySignal<string | null>;
  redoLabel: ReadonlySignal<string | null>;
  /** preview 中（ドラッグ中）か */
  isPreviewing: ReadonlySignal<boolean>;

  /** 確定。履歴に積む。next が現在と同じ参照なら何もしない。preview 中なら preview 前の状態を積む */
  commit(next: Project, label: string): void;
  /** ドラッグ中の仮反映。履歴に積まない */
  preview(next: Project): void;
  /** preview 中の状態を確定（preview 前の状態を履歴に積む）。preview していなければ何もしない */
  commitPreview(label: string): void;
  /** preview を取り消して preview 前に戻す */
  cancelPreview(): void;
  undo(): boolean;
  redo(): boolean;
  /** プロジェクトを丸ごと差し替え（読み込み・新規）。履歴は消える */
  reset(p: Project): void;

  select(sel: Selection): void;
  setPlayhead(tUs: Us): void;
  setZoom(pxPerSec: number): void;
}

export function createStore(initial: Project = newProject(), limit = HISTORY_LIMIT): EditorStore {
  const history = new History<Project>(limit);
  const project = signal<Project>(initial);
  const selection = signal<Selection>(null);
  const playheadUs = signal<Us>(0);
  const zoom = signal<number>(ZOOM_DEFAULT);
  const historyRev = signal(0);
  const previewBase = signal<Project | null>(null);

  const bump = () => (historyRev.value = historyRev.value + 1);

  const fixSelection = () => {
    const sel = selection.value;
    if (!sel) return;
    const p = project.value;
    const ok =
      sel.kind === 'clip'
        ? p.mainTrack.clips.some((c) => c.id === sel.id)
        : p.subtitleTrack.items.some((s) => s.id === sel.id);
    if (!ok) selection.value = null;
  };

  const store: EditorStore = {
    project,
    selection,
    playheadUs,
    zoom,
    durationUs: computed(() => projectDurationUs(project.value)),
    canUndo: computed(() => (historyRev.value, history.canUndo)),
    canRedo: computed(() => (historyRev.value, history.canRedo)),
    undoLabel: computed(() => (historyRev.value, history.undoLabel)),
    redoLabel: computed(() => (historyRev.value, history.redoLabel)),
    isPreviewing: computed(() => previewBase.value !== null),

    commit(next, label) {
      const base = previewBase.value ?? project.value;
      batch(() => {
        previewBase.value = null;
        if (next === base) {
          project.value = next;
          return;
        }
        history.record(base, label);
        project.value = next;
        bump();
        fixSelection();
      });
    },

    preview(next) {
      batch(() => {
        if (previewBase.value === null) previewBase.value = project.value;
        project.value = next;
      });
    },

    commitPreview(label) {
      if (previewBase.value === null) return;
      store.commit(project.value, label);
    },

    cancelPreview() {
      const base = previewBase.value;
      if (base === null) return;
      batch(() => {
        previewBase.value = null;
        project.value = base;
        fixSelection();
      });
    },

    undo() {
      store.cancelPreview();
      const prev = history.undo(project.value);
      if (!prev) return false;
      batch(() => {
        project.value = prev;
        bump();
        fixSelection();
      });
      return true;
    },

    redo() {
      store.cancelPreview();
      const next = history.redo(project.value);
      if (!next) return false;
      batch(() => {
        project.value = next;
        bump();
        fixSelection();
      });
      return true;
    },

    reset(p) {
      history.clear();
      batch(() => {
        previewBase.value = null;
        project.value = p;
        selection.value = null;
        playheadUs.value = 0;
        bump();
      });
    },

    select(sel) {
      selection.value = sel;
    },

    setPlayhead(tUs) {
      playheadUs.value = Math.max(0, Math.round(Number.isFinite(tUs) ? tUs : 0));
    },

    setZoom(pxPerSec) {
      const z = Number.isFinite(pxPerSec) ? pxPerSec : ZOOM_DEFAULT;
      zoom.value = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
    },
  };
  return store;
}

/** アプリ全体で使う既定のストア */
export const store: EditorStore = createStore();
