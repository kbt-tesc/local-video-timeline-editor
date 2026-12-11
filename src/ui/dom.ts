/** 入力欄のフォーカスを外す（pointerdown の preventDefault でフォーカスが残るため） */
export function blurEditable() {
  const a = document.activeElement as HTMLElement | null;
  if (a && a !== document.body && typeof a.blur === 'function' && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) a.blur();
}
