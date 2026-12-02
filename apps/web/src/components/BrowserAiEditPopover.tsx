import { Button } from '@open-design/components';
import { useRef, useState, type FormEvent } from 'react';
import { useT } from '../i18n';
import type { BrowserElementSnapshot } from './design-browser-tools';
import { Icon } from './Icon';
import styles from './BrowserAiEditPopover.module.css';

export function BrowserAiEditPopover({ target, onSend, onClose }: {
  target: BrowserElementSnapshot;
  onSend: (instruction: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const sendingRef = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const instruction = draft.trim();
    if (!instruction || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setFailed(false);
    try {
      if (!await onSend(instruction)) setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  const { x, y, width, height } = target.position;
  return <>
    <span className={styles.selection} aria-hidden="true" style={{ left: x, top: y, width, height }} />
    <form className={styles.popover} aria-label={t('designBrowser.aiEdit.title')} onSubmit={submit}>
      <div className={styles.header}>
        <strong>{t('designBrowser.aiEdit.title')}</strong>
        <Button type="button" variant="ghost" className={styles.close} onClick={onClose} aria-label={t('common.close')}>
          <Icon name="close" size={16} />
        </Button>
      </div>
      <div className={styles.target} title={target.selector}>{target.text || target.label || target.selector}</div>
      <textarea
        rows={3}
        maxLength={4000}
        aria-label={t('designBrowser.aiEdit.prompt')}
        placeholder={t('designBrowser.aiEdit.prompt')}
        readOnly={sending}
        value={draft}
        onChange={event => setDraft(event.target.value)}
      />
      {failed ? <div className={styles.error} role="alert">{t('designBrowser.aiEdit.sendFailed')}</div> : null}
      <div className={styles.actions}>
        <Button type="submit" variant="primary" disabled={sending || !draft.trim()}>{t('chat.send')}</Button>
      </div>
    </form>
  </>;
}
