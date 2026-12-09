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
      status: result.status,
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
  entry.snapshot = {
    status: capabilities && !status.capabilities ? { ...status, capabilities } : status,
    unavailable: false,
  };
  notify(entry);
}

export interface UseDeveloperToolsStatusOptions extends DeveloperToolsStatusInput {
  active: boolean;
  interval: () => number;
}

export function useDeveloperToolsStatus({
  projectId,
  conversationId,
  workspaceContext,
  active,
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
