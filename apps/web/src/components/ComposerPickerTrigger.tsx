import { useRef, type ButtonHTMLAttributes, type RefObject } from 'react';
import { Icon, type IconName } from './Icon';
import styles from './ComposerPickerTrigger.module.css';

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: IconName;
  iconClassName?: string;
  triggerRef?: RefObject<HTMLButtonElement>;
  clearAction?: { label: string; onClear: () => void };
}

export function ComposerPickerTrigger({
  icon,
  iconClassName,
  triggerRef,
  clearAction,
  children,
  ...buttonProps
}: Props) {
  const localTriggerRef = useRef<HTMLButtonElement>(null);
  const buttonRef = triggerRef ?? localTriggerRef;

  return (
    <div className={styles.row}>
      <button ref={buttonRef} type="button" data-composer-directory-trigger {...buttonProps}>
        <Icon name={icon} size={14} className={iconClassName} data-picker-leading-icon />
        {children}
      </button>
      {clearAction ? (
        <button
          type="button"
          className={`${styles.clear} od-tooltip`}
          aria-label={clearAction.label}
          data-tooltip={clearAction.label}
          onClick={() => {
            buttonRef.current?.focus();
            clearAction.onClear();
          }}
        >
          <Icon name="close-circle-fill" size={14} />
        </button>
      ) : null}
    </div>
  );
}
