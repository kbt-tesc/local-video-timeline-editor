// キーボードショートカットの判定（純関数）。spec 7章の表。

export type Command =
  | 'togglePlay'
  | 'frameBack'
  | 'frameForward'
  | 'secondBack'
  | 'secondForward'
  | 'split'
  | 'duplicate'
  | 'delete'
  | 'undo'
  | 'redo'
  | 'addSubtitle'
  | 'zoomIn'
  | 'zoomOut'
  | 'home'
  | 'end';

export interface KeyLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
  repeat?: boolean;
}

export interface TargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  type?: string;
}

const TEXT_INPUT_TYPES = new Set([
  'text', 'search', 'url', 'tel', 'email', 'password', 'number', 'date', 'time',
  'datetime-local', 'month', 'week', 'color', 'range', '',
]);

/** 入力欄（文字入力・スライダー・セレクト）にフォーカスがあるか */
export function isEditableTarget(t: TargetLike | null | undefined): boolean {
  if (!t) return false;
  if (t.isContentEditable) return true;
  const tag = (t.tagName ?? '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return TEXT_INPUT_TYPES.has((t.type ?? '').toLowerCase());
  return false;
}

/**
 * キーイベント → コマンド。該当なしは null。
 * isMac: ⌘ を主修飾キーとして扱う（Ctrl も受け付ける）。
 */
export function matchShortcut(e: KeyLike, isMac = false): Command | null {
  if (e.isComposing) return null;
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key;
  const lower = key.length === 1 ? key.toLowerCase() : key;

  if (mod && !e.altKey) {
    if (lower === 'z') return e.shiftKey ? 'redo' : 'undo';
    if (lower === 'y' && (e.ctrlKey || isMac)) return 'redo';
    if (lower === 'd' && !e.shiftKey) return 'duplicate';
    return null;
  }
  if (e.altKey || mod) return null;

  if (key === ' ' || key === 'Spacebar' || e.code === 'Space') return e.shiftKey ? null : 'togglePlay';
  switch (key) {
    case 'ArrowLeft':
      return e.shiftKey ? 'secondBack' : 'frameBack';
    case 'ArrowRight':
      return e.shiftKey ? 'secondForward' : 'frameForward';
    case 'Delete':
    case 'Backspace':
      return 'delete';
    case 'Home':
      return 'home';
    case 'End':
      return 'end';
    case '+':
    case '=':
      return 'zoomIn';
    case '-':
    case '_':
      return 'zoomOut';
  }
  if (e.code === 'NumpadAdd') return 'zoomIn';
  if (e.code === 'NumpadSubtract') return 'zoomOut';
  if (e.shiftKey) return null;
  if (lower === 's') return 'split';
  if (lower === 't') return 'addSubtitle';
  return null;
}

/**
 * ショートカットとして処理すべきか。入力欄では無効。
 * ボタンにフォーカスがあるときの Space / Enter はボタン自身に任せる（Space は再生に使う）。
 */
export function resolveShortcut(e: KeyLike, target: TargetLike | null | undefined, isMac = false): Command | null {
  if (isEditableTarget(target)) return null;
  const cmd = matchShortcut(e, isMac);
  if (!cmd) return null;
  const tag = (target?.tagName ?? '').toUpperCase();
  if (tag === 'INPUT') {
    // チェックボックス・ラジオでは Space をそのものの操作に使う
    if (cmd === 'togglePlay') return null;
  }
  return cmd;
}

/** ショートカット表記（ツールチップ用） */
export function shortcutLabel(cmd: Command, isMac = false): string {
  const m = isMac ? '⌘' : 'Ctrl+';
  switch (cmd) {
    case 'togglePlay': return 'Space';
    case 'frameBack': return '←';
    case 'frameForward': return '→';
    case 'secondBack': return 'Shift+←';
    case 'secondForward': return 'Shift+→';
    case 'split': return 'S';
    case 'duplicate': return `${m}D`;
    case 'delete': return 'Delete';
    case 'undo': return `${m}Z`;
    case 'redo': return isMac ? '⌘⇧Z' : 'Ctrl+Shift+Z';
    case 'addSubtitle': return 'T';
    case 'zoomIn': return '+';
    case 'zoomOut': return '−';
    case 'home': return 'Home';
    case 'end': return 'End';
  }
}
