import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import type {
  SourceSyncStatus,
  WorkspaceCollabContext,
} from '@open-design/contracts';

import { requestSourceSyncStatus } from './source-sync';

export interface SourceSyncStatusSnapshot {
  status: SourceSyncStatus | null;
  unavailable: boolean;
}

const EMPTY_SNAPSHOT: SourceSyncStatusSnapshot = Object.freeze({
  status: null,
  unavailable: false,
});

export interface SourceSyncStatusInput {
  projectId: string;
  workspaceContext?: WorkspaceCollabContext | null;
}

interface SourceSyncStatusEntry {
  input: SourceSyncStatusInput;
  snapshot: SourceSyncStatusSnapshot;
  listeners: Set<() => void>;
  pollSubscriptions: Map<number, () => number>;
  controller: AbortController | null;
  timer: ReturnType<typeof setTimeout> | undefined;
  pollInFlight: boolean;
  refreshPending: boolean;
}

const entries = new Map<string, SourceSyncStatusEntry>();
let nextSubscriptionId = 1;

function identityPart(value: string | undefined): string {
  return String(value ?? '').trim();
}

function statusKey(input: SourceSyncStatusInput): string {
  return [
    input.projectId,
    input.workspaceContext?.workspaceId,
    input.workspaceContext?.workspaceMemberId,
    input.workspaceContext?.workspaceType,
  ].map(identityPart).join('\0');
}

function getEntry(input: SourceSyncStatusInput): SourceSyncStatusEntry {
  const key = statusKey(input);
  const existing = entries.get(key);
  if (existing) {
    existing.input = input;
    return existing;
  }
  const entry: SourceSyncStatusEntry = {
    input,
    snapshot: EMPTY_SNAPSHOT,
    listeners: new Set(),
    pollSubscriptions: new Map(),
    controller: null,
    timer: undefined,
    pollInFlight: false,
    refreshPending: false,
  };
  entries.set(key, entry);
  return entry;
}

function notify(entry: SourceSyncStatusEntry): void {
  for (const listener of entry.listeners) listener();
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function schedulePoll(entry: SourceSyncStatusEntry): void {
  if (entry.controller?.signal.aborted || entry.pollSubscriptions.size === 0) return;
  const intervals = [...entry.pollSubscriptions.values()]
    .map(getInterval => getInterval())
    .filter(interval => Number.isFinite(interval) && interval >= 0);
  const interval = intervals.length > 0 ? Math.min(...intervals) : 10_000;
  entry.timer = setTimeout(() => void poll(entry), interval);
}

async function poll(entry: SourceSyncStatusEntry): Promise<void> {
  if (entry.pollInFlight || entry.controller?.signal.aborted) return;
  if (entry.pollSubscriptions.size === 0) return;

  entry.pollInFlight = true;
  entry.refreshPending = false;
  const controller = new AbortController();
  entry.controller = controller;
  try {
    const result = await requestSourceSyncStatus(
      entry.input.projectId,
      entry.input.workspaceContext,
      controller.signal,
    );
    if (controller.signal.aborted || entry.controller !== controller) return;
    entry.snapshot = { status: result.status, unavailable: false };
    notify(entry);
  } catch (error) {
    if (controller.signal.aborted || entry.controller !== controller) return;
    if (!isAbortError(error)) {
      // A transient request failure must not erase the last daemon truth.
      entry.snapshot = { status: entry.snapshot.status, unavailable: true };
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

function startPolling(entry: SourceSyncStatusEntry): void {
  if (entry.controller?.signal.aborted || entry.timer !== undefined) return;
  void poll(entry);
}

function stopPolling(entry: SourceSyncStatusEntry): void {
  if (entry.timer !== undefined) {
    clearTimeout(entry.timer);
    entry.timer = undefined;
  }
  if (entry.controller) entry.controller.abort();
  entry.controller = null;
  entry.pollInFlight = false;
  entry.refreshPending = false;
}

function addPollSubscription(entry: SourceSyncStatusEntry, getInterval: () => number): () => void {
  const id = nextSubscriptionId++;
  entry.pollSubscriptions.set(id, getInterval);
  startPolling(entry);
  return () => {
    entry.pollSubscriptions.delete(id);
    if (entry.pollSubscriptions.size === 0) stopPolling(entry);
  };
}

function subscribe(entry: SourceSyncStatusEntry, listener: () => void): () => void {
  entry.listeners.add(listener);
  return () => entry.listeners.delete(listener);
}

export function refreshSourceSyncStatus(input: SourceSyncStatusInput): void {
  const entry = getEntry(input);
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

/** Adopt a status a mutating request already returned, without another poll. */
export function adoptSourceSyncStatus(input: SourceSyncStatusInput, status: SourceSyncStatus): void {
  const entry = getEntry(input);
  entry.snapshot = { status, unavailable: false };
  notify(entry);
}

export interface UseSourceSyncStatusOptions extends SourceSyncStatusInput {
  active: boolean;
  interval: () => number;
}

export function useSourceSyncStatus({
  projectId,
  workspaceContext,
  active,
  interval,
}: UseSourceSyncStatusOptions): SourceSyncStatusSnapshot {
  const input = useMemo(() => ({ projectId, workspaceContext }), [projectId, workspaceContext]);
  const entry = useMemo(() => getEntry(input), [input]);
  const getInterval = useRef(interval);
  getInterval.current = interval;

  const subscribeEntry = useCallback((listener: () => void) => subscribe(entry, listener), [entry]);
  const snapshot = useSyncExternalStore(
    subscribeEntry,
    () => entry.snapshot,
    () => EMPTY_SNAPSHOT,
  );

  useEffect(() => {
    if (!active) return undefined;
    return addPollSubscription(entry, () => getInterval.current());
  }, [active, entry]);

  return snapshot;
}
