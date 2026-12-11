// フォーム部品。スライダーは操作中 preview、離したら commit。
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { parseSecText, usToSecText } from './logic/time';

/**
 * 見出し付きの入力欄。中に複数の操作部品（ボタン列・ラジオ）を入れても誤作動しないよう
 * <label> ではなく role="group" + aria-labelledby にする（各部品には aria-label を付ける）。
 */
export function Field({ label, children, hint, wide }: { label: string; children: ComponentChildren; hint?: string; wide?: boolean }) {
  const id = useId();
  return (
    <div class={`field${wide ? ' field-wide' : ''}`} role="group" aria-labelledby={id}>
      <span class="field-label" id={id}>
        {label}
      </span>
      <div class="field-control">{children}</div>
      {hint && <span class="field-hint">{hint}</span>}
    </div>
  );
}

export interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format?: (v: number) => string;
  /** ドラッグ中（仮反映） */
  onInput: (v: number) => void;
  /** 確定 */
  onCommit: (v: number) => void;
  /** 操作したが値が元に戻って change が来なかったとき（仮反映の取り消し） */
  onCancel?: () => void;
  disabled?: boolean;
  /** 値 ⇔ スライダー位置の変換（対数スケール用） */
  toSlider?: (v: number) => number;
  fromSlider?: (s: number) => number;
  sliderMin?: number;
  sliderMax?: number;
  sliderStep?: number;
}

export function Slider(props: SliderProps) {
  const { label, value, format, disabled } = props;
  const to = props.toSlider ?? ((v: number) => v);
  const from = props.fromSlider ?? ((s: number) => s);
  // input だけ来て change が来ない（ドラッグして元の値で離した）と preview が残り続けるので、
  // 操作の終わり（pointerup / keyup / blur）に未確定なら取り消す。change が先に来るよう 1 タスク遅らせる
  const pending = useRef(false);
  const settle = () => {
    setTimeout(() => {
      if (!pending.current) return;
      pending.current = false;
      props.onCancel?.();
    }, 0);
  };
  return (
    <div class="slider-row">
      <div class="slider-head">
        <span class="field-label">{label}</span>
        <output class="slider-value">{format ? format(value) : String(value)}</output>
      </div>
      <input
        type="range"
        aria-label={label}
        min={props.sliderMin ?? props.min}
        max={props.sliderMax ?? props.max}
        step={props.sliderStep ?? props.step}
        value={to(value)}
        disabled={disabled}
        onInput={(e) => {
          pending.current = true;
          props.onInput(from(Number((e.currentTarget as HTMLInputElement).value)));
        }}
        onChange={(e) => {
          pending.current = false;
          props.onCommit(from(Number((e.currentTarget as HTMLInputElement).value)));
        }}
        onPointerUp={settle}
        onPointerCancel={settle}
        onKeyUp={settle}
        onBlur={settle}
      />
    </div>
  );
}

/** 秒の入力欄（Enter / フォーカスが外れたら確定） */
export function SecondsInput({
  value,
  onCommit,
  min,
  max,
  label,
  disabled,
}: {
  value: number;
  onCommit: (us: number) => void;
  min?: number;
  max?: number;
  label: string;
  disabled?: boolean;
}) {
  const [text, setText] = useState(usToSecText(value));
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setText(usToSecText(value));
  }, [value, editing]);
  const commit = () => {
    setEditing(false);
    const us = parseSecText(text);
    if (us === null) {
      setText(usToSecText(value));
      return;
    }
    let v = us;
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    setText(usToSecText(v));
    if (v !== value) onCommit(v);
  };
  return (
    <span class="sec-input">
      <input
        type="text"
        inputMode="decimal"
        aria-label={label}
        value={text}
        disabled={disabled}
        onFocus={() => setEditing(true)}
        onInput={(e) => setText((e.currentTarget as HTMLInputElement).value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            setText(usToSecText(value));
            setEditing(false);
            (e.currentTarget as HTMLInputElement).blur();
          }
        }}
      />
      <span class="unit">秒</span>
    </span>
  );
}

/** 数値の入力欄（Enter / フォーカスが外れたら確定） */
export function NumberInput({
  value,
  onCommit,
  min,
  max,
  step = 1,
  label,
  unit,
}: {
  value: number;
  onCommit: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  label: string;
  unit?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const commit = () => {
    const el = ref.current;
    if (!el) return;
    let v = Number(el.value);
    if (!Number.isFinite(v)) {
      el.value = String(value);
      return;
    }
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    el.value = String(v);
    if (v !== value) onCommit(v);
  };
  return (
    <span class="num-input">
      <input
        ref={ref}
        type="number"
        aria-label={label}
        value={value}
        min={min}
        max={max}
        step={step}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
        }}
      />
      {unit && <span class="unit">{unit}</span>}
    </span>
  );
}

/** 選択肢のボタン列 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div class="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          type="button"
          role="radio"
          aria-checked={o.value === value}
          class={o.value === value ? 'on' : ''}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Section({ title, children, id, actions }: { title: string; children: ComponentChildren; id?: string; actions?: ComponentChildren }) {
  return (
    <section class="prop-section" id={id}>
      <header class="prop-section-head">
        <h3>{title}</h3>
        {actions}
      </header>
      <div class="prop-section-body">{children}</div>
    </section>
  );
}
