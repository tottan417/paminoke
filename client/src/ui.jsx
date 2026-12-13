import { useEffect, useId, useRef } from 'react';
import { formatJst, formatJstFull } from './format.js';

export function BrandMark() {
  return (
    <svg className="mark" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path d="M10.5 3.5c-2.4 4.6 3.6 6.4-.6 11.2C6.4 19.2 12.4 21.2 10.2 28.5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M16.2 2.8c-1.8 4.8 3.2 6.6 0 11.4-3.4 5 2.4 7 .2 15" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M21.6 5.2c-1.4 3.8 2.4 5.4-.2 9.2-2.6 3.8 1.8 5.6.2 11.2" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

export function IconTimeline() {
  return (
    <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
      <path d="M5 6.5h14M5 12h14M5 17.5h9" />
    </svg>
  );
}

export function IconChat() {
  return (
    <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
      <path d="M6 16.5 4.5 19.5V7.2A2.2 2.2 0 0 1 6.7 5h10.6A2.2 2.2 0 0 1 19.5 7.2v6.1a2.2 2.2 0 0 1-2.2 2.2H6z" />
    </svg>
  );
}

export function IconSettings() {
  return (
    <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M12 4.5v2M12 17.5v2M4.5 12h2M17.5 12h2M6.4 6.4l1.4 1.4M16.2 16.2l1.4 1.4M17.6 6.4l-1.4 1.4M7.8 16.2l-1.4 1.4" />
    </svg>
  );
}

export function IconCopy() {
  return (
    <svg viewBox="0 0 24 24" className="icon icon-sm" aria-hidden="true">
      <rect x="8" y="8" width="11" height="11" rx="2" />
      <path d="M6 15.5H5.5A1.5 1.5 0 0 1 4 14V5.5A1.5 1.5 0 0 1 5.5 4H14a1.5 1.5 0 0 1 1.5 1.5V6" />
    </svg>
  );
}

export function Avatar({ name }) {
  const letter = (name || '匿').trim().slice(0, 1) || '匿';
  return (
    <span className="avatar" aria-hidden="true">
      {letter}
    </span>
  );
}

export function TimeText({ ts, testId = 'post-time' }) {
  return (
    <time dateTime={new Date(ts).toISOString()} title={formatJstFull(ts)} data-testid={testId}>
      {formatJst(ts)} JST
    </time>
  );
}

export function ToastStack({ toasts }) {
  if (!toasts.length) return null;
  return (
    <div className="toast-stack" aria-live="polite">
      {toasts.map((toast) => (
        <div className="toast" key={toast.id} role="status">
          {toast.message}
        </div>
      ))}
    </div>
  );
}

export function Modal({ title, children, onClose }) {
  const ref = useRef(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return undefined;
    if (!dialog.open) dialog.showModal();
    const onCancel = (event) => {
      event.preventDefault();
      onCloseRef.current?.();
    };
    dialog.addEventListener('cancel', onCancel);
    return () => dialog.removeEventListener('cancel', onCancel);
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal"
      aria-labelledby={titleId}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal-card">
        <h2 id={titleId}>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}
