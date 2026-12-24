import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { copyToClipboard } from '../lib/copy-to-clipboard';
import { Icon } from './Icon';
import styles from './MessageCopyButton.module.css';

export function MessageCopyButton({ text, labelKey, testId }: {
  text: string;
  labelKey: 'chat.copyPrompt' | 'assistant.copyMarkdown' | 'fileViewer.copyPath';
  testId?: string;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  async function handleCopy() {
    if (!(await copyToClipboard(text))) return;
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    setCopied(true);
    copyTimerRef.current = setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = undefined;
    }, 2000);
  }

  const label = t(copied ? 'chat.copyDone' : labelKey);
  return (
    <button
      type="button"
      className={`assistant-copy-button od-tooltip ${styles.button}`}
      data-testid={testId}
      data-copied={copied}
      data-tooltip={label}
      data-tooltip-placement="top"
      onClick={() => { void handleCopy(); }}
      aria-label={label}
      title={label}
    >
      <Icon name={copied ? 'check' : 'copy'} size={14} />
    </button>
  );
}
