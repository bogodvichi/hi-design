import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

type StoredVersions = Record<string, string>;
interface PendingVersion {
  value: string | null;
  waiters: Array<{
    resolve: () => void;
    reject: (error: unknown) => void;
  }>;
}

export interface TeamResourceVersionStore {
  get(workspaceId: string, kind: string, resourceId: string): string | null;
  set(
    workspaceId: string,
    kind: string,
    resourceId: string,
    versionId: string,
  ): Promise<void>;
  delete(workspaceId: string, kind: string, resourceId: string): Promise<void>;
}

function versionKey(workspaceId: string, kind: string, resourceId: string) {
  return JSON.stringify([workspaceId, kind, resourceId]);
}

function versionsEqual(left: StoredVersions, right: StoredVersions) {
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every((key) => left[key] === right[key]);
}

function isWindowsReplaceError(error: unknown) {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'EPERM' || code === 'EEXIST';
}

async function replaceFile(tempPath: string, filePath: string): Promise<void> {
  try {
    await fs.promises.rename(tempPath, filePath);
  } catch (error) {
    if (!isWindowsReplaceError(error)) throw error;
    // Windows can reject rename when the target already exists or is briefly
    // held by another process. Copying over it keeps the contents durable.
    await fs.promises.copyFile(tempPath, filePath);
  }
}

export function createTeamResourceVersionStore(
  runtimeDataDir: string,
): TeamResourceVersionStore {
  const filePath = path.join(runtimeDataDir, 'team-resource-versions.json');
  let versions: StoredVersions = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      versions = Object.fromEntries(
        Object.entries(parsed).filter(
          (entry): entry is [string, string] =>
            typeof entry[1] === 'string' && entry[1].length > 0,
        ),
      );
    }
  } catch {
    versions = {};
  }

  let pendingVersions = new Map<string, PendingVersion>();
  let drainScheduled = false;

  async function drainPendingVersions(): Promise<void> {
    try {
      while (pendingVersions.size > 0) {
        const batchVersions = pendingVersions;
        pendingVersions = new Map();
        const batchWaiters = Array.from(batchVersions.values()).flatMap(
          (pending) => pending.waiters,
        );
        try {
          // Build from the last successfully COMMITTED snapshot inside the
          // single writer. Every cursor that arrived before this batch began
          // shares one full-file atomic replace instead of queueing another
          // rewrite of the same JSON document.
          const next = { ...versions };
          for (const [key, pending] of batchVersions) {
            if (pending.value === null) delete next[key];
            else next[key] = pending.value;
          }

          if (!versionsEqual(versions, next)) {
            await fs.promises.mkdir(runtimeDataDir, { recursive: true });
            const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
            try {
              await fs.promises.writeFile(
                tempPath,
                `${JSON.stringify(next, null, 2)}\n`,
                { encoding: 'utf8', mode: 0o600 },
              );
              await replaceFile(tempPath, filePath);
            } finally {
              await fs.promises
                .rm(tempPath, { force: true })
                .catch(() => undefined);
            }
          }
          // Publish to readers only after the atomic rename committed.
          versions = next;
          for (const waiter of batchWaiters) waiter.resolve();
        } catch (error) {
          for (const waiter of batchWaiters) waiter.reject(error);
        }
      }
    } finally {
      drainScheduled = false;
      // No await occurs between the loop's final emptiness check and this
      // branch, but keep the reschedule guard explicit for future changes.
      if (pendingVersions.size > 0) scheduleDrain();
    }
  }

  function queueVersion(key: string, value: string | null): Promise<void> {
    const pending = pendingVersions.get(key);
    const currentValue = pending ? pending.value : (versions[key] ?? null);
    if (currentValue === value) {
      if (!pending) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        pending.waiters.push({ resolve, reject });
      });
    }

    if (pending) {
      pending.value = value;
      return new Promise<void>((resolve, reject) => {
        pending.waiters.push({ resolve, reject });
      });
    }

    const nextPending: PendingVersion = {
      value,
      waiters: [],
    };
    const committed = new Promise<void>((resolve, reject) => {
      nextPending.waiters.push({ resolve, reject });
    });
    pendingVersions.set(key, nextPending);
    scheduleDrain();
    return committed;
  }

  function scheduleDrain(): void {
    if (drainScheduled) return;
    drainScheduled = true;
    // One microtask of coalescing collects independent pulls that complete in
    // the same event-loop turn without adding wall-clock delay.
    void Promise.resolve().then(drainPendingVersions);
  }

  return {
    get(workspaceId, kind, resourceId) {
      return versions[versionKey(workspaceId, kind, resourceId)] ?? null;
    },
    delete(workspaceId, kind, resourceId) {
      const key = versionKey(workspaceId, kind, resourceId);
      return queueVersion(key, null);
    },
    set(workspaceId, kind, resourceId, versionId) {
      const key = versionKey(workspaceId, kind, resourceId);
      return queueVersion(key, versionId);
    },
  };
}
