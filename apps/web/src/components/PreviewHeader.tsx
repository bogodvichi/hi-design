import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { useT } from '../i18n';
import { Icon, type IconName } from './Icon';
import styles from './FileViewerPresentHeader.module.css';

export function PreviewHeader({ title, navigation, children, className }: {
  title: string;
  navigation?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const t = useT();
  return (
    <header className={`${styles.header} ${className ?? ''}`} data-preview-header="">
      <div className={styles.start}>
        <span className={styles.logo} role="img" aria-label={t('app.brand')} />
        {navigation}
        <span className={styles.title} title={title}>{title}</span>
      </div>
      <div className={styles.actions}>
        {children}
      </div>
    </header>
  );
}

export function PreviewHeaderButton({ icon, label, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: IconName;
  label: string;
}) {
  return (
    <button {...props} type="button" className={`${styles.icon} ${className}`} title={label} aria-label={label}>
      <Icon name={icon} size={18} />
    </button>
  );
}

export function PreviewHeaderDivider() {
  return <span className={styles.divider} role="separator" aria-orientation="vertical" />;
}

export function PreviewFullscreenButton({ showDivider = false }: { showDivider?: boolean }) {
  const t = useT();
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const update = () => setFullscreen(Boolean(document.fullscreenElement));
    update();
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  if (typeof document === 'undefined' || !document.fullscreenEnabled) return null;
  return <>
    {showDivider && <PreviewHeaderDivider />}
    <PreviewHeaderButton
      icon={fullscreen ? 'minimize' : 'maximize'}
      label={t(fullscreen ? 'common.exitFullscreen' : 'common.fullscreen')}
      onClick={() => {
        const action = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
        void action.catch(() => {});
      }}
    />
  </>;
}
