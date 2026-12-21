import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { withProjectGitRuntimeRunnerOperation } from '../../src/services/project-git-runtime-operation.js';

function deferred(): { resolve: () => void; promise: Promise<void> } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

describe('project Git runtime runner operations', () => {
  it('serializes mutations for the same runner', async () => {
    const runtimeRoot = path.join(path.sep, 'runner', 'same');
    const gate = deferred();
    const events: string[] = [];

    const first = withProjectGitRuntimeRunnerOperation(runtimeRoot, async () => {
      events.push('first:start');
      await gate.promise;
      events.push('first:end');
    });
    const second = withProjectGitRuntimeRunnerOperation(runtimeRoot, async () => {
      events.push('second:start');
      events.push('second:end');
    });

    await new Promise<void>(resolve => setImmediate(resolve));
    expect(events).toEqual(['first:start']);
    gate.resolve();
    await Promise.all([first, second]);
    expect(events).toEqual([
      'first:start',
      'first:end',
      'second:start',
      'second:end',
    ]);
  });

  it('continues the queue after an operation fails', async () => {
    const runtimeRoot = path.join(path.sep, 'runner', 'failure');
    const events: string[] = [];

    const first = withProjectGitRuntimeRunnerOperation(runtimeRoot, async () => {
      events.push('first');
      throw new Error('runner mutation failed');
    });
    const second = withProjectGitRuntimeRunnerOperation(runtimeRoot, async () => {
      events.push('second');
      return 'continued';
    });

    await expect(first).rejects.toThrow('runner mutation failed');
    await expect(second).resolves.toBe('continued');
    expect(events).toEqual(['first', 'second']);
  });

  it('does not serialize different runners', async () => {
    const firstGate = deferred();
    const events: string[] = [];

    const first = withProjectGitRuntimeRunnerOperation(
      path.join(path.sep, 'runner', 'one'),
      async () => {
        events.push('one:start');
        await firstGate.promise;
        events.push('one:end');
      },
    );
    const second = withProjectGitRuntimeRunnerOperation(
      path.join(path.sep, 'runner', 'two'),
      async () => {
        events.push('two:start');
        events.push('two:end');
      },
    );

    await second;
    expect(events).toEqual(['one:start', 'two:start', 'two:end']);
    firstGate.resolve();
    await first;
  });
});
