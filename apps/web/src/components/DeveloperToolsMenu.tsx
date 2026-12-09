import { ActionMenu, Button, type ActionMenuEntry } from '@open-design/components';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DevelopmentAction, DeveloperToolsAction, DeveloperToolsStatus, WorkspaceCollabContext } from '@open-design/contracts';
import { useT } from '../i18n';
import { requestDeveloperTools } from '../providers/developer-tools';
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
  const [status, setStatus] = useState<DeveloperToolsStatus | null>(null);
  const [capabilities, setCapabilities] = useState<DeveloperToolsStatus['capabilities']>();
  const [busy, setBusy] = useState<{ preview: boolean; build: boolean }>({ preview: false, build: false });
  const [unavailable, setUnavailable] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const callbacks = useRef(props); callbacks.current = props;
  type Pending = { since: number; generation: number; buildId?: string };
  const pending = useRef(new Map<'preview' | 'build', Pending>());
  const lifecycle = useRef<AbortController | null>(null);
  const acceptStatus = useRef<(next: DeveloperToolsStatus) => void>(() => {});
  acceptStatus.current = next => {
    setStatus(next); setUnavailable(false);
    if (next.capabilities) setCapabilities(next.capabilities);
    const previewRequest = pending.current.get('preview');
    if (previewRequest) {
      if (next.preview.generation > previewRequest.generation && next.preview.state === 'running' && next.preview.url) {
        pending.current.delete('preview'); callbacks.current.onOpenPreview(next.preview.url);
      } else if (next.preview.generation > previewRequest.generation && next.preview.state === 'failed') {
        pending.current.delete('preview'); callbacks.current.onError(next.preview.error || t('developerTools.failed'));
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
        void Promise.resolve(callbacks.current.onOpenBuild(current.outputFile)).catch(error => callbacks.current.onError(String(error)));
      } else if (current?.status === 'failed' && (current.id === buildRequest.buildId || current.startedAt >= buildRequest.since)) {
        pending.current.delete('build'); callbacks.current.onError(current.error || t('developerTools.failed'));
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
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await requestDeveloperTools(props.taskId, props.conversationId, props.workspaceContext, undefined, controller.signal);
        if (!controller.signal.aborted) acceptStatus.current(result.status);
      } catch {
        if (!controller.signal.aborted) setUnavailable(true);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void poll(), pending.current.size > 0 ? 2500 : 10_000);
      }
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [props.taskId, props.conversationId, props.workspaceContext, props.refreshKey]);

  async function run(action: DeveloperToolsAction) {
    const controller = lifecycle.current;
    const kind = action.action === 'prompt-build' ? 'build' : 'preview';
    if (!controller || busy[kind] || props.disabled) return;
    setBusy(value => ({ ...value, [kind]: true }));
    if ((action.action === 'stop' || action.action === 'restart') && status?.preview.instanceId) {
      action = { ...action, instanceId: status.preview.instanceId };
    }
    try {
      const result = await requestDeveloperTools(props.taskId, props.conversationId, props.workspaceContext, action, controller.signal);
      if (controller.signal.aborted) return;
      acceptStatus.current(result.status);
      if (result.prompt) {
        if (props.aiDisabled && action.action === 'prompt-preview') {
          props.onError(result.status.preview.error || t('developerTools.previewNeedsAgent'));
          return;
        }
        pending.current.set(kind, { since: Date.now(), generation: result.status.preview.generation, buildId: result.status.build?.id });
        const outcome = await props.onPrompt(result.prompt, action.action === 'prompt-build' ? 'build' : 'preview');
        if (outcome === 'restore-draft') pending.current.delete(kind);
      } else if (action.action === 'restart' || action.action === 'prompt-preview') {
        if (result.status.preview.state === 'running' && result.status.preview.url) props.onOpenPreview(result.status.preview.url);
        else props.onError(result.status.preview.error || t('developerTools.failed'));
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        pending.current.delete(kind);
        props.onError(error instanceof Error ? error.message : String(error));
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
  const assumed = Boolean(props.assumedCapabilities);
  const canStart = assumed || (capabilities?.preview ?? Boolean(status));
  const canBuild = assumed || (capabilities?.build ?? Boolean(status));
  const building = build?.status === 'building';
  const showBuildRecord = build && (canBuild || building || build.status === 'ready');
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
  if (showBuildRecord) buildEntries.push({
    id: 'open-build', label: t('developerTools.openBuild'), icon: <Icon name="file-code" size={16} />,
    disabled: build.status !== 'ready', title: build.status !== 'ready' ? buildLabel : undefined,
    onSelect: () => void Promise.resolve(props.onOpenBuild(build.outputFile)).catch(error => props.onError(String(error))),
  }, {
    id: 'build-record', label: buildLabel, content: <div className={styles.record} data-testid="compiled-artifact-record">
      <span role="status">{buildLabel}</span><code title={build.outputFile}>{build.outputFile}</code>
      {build.error ? <span>{build.error}</span> : null}
    </div>,
  });
  return <span className={styles.root}>
    <Button ref={anchor} variant="ghost" data-composer-directory-trigger aria-haspopup="menu" aria-expanded={open}
      disabled={!hasActions} aria-label={t('developerTools.label')} title={writeReason ?? preview?.error ?? t('developerTools.label')}
      onClick={() => setOpen(value => !value)}>
      <Icon name="terminal" size={14} /><span>{t('developerTools.label')}</span>
      {canBuild || build ? <span className={styles.buildDot} data-status={buildState} aria-hidden /> : null}
      <Icon name="chevron-down" size={12} />
    </Button>
    {createPortal(<ActionMenu label={t('developerTools.label')} anchorRef={anchor} open={open} onClose={() => setOpen(false)}
      submenuId={null} onSubmenuChange={() => {}} groups={[previewEntries, buildEntries]} />, document.body)}
  </span>;
}
