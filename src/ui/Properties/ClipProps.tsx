import { useEffect, useRef } from 'preact/hooks';
import {
  clipDur,
  layout,
  setFade,
  setSpeed,
  setTransition,
  trimClip,
  updateClip,
  defaultCrop,
  defaultTransform,
  CROP_MAX_SUM,
  SCALE_MAX,
  SCALE_MIN,
  SPEED_MAX,
  SPEED_MIN,
  type Clip,
  type ClipCrop,
  type ClipTransform,
  type Direction,
  type Project,
  type TransitionType,
} from '../../model';
import { store } from '../../state/store';
import { deleteSelection, duplicateSelection } from '../../app/actions';
import { focusSection, isMobileLayout, linkRev, transformTool } from '../../app/uiState';
import { hasServices, svc } from '../../app/services';
import { Field, SecondsInput, Section, Segmented, Slider } from '../controls';
import { Icon } from '../icons';
import { EFFECT_SPECS, effectValue, setEffect } from '../logic/effects';
import { formatSpeed, formatTime } from '../logic/time';
import { live } from './live';
import { placeVisible } from '../logic/transformGesture';
import { displaySize } from '../../render/geometry';

const SPEED_PRESETS = [0.5, 1, 1.5, 2];
let handledFocus = 0;

const TRANSITIONS: { value: TransitionType | 'none'; label: string }[] = [
  { value: 'none', label: 'なし' },
  { value: 'crossfade', label: 'クロスフェード' },
  { value: 'dipToBlack', label: '黒フェード' },
  { value: 'wipe', label: 'ワイプ' },
  { value: 'slide', label: 'スライド' },
];

const DIRECTIONS: { value: Direction; label: string }[] = [
  { value: 'left', label: '← 左' },
  { value: 'right', label: '右 →' },
  { value: 'up', label: '↑ 上' },
  { value: 'down', label: '↓ 下' },
];

const pct = (v: number) => `${Math.round(v * 100)}%`;
const SCALE_PRESETS = [0.5, 1, 1.5, 2];

/** transform の 1 項目を変える（他はそのまま） */
function withTransform(p: Project, id: string, patch: Partial<ClipTransform>): Project {
  const c = p.mainTrack.clips.find((x) => x.id === id);
  return c ? updateClip(p, id, { transform: { ...c.transform, ...patch } }) : p;
}

/** トリミングの 1 辺を変える。向かいの辺との合計が上限を超えないよう、この辺を抑える */
function withCrop(p: Project, id: string, side: keyof ClipCrop, v: number): Project {
  const c = p.mainTrack.clips.find((x) => x.id === id);
  if (!c) return p;
  const opp: Record<keyof ClipCrop, keyof ClipCrop> = { l: 'r', r: 'l', t: 'b', b: 't' };
  const max = Math.max(0, CROP_MAX_SUM - c.crop[opp[side]]);
  return updateClip(p, id, { crop: { ...c.crop, [side]: Math.min(Math.max(0, v), max) } });
}

const CROP_SIDES: { side: keyof ClipCrop; label: string }[] = [
  { side: 't', label: '上' },
  { side: 'b', label: '下' },
  { side: 'l', label: '左' },
  { side: 'r', label: '右' },
];

export function ClipProps({ clip, index }: { clip: Clip; index: number }) {
  const p = store.project.value;
  void linkRev.value;
  const asset = p.assets.find((a) => a.id === clip.assetId);
  const l = layout(p.mainTrack);
  const dur = l.durs[index] ?? clipDur(clip);
  const next = p.mainTrack.clips[index + 1];
  const nextDur = next ? l.durs[index + 1] : 0;
  const maxTrans = next ? Math.floor(Math.min(dur, nextDur) * 0.5) : 0;
  const id = clip.id;
  const linked = asset && hasServices() ? svc().media.has(asset.id) : false;

  const transRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const f = focusSection.value;
    if (f?.section === 'transition' && f.n > handledFocus) {
      handledFocus = f.n;
      transRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [focusSection.value]);

  const speed = live<number>((pp, v) => setSpeed(pp, id, v), '速度を変更');
  const volume = live<number>((pp, v) => updateClip(pp, id, { volume: v }), '音量を変更');
  const tr = clip.transitionToNext;
  const xf = clip.transform;
  const cr = clip.crop;
  const xfDefault = xf.scale === 1 && xf.x === 0 && xf.y === 0;
  const crDefault = cr.l === 0 && cr.t === 0 && cr.r === 0 && cr.b === 0;
  const scaleH = live<number>((pp, v) => withTransform(pp, id, { scale: v }), '拡大縮小');
  const posX = live<number>((pp, v) => withTransform(pp, id, { x: v }), '移動');
  const posY = live<number>((pp, v) => withTransform(pp, id, { y: v }), '移動');
  /** 便利ボタン: 見えている部分を中央に揃える / 画面にフィットさせる */
  const place = (mode: 'center' | 'fit') => {
    const pp = store.project.value;
    const c = pp.mainTrack.clips.find((x) => x.id === id);
    const a = c && pp.assets.find((x) => x.id === c.assetId);
    if (!c || !a) return;
    const ds = displaySize(a);
    const next = placeVisible(ds.w, ds.h, pp.width, pp.height, c, mode);
    store.commit(updateClip(pp, id, next), mode === 'fit' ? '画面にフィット' : '中央に揃える');
  };

  return (
    <div class="props">
      <div class="props-title">
        <Icon name="film" size={18} />
        <div class="props-title-text">
          <strong title={asset?.name}>{asset?.name ?? '（素材なし）'}</strong>
          <span class="muted">
            クリップ {index + 1} ・ 長さ {formatTime(dur)}
            {asset && !linked && <span class="badge badge-warn">未リンク</span>}
          </span>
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

      <Section title="速度">
        <Slider
          label="速度"
          value={clip.speed}
          min={SPEED_MIN}
          max={SPEED_MAX}
          step={0.01}
          format={formatSpeed}
          sliderMin={-2}
          sliderMax={2}
          sliderStep={0.01}
          toSlider={(v) => Math.log2(v)}
          fromSlider={(s) => {
            const v = 2 ** s;
            const near = SPEED_PRESETS.find((x) => Math.abs(x - v) < 0.03);
            return near ?? Math.round(v * 100) / 100;
          }}
          {...speed}
        />
        <div class="chips">
          {SPEED_PRESETS.map((v) => (
            <button
              type="button"
              class={`chip${Math.abs(clip.speed - v) < 1e-6 ? ' on' : ''}`}
              onClick={() => store.commit(setSpeed(store.project.value, id, v), '速度を変更')}
            >
              {formatSpeed(v)}
            </button>
          ))}
        </div>
        <label class="check">
          <input
            type="checkbox"
            checked={clip.preservePitch}
            onChange={(e) =>
              store.commit(updateClip(store.project.value, id, { preservePitch: (e.currentTarget as HTMLInputElement).checked }), '音の高さの設定')
            }
          />
          <span>音の高さを保つ</span>
        </label>
      </Section>

      <Section title="音声">
        <Slider
          label="音量"
          value={clip.volume}
          min={0}
          max={2}
          step={0.01}
          format={(v) => `${Math.round(v * 100)}%`}
          disabled={clip.muted}
          {...volume}
        />
        <label class="check">
          <input
            type="checkbox"
            checked={clip.muted}
            onChange={(e) =>
              store.commit(updateClip(store.project.value, id, { muted: (e.currentTarget as HTMLInputElement).checked }), 'ミュート')
            }
          />
          <span>ミュート</span>
        </label>
        {asset && !asset.hasAudio && <p class="muted small">この素材には音声がありません</p>}
      </Section>

      <Section title="表示">
        <p class="muted small">いまのトリミング・拡大率を基準に、見えている部分を合わせます。</p>
        <div class="btn-row">
          <button type="button" class="btn" disabled={!asset} onClick={() => place('center')}>
            <Icon name="crosshair" size={16} /> 中央に揃える
          </button>
          <button type="button" class="btn" disabled={!asset} onClick={() => place('fit')}>
            <Icon name="fit" size={16} /> 画面にフィット
          </button>
        </div>
      </Section>

      <Section
        title="拡大縮小・移動"
        actions={
          <button
            type="button"
            class="link-btn"
            disabled={xfDefault}
            onClick={() => store.commit(updateClip(store.project.value, id, { transform: defaultTransform() }), '移動・拡大縮小をリセット')}
          >
            リセット
          </button>
        }
      >
        <p class="muted small">
          {isMobileLayout.value
            ? 'プレビューの下で「移動・拡大縮小」を選び、編集領域のどこでも 2 本指でそろえて動かすと移動、広げ・狭めると拡大縮小できます。映像を 1 本指でドラッグしても移動できます（停止中）。'
            : '再生ボタンの右の「移動・拡大縮小」を選び、枠の中をドラッグして移動、枠の辺や角をドラッグして拡大縮小できます（停止中）。'}
        </p>
        <Slider
          label="拡大率"
          value={xf.scale}
          min={SCALE_MIN}
          max={SCALE_MAX}
          step={0.01}
          format={pct}
          sliderMin={Math.log2(SCALE_MIN)}
          sliderMax={Math.log2(SCALE_MAX)}
          sliderStep={0.01}
          toSlider={(v) => Math.log2(v)}
          fromSlider={(sv) => {
            const v = 2 ** sv;
            const near = SCALE_PRESETS.find((x) => Math.abs(x - v) < 0.03);
            return near ?? Math.round(v * 100) / 100;
          }}
          {...scaleH}
        />
        <div class="chips">
          {SCALE_PRESETS.map((v) => (
            <button
              type="button"
              class={`chip${Math.abs(xf.scale - v) < 1e-6 ? ' on' : ''}`}
              onClick={() => store.commit(withTransform(store.project.value, id, { scale: v }), '拡大縮小')}
            >
              {pct(v)}
            </button>
          ))}
        </div>
        <Slider label="位置 X（横）" value={xf.x} min={-1} max={1} step={0.005} format={pct} {...posX} />
        <Slider label="位置 Y（縦）" value={xf.y} min={-1} max={1} step={0.005} format={pct} {...posY} />
      </Section>

      <Section
        title="トリミング（画面の端を隠す）"
        actions={
          <button
            type="button"
            class="link-btn"
            disabled={crDefault}
            onClick={() => store.commit(updateClip(store.project.value, id, { crop: defaultCrop() }), 'トリミングをリセット')}
          >
            リセット
          </button>
        }
      >
        <p class="muted small">
          {isMobileLayout.value ? 'プレビューの下' : '再生ボタンの右'}の「トリミング」を選ぶと、プレビューの枠の辺や角をドラッグして調整できます。
          {transformTool.value !== 'crop' && (
            <>
              {' '}
              <button type="button" class="link-btn" onClick={() => (transformTool.value = 'crop')}>
                トリミングに切り替え
              </button>
            </>
          )}
        </p>
        {CROP_SIDES.map(({ side, label }) => {
          const h = live<number>((pp, v) => withCrop(pp, id, side, v), 'トリミング');
          return <Slider label={label} value={cr[side]} min={0} max={CROP_MAX_SUM} step={0.005} format={pct} {...h} />;
        })}
      </Section>

      <Section
        title="効果"
        actions={
          <button
            type="button"
            class="link-btn"
            disabled={clip.effects.length === 0}
            onClick={() => store.commit(updateClip(store.project.value, id, { effects: [] }), '効果をリセット')}
          >
            リセット
          </button>
        }
      >
        {EFFECT_SPECS.map((spec) => {
          const h = live<number>(
            (pp, v) => {
              const c = pp.mainTrack.clips.find((x) => x.id === id);
              return c ? updateClip(pp, id, { effects: setEffect(c.effects, spec.type, v) }) : pp;
            },
            `${spec.label}を変更`,
          );
          return (
            <Slider
              label={spec.label}
              value={effectValue(clip.effects, spec.type)}
              min={spec.min}
              max={spec.max}
              step={spec.step}
              format={spec.format}
              {...h}
            />
          );
        })}
      </Section>

      <Section title="フェード">
        <div class="grid2">
          <Field label="フェードイン">
            <SecondsInput
              label="フェードイン（秒）"
              value={clip.fadeInUs}
              min={0}
              max={dur}
              onCommit={(v) => store.commit(setFade(store.project.value, id, { inUs: v }), 'フェードイン')}
            />
          </Field>
          <Field label="フェードアウト">
            <SecondsInput
              label="フェードアウト（秒）"
              value={clip.fadeOutUs}
              min={0}
              max={dur}
              onCommit={(v) => store.commit(setFade(store.project.value, id, { outUs: v }), 'フェードアウト')}
            />
          </Field>
        </div>
      </Section>

      <div ref={transRef}>
        <Section title="次のクリップへのトランジション" id="transition-section">
          {!next ? (
            <p class="muted small">最後のクリップです。後ろにクリップを置くと設定できます。</p>
          ) : (
            <>
              <Field label="種類">
                <select
                  aria-label="トランジションの種類"
                  value={tr?.type ?? 'none'}
                  onChange={(e) => {
                    const v = (e.currentTarget as HTMLSelectElement).value as TransitionType | 'none';
                    const pp = store.project.value;
                    if (v === 'none') store.commit(setTransition(pp, id, undefined), 'トランジションを解除');
                    else
                      store.commit(
                        setTransition(pp, id, {
                          type: v,
                          durationUs: tr?.durationUs ?? Math.min(500_000, maxTrans),
                          direction: tr?.direction ?? (v === 'wipe' ? 'right' : v === 'slide' ? 'left' : undefined),
                        }),
                        'トランジションを設定',
                      );
                  }}
                >
                  {TRANSITIONS.map((t) => (
                    <option value={t.value}>{t.label}</option>
                  ))}
                </select>
              </Field>
              {tr && (tr.type === 'wipe' || tr.type === 'slide') && (
                <Field label="方向">
                  <Segmented
                    label="方向"
                    value={tr.direction ?? (tr.type === 'wipe' ? 'right' : 'left')}
                    options={DIRECTIONS}
                    onChange={(d) => store.commit(setTransition(store.project.value, id, { ...tr, direction: d }), 'トランジションの方向')}
                  />
                </Field>
              )}
              {tr && (
                <Field label="長さ" hint={`最大 ${(maxTrans / 1e6).toFixed(2)} 秒`}>
                  <SecondsInput
                    label="トランジションの長さ（秒）"
                    value={tr.durationUs}
                    min={40_000}
                    max={maxTrans}
                    onCommit={(v) => store.commit(setTransition(store.project.value, id, { ...tr, durationUs: v }), 'トランジションの長さ')}
                  />
                </Field>
              )}
            </>
          )}
        </Section>
      </div>

      <Section title="トリム（素材内の位置）">
        <div class="grid2">
          <Field label="開始">
            <SecondsInput
              label="トリム開始（秒）"
              value={clip.inUs}
              min={0}
              max={clip.outUs}
              onCommit={(v) => store.commit(trimClip(store.project.value, id, { inUs: v }), 'トリム')}
            />
          </Field>
          <Field label="終了">
            <SecondsInput
              label="トリム終了（秒）"
              value={clip.outUs}
              min={clip.inUs}
              max={asset?.durationUs}
              onCommit={(v) => store.commit(trimClip(store.project.value, id, { outUs: v }), 'トリム')}
            />
          </Field>
        </div>
        {asset && <p class="muted small">素材の長さ {formatTime(asset.durationUs)}</p>}
      </Section>
    </div>
  );
}
