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
import { useDismissOnIframeFocus } from '../hooks/useDismissOnIframeFocus';
import { vueArtifactPresentFromBuild } from '../hooks/useVueShareCompileGate';
import { requestDeveloperTools } from '../providers/developer-tools';
import {
  adoptDeveloperToolsStatusSlot,
  getDeveloperToolsStatus,
  markDeveloperToolsStatusUnavailable,
  readDeveloperToolsActivity,
  refreshDeveloperToolsStatus,
  useDeveloperToolsStatus,
  writeDeveloperToolsActivity,
} from '../providers/developer-tools-status';
import type { DeveloperToolsActivity } from '../providers/developer-tools-status';
import { randomUUID } from '../utils/uuid';
import { Icon } from './Icon';
import { RemixIcon } from './RemixIcon';
import styles from './DeveloperToolsMenu.module.css';

/** Null keeps the message on the normal chat path. */
export type PreviewCommand = (text: string) => Promise<void | 'restore-draft'> | null;

export interface DeveloperToolsActivityHandle {
  /**
   * Cancel the preparations a new turn or a conversation Stop may interrupt.
   * A build always yields; a preview only before it has started.
   */
  cancel(): void;
}

export interface DeveloperToolsMenuProps {
  previewCommandRef?: Ref<PreviewCommand>;
  activityRef?: Ref<DeveloperToolsActivityHandle>;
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
  onPrompt: (prompt: string, action: DevelopmentAction, signal?: AbortSignal) => Promise<unknown> | unknown;
  /**
   * Locks the chat composer before a prompt is prepared. The returned release
   * runs once the prompt has really been handed to the agent, or once the
   * preparation ended without one.
   */
  /** The cancel handle lets the chat's stop action revoke preparation before
   *  its prompt reaches the agent. */
  onPrepare?: (action: DevelopmentAction, cancel: () => void) => () => void;
  /** Stops the ongoing agent turn that started this action, when it is still
   *  the latest turn of the conversation. */
  onStopDevelopmentConversation?: (action: DevelopmentAction) => void;
  onOpenPreview: (url: string) => void;
  onOpenBuild: (file: string) => Promise<void> | void;
  onError: (message: string) => void;
}

// Abort preparation if the daemon never answers so a late prompt cannot
// reach the agent after the composer unlocks.
const PREPARATION_REQUEST_TIMEOUT_MS = 3 * 60_000;
// A restored command has no live request left to settle it, so the panel may
// only show it until the daemon reports a change or this backstop expires.
const RESTORED_COMMAND_TIMEOUT_MS = 60_000;
// Matches the pending observation timeout: an older record describes a
// preparation that has already been abandoned.
const ACTIVITY_TTL_MS = 15 * 60_000;

type DevelopmentKind = 'preview' | 'build';

type BuildStatusSlot = Pick<
  DeveloperToolsStatus,
  'build' | 'buildOutput' | 'artifactPresent' | 'artifactFile'
>;

function readBuildStatusSlot(status: DeveloperToolsStatus | null | undefined): BuildStatusSlot {
  const slot: BuildStatusSlot = { build: status?.build ?? null };
  if (status?.buildOutput !== undefined) slot.buildOutput = status.buildOutput;
  if (status?.artifactPresent !== undefined) slot.artifactPresent = status.artifactPresent;
  if (status?.artifactFile !== undefined) slot.artifactFile = status.artifactFile;
  return slot;
}

function applyBuildStatusSlot(
  status: DeveloperToolsStatus,
  slot: BuildStatusSlot,
): DeveloperToolsStatus {
  const next = { ...status, build: slot.build };
  if (slot.buildOutput === undefined) delete next.buildOutput;
  else next.buildOutput = slot.buildOutput;
  if (slot.artifactPresent === undefined) delete next.artifactPresent;
  else next.artifactPresent = slot.artifactPresent;
  if (slot.artifactFile === undefined) delete next.artifactFile;
  else next.artifactFile = slot.artifactFile;
  return next;
}

interface PreparationRequest {
  kind: DevelopmentKind;
  /** Client-owned preview attempt id. Builds are fenced by the daemon-reported build id. */
  ownerId: string | undefined;
  controller: AbortController;
  /** The daemon has not answered yet, so no prompt has reached the agent. */
  awaitingPrompt: boolean;
  explicitStop: boolean;
  cancelHandled: boolean;
  /** The daemon reported this preview past its spawn boundary. */
  launchStarted: boolean;
  cleanup: () => void;
  unlock?: () => void;
  restore: () => void;
  /** Status observed when the daemon answered this preparation, if any. */
  observedStatus?: DeveloperToolsStatus;
  preparedStatus?: DeveloperToolsStatus;
}

/**
 * A polled status belongs to a preparation only while the daemon still
 * reports that preparation's id. Without the id an older daemon cannot be
 * fenced, so the observation keeps the legacy generation heuristic.
 */
function ownsPreviewAttempt(preparation: PreparationRequest, status: DeveloperToolsStatus): boolean {
  const attemptId = status.preview.attemptId;
  return !preparation.ownerId || attemptId === undefined || attemptId === preparation.ownerId;
}

/** Stamp the client-owned attempt id onto the request that creates it. */
function withOwner(action: DeveloperToolsAction, ownerId: string): DeveloperToolsAction {
  // Object.assign keeps the union-wide type: a literal checked against a
  // narrowed union member rejects the sibling action's owner field.
  return Object.assign({}, action, { attemptId: ownerId });
}

/** A restored observation owns no request; it only fences Stop and cancellation. */
function restoredPreparation(
  kind: DevelopmentKind,
  ownerId: string | undefined,
  launchStarted: boolean,
): PreparationRequest {
  return {
    kind,
    ownerId,
    controller: new AbortController(),
    awaitingPrompt: false,
    explicitStop: false,
    cancelHandled: false,
    launchStarted,
    cleanup: () => {},
    restore: () => {},
  };
}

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
  useDismissOnIframeFocus(open, () => setOpen(false));
  const statusInput = {
    projectId: props.taskId,
    conversationId: props.conversationId,
    workspaceContext: props.workspaceContext,
  };
  // A Vue design turn can start its own preview without a menu request.
  // Compare against the pre-turn service so polling and restoring a conversation
  // never reopen an existing preview that the user has closed.
  const agentPreview = useRef<{ baseline: DeveloperToolsStatus['preview'] | undefined } | null>(null);
  const [busy, setBusy] = useState<{ preview: DeveloperToolsAction['action'] | null; build: boolean }>({
    preview: null, build: false,
  });
  const [preparingPreview, setPreparingPreview] = useState(false);
  const [preparingBuild, setPreparingBuild] = useState(false);
  const [preparingKind, setPreparingKind] = useState<DevelopmentAction | null>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const callbacks = useRef(props); callbacks.current = props;
  type Pending = {
    since: number;
    generation: number;
    buildId?: string;
    preparation: PreparationRequest;
  };
  const pending = useRef(new Map<DevelopmentKind, Pending>());
  const snapshot = useDeveloperToolsStatus({
    ...statusInput,
    active: !props.example && (open || props.streaming || busy.preview !== null || busy.build
      || preparingPreview || agentPreview.current !== null),
    initialFetch: !props.example,
    interval: () => pending.current.size > 0 || agentPreview.current ? 2500 : 10_000,
  });
  const status = props.example?.status ?? snapshot.status;
  const capabilities = status?.capabilities;
  const unavailable = snapshot.unavailable;
  const releasePreparation = useRef<(() => void) | null>(null);
  const lifecycle = useRef<AbortController | null>(null);
  const preparationRequests = useRef(new Map<DevelopmentKind, PreparationRequest>());
  const restoredActivity = useRef<{
    preview: DeveloperToolsAction['action'] | null;
    build: boolean;
    baseline: NonNullable<DeveloperToolsActivity['baseline']>;
  } | null>(null);
  const restoredTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The first render after a mount or an identity change still carries the
  // previous identity's state, so the activity write effect skips it.
  const activityReady = useRef(false);
  const trackedBusy = useRef<{ preview: DeveloperToolsAction['action'] | null; build: boolean }>({
    preview: null, build: false,
  });
  const busySince = useRef({ preview: 0, build: 0 });
  const acceptStatus = useRef<(next: DeveloperToolsStatus) => void>(() => {});
  acceptStatus.current = next => {
    const restored = restoredActivity.current;
    if (restored?.preview) {
      const action = restored.preview;
      const baseline = restored.baseline;
      // A restored command lost its own response, so the panel infers the
      // outcome from the daemon status instead.
      const settled = action === 'stop'
        ? next.preview.state === 'stopped' || next.preview.state === 'failed'
        : action === 'restart'
          ? next.preview.state === 'failed'
            || (baseline.previewInstanceId !== undefined
              && next.preview.instanceId !== baseline.previewInstanceId)
            || (baseline.previewGeneration !== undefined
              && next.preview.generation > baseline.previewGeneration)
          : false;
      if (settled) {
        const remaining = { ...restored, preview: null };
        restoredActivity.current = remaining.build ? remaining : null;
        setBusy(value => value.preview === action ? { ...value, preview: null } : value);
      }
    }
    if (restoredActivity.current?.build && (!next.build || next.build.status !== 'building')) {
      const remaining = { ...restoredActivity.current, build: false };
      restoredActivity.current = remaining.preview ? remaining : null;
      setBusy(value => value.build ? { ...value, build: false } : value);
    }
    const previewRequest = pending.current.get('preview');
    if (previewRequest && ownsPreviewAttempt(previewRequest.preparation, next)) {
      if (next.preview.launchStarted) previewRequest.preparation.launchStarted = true;
      const endPreviewObservation = () => {
        if (pending.current.get('preview') !== previewRequest) return;
        pending.current.delete('preview');
        setPreparingPreview(false);
        previewRequest.preparation.cleanup();
      };
      if (next.preview.generation > previewRequest.generation && next.preview.state === 'running' && next.preview.url) {
        endPreviewObservation();
        callbacks.current.onOpenPreview(next.preview.url);
      } else if (next.preview.generation > previewRequest.generation && next.preview.state === 'failed') {
        endPreviewObservation();
        callbacks.current.onError(localizeDeveloperToolsError(next.preview.error, t, 'developerTools.failed'));
      } else if (Date.now() - previewRequest.since > 15 * 60_000) {
        endPreviewObservation();
        callbacks.current.onError(t('developerTools.preparationTimeout'));
      }
    }
    const buildRequest = pending.current.get('build');
    if (buildRequest) {
      const endBuildObservation = () => {
        pending.current.delete('build');
        setPreparingBuild(false);
        buildRequest.preparation.cleanup();
      };
      const current = next.build;
      if (current?.status === 'building' && current.startedAt >= buildRequest.since && !buildRequest.buildId) {
        buildRequest.buildId = current.id;
      } else if (current?.status === 'ready' && (current.id === buildRequest.buildId || (current.completedAt ?? 0) >= buildRequest.since)) {
        endBuildObservation();
        void Promise.resolve(callbacks.current.onOpenBuild(current.outputFile))
          .catch(error => callbacks.current.onError(localizeDeveloperToolsError(String(error), t, 'developerTools.openBuildFailed')));
      } else if (current?.status === 'failed' && (current.id === buildRequest.buildId || current.startedAt >= buildRequest.since)) {
        endBuildObservation();
        callbacks.current.onError(localizeDeveloperToolsError(current.error, t, 'developerTools.build.failed'));
      } else if (Date.now() - buildRequest.since > 15 * 60_000) {
        endBuildObservation();
        callbacks.current.onError(t('developerTools.preparationTimeout'));
      }
    }
  };
  useEffect(() => {
    const controller = new AbortController(); lifecycle.current = controller;
    // The daemon status alone cannot tell an idle panel from a start the
    // agent is still preparing, so the panel's own activity is restored from
    // the module-level store on every mount. Switching workspace tabs keeps
    // the client open, and with it every task's in-flight development work.
    const stored = props.example ? null : readDeveloperToolsActivity(statusInput);
    const fresh = stored && Date.now() - stored.updatedAt <= ACTIVITY_TTL_MS ? stored : null;
    if (stored && !fresh) writeDeveloperToolsActivity(statusInput, null);
    const pendingPreview = fresh?.pendingPreview;
    const pendingBuild = fresh?.pendingBuild;
    // A start whose daemon request navigation aborted never reached the
    // agent, so only an observed preparation may come back. Stop keeps its
    // own request alive and Restart is settled by the status it produces.
    const preview = fresh?.preview === 'restart' || fresh?.preview === 'stop' ? fresh.preview
      : fresh?.preview === 'prompt-preview' && pendingPreview ? 'prompt-preview' : null;
    const build = Boolean(fresh?.build && pendingBuild);
    const baseline = fresh?.baseline ?? {};
    activityReady.current = false;
    trackedBusy.current = { preview, build };
    busySince.current = {
      preview: preview ? fresh?.since ?? Date.now() : 0,
      build: build ? fresh?.since ?? Date.now() : 0,
    };
    restoredActivity.current = preview || build ? { preview, build, baseline } : null;
    setBusy({ preview, build });
    setPreparingPreview(Boolean(pendingPreview));
    setPreparingBuild(Boolean(pendingBuild));
    setPreparingKind(null);
    if (pendingPreview) {
      const preparation = restoredPreparation('preview', pendingPreview.ownerId, pendingPreview.launchStarted);
      preparationRequests.current.set('preview', preparation);
      pending.current.set('preview', {
        since: pendingPreview.since,
        generation: pendingPreview.generation,
        preparation,
      });
    }
    if (pendingBuild) {
      const preparation = restoredPreparation('build', pendingBuild.buildId, false);
      preparationRequests.current.set('build', preparation);
      pending.current.set('build', {
        since: pendingBuild.since,
        generation: 0,
        buildId: pendingBuild.buildId,
        preparation,
      });
    }
    if (preview || build) {
      restoredTimer.current = setTimeout(() => {
        restoredTimer.current = undefined;
        restoredActivity.current = null;
        setBusy(value => ({
          preview: value.preview === preview ? null : value.preview,
          build: build ? false : value.build,
        }));
      }, RESTORED_COMMAND_TIMEOUT_MS);
    }
    return () => {
      if (restoredTimer.current !== undefined) {
        clearTimeout(restoredTimer.current);
        restoredTimer.current = undefined;
      }
      restoredActivity.current = null;
      pending.current.clear();
      // Drop local observation before aborting so routine navigation cannot
      // turn cleanup into a stop request. The daemon keeps the action alive;
      // the module-level status store preserves what it already reported.
      controller.abort();
      for (const preparation of [...preparationRequests.current.values()]) preparation.cleanup();
      preparationRequests.current.clear();
      agentPreview.current = null;
      // A conversation switch must never leave the chat locked by a
      // preparation that can no longer reach the agent.
      releasePreparation.current?.();
    };
  }, [props.taskId, props.conversationId, props.workspaceContext]);
  // Keep the module-level record aligned with the panel while it is mounted.
  // It is the only state a remount can use to restore a pending preparation.
  useEffect(() => {
    if (!activityReady.current) {
      activityReady.current = true;
      return;
    }
    if (props.example) return;
    if (busy.preview !== trackedBusy.current.preview) {
      busySince.current.preview = busy.preview ? Date.now() : 0;
      trackedBusy.current.preview = busy.preview;
    }
    if (busy.build !== trackedBusy.current.build) {
      busySince.current.build = busy.build ? Date.now() : 0;
      trackedBusy.current.build = busy.build;
    }
    const pendingPreview = pending.current.get('preview');
    const pendingBuild = pending.current.get('build');
    if (busy.preview === null && !busy.build && !preparingPreview && !preparingBuild) {
      writeDeveloperToolsActivity(statusInput, null);
      return;
    }
    const previous = readDeveloperToolsActivity(statusInput);
    // The baseline belongs to the moment the command began. Reusing it keeps
    // a status the command itself produced from becoming its own baseline.
    const baseline = previous?.baseline && previous.preview === busy.preview && previous.build === busy.build
      ? previous.baseline
      : {
        ...(status?.preview.instanceId ? { previewInstanceId: status.preview.instanceId } : {}),
        ...(status?.preview.generation !== undefined ? { previewGeneration: status.preview.generation } : {}),
        ...(status?.build?.id ? { buildId: status.build.id } : {}),
      };
    const activeStarts = [
      busy.preview ? busySince.current.preview : 0,
      busy.build ? busySince.current.build : 0,
    ].filter(value => value > 0);
    writeDeveloperToolsActivity(statusInput, {
      preview: busy.preview,
      build: busy.build,
      preparingPreview,
      preparingBuild,
      preparingKind,
      ...(pendingPreview ? {
        pendingPreview: {
          since: pendingPreview.since,
          generation: pendingPreview.generation,
          ...(pendingPreview.preparation.ownerId ? { ownerId: pendingPreview.preparation.ownerId } : {}),
          launchStarted: pendingPreview.preparation.launchStarted,
        },
      } : {}),
      ...(pendingBuild ? {
        pendingBuild: {
          since: pendingBuild.since,
          ...(pendingBuild.buildId ? { buildId: pendingBuild.buildId } : {}),
        },
      } : {}),
      baseline,
      since: activeStarts.length ? Math.min(...activeStarts) : Date.now(),
      updatedAt: Date.now(),
    });
  });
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

  function isAbortError(error: unknown): boolean {
    return error instanceof DOMException && error.name === 'AbortError';
  }

  /** A preview past the daemon spawn boundary is no longer interruptible. */
  function previewLaunchStarted(preparation: PreparationRequest): boolean {
    if (preparation.launchStarted) return true;
    const live = getDeveloperToolsStatus(statusInput)?.preview;
    if (!live?.launchStarted) return false;
    return !preparation.ownerId || !live.attemptId || live.attemptId === preparation.ownerId;
  }

  /**
   * Retire one preparation locally and tell the daemon which attempt to
   * release. `conversationStop` lets the daemon keep a preview that already
   * started; an explicit tool Stop always stops its own attempt.
   */
  function cancelPreparation(
    kind: DevelopmentKind,
    preparation: PreparationRequest,
    conversationStop: boolean,
  ): void {
    if (preparation.cancelHandled) return;
    preparation.cancelHandled = true;
    if (pending.current.get(kind)?.preparation === preparation) pending.current.delete(kind);
    if (preparationRequests.current.get(kind) === preparation) preparationRequests.current.delete(kind);
    if (kind === 'preview') setPreparingPreview(false);
    else setPreparingBuild(false);
    setBusy(value => kind === 'build' ? { ...value, build: false } : { ...value, preview: null });
    preparation.restore();
    preparation.unlock?.();
    void cancelPreparedDevelopment(kind, preparation, conversationStop);
    preparation.cleanup();
    preparation.controller.abort();
  }

  /** A new turn or a conversation Stop ends every preparation it may own. */
  function cancelDevelopmentActivity(): void {
    for (const kind of ['build', 'preview'] as const) {
      const preparation = preparationRequests.current.get(kind);
      // Build is always interruptible; a preview only before it has started.
      if (!preparation || (kind === 'preview' && previewLaunchStarted(preparation))) continue;
      cancelPreparation(kind, preparation, true);
    }
  }

  /** One action takes over the other slot's still-pending preparation. */
  function cancelOtherPreparation(kind: DevelopmentKind): void {
    const other: DevelopmentKind = kind === 'preview' ? 'build' : 'preview';
    const preparation = preparationRequests.current.get(other);
    if (!preparation || (other === 'preview' && previewLaunchStarted(preparation))) return;
    cancelPreparation(other, preparation, false);
  }

  async function cancelPreparedDevelopment(
    kind: DevelopmentKind,
    preparation: PreparationRequest,
    conversationStop: boolean,
    prepared?: DeveloperToolsStatus,
  ): Promise<void> {
    const ownerId = preparation.ownerId
      ?? (kind === 'preview' ? prepared?.preview.attemptId : prepared?.build?.id);
    const instanceId = prepared?.preview.instanceId;
    try {
      const cancelled = await requestDeveloperTools(
        props.taskId,
        props.conversationId,
        props.workspaceContext,
        kind === 'preview'
          ? {
            action: 'stop',
            ...(ownerId ? { attemptId: ownerId } : {}),
            ...(instanceId ? { instanceId } : {}),
            conversationStop,
          }
          : { action: 'stop-build', ...(ownerId ? { buildId: ownerId } : {}), conversationStop },
        new AbortController().signal,
      );
      // A late answer must not overwrite a newer attempt that already claims
      // this slot.
      if (preparationRequests.current.has(kind)) return;
      adoptDeveloperToolsStatusSlot(statusInput, kind, cancelled.status);
    } catch { /* Keep the already-restored UI state; a late stop failure is non-fatal. */ }
  }

  async function stopActiveDevelopment(kind: 'preview' | 'build'): Promise<void> {
    const preparation = preparationRequests.current.get(kind);
    const ownerId = preparation?.ownerId
      ?? (kind === 'preview' ? status?.preview.attemptId : status?.build?.id);
    const instanceId = preparation?.observedStatus?.preview.instanceId ?? status?.preview.instanceId;
    if (preparation) {
      // Explicit Stop owns this attempt from here on, so the conversation-level
      // cancel path cannot send a second stop for the same preparation.
      preparation.explicitStop = true;
      preparation.cancelHandled = true;
      if (pending.current.get(kind)?.preparation === preparation) pending.current.delete(kind);
      preparationRequests.current.delete(kind);
      if (kind === 'preview') setPreparingPreview(false);
      else setPreparingBuild(false);
      preparation.unlock?.();
      preparation.cleanup();
      preparation.controller.abort();
    }
    // Stop also ends the chat turn that owns this action, but only while that
    // turn is still the conversation's latest one. A later chat turn has
    // already taken over and must keep running.
    props.onStopDevelopmentConversation?.(kind);
    setBusy(value => kind === 'build'
      ? { ...value, build: false }
      : { ...value, preview: 'stop' });
    try {
      const result = await requestDeveloperTools(
        props.taskId,
        props.conversationId,
        props.workspaceContext,
        kind === 'preview'
          ? { action: 'stop', ...(ownerId ? { attemptId: ownerId } : {}), ...(instanceId ? { instanceId } : {}) }
          : { action: 'stop-build', ...(ownerId ? { buildId: ownerId } : {}) },
        new AbortController().signal,
      );
      adoptDeveloperToolsStatusSlot(statusInput, kind, result.status);
    } catch (error) {
      if (!isAbortError(error)) {
        markDeveloperToolsStatusUnavailable(statusInput);
        props.onError(localizeDeveloperToolsError(error instanceof Error ? error.message : String(error),
          t, 'developerTools.requestFailed'));
      }
    } finally {
      setBusy(value => kind === 'build'
        ? { ...value, build: false }
        : { ...value, preview: null });
    }
  }

  async function run(action: DeveloperToolsAction): Promise<void | 'restore-draft'> {
    if (props.example) {
      if (action.action === 'prompt-build') props.example.onBuild();
      return;
    }
    const controller = lifecycle.current;
    const kind: DevelopmentAction = action.action === 'prompt-build' || action.action === 'stop-build' ? 'build' : 'preview';
    const prepares = action.action === 'prompt-preview' || action.action === 'prompt-build'
      || action.action === 'restart';
    if (!controller || controller.signal.aborted || busy[kind] || props.disabled) return 'restore-draft';
    // Only a start that needs the agent takes over the chat and the other
    // slot. A start the daemon can serve from a recorded launch, like Stop and
    // Restart, is a plain command: it must leave a running compile or
    // conversation alone.
    const firstStart = previewState === 'none';
    const viaAgent = action.action === 'prompt-build' || (action.action === 'prompt-preview' && firstStart);
    // A prompt that owns the chat serializes every other entry until the
    // daemon answers. A command-based preview action only owns its own slot,
    // so a compile may start beside it (and interrupt it, as before).
    if (releasePreparation.current || (kind === 'preview' && busy.build)) return 'restore-draft';
    agentPreview.current = null;
    setBusy(value => kind === 'build' ? { ...value, build: true } : { ...value, preview: action.action });
    // Taking over the other slot is a local decision the click already made:
    // retire it now instead of after this request answers, so the panel never
    // shows the interrupted action as still running while the daemon prepares
    // the new prompt.
    if (viaAgent) cancelOtherPreparation(kind);
    if ((action.action === 'stop' || action.action === 'restart') && status?.preview.instanceId) {
      action = { ...action, instanceId: status.preview.instanceId };
    }
    // The client names the preview attempt so a Stop that arrives before the
    // daemon answers can still say which attempt it is cancelling. A compile
    // has no client id: its receipt is the daemon's build id.
    const ownerId = action.action === 'prompt-preview' ? randomUUID() : undefined;
    if (ownerId) action = withOwner(action, ownerId);
    // The preparation request owns its own controller: a lifecycle abort and
    // the safety timeout must both stop it.
    const request = new AbortController();
    const abortRequest = () => request.abort();
    controller.signal.addEventListener('abort', abortRequest);
    let unlock: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    let handoffResolved = false;
    let cancelHandled = false;
    let preparedStatus: DeveloperToolsStatus | undefined;
    let discardListener: (() => void) | undefined;
    const previousStatus = status;
    const restoreStatusBeforePreparation = (fallbackStatus?: DeveloperToolsStatus) => {
      if (controller.signal.aborted) return;
      if (kind === 'preview') {
        const base = previousStatus ?? fallbackStatus;
        if (!base) return;
        // Only this slot is restored: the other action keeps whatever the
        // daemon last reported for it.
        const preview = previousStatus ? previousStatus.preview : {
          ...base.preview,
          state: 'stopped' as const,
          url: null,
          pid: null,
          error: null,
          canRestart: false,
          generation: 0,
          instanceId: undefined,
          representativePage: undefined,
        };
        adoptDeveloperToolsStatusSlot(statusInput, 'preview', { ...base, preview });
      } else if (previousStatus) {
        adoptDeveloperToolsStatusSlot(statusInput, 'build', previousStatus);
      }
    };
    let preparation: PreparationRequest | undefined;
    if (prepares) {
      preparation = {
        kind,
        ownerId,
        controller: request,
        awaitingPrompt: true,
        explicitStop: false,
        cancelHandled: false,
        launchStarted: false,
        cleanup: () => {
          if (discardListener) request.signal.removeEventListener('abort', discardListener);
          controller.signal.removeEventListener('abort', abortRequest);
          if (preparation && preparationRequests.current.get(kind) === preparation) {
            preparationRequests.current.delete(kind);
          }
        },
        restore: () => restoreStatusBeforePreparation(),
      };
      preparationRequests.current.set(kind, preparation);
    }
    const lockChat = () => {
      if (releasePreparation.current) return;
      const release = props.onPrepare?.(kind, abortRequest);
      unlock = () => {
        if (releasePreparation.current !== unlock) return;
        releasePreparation.current = null;
        release?.();
        setPreparingKind(null);
      };
      // The preparation record outlives this closure once the prompt has been
      // handed off, so it needs its own way to release the chat lock.
      if (preparation) preparation.unlock = unlock;
      releasePreparation.current = unlock;
      setPreparingKind(kind);
    };
    try {
      // A compile prompt is always handed to the agent, so the chat locks from
      // the click. A preview start that has never run before (no launch recipe
      // the daemon could reuse) also needs the agent, so it locks the same way.
      // Later starts run directly and keep the chat free; if the daemon still
      // asks for the agent, the lock begins as soon as that prompt arrives.
      if (prepares && viaAgent) lockChat();
      if (prepares) timer = setTimeout(() => { timedOut = true; request.abort(); }, PREPARATION_REQUEST_TIMEOUT_MS);
      const result = await requestDeveloperTools(props.taskId, props.conversationId, props.workspaceContext, action, request.signal);
      if (preparation) {
        preparation.awaitingPrompt = false;
        preparation.observedStatus = result.status;
      }
      clearTimeout(timer);
      if (controller.signal.aborted) return 'restore-draft';
      request.signal.throwIfAborted();
      adoptDeveloperToolsStatusSlot(statusInput, kind, result.status);
      acceptStatus.current(result.status);
      // The daemon can cross the spawn boundary while it answers, before any
      // poll reports it: record that so a later Stop leaves it alone.
      if (preparation && result.status.preview.launchStarted && ownsPreviewAttempt(preparation, result.status)) {
        preparation.launchStarted = true;
      }
      if (result.prompt) {
        if (props.aiDisabled && action.action === 'prompt-preview') {
          props.onError(localizeDeveloperToolsError(result.status.preview.error, t, 'developerTools.previewNeedsAgent'));
          return 'restore-draft';
        }
        const discardPreparation = () => {
          // The explicit Stop button owns cancellation and sends the final
          // stop itself; suppress the conversation-stop restore path.
          if (preparation?.explicitStop || cancelHandled) return;
          // Unmounting for another task, conversation, or tab only drops this
          // client's observation. Its timeout and user-initiated cancellation
          // abort without the lifecycle controller, so those still send a stop.
          if (controller.signal.aborted) return;
          // The composer unlocks as soon as the prompt handoff resolves. A
          // later terminal status may also clear the pending observation, so
          // only a live observation remains cancellable after that point.
          if (handoffResolved && !pending.current.has(kind)) return;
          cancelHandled = true;
          pending.current.delete(kind);
          if (kind === 'preview') setPreparingPreview(false);
          else setPreparingBuild(false);
          setBusy(value => kind === 'build' ? { ...value, build: false } : { ...value, preview: null });
          restoreStatusBeforePreparation(preparedStatus ?? result.status);
          unlock?.();
          if (preparation) void cancelPreparedDevelopment(kind, preparation, true, preparedStatus ?? result.status);
          preparation?.cleanup();
        };
        discardListener = discardPreparation;
        request.signal.addEventListener('abort', discardListener);
        if (request.signal.aborted) discardPreparation();
        else {
          preparedStatus = result.status;
          if (preparation) {
            pending.current.set(kind, {
              since: Date.now(),
              generation: result.status.preview.generation,
              buildId: result.status.build?.id,
              preparation,
            });
          }
          if (kind === 'preview') {
            // The daemon could not replay a launch after all, so this start
            // needs the agent like a first start: it takes over the other slot.
            cancelOtherPreparation('preview');
            lockChat();
          }
          if (kind === 'preview') setPreparingPreview(true);
          else setPreparingBuild(true);
          try {
            const outcome = await props.onPrompt(result.prompt, kind, request.signal);
            request.signal.throwIfAborted();
            handoffResolved = true;
            if (outcome === 'restore-draft') {
              discardPreparation();
              return 'restore-draft';
            }
          } finally {
            // Keep cancellation armed after the prompt handoff resolves: the
            // agent may still not have executed its start command, so Stop
            // must clear the observed "starting" state.
          }
        }
      } else if (action.action === 'restart' || action.action === 'prompt-preview') {
        if (result.status.preview.state === 'running' && result.status.preview.url) props.onOpenPreview(result.status.preview.url);
        else {
          props.onError(localizeDeveloperToolsError(result.status.preview.error, t, 'developerTools.failed'));
          return 'restore-draft';
        }
      }
    } catch (error) {
      if (preparation?.explicitStop) return 'restore-draft';
      const cancelledByStop = request.signal.aborted && !controller.signal.aborted && !timedOut;
      if (!controller.signal.aborted) {
        if (cancelledByStop || timedOut) {
          // One owner clears the attempt: the preparation record when there is
          // one (it also tells the daemon), otherwise the local state alone.
          if (preparation) cancelPreparation(kind, preparation, true);
          else if (!cancelHandled) {
            cancelHandled = true;
            pending.current.delete(kind);
            if (kind === 'preview') setPreparingPreview(false);
            else setPreparingBuild(false);
            restoreStatusBeforePreparation();
          }
          if (timedOut) props.onError(t('developerTools.preparationTimeout'));
        } else {
          pending.current.delete(kind);
          if (kind === 'preview') setPreparingPreview(false);
          else setPreparingBuild(false);
          markDeveloperToolsStatusUnavailable(statusInput);
          props.onError(localizeDeveloperToolsError(error instanceof Error ? error.message : String(error), t, 'developerTools.requestFailed'));
        }
      }
      return 'restore-draft';
    } finally {
      // A prompt handoff resolving is not the end of cancellation: the agent
      // may still not have executed start. Keep the lifecycle linked to that
      // preparation until its observation is cleared.
      if (!pending.current.has(kind)) {
        controller.signal.removeEventListener('abort', abortRequest);
        preparation?.cleanup();
      }
      clearTimeout(timer);
      if (!controller.signal.aborted && !preparation?.explicitStop) {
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
  const canStart = assumed || (capabilities ? Boolean(capabilities.preview || capabilities.service) : Boolean(status));
  // A branch that can only start a local service still compiles: static
  // templates are built by hand, otherwise the preview page is captured.
  const canBuild = assumed || (capabilities ? Boolean(capabilities.build || capabilities.service) : Boolean(status));
  // A linked checkout may still be prepared after a known capability answer.
  // That is Git preparation, not a new capability scan: metadata and confirmed
  // scans already answer preview/build/service and must not re-enter the label.
  const capabilityAnswer = Boolean(capabilities?.preview || capabilities?.build || capabilities?.service);
  const detecting = capabilities?.checkoutPending === true && !capabilityAnswer;
  const triggerLabel = t('developerTools.label');
  const building = build?.status === 'building';
  const artifactFile = status && vueArtifactPresentFromBuild(status)
    ? (build?.status === 'ready' ? build.outputFile : status.artifactFile ?? build?.outputFile)
    : undefined;
  const buildState = building || busy.build || preparingBuild ? 'building'
    : !status ? pendingStatus
    : (build?.status === 'stale' || build?.status === 'ready') && !artifactFile ? 'missing' : build?.status ?? 'none';
  const buildLabel = t(`developerTools.build.${buildState}`);
  const buildError = buildState === 'missing' ? t('developerTools.error.compiledMissing')
    : buildState === 'building' ? null : localizeDeveloperToolsError(build?.error, t);
  // A compile prompt locks every other entry until the daemon hands back the
  // prompt. A preview request only does so while it owns the chat (tracked by
  // preparingKind): a start or restart the daemon serves from a recorded
  // command, like Stop, leaves the compile usable.
  const prePromptLock = busy.build && !preparingPreview && !building
    ? t('developerTools.preparing.build') : undefined;
  const locked = preparingKind ? t(`developerTools.preparing.${preparingKind}`) : prePromptLock;
  const buildActionLabel = artifactFile || buildState === 'missing' ? t('developerTools.build.recompile')
    : buildState === 'failed' ? t('developerTools.build.retry') : t('developerTools.build.start');
  const previewInProgress = previewState === 'starting' || previewState === 'restarting' || previewState === 'stopping';
  const checking = detecting || previewState === 'checking' || buildState === 'checking';
  const developmentError = previewState === 'failed' || buildState === 'failed' || buildState === 'missing';
  const developmentUpdate = buildState === 'stale';
  const developmentReady = previewState === 'running' || buildState === 'ready';
  // In-progress wins, then a failure, then a pending update; a capability
  // check never hides any of them.
  const statusDotState = previewInProgress || buildState === 'building'
    ? (previewInProgress ? previewState : 'building')
    : developmentError ? 'failed'
    : developmentUpdate ? 'stale'
    : checking ? 'checking'
    : developmentReady ? (previewState === 'running' ? 'running' : 'ready')
    : buildState;
  const showStatusDot = !detecting && (canBuild || Boolean(build)
    || previewState === 'running' || previewState === 'failed' || previewInProgress || checking);
  const showPreview = active || canStart || preview?.canRestart || preview?.state === 'stopping';
  const showBuild = canBuild || building || busy.build || preparingBuild || Boolean(artifactFile);
  const { readProjectText } = props;
  const canCancelPreparation = !active && previewState !== 'stopping'
    && (busy.preview === 'prompt-preview' || busy.preview === 'restart' || preparingPreview);
  const showPreviewStop = active || canCancelPreparation;
  const buildInProgress = building || busy.build || preparingBuild;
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
  // Stop already covers every state a start could interrupt, so the two never
  // appear together, matching the compile group.
  const canStartNow = !showPreviewStop && !preparingPreview && previewState !== 'stopping'
    && (canStart || preview?.canRestart);
  // A stopped preview is brought back with Start, and one that is already
  // starting needs no Restart either. Restart only belongs to a service that
  // is up (or being restarted), or to a failed launch whose recorded command
  // can be replayed without the agent.
  const showPreviewRestart = previewState !== 'stopped' && previewState !== 'starting'
    && Boolean(preview?.canRestart);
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
  useImperativeHandle(props.activityRef, () => ({ cancel: cancelDevelopmentActivity }));
  if (!hasActions && !capabilities?.checkoutPending) return null;

  const detectingEntries = detecting ? [{
    id: 'detecting', label: t('developerTools.label'),
    content: <section className={styles.section} data-development-section="detecting" aria-label={t('developerTools.label')}>
      <GroupStatus heading={t('developerTools.label')} label={t('developerTools.detecting')} state="checking" />
      <PanelDetail message={t('developerTools.checkoutPending')} />
    </section>,
  }] : [];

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
      {showPreviewStop || canStartNow || showPreviewRestart ? <div className={styles.actions}>
        {showPreviewStop ? <Button role="menuitem" className={styles.action}
          disabled={props.disabled || busy.preview === 'stop'}
          title={props.disabled ? writeReason : undefined}
          onClick={event => {
            event.preventDefault();
            void stopActiveDevelopment('preview');
          }}>
          <RemixIcon name={preview?.ownership === 'external' ? 'stop-line' : 'stop-circle-line'} size={16} />
          {t(preview?.ownership === 'external' ? 'developerTools.disconnect' : 'developerTools.stop')}
        </Button> : null}
        {canStartNow ? <Button role="menuitem" className={styles.action} disabled={previewWritesDisabled} title={actionDisabledReason}
          onClick={event => {
            event.preventDefault();
            void run({ action: 'prompt-preview' });
          }}>
          <RemixIcon name="play-line" size={16} />
          {t(previewState === 'failed' ? 'developerTools.preview.retry' : 'developerTools.preview.start')}
        </Button> : null}
        {showPreviewRestart ? <Button role="menuitem" className={styles.action} disabled={previewWritesDisabled} title={actionDisabledReason}
          onClick={event => {
            event.preventDefault();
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
      {buildInProgress || canBuild ? <div className={styles.actions}>
        {buildInProgress ? <Button role="menuitem" className={styles.action} disabled={props.disabled}
          title={props.disabled ? writeReason : undefined}
          onClick={event => { event.preventDefault(); void stopActiveDevelopment('build'); }}>
          <RemixIcon name="stop-circle-line" size={16} />{t('developerTools.stop')}
        </Button> : <Button role="menuitem" className={styles.action} disabled={buildWritesDisabled || props.aiDisabled}
          title={actionDisabledReason ?? (props.aiDisabled ? t('developerTools.chatUnavailable') : undefined)}
          onClick={event => { event.preventDefault(); void run({ action: 'prompt-build' }); }}>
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
      disabled={!hasActions && !detecting} aria-label={triggerLabel}
      title={writeReason ?? localizeDeveloperToolsError(preview?.error, t) ?? t('developerTools.label')}
      onClick={() => setOpen(value => !value)}>
      <Icon name="terminal" size={14} /><span>{triggerLabel}</span>
      {showStatusDot ? <span className={styles.buildDot} data-status={statusDotState} aria-hidden /> : null}
      <Icon name="chevron-down" size={12} />
    </Button>
    {createPortal(<ActionMenu label={t('developerTools.label')} className={styles.panel} anchorRef={anchor}
      open={open} onClose={() => setOpen(false)} submenuId={null} onSubmenuChange={() => {}}
      groups={[unavailableEntries, detectingEntries, previewEntries, buildEntries]} />, props.example?.portalHost ?? document.body)}
  </span>;
}
