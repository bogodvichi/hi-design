import path from 'node:path';

const runnerOperations = new Map<string, Promise<unknown>>();

function runnerOperationKey(runtimeRoot: string): string {
  const resolved = path.resolve(runtimeRoot);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Serialize every daemon-owned mutation of one task runner.
 *
 * Callers that also need the repository object-cache lock must acquire that
 * lock first and this runner lock second. Keeping the order fixed prevents a
 * runner refresh and a page edit from interleaving their reads and writes.
 */
export async function withProjectGitRuntimeRunnerOperation<T>(
  runtimeRoot: string,
  operation: () => Promise<T>,
): Promise<T> {
  const key = runnerOperationKey(runtimeRoot);
  const previous = runnerOperations.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(operation);
  runnerOperations.set(key, next);
  next.catch(() => undefined).finally(() => {
    if (runnerOperations.get(key) === next) runnerOperations.delete(key);
  });
  return await next;
}
