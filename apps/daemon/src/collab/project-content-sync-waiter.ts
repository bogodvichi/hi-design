export interface ProjectContentSyncScope {
  workspaceId: string;
  resourceTeamId: string;
  viewerMemberId: string;
  ownerMemberId: string;
}

export interface ProjectContentSyncWaiterDeps {
  waitForInFlightContentPull?: (projectId: string) => Promise<void>;
  readScope?: (projectId: string) => Promise<ProjectContentSyncScope | null>;
  readContentTransferState?: (
    projectId: string,
    scope: ProjectContentSyncScope,
  ) => { status: 'downloading' | 'idle' } | null;
  readPublishedVersion?: (
    projectId: string,
    scope: ProjectContentSyncScope,
  ) => Promise<number | null>;
  readMaterializedVersion?: (
    projectId: string,
    scope: ProjectContentSyncScope,
  ) => number | null;
  timeoutMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, ms);
  timer.unref?.();
});

/** Resolve true when there is no positive evidence of an unfinished sync. */
export async function waitForProjectContentSync(
  projectId: string,
  deps: ProjectContentSyncWaiterDeps,
): Promise<boolean> {
  const timeoutMs = deps.timeoutMs ?? 10_000;
  const pollIntervalMs = deps.pollIntervalMs ?? 100;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  const deadline = now() + timeoutMs;

  /** Race a step against the deadline; a hung dependency must not stall covers. */
  const withDeadline = async <T>(step: Promise<T>): Promise<T | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        step,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), Math.max(0, deadline - now()));
          timer.unref?.();
        }),
      ]);
    } finally { clearTimeout(timer); }
  };

  while (true) {
    try {
      const settled = await withDeadline(
        Promise.resolve(deps.waitForInFlightContentPull?.(projectId) ?? undefined),
      );
      if (settled === null) return false;
    } catch {
      return false;
    }

    // If no exact mirror scope is known, the waiter can only settle the
    // daemon-local pull tail. A managed local project falls through here.
    const scope = await deps.readScope?.(projectId) ?? null;
    if (!scope) return true;
    const transferState = deps.readContentTransferState?.(projectId, scope) ??
      null;
    if (transferState?.status === 'downloading') {
      if (now() >= deadline) return false;
      await sleep(pollIntervalMs);
      continue;
    }

    const [publishedVersion, materializedVersion] = await Promise.all([
      (async () => {
        try {
          return await withDeadline(
            Promise.resolve(deps.readPublishedVersion?.(projectId, scope) ?? null),
          );
        } catch { return null; }
      })(),
      Promise.resolve(deps.readMaterializedVersion?.(projectId, scope) ?? null),
    ]);
    if (
      publishedVersion != null
      && materializedVersion != null
      && publishedVersion !== materializedVersion
    ) {
      if (now() >= deadline) return false;
      await sleep(pollIntervalMs);
      continue;
    }
    return true;
  }
}
