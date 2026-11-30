import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Button } from '@open-design/components';
import { Icon } from './Icon';
import styles from './Modal.module.css';

interface ModalProps {
  title: string;
  description?: string;
  children?: ReactNode;
  size?: 'small' | 'medium' | 'large';
  alert?: boolean;
  cancelLabel: string;
  confirmLabel: string;
  busy?: boolean;
  confirmDisabled?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function Modal({
  title,
  description,
  children,
  size = 'small',
  alert = false,
  cancelLabel,
  confirmLabel,
  busy = false,
  confirmDisabled = false,
  onCancel,
  onConfirm,
}: ModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className={`${styles.modal} ${styles[size]}`}
      data-modal-size={size}
      role={alert ? 'alertdialog' : undefined}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onClick={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <form className={styles.form} onSubmit={(event) => {
        event.preventDefault();
        if (!busy && !confirmDisabled) onConfirm();
      }}>
        <h2 id={titleId} className={styles.title}>{title}</h2>
        <div className={styles.body}>
          {description ? <p id={descriptionId} className={styles.description}>{description}</p> : null}
          {children}
        </div>
        <div className={styles.actions}>
          <Button type="button" onClick={onCancel} disabled={busy}>{cancelLabel}</Button>
          <Button type="submit" variant="primary" disabled={busy || confirmDisabled} aria-busy={busy}>
            {busy ? <Icon name="spinner" size={16} aria-hidden /> : null}
            {confirmLabel}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
