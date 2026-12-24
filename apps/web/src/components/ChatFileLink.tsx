import type { MouseEventHandler } from 'react';
import { MessageCopyButton } from './MessageCopyButton';
import styles from './ChatFileLink.module.css';

export function ChatFileLink({ path, href, className = '', onClick }: {
  path: string;
  href: string;
  className?: string;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
}) {
  return (
    <span className={styles.fileLink}>
      <a className={`${className} od-tooltip`} href={href} title={path} data-tooltip={path} onClick={onClick}>
        {path.split(/[\\/]/).pop()}
      </a>
      <MessageCopyButton text={path} labelKey="fileViewer.copyPath" />
    </span>
  );
}
