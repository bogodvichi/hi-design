import { randomUUID } from 'node:crypto';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import type { TaskFileDeleteApproval, TaskFileDeleteOutcome } from '@open-design/contracts';
import { prepareTaskProcessDirectory, taskProcessRelativeRoot, taskProcessRoot } from '../runtimes/task-process-context.js';

export interface TaskFileActionScope {
  cwd: string;
  /** Present when process storage is intentionally outside the working directory. */
  processRoot?: string;
  /** Present when the task runs against a Git repository runtime checkout. */
  runtimeRoot?: string;
  projectId: string;
  conversationId: string;
  actorIdentity: string | null;
  isActive(): boolean;
  onApprovalWait?(expiresAt: number | null): void;
}

const APPROVAL_TTL_MS = 90_000;
interface PendingDelete {
  scope: TaskFileActionScope;
  approval: TaskFileDeleteApproval;
  finish(outcome: TaskFileDeleteOutcome): void;
  commit(): void;
  fingerprint: string;
  deciding: boolean;
}

function validateTaskDeleteFile(input: unknown): string {
  if (typeof input !== 'string' || input.length > 1024) throw new Error('Expected a task-relative file');
  const file = input.replaceAll('\\', '/');
  const segments = file.split('/');
  if (segments.some(segment => !segment || /^[ .]+$|[\x00-\x1f:*?"<>|]|[ .]$/u.test(segment)
    || /^\.(?:git|od(?:[-.]|$)|live-artifacts$|file-versions$)/i.test(segment))) {
    throw new Error('Expected a normal task file, outside platform directories');
  }
  return file;
}

async function fingerprintFile(scope: TaskFileActionScope, file: string): Promise<string> {
  const root = await realpath(scope.cwd);
  const target = path.join(root, file);
  if (await realpath(target) !== target) throw new Error('File aliases are not eligible for approval');
  const stat = await lstat(target, { bigint: true });
  if (!stat.isFile()) throw new Error('Only an individual regular file can be deleted');
  return [root, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('\0');
}

export function createTaskFileActions() {
  const pending = new Map<string, PendingDelete>();
  const scratch = new WeakMap<TaskFileActionScope, Map<string, string>>();
  return {
    async allocateScratch(scope: TaskFileActionScope, runId: string) {
      let allocations = scratch.get(scope);
      if (!allocations) {
        allocations = new Map();
        scratch.set(scope, allocations);
      }
      if (!scope.isActive() || allocations.size >= 32) throw new Error('Scratch allocation is unavailable');
      const root = await prepareTaskProcessDirectory(scope.cwd, runId, scope.processRoot);
      if (!scope.isActive() || allocations.size >= 32) throw new Error('Scratch allocation is unavailable');
      const directory = await mkdtemp(path.join(root, 'scratch-'));
      const id = path.basename(directory);
      const stat = await lstat(directory, { bigint: true });
      allocations.set(id, [stat.dev, stat.ino].join(':'));
      // The process root is not necessarily below the run's working directory,
      // so callers receive the absolute location.
      return { id, directory };
    },
    async releaseScratch(scope: TaskFileActionScope, runId: string, id: string) {
      const allocations = scratch.get(scope);
      const identity = allocations?.get(id);
      if (!identity || !/^scratch-[A-Za-z0-9]+$/.test(id)) throw new Error('Unknown scratch allocation');
      const root = path.join(
        await realpath(scope.processRoot ?? taskProcessRoot(await realpath(scope.cwd))),
        taskProcessRelativeRoot(runId),
      );
      const target = path.join(root, id);
      if (await realpath(root) !== root) throw new Error('Scratch parent has changed');
      const stat = await lstat(target, { bigint: true });
      if (!stat.isDirectory() || [stat.dev, stat.ino].join(':') !== identity
        || await realpath(target) !== target || !scope.isActive()) {
        throw new Error('Scratch directory has changed or the task Run ended');
      }
      allocations!.delete(id);
      try {
        await rm(target, { recursive: true });
      } catch (error) {
        allocations!.set(id, identity);
        throw error;
      }
      return { released: true } as const;
    },
    async requestDelete(scope: TaskFileActionScope, input: unknown, signal: AbortSignal) {
      const file = validateTaskDeleteFile(input);
      const fingerprint = await fingerprintFile(scope, file);
      if (!scope.isActive() || signal.aborted) return 'ended' as const;
      if ([...pending.values()].some(item => item.scope === scope)) throw new Error('A file deletion is already pending for this Run');
      const approval = { id: randomUUID(), file, expiresAt: Date.now() + APPROVAL_TTL_MS };
      return new Promise<TaskFileDeleteOutcome>(resolve => {
        const onClose = () => finish('ended');
        const timer = setTimeout(() => finish('expired'), APPROVAL_TTL_MS);
        timer.unref();
        const commit = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', onClose);
        };
        const finish = (outcome: TaskFileDeleteOutcome) => {
          if (!pending.delete(approval.id)) return;
          commit();
          scope.onApprovalWait?.(null);
          resolve(outcome);
        };
        signal.addEventListener('abort', onClose, { once: true });
        pending.set(approval.id, { scope, approval, finish, commit, fingerprint, deciding: false });
        scope.onApprovalWait?.(approval.expiresAt);
      });
    },
    list(projectId: string, conversationId: string, actorIdentity: string | null) {
      return [...pending.values()].filter(item => item.scope.projectId === projectId
        && item.scope.conversationId === conversationId && item.scope.actorIdentity === actorIdentity
        && item.scope.isActive() && !item.deciding).map(item => item.approval);
    },
    async decide(projectId: string, conversationId: string, actorIdentity: string | null, id: string,
      decision: 'approve' | 'deny', deleteFile: (scope: TaskFileActionScope, file: string) => Promise<void>) {
      const item = pending.get(id);
      if (!item || item.scope.projectId !== projectId || item.scope.conversationId !== conversationId
        || item.scope.actorIdentity !== actorIdentity || item.deciding) return null;
      item.deciding = true;
      const { scope, approval } = item;
      let outcome: TaskFileDeleteOutcome = 'denied';
      if (decision === 'approve') {
        const fingerprint = await fingerprintFile(scope, approval.file).catch(() => null);
        if (!scope.isActive() || pending.get(id) !== item) outcome = 'ended';
        else if (Date.now() >= approval.expiresAt) outcome = 'expired';
        else if (fingerprint !== item.fingerprint) outcome = 'changed';
        else {
          item.commit();
          try {
            await deleteFile(scope, approval.file);
            outcome = 'deleted';
          } catch {
            outcome = 'failed';
          }
        }
      }
      item.finish(outcome);
      return outcome;
    },
  };
}
