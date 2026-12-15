import { useT } from '../i18n';
import styles from './FolderCardTitle.module.css';

export function FolderCardTitle({ folderName, subfolderCount, projectCount }: {
  folderName: string;
  subfolderCount: number;
  projectCount: number;
}) {
  const t = useT();
  const count = subfolderCount + projectCount;

  return (
    <div className={styles.title}>
      <svg viewBox="0 0 16 16" width="16" height="16" fill="none" className={styles.icon} aria-hidden="true">
        <path d="M1.5 1L7.11362 1C7.75952 1 8.36567 1.31193 8.74109 1.83752L11 5L0 5L0 2.5C0 1.67157 0.671573 1 1.5 1Z" fill="rgb(253,153,52)" fillRule="evenodd" />
        <path d="M0 3L14 3C15.1046 3 16 3.89543 16 5L16 13C16 14.1046 15.1046 15 14 15L2 15C0.89543 15 0 14.1046 0 13L0 3Z" fill="rgb(255,197,15)" fillRule="evenodd" />
      </svg>
      <span className={styles.name}>{folderName}</span>
      <span className={styles.count} aria-hidden="true">{count}</span>
      <span className="sr-only">{t('teamSpace.folderItemCount', { n: count })}</span>
    </div>
  );
}
