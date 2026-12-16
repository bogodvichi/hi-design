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
  /**
   * Locks the chat composer before a prompt is prepared. The returned release
   * runs once the prompt has really been handed to the agent, or once the
   * preparation ended without one.
   */
  onPrepare?: (action: DevelopmentAction) => () => void;
  onOpenPreview: (url: string) => void;
  onOpenBuild: (file: string) => Promise<void> | void;
  onError: (message: string) => void;
}

type Kind = 'preview' | 'build';

/**
 * Safety valve for a preparation request that never answers. Aborting the
 * request keeps a late prompt from being sent after the chat lock is gone.
 */
const PREPARATION_REQUEST_TIMEOUT_MS = 3 * 60_000;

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
  const [preparingKind, setPreparingKind] = useState<Kind | null>(null);
  const unavailable = snapshot.unavailable;
  const anchor = useRef<HTMLButtonElement>(null);
  const callbacks = useRef(props); callbacks.current = props;
  type Pending = { since: number; generation: number; buildId?: string };
  const pending = useRef(new Map<'preview' | 'build', Pending>());
  const preparing = useRef<{ token: number; release: () => void } | null>(null);
  const preparationSequence = useRef(0);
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
    return () => {
      controller.abort(); pending.current.clear();
      // A conversation switch must never leave the chat locked by a
      // preparation that can no longer reach the agent.
      preparing.current?.release();
      preparing.current = null;
      setPreparingKind(null);
    };
  }, [props.taskId, props.conversationId, props.workspaceContext]);
  useEffect(() => {
    if (status) acceptStatus.current(status);
  }, [status]);
  useEffect(() => {
    if (props.refreshKey) refreshDeveloperToolsStatus(statusInput);
  }, [props.refreshKey]);

  async function run(action: DeveloperToolsAction) {
    const controller = lifecycle.current;
    const kind: Kind = action.action === 'prompt-build' || action.action === 'stop-build' ? 'build' : 'preview';
    const prepares = action.action === 'prompt-preview' || action.action === 'prompt-build';
    if (!controller || controller.signal.aborted || busy[kind] || props.disabled) return;
    // One preparation at a time: chat stays locked until the prompt has been
    // handed to the agent, so a second preparation must not overtake it.
    if (prepares && preparing.current) return;
    setBusy(value => ({ ...value, [kind]: true }));
    if ((action.action === 'stop' || action.action === 'restart') && status?.preview.instanceId) {
      action = { ...action, instanceId: status.preview.instanceId };
    }
    // The preparation request owns its own controller: a lifecycle abort and
    // the safety timeout must both stop it.
    const request = new AbortController();
    const abortRequest = () => request.abort();
    controller.signal.addEventListener('abort', abortRequest);
    const token = ++preparationSequence.current;
    let release: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    if (prepares) {
      release = props.onPrepare?.(kind) ?? (() => {});
      preparing.current = { token, release };
      setPreparingKind(kind);
      timer = setTimeout(() => { timedOut = true; request.abort(); }, PREPARATION_REQUEST_TIMEOUT_MS);
    }
    // Releases the chat lock unconditionally — a stale release must not clear
    // a preparation that started later in another conversation.
    const unlock = () => {
      if (!release) return;
      release();
      release = undefined;
      if (preparing.current?.token !== token) return;
      preparing.current = null;
      setPreparingKind(null);
    };
    try {
      const result = await requestDeveloperTools(props.taskId, props.conversationId, props.workspaceContext, action, request.signal);
      clearTimeout(timer);
      if (controller.signal.aborted) return;
      adoptDeveloperToolsStatus(statusInput, result.status);
      acceptStatus.current(result.status);
      if (result.prompt) {
        if (props.aiDisabled && action.action === 'prompt-preview') {
          props.onError(localizeDeveloperToolsError(result.status.preview.error, t, 'developerTools.previewNeedsAgent'));
          return;
        }
        pending.current.set(kind, { since: Date.now(), generation: result.status.preview.generation, buildId: result.status.build?.id });
        const outcome = await props.onPrompt(result.prompt, kind);
        if (outcome === 'restore-draft') pending.current.delete(kind);
      } else if (action.action === 'restart' || action.action === 'prompt-preview') {
        if (result.status.preview.state === 'running' && result.status.preview.url) props.onOpenPreview(result.status.preview.url);
        else props.onError(localizeDeveloperToolsError(result.status.preview.error, t, 'developerTools.failed'));
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        pending.current.delete(kind);
        if (timedOut) props.onError(t('developerTools.preparationTimeout'));
        else {
          markDeveloperToolsStatusUnavailable(statusInput);
          props.onError(localizeDeveloperToolsError(error instanceof Error ? error.message : String(error), t, 'developerTools.requestFailed'));
        }
      }
    } finally {
      controller.signal.removeEventListener('abort', abortRequest);
      clearTimeout(timer);
      if (!controller.signal.aborted) setBusy(value => ({ ...value, [kind]: false }));
      unlock();
    }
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
  const locked = preparingKind ? t(`developerTools.preparing.${preparingKind}`) : undefined;
  const canStart = assumed || (capabilities?.preview ?? Boolean(status));
  const canBuild = assumed || (capabilities?.build ?? Boolean(status));
  const detecting = capabilities?.checkoutPending === true;
  const triggerLabel = detecting ? t('developerTools.detecting') : t('developerTools.label');
  const building = build?.status === 'building';
  const artifactPresent = status ? vueArtifactPresentFromBuild(status) : false;
  const showBuildRecord = build && (canBuild || building || artifactPresent);
  const hasActions = Boolean(active || canStart || preview?.canRestart || canBuild || showBuildRecord);
  useEffect(() => { if (!hasActions) setOpen(false); }, [hasActions]);
  if (!hasActions && !capabilities?.checkoutPending) return null;
  const previewEntries: ActionMenuEntry[] = active ? [
    { id: 'open', label: t('developerTools.open'), icon: <Icon name="eye" size={16} />,
      disabled: !preview?.url || Boolean(locked), title: locked, onSelect: () => { if (preview?.url) props.onOpenPreview(preview.url); } },
    ...(observation ? [{ id: 'page-observation', label: t(`developerTools.pageObservation.${observation.state}`),
      content: <span role="status" className={styles.record}>{t(`developerTools.pageObservation.${observation.state}`)}</span> }] : []),
    { id: 'stop', label: t(preview?.ownership === 'external' ? 'developerTools.disconnect' : 'developerTools.stop'), icon: <Icon name="stop" size={16} />,
      disabled: writesDisabled || busy.preview || Boolean(locked), title: writeReason ?? locked,
      onSelect: () => { pending.current.clear(); void run({ action: 'stop' }); } },
    ...(preview?.canRestart ? [{ id: 'restart', label: t('developerTools.restart'), icon: <Icon name="refresh" size={16} />,
      disabled: writesDisabled || busy.preview || Boolean(locked), title: writeReason ?? locked, onSelect: () => void run({ action: 'restart' }) }] : []),
  ] : [
    ...(canStart || preview?.canRestart ? [{ id: 'start', label: t('developerTools.start'), icon: <Icon name="play" size={16} />,
      disabled: writesDisabled || busy.preview || Boolean(locked), title: writeReason ?? locked, onSelect: () => void run({ action: 'prompt-preview' }) }] : []),
    ...(preview?.canRestart ? [{ id: 'restart', label: t('developerTools.restart'), icon: <Icon name="refresh" size={16} />,
      disabled: writesDisabled || busy.preview || Boolean(locked), title: writeReason ?? locked, onSelect: () => void run({ action: 'restart' }) }] : []),
  ];
  const buildEntries: ActionMenuEntry[] = [];
  if (canBuild) buildEntries.push({
    id: 'build', label: t('developerTools.build'), icon: <Icon name="hammer" size={16} />,
    value: <span className={styles.buildState}>{buildLabel}
      <span className={styles.buildDot} data-status={buildState} aria-hidden />
    </span>,
    disabled: writesDisabled || busy.build || props.aiDisabled || building || Boolean(locked),
    title: writeReason ?? locked ?? (building ? buildLabel : props.aiDisabled ? t('developerTools.chatUnavailable') : undefined),
    onSelect: () => void run({ action: 'prompt-build' }),
  });
  if (building) buildEntries.push({
    id: 'stop-build', label: t('developerTools.build.stop'), icon: <Icon name="stop" size={16} />,
    disabled: writesDisabled || busy.build || Boolean(locked), title: writeReason ?? locked,
    onSelect: () => void run({ action: 'stop-build' }),
  });
  if (showBuildRecord) buildEntries.push({
    id: 'open-build', label: t('developerTools.openBuild'), icon: <Icon name="file-code" size={16} />,
    disabled: !artifactPresent || Boolean(locked), title: locked ?? (!artifactPresent ? buildLabel : undefined),
    onSelect: () => void Promise.resolve(props.onOpenBuild(build.outputFile))
      .catch(error => props.onError(localizeDeveloperToolsError(String(error), t, 'developerTools.openBuildFailed'))),
  }, {
    id: 'build-record', label: buildLabel, content: <div className={styles.record} data-testid="compiled-artifact-record">
      <span role="status">{buildLabel}</span><code title={build.outputFile}>{build.outputFile}</code>
      {buildError ? <span>{buildError}</span> : null}
    </div>,
  });
  return <span className={styles.root}>
    {/* A pending preparation locks the entries, never the popup itself. */}
    <Button ref={anchor} variant="ghost" data-composer-directory-trigger aria-haspopup="menu" aria-expanded={open}
      disabled={!hasActions} aria-label={triggerLabel}
      title={writeReason ?? localizeDeveloperToolsError(preview?.error, t) ?? t('developerTools.label')}
      onClick={() => setOpen(value => !value)}>
      <Icon name="terminal" size={14} /><span>{triggerLabel}</span>
      {canBuild || build ? <span className={styles.buildDot} data-status={buildState} aria-hidden /> : null}
      <Icon name="chevron-down" size={12} />
    </Button>
    {createPortal(<ActionMenu label={t('developerTools.label')} anchorRef={anchor} open={open} onClose={() => setOpen(false)}
      submenuId={null} onSubmenuChange={() => {}} groups={[previewEntries, buildEntries]} />, document.body)}
  </span>;
}
