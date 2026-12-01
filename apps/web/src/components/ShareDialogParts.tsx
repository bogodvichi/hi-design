import { Button, DialogHeader, DialogTitle, Input } from '@open-design/components';
import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { copyToClipboard } from '../lib/copy-to-clipboard';
import { Icon } from './Icon';
import { RemixIcon } from './RemixIcon';
import { notifyToast } from './toast-context';
import styles from './UnifiedShareDialog.module.css';

export function ShareDialogHeader({ title, onClose, closeDisabled }: {
  title: string;
  onClose: () => void;
  closeDisabled?: boolean;
}) {
  const t = useT();
  return <DialogHeader className={styles.header}>
    <DialogTitle className={styles.title}>{title}</DialogTitle>
    <button data-dialog-part="close" type="button" className={styles.closeBtn}
      aria-label={t('share.close')} disabled={closeDisabled} onClick={onClose}>
      <RemixIcon name="close-line" size={18} />
    </button>
  </DialogHeader>;
}

export function ShareLinkPanel({ url, hint, emptyHint, status, error, revokeAction }: {
  url?: string;
  hint: string;
  emptyHint?: string;
  status?: 'querying' | 'sharingToTeam' | 'generating';
  error?: string;
  revokeAction?: { label: string; onClick: () => void };
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const resetCopy = useRef<number>();
  useEffect(() => () => window.clearTimeout(resetCopy.current), []);

  async function copy() {
    if (!url) return;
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
          <Button onClick={() => void copy()} className={styles.copyBtn}>{t(copied ? 'share.copied' : 'share.copyLink')}</Button>
        </div>
        <div className={styles.linkActions}>
          <a href={url} target="_blank" rel="noopener noreferrer" className={styles.openPreview}>
            {t('share.openPreview')}
            <RemixIcon name="external-link-line" size={14} />
          </a>
          {revokeAction ? (
            <button type="button" className={`${styles.openPreview} ${styles.revokeLink}`} onClick={revokeAction.onClick}>
              {revokeAction.label}
              <Icon name="unlink" size={14} aria-hidden />
            </button>
          ) : null}
        </div>
      </> : emptyHint ? <p className={styles.linkHint}>{emptyHint}</p> : null}
  </div>;
}
