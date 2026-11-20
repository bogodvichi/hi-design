import { Button } from '@open-design/components';
import { AgentIcon } from './AgentIcon';
import { Icon } from './Icon';
import { useI18n } from '../i18n';
import { agentDisplayName, agentIconId } from '../utils/agentLabels';
import type { Project } from '../types';
import styles from './ProjectCreationPendingView.module.css';
import splitStyles from './ProjectView.module.css';
import chatStyles from './ChatPane.module.css';
import panelControls from './WorkspacePanelControls.module.css';

interface Props {
  project: Project;
  prompt: string;
  agentId?: string | null;
  onBack: () => void;
}

/**
 * Immediate, read-free handoff shown while POST /api/projects is still
 * settling. It deliberately mirrors the first ProjectView frame without
 * mounting ProjectView itself: an optimistic project has not been authorized
 * or persisted yet, so no project-owned API, SSE, file, or presence reads may
 * start from this surface.
 */
export function ProjectCreationPendingView({
  project,
  prompt,
  agentId,
  onBack,
}: Props) {
  const { t } = useI18n();
  const agentName = agentDisplayName(agentId) ?? t('assistant.role');
  const iconId = agentIconId(agentId);

  // The `.app` shell belongs to App.tsx, which wraps this view and ProjectView
  // in the same element so React reconciles one `div.app` across the hand-off
  // instead of mounting a second one and replaying its entrance animation.
  return (
    <>
      <div className={`split ${styles.split} ${splitStyles.designFilesCollapsed}`} data-testid="project-creation-pending-view">
        <div className={`split-chat-slot ${splitStyles.chatSlot}`}>
          <div className={`pane ${styles.chatPane} ${chatStyles.centered}`}>
            <div className="chat-project-header">
              <Button
                variant="ghost"
                size="icon"
                className={`chat-project-back ${panelControls.button} od-tooltip`}
                onClick={onBack}
                title={t('project.backToProjects')}
                aria-label={t('project.backToProjects')}
                data-tooltip={t('project.backToProjects')}
                data-tooltip-placement="bottom"
              >
                <Icon name="arrow-left" size={16} />
              </Button>
              <span className="chat-project-header-title">
                <span className="chat-project-title-line">
                  <span className="title" data-testid="pending-project-title">
                    {project.name}
                  </span>
                </span>
              </span>
            </div>
            <div className="chat-log-wrap">
              <div className="chat-log" aria-busy="true">
                {prompt ? (
                  <div className="msg user">
                    <div className="user-text-wrap">
                      <div className="user-text user-bubble">{prompt}</div>
                    </div>
                  </div>
                ) : null}
                <div className="msg assistant">
                  <div className="role">
                    <AgentIcon id={iconId} size={20} className="role-agent-icon" />
                    <span className="role-name">{agentName}</span>
                  </div>
                  <div className="assistant-flow">
                    <div
                      className="assistant-footer"
                      data-streaming="true"
                      data-last="true"
                    >
                      <span className="dot" data-active="true" />
                      <span className="assistant-label shimmer-text shimmer-prepare">
                        {t('assistant.statusPreparing')}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
