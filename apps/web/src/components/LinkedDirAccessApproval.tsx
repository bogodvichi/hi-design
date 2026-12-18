import { Button, ConfigurationCard } from '@open-design/components';
import type { Project } from '@open-design/contracts';
import { useProjectCollabContext } from '../collab/collab-context';
import { useT } from '../i18n';
import { useLinkedDirAccessRequests } from '../providers/linked-dir-access-requests';
import styles from './LinkedDirAccessApproval.module.css';

// The user's answer to "may the agent write in this folder?". An agent (or a
// person at the `od` CLI) can only park a request; the grant exists once the
// user presses the button here. A directory already on the whitelist never
// reaches this card, and an approved one never comes back.
export function LinkedDirAccessApproval({ projectId, onResolved }: {
  projectId: string;
  onResolved?: (project: Project) => void;
}) {
  const t = useT();
  const { workspaceContext } = useProjectCollabContext();
  const { requests, busyId, failed, approve, deny } = useLinkedDirAccessRequests(
    projectId,
    workspaceContext,
    { onResolved },
  );

  if (requests.length === 0 && !failed) return null;
  return <div className={styles.list} data-testid="linked-dir-access-requests">
    {requests.map(request => <ConfigurationCard
      key={request.requestId}
      className={styles.card}
      data-testid="linked-dir-access-request"
    >
      <strong>
        {request.source === 'agent'
          ? t('linkedDirAccess.agentRequest')
          : t('linkedDirAccess.cliRequest')}
      </strong>
      <code className={styles.path}>{request.dir}</code>
      {request.reason ? <p>{t('linkedDirAccess.reason', { reason: request.reason })}</p> : null}
      <div className={styles.actions}>
        <Button
          type="button"
          disabled={busyId !== null}
          data-testid="linked-dir-access-deny"
          onClick={() => deny(request.requestId)}
        >
          {t('homeWorkingDir.writeConfirmCancel')}
        </Button>
        <Button
          type="button"
          variant="primary"
          disabled={busyId !== null}
          data-testid="linked-dir-access-approve"
          onClick={() => approve(request.requestId)}
        >
          {t('homeWorkingDir.writeConfirmAllow')}
        </Button>
      </div>
    </ConfigurationCard>)}
    {failed
      ? <p role="alert" data-testid="linked-dir-access-failed">{t('linkedDirAccess.failed')}</p>
      : null}
  </div>;
}
