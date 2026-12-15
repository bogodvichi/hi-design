import { useEffect, useRef, useState } from 'react';
import type { ChatMessage, DeveloperToolsStatus } from '@open-design/contracts';
import { useProjectCollabContext } from '../collab/collab-context';
import { useT } from '../i18n';
import { requestDeveloperTools } from '../providers/developer-tools';
import { Icon } from './Icon';
import styles from './DevelopmentResults.module.css';
import messageStyles from './AssistantMessage.module.css';

/** A file-like result block. Assistant prose/tool history keeps its existing rendering. */
export function DevelopmentResults({ message, taskId, conversationId, streaming, active, onOpenFile, onOpenPreview }: {
  message: ChatMessage; taskId: string; conversationId: string; streaming: boolean; active?: boolean | undefined;
  onOpenFile?: (file: string) => void; onOpenPreview?: (url: string) => void;
}) {
  const t = useT();
  const { workspaceContext } = useProjectCollabContext();
  const [status, setStatus] = useState<DeveloperToolsStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lifecycle = useRef<AbortController | null>(null);
  const openCheckId = useRef(0);
  // Reset the last confirmed status and cancel opens only when the result scope changes.
  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    setStatus(null); setError(null); setBusy(false);
    return () => controller.abort();
  }, [taskId, conversationId, message.runId, workspaceContext]);

  useEffect(() => {
    const controller = new AbortController();
    let refreshing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      clearTimeout(timer);
      const checkId = openCheckId.current;
      const canApply = () => !controller.signal.aborted && checkId === openCheckId.current;
      let preparing = false;
      try {
        const result = await requestDeveloperTools(taskId, conversationId, workspaceContext, undefined, controller.signal, message.runId);
        preparing = result.status.build?.status === 'building';
        if (canApply()) { setStatus(result.status); setError(null); }
      } catch (error) { if (canApply()) setError(String(error)); }
      finally {
        refreshing = false;
        if (!controller.signal.aborted && (streaming || active || preparing)) timer = setTimeout(() => void refresh(), streaming || preparing ? 2500 : 10000);
      }
    };
    window.addEventListener('focus', refresh);
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [taskId, conversationId, message.runId, workspaceContext, streaming, active]);
  const preview = message.developmentResults?.find(item => item.kind === 'preview');
  const build = message.developmentResults?.find(item => item.kind === 'build');
  const previewUrl = status?.preview.url ?? (preview?.kind === 'preview' ? preview.url : '');
  const outputFile = status?.build?.outputFile ?? (build?.kind === 'build' ? build.build.outputFile : '');
  // A pending or failed check can be retried by clicking Open.
  const canCheckPreview = status
    ? status.preview.state === 'running' && Boolean(status.preview.url)
    : Boolean(previewUrl);
  const buildReady = !error && status?.build?.status === 'ready';
  const open = async (kind: 'preview' | 'build') => {
    const controller = lifecycle.current;
    if (!controller || controller.signal.aborted) return;
    openCheckId.current += 1;
    setBusy(true);
    try {
      const { status: current } = await requestDeveloperTools(taskId, conversationId, workspaceContext, undefined, controller.signal, message.runId);
      if (controller.signal.aborted) return;
      setStatus(current); setError(null);
      if (kind === 'build' && current.build?.status === 'ready') onOpenFile?.(current.build.outputFile);
      if (kind === 'preview' && current.preview.state === 'running' && current.preview.url) onOpenPreview?.(current.preview.url);
    } catch (error) { if (!controller.signal.aborted) setError(String(error)); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  };
  return <section className={`produced-files ${messageStyles.framedRegion} ${messageStyles.producedFiles}`} data-testid="development-results" aria-label={t('developerTools.results')}>
    <div className="produced-files-label">{t('developerTools.results')}</div>
    <div className="produced-files-list">
    {preview?.kind === 'preview' ? <div className={`produced-file ${styles.row}`}>
      <span className="produced-file-icon" aria-hidden="true"><Icon name="globe" size={14} /></span>
      <span className="produced-file-name" title={previewUrl}>{previewUrl}</span>
      <div className="produced-file-actions">
        <button type="button" className="ghost" aria-label={`${t('assistant.openFile')}: ${previewUrl}`}
          disabled={busy || !canCheckPreview || !onOpenPreview} onClick={() => void open('preview')}>{t('assistant.openFile')}</button>
      </div>
    </div> : null}
    {build?.kind === 'build' ? <div className={`produced-file ${styles.row}`}>
      <span className="produced-file-icon" aria-hidden="true"><Icon name="file-code" size={14} /></span>
      <span className="produced-file-name" title={outputFile}>{outputFile}</span>
      <div className="produced-file-actions"><button type="button" className="ghost" aria-label={`${t('assistant.openFile')}: ${outputFile}`}
        disabled={busy || !buildReady || !onOpenFile} onClick={() => void open('build')}>{t('assistant.openFile')}</button></div>
    </div> : null}
    </div>
    {error ? <div className={styles.error} role="alert">{t('developerTools.resultUnavailable')}</div> : null}
  </section>;
}
