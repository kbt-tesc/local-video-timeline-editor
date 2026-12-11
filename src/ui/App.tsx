import { useEffect, useRef } from 'preact/hooks';
import { restoreLastProject, startAutosave } from '../app/autosave';
import { persistSessionForApp } from '../app/actions';
import { isInstalledApp, setupPwa } from '../platform/pwa';
import { installApp } from '../app/install';
import { collectDropped, handleDropped, hasFiles } from '../app/dropFiles';
import { bootError, initServices, services } from '../app/services';
import { ConfirmDialog } from './ConfirmDialog';
import {
  clearToastLog,
  dismissToast,
  fileDragOver,
  isMobileLayout,
  mobileTab,
  openToastLog,
  toastLog,
  toast,
  toastLogOpen,
  toasts,
  toastUnread,
  type MobileTab,
} from '../app/uiState';
import { store } from '../state/store';
import { ExportDialog, ExportPanel, exportRun } from './ExportPanel';
import { Header } from './Header';
import { Icon } from './icons';
import { MediaPanel } from './MediaPanel';
import { Preview } from './Preview';
import { Properties } from './Properties';
import { installShortcuts } from './shortcuts';
import { Timeline } from './Timeline/Timeline';

let booted = false;
async function boot() {
  if (booted) return;
  booted = true;
  const s = await initServices();
  if (!s) return;
  setupPwa(() => {
    // ブラウザで作業中に入れた場合、今の作業をアプリで続きから開けるように残す
    void persistSessionForApp();
    toast('アプリとして入れました。次からはアプリから開くと、前回の続きから始められます', 'success', 8000);
  });
  if (isInstalledApp()) {
    // アプリとして開いたときだけ、前回の作業を復元して自動保存する
    await restoreLastProject();
    startAutosave();
  } else {
    // アプリとして入れていないときは毎回新しいプロジェクト。最初に、入れると保存できることを知らせる
    toast(
      'アプリとしてインストールすると、作業の状態を保存して、次に開いたとき続きから始められます。今のままだと、閉じると作業内容は残りません',
      'info',
      15000,
      { label: 'インストール', run: () => void installApp() },
    );
    // 閉じる前に確認する
    addEventListener('beforeunload', (e) => {
      const p = store.project.value;
      if (p.mainTrack.clips.length > 0 || p.subtitleTrack.items.length > 0) {
        e.preventDefault();
        e.returnValue = true;
      }
    });
  }
}

export function App() {
  useEffect(() => {
    void boot();
  }, []);
  const err = bootError.value;
  if (err) return <ErrorScreen title={err.title} detail={err.detail} />;
  if (!services.value) {
    return (
      <div class="boot" role="status">
        <span class="spinner large" />
        <p>起動しています…</p>
      </div>
    );
  }
  return <Editor />;
}

function ErrorScreen({ title, detail }: { title: string; detail: string }) {
  return (
    <div class="error-screen" role="alert">
      <div class="error-card">
        <Icon name="warn" size={40} />
        <h1>{title}</h1>
        <p>{detail}</p>
        <p class="muted small">
          対応環境: パソコン版の Chrome / Edge（最新版）、Android 版 Chrome。このページはインターネットに動画を送信しません。
        </p>
      </div>
    </div>
  );
}

function Editor() {
  const mobile = isMobileLayout.value;
  const dragDepth = useRef(0);

  useEffect(() => installShortcuts(), []);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (exportRun.value.kind === 'running') {
        e.preventDefault();
        e.returnValue = true;
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  const onDragEnter = (e: DragEvent) => {
    if (!hasFiles(e.dataTransfer)) return;
    dragDepth.current++;
    fileDragOver.value = true;
  };
  const onDragOver = (e: DragEvent) => {
    if (!hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  };
  const onDragLeave = (e: DragEvent) => {
    if (!hasFiles(e.dataTransfer)) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) fileDragOver.value = false;
  };
  const onDrop = (e: DragEvent) => {
    dragDepth.current = 0;
    fileDragOver.value = false;
    const dt = e.dataTransfer;
    if (!dt || !hasFiles(dt)) return;
    e.preventDefault();
    void collectDropped(dt).then((files) => handleDropped(files));
  };
  // タイムラインがドロップを処理したときもオーバーレイを消す
  const onDropCapture = () => {
    dragDepth.current = 0;
    fileDragOver.value = false;
  };

  return (
    <div
      class={`app ${mobile ? 'is-mobile' : 'is-desktop'}`}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onDropCapture={onDropCapture}
    >
      <Header />
      {mobile ? <MobileBody /> : <DesktopBody />}
      {!mobile && <ExportDialog />}
      <Toasts />
      <ToastLog />
      <ConfirmDialog />
      {fileDragOver.value && (
        <div class="drop-overlay" aria-hidden="true">
          <div class="drop-card">
            <Icon name="upload" size={36} />
            <p>ここにドロップして追加</p>
            <p class="small">タイムライン上に落とすとその位置に挿入します</p>
          </div>
        </div>
      )}
    </div>
  );
}

function DesktopBody() {
  return (
    <>
      <main class="workspace">
        <aside class="pane media-pane" aria-label="メディア">
          <MediaPanel />
        </aside>
        <section class="pane preview-pane" aria-label="プレビュー">
          <Preview />
        </section>
        <aside class="pane props-pane" aria-label="プロパティ">
          <Properties />
        </aside>
      </main>
      <section class="timeline-pane" aria-label="タイムライン">
        <Timeline />
      </section>
    </>
  );
}

const TABS: { id: MobileTab; label: string; icon: string }[] = [
  { id: 'media', label: 'メディア', icon: 'film' },
  { id: 'edit', label: '編集', icon: 'sliders' },
  { id: 'subtitle', label: '字幕', icon: 'cc' },
  { id: 'export', label: '書き出し', icon: 'export' },
];

function MobileBody() {
  const tab = mobileTab.value;
  const sel = store.selection.value;
  return (
    <>
      <main class="m-main">
        <section class="m-preview" aria-label="プレビュー">
          <Preview />
        </section>
        <section class="m-timeline" aria-label="タイムライン">
          <Timeline />
        </section>
      </main>
      {tab && (
        <div class="sheet" role="dialog" aria-label={TABS.find((t) => t.id === tab)?.label}>
          <div class="sheet-head">
            <span class="sheet-grip" aria-hidden="true" />
            <h2>{TABS.find((t) => t.id === tab)?.label}</h2>
            <button type="button" class="icon-btn" aria-label="閉じる" onClick={() => (mobileTab.value = null)}>
              <Icon name="close" />
            </button>
          </div>
          <div class="sheet-body">
            {tab === 'media' && <MediaPanel />}
            {tab === 'edit' && <Properties mode="edit" />}
            {tab === 'subtitle' && <Properties mode="subtitle" />}
            {tab === 'export' && <ExportPanel />}
          </div>
        </div>
      )}
      <nav class="tabbar" aria-label="パネル">
        {TABS.map((t) => (
          <button
            type="button"
            class={`tab${tab === t.id ? ' on' : ''}`}
            aria-pressed={tab === t.id}
            onClick={() => (mobileTab.value = tab === t.id ? null : t.id)}
          >
            <Icon name={t.icon} size={22} />
            <span>{t.label}</span>
            {t.id === 'edit' && sel?.kind === 'clip' && <span class="tab-dot" aria-hidden="true" />}
            {t.id === 'subtitle' && sel?.kind === 'subtitle' && <span class="tab-dot" aria-hidden="true" />}
          </button>
        ))}
      </nav>
    </>
  );
}

const timeFmt = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
};

/** 右下のボタンから開く、お知らせの一覧 */
function ToastLog() {
  const open = toastLogOpen.value;
  const log = toastLog.value;
  const unread = toastUnread.value;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) openToastLog(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        openToastLog(false);
      }
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  return (
    <div class="toast-log-wrap" ref={ref}>
      {open && (
        <div class="toast-log" role="dialog" aria-label="お知らせの一覧">
          <div class="toast-log-head">
            <strong>お知らせ</strong>
            <span class="spacer" />
            {log.length > 0 && (
              <button type="button" class="btn small" onClick={clearToastLog}>
                すべて消去
              </button>
            )}
            <button type="button" class="toast-x" aria-label="閉じる" onClick={() => openToastLog(false)}>
              <Icon name="close" size={16} />
            </button>
          </div>
          {log.length === 0 ? (
            <p class="toast-log-empty">お知らせはまだありません</p>
          ) : (
            <ul class="toast-log-list">
              {log.map((e) => (
                <li key={e.id} class={`toast-log-item ${e.kind}`}>
                  <time>{timeFmt(e.at)}</time>
                  <span>{e.text}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <button
        type="button"
        class={`toast-log-btn${open ? ' active' : ''}`}
        aria-label={unread > 0 ? `お知らせの一覧（新着 ${unread} 件）` : 'お知らせの一覧'}
        title="お知らせの一覧"
        aria-expanded={open}
        onClick={() => openToastLog(!open)}
      >
        <Icon name="bell" size={18} />
        {unread > 0 && <span class="toast-log-badge">{unread > 99 ? '99+' : unread}</span>}
      </button>
    </div>
  );
}

function Toasts() {
  const list = toasts.value;
  return (
    <div class="toasts" aria-live="polite" aria-atomic="false">
      {list.map((t) => (
        <div class={`toast ${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
          <span>{t.text}</span>
          {t.action && (
            <button
              type="button"
              class="toast-action"
              onClick={() => {
                dismissToast(t.id);
                t.action!.run();
              }}
            >
              {t.action.label}
            </button>
          )}
          <button type="button" class="toast-x" aria-label="閉じる" onClick={() => dismissToast(t.id)}>
            <Icon name="close" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
