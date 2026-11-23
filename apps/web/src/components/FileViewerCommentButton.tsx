import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { useT } from '../i18n';
import { RemixIcon } from './RemixIcon';
import styles from './FileViewerToolbar.module.css';

interface FileViewerCommentButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  count: number;
  active?: boolean;
  tooltip?: string;
}

/** Shared comment icon, count and toggle semantics for viewer and presentation. */
export const FileViewerCommentButton = forwardRef<HTMLButtonElement, FileViewerCommentButtonProps>(
  function FileViewerCommentButton({ count, active = false, tooltip, className = '', ...props }, ref) {
    const t = useT();
    const label = t('chat.tabComments');
    return (
      <button
        {...props}
        ref={ref}
        type="button"
        className={`${className}${active ? ' active' : ''}`}
        aria-label={count > 0 ? `${label} (${count})` : label}
        aria-pressed={active}
        data-tooltip={active ? t('fileViewer.exitComment') : tooltip ?? label}
        data-tooltip-placement="bottom"
      >
        <RemixIcon name="message-3-line" size={16} />
        {count > 0 ? <span className={styles.commentCount} aria-hidden="true">{count}</span> : null}
      </button>
    );
  },
);
