import { useEffect, useState } from 'react';
import type { ProjectDefaultGitBranch, ProjectGitConnectionResponse, WorkspaceCollabContext } from '@open-design/contracts';
import { workspaceIdentityCacheKey } from '../../collab/workspace-identity';
import { useStableHandler } from '../../lib/use-stable-handler';
import { checkProjectGitConnection } from '../../state/project-git';

const messages = {
  unavailable: 'workspace.gitUnavailable',
  network: 'workspace.gitNetwork',
  authentication: 'workspace.gitAuthentication',
} as const;
const networkRetryDelays = [15_000, 60_000];

export function useGitConnection(
  projectId: string,
  branch: ProjectDefaultGitBranch | null | undefined,
  context: WorkspaceCollabContext | null | undefined,
) {
  const identity = branch
    ? JSON.stringify([projectId, workspaceIdentityCacheKey(context), branch.repositoryUrl, branch.branch])
    : null;
  const [failure, setFailure] = useState<{
    identity: string;
    status: Exclude<ProjectGitConnectionResponse['status'], 'connected'>;
    dismissed: boolean;
  } | null>(null);
  const [checking, setChecking] = useState(false);
  const [retry, setRetry] = useState(0);
  const check = useStableHandler((signal: AbortSignal) => checkProjectGitConnection(projectId, context, signal));

  // Files and preview refreshes never initiate a remote request.
  useEffect(() => {
    if (!identity) {
      setFailure(null);
      return;
    }
    const controller = new AbortController();
    let timer: number | undefined;
    let attempts = 0;
    async function probe() {
      setChecking(true);
      const status = await check(controller.signal).catch(() => null);
      if (controller.signal.aborted) return;
      setChecking(false);
      if (!status) return;
      if (status === 'connected') {
        setFailure(null);
        return;
      }
      setFailure(previous => ({
        identity: identity!,
        status,
        dismissed: previous?.identity === identity && previous.status === status && previous.dismissed,
      }));
      const delay = networkRetryDelays[attempts++];
      if (status === 'network' && delay !== undefined) timer = window.setTimeout(probe, delay);
    }
    // Skip mounts discarded during the same render (including Strict Mode replay).
    queueMicrotask(() => {
      if (!controller.signal.aborted) void probe();
    });
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [identity, retry, check]);

  const current = failure?.identity === identity ? failure : null;
  return {
    message: current ? messages[current.status] : null,
    dismissed: current?.dismissed,
    checking,
    reconnect: () => setRetry(value => value + 1),
    setDismissed: (dismissed: boolean) => setFailure(prev => prev && { ...prev, dismissed }),
  };
}
