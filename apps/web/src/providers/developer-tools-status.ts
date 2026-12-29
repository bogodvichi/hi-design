import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import type {
  DeveloperToolsStatus,
  WorkspaceCollabContext,
} from '@open-design/contracts';

import { requestDeveloperTools } from './developer-tools';

export interface DeveloperToolsStatusSnapshot {
  status: DeveloperToolsStatus | null;
  unavailable: boolean;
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
