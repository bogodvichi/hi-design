import { useContext, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@open-design/components';
import { Icon } from './Icon';
import { ToastViewportContext } from './toast-context';
import styles from './Modal.module.css';

interface ModalProps {
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  size?: 'small' | 'medium' | 'large';
  alert?: boolean;
  focusCancel?: boolean;
  cancelLabel: string;
  confirmLabel?: string;
  busy?: boolean;
  busyLabel?: string;
  confirmDisabled?: boolean;
  testId?: string;
  cancelTestId?: string;
  confirmTestId?: string;
  onCancel: () => void;
  onConfirm?: () => void;
}

export function Modal({
  title,
  description,
  children,
  size = 'small',
  alert = false,
  focusCancel = alert,
  cancelLabel,
  confirmLabel,
  busy = false,
  busyLabel,
  confirmDisabled = false,
  testId,
  cancelTestId,
  confirmTestId,
  onCancel,
  onConfirm,
}: ModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const viewport = useContext(ToastViewportContext);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousFocus = document.activeElement;
    dialog.showModal();
    return () => {
      const focused = document.activeElement;
      dialog.close();
      if ((focused === document.body || dialog.contains(focused))
        && previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };
  }, []);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !viewport) return;
    // showModal makes everything outside the dialog inert, including body portals.
    const previous = viewport.parentElement;
    dialog.appendChild(viewport);
    return () => {
      if (viewport.parentElement !== dialog) return;
      const host = previous instanceof HTMLDialogElement && previous.open && previous.isConnected
        ? previous : document.fullscreenElement ?? document.body;
      host.appendChild(viewport);
    };
  }, [viewport]);

  useLayoutEffect(() => {
    if (focusCancel && !busy) cancelRef.current?.focus();
  }, [focusCancel, busy]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <dialog
      ref={dialogRef}
      className={`${styles.modal} ${styles[size]}`}
      data-modal-size={size}
      data-testid={testId}
      role={alert ? 'alertdialog' : undefined}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.stopPropagation();
      }}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) onCancel();
      }}
    >
      <form className={styles.form} onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!busy && !confirmDisabled) onConfirm?.();
      }}>
        <h2 id={titleId} className={styles.title}>{title}</h2>
        <div className={styles.body}>
          {description ? <p id={descriptionId} className={styles.description}>{description}</p> : null}
          {children}
        </div>
        <div className={styles.actions}>
          <Button ref={cancelRef} type="button" onClick={onCancel} disabled={busy} data-testid={cancelTestId}>{cancelLabel}</Button>
          {confirmLabel ? <Button type="submit" variant="primary" disabled={busy || confirmDisabled} aria-busy={busy} data-testid={confirmTestId}>
            {busy ? <Icon name="spinner" size={16} aria-hidden /> : null}
            {busy && busyLabel ? busyLabel : confirmLabel}
          </Button> : null}
        </div>
      </form>
    </dialog>,
    document.body,
  );
}
