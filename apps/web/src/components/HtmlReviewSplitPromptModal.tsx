import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@open-design/components';
import { useT } from '../i18n';
import { copyToClipboard } from '../lib/copy-to-clipboard';
import type { HtmlDeliveryActions } from './HtmlDeliveryPreview';
import deliveryStyles from './HtmlDeliveryPreview.module.css';
import { RemixIcon } from './RemixIcon';
import { ShareDialogFrame, ShareDialogProgressPanel } from './ShareDialogParts';
import styles from './HtmlReviewSplitPromptModal.module.css';

interface Props {
  open: boolean;
  name: string;
  phase?: 'checking' | 'split';
  actions?: HtmlDeliveryActions;
  portalHost?: HTMLElement | null;
  onClose: () => void;
  onStartReview: () => void;
}

export function HtmlReviewSplitPromptModal({
  open,
  name,
  phase = 'split',
  actions,
  portalHost,
  onClose,
  onStartReview,
}: Props) {
  const t = useT();
  const titleId = useId();
  const descriptionId = useId();
  const checking = phase === 'checking';
  const prompt = t('htmlReviewSplit.prompt', { file: name });
  const [sendState, setSendState] = useState<'idle' | 'sending' | 'error'>('idle');
  const [copied, setCopied] = useState<boolean | null>(null);
  const sending = useRef(false);
  const copyButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setSendState('idle');
    setCopied(null);
    sending.current = false;
    previousFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    return () => {
      const previous = previousFocusRef.current;
      previousFocusRef.current = null;
      if (previous?.isConnected) previous.focus();
    };
  }, [open, name]);

  useEffect(() => {
    if (!open || checking) return;
    copyButtonRef.current?.focus();
  }, [open, checking]);

  useEffect(() => {
    if (!open || checking) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, checking, onClose]);

  if (!open || typeof document === 'undefined') return null;

  if (checking) {
    return (
      <ShareDialogFrame
        portalHost={portalHost}
        title={t('htmlReviewSplit.startReview')}
        closeLabel={t('common.cancel')}
        onClose={onClose}
      >
        <ShareDialogProgressPanel
          icon="file-search-line"
          loading
          title={t('htmlReviewSplit.checkingTitle')}
        />
      </ShareDialogFrame>
    );
  }

  const copy = async () => {
    setCopied(await copyToClipboard(prompt));
  };

  const send = async () => {
    if (!actions?.send || actions.disabled || sending.current || sendState === 'sending') return;
    sending.current = true;
    setSendState('sending');
    try {
      if (await actions.send(prompt)) {
        // The instruction now lives in the chat, so the prompt closes and
        // hands the user back to the conversation.
        onClose();
        return;
      }
    } catch {
      // Keep a rejected request retryable, matching HtmlDeliveryPreview.
    }
    sending.current = false;
    setSendState('error');
  };

  return createPortal(
    <div className={styles.overlay}>
      <div
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        data-testid="html-review-split-prompt"
      >
        <section className={deliveryStyles.card}>
          <div className={deliveryStyles.heading}>
            <span className={deliveryStyles.icon}>
              <RemixIcon name="error-warning-line" size={20} />
            </span>
            <h3 id={titleId} className={styles.title}>{t('htmlReviewSplit.title')}</h3>
            <Button variant="ghost" size="icon" className={styles.close}
              aria-label={t('htmlReviewSplit.close')} onClick={onClose}>
              <RemixIcon name="close-line" size={18} />
            </Button>
          </div>
          <p id={descriptionId} className={deliveryStyles.reason}>
            {t('htmlReviewSplit.description')}
          </p>
          <div className={deliveryStyles.prompt}>
            <div className={deliveryStyles.label}>
              <RemixIcon name="sparkling-line" size={15} />{t('htmlReviewSplit.recommendation')}
            </div>
            <p className={styles.promptText}>{prompt}</p>
          </div>
          <div className={deliveryStyles.actions}>
            <Button ref={copyButtonRef} variant="ghost" onClick={() => void copy()}>
              <RemixIcon name={copied ? 'check-line' : 'file-copy-line'} />
              {t(copied ? 'htmlReviewSplit.copied' : 'htmlReviewSplit.copy')}
            </Button>
            {actions?.send && (
              <Button variant="primary" disabled={actions.disabled || sendState === 'sending'}
                onClick={() => void send()}>
                <RemixIcon name="send-plane-line" />
                {t(sendState === 'sending' ? 'htmlReviewSplit.sending'
                  : sendState === 'error' ? 'htmlReviewSplit.retrySend' : 'htmlReviewSplit.send')}
              </Button>
            )}
            <Button onClick={onStartReview}>
              <RemixIcon name="draft-line" />
              {t('htmlReviewSplit.startReview')}
            </Button>
          </div>
          <div role="status" className={deliveryStyles.message}>
            {copied === false ? t('htmlReviewSplit.copyFailed') : sendState === 'error'
              ? t('htmlReviewSplit.rejected') : !actions?.send ? t('htmlReviewSplit.readonly') : null}
          </div>
        </section>
      </div>
    </div>,
    document.body,
  );
}
