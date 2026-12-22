import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { withCompiledOutputLock } from '../../../src/services/source-sync/compiled-output-lock.js';

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(settle => { resolve = settle; });
  return { promise, resolve };
}

describe('withCompiledOutputLock', () => {
  it('serializes operations on the same task root', async () => {
    const root = path.join('C:', 'tasks', 'lock-serial');
    const order: string[] = [];
    const gate = deferred<void>();

    const first = withCompiledOutputLock(root, async () => {
      order.push('first:start');
      await gate.promise;
      order.push('first:end');
    });
    const second = withCompiledOutputLock(root, async () => {
      order.push('second:start');
    });

    await Promise.resolve();
    expect(order).toEqual(['first:start']);
    gate.resolve();
    await Promise.all([first, second]);
    expect(order).toEqual(['first:start', 'first:end', 'second:start']);
  });

  it('lets different task roots overlap', async () => {
    const gate = deferred<void>();
    const order: string[] = [];
    const first = withCompiledOutputLock(path.join('C:', 'tasks', 'lock-a'), async () => {
      await gate.promise;
      order.push('a');
    });
    const second = withCompiledOutputLock(path.join('C:', 'tasks', 'lock-b'), async () => {
      order.push('b');
    });
    await second;
    expect(order).toEqual(['b']);
    gate.resolve();
    await first;
  });

  it('keeps the queue moving after a failed holder', async () => {
    const root = path.join('C:', 'tasks', 'lock-failure');
    const failed = withCompiledOutputLock(root, async () => {
      throw new Error('write failed');
    });
    await expect(failed).rejects.toThrow('write failed');
    await expect(withCompiledOutputLock(root, async () => 'next')).resolves.toBe('next');
  });

  it('treats a Windows path that differs only in case as the same root', async () => {
    const order: string[] = [];
    const gate = deferred<void>();
    const first = withCompiledOutputLock(path.join('C:', 'Tasks', 'LockCase'), async () => {
      await gate.promise;
      order.push('first');
    });
    const second = withCompiledOutputLock(path.join('C:', 'tasks', 'lockcase'), async () => {
      order.push('second');
    });
    await Promise.resolve();
    if (process.platform === 'win32') expect(order).toEqual([]);
    gate.resolve();
    await Promise.all([first, second]);
    if (process.platform === 'win32') expect(order).toEqual(['first', 'second']);
  });
});
