import { ActionMenu, Button } from '@open-design/components';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  type DevelopmentAction,
  type DeveloperToolsAction,
  type DeveloperToolsStatus,
  type WorkspaceCollabContext,
} from '@open-design/contracts';
import { localizeDeveloperToolsError } from '../i18n/developerToolsErrors';
import { useT } from '../i18n';
import { vueArtifactPresentFromBuild } from '../hooks/useVueShareCompileGate';
import { requestDeveloperTools } from '../providers/developer-tools';
import {
  adoptDeveloperToolsStatus,
  markDeveloperToolsStatusUnavailable,
  refreshDeveloperToolsStatus,
  useDeveloperToolsStatus,
} from '../providers/developer-tools-status';
import { Icon } from './Icon';
import { RemixIcon } from './RemixIcon';
import styles from './DeveloperToolsMenu.module.css';

export interface DeveloperToolsMenuProps {
  taskId: string;
  conversationId: string;
  /** Confirmed Vue projects are treated as preview/build capable without waiting for discovery. */
  assumedCapabilities?: boolean;
  workspaceContext?: WorkspaceCollabContext | null;
  refreshKey?: string;
  disabled?: boolean;
  aiDisabled?: boolean;
  streaming: boolean;
  onPrompt: (prompt: string, action: DevelopmentAction) => Promise<unknown> | unknown;
  onOpenPreview: (url: string) => void;
  onOpenBuild: (file: string) => Promise<void> | void;
  onError: (message: string) => void;
}

function GroupStatus({ heading, label, state }: { heading: string; label: string; state: string }) {
  return <div className={styles.groupStatus}>
    <h2>{heading}</h2>
    <span className={styles.badge} data-status={state} role="status">
      <span className={styles.statusMark} aria-hidden />{label}
    </span>
  </div>;
}

function ResultButton({ label, detail, note, icon, onOpen }: {
  label: string;
  detail: string;
  note?: string;
  icon: string;
  onOpen: () => void;
}) {
  const detailId = useId();
  return <Button variant="subtle" className={styles.result} role="menuitem" aria-label={label}
    aria-describedby={note ? `${detailId} ${detailId}-note` : detailId} title={detail} onClick={onOpen}>
    <RemixIcon name={icon} size={16} />
    <span className={styles.resultText}>
      <span className={styles.resultTitle}>{label}</span>
      <span className={styles.resultDetail}>
        <code id={detailId}>{detail}</code>
        {note ? <span id={`${detailId}-note`}>{note}</span> : null}
      </span>
    </span>
    <RemixIcon name="arrow-right-s-line" size={16} />
  </Button>;
}

function PanelDetail({ message, error }: { message: string; error?: boolean }) {
  return <p className={styles.detail} data-error={error || undefined} title={message}>
    <RemixIcon className={styles.detailIcon} name="error-warning-line" size={15} />
    <span className={styles.detailText}>{message}</span>
  </p>;
}

/** Mount with a conversation/authority key; late responses cannot affect another conversation. */
export function DeveloperToolsMenu(props: DeveloperToolsMenuProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const statusInput = {
    projectId: props.taskId,
    conversationId: props.conversationId,
    workspaceContext: props.workspaceContext,
  };
  const snapshot = useDeveloperToolsStatus({
    ...statusInput,
    active: true,
    interval: () => pending.current.size > 0 ? 2500 : 10_000,
  });
  const status = snapshot.status;
  const capabilities = status?.capabilities;
  const [busy, setBusy] = useState<{ preview: DeveloperToolsAction['action'] | null; build: boolean }>({
    preview: null, build: false,
  });
  const [preparingPreview, setPreparingPreview] = useState(false);
  const unavailable = snapshot.unavailable;
  const anchor = useRef<HTMLButtonElement>(null);
  const callbacks = useRef(props); callbacks.current = props;
  type Pending = { since: number; generation: number; buildId?: string };
  const pending = useRef(new Map<'preview' | 'build', Pending>());
  const lifecycle = useRef<AbortController | null>(null);
  const acceptStatus = useRef<(next: DeveloperToolsStatus) => void>(() => {});
  acceptStatus.current = next => {
    const previewRequest = pending.current.get('preview');
    if (previewRequest) {
      if (next.preview.generation > previewRequest.generation && next.preview.state === 'running' && next.preview.url) {
        pending.current.delete('preview'); setPreparingPreview(false);
        callbacks.current.onOpenPreview(next.preview.url);
      } else if (next.preview.generation > previewRequest.generation && next.preview.state === 'failed') {
        pending.current.delete('preview'); setPreparingPreview(false);
        callbacks.current.onError(localizeDeveloperToolsError(next.preview.error, t, 'developerTools.failed'));
      } else if (Date.now() - previewRequest.since > 15 * 60_000) {
        pending.current.delete('preview'); setPreparingPreview(false);
        callbacks.current.onError(t('developerTools.preparationTimeout'));
      }
    }
    const buildRequest = pending.current.get('build');
    if (buildRequest) {
      const current = next.build;
      if (current?.status === 'building' && current.startedAt >= buildRequest.since) {
        buildRequest.buildId = current.id;
      } else if (current?.status === 'ready' && (current.id === buildRequest.buildId || (current.completedAt ?? 0) >= buildRequest.since)) {
        pending.current.delete('build');
        void Promise.resolve(callbacks.current.onOpenBuild(current.outputFile))
          .catch(error => callbacks.current.onError(localizeDeveloperToolsError(String(error), t, 'developerTools.openBuildFailed')));
      } else if (current?.status === 'failed' && (current.id === buildRequest.buildId || current.startedAt >= buildRequest.since)) {
        pending.current.delete('build');
        callbacks.current.onError(localizeDeveloperToolsError(current.error, t, 'developerTools.build.failed'));
      } else if (Date.now() - buildRequest.since > 15 * 60_000) {
        pending.current.delete('build'); callbacks.current.onError(t('developerTools.preparationTimeout'));
      }
    }
  };
  useEffect(() => {
    const controller = new AbortController(); lifecycle.current = controller;
    setPreparingPreview(false);
    return () => { controller.abort(); pending.current.clear(); };
  }, [props.taskId, props.conversationId, props.workspaceContext]);
  useEffect(() => {
    if (status) acceptStatus.current(status);
  }, [status]);
  useEffect(() => {
    if (props.refreshKey) refreshDeveloperToolsStatus(statusInput);
  }, [props.refreshKey]);

  async function run(action: DeveloperToolsAction) {
    const controller = lifecycle.current;
    const kind = action.action === 'prompt-build' || action.action === 'stop-build' ? 'build' : 'preview';
    if (!controller || busy[kind] || props.disabled) return;
    setBusy(value => kind === 'build' ? { ...value, build: true } : { ...value, preview: action.action });
    if ((action.action === 'stop' || action.action === 'restart') && status?.preview.instanceId) {
      action = { ...action, instanceId: status.preview.instanceId };
    }
    try {
      const result = await requestDeveloperTools(props.taskId, props.conversationId, props.workspaceContext, action, controller.signal);
      if (controller.signal.aborted) return;
      adoptDeveloperToolsStatus(statusInput, result.status);
      acceptStatus.current(result.status);
      if (result.prompt) {
        if (props.aiDisabled && action.action === 'prompt-preview') {
          props.onError(localizeDeveloperToolsError(result.status.preview.error, t, 'developerTools.previewNeedsAgent'));
          return;
        }
        pending.current.set(kind, { since: Date.now(), generation: result.status.preview.generation, buildId: result.status.build?.id });
        if (kind === 'preview') setPreparingPreview(true);
        const outcome = await props.onPrompt(result.prompt, action.action === 'prompt-build' ? 'build' : 'preview');
        if (!controller.signal.aborted && outcome === 'restore-draft') {
          pending.current.delete(kind);
          if (kind === 'preview') setPreparingPreview(false);
        }
      } else if (action.action === 'restart' || action.action === 'prompt-preview') {
        if (result.status.preview.state === 'running' && result.status.preview.url) props.onOpenPreview(result.status.preview.url);
        else props.onError(localizeDeveloperToolsError(result.status.preview.error, t, 'developerTools.failed'));
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        pending.current.delete(kind);
        if (kind === 'preview') setPreparingPreview(false);
        markDeveloperToolsStatusUnavailable(statusInput);
        props.onError(localizeDeveloperToolsError(error instanceof Error ? error.message : String(error), t, 'developerTools.requestFailed'));
      }
    } finally {
      if (!controller.signal.aborted) {
        setBusy(value => kind === 'build' ? { ...value, build: false } : { ...value, preview: null });
      }
    }
  }

  const previewHeading = t('developerTools.preview.heading');
  const buildHeading = t('developerTools.build.heading');
  const preview = status?.preview;
  const previewUrl = preview?.state === 'running' ? preview.url : null;
  const observation = preview?.state === 'running' ? preview.representativePage : undefined;
  const active = preview?.state === 'running' || preview?.state === 'starting';
  const writeReason = props.disabled ? t('developerTools.readOnly') : capabilities?.checkoutPending ? t('developerTools.checkoutPending')
    : unavailable ? t('developerTools.unavailable') : undefined;
  const writesDisabled = Boolean(writeReason || (!status && !props.assumedCapabilities));
  const pendingStatus = unavailable ? 'unavailable' : 'checking';
  const previewState = busy.preview === 'restart' ? 'restarting'
    : busy.preview === 'stop' ? 'stopping'
    : busy.preview === 'prompt-preview' || (preparingPreview && !active) ? 'starting'
    : !preview ? pendingStatus
    : preview.state === 'stopped' && preview.generation === 0 && !preview.canRestart ? 'none' : preview.state;
  const previewLabel = t(`developerTools.preview.${previewState}`);
  const previewError = previewState === 'failed' ? localizeDeveloperToolsError(preview?.error, t, 'developerTools.failed') : null;

  const build = status?.build;
  const assumed = Boolean(props.assumedCapabilities);
  const canStart = assumed || (capabilities?.preview ?? Boolean(status));
  const canBuild = assumed || (capabilities?.build ?? Boolean(status));
  const building = build?.status === 'building';
  const artifactFile = status && vueArtifactPresentFromBuild(status)
    ? (build?.status === 'ready' ? build.outputFile : status.artifactFile ?? build?.outputFile)
    : undefined;
  const buildState = building || busy.build ? 'building'
    : !status ? pendingStatus
    : (build?.status === 'stale' || build?.status === 'ready') && !artifactFile ? 'missing' : build?.status ?? 'none';
  const buildLabel = t(`developerTools.build.${buildState}`);
  const buildError = buildState === 'missing' ? t('developerTools.error.compiledMissing')
    : buildState === 'building' ? null : localizeDeveloperToolsError(build?.error, t);
  const buildActionLabel = artifactFile || buildState === 'missing' ? t('developerTools.build.recompile')
    : buildState === 'failed' ? t('developerTools.build.retry') : t('developerTools.build');
  const showPreview = active || canStart || preview?.canRestart || preview?.state === 'stopping';
  const showBuild = canBuild || building || Boolean(artifactFile);
  const hasActions = showPreview || showBuild;
  useEffect(() => { if (!hasActions) setOpen(false); }, [hasActions]);
  if (!hasActions && !capabilities?.checkoutPending) return null;

  const canStartNow = !active && !preparingPreview && previewState !== 'stopping'
    && (canStart || preview?.canRestart);
  const previewWritesDisabled = writesDisabled || Boolean(busy.preview);
  const previewEntries = showPreview ? [{
    id: 'preview-group', label: previewHeading,
    content: <section className={styles.section} aria-label={previewHeading}>
      <GroupStatus heading={previewHeading} label={previewLabel} state={previewState} />
      {previewError ? <PanelDetail message={previewError} error /> : null}
      {observation && observation.state !== 'observed' ? <PanelDetail
        message={t(`developerTools.pageObservation.${observation.state}`)}
        error={observation.state === 'render-error'} /> : null}
      {previewUrl ? <ResultButton label={t('developerTools.open')} detail={previewUrl} icon="computer-line"
        onOpen={() => props.onOpenPreview(previewUrl)} /> : null}
      {active || canStartNow || preview?.canRestart ? <div className={styles.actions}>
        {active ? <Button role="menuitem" className={styles.action} disabled={previewWritesDisabled} title={writeReason}
          onClick={() => {
            pending.current.delete('preview');
            setPreparingPreview(false);
            void run({ action: 'stop' });
          }}>
          <RemixIcon name={preview?.ownership === 'external' ? 'stop-line' : 'stop-circle-line'} size={16} />
          {t(preview?.ownership === 'external' ? 'developerTools.disconnect' : 'developerTools.stop')}
        </Button> : null}
        {canStartNow ? <Button role="menuitem" className={styles.action} disabled={previewWritesDisabled} title={writeReason}
          onClick={() => void run({ action: 'prompt-preview' })}>
          <RemixIcon name="play-line" size={16} />
          {t(previewState === 'failed' ? 'developerTools.preview.retry' : 'developerTools.start')}
        </Button> : null}
        {preview?.canRestart ? <Button role="menuitem" className={styles.action} disabled={previewWritesDisabled} title={writeReason}
          onClick={() => void run({ action: 'restart' })}>
          <RemixIcon name="restart-line" size={16} />{t('developerTools.restart')}
        </Button> : null}
      </div> : null}
    </section>,
  }] : [];
  const buildEntries = showBuild ? [{
    id: 'build-group', label: buildHeading,
    content: <section className={styles.section} aria-label={buildHeading}>
      <GroupStatus heading={buildHeading} label={buildLabel} state={buildState} />
      {buildError ? <PanelDetail message={buildError} error={buildState === 'failed' || buildState === 'missing'} /> : null}
      {building && build.outputFile !== artifactFile ? <PanelDetail
        message={t('developerTools.build.outputPath', { path: build.outputFile })} /> : null}
      {artifactFile ? <ResultButton label={t('developerTools.openBuild')} detail={artifactFile} icon="file-code-line"
        note={buildState !== 'ready' ? t('developerTools.build.previous') : undefined}
        onOpen={() => void Promise.resolve(props.onOpenBuild(artifactFile))
          .catch(error => props.onError(localizeDeveloperToolsError(String(error), t, 'developerTools.openBuildFailed')))} /> : null}
      {building || canBuild ? <div className={styles.actions}>
        {building ? <Button role="menuitem" className={styles.action} disabled={writesDisabled || busy.build}
          title={writeReason} onClick={() => void run({ action: 'stop-build' })}>
          <RemixIcon name="stop-circle-line" size={16} />{t('developerTools.build.stop')}
        </Button> : <Button role="menuitem" className={styles.action} disabled={writesDisabled || busy.build || props.aiDisabled}
          title={writeReason ?? (props.aiDisabled ? t('developerTools.chatUnavailable') : undefined)}
          onClick={() => void run({ action: 'prompt-build' })}>
          <RemixIcon name="hammer-line" size={16} />{buildActionLabel}
        </Button>}
      </div> : null}
    </section>,
  }] : [];
  const unavailableEntries = unavailable ? [{
    id: 'status-unavailable', label: t('developerTools.unavailable'),
    content: <div className={styles.section}>
      <PanelDetail message={t('developerTools.unavailable')} error />
      <div className={styles.actions}>
        <Button role="menuitem" className={styles.action} onClick={event => {
          event.preventDefault();
          refreshDeveloperToolsStatus(statusInput);
        }}>
          <RemixIcon name="refresh-line" size={16} />{t('developerTools.recheck')}
        </Button>
      </div>
    </div>,
  }] : [];

  return <span className={styles.root}>
    <Button ref={anchor} variant="ghost" data-composer-directory-trigger aria-haspopup="menu" aria-expanded={open}
      disabled={!hasActions} aria-label={t('developerTools.label')}
      title={writeReason ?? localizeDeveloperToolsError(preview?.error, t) ?? t('developerTools.label')}
      onClick={() => setOpen(value => !value)}>
      <Icon name="terminal" size={14} /><span>{t('developerTools.label')}</span>
      {canBuild || build ? <span className={styles.buildDot} data-status={buildState} aria-hidden /> : null}
      <Icon name="chevron-down" size={12} />
    </Button>
    {createPortal(<ActionMenu label={t('developerTools.label')} className={styles.panel} anchorRef={anchor}
      open={open} onClose={() => setOpen(false)} submenuId={null} onSubmenuChange={() => {}}
      groups={[unavailableEntries, previewEntries, buildEntries]} />, document.body)}
  </span>;
}
