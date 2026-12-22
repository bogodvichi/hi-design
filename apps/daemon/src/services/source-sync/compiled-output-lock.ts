import path from 'node:path';

/**
 * One process-wide async mutex per task root.
 *
 * A manual edit of `preview-dist` and a `build-complete` that mirrors the
 * runner's output tree into the task directory both replace the same bytes.
 * Serializing them is what keeps a slow compile from silently discarding an
 * edit the user made while it ran.
 *
 * Never nest: the operations that take this lock already call into each other.
 */
const locks = new Map<string, Promise<unknown>>();

function lockKey(taskRoot: string): string {
  const resolved = path.resolve(taskRoot);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function withCompiledOutputLock<T>(taskRoot: string, operation: () => Promise<T>): Promise<T> {
  const key = lockKey(taskRoot);
  const previous = locks.get(key) ?? Promise.resolve();
  // `operation` runs for both settlements so one failed holder never stalls
  // the queue behind it.
  const work = previous.then(operation, operation);
  locks.set(key, work);
  return work.finally(() => {
    // Only the tail of the queue may clear the entry; a successor already
    // replaced it and owns the cleanup.
    if (locks.get(key) === work) locks.delete(key);
  });
}

