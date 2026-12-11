// お知らせ: 常に 1 つだけ表示し、履歴に残す
import { describe, expect, it } from 'vitest';
import { clearToastLog, dismissToast, openToastLog, toast, toastLog, toasts, toastUnread } from '../../src/app/uiState';

describe('toast', () => {
  it('新しいお知らせは前のものを置き換え、履歴には新しい順に残る', () => {
    clearToastLog();
    toast('一つ目', 'info', 60_000);
    toast('二つ目', 'error', 60_000);
    expect(toasts.value.map((t) => t.text)).toEqual(['二つ目']);
    expect(toastLog.value.map((e) => e.text)).toEqual(['二つ目', '一つ目']);
    expect(toastUnread.value).toBe(2);
  });

  it('古いお知らせの時間切れで新しいものは消えない。一覧を開くと未読 0', () => {
    clearToastLog();
    toast('A', 'info', 60_000);
    const a = toasts.value[0].id;
    toast('B', 'info', 60_000);
    dismissToast(a);
    expect(toasts.value.map((t) => t.text)).toEqual(['B']);
    openToastLog(true);
    expect(toastUnread.value).toBe(0);
    expect(toasts.value).toEqual([]);
    toast('C', 'info', 60_000);
    expect(toastUnread.value).toBe(0);
    openToastLog(false);
  });
});
