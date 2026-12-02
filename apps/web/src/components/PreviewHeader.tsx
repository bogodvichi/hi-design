import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { useAuth } from '../auth/LoginGate';
import { useT } from '../i18n';
import { avatarColorForDisplayName } from '../utils/avatarColor';
import { Icon, type IconName } from './Icon';
import styles from './FileViewerPresentHeader.module.css';

export function PreviewHeader({ title, navigation, children, className, showAvatar = true }: {
  title: string;
  navigation?: ReactNode;
  children?: ReactNode;
  className?: string;
  showAvatar?: boolean;
}) {
  const t = useT();
  const account = useAuth();
  const displayName = account.userInfo?.displayName;
  const name = (typeof displayName === 'string' ? displayName.trim() : '') || account.username;
  const avatarUrl = account.accountAvatarUrl || account.userInfo?.avatarUrl;
  return (
    <header className={`${styles.header} ${className ?? ''}`} data-preview-header="">
      <div className={styles.start}>
        <span className={styles.logo} role="img" aria-label={t('app.brand')} />
        {navigation}
        <span className={styles.title} title={title}>{title}</span>
      </div>
      <div className={styles.actions}>
        {showAvatar && account.username && name ? (
          <span className={styles.avatar} title={name} style={{ background: avatarColorForDisplayName(name) }}>
            {name.slice(0, 1).toUpperCase()}
            {typeof avatarUrl === 'string' && avatarUrl ? (
              <img key={avatarUrl} src={avatarUrl} alt="" onError={event => { event.currentTarget.hidden = true; }} />
            ) : null}
          </span>
        ) : null}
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

export function PreviewFullscreenButton() {
  const t = useT();
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const update = () => setFullscreen(Boolean(document.fullscreenElement));
    update();
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  if (typeof document === 'undefined' || !document.fullscreenEnabled) return null;
  return <PreviewHeaderButton
    icon={fullscreen ? 'minimize' : 'maximize'}
    label={t(fullscreen ? 'common.exitFullscreen' : 'common.fullscreen')}
    onClick={() => {
      const action = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
      void action.catch(() => {});
    }}
  />;
}
