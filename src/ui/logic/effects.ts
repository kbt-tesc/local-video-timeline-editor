// 効果の配列操作（純関数）
import type { Effect, EffectType } from '../../model/types';

export interface EffectSpec {
  type: EffectType;
  label: string;
  min: number;
  max: number;
  step: number;
  /** 変化なしの値 */
  neutral: number;
  format: (v: number) => string;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

export const EFFECT_SPECS: EffectSpec[] = [
  { type: 'brightness', label: '明るさ', min: 0, max: 3, step: 0.01, neutral: 1, format: pct },
  { type: 'contrast', label: 'コントラスト', min: 0, max: 3, step: 0.01, neutral: 1, format: pct },
  { type: 'saturate', label: '彩度', min: 0, max: 3, step: 0.01, neutral: 1, format: pct },
  { type: 'grayscale', label: 'モノクロ', min: 0, max: 1, step: 0.01, neutral: 0, format: pct },
  { type: 'sepia', label: 'セピア', min: 0, max: 1, step: 0.01, neutral: 0, format: pct },
  { type: 'blur', label: 'ぼかし', min: 0, max: 50, step: 0.5, neutral: 0, format: (v) => `${v}px` },
];

export function effectValue(effects: readonly Effect[], type: EffectType): number {
  const e = effects.find((x) => x.type === type);
  const spec = EFFECT_SPECS.find((s) => s.type === type)!;
  if (!e) return spec.neutral;
  return e.type === 'blur' ? e.px : e.value;
}

/** 効果を設定。変化なしの値なら取り除く。並び順は既存を保ち、新規は末尾 */
export function setEffect(effects: readonly Effect[], type: EffectType, value: number): Effect[] {
  const spec = EFFECT_SPECS.find((s) => s.type === type)!;
  const v = Math.min(spec.max, Math.max(spec.min, value));
  const neutral = Math.abs(v - spec.neutral) < 1e-9;
  const make = (): Effect => (type === 'blur' ? { type, px: v } : ({ type, value: v } as Effect));
  const idx = effects.findIndex((e) => e.type === type);
  if (neutral) return effects.filter((e) => e.type !== type);
  if (idx < 0) return [...effects, make()];
  const out = effects.slice();
  out[idx] = make();
  return out;
}

/** 効果が実際に何か変えているか */
export function hasActiveEffects(effects: readonly Effect[]): boolean {
  return effects.some((e) => {
    const spec = EFFECT_SPECS.find((s) => s.type === e.type);
    if (!spec) return false;
    const v = e.type === 'blur' ? e.px : e.value;
    return Math.abs(v - spec.neutral) > 1e-9;
  });
}
