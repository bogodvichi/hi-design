import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { useT } from '../i18n';
import { RemixIcon } from './RemixIcon';
import styles from './FileViewerToolbar.module.css';

interface FileViewerCommentButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  count: number;
  compactCount?: boolean;
  active?: boolean;
  tooltip?: string;
  'data-preview-overlay-button'?: '';
}

/** Shared comment icon, count and toggle semantics for viewer and presentation. */
export const FileViewerCommentButton = forwardRef<HTMLButtonElement, FileViewerCommentButtonProps>(
  function FileViewerCommentButton({ count, compactCount, active = false, tooltip, className = '', onClick, ...props }, ref) {
    const t = useT();
    const label = props['aria-label'] ?? t('chat.tabComments');
    const actionLabel = tooltip ?? t(active ? 'fileViewer.closeComments' : 'fileViewer.openComments');
    return (
      <button
        {...props}
        ref={ref}
        type="button"
        className={`${className}${active ? ' active' : ''}`}
        aria-label={count > 0 ? `${label} (${count})` : label}
        aria-pressed={active}
        aria-expanded={active}
        data-tooltip={actionLabel}
        data-tooltip-placement="bottom"
        title={props['data-preview-overlay-button'] !== undefined ? actionLabel : undefined}
        onClick={(event) => {
          event.stopPropagation();
          onClick?.(event);
        }}
      >
        <RemixIcon name="question-answer-line" size={16} />
        {count > 0 ? <span className={styles.commentCount} aria-hidden="true">{compactCount && count > 99 ? '99+' : count}</span> : null}
      </button>
    );
  },
);
