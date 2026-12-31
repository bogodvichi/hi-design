import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import type {
  DeveloperToolsAction,
  DeveloperToolsStatus,
  DevelopmentAction,
  WorkspaceCollabContext,
} from '@open-design/contracts';

import { removeDevelopmentPreviewTab, requestDeveloperTools } from './developer-tools';
import { clearLocalDevelopmentPreviewTabs } from '../state/projects';

export interface DeveloperToolsStatusSnapshot {
  status: DeveloperToolsStatus | null;
  unavailable: boolean;
}

export interface DeveloperToolsPendingPreview {
  since: number;
  generation: number;
  ownerId?: string;
  launchStarted: boolean;
}

export interface DeveloperToolsPendingBuild {
  since: number;
  buildId?: string;
}

/**
 * A development action the panel is still waiting on. Unlike the daemon
 * status this is client state, so it lives outside the component and survives
 * switching workspace tabs while the client stays open.
 */
export interface DeveloperToolsActivity {
  /** The preview command or prompt handoff the panel is waiting on. */
  preview: DeveloperToolsAction['action'] | null;
  /** A compile request is waiting on the daemon or the agent. */
  build: boolean;
  preparingPreview: boolean;
  preparingBuild: boolean;
  preparingKind: DevelopmentAction | null;
  pendingPreview?: DeveloperToolsPendingPreview;
  pendingBuild?: DeveloperToolsPendingBuild;
  /** Status observed when the in-flight command began; a restored command ends once it changes. */
  baseline?: {
    previewInstanceId?: string;
    previewGeneration?: number;
    buildId?: string;
  };
  /** Start of the oldest command still represented by this record. */
  since: number;
  updatedAt: number;
}

const EMPTY_SNAPSHOT: DeveloperToolsStatusSnapshot = Object.freeze({
  status: null,
  unavailable: false,
});

interface DeveloperToolsStatusEntry {
  input: DeveloperToolsStatusInput;
  snapshot: DeveloperToolsStatusSnapshot;
  listeners: Set<() => void>;
  pollSubscriptions: Map<number, () => number>;
  controller: AbortController | null;
  timer: ReturnType<typeof setTimeout> | undefined;
  pollInFlight: boolean;
  refreshPending: boolean;
  previewRevision: number;
  buildRevision: number;
}

export interface DeveloperToolsStatusInput {
  projectId: string;
  conversationId: string;
  workspaceContext?: WorkspaceCollabContext | null;
}

const entries = new Map<string, DeveloperToolsStatusEntry>();
const entriesByProjectId = new Map<string, Set<DeveloperToolsStatusEntry>>();
const activities = new Map<string, DeveloperToolsActivity>();
/**
 * A stop abandons every command that began before it. The marker outlives the
 * record itself so a late render from a closing view cannot resurrect it.
 */
const activityStops = new Map<string, number>();
let nextSubscriptionId = 1;

function identityPart(value: string | undefined): string {
  return String(value ?? '').trim();
}

function statusKey(input: DeveloperToolsStatusInput): string {
  return [
    input.projectId,
    input.conversationId,
    input.workspaceContext?.workspaceId,
    input.workspaceContext?.workspaceMemberId,
    input.workspaceContext?.workspaceType,
  ].map(identityPart).join('\0');
}

function getEntry(input: DeveloperToolsStatusInput): DeveloperToolsStatusEntry {
  const key = statusKey(input);
  const existing = entries.get(key);
  if (existing) {
    let projectEntries = entriesByProjectId.get(input.projectId);
    if (!projectEntries) {
      projectEntries = new Set([existing]);
      entriesByProjectId.set(input.projectId, projectEntries);
    } else {
      projectEntries.add(existing);
    }
    existing.input = input;
    return existing;
  }

  const entry: DeveloperToolsStatusEntry = {
    input,
    snapshot: EMPTY_SNAPSHOT,
    listeners: new Set(),
    pollSubscriptions: new Map(),
    controller: null,
    timer: undefined,
    pollInFlight: false,
    refreshPending: false,
    previewRevision: 0,
    buildRevision: 0,
  };
  entries.set(key, entry);
  let projectEntries = entriesByProjectId.get(input.projectId);
  if (!projectEntries) {
    projectEntries = new Set([entry]);
    entriesByProjectId.set(input.projectId, projectEntries);
  } else {
    projectEntries.add(entry);
  }
  return entry;
}

function notify(entry: DeveloperToolsStatusEntry): void {
  for (const listener of entry.listeners) listener();
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

type BuildStatusSlot = Pick<
  DeveloperToolsStatus,
  'build' | 'buildOutput' | 'artifactPresent' | 'artifactFile'
>;

function readBuildSlot(status: DeveloperToolsStatus | null | undefined): BuildStatusSlot {
  const slot: BuildStatusSlot = { build: status?.build ?? null };
  if (status?.buildOutput !== undefined) slot.buildOutput = status.buildOutput;
  if (status?.artifactPresent !== undefined) slot.artifactPresent = status.artifactPresent;
  if (status?.artifactFile !== undefined) slot.artifactFile = status.artifactFile;
  return slot;
}

function applyBuildSlot(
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

/**
 * Merge a fetched status without letting a response that started before a
 * local slot update erase that update. Each slot has its own revision so a
 * newer preview update never blocks a fresh build update (and vice versa).
 */
function mergeFetchedStatus(
  entry: DeveloperToolsStatusEntry,
  incoming: DeveloperToolsStatus,
  previewRevision: number,
  buildRevision: number,
): DeveloperToolsStatus {
  const current = entry.snapshot.status;
  if (!current) return incoming;
  let next: DeveloperToolsStatus = {
    ...current,
    ...(incoming.capabilities ? { capabilities: incoming.capabilities } : {}),
  };
  if (previewRevision === entry.previewRevision) {
    next = { ...next, preview: incoming.preview };
  }
  if (buildRevision === entry.buildRevision) {
    next = applyBuildSlot(next, readBuildSlot(incoming));
  }
  return next;
}

function schedulePoll(entry: DeveloperToolsStatusEntry): void {
  if (entry.controller?.signal.aborted || entry.pollSubscriptions.size === 0) return;
  const intervals = [...entry.pollSubscriptions.values()]
    .map(getInterval => getInterval())
    .filter(interval => Number.isFinite(interval) && interval >= 0);
  const interval = intervals.length > 0 ? Math.min(...intervals) : 10_000;
  entry.timer = setTimeout(() => void poll(entry), interval);
}

async function poll(entry: DeveloperToolsStatusEntry): Promise<void> {
  if (entry.pollInFlight || entry.controller?.signal.aborted) return;
  if (entry.pollSubscriptions.size === 0) return;

  entry.pollInFlight = true;
  entry.refreshPending = false;
  const controller = new AbortController();
  entry.controller = controller;
  const previewRevision = entry.previewRevision;
  const buildRevision = entry.buildRevision;
  try {
    const result = await requestDeveloperTools(
      entry.input.projectId,
      entry.input.conversationId,
      entry.input.workspaceContext,
      undefined,
      controller.signal,
    );
    if (controller.signal.aborted || entry.controller !== controller) return;
    entry.snapshot = {
      status: mergeFetchedStatus(entry, result.status, previewRevision, buildRevision),
      unavailable: false,
    };
    notify(entry);
  } catch (error) {
    if (controller.signal.aborted || entry.controller !== controller) return;
    if (!isAbortError(error)) {
      // A transient request failure must not erase the last daemon truth.
      entry.snapshot = {
        status: entry.snapshot.status,
        unavailable: true,
      };
      notify(entry);
    }
  } finally {
    if (entry.controller === controller) entry.pollInFlight = false;
    if (controller.signal.aborted || entry.controller !== controller) return;
    if (entry.refreshPending) {
      void poll(entry);
      return;
    }
    schedulePoll(entry);
  }
}

async function fetchOnce(entry: DeveloperToolsStatusEntry): Promise<void> {
  if (entry.pollInFlight || entry.pollSubscriptions.size > 0) return;
  const controller = new AbortController();
  entry.controller = controller;
  entry.pollInFlight = true;
  const previewRevision = entry.previewRevision;
  const buildRevision = entry.buildRevision;
  try {
    const result = await requestDeveloperTools(
      entry.input.projectId,
      entry.input.conversationId,
      entry.input.workspaceContext,
      undefined,
      controller.signal,
    );
    if (controller.signal.aborted || entry.controller !== controller) return;
    entry.snapshot = {
      status: mergeFetchedStatus(entry, result.status, previewRevision, buildRevision),
      unavailable: false,
    };
    notify(entry);
  } catch (error) {
    if (controller.signal.aborted || entry.controller !== controller) return;
    if (!isAbortError(error)) {
      entry.snapshot = {
        status: entry.snapshot.status,
        unavailable: true,
      };
      notify(entry);
    }
  } finally {
    if (entry.controller === controller) {
      entry.controller = null;
      entry.pollInFlight = false;
      if (entry.pollSubscriptions.size > 0) schedulePoll(entry);
    }
  }
}

function startPolling(entry: DeveloperToolsStatusEntry): void {
  if (entry.controller?.signal.aborted || entry.timer !== undefined) return;
  void poll(entry);
}

function stopPolling(entry: DeveloperToolsStatusEntry): void {
  if (entry.timer !== undefined) {
    clearTimeout(entry.timer);
    entry.timer = undefined;
  }
  if (entry.controller) entry.controller.abort();
  entry.controller = null;
  entry.pollInFlight = false;
  entry.refreshPending = false;
}

function addPollSubscription(
  entry: DeveloperToolsStatusEntry,
  getInterval: () => number,
): () => void {
  const id = nextSubscriptionId++;
  entry.pollSubscriptions.set(id, getInterval);
  startPolling(entry);
  return () => {
    entry.pollSubscriptions.delete(id);
    if (entry.pollSubscriptions.size === 0) stopPolling(entry);
  };
}

function subscribe(entry: DeveloperToolsStatusEntry, listener: () => void): () => void {
  entry.listeners.add(listener);
  return () => entry.listeners.delete(listener);
}

function refreshEntry(entry: DeveloperToolsStatusEntry): void {
  if (entry.controller?.signal.aborted || entry.pollSubscriptions.size === 0) return;
  if (entry.pollInFlight) {
    entry.refreshPending = true;
    return;
  }
  if (entry.timer !== undefined) {
    clearTimeout(entry.timer);
    entry.timer = undefined;
  }
  void poll(entry);
}

export function refreshDeveloperToolsStatus(input: DeveloperToolsStatusInput): void {
  refreshEntry(getEntry(input));
}

export function markDeveloperToolsStatusUnavailable(input: DeveloperToolsStatusInput): void {
  const entry = entries.get(statusKey(input));
  if (!entry) return;
  entry.snapshot = {
    status: entry.snapshot.status,
    unavailable: true,
  };
  notify(entry);
}

export function adoptDeveloperToolsStatus(
  input: DeveloperToolsStatusInput,
  status: DeveloperToolsStatus,
): void {
  const entry = getEntry(input);
  const capabilities = status.capabilities ?? entry.snapshot.status?.capabilities;
  entry.previewRevision += 1;
  entry.buildRevision += 1;
  entry.snapshot = {
    status: capabilities && !status.capabilities ? { ...status, capabilities } : status,
    unavailable: false,
  };
  notify(entry);
}

/** Adopt an action response for one slot without replacing the other slot. */
export function adoptDeveloperToolsStatusSlot(
  input: DeveloperToolsStatusInput,
  slot: 'preview' | 'build',
  status: DeveloperToolsStatus,
): void {
  const entry = getEntry(input);
  const current = entry.snapshot.status;
  const capabilities = status.capabilities ?? current?.capabilities;
  let next: DeveloperToolsStatus;
  if (!current) {
    next = status;
  } else if (slot === 'preview') {
    next = {
      ...current,
      preview: status.preview,
      ...(status.capabilities ? { capabilities: status.capabilities } : {}),
    };
  } else {
    next = applyBuildSlot({
      ...current,
      ...(status.capabilities ? { capabilities: status.capabilities } : {}),
    }, readBuildSlot(status));
  }
  if (capabilities && !next.capabilities) next = { ...next, capabilities };
  if (slot === 'preview') entry.previewRevision += 1;
  else entry.buildRevision += 1;
  entry.snapshot = {
    status: next,
    unavailable: false,
  };
  notify(entry);
}

export function updateDeveloperToolsStatus(
  input: DeveloperToolsStatusInput,
  update: (status: DeveloperToolsStatus | null) => DeveloperToolsStatus | null,
): void {
  const entry = getEntry(input);
  const next = update(entry.snapshot.status);
  if (!next) return;
  const capabilities = next.capabilities ?? entry.snapshot.status?.capabilities;
  entry.previewRevision += 1;
  entry.buildRevision += 1;
  entry.snapshot = {
    status: capabilities && !next.capabilities ? { ...next, capabilities } : next,
    unavailable: false,
  };
  notify(entry);
}

/** Apply a local update to one status slot and invalidate older in-flight GETs for it. */
export function updateDeveloperToolsStatusSlot(
  input: DeveloperToolsStatusInput,
  slot: 'preview' | 'build',
  update: (status: DeveloperToolsStatus | null) => DeveloperToolsStatus | null,
): void {
  const entry = getEntry(input);
  const next = update(entry.snapshot.status);
  if (!next) return;
  const capabilities = next.capabilities ?? entry.snapshot.status?.capabilities;
  if (slot === 'preview') entry.previewRevision += 1;
  else entry.buildRevision += 1;
  entry.snapshot = {
    status: capabilities && !next.capabilities ? { ...next, capabilities } : next,
    unavailable: false,
  };
  notify(entry);
}

/** Synchronous read of the current cached status, for action bookkeeping. */
export function getDeveloperToolsStatus(
  input: DeveloperToolsStatusInput,
): DeveloperToolsStatus | null {
  return entries.get(statusKey(input))?.snapshot.status ?? null;
}

export function readDeveloperToolsActivity(
  input: DeveloperToolsStatusInput,
): DeveloperToolsActivity | null {
  const key = statusKey(input);
  const activity = activities.get(key);
  if (!activity) return null;
  const stoppedAt = activityStops.get(key);
  if (stoppedAt !== undefined && stoppedAt >= activity.since) return null;
  return activity;
}

export function writeDeveloperToolsActivity(
  input: DeveloperToolsStatusInput,
  activity: DeveloperToolsActivity | null,
): void {
  if (!activity) {
    activities.delete(statusKey(input));
    return;
  }
  activities.set(statusKey(input), activity);
}

/** Forget every client-side activity record, e.g. when the web runtime resets in tests. */
export function resetDeveloperToolsActivities(): void {
  activities.clear();
  activityStops.clear();
}

function abandonDeveloperToolsActivity(
  input: DeveloperToolsStatusInput,
  stoppedAt: number,
): void {
  const key = statusKey(input);
  activityStops.set(key, stoppedAt);
  activities.delete(key);
}

async function requestDeveloperToolsStop(
  input: DeveloperToolsStatusInput,
  status: DeveloperToolsStatus | null,
): Promise<void> {
  const preview = status?.preview;
  const previewRequest = Promise.resolve(requestDeveloperTools(
    input.projectId,
    input.conversationId,
    input.workspaceContext,
    {
      action: 'stop',
      unload: true,
      ...(preview?.attemptId ? { attemptId: preview.attemptId } : {}),
      ...(preview?.instanceId ? { instanceId: preview.instanceId } : {}),
    },
    undefined,
    undefined,
    { keepalive: true },
  )).catch(() => null);
  const buildRequest = Promise.resolve(requestDeveloperTools(
    input.projectId,
    input.conversationId,
    input.workspaceContext,
    {
      action: 'stop-build',
      unload: true,
      ...(status?.build?.id ? { buildId: status.build.id } : {}),
    },
    undefined,
    undefined,
    { keepalive: true },
  )).catch(() => null);
  // Even an inactive cached status can carry an in-flight development Run:
  // send the unload marker so the daemon can cancel the owner when the last
  // turn was preview/build, before that Run has changed a tool receipt.
  const previewResult = await previewRequest;
  if (previewResult?.status) {
    adoptDeveloperToolsStatusSlot(input, 'preview', previewResult.status);
  }
  const buildResult = await buildRequest;
  if (buildResult?.status) {
    adoptDeveloperToolsStatusSlot(input, 'build', buildResult.status);
  }
}

function previewCleanupContextKey(
  workspaceContext: WorkspaceCollabContext | null | undefined,
): string {
  return [
    workspaceContext?.workspaceId,
    workspaceContext?.workspaceMemberId,
    workspaceContext?.workspaceType,
  ].map(identityPart).join('\0');
}

async function requestDevelopmentPreviewTabCleanup(
  entry: DeveloperToolsStatusEntry,
  requestedAt: number,
): Promise<void> {
  try {
    await removeDevelopmentPreviewTab(
      entry.input.projectId,
      entry.input.workspaceContext,
      requestedAt,
    );
  } catch {
    // The local cache and mounted views are already clean. A later successful
    // daemon write can still be fenced by the persisted cleanup timestamp.
  }
}

/**
 * Closing one workspace tab explicitly abandons its task-scoped development
 * work. Match only that task's known conversations; ordinary navigation or
 * tab switching never calls this.
 */
export function stopDeveloperToolsForProject(projectId: string): void {
  const requestedAt = Date.now();
  clearLocalDevelopmentPreviewTabs(projectId, requestedAt);
  const cleanedContexts = new Set<string>();
  for (const entry of entriesByProjectId.get(projectId) ?? []) {
    abandonDeveloperToolsActivity(entry.input, requestedAt);
    void requestDeveloperToolsStop(entry.input, entry.snapshot.status);
    const contextKey = previewCleanupContextKey(entry.input.workspaceContext);
    if (cleanedContexts.has(contextKey)) continue;
    cleanedContexts.add(contextKey);
    void requestDevelopmentPreviewTabCleanup(entry, requestedAt);
  }
}

/**
 * A page that is really going away must tell the daemon to stop the work it
 * still owns there. This sweep is independent of React cleanup, so switching
 * routes or workspace tabs never triggers it.
 */
export function stopDeveloperToolsForUnload(): void {
  const requestedAt = Date.now();
  const cleanedProjects = new Set<string>();
  const cleanedContexts = new Set<string>();
  for (const entry of entries.values()) {
    if (!cleanedProjects.has(entry.input.projectId)) {
      cleanedProjects.add(entry.input.projectId);
      clearLocalDevelopmentPreviewTabs(entry.input.projectId, requestedAt);
    }
    abandonDeveloperToolsActivity(entry.input, requestedAt);
    void requestDeveloperToolsStop(entry.input, entry.snapshot.status);
    const contextKey = `${entry.input.projectId}\0${previewCleanupContextKey(
      entry.input.workspaceContext,
    )}`;
    if (cleanedContexts.has(contextKey)) continue;
    cleanedContexts.add(contextKey);
    void requestDevelopmentPreviewTabCleanup(entry, requestedAt);
  }
}

export function useDeveloperToolsUnload(): void {
  useEffect(() => {
    const onPageHide = (event: PageTransitionEvent) => {
      if (event.persisted) return;
      stopDeveloperToolsForUnload();
    };
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, []);
}

export interface UseDeveloperToolsStatusOptions extends DeveloperToolsStatusInput {
  active: boolean;
  /** Fetch once when idle without keeping a timed subscription alive. */
  initialFetch?: boolean;
  interval: () => number;
}

export function useDeveloperToolsStatus({
  projectId,
  conversationId,
  workspaceContext,
  active,
  initialFetch = false,
  interval,
}: UseDeveloperToolsStatusOptions): DeveloperToolsStatusSnapshot {
  const input = useMemo(() => ({
    projectId,
    conversationId,
    workspaceContext,
  }), [conversationId, projectId, workspaceContext]);
  const entry = useMemo(() => getEntry(input), [input]);
  const getInterval = useRef(interval);
  getInterval.current = interval;
  const initialFetchedEntry = useRef<DeveloperToolsStatusEntry | null>(null);
  if (initialFetchedEntry.current !== entry) initialFetchedEntry.current = null;

  const subscribeEntry = useCallback((listener: () => void) => subscribe(entry, listener), [entry]);
  const snapshot = useSyncExternalStore(
    subscribeEntry,
    () => entry.snapshot,
    () => EMPTY_SNAPSHOT,
  );

  useEffect(() => {
    if (!active) {
      if (!initialFetch || initialFetchedEntry.current) return undefined;
      initialFetchedEntry.current = entry;
      void fetchOnce(entry);
      return () => {
        if (entry.pollSubscriptions.size === 0) stopPolling(entry);
      };
    }
    initialFetchedEntry.current = entry;
    return addPollSubscription(entry, () => getInterval.current());
  }, [active, entry, initialFetch]);

  return snapshot;
}
