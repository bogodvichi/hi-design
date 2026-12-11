import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { GetCurrentUserAvatarResponse, LanzAccountCredentials } from '@open-design/contracts';
import { loadLanzAccount } from './lanz-account';

import { motion, useReducedMotion } from 'motion/react';
import type { Variants } from 'motion/react';
import { Icon } from '../components/Icon';
import { UpdaterPopup } from '../components/UpdaterPopup';
import { useAppVersion } from '../analytics/provider';
import { notifyWorkspaceContextRefresh } from '../collab/useWorkspaceContext';
import {
  DEFAULT_PASSWORD,
  DEFAULT_USERNAME,
  AUTH_STATUS_REFRESH_EVENT,
  checkAuthStatus,
  clearBrowserAuthSession,
  getRememberedUsername,
  login,
  logout,
} from './auth';
import styles from './LoginGate.module.css';

interface LoginGateProps {
  children: ReactNode;
}

/** Landscape background images for the login split panel. One is picked at
    random per mount so each page load/refresh shows a different backdrop. */
const LANDSCAPE_IMAGES = [
  '/upgrade/landscape-1.jpg',
  '/upgrade/landscape-2.jpg',
  '/upgrade/landscape-3.jpg',
  '/upgrade/landscape-4.jpg',
  '/upgrade/landscape-5.jpg',
];

/** 认证上下文数据 */
export interface AuthContextValue {
  /** 当前登录用户名 */
  username: string | null;
  /** 服务端返回的用户信息 */
  userInfo: any | null;
  accountAvatarUrl?: string | null;
  lanzAccount?: LanzAccountCredentials | null;
  signOut?: () => void;
}

const AuthContext = createContext<AuthContextValue>({
  username: null,
  userInfo: null,
});

/** 在组件树中获取当前认证信息 */
export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}

type SignOutStatus = 'pending' | 'failed' | null;

/* Staggered entrance variants for the login screen. Each child fades in
   and slides up with a spring easing. Respects prefers-reduced-motion. */
function useLoginVariants() {
  const reduced = useReducedMotion();
  return {
    container: {
      hidden: { opacity: 0 },
      visible: {
        opacity: 1,
        transition: reduced ? { duration: 0 } : { staggerChildren: 0.06, delayChildren: 0.1 },
      },
    } as Variants,
    item: {
      hidden: { opacity: 0, y: reduced ? 0 : 12 },
      visible: {
        opacity: 1,
        y: 0,
        transition: reduced ? { duration: 0.15 } : { type: 'spring', stiffness: 400, damping: 28, mass: 0.8 },
      },
    } as Variants,
    card: {
      hidden: { opacity: 0, y: reduced ? 0 : 16, scale: reduced ? 1 : 0.97 },
      visible: {
        opacity: 1,
        y: 0,
        scale: 1,
        transition: reduced ? { duration: 0.2 } : { type: 'spring', stiffness: 300, damping: 26, mass: 0.9 },
      },
    } as Variants,
  };
}

/**
 * Login gate wrapping the whole SPA.
 *
 * Session state is tri-state so the login screen can never flash on entry:
 *  - `null` (unknown): initial server + first client render. A neutral
 *    full-screen surface is shown (no login card, no app content) until a
 *    layout effect confirms the real session state. The browser-painted
 *    pre-hydration HTML therefore never contains the login overlay.
 *  - `true`: a session exists → app unlocked.
 *  - `false`: no session → app locked behind the login screen.
 *
 * Workspace children mount only after authentication. The login screen reports
 * its own readiness (`data-od-app-mounted`) so the desktop splash can reveal it
 * without waiting for the authenticated workspace to mount.
 */
export function LoginGate({ children }: LoginGateProps) {
  // Unknown everywhere (server + first client render) so the prerendered HTML
  // never contains the login overlay; sync the real session state in a layout
  // effect before paint — a returning user never sees a login flash, and
  // SSR/prerender never touches browser storage or `document`.
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [username, setUsername] = useState<string | null>(null);
  const [userInfo, setUserInfo] = useState<any | null>(null);
  const [signOutStatus, setSignOutStatus] = useState<SignOutStatus>(null);
  const authCheck = useRef<AbortController | null>(null);
  const signedOutLocally = useRef(false);
  const [lanzAccount, setLanzAccount] = useState<LanzAccountCredentials | null>(null);
  const [accountAvatar, setAccountAvatar] = useState<{ username: string; url: string } | null>(null);
  const storedAvatarUrl = typeof userInfo?.avatarUrl === 'string' ? userInfo.avatarUrl.trim() : '';
  const accountAvatarUrl = accountAvatar && accountAvatar.username === username ? accountAvatar.url : null;

  useEffect(() => {
    if (authed !== true || !username) {
      setAccountAvatar(null);
      return;
    }
    const controller = new AbortController();
    void fetch('/api/auth/avatar', { cache: 'no-store', signal: controller.signal })
      .then(async (response) => response.ok ? (await response.json()) as GetCurrentUserAvatarResponse : null)
      .then((profile) => {
        if (controller.signal.aborted || !profile) return;
        const url = typeof profile.avatarUrl === 'string' ? profile.avatarUrl.trim() : '';
        setAccountAvatar(url ? { username, url } : null);
      })
      .catch(() => {
        // The login profile remains available while the account avatar lookup fails.
      });
    return () => controller.abort();
  }, [authed, username, storedAvatarUrl]);

  useEffect(() => {
    setLanzAccount(null);
    if (authed !== true || !username) return;
    const controller = new AbortController();
    void loadLanzAccount(username, controller.signal).then((account) => {
      if (!controller.signal.aborted) setLanzAccount(account);
    });
    return () => controller.abort();
  }, [authed, username]);

 useLayoutEffect(() => {
   let retry: ReturnType<typeof setTimeout> | undefined;
   const refresh = () => {
     clearTimeout(retry);
     if (signedOutLocally.current) return;
     authCheck.current?.abort();
     const controller = new AbortController();
     authCheck.current = controller;
     void checkAuthStatus(controller.signal).then((result) => {
       if (controller.signal.aborted) return;
       if (!result.ok && result.error === 'unavailable') {
         // An outage is not a sign-out. Keep the current surface and retry,
         // including during startup when no authenticated answer exists yet.
         retry = setTimeout(refresh, 5000);
         return;
       }
       setAuthed(result.ok);
       setUsername(result.ok ? result.username : null);
       setUserInfo(result.ok ? result.userInfo ?? null : null);
     });
   };
   window.addEventListener(AUTH_STATUS_REFRESH_EVENT, refresh);
   // OA heartbeat only; Hikke and UEDRO remain demand-driven.
   const heartbeat = setInterval(refresh, 5 * 60 * 1000);
   refresh();
   return () => {
     authCheck.current?.abort();
     clearTimeout(retry);
     clearInterval(heartbeat);
     window.removeEventListener(AUTH_STATUS_REFRESH_EVENT, refresh);
   };
 }, []);

  function signOut() {
    if (signOutStatus === 'pending') return;
    // The form can mount immediately. Any stale OA verification must stop
    // before it can write the previous session back to browser storage.
    signedOutLocally.current = true;
    authCheck.current?.abort();
    clearBrowserAuthSession();
    setAuthed(false);
    setUsername(null);
    setUserInfo(null);
    setSignOutStatus('pending');
    void logout().then((ok) => {
      if (ok) notifyWorkspaceContextRefresh();
      setSignOutStatus(ok ? null : 'failed');
    });
  }

  // 获取浏览器指纹
  // useEffect(() => {
  //   let _window = window as any;
  //   _window.Fingerprint2.get({}, (components:any) => {
  //     const values = components.map((component:any) => component.value);
  //     const fingerprintId = _window.Fingerprint2.x64hash128(values.join(''),31);
  //     setFingerprint(fingerprintId);
  //   });
  // }, []);

 if (authed === null) {
    // Session state not confirmed yet: show a neutral surface so neither
    // the app nor the login screen flashes before the check completes.
    // Children are NOT mounted yet so the app's boot logic (which may
    // redirect to /onboarding) does not fire before authentication is
    // confirmed.
   return (
     <div className={styles.appLocked} inert aria-hidden>
       <div className={styles.bootSurface} data-od-window-drag-region aria-hidden />
     </div>
   );
 }
 return (
   <AuthContext.Provider value={{
     username,
     userInfo,
     accountAvatarUrl: accountAvatarUrl || storedAvatarUrl || null,
     lanzAccount: lanzAccount?.username.toLowerCase() === username?.toLowerCase() ? lanzAccount : null,
     signOut,
   }}>
     <div
       className={authed ? undefined : styles.appLocked}
       inert={!authed}
       aria-hidden={!authed}
     >
        {authed ? children : null}
     </div>
      {!authed ? (
        <LoginScreen
          onAuthed={() => {
            signedOutLocally.current = false;
            window.dispatchEvent(new Event(AUTH_STATUS_REFRESH_EVENT));
          }}
          signOutStatus={signOutStatus}
          onRetrySignOut={signOut}
          fingerprint={fingerprint}
        />
      ) : null}
    </AuthContext.Provider>
  );
}

function LoginScreen({ onAuthed, signOutStatus, onRetrySignOut, fingerprint }: {
  onAuthed: () => void;
  signOutStatus: SignOutStatus;
  onRetrySignOut: () => void;
  fingerprint: string | null;
}) {
  // The login form is a ready surface even though AppInner has not mounted.
  useEffect(() => {
    document.documentElement.setAttribute('data-od-app-mounted', '1');
  }, []);

  // Restore only the last successful username; passwords remain empty.
  // Version matches apps/packaged/package.json in packaged builds (the daemon
  // pins it through OD_APP_VERSION); in dev it reflects the running daemon.
  const appVersion = useAppVersion();
  const [username, setUsername] = useState(getRememberedUsername);
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
 const { container: containerVariants, item: itemVariants, card: cardVariants } = useLoginVariants();
 const [bgIndex, setBgIndex] = useState(() => Math.floor(Math.random() * LANDSCAPE_IMAGES.length));

 useEffect(() => {
   const CAROUSEL_INTERVAL = 6000;
   const id = setInterval(() => {
      setBgIndex((prev) => (prev + 1) % LANDSCAPE_IMAGES.length);
   }, CAROUSEL_INTERVAL);
    return () => clearInterval(id);
  }, []);

 async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || signOutStatus === 'pending') return;
    if (signOutStatus === 'failed') {
      onRetrySignOut();
      return;
    }
    setError(null);
    const name = username.trim();
    if (!name || !password) {
      setError('请输入用户名和密码');
      return;
    }
    setPending(true);
    try {
      const result = await login(name, password, remember);
      if (result.ok) {
        setPending(false);
        onAuthed();
      } else if (result.error === 'invalid-credentials') {
        setError('用户名或密码错误');
        setPending(false);
      } else {
        setError('无法连接本地服务，请稍后重试');
        setPending(false);
      }
    } catch(e) {
       setPending(false);
    }
  }

 return (
  <div className={styles.backdrop} data-od-window-drag-region>
    <div className={styles.splitImage} aria-hidden>
        {LANDSCAPE_IMAGES.map((src, i) => (
          <div
            key={src}
            className={styles.splitImageLayer}
            style={{ backgroundImage: `url('${src}')`, opacity: i === bgIndex ? 1 : 0 }}
          />
        ))}
      </div>
    <div className={styles.splitContent}>
     <div className={styles.topRightUpdater}>
        <UpdaterPopup />
      </div>
      {/* {appVersion && appVersion !== '0.0.0' ? (
        <div className={styles.bottomLeftVersion}>
          <span className={styles.versionBadge}>
            <span className={styles.versionDot} />
            v{appVersion}
          </span>
        </div>
      ) : null} */}
      {/* Animated aurora background layers */}
      <div className={styles.aurora} aria-hidden>
        <div className={`${styles.auroraBlob} ${styles.auroraBlob1}`} />
        <div className={`${styles.auroraBlob} ${styles.auroraBlob2}`} />
        <div className={`${styles.auroraBlob} ${styles.auroraBlob3}`} />
      </div>
      <div className={styles.gridOverlay} aria-hidden />
      <div className={styles.vignette} aria-hidden />
      <motion.div
        className="od-login-card"
        variants={cardVariants}
        initial="hidden"
        animate="visible"
      >
        <motion.div
          className="od-login-brand"
          variants={containerVariants}
        >
          <motion.span className="od-login-brand-mark" variants={itemVariants} aria-hidden>
            <span className="od-login-brand-ring" aria-hidden />
            <img className={styles.brandLogo} src="/logo.svg" width={56} height={56} alt="" />
          </motion.span>
          <motion.h1 className="od-login-title" variants={itemVariants}>Hi Design</motion.h1>
          <motion.p className="od-login-subtitle" variants={itemVariants}>请用OA账号登录</motion.p>
          {/* {fingerprint ? <p className={styles.fingerprint}>{fingerprint}</p> : null} */}
        </motion.div>

        <motion.form
          className="od-login-form"
          onSubmit={handleSubmit}
          noValidate
          variants={containerVariants}
        >
          <motion.label className="od-login-field" variants={itemVariants}>
            <span className="od-login-field-label">用户名</span>
            <input
              className="od-login-input"
              type="text"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder="请输入用户名"
              autoComplete="username"
              autoFocus
              spellCheck={false}
            />
          </motion.label>

          <motion.label className="od-login-field" variants={itemVariants}>
            <span className="od-login-field-label">密 码</span>
            <span className="od-login-input-wrap">
              <input
                className="od-login-input"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="请输入密码"
                autoComplete="current-password"
              />
              <button
                type="button"
                className="od-login-icon-button od-login-password-toggle"
                onClick={() => setShowPassword((value) => !value)}
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
              >
                <Icon name={showPassword ? 'eye-off' : 'eye'} size={16} />
              </button>
            </span>
          </motion.label>

          <motion.label className={styles.remember} variants={itemVariants}>
            <input
              type="checkbox"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
            />
            <span>记住登录状态</span>
          </motion.label>

          {error ? <motion.p className="od-login-error" variants={itemVariants} initial={{ opacity: 0 }} animate={{ opacity: 1 }}>{error}</motion.p> : null}
          {signOutStatus === 'failed' ? (
            <motion.p className="od-login-error" variants={itemVariants} role="alert">退出登录失败，请重试</motion.p>
          ) : null}

          <motion.button type="submit" className="od-login-submit primary" disabled={pending || signOutStatus === 'pending'} variants={itemVariants} whileHover={{ scale: 1.01 }} whileTap={{ scale: 0.98 }}>
            {signOutStatus === 'pending' ? '正在退出…' : signOutStatus === 'failed' ? '重试退出' : pending ? '登录中…' : '登录'}
          </motion.button>
        </motion.form>
     </motion.div>
     </div>
   </div>
 );
}
