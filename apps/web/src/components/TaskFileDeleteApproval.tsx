import { useEffect, useMemo, useState } from 'react';
import { Button, ConfigurationCard } from '@open-design/components';
import {
  taskFileApprovalsApiPath, type TaskFileDeleteApproval as FileApproval, type TaskFileDeleteDecision,
  type TaskFileDeleteApprovalsResponse, type TaskFileDeleteResult,
} from '@open-design/contracts';
import { useProjectCollabContext } from '../collab/collab-context';
import { workspaceProjectHeaders } from '../collab/workspace-identity';
import { useT } from '../i18n';
import styles from './TaskFileDeleteApproval.module.css';

export function TaskFileDeleteApproval({ projectId, conversationId, onDeleted }: {
  projectId: string;
  conversationId: string;
  onDeleted?: () => Promise<void> | void;
}) {
  const t = useT();
  const { workspaceContext } = useProjectCollabContext();
  const endpoint = taskFileApprovalsApiPath(projectId, conversationId);
  const headers = useMemo(() => workspaceContext ? workspaceProjectHeaders(workspaceContext) : {}, [workspaceContext]);
  const [requests, setRequests] = useState<FileApproval[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await fetch(endpoint, { headers, signal: controller.signal, cache: 'no-store' });
        if (response.ok) {
          const result = await response.json() as TaskFileDeleteApprovalsResponse;
          if (!controller.signal.aborted) setRequests(result.requests);
        } else if (!controller.signal.aborted) {
          setRequests([]);
        }
      } catch {
        // Retry while the conversation has an active Run.
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 1500);
      }
    }
    setRequests([]);
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [endpoint, headers]);

  async function decide(id: string, decision: TaskFileDeleteDecision['decision']) {
    setBusy(id);
    setFailed(false);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, decision } satisfies TaskFileDeleteDecision),
      });
      if (!response.ok) throw new Error('Decision failed');
      const { outcome } = await response.json() as TaskFileDeleteResult;
      setRequests(current => current.filter(item => item.id !== id));
      if (outcome === 'deleted') void Promise.resolve().then(onDeleted).catch(() => undefined);
      else if (outcome !== 'denied') setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  }

  if (requests.length === 0 && !failed) return null;
  return <div className={styles.list}>
    {requests.map(request => <ConfigurationCard key={request.id} className={styles.card}>
      <strong>{t('fileApproval.title')}</strong>
      <p>{t('fileApproval.description')}</p>
      <code className={styles.path}>{request.file}</code>
      <div className={styles.actions}>
        <Button type="button" disabled={busy !== null} onClick={() => void decide(request.id, 'deny')}>
          {t('fileApproval.deny')}
        </Button>
        <Button type="button" variant="primary" disabled={busy !== null} onClick={() => void decide(request.id, 'approve')}>
          {t('fileApproval.approve')}
        </Button>
      </div>
    </ConfigurationCard>)}
    {failed ? <p role="alert">{t('fileApproval.failed')}</p> : null}
  </div>;
}
