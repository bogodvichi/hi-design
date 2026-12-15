import { expect, it, vi } from 'vitest';
import { runLoggedWithBuildKeepAlive } from '../../src/routes/developer-tools.js';

it('keeps the Run watchdog refreshed during a build command', async () => {
  const noteRunActivity = vi.fn();
  const result = await runLoggedWithBuildKeepAlive({
    runId: 'run',
    buildId: 'build',
    noteRunActivity,
    intervalMs: 20,
    operation: () => new Promise(resolve => setTimeout(() => resolve('done'), 60)),
  });

  expect(result).toBe('done');
  expect(noteRunActivity.mock.calls.length).toBeGreaterThanOrEqual(1);
  expect(noteRunActivity).toHaveBeenLastCalledWith('run');
});

it('does not refresh the watchdog for a command without a build receipt', async () => {
  const noteRunActivity = vi.fn();
  await runLoggedWithBuildKeepAlive({
    runId: 'run',
    noteRunActivity,
    intervalMs: 20,
    operation: () => new Promise(resolve => setTimeout(() => resolve('done'), 60)),
  });

  expect(noteRunActivity).not.toHaveBeenCalled();
});
