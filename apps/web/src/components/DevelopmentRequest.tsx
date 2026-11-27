import { useId, useState } from 'react';
import type { DevelopmentAction } from '@open-design/contracts';
import { useT } from '../i18n';
import { Icon } from './Icon';
import styles from './DevelopmentRequest.module.css';

export function DevelopmentRequest({ action, instructions }: { action: DevelopmentAction; instructions: string }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  return <div className={`user-text user-bubble ${styles.bubble}`} data-user-action-card="development-action">
    <div className={styles.summary}>
      <span className={styles.icon} aria-hidden="true"><Icon name={action === 'build' ? 'hammer' : 'play'} size={22} /></span>
      <div className={styles.copy}>
        <span className={styles.title}>{t(action === 'build' ? 'developerTools.build' : 'developerTools.start')}</span>
        <button type="button" className={styles.toggle} aria-label={t('developerTools.instructions')}
          aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(value => !value)}>
          {t('developerTools.instructions')}
          <Icon name="chevron-down" size={12} className={expanded ? styles.chevronExpanded : undefined} />
        </button>
      </div>
    </div>
    <div id={detailsId} className={styles.instructions} hidden={!expanded}>{instructions}</div>
  </div>;
}
