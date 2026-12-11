// キーボードショートカットの登録
import {
  addSubtitleAtPlayhead,
  deleteSelection,
  duplicateSelection,
  goEnd,
  goHome,
  redo,
  splitAtPlayhead,
  stepFrame,
  stepSeconds,
  togglePlay,
  undo,
  zoomIn,
  zoomOut,
} from '../app/actions';
import { exportOpen, isMac } from '../app/uiState';
import { resolveShortcut, type Command } from './logic/keys';

const RUN: Record<Command, () => void> = {
  togglePlay,
  frameBack: () => stepFrame(-1),
  frameForward: () => stepFrame(1),
  secondBack: () => stepSeconds(-1),
  secondForward: () => stepSeconds(1),
  split: splitAtPlayhead,
  duplicate: duplicateSelection,
  delete: deleteSelection,
  undo,
  redo,
  addSubtitle: () => addSubtitleAtPlayhead(),
  zoomIn,
  zoomOut,
  home: goHome,
  end: goEnd,
};

/** window にショートカットを登録。戻り値で解除 */
export function installShortcuts(): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    if (exportOpen.value) return; // ダイアログ表示中は無効
    const target = e.target as (HTMLElement & { type?: string }) | null;
    const cmd = resolveShortcut(e, target, isMac);
    if (!cmd) return;
    // 押しっぱなしの繰り返しは移動系だけ
    if (e.repeat && !['frameBack', 'frameForward', 'secondBack', 'secondForward', 'zoomIn', 'zoomOut'].includes(cmd)) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    RUN[cmd]();
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}
