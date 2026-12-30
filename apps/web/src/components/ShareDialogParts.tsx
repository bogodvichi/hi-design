import { Button, Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle, Input } from '@open-design/components';
import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n';
import { copyToClipboard } from '../lib/copy-to-clipboard';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { RemixIcon } from './RemixIcon';
import { notifyToast } from './toast-context';
import styles from './UnifiedShareDialog.module.css';

export function ShareDialogFrame({ title, onClose, portalHost, toolbar, bodyRef, closeLabel, action, secondaryAction, children }: {
  title: string;
  onClose: () => void;
  portalHost?: HTMLElement | null;
  toolbar?: ReactNode;
  bodyRef?: Ref<HTMLDivElement>;
  closeLabel?: string;
  action?: { label: string; disabled: boolean; onClick: () => void };
  secondaryAction?: { label: string; disabled?: boolean; onClick: () => void };
  children: ReactNode;
}) {
  const t = useT();
  return createPortal(
    <Dialog data-present-share-dialog={portalHost ? '' : undefined}
      onClose={onClose} closeOnEscape ariaLabel={title} className={styles.dialog} backdropClassName={styles.backdrop}>
      <ShareDialogHeader title={title} onClose={onClose} />
      {toolbar}
      <DialogBody className={styles.body} ref={bodyRef}>{children}</DialogBody>
      <DialogFooter className={styles.footer}>
        <Button onClick={onClose} className={styles.footerSecondary}>{closeLabel ?? t('share.close')}</Button>
        {secondaryAction ? (
          <Button
            onClick={secondaryAction.onClick}
            disabled={secondaryAction.disabled}
            className={styles.footerSecondary}
          >
            <span>{secondaryAction.label}</span>
          </Button>
        ) : null}
        {action ? <Button data-share-confirm="" onClick={action.onClick} disabled={action.disabled} className={styles.footerAction}>
          {action.label}
        </Button> : null}
      </DialogFooter>
    </Dialog>,
    portalHost ?? document.body,
  );
}

function ShareDialogHeader({ title, onClose }: {
  title: string;
  onClose: () => void;
}) {
  const t = useT();
  return <DialogHeader className={styles.header}>
    <DialogTitle className={styles.title}>{title}</DialogTitle>
    <button data-dialog-part="close" type="button" className={styles.closeBtn}
      aria-label={t('share.close')} onClick={onClose}>
      <RemixIcon name="close-line" size={18} />
    </button>
  </DialogHeader>;
}

/** Centered icon-and-title progress panel shared by the compile gate and the review check. */
export function ShareDialogProgressPanel({ icon, title, loading = false }: {
  icon: string;
  title: string;
  loading?: boolean;
}) {
  return <div className={styles.vueCompilePanel}>
    <div
      className={`${styles.vueCompileIcon}${loading ? ` ${styles.vueCompileIconLoading}` : ''}`}
      aria-hidden="true"
    >
      <RemixIcon name={icon} size={24} />
    </div>
    <p className={styles.vueCompileTitle}>{title}</p>
  </div>;
}

export function ShareLinkRevokeConfirmation({ description, busy, onCancel, onConfirm }: {
  description: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  return <Modal alert title={t('share.revokeLink')} description={description}
    cancelLabel={t('common.back')} confirmLabel={t('share.revokeLinkAction')}
    busy={busy} onCancel={onCancel} onConfirm={onConfirm} />;
}

export function ShareLinkPanel({ url, hint, emptyHint, status, error, onRevoke, simulateCopy }: {
  simulateCopy?: () => void;
  url?: string;
  hint: string;
  emptyHint?: string;
  status?: 'querying' | 'sharingToTeam' | 'generating';
  error?: string;
  onRevoke?: () => void;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const resetCopy = useRef<number>();
  useEffect(() => () => window.clearTimeout(resetCopy.current), []);

  async function copy() {
    if (!url) return;
    if (simulateCopy) return simulateCopy();
    const success = await copyToClipboard(url);
    notifyToast({ message: t(success ? 'feedback.copied' : 'feedback.copyFailed'), tone: success ? 'success' : 'error' });
    if (success) {
      setCopied(true);
      window.clearTimeout(resetCopy.current);
      resetCopy.current = window.setTimeout(() => setCopied(false), 2000);
    }
  }

  return <div className={styles.linkPanel}>
    <div className={styles.linkSymbol}><RemixIcon name="link" size={24} /></div>
    <p className={styles.linkHeading}>{t('share.linkLabel')}</p>
    <p className={styles.linkHint}>{hint}</p>
    {status ? <p className={styles.linkHint} role="status">{t(`share.${status}`)}</p>
      : error ? <p className={styles.error} role="alert">{error}</p>
      : url ? <>
        <div className={styles.copyRow}>
          <Input aria-label={t('share.linkLabel')} readOnly value={url} className={styles.linkInput} />
          <Button data-guide-copy={simulateCopy ? '' : undefined} onClick={() => void copy()} className={styles.copyBtn}>{t(copied ? 'share.copied' : 'share.copyLink')}</Button>
        </div>
        {!simulateCopy && <div className={styles.linkActions}>
          <a href={url} target="_blank" rel="noopener noreferrer" className={styles.openPreview}>
            {t('share.openPreview')}
            <RemixIcon name="external-link-line" size={14} />
          </a>
          {onRevoke ? (
            <button type="button" className={`${styles.openPreview} ${styles.revokeLink}`} onClick={onRevoke}>
              {t('share.revokeLink')}
              <Icon name="unlink" size={14} aria-hidden />
            </button>
          ) : null}
        </div>}
      </> : emptyHint ? <p className={styles.linkHint}>{emptyHint}</p> : null}
  </div>;
}
