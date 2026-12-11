import { useEffect, useRef } from 'preact/hooks';
import { confirmRequest } from '../app/uiState';

export function ConfirmDialog() {
  const req = confirmRequest.value;
  const okRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!req) return;
    okRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        req.resolve(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [req]);
  if (!req) return null;
  return (
    <div class="modal-backdrop" onClick={(e) => e.target === e.currentTarget && req.resolve(false)}>
      <div class="modal confirm-modal" role="alertdialog" aria-modal="true" aria-label={req.title ?? '確認'}>
        {req.title && <h2 class="confirm-title">{req.title}</h2>}
        <p class="confirm-text">{req.message}</p>
        <div class="dialog-actions">
          {!req.info && (
            <button type="button" class="btn" onClick={() => req.resolve(false)}>
              キャンセル
            </button>
          )}
          <button type="button" class="btn primary" ref={okRef} onClick={() => req.resolve(true)}>{req.okLabel}</button>
        </div>
      </div>
    </div>
  );
}
