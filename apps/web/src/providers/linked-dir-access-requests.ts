import { useCallback, useEffect, useRef, useState } from 'react';
import { LINKED_DIR_ACCESS_EVENTS } from '@open-design/contracts';
import type {
  LinkedDirAccessDecision,
  LinkedDirAccessRequest,
  LinkedDirAccessRequestsResponse,
  Project,
  WorkspaceCollabContext,
} from '@open-design/contracts';
import {
  fetchLinkedDirAccessRequests,
  resolveLinkedDirAccessRequest,
} from './registry';
import { useProjectFileEvents, type ProjectEvent } from './project-events';

const NO_DECISIONS: LinkedDirAccessDecision[] = [];

// Write access to a linked directory is the user's decision, pressed as a
// button in the chat. An agent (or the `od` CLI) can only park a request; this
// hook owns the pending list the chat renders and the two answers the user can
// give.
//
// The list is read on mount, re-read on every `linked-dir-access-request*`
// signal from the project event stream, and re-read once more when the stream
// (re)connects — so a request that appeared while the stream was down is never
// missed. There is deliberately no polling: a confirmation is a prompt, not a
// background job.

export interface LinkedDirAccessRequestsState {
  requests: LinkedDirAccessRequest[];
  decisions: LinkedDirAccessDecision[];
  /** Request id currently being answered, or null. */
  busyId: string | null;
  /** The last answer did not land; the user can try again. */
  failed: boolean;
  approve: (requestId: string) => void;
  deny: (requestId: string) => void;
}

export interface UseLinkedDirAccessRequestsOptions {
  enabled?: boolean;
  /** Called after the daemon records the user's decision. */
  onResolved?: (project: Project, request: LinkedDirAccessDecision) => void;
}

export function useLinkedDirAccessRequests(
  projectId: string | null | undefined,
  workspaceContext?: WorkspaceCollabContext | null,
  options: UseLinkedDirAccessRequestsOptions = {},
): LinkedDirAccessRequestsState {
  const enabled = options.enabled !== false
    && typeof projectId === 'string'
    && projectId.length > 0;
  const [access, setAccess] = useState<LinkedDirAccessRequestsResponse>({ requests: [] });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  // Refs keep a fresh object identity from re-fetching the list or tearing
  // down the event stream on every render.
  const contextRef = useRef(workspaceContext);
  useEffect(() => {
    contextRef.current = workspaceContext;
  });
  const onResolvedRef = useRef(options.onResolved);
  useEffect(() => {
    onResolvedRef.current = options.onResolved;
  });

  // A slower response must never overwrite a newer read.
  const refreshSeq = useRef(0);
  const refresh = useCallback(async () => {
    if (!projectId) return;
    const seq = ++refreshSeq.current;
    try {
      const result = await fetchLinkedDirAccessRequests(projectId, contextRef.current);
      if (seq === refreshSeq.current) setAccess(result);
    } catch {
      // Keep the current cards. The next signal, or the stream reconnecting,
      // reads the list again.
    }
  }, [projectId]);

  useEffect(() => {
    setAccess({ requests: [] });
    setFailed(false);
    if (!enabled) return;
    void refresh();
  }, [enabled, refresh]);

  useProjectFileEvents(
    projectId,
    enabled,
    (event: ProjectEvent) => {
      if ((LINKED_DIR_ACCESS_EVENTS as readonly string[]).includes(event.type)) {
        void refresh();
      }
    },
    // A request can appear while the stream is down; the daemon's `ready`
    // handshake closes that gap by re-reading once on (re)connect.
    { onReady: () => { void refresh(); } },
    workspaceContext,
  );

  const decide = useCallback(async (requestId: string, approve: boolean) => {
    if (!projectId) return;
    setBusyId(requestId);
    setFailed(false);
    try {
      const { project, request } = await resolveLinkedDirAccessRequest(
        projectId,
        requestId,
        approve,
        contextRef.current,
      );
      setAccess((current) => ({
        requests: current.requests.filter((item) => item.requestId !== requestId),
        decisions: [
          ...(current.decisions ?? []).filter((item) => item.requestId !== requestId),
          request,
        ],
      }));
      onResolvedRef.current?.(project, request);
      void refresh();
    } catch {
      // The answer may not have landed (already answered in another tab, the
      // folder went away, the request expired). Re-read instead of guessing.
      setFailed(true);
      void refresh();
    } finally {
      setBusyId(null);
    }
  }, [projectId, refresh]);

  return {
    requests: access.requests,
    decisions: access.decisions ?? NO_DECISIONS,
    busyId,
    failed,
    approve: (requestId: string) => { void decide(requestId, true); },
    deny: (requestId: string) => { void decide(requestId, false); },
  };
}
