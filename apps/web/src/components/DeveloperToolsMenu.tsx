import { ActionMenu, Button } from '@open-design/components';
import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import {
  isExplicitPreviewStartRequest,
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

/** Null keeps the message on the normal chat path. */
export type PreviewCommand = (text: string) => Promise<void | 'restore-draft'> | null;

export interface DeveloperToolsMenuProps {
  previewCommandRef?: Ref<PreviewCommand>;
  /** A self-contained lesson supplies all state and owns the action boundary. */
  example?: { status: DeveloperToolsStatus; portalHost: HTMLElement; onBuild: () => void };
  taskId: string;
  conversationId: string;
  /** Confirmed Vue projects are treated as preview/build capable without waiting for discovery. */
  assumedCapabilities?: boolean;
  fileNames?: ReadonlySet<string>;
  readProjectText?: (name: string) => Promise<string | null>;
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

// Abort preparation if the daemon never answers so a late prompt cannot
// reach the agent after the composer unlocks.
const PREPARATION_REQUEST_TIMEOUT_MS = 3 * 60_000;

function GroupStatus({ heading, label, state }: { heading: string; label: string; state: string }) {
  return <div className={styles.groupStatus}>
    <h2>{heading}</h2>
    <span className={styles.badge} data-status={state} role="status">
      <span className={styles.statusMark} aria-hidden />{label}
    </span>
  </div>;
}

function ResultButton({ label, detail, note, icon, locked, onOpen }: {
  label: string;
  detail: string;
  note?: string;
  icon: string;
  locked?: string;
  onOpen: () => void;
}) {
  const detailId = useId();
  return <Button variant="subtle" className={styles.result} role="menuitem" aria-label={label}
    aria-describedby={note ? `${detailId} ${detailId}-note` : detailId} disabled={Boolean(locked)}
    title={locked ?? detail} onClick={onOpen}>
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
  return <p className={`${styles.detail} od-tooltip`} data-error={error || undefined} title={message}
    data-tooltip={message} data-tooltip-placement="bottom" data-tooltip-align="start">
    <RemixIcon className={styles.detailIcon} name="error-warning-line" size={15} />
    <span className={styles.detailText}>{message}</span>
  </p>;
}

// Preview-only capabilities also cover real projects. Keep the entry if the
// available files or launch configuration don't establish a static page.
async function isPlainStaticHtml(files: ReadonlySet<string>, read: NonNullable<DeveloperToolsMenuProps['readProjectText']>) {
  const entries: string[] = [];
  let hasScripts = false;
  for (const name of files) {
    if (/(^|\/)(package\.json|angular\.json|[^/]+\.config\.js|(?:dist|build|output|preview-dist|\.output)\/index\.html)$/i.test(name)) return false;
    if (!/\.(?:html?|css|js|json|map|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|mp[34]|webm|wav|md|txt|csv|pdf)$/i.test(name)) return false;
    if (/(^|\/)index\.html$/.test(name)) entries.push(name);
    if (/\.js$/i.test(name)) hasScripts = true;
  }
  if (!entries.length) return false;
  if (files.has('preview.config.json')) {
    const config = JSON.parse(await read('preview.config.json') ?? 'null');
    if (config?.static !== true || 'command' in config || 'args' in config) return false;
  }
  // Local module entry points can be preview-only even without a package manifest.
  if (hasScripts) {
    for (const entry of entries) {
      const html = await read(entry);
      if (!html || /<script\b[^>]*\btype\s*=\s*["']?module\b/i.test(html)) return false;
    }
  }
  return true;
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
  // A Vue design turn can start its own preview without a menu request.
  // Compare against the pre-turn service so polling and restoring a conversation
  // never reopen an existing preview that the user has closed.
  const agentPreview = useRef<{ baseline: DeveloperToolsStatus['preview'] | undefined } | null>(null);
  const snapshot = useDeveloperToolsStatus({
    ...statusInput,
    active: !props.example,
    interval: () => pending.current.size > 0 || agentPreview.current ? 2500 : 10_000,
  });
  const status = props.example?.status ?? snapshot.status;
  const capabilities = status?.capabilities;
  const [busy, setBusy] = useState<{ preview: DeveloperToolsAction['action'] | null; build: boolean }>({
    preview: null, build: false,
  });
  const [preparingPreview, setPreparingPreview] = useState(false);
  const [preparingKind, setPreparingKind] = useState<DevelopmentAction | null>(null);
  const unavailable = snapshot.unavailable;
  const anchor = useRef<HTMLButtonElement>(null);
  const callbacks = useRef(props); callbacks.current = props;
  type Pending = { since: number; generation: number; buildId?: string };
  const pending = useRef(new Map<'preview' | 'build', Pending>());
  const releasePreparation = useRef<(() => void) | null>(null);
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
    setBusy({ preview: null, build: false });
    setPreparingPreview(false);
    return () => {
      controller.abort(); pending.current.clear(); agentPreview.current = null;
      // A conversation switch must never leave the chat locked by a
      // preparation that can no longer reach the agent.
      releasePreparation.current?.();
    };
  }, [props.taskId, props.conversationId, props.workspaceContext]);
  const followVueTurn = props.assumedCapabilities && !props.disabled && !props.example;
  useEffect(() => {
    if (!followVueTurn || pending.current.size) {
      agentPreview.current = null;
      return;
    }
    if (props.streaming) agentPreview.current = { baseline: status?.preview };
    // Check once more at completion even if the whole run fit between polls.
    if (agentPreview.current) refreshDeveloperToolsStatus(statusInput);
  }, [followVueTurn, props.streaming, props.taskId, props.conversationId, props.workspaceContext]);
  useEffect(() => {
    if (!status) return;
    const watch = agentPreview.current;
    const manual = pending.current.size > 0;
    acceptStatus.current(status);
    if (!watch || manual || !followVueTurn || snapshot.unavailable) return;
    const preview = status.preview;
    const before = watch.baseline;
    if (!before) watch.baseline = preview;
    const newlyRunning = before && (before.state !== 'running' || !before.url
      || preview.generation !== before.generation || preview.instanceId !== before.instanceId);
    if (newlyRunning && preview.state === 'running' && preview.url) {
      agentPreview.current = null;
      callbacks.current.onOpenPreview(preview.url);
    } else if (!props.streaming && preview.state !== 'starting') {
      agentPreview.current = null;
    }
  }, [status]);
  useEffect(() => {
    if (!props.example && props.refreshKey) refreshDeveloperToolsStatus(statusInput);
  }, [props.refreshKey]);

  async function run(action: DeveloperToolsAction): Promise<void | 'restore-draft'> {
    if (props.example) {
      if (action.action === 'prompt-build') props.example.onBuild();
      return;
    }
    const controller = lifecycle.current;
    const kind: DevelopmentAction = action.action === 'prompt-build' || action.action === 'stop-build' ? 'build' : 'preview';
    const prepares = action.action === 'prompt-preview' || action.action === 'prompt-build';
    if (!controller || controller.signal.aborted || busy[kind] || props.disabled) return 'restore-draft';
    // One preparation at a time: chat stays locked until the prompt has been
    // handed to the agent, so a second preparation must not overtake it. A
    // preview start the daemon can serve without the agent never locks the
    // chat, but its request still counts as busy so nothing else starts.
    if (releasePreparation.current || busy.preview || busy.build) return 'restore-draft';
    agentPreview.current = null;
    setBusy(value => kind === 'build' ? { ...value, build: true } : { ...value, preview: action.action });
    if ((action.action === 'stop' || action.action === 'restart') && status?.preview.instanceId) {
      action = { ...action, instanceId: status.preview.instanceId };
    }
    // The preparation request owns its own controller: a lifecycle abort and
    // the safety timeout must both stop it.
    const request = new AbortController();
    const abortRequest = () => request.abort();
    controller.signal.addEventListener('abort', abortRequest);
    let unlock: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const lockChat = () => {
      if (releasePreparation.current) return;
      const release = props.onPrepare?.(kind);
      unlock = () => {
        if (releasePreparation.current !== unlock) return;
        releasePreparation.current = null;
        release?.();
        setPreparingKind(null);
      };
      releasePreparation.current = unlock;
      setPreparingKind(kind);
    };
    try {
      // A compile prompt is always handed to the agent, so the chat locks from
      // the click. A preview start that has never run before (no launch recipe
      // the daemon could reuse) also needs the agent, so it locks the same way.
      // Later starts run directly and keep the chat free; if the daemon still
      // asks for the agent, the lock begins as soon as that prompt arrives.
      const firstStart = previewState === 'none';
      if (prepares && (action.action === 'prompt-build' || firstStart)) lockChat();
      if (prepares) timer = setTimeout(() => { timedOut = true; request.abort(); }, PREPARATION_REQUEST_TIMEOUT_MS);
      const result = await requestDeveloperTools(props.taskId, props.conversationId, props.workspaceContext, action, request.signal);
      clearTimeout(timer);
      if (controller.signal.aborted) return 'restore-draft';
      request.signal.throwIfAborted();
      adoptDeveloperToolsStatus(statusInput, result.status);
      acceptStatus.current(result.status);
      if (result.prompt) {
        if (props.aiDisabled && action.action === 'prompt-preview') {
          props.onError(localizeDeveloperToolsError(result.status.preview.error, t, 'developerTools.previewNeedsAgent'));
          return 'restore-draft';
        }
        pending.current.set(kind, { since: Date.now(), generation: result.status.preview.generation, buildId: result.status.build?.id });
        if (kind === 'preview') lockChat();
        if (kind === 'preview') setPreparingPreview(true);
        const outcome = await props.onPrompt(result.prompt, kind);
        if (!controller.signal.aborted && outcome === 'restore-draft') {
          pending.current.delete(kind);
          if (kind === 'preview') setPreparingPreview(false);
          return 'restore-draft';
        }
      } else if (action.action === 'restart' || action.action === 'prompt-preview') {
        if (result.status.preview.state === 'running' && result.status.preview.url) props.onOpenPreview(result.status.preview.url);
        else {
          props.onError(localizeDeveloperToolsError(result.status.preview.error, t, 'developerTools.failed'));
          return 'restore-draft';
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        pending.current.delete(kind);
        if (kind === 'preview') setPreparingPreview(false);
        if (timedOut) props.onError(t('developerTools.preparationTimeout'));
        else {
          markDeveloperToolsStatusUnavailable(statusInput);
          props.onError(localizeDeveloperToolsError(error instanceof Error ? error.message : String(error), t, 'developerTools.requestFailed'));
        }
      }
      return 'restore-draft';
    } finally {
      controller.signal.removeEventListener('abort', abortRequest);
      clearTimeout(timer);
      if (!controller.signal.aborted) {
        setBusy(value => kind === 'build' ? { ...value, build: false } : { ...value, preview: null });
      }
      unlock?.();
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
  const locked = preparingKind ? t(`developerTools.preparing.${preparingKind}`) : undefined;
  const canStart = assumed || (capabilities ? Boolean(capabilities.preview || capabilities.service) : Boolean(status));
  // A branch that can only start a local service still compiles: static
  // templates are built by hand, otherwise the preview page is captured.
  const canBuild = assumed || (capabilities ? Boolean(capabilities.build || capabilities.service) : Boolean(status));
  const detecting = capabilities?.checkoutPending === true;
  const triggerLabel = detecting ? t('developerTools.detecting') : t('developerTools.label');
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
    : buildState === 'failed' ? t('developerTools.build.retry') : t('developerTools.build.start');
  const previewInProgress = previewState === 'starting' || previewState === 'restarting' || previewState === 'stopping';
  const checking = detecting || previewState === 'checking' || buildState === 'checking';
  const statusDotState = checking ? 'checking' : previewInProgress ? previewState : buildState;
  const showStatusDot = canBuild || Boolean(build) || previewInProgress || checking;
  const showPreview = active || canStart || preview?.canRestart || preview?.state === 'stopping';
  const showBuild = canBuild || building || Boolean(artifactFile);
  const { readProjectText } = props;
  const localFiles = props.fileNames;
  const previewOnly = !assumed && capabilities?.preview && !capabilities.build && !capabilities.service && !detecting;
  const [staticFiles, setStaticFiles] = useState<ReadonlySet<string>>();
  useEffect(() => {
    if (!previewOnly || !localFiles || !readProjectText) return;
    let cancelled = false;
    void isPlainStaticHtml(localFiles, readProjectText).catch(() => false).then(plain => {
      if (!cancelled) setStaticFiles(plain ? localFiles : undefined);
    });
    return () => { cancelled = true; };
  }, [previewOnly, localFiles, readProjectText]);
  const hideStatic = previewOnly && localFiles && staticFiles === localFiles && preview?.state === 'stopped'
    && !busy.preview && !preparingPreview && !showBuild;
  const hasActions = !hideStatic && (showPreview || showBuild);
  useEffect(() => {
    if (!hasActions || detecting) setOpen(false);
  }, [detecting, hasActions]);
  const canStartNow = !active && !preparingPreview && previewState !== 'stopping'
    && (canStart || preview?.canRestart);
  const actionDisabledReason = writeReason ?? locked;
  const previewWritesDisabled = writesDisabled || Boolean(busy.preview || locked);
  useImperativeHandle(props.previewCommandRef, () => (text: string) => {
    if (props.example || props.streaming || props.aiDisabled || !isExplicitPreviewStartRequest(text)) return null;
    if (previewUrl) {
      props.onOpenPreview(previewUrl);
      return Promise.resolve();
    }
    if (!canStartNow || previewWritesDisabled) return null;
    return run({ action: 'prompt-preview' });
  });
  if (!hasActions && !capabilities?.checkoutPending) return null;

  const buildWritesDisabled = writesDisabled || busy.build || Boolean(locked);
  const previewEntries = showPreview ? [{
    id: 'preview-group', label: previewHeading,
    content: <section className={styles.section} data-development-section="preview" aria-label={previewHeading}>
      <GroupStatus heading={previewHeading} label={previewLabel} state={previewState} />
      {previewError ? <PanelDetail message={previewError} error />
        : observation && observation.state !== 'observed' ? <PanelDetail
          message={t(`developerTools.pageObservation.${observation.state}`)}
          error={observation.state === 'render-error'} /> : null}
      {previewUrl ? <ResultButton label={t('developerTools.open')} detail={previewUrl} icon="computer-line" locked={locked}
        onOpen={() => props.onOpenPreview(previewUrl)} /> : null}
      {active || canStartNow || preview?.canRestart ? <div className={styles.actions}>
        {active ? <Button role="menuitem" className={styles.action} disabled={previewWritesDisabled} title={actionDisabledReason}
          onClick={() => {
            pending.current.delete('preview');
            setPreparingPreview(false);
            void run({ action: 'stop' });
          }}>
          <RemixIcon name={preview?.ownership === 'external' ? 'stop-line' : 'stop-circle-line'} size={16} />
          {t(preview?.ownership === 'external' ? 'developerTools.disconnect' : 'developerTools.stop')}
        </Button> : null}
        {canStartNow ? <Button role="menuitem" className={styles.action} disabled={previewWritesDisabled} title={actionDisabledReason}
          onClick={() => {
            void run({ action: 'prompt-preview' });
          }}>
          <RemixIcon name="play-line" size={16} />
          {t(previewState === 'failed' ? 'developerTools.preview.retry' : 'developerTools.preview.start')}
        </Button> : null}
        {preview?.canRestart ? <Button role="menuitem" className={styles.action} disabled={previewWritesDisabled} title={actionDisabledReason}
          onClick={() => {
            void run({ action: 'restart' });
          }}>
          <RemixIcon name="restart-line" size={16} />{t('developerTools.restart')}
        </Button> : null}
      </div> : null}
    </section>,
  }] : [];
  const buildEntries = showBuild ? [{
    id: 'build-group', label: buildHeading,
    content: <section className={styles.section} data-development-section="build" aria-label={buildHeading}>
      <GroupStatus heading={buildHeading} label={buildLabel} state={buildState} />
      {buildError ? <PanelDetail message={buildError} error={buildState === 'failed' || buildState === 'missing'} />
        : building && build.outputFile !== artifactFile ? <PanelDetail
          message={t('developerTools.build.outputPath', { path: build.outputFile })} /> : null}
      {artifactFile ? <ResultButton label={t('developerTools.openBuild')} detail={artifactFile} icon="file-code-line" locked={locked}
        note={buildState !== 'ready' ? t('developerTools.build.previous') : undefined}
        onOpen={() => void Promise.resolve(props.onOpenBuild(artifactFile))
          .catch(error => props.onError(localizeDeveloperToolsError(String(error), t, 'developerTools.openBuildFailed')))} /> : null}
      {building || canBuild ? <div className={styles.actions}>
        {building ? <Button role="menuitem" className={styles.action} disabled={buildWritesDisabled}
          title={actionDisabledReason} onClick={() => void run({ action: 'stop-build' })}>
          <RemixIcon name="stop-circle-line" size={16} />{t('developerTools.stop')}
        </Button> : <Button role="menuitem" className={styles.action} disabled={buildWritesDisabled || props.aiDisabled}
          title={actionDisabledReason ?? (props.aiDisabled ? t('developerTools.chatUnavailable') : undefined)}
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
        <Button role="menuitem" className={styles.action} disabled={Boolean(locked)} title={locked} onClick={event => {
          event.preventDefault();
          refreshDeveloperToolsStatus(statusInput);
        }}>
          <RemixIcon name="refresh-line" size={16} />{t('developerTools.recheck')}
        </Button>
      </div>
    </div>,
  }] : [];

  return <span className={styles.root}>
    {/* A pending preparation locks the entries, never the popup itself. */}
    <Button ref={anchor} variant="ghost" data-developer-tools-trigger="" data-composer-directory-trigger aria-haspopup="menu" aria-expanded={open}
      disabled={!hasActions || detecting} aria-label={triggerLabel}
      title={writeReason ?? localizeDeveloperToolsError(preview?.error, t) ?? t('developerTools.label')}
      onClick={() => setOpen(value => !value)}>
      <Icon name="terminal" size={14} /><span>{triggerLabel}</span>
      {showStatusDot ? <span className={styles.buildDot} data-status={statusDotState} aria-hidden /> : null}
      <Icon name="chevron-down" size={12} />
    </Button>
    {createPortal(<ActionMenu label={t('developerTools.label')} className={styles.panel} anchorRef={anchor}
      open={open} onClose={() => setOpen(false)} submenuId={null} onSubmenuChange={() => {}}
      groups={[unavailableEntries, previewEntries, buildEntries]} />, props.example?.portalHost ?? document.body)}
  </span>;
}
