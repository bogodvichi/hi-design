import type { ReactNode, Ref } from 'react';
import styles from './ModulePageHeader.module.css';

interface ModulePageHeaderProps {
  titleId: string;
  title: string;
  titleAction?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  actionsRef?: Ref<HTMLDivElement>;
  withBreadcrumb?: boolean;
}

export function ModulePageHeader({
  titleId,
  title,
  titleAction,
  subtitle,
  actions,
  actionsRef,
  withBreadcrumb = false,
}: ModulePageHeaderProps) {
  return (
    <header
      className={withBreadcrumb ? `${styles.header} ${styles.withBreadcrumb}` : styles.header}
      data-module-page-header=""
    >
      <div className={styles.row}>
        <div className={styles.titleGroup}>
          <h1 id={titleId} className={styles.title} title={title}>{title}</h1>
          {titleAction}
        </div>
        {actions != null || actionsRef != null ? (
          <div ref={actionsRef} className={styles.actions}>{actions}</div>
        ) : null}
      </div>
      {subtitle != null ? (
        <div className={styles.subtitle}>
          <span className={styles.dot} aria-hidden />
          {subtitle}
        </div>
      ) : null}
    </header>
  );
}
