import { afterEach, expect, it, vi } from 'vitest';
import { createProjectCoverQueue } from '../../src/artifacts/project-cover-queue.js';

afterEach(() => vi.useRealTimers());

it('coalesces saves and duplicate requests before rendering a cover', async () => {
  vi.useFakeTimers();
  const queue = createProjectCoverQueue();
  const render = vi.fn(async () => 'digest');
  const first = queue('project', 'old', render);
  const latest = queue('project', 'new', render);
  const duplicate = queue('project', 'new', render);
  expect(duplicate).toBe(latest);
  await vi.advanceTimersByTimeAsync(350);
  expect(render).toHaveBeenCalledOnce();
  expect(await Promise.all([first, latest, duplicate])).toEqual(['digest', 'digest', 'digest']);
});

it('discards an in-flight cover when a newer save is waiting', async () => {
  vi.useFakeTimers();
  const queue = createProjectCoverQueue();
  let finish!: () => void;
  const capture = new Promise<void>((resolve) => { finish = resolve; });
  const publishOld = vi.fn();
  const write = vi.fn(async () => 'new digest');
  const old = queue('project', 'old', async (isLatest) => {
    await capture;
    if (isLatest()) publishOld();
    return null;
  });
  await vi.advanceTimersByTimeAsync(350);
  const latest = queue('project', 'new', write);
  await vi.advanceTimersByTimeAsync(350);
  expect(write).not.toHaveBeenCalled();
  finish();
  await vi.advanceTimersByTimeAsync(350);
  expect(write).toHaveBeenCalledOnce();
  expect(publishOld).not.toHaveBeenCalled();
  expect(await Promise.all([old, latest])).toEqual(['new digest', 'new digest']);
});
