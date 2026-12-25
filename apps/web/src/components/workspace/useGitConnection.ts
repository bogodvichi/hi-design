import { useEffect, useRef, useState } from 'react';
import type { ProjectDefaultGitBranch, ProjectGitConnectionResponse, WorkspaceCollabContext } from '@open-design/contracts';
import { workspaceIdentityCacheKey } from '../../collab/workspace-identity';
import { useStableHandler } from '../../lib/use-stable-handler';
import { checkProjectGitConnection } from '../../state/project-git';

const messages = {
  connecting: 'workspace.gitConnecting',
  connected: 'workspace.gitConnected',
  unknown: 'workspace.gitCheckFailed',
  unavailable: 'workspace.gitUnavailable',
  network: 'workspace.gitNetwork',
  authentication: 'workspace.gitAuthentication',
} as const;
const networkRetryDelays = [15_000, 60_000];
const minimumConnectingMs = 350;
const successNoticeMs = 2_500;

export function useGitConnection(
  projectId: string,
  branch: ProjectDefaultGitBranch | null | undefined,
  context: WorkspaceCollabContext | null | undefined,
) {
  const identity = branch
    ? JSON.stringify([projectId, workspaceIdentityCacheKey(context), branch.repositoryUrl, branch.branch])
    : null;
  const [notice, setNotice] = useState<{
    identity: string;
    status: ProjectGitConnectionResponse['status'] | 'connecting' | 'unknown';
    failed?: boolean;
    dismissed: boolean;
  } | null>(null);
  const [checking, setChecking] = useState(false);
  const retry = useRef<() => void>();
  const check = useStableHandler((signal: AbortSignal) => checkProjectGitConnection(projectId, context, signal));

  // Files and preview refreshes never initiate a remote request.
  useEffect(() => {
    if (!identity) {
      setNotice(null);
      return;
    }
    const controller = new AbortController();
    let timer: number | undefined;
    let attempts = 0;
    const probe = async (manual = false) => {
      setChecking(true);
      const result = check(controller.signal).catch(() => null);
      if (manual) {
        setNotice({ identity, status: 'connecting', dismissed: false });
        // Keep even an immediate repeat failure visibly distinct from the previous one.
        await new Promise<void>(resolve => { timer = window.setTimeout(resolve, minimumConnectingMs); });
      }
      const status = await result;
      if (controller.signal.aborted) return;
      setChecking(false);
      if (!status && !manual) return;
      if (status === 'connected') {
        setNotice(manual ? { identity, status, dismissed: false } : null);
        if (manual) timer = window.setTimeout(() => setNotice(null), successNoticeMs);
        return;
      }
      setNotice(previous => {
        if (!manual && previous?.identity === identity && previous.status === status) return previous;
        return { identity, status: status ?? 'unknown', failed: manual, dismissed: false };
      });
      const delay = networkRetryDelays[attempts++];
      if (status === 'network' && delay !== undefined) timer = window.setTimeout(probe, delay);
    };
    retry.current = () => {
      window.clearTimeout(timer);
      attempts = 0;
      void probe(true);
    };
    // Skip mounts discarded during the same render (including Strict Mode replay).
    queueMicrotask(() => {
      if (!controller.signal.aborted) void probe();
    });
    return () => {
      retry.current = undefined;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [identity, check]);

  const current = notice?.identity === identity ? notice : null;
  const state = !current ? null : current.status === 'connecting' || current.status === 'connected'
    ? current.status
    : current.failed ? 'failed' : 'warning';
  return {
    state,
    message: current ? messages[current.status] : null,
    dismissed: current?.dismissed,
    checking,
    reconnect: () => retry.current?.(),
    setDismissed: (dismissed: boolean) => setNotice(prev =>
      prev && prev.status !== 'connected' ? { ...prev, dismissed } : null),
  };
}
