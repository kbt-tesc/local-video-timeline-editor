import { useEffect, useRef, useState } from 'preact/hooks';
import { store } from '../state/store';
import {
  exportSrt,
  importSrt,
  newProjectConfirm,
  openProjectJson,
  redo,
  saveProjectJson,
  undo,
} from '../app/actions';
import { exportOpen, isMac, isMobileLayout, mobileTab, saveState } from '../app/uiState';
import { installAvailable, isInstalledApp } from '../platform/pwa';
import { installApp } from '../app/install';
import { Icon } from './icons';
import { exportRun } from './ExportPanel';
import { shortcutLabel } from './logic/keys';

const SAVE_TEXT: Record<string, string> = {
  idle: '',
  saving: '保存中…',
  saved: '自動保存済み',
  error: '自動保存に失敗',
  unavailable: '自動保存なし',
};

function SaveMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const item = (label: string, fn: () => void, icon?: string) => (
    <button
      type="button"
      role="menuitem"
      class="menu-item"
      onClick={() => {
        setOpen(false);
        fn();
      }}
    >
      {icon && <Icon name={icon} size={16} />}
      <span>{label}</span>
    </button>
  );
  return (
    <div class="menu-wrap" ref={ref}>
      <button type="button" class="btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="save" size={18} />
        <span class="hide-narrow">保存</span>
      </button>
      {open && (
        <div class="menu" role="menu">
          {!isInstalledApp() ? (
            <p class="menu-note">アプリとして入れていないので、閉じると作業内容は残りません。続きが必要なときは「プロジェクトを保存」で JSON に書き出してください。</p>
          ) : (
            saveState.value === 'unavailable' && (
              <p class="menu-note">この環境では自動保存できません。作業内容は「プロジェクトを保存」で JSON に書き出してください。</p>
            )
          )}
          {item('プロジェクトを保存（JSON）', saveProjectJson, 'download')}
          {item('プロジェクトを開く（JSON）', openProjectJson, 'upload')}
          <div class="menu-sep" />
          {item('字幕を SRT で書き出す', exportSrt, 'download')}
          {item('SRT を読み込む（追加）', () => importSrt('append'), 'upload')}
        </div>
      )}
    </div>
  );
}

export function Header() {
  const p = store.project.value;
  const mobile = isMobileLayout.value;
  const ul = store.undoLabel.value;
  const rl = store.redoLabel.value;
  const st = SAVE_TEXT[saveState.value];
  const run = exportRun.value;
  const pct = run.kind === 'running' ? Math.floor(run.progress.ratio * 100) : 0;
  void installAvailable.value; // ボタンの状態を更新するため購読
  const installed = isInstalledApp();
  return (
    <header class="app-header">
      <div class="brand">
        <Icon name="film" size={20} />
        <div class="brand-text">
          <h1 class="project-name" title={p.name}>
            {p.name}
          </h1>
          {st && <span class={`save-state ${saveState.value}`}>{st}</span>}
        </div>
      </div>
      <div class="header-actions">
        <button
          type="button"
          class="icon-btn"
          onClick={undo}
          disabled={!store.canUndo.value}
          title={`元に戻す${ul ? `: ${ul}` : ''}（${shortcutLabel('undo', isMac)}）`}
          aria-label={`元に戻す${ul ? `: ${ul}` : ''}`}
        >
          <Icon name="undo" />
        </button>
        <button
          type="button"
          class="icon-btn"
          onClick={redo}
          disabled={!store.canRedo.value}
          title={`やり直し${rl ? `: ${rl}` : ''}（${shortcutLabel('redo', isMac)}）`}
          aria-label={`やり直し${rl ? `: ${rl}` : ''}`}
        >
          <Icon name="redo" />
        </button>
        <button
          type="button"
          class="btn"
          onClick={newProjectConfirm}
          title="新しいプロジェクト"
          aria-label="新しいプロジェクト"
        >
          <Icon name="plus" size={18} />
          <span class="hide-narrow">新規</span>
        </button>
        <SaveMenu />
        {!installed && (
          <button type="button" class="btn" onClick={() => void installApp()} title="アプリをインストール" aria-label="アプリをインストール">
            <Icon name="download" size={18} />
            <span class="hide-narrow">アプリをインストール</span>
          </button>
        )}
        <button
          type="button"
          class="btn primary"
          data-testid="open-export"
          title="書き出し"
          aria-label={run.kind === 'running' ? `書き出し中 ${pct}%` : '書き出し'}
          onClick={() => {
            if (mobile) mobileTab.value = 'export';
            else exportOpen.value = true;
          }}
        >
          <Icon name="export" size={18} />
          <span class="export-label">{run.kind === 'running' ? (mobile ? `${pct}%` : `書き出し中 ${pct}%`) : '書き出し'}</span>
        </button>
      </div>
    </header>
  );
}
