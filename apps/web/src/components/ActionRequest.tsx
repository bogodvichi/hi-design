import { useId, useState } from 'react';
import type { ChatActionCard, DevelopmentAction } from '@open-design/contracts';
import { useT } from '../i18n';
import type { Dict } from '../i18n/types';
import type { ChatMessage } from '../types';
import { Icon, type IconName } from './Icon';
import styles from './ActionRequest.module.css';

/** User messages the transcript renders as a titled card whose prompt is collapsed. */
export type ChatMessageActionKind = DevelopmentAction | ChatActionCard;

type ActionMessageLike = Pick<ChatMessage, 'developmentAction' | 'actionCard'>;

const PRESENTATION = {
  preview: { title: 'developerTools.start', icon: 'play' },
  build: { title: 'developerTools.build', icon: 'hammer' },
  'git-pull': { title: 'homeGitBranch.pullTitle', icon: 'download' },
  'git-commit': { title: 'homeGitBranch.commitTitle', icon: 'check' },
  'git-push': { title: 'homeGitBranch.pushTitle', icon: 'upload' },
  'source-edit': { title: 'manualEdit.sourceSync.cardTitle', icon: 'file-code' },
  'html-split': { title: 'htmlReviewSplit.cardTitle', icon: 'blocks' },
} satisfies Record<ChatMessageActionKind, { title: keyof Dict; icon: IconName }>;

export function chatMessageActionKind(message: ActionMessageLike): ChatMessageActionKind | null {
  return message.developmentAction ?? message.actionCard ?? null;
}

export function chatActionTitleKey(action: ChatMessageActionKind): keyof Dict {
  return PRESENTATION[action].title;
}

export function ActionRequest({ action, instructions }: { action: ChatMessageActionKind; instructions: string }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const presentation = PRESENTATION[action];
  return <div className={`user-text user-bubble ${styles.bubble}`} data-user-action-card={action}>
    <div className={styles.summary}>
      <span className={styles.icon} aria-hidden="true"><Icon name={presentation.icon} size={22} /></span>
      <div className={styles.copy}>
        <span className={styles.title}>{t(presentation.title)}</span>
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
