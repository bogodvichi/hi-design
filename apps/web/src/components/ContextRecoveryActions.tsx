import { Button } from '@open-design/components';
import { useI18n } from '../i18n';
import { Icon } from './Icon';
import styles from './ContextRecoveryActions.module.css';

export function ContextRecoveryActions({ onCompact, onNewConversation, busy, compactAvailable, newConversationDisabled }: {
  onCompact: () => void;
  onNewConversation?: (() => void) | undefined;
  busy: boolean;
  compactAvailable: boolean;
  newConversationDisabled: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className={styles.root} role="group" aria-label={t('chat.contextRecovery.title')} data-testid="context-recovery-actions">
      <div className={styles.actions}>
        <Button className={styles.action} disabled={busy || !compactAvailable}
          title={!compactAvailable ? t('chat.compact.unavailable') : undefined}
          aria-busy={busy} onClick={onCompact}>
          <Icon name={busy ? 'spinner' : 'refresh'} size={14} className={busy ? 'icon-spin' : styles.actionIcon} />
          <span className={styles.actionTitle}>{t(busy ? 'chat.compact.busy' : 'chat.compact.action')}</span>
          <Icon name="chevron-right" size={14} className={styles.actionArrow} />
        </Button>
        <Button className={styles.action} disabled={busy || newConversationDisabled || !onNewConversation} onClick={onNewConversation}>
          <Icon name="plus" size={14} className={styles.actionIcon} />
          <span className={styles.actionTitle}>{t('chat.newConversation')}</span>
          <Icon name="chevron-right" size={14} className={styles.actionArrow} />
        </Button>
      </div>
    </div>
  );
}
