import { useEffect, useRef } from 'preact/hooks';
import {
  MIN_SUBTITLE_US,
  resolveStyle,
  updateSubtitle,
  updateSubtitleDefaults,
  type Project,
  type Subtitle,
  type SubtitleStyle,
} from '../../model';
import { store } from '../../state/store';
import { deleteSelection, duplicateSelection, exportSrt, importSrt } from '../../app/actions';
import { focusSubtitleText, toast } from '../../app/uiState';
import { Field, SecondsInput, Section, Segmented, Slider } from '../controls';
import { Icon } from '../icons';
import { live } from './live';

let handledFocus = 0;
let textTimer: ReturnType<typeof setTimeout> | null = null;

function flushText() {
  if (textTimer) {
    clearTimeout(textTimer);
    textTimer = null;
  }
  store.commitPreview('字幕のテキスト');
}

function styleApply(id: string, key: keyof SubtitleStyle) {
  return (p: Project, v: number | string) => updateSubtitle(p, id, { style: { [key]: v } as Partial<SubtitleStyle> });
}

export function SubtitleProps({ sub }: { sub: Subtitle }) {
  const p = store.project.value;
  const st = resolveStyle(p.subtitleDefaults, sub.style);
  const id = sub.id;
  const taRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const f = focusSubtitleText.value;
    if (f && f.id === id && f.n > handledFocus) {
      handledFocus = f.n;
      const ta = taRef.current;
      if (ta) {
        ta.focus();
        ta.select();
      }
    }
  }, [focusSubtitleText.value, id]);

  // 別の字幕に切り替わる・閉じるときに入力中のテキストを確定
  useEffect(() => () => {
    if (textTimer) flushText();
  }, [id]);

  const s = (key: keyof SubtitleStyle, label: string) => live<number>(styleApply(id, key) as (p: Project, v: number) => Project, label);
  const h = p.height;

  return (
    <div class="props">
      <div class="props-title">
        <Icon name="text" size={18} />
        <div class="props-title-text">
          <strong>字幕</strong>
          <span class="muted">ダブルクリックでプレビュー上からも編集できます</span>
        </div>
        <div class="props-title-actions">
          <button type="button" class="icon-btn" title="複製" aria-label="複製" onClick={duplicateSelection}>
            <Icon name="copy" />
          </button>
          <button type="button" class="icon-btn danger" title="削除" aria-label="削除" onClick={deleteSelection}>
            <Icon name="trash" />
          </button>
        </div>
      </div>

      <Section title="テキスト">
        <textarea
          ref={taRef}
          class="sub-text"
          rows={3}
          aria-label="字幕のテキスト"
          value={sub.text}
          placeholder="字幕を入力（改行できます）"
          onInput={(e) => {
            const text = (e.currentTarget as HTMLTextAreaElement).value;
            store.preview(updateSubtitle(store.project.value, id, { text }));
            if (textTimer) clearTimeout(textTimer);
            textTimer = setTimeout(flushText, 800);
          }}
          onBlur={flushText}
        />
        <div class="grid2">
          <Field label="開始">
            <SecondsInput
              label="字幕の開始（秒）"
              value={sub.startUs}
              min={0}
              onCommit={(v) => store.commit(updateSubtitle(store.project.value, id, { startUs: v }), '字幕の開始')}
            />
          </Field>
          <Field label="長さ">
            <SecondsInput
              label="字幕の長さ（秒）"
              value={sub.durationUs}
              min={MIN_SUBTITLE_US}
              onCommit={(v) => store.commit(updateSubtitle(store.project.value, id, { durationUs: v }), '字幕の長さ')}
            />
          </Field>
        </div>
      </Section>

      <Section title="文字">
        <Slider
          label="文字サイズ"
          value={st.fontSize}
          min={0.02}
          max={0.2}
          step={0.002}
          format={(v) => `${Math.round(v * h)}px`}
          {...s('fontSize', '文字サイズ')}
        />
        <div class="grid2">
          <Field label="文字の色">
            <input
              type="color"
              aria-label="文字の色"
              value={st.color}
              onInput={(e) => store.preview(updateSubtitle(store.project.value, id, { style: { color: (e.currentTarget as HTMLInputElement).value } }))}
              onChange={(e) => {
                store.preview(updateSubtitle(store.project.value, id, { style: { color: (e.currentTarget as HTMLInputElement).value } }));
                store.commitPreview('文字の色');
              }}
            />
          </Field>
          <Field label="縁取りの色">
            <input
              type="color"
              aria-label="縁取りの色"
              value={st.strokeColor}
              onInput={(e) => store.preview(updateSubtitle(store.project.value, id, { style: { strokeColor: (e.currentTarget as HTMLInputElement).value } }))}
              onChange={(e) => {
                store.preview(updateSubtitle(store.project.value, id, { style: { strokeColor: (e.currentTarget as HTMLInputElement).value } }));
                store.commitPreview('縁取りの色');
              }}
            />
          </Field>
        </div>
        <Slider
          label="縁取りの太さ"
          value={st.strokeWidth}
          min={0}
          max={0.3}
          step={0.005}
          format={(v) => `${Math.round(v * st.fontSize * h * 10) / 10}px`}
          {...s('strokeWidth', '縁取りの太さ')}
        />
        <Slider
          label="背景の濃さ"
          value={st.bgOpacity}
          min={0}
          max={1}
          step={0.01}
          format={(v) => `${Math.round(v * 100)}%`}
          {...s('bgOpacity', '背景の濃さ')}
        />
        <Field label="揃え">
          <Segmented
            label="揃え"
            value={st.align}
            options={[
              { value: 'left', label: '左' },
              { value: 'center', label: '中央' },
              { value: 'right', label: '右' },
            ]}
            onChange={(v) => store.commit(updateSubtitle(store.project.value, id, { style: { align: v } }), '字幕の揃え')}
          />
        </Field>
      </Section>

      <Section title="位置">
        <Slider label="横位置 X" value={st.x} min={0} max={1} step={0.005} format={(v) => `${Math.round(v * 100)}%`} {...s('x', '字幕の位置')} />
        <Slider label="縦位置 Y" value={st.y} min={0} max={1} step={0.005} format={(v) => `${Math.round(v * 100)}%`} {...s('y', '字幕の位置')} />
        <p class="muted small">プレビュー上でドラッグしても動かせます（中央で吸着）</p>
      </Section>

      <div class="button-row">
        <button
          type="button"
          class="btn"
          onClick={() => {
            let next = updateSubtitleDefaults(store.project.value, st);
            next = updateSubtitle(next, id, { style: undefined });
            store.commit(next, '字幕の既定を変更');
            toast('この字幕の見た目を既定にしました。スタイルを個別に変えていない字幕にも反映されます', 'success');
          }}
        >
          この設定を既定にする
        </button>
        <button
          type="button"
          class="btn"
          disabled={!sub.style}
          onClick={() => store.commit(updateSubtitle(store.project.value, id, { style: undefined }), '字幕のスタイルを既定に戻す')}
        >
          既定に戻す
        </button>
        <button type="button" class="btn danger" onClick={deleteSelection}>
          削除
        </button>
      </div>

      <SrtTools />
    </div>
  );
}

export function SrtTools() {
  const n = store.project.value.subtitleTrack.items.length;
  return (
    <Section title="SRT ファイル">
      <div class="button-row">
        <button type="button" class="btn" onClick={() => importSrt('append')}>
          <Icon name="upload" size={16} /> 読み込み（追加）
        </button>
        <button type="button" class="btn" onClick={() => importSrt('replace')}>
          読み込み（置き換え）
        </button>
        <button type="button" class="btn" disabled={n === 0} onClick={exportSrt}>
          <Icon name="download" size={16} /> 書き出し
        </button>
      </div>
    </Section>
  );
}
