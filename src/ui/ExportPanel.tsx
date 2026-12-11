// 書き出し（spec 6章）。デスクトップはダイアログ、モバイルは下部シートの中に表示。
import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import type { AudioCodecId, CodecSupport, ExportDiagnostics, ExportProgress, VideoCodecId } from '../engine/interfaces';
import { store } from '../state/store';
import { errorText, hasServices, svc } from '../app/services';
import { exportOpen, linkRev, toast } from '../app/uiState';
import { isAbortError } from '../platform';
import { Field, Segmented } from './controls';
import { Icon } from './icons';
import {
  allowedContainers,
  defaultAudioCodec,
  defaultVideoCodec,
  exportFileName,
  exportSize,
  fixAudioCodec,
  fixContainer,
  formatEta,
  isUpscale,
  mimeFor,
  type Container,
  type ResolutionPreset,
} from './logic/exportSettings';
import { formatTime } from './logic/time';

type Quality = 'high' | 'medium' | 'low';

interface ExportForm {
  res: ResolutionPreset;
  fps: number | 'project';
  quality: Quality;
  video: VideoCodecId | null;
  audio: AudioCodecId | null;
  container: Container;
  /** 互換モード（確実だが遅い方法で書き出す） */
  compat: boolean;
}

const form = signal<ExportForm>({ res: 'project', fps: 'project', quality: 'high', video: null, audio: null, container: 'mp4', compat: false });
/** 最後の書き出しの診断情報 */
export const exportDiag = signal<ExportDiagnostics | null>(null);

/** 書き出した映像が真っ黒だった疑いがあるか */
export function looksBlack(d: ExportDiagnostics | null): boolean {
  if (!d) return false;
  const { black, total } = d.blackChecks;
  const { missing, total: mt } = d.missingFrames;
  return (total > 0 && black / total >= 0.5) || (mt > 0 && missing / mt >= 0.5);
}
const support = signal<CodecSupport | null>(null);
const supportFor = signal<string>('');
const supportError = signal<string | null>(null);
const audioTouched = signal(false);

type RunState =
  | { kind: 'idle' }
  | { kind: 'running'; progress: ExportProgress; ac: AbortController; startedAt: number }
  | { kind: 'done'; name: string; sec: number }
  | { kind: 'error'; message: string }
  | { kind: 'cancelled' };
export const exportRun = signal<RunState>({ kind: 'idle' });

const AUDIO_REASON: Record<AudioCodecId, string> = {
  aac: 'このブラウザでは AAC で書き出せません',
  opus: 'このブラウザでは Opus で書き出せません',
};

const RES_OPTIONS: { value: ResolutionPreset; label: string }[] = [
  { value: 'project', label: 'プロジェクトと同じ' },
  { value: 1080, label: '1080p' },
  { value: 720, label: '720p' },
  { value: 480, label: '480p' },
];

const PHASE: Record<ExportProgress['phase'], string> = {
  check: '書き出し前の確認をしています',
  video: '映像を書き出しています',
  audio: '音声を処理しています',
  finalize: '仕上げています',
};

function querySupport(w: number, h: number) {
  if (!hasServices()) return;
  const keyStr = `${w}x${h}`;
  if (supportFor.value === keyStr && support.value) return;
  supportFor.value = keyStr;
  supportError.value = null;
  svc()
    .exporter.support(w, h)
    .then((s) => {
      if (supportFor.value !== keyStr) return;
      support.value = s;
      const f = form.value;
      let video = f.video;
      if (!video || !s.video.some((v) => v.codec === video && v.ok)) video = defaultVideoCodec(s);
      let audio = audioTouched.value ? fixAudioCodec(f.audio, s) : defaultAudioCodec(s);
      if (f.audio === null && audioTouched.value) audio = null;
      const container = video ? fixContainer(f.container, video, audio) : 'mp4';
      form.value = { ...f, video, audio, container };
    })
    .catch((e) => {
      supportError.value = `対応コーデックを確認できませんでした: ${errorText(e)}`;
    });
}

export function ExportPanel({ onClose }: { onClose?: () => void }) {
  const p = store.project.value;
  void linkRev.value;
  const f = form.value;
  const size = exportSize(p.width, p.height, f.res);
  const fps = f.fps === 'project' ? p.fps : f.fps;
  const s = support.value;
  const run = exportRun.value;
  const running = run.kind === 'running';
  const dur = store.durationUs.value;
  const unlinked = hasServices() ? p.assets.filter((a) => !svc().media.has(a.id) && p.mainTrack.clips.some((c) => c.assetId === a.id)) : [];
  const diag = exportDiag.value;
  const anyAudio = p.mainTrack.clips.some((c) => !c.muted && p.assets.find((a) => a.id === c.assetId)?.hasAudio);

  useEffect(() => {
    querySupport(size.width, size.height);
  }, [size.width, size.height]);

  const set = (patch: Partial<ExportForm>) => {
    const next = { ...form.value, ...patch };
    if (next.video) next.container = fixContainer(next.container, next.video, next.audio);
    form.value = next;
  };

  const start = async () => {
    if (!hasServices() || !f.video) return;
    const { platform, exporter } = svc();
    const name = exportFileName(p.name, f.container);
    let target;
    try {
      target = await platform.openSaveTarget(name, mimeFor(f.container));
    } catch (e) {
      if (!isAbortError(e)) exportRun.value = { kind: 'error', message: `保存先を開けませんでした: ${errorText(e)}` };
      return;
    }
    const ac = new AbortController();
    const startedAt = performance.now();
    if (svc().player.playing.value) svc().player.pause();
    exportRun.value = { kind: 'running', progress: { ratio: 0, phase: 'check', etaSec: null }, ac, startedAt };
    exportDiag.value = null;
    try {
      await exporter.run(
        store.project.value,
        {
          width: size.width,
          height: size.height,
          fps,
          videoCodec: f.video,
          audioCodec: anyAudio ? f.audio : null,
          container: f.container,
          quality: f.quality,
          compat: f.compat,
        },
        target,
        ac.signal,
        (progress) => {
          if (progress.diag) exportDiag.value = progress.diag;
          const cur = exportRun.value;
          if (cur.kind === 'running' && cur.ac === ac) exportRun.value = { ...cur, progress };
        },
      );
      const sec = (performance.now() - startedAt) / 1000;
      exportRun.value = { kind: 'done', name, sec };
      if (looksBlack(exportDiag.value)) {
        toast('書き出した映像が真っ黒の可能性があります。書き出し画面の診断情報を見てください', 'error', 10000);
      } else {
        toast(`「${name}」を書き出しました`, 'success', 6000);
      }
    } catch (e) {
      if (ac.signal.aborted || isAbortError(e)) exportRun.value = { kind: 'cancelled' };
      else exportRun.value = { kind: 'error', message: errorText(e) };
    }
  };

  const cancel = () => {
    if (run.kind === 'running') run.ac.abort();
  };

  const containers = f.video ? allowedContainers(f.video, f.audio) : ['mp4'];
  const canStart = !running && !!f.video && dur > 0 && unlinked.length === 0;

  return (
    <div class="export-panel">
      {dur <= 0 && <p class="notice">タイムラインにクリップがありません。動画を追加してから書き出してください。</p>}
      {unlinked.length > 0 && (
        <p class="notice warn">
          未リンクの素材があるため書き出せません: {unlinked.map((a) => a.name).join('、')}。メディア一覧から再リンクしてください。
        </p>
      )}
      <fieldset disabled={running} class="export-form">
        <Field label="映像コーデック" wide>
          {!s && !supportError.value && <span class="muted">確認中…</span>}
          {supportError.value && <span class="error-text">{supportError.value}</span>}
          {s && (
            <div class="codec-list" role="radiogroup" aria-label="映像コーデック">
              {s.video.map((v) => (
                <label class={`codec${v.ok ? '' : ' disabled'}`}>
                  <input
                    type="radio"
                    name="vcodec"
                    checked={f.video === v.codec}
                    disabled={!v.ok}
                    onChange={() => set({ video: v.codec })}
                  />
                  <span>{v.label}</span>
                  {!v.ok && <span class="muted small">このブラウザ・解像度では使えません</span>}
                </label>
              ))}
              {s.video.every((v) => !v.ok) && <p class="error-text">この解像度で書き出せる映像コーデックがありません。解像度を下げてみてください。</p>}
            </div>
          )}
        </Field>
        <Field label="解像度" wide>
          <select
            aria-label="解像度"
            value={String(f.res)}
            onChange={(e) => {
              const v = (e.currentTarget as HTMLSelectElement).value;
              set({ res: v === 'project' ? 'project' : (Number(v) as ResolutionPreset) });
            }}
          >
            {RES_OPTIONS.map((o) => {
              const sz = exportSize(p.width, p.height, o.value);
              const up = isUpscale(p.width, p.height, o.value);
              return (
                <option value={String(o.value)}>
                  {o.label}（{sz.width}×{sz.height}）{up ? ' ※拡大' : ''}
                </option>
              );
            })}
          </select>
        </Field>
        <div class="grid2">
          <Field label="フレームレート">
            <select
              aria-label="フレームレート"
              value={String(f.fps)}
              onChange={(e) => {
                const v = (e.currentTarget as HTMLSelectElement).value;
                set({ fps: v === 'project' ? 'project' : Number(v) });
              }}
            >
              <option value="project">プロジェクト（{p.fps}）</option>
              {[24, 25, 30, 50, 60].filter((x) => Math.abs(x - p.fps) > 0.01).map((x) => (
                <option value={String(x)}>{x} fps</option>
              ))}
            </select>
          </Field>
          <Field label="画質">
            <select aria-label="画質" value={f.quality} onChange={(e) => set({ quality: (e.currentTarget as HTMLSelectElement).value as Quality })}>
              <option value="high">高（ファイル大）</option>
              <option value="medium">中</option>
              <option value="low">低（ファイル小）</option>
            </select>
          </Field>
        </div>
        <Field label="音声" wide hint={!anyAudio ? '音声のあるクリップがないため、音声なしで書き出します' : undefined}>
          <div class="codec-list row" role="radiogroup" aria-label="音声">
            {(['aac', 'opus'] as AudioCodecId[]).map((c) => {
              const ok = s ? s.audio.some((a) => a.codec === c && a.ok) : true;
              return (
                <label class={`codec${ok ? '' : ' disabled'}`} title={ok ? '' : AUDIO_REASON[c]}>
                  <input
                    type="radio"
                    name="acodec"
                    checked={f.audio === c}
                    disabled={!ok || !anyAudio}
                    onChange={() => {
                      audioTouched.value = true;
                      set({ audio: c });
                    }}
                  />
                  <span>{c === 'aac' ? 'AAC' : 'Opus'}</span>
                  {!ok && <span class="muted small">使えません</span>}
                </label>
              );
            })}
            <label class="codec">
              <input
                type="radio"
                name="acodec"
                checked={f.audio === null}
                disabled={!anyAudio}
                onChange={() => {
                  audioTouched.value = true;
                  set({ audio: null });
                }}
              />
              <span>なし</span>
            </label>
          </div>
          {s && !s.audio.some((a) => a.codec === 'aac' && a.ok) && s.audio.some((a) => a.codec === 'opus' && a.ok) && (
            <span class="field-hint">このブラウザでは AAC が使えないため Opus を選んでいます</span>
          )}
        </Field>
        <Field label="形式" wide>
          <Segmented
            label="形式"
            value={f.container}
            options={(['mp4', 'webm'] as Container[]).filter((c) => containers.includes(c)).map((c) => ({ value: c, label: c === 'mp4' ? 'MP4' : 'WebM' }))}
            onChange={(c) => set({ container: c })}
          />
          {!containers.includes('webm') && <span class="field-hint">WebM は AV1・VP9 と Opus（または音声なし）のときに選べます</span>}
        </Field>
        <Field
          label="処理方法"
          wide
          hint="書き出した映像が真っ黒になるときに使ってください。確認を省いて、確実だが遅い方法（ソフトウェアでのデコードとエンコード）で書き出します"
        >
          <label class="check-row">
            <input type="checkbox" checked={f.compat} onChange={(e) => set({ compat: (e.currentTarget as HTMLInputElement).checked })} />
            <span>互換モード（遅いが確実）</span>
          </label>
        </Field>
      </fieldset>

      <div class="export-summary muted small">
        {size.width}×{size.height} ・ {fps} fps ・ 長さ {formatTime(dur)} ・ {exportFileName(p.name, f.container)}
      </div>

      {run.kind === 'running' && (
        <div class="export-progress" aria-live="polite">
          <div class="progress-label">
            <span>{PHASE[run.progress.phase]}</span>
            <span>{Math.floor(run.progress.ratio * 100)}%</span>
          </div>
          <progress max={1} value={run.progress.ratio} />
          <span class="muted small">{formatEta(run.progress.etaSec)}</span>
        </div>
      )}
      {run.kind === 'done' && (
        <p class="notice success" role="status">
          書き出しが完了しました（{run.name}、{Math.round(run.sec)} 秒）。
        </p>
      )}
      {run.kind === 'error' && (
        <p class="notice error" role="alert">
          書き出しに失敗しました: {run.message}
        </p>
      )}
      {run.kind === 'cancelled' && <p class="notice">書き出しを中止しました。</p>}
      {!running && looksBlack(diag) && (
        <div class="notice warn" role="alert">
          <p>書き出した映像が真っ黒の可能性があります。</p>
          {!f.compat && (
            <button type="button" class="btn" onClick={() => set({ compat: true })}>
              互換モードを有効にする
            </button>
          )}
        </div>
      )}
      {diag && <DiagView diag={diag} open={looksBlack(diag) || run.kind === 'error'} />}

      <div class="dialog-actions">
        {onClose && !running && (
          <button type="button" class="btn" onClick={onClose}>
            閉じる
          </button>
        )}
        {running ? (
          <button type="button" class="btn danger" onClick={cancel}>
            中止
          </button>
        ) : (
          <button type="button" class="btn primary" data-testid="start-export" onClick={start} disabled={!canStart}>
            <Icon name="export" size={18} /> 書き出す
          </button>
        )}
      </div>
    </div>
  );
}

function diagText(d: ExportDiagnostics): string {
  return ['ローカル動画エディタ 書き出しの診断情報', ...d.lines].join('\n');
}

function DiagView({ diag, open }: { diag: ExportDiagnostics; open: boolean }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(diagText(diag));
      toast('診断情報をコピーしました', 'success', 3000);
    } catch {
      toast('コピーできませんでした。表示されている文字を長押しで選んでコピーしてください', 'error', 6000);
    }
  };
  return (
    <details class="export-diag" open={open}>
      <summary>診断情報</summary>
      <ul>
        {diag.lines.map((l) => (
          <li>{l}</li>
        ))}
      </ul>
      <button type="button" class="btn" onClick={() => void copy()}>
        <Icon name="copy" size={16} /> 診断情報をコピー
      </button>
    </details>
  );
}

function closeDialog() {
  if (exportRun.value.kind === 'running') return;
  exportOpen.value = false;
  if (exportRun.value.kind !== 'idle') exportRun.value = { kind: 'idle' };
}

export function ExportDialog() {
  const open = exportOpen.value;
  const running = exportRun.value.kind === 'running';
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeDialog();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, [open]);
  if (!open) return null;
  const close = closeDialog;
  return (
    <div
      class="modal-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        class="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-title"
        tabIndex={-1}
        ref={ref}
      >
        <header class="modal-head">
          <h2 id="export-title">動画を書き出す</h2>
          <button type="button" class="icon-btn" aria-label="閉じる" onClick={close} disabled={running}>
            <Icon name="close" />
          </button>
        </header>
        <ExportPanel onClose={close} />
      </div>
    </div>
  );
}
