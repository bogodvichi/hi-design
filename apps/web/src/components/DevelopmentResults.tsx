import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { ChatMessage, DeveloperToolsStatus, ProjectFile } from '@open-design/contracts';
import { useProjectCollabContext } from '../collab/collab-context';
import { useT } from '../i18n';
import { requestDeveloperTools } from '../providers/developer-tools';
import { useDeveloperToolsStatus } from '../providers/developer-tools-status';
import { projectFileUrl } from '../providers/registry';
import { FileSummaryHeader, FileSummaryRow } from './FileOpsSummary';
import styles from './DevelopmentResults.module.css';

function canOpenBuild(status: DeveloperToolsStatus | null, outputFile: string | undefined) {
  if (!outputFile || status?.build?.outputFile !== outputFile) return false;
  return status.buildOutput ? status.buildOutput !== 'missing' : status.build.status === 'ready';
}

export function DevelopmentResults({
  message, taskId, conversationId, streaming, active, projectFiles, renderFileSummary, onOpenFile, onOpenPreview,
}: {
  message: ChatMessage; taskId: string; conversationId: string; streaming: boolean; active?: boolean | undefined;
  projectFiles?: readonly ProjectFile[];
  renderFileSummary?: (compiledOutput: string | undefined) => ReactNode;
  onOpenFile?: (file: string) => Promise<void> | void; onOpenPreview?: (url: string) => void;
}) {
  const t = useT();
  const { workspaceContext } = useProjectCollabContext();
  const preview = message.developmentResults?.find(item => item.kind === 'preview');
  const build = message.developmentResults?.find(item => item.kind === 'build');
  const [status, setStatus] = useState<DeveloperToolsStatus | null>(null);
  const outputFile = build && (status?.build?.outputFile ?? build.build.outputFile);
  const projectFile = outputFile && projectFiles?.find(file => file.type !== 'dir' && file.name === outputFile);
  // The menu already polls conversation status. Refresh this Run's results when
  // the preview or build changes there, or when the output file changes on disk.
  const { status: conversationStatus } = useDeveloperToolsStatus({
    projectId: taskId, conversationId, workspaceContext, active: false, interval: () => 10_000,
  });
  const conversationBuild = build && conversationStatus?.build;
  const conversationPreview = preview && conversationStatus?.preview;
  const outputMtime = projectFile ? projectFile.mtime : undefined;
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<'preview' | 'build' | null>(null);
  const lifecycle = useRef<AbortController | null>(null);
  const openingRequest = useRef<AbortController | null>(null);
  const openCheckId = useRef(0);
  // Reset the last confirmed status and cancel opens only when the result scope changes.
  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    setStatus(null); setError(null); setOpening(null);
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
  }, [taskId, conversationId, message.runId, workspaceContext, streaming, active, outputMtime,
    conversationPreview?.state, conversationPreview?.url,
    conversationBuild?.id, conversationBuild?.status, conversationBuild?.outputFile, conversationBuild?.completedAt]);
  const previewUrl = preview && (status?.preview.url ?? preview.url);
  const recordedStatus = status?.build?.status ?? build?.build.status;
  const fileStatus = status?.buildOutput;
  const buildStatus = fileStatus && fileStatus !== 'ready'
    ? t(`developerTools.buildOutput.${fileStatus}`)
    : recordedStatus && recordedStatus !== 'ready' && !fileStatus
      ? t(`developerTools.build.${recordedStatus}`)
      : !status && !error ? t('developerTools.checking') : undefined;
  // A pending or failed check can be retried by clicking Open.
  const canCheckPreview = status
    ? status.preview.state === 'running' && Boolean(status.preview.url)
    : Boolean(previewUrl);
  const buildAvailable = canOpenBuild(status, outputFile);
  const open = async (kind: 'preview' | 'build') => {
    const controller = lifecycle.current;
    if (!controller || controller.signal.aborted || openingRequest.current === controller) return;
    openingRequest.current = controller;
    openCheckId.current += 1;
    setOpening(kind);
    try {
      const { status: current } = await requestDeveloperTools(taskId, conversationId, workspaceContext, undefined, controller.signal, message.runId);
      if (controller.signal.aborted) return;
      setStatus(current); setError(null);
      if (kind === 'build' && outputFile && canOpenBuild(current, outputFile)) await onOpenFile?.(outputFile);
      if (kind === 'preview' && current.preview.state === 'running' && current.preview.url) onOpenPreview?.(current.preview.url);
    } catch (error) { if (!controller.signal.aborted) setError(String(error)); }
    finally {
      if (openingRequest.current === controller) openingRequest.current = null;
      if (!controller.signal.aborted) setOpening(null);
    }
  };
  const single = Boolean(previewUrl) !== Boolean(outputFile);
  const singleTitle = single ? t(outputFile ? 'developerTools.build.ready' : 'developerTools.localPreview') : undefined;
  const title = singleTitle ?? t('developerTools.results');
  const rows = (
    <>
      {previewUrl ? (
        <FileSummaryRow
          name={previewUrl}
          icon="globe"
          heading={singleTitle}
          statusText={opening === 'preview' ? t('developerTools.checking') : undefined}
          openFile={() => void open('preview')}
          openDisabled={opening === 'build' || !canCheckPreview || !onOpenPreview}
        />
      ) : null}
      {outputFile ? (
        <FileSummaryRow
          name={outputFile}
          icon="file-code"
          heading={singleTitle}
          size={buildAvailable && projectFile ? projectFile.size : undefined}
          statusText={buildStatus}
          openFile={() => void open('build')}
          openDisabled={opening !== null || !buildAvailable || !onOpenFile}
          downloadUrl={buildAvailable && (fileStatus || projectFile)
            ? projectFileUrl(taskId, outputFile, workspaceContext) : undefined}
        />
      ) : null}
    </>
  );
  return (
    <>
      {renderFileSummary?.(outputFile)}
      <section className="file-ops" data-testid="development-results" aria-label={title}>
        {single ? rows : (
          <>
            <FileSummaryHeader title={title} icon="terminal" />
            <ul className="file-ops-list">{rows}</ul>
          </>
        )}
        {error ? <div className={styles.error} role="alert">{t('developerTools.resultUnavailable')}</div> : null}
      </section>
    </>
  );
}
