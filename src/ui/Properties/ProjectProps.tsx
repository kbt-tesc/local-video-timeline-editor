import { normalizeProject, type Project } from '../../model';
import { store } from '../../state/store';
import { Field, NumberInput, Section } from '../controls';
import { formatTime } from '../logic/time';

const RES_PRESETS: { label: string; w: number; h: number }[] = [
  { label: '1920×1080（横 16:9）', w: 1920, h: 1080 },
  { label: '1280×720（横 16:9）', w: 1280, h: 720 },
  { label: '3840×2160（横 4K）', w: 3840, h: 2160 },
  { label: '1080×1920（縦 9:16）', w: 1080, h: 1920 },
  { label: '720×1280（縦 9:16）', w: 720, h: 1280 },
  { label: '1080×1080（正方形）', w: 1080, h: 1080 },
  { label: '1440×1080（4:3）', w: 1440, h: 1080 },
];
const FPS_PRESETS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];

function setProject(patch: Partial<Project>, label: string) {
  const p = store.project.value;
  store.commit(normalizeProject({ ...p, ...patch }), label);
}

export function ProjectProps() {
  const p = store.project.value;
  const preset = RES_PRESETS.find((r) => r.w === p.width && r.h === p.height);
  const fpsPreset = FPS_PRESETS.find((f) => Math.abs(f - p.fps) < 0.001);
  return (
    <div class="props">
      <div class="props-title">
        <div class="props-title-text">
          <strong>プロジェクト設定</strong>
          <span class="muted">
            クリップ {p.mainTrack.clips.length} ・ 字幕 {p.subtitleTrack.items.length} ・ 全長 {formatTime(store.durationUs.value)}
          </span>
        </div>
      </div>
      <Section title="基本">
        <Field label="名前" wide>
          <input
            type="text"
            value={p.name}
            aria-label="プロジェクト名"
            onChange={(e) => {
              const v = (e.currentTarget as HTMLInputElement).value.trim() || '無題のプロジェクト';
              if (v !== p.name) setProject({ name: v }, '名前を変更');
            }}
          />
        </Field>
        <Field label="解像度" wide>
          <select
            aria-label="解像度"
            value={preset ? `${preset.w}x${preset.h}` : 'custom'}
            onChange={(e) => {
              const v = (e.currentTarget as HTMLSelectElement).value;
              if (v === 'custom') return;
              const [w, h] = v.split('x').map(Number);
              setProject({ width: w, height: h }, '解像度を変更');
            }}
          >
            {RES_PRESETS.map((r) => (
              <option value={`${r.w}x${r.h}`}>{r.label}</option>
            ))}
            <option value="custom">{preset ? 'カスタム…' : `カスタム（${p.width}×${p.height}）`}</option>
          </select>
        </Field>
        <div class="grid2">
          <Field label="幅">
            <NumberInput label="幅" value={p.width} min={16} max={7680} step={2} unit="px" onCommit={(v) => setProject({ width: Math.round(v / 2) * 2 }, '解像度を変更')} />
          </Field>
          <Field label="高さ">
            <NumberInput label="高さ" value={p.height} min={16} max={7680} step={2} unit="px" onCommit={(v) => setProject({ height: Math.round(v / 2) * 2 }, '解像度を変更')} />
          </Field>
        </div>
        <Field label="フレームレート" wide>
          <select
            aria-label="フレームレート"
            value={fpsPreset !== undefined ? String(fpsPreset) : 'custom'}
            onChange={(e) => {
              const v = (e.currentTarget as HTMLSelectElement).value;
              if (v !== 'custom') setProject({ fps: Number(v) }, 'フレームレートを変更');
            }}
          >
            {FPS_PRESETS.map((f) => (
              <option value={String(f)}>{f} fps</option>
            ))}
            {fpsPreset === undefined && <option value="custom">{p.fps} fps</option>}
          </select>
        </Field>
      </Section>
      <Section title="字幕">
        <label class="check">
          <input
            type="checkbox"
            checked={p.rippleSubtitles}
            onChange={(e) => setProject({ rippleSubtitles: (e.currentTarget as HTMLInputElement).checked }, '字幕の追従を変更')}
          />
          <span>クリップの追加・削除に合わせて後ろの字幕もずらす</span>
        </label>
      </Section>
      <p class="muted small pad">クリップや字幕を選ぶと、その設定がここに表示されます。</p>
    </div>
  );
}
