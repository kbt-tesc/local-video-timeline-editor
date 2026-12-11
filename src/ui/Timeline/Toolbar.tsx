import { store, ZOOM_MAX, ZOOM_MIN } from '../../state/store';
import { addSubtitleAtPlayhead, deleteSelection, duplicateSelection, redo, splitAtPlayhead, undo, zoomFit, zoomIn, zoomOut } from '../../app/actions';
import { isMac } from '../../app/uiState';
import { Icon } from '../icons';
import { shortcutLabel } from '../logic/keys';

export function Toolbar() {
  const sel = store.selection.value;
  const hasClips = store.project.value.mainTrack.clips.length > 0;
  const z = store.zoom.value;
  return (
    <div class="tl-toolbar" role="toolbar" aria-label="タイムラインの操作">
      <div class="tl-tools">
        <button
          type="button"
          class="tool"
          onClick={undo}
          disabled={!store.canUndo.value}
          title={`元に戻す${store.undoLabel.value ? `: ${store.undoLabel.value}` : ''}（${shortcutLabel('undo', isMac)}）`}
          aria-label={`元に戻す${store.undoLabel.value ? `: ${store.undoLabel.value}` : ''}`}
        >
          <Icon name="undo" size={18} />
          <span>戻す</span>
        </button>
        <button
          type="button"
          class="tool"
          onClick={redo}
          disabled={!store.canRedo.value}
          title={`やり直し${store.redoLabel.value ? `: ${store.redoLabel.value}` : ''}（${shortcutLabel('redo', isMac)}）`}
          aria-label={`やり直し${store.redoLabel.value ? `: ${store.redoLabel.value}` : ''}`}
        >
          <Icon name="redo" size={18} />
          <span>やり直す</span>
        </button>
        <span class="tl-sep" aria-hidden="true" />
        <button type="button" class="tool" onClick={splitAtPlayhead} disabled={!hasClips} title={`再生ヘッドの位置で分割（${shortcutLabel('split')}）`}>
          <Icon name="split" size={18} />
          <span>分割</span>
        </button>
        <button type="button" class="tool" onClick={duplicateSelection} disabled={!sel} title={`複製（${shortcutLabel('duplicate', isMac)}）`}>
          <Icon name="copy" size={18} />
          <span>複製</span>
        </button>
        <button type="button" class="tool" onClick={deleteSelection} disabled={!sel} title={`削除（${shortcutLabel('delete')}）`}>
          <Icon name="trash" size={18} />
          <span>削除</span>
        </button>
        <button type="button" class="tool" onClick={() => addSubtitleAtPlayhead()} title={`字幕を追加（${shortcutLabel('addSubtitle')}）`}>
          <Icon name="text" size={18} />
          <span>字幕</span>
        </button>
      </div>
      <div class="tl-zoom">
        <button type="button" class="tool icon-only" onClick={zoomOut} disabled={z <= ZOOM_MIN} title="縮小（−）" aria-label="縮小">
          <Icon name="minus" size={18} />
        </button>
        <button type="button" class="tool icon-only" onClick={zoomIn} disabled={z >= ZOOM_MAX} title="拡大（+）" aria-label="拡大">
          <Icon name="plus" size={18} />
        </button>
        <button type="button" class="tool" onClick={zoomFit} disabled={!hasClips} title="全体を表示">
          <Icon name="fit" size={18} />
          <span>全体</span>
        </button>
      </div>
    </div>
  );
}
