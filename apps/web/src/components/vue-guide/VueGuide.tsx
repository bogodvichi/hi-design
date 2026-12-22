import { Button, Dialog, DialogDescription, DialogTitle } from '@open-design/components';
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { AgentInfo, AppConfig, Project } from '../../types';
import type { ModelConnection, WorkspaceCollabContext } from '@open-design/contracts';
import { useT } from '../../i18n';
import { Icon } from '../Icon';
import styles from './VueGuide.module.css';

const Lesson = lazy(() => import('./VueLesson'));
const OpenGuide = createContext<(() => void) | undefined>(undefined);
export const useOpenVueGuide = () => useContext(OpenGuide);

type Mode = 'invite' | 'lesson' | 'done';

function showGuideDialog(dialog: HTMLDialogElement | null) {
  if (!dialog || dialog.open) return;
  if (dialog.showModal) dialog.showModal();
  else dialog.open = true;
}

export interface GuideSurface {
  config: AppConfig;
  modelConnections: ModelConnection[];
  agents: AgentInfo[];
  projects: Project[];
  workspace: WorkspaceCollabContext | null;
}

export function VueGuideProvider({ account, ready, children, surface, onStartDesign }: {
  onStartDesign: () => void;
  surface?: GuideSurface;
  account: string | null;
  ready: boolean;
  children: ReactNode;
}) {
  const t = useT();
  const [mode, setMode] = useState<Mode | null>(null);
  const shell = useRef<HTMLDialogElement>(null);
  const invite = useCallback(() => {
    setMode('invite');
    // A native close can precede its event. Re-selecting the same mode
    // would otherwise leave the existing dialog hidden.
    showGuideDialog(shell.current);
  }, []);
  const start = () => setMode('lesson');
  const close = () => setMode(null);
  const startDesign = () => {
    close();
    onStartDesign();
  };
  const owner = useRef(account);
  useEffect(() => {
    if (owner.current !== account) {
      owner.current = account;
      setMode(null);
    }
  }, [account]);
  useEffect(() => {
    if (!ready || !account) return;
    // One invitation per account for the release introducing this lesson.
    // Unrelated application updates must not re-arm it.
    const key = 'hidesign:vue-guide:v1:' + account;
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, 'shown');
      setMode(current => current ?? 'invite');
    } catch {
      // Storage unavailable: manual replay remains available.
    }
  }, [account, ready]);

  const open = mode !== null;
  useLayoutEffect(() => {
    const el = shell.current;
    if (!el) return;
    // Keep the real workspace mounted but inert, including its portaled UI.
    showGuideDialog(el);
    return () => el.close?.();
  }, [open]);

  return <OpenGuide.Provider value={invite}>
    {children}
    {mode && createPortal(
      <dialog ref={shell} className={styles.shell} aria-label={t('vueGuide.name')}
        onCancel={close}
        onClose={event => {
          // Ignore a queued close from before the user reopened the guide.
          if (event.currentTarget === shell.current && !event.currentTarget.open) close();
        }}
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Escape') { event.preventDefault(); close(); }
        }}>
        {mode === 'lesson' ? (
          <Suspense fallback={<div className={styles.loading}><GuideClose close={close} /></div>}>
            <Lesson surface={surface} close={close} finish={() => setMode('done')} />
          </Suspense>
        ) : <Overview done={mode === 'done'} close={close} start={start} startDesign={startDesign} />}
      </dialog>, document.body)}
  </OpenGuide.Provider>;
}

export function GuideClose({ close }: { close: () => void }) {
  const label = useT()('vueGuide.exit');
  return <Button variant="ghost" size="icon" className={styles.close} aria-label={label} title={label} onClick={close}>
    <Icon name="close" size={16} />
  </Button>;
}

export const stepKeys = ['vueGuide.git', 'vueGuide.design', 'vueGuide.preview', 'vueGuide.build', 'vueGuide.share'] as const;

function Overview({ done, close, start, startDesign }: {
  done: boolean;
  close: () => void;
  start: () => void;
  startDesign: () => void;
}) {
  const t = useT();
  const titleId = useId();
  const descriptionId = useId();
  return <Dialog className={styles.overview} backdropClassName={styles.canvas}
    ariaLabelledBy={titleId} ariaDescribedBy={descriptionId}>
    <button type="button" data-dialog-part="close" aria-label={t('share.close')} onClick={close}>
      <Icon name="close" size={16} />
    </button>
    <div className={styles.illustration} data-done={done} aria-hidden="true" />
    <DialogTitle id={titleId}>{t(done ? 'vueGuide.done' : 'vueGuide.title')}</DialogTitle>
    <DialogDescription id={descriptionId}>
      {t(done ? 'vueGuide.summary' : 'vueGuide.subtitle')}
    </DialogDescription>
    <div className={styles.actions}>
      <Button onClick={done ? start : close}>{t(done ? 'vueGuide.retry' : 'vueGuide.skip')}</Button>
      <Button variant="primary" onClick={done ? startDesign : start}>
        {t(done ? 'vueGuide.finish' : 'vueGuide.start')}
      </Button>
    </div>
    <p className={styles.hint}>{t('vueGuide.again')}</p>
  </Dialog>;
}
