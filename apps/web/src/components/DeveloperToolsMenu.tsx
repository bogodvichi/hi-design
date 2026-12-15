import { ActionMenu, Button, type ActionMenuEntry } from '@open-design/components';
import { useEffect, useRef, useState } from 'react';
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
  const [busy, setBusy] = useState<{ preview: boolean; build: boolean }>({ preview: false, build: false });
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
        pending.current.delete('preview'); callbacks.current.onOpenPreview(next.preview.url);
      } else if (next.preview.generation > previewRequest.generation && next.preview.state === 'failed') {
        pending.current.delete('preview');
        callbacks.current.onError(localizeDeveloperToolsError(next.preview.error, t, 'developerTools.failed'));
      } else if (Date.now() - previewRequest.since > 15 * 60_000) {
        pending.current.delete('preview'); callbacks.current.onError(t('developerTools.preparationTimeout'));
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
        callbacks.current.onError(localizeDeveloperToolsError(current.error, t, 'developerTools.failed'));
      } else if (Date.now() - buildRequest.since > 15 * 60_000) {
        pending.current.delete('build'); callbacks.current.onError(t('developerTools.preparationTimeout'));
      }
    }
  };
  useEffect(() => {
    const controller = new AbortController(); lifecycle.current = controller;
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
    setBusy(value => ({ ...value, [kind]: true }));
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
        const outcome = await props.onPrompt(result.prompt, action.action === 'prompt-build' ? 'build' : 'preview');
        if (outcome === 'restore-draft') pending.current.delete(kind);
      } else if (action.action === 'restart' || action.action === 'prompt-preview') {
        if (result.status.preview.state === 'running' && result.status.preview.url) props.onOpenPreview(result.status.preview.url);
        else props.onError(localizeDeveloperToolsError(result.status.preview.error, t, 'developerTools.failed'));
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        pending.current.delete(kind);
        markDeveloperToolsStatusUnavailable(statusInput);
        props.onError(localizeDeveloperToolsError(error instanceof Error ? error.message : String(error), t, 'developerTools.requestFailed'));
      }
    } finally { if (!controller.signal.aborted) setBusy(value => ({ ...value, [kind]: false })); }
  }

  const preview = status?.preview;
  const observation = preview?.state === 'running' ? preview.representativePage : undefined;
  const active = preview?.state === 'running' || preview?.state === 'starting';
  const writeReason = props.disabled ? t('developerTools.readOnly') : capabilities?.checkoutPending ? t('developerTools.checkoutPending')
    : unavailable ? t('developerTools.unavailable') : undefined;
  const writesDisabled = Boolean(writeReason || (!status && !props.assumedCapabilities));
  const build = status?.build;
  const buildLabel = build ? t(`developerTools.build.${build.status}`) : t('developerTools.build.none');
  const buildState = build?.status ?? 'none';
  const buildError = build?.error
    ? localizeDeveloperToolsError(build.error, t)
    : null;
  const assumed = Boolean(props.assumedCapabilities);
  const canStart = assumed || (capabilities?.preview ?? Boolean(status));
  const canBuild = assumed || (capabilities?.build ?? Boolean(status));
  const building = build?.status === 'building';
  const artifactPresent = status ? vueArtifactPresentFromBuild(status) : false;
  const showBuildRecord = build && (canBuild || building || artifactPresent);
  const hasActions = Boolean(active || canStart || preview?.canRestart || canBuild || showBuildRecord);
  useEffect(() => { if (!hasActions) setOpen(false); }, [hasActions]);
  if (!hasActions && !capabilities?.checkoutPending) return null;
  const previewEntries: ActionMenuEntry[] = active ? [
    { id: 'open', label: t('developerTools.open'), icon: <Icon name="eye" size={16} />,
      disabled: !preview?.url, onSelect: () => { if (preview?.url) props.onOpenPreview(preview.url); } },
    ...(observation ? [{ id: 'page-observation', label: t(`developerTools.pageObservation.${observation.state}`),
      content: <span role="status" className={styles.record}>{t(`developerTools.pageObservation.${observation.state}`)}</span> }] : []),
    { id: 'stop', label: t(preview?.ownership === 'external' ? 'developerTools.disconnect' : 'developerTools.stop'), icon: <Icon name="stop" size={16} />,
      disabled: writesDisabled || busy.preview, title: writeReason,
      onSelect: () => { pending.current.clear(); void run({ action: 'stop' }); } },
    ...(preview?.canRestart ? [{ id: 'restart', label: t('developerTools.restart'), icon: <Icon name="refresh" size={16} />,
      disabled: writesDisabled || busy.preview, title: writeReason, onSelect: () => void run({ action: 'restart' }) }] : []),
  ] : [
    ...(canStart || preview?.canRestart ? [{ id: 'start', label: t('developerTools.start'), icon: <Icon name="play" size={16} />,
      disabled: writesDisabled || busy.preview, title: writeReason, onSelect: () => void run({ action: 'prompt-preview' }) }] : []),
    ...(preview?.canRestart ? [{ id: 'restart', label: t('developerTools.restart'), icon: <Icon name="refresh" size={16} />,
      disabled: writesDisabled || busy.preview, title: writeReason, onSelect: () => void run({ action: 'restart' }) }] : []),
  ];
  const buildEntries: ActionMenuEntry[] = [];
  if (canBuild) buildEntries.push({
    id: 'build', label: t('developerTools.build'), icon: <Icon name="hammer" size={16} />,
    value: <span className={styles.buildState}>{buildLabel}
      <span className={styles.buildDot} data-status={buildState} aria-hidden />
    </span>,
    disabled: writesDisabled || busy.build || props.aiDisabled || building,
    title: writeReason ?? (building ? buildLabel : props.aiDisabled ? t('developerTools.chatUnavailable') : undefined),
    onSelect: () => void run({ action: 'prompt-build' }),
  });
  if (building) buildEntries.push({
    id: 'stop-build', label: t('developerTools.build.stop'), icon: <Icon name="stop" size={16} />,
    disabled: writesDisabled || busy.build, title: writeReason,
    onSelect: () => void run({ action: 'stop-build' }),
  });
  if (showBuildRecord) buildEntries.push({
    id: 'open-build', label: t('developerTools.openBuild'), icon: <Icon name="file-code" size={16} />,
    disabled: !artifactPresent, title: !artifactPresent ? buildLabel : undefined,
    onSelect: () => void Promise.resolve(props.onOpenBuild(build.outputFile))
      .catch(error => props.onError(localizeDeveloperToolsError(String(error), t, 'developerTools.openBuildFailed'))),
  }, {
    id: 'build-record', label: buildLabel, content: <div className={styles.record} data-testid="compiled-artifact-record">
      <span role="status">{buildLabel}</span><code title={build.outputFile}>{build.outputFile}</code>
      {buildError ? <span>{buildError}</span> : null}
    </div>,
  });
  return <span className={styles.root}>
    <Button ref={anchor} variant="ghost" data-composer-directory-trigger aria-haspopup="menu" aria-expanded={open}
      disabled={!hasActions} aria-label={t('developerTools.label')}
      title={writeReason ?? localizeDeveloperToolsError(preview?.error, t) ?? t('developerTools.label')}
      onClick={() => setOpen(value => !value)}>
      <Icon name="terminal" size={14} /><span>{t('developerTools.label')}</span>
      {canBuild || build ? <span className={styles.buildDot} data-status={buildState} aria-hidden /> : null}
      <Icon name="chevron-down" size={12} />
    </Button>
    {createPortal(<ActionMenu label={t('developerTools.label')} anchorRef={anchor} open={open} onClose={() => setOpen(false)}
      submenuId={null} onSubmenuChange={() => {}} groups={[previewEntries, buildEntries]} />, document.body)}
  </span>;
}
