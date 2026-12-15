import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@open-design/components';
import { useT } from '../i18n';
import { Icon } from './Icon';
import chatStyles from './ChatPane.module.css';
import projectStyles from './ProjectView.module.css';
import panelControls from './WorkspacePanelControls.module.css';
import styles from './TaskDraftView.module.css';

interface Props {
  workspaceName: string;
  onBack: () => void;
  children: ReactNode;
}

/** A task conversation frame with no persisted task or project-owned reads. */
export function TaskDraftView({ workspaceName, onBack, children }: Props) {
  const t = useT();
  const [destinationName, setDestinationName] = useState<string | null>(null);
  useEffect(() => {
    function syncDestinationName() {
      try {
        const raw = localStorage.getItem('od:home-folder-context');
        const destination = raw ? JSON.parse(raw) as { workspaceName?: string; outsideProject?: boolean } : null;
        setDestinationName(destination?.outsideProject
          ? t('entry.navDrafts')
          : destination?.workspaceName?.trim() || null);
      } catch {
        setDestinationName(null);
      }
    }
    syncDestinationName();
    window.addEventListener('od:folder-context-changed', syncDestinationName);
    window.addEventListener('storage', syncDestinationName);
    return () => {
      window.removeEventListener('od:folder-context-changed', syncDestinationName);
      window.removeEventListener('storage', syncDestinationName);
    };
  }, [t]);
  const projectName = destinationName ?? workspaceName;
  const [beforeName, afterName] = t('chat.workspaceWelcome').split('{name}');
  return (
    <div className="app" data-testid="task-draft-view">
      <div className={`split ${projectStyles.contentFrame} ${projectStyles.designFilesCollapsed} ${styles.split}`}>
        <div className={`split-chat-slot ${projectStyles.chatSlot}`}>
          <div className={`pane ${styles.pane} ${chatStyles.centered}`}>
            <div className="chat-project-header" data-testid="blank-task-header">
              <Button
                variant="ghost"
                size="icon"
                className={`chat-project-back ${panelControls.button}`}
                onClick={onBack}
                aria-label={t('project.backToProjects')}
              >
                <Icon name="arrow-left" size={16} />
              </Button>
              <span className="chat-project-header-title">
                <span className="title">{t('entry.navNewProject')}</span>
                <span className="meta" title={projectName}>{projectName}</span>
              </span>
            </div>
            <div className={styles.body}>
              <div className={styles.welcome}>
                <div className={chatStyles.emptyWelcomeContent} data-testid="task-draft-welcome">
                  <img className={chatStyles.emptyWelcomeMark} src="/hidesign-task-welcome.svg" width={56} height={56} alt="HiDesign" draggable={false} />
                  <p className={chatStyles.emptyWelcomeText}>
                    {beforeName}<span className={chatStyles.emptyWelcomeProjectName}>{projectName}</span>{afterName}
                  </p>
                </div>
              </div>
              <div className={styles.composer}>{children}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
