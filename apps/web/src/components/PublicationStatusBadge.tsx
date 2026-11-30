import type { CommunityPublicationStatus } from '@open-design/contracts';
import { useT } from '../i18n';
import styles from './MyPublishes.module.css';

export function PublicationStatusBadge({ status }: { status: CommunityPublicationStatus }) {
  const t = useT();
  const published = status === 'published';
  return (
    <span className={[
      styles.publicationBadge,
      published ? styles['publicationBadge--published'] : '',
    ].filter(Boolean).join(' ')}>
      {t(published ? 'squareScope.published' : 'squareScope.unpublished')}
    </span>
  );
}
