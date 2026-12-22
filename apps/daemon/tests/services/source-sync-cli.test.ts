import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

import { runSourceSyncCli } from '../../src/services/source-sync-cli.js';

const resolveBase = async () => 'http://127.0.0.1:1234';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
});

const status = {
  supported: true,
  state: 'pending',
  file: 'preview-dist/index.html',
  pendingEdits: 1,
  awaitingCompile: false,
  lastError: null,
  lastCompletedAt: null,
};

it('reads the status of a task from the daemon', async () => {
  vi.stubEnv('OD_API_TOKEN', 'api-token');
  const request = vi.fn(async () => new Response(JSON.stringify({ status })));
  vi.stubGlobal('fetch', request);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});

  await runSourceSyncCli(['status', '--task', 'task-1', '--json'], resolveBase);

  expect(request).toHaveBeenCalledExactlyOnceWith(
    'http://127.0.0.1:1234/api/projects/task-1/source-sync',
    expect.objectContaining({
      method: 'GET',
      headers: expect.objectContaining({ authorization: 'Bearer api-token' }),
    }),
  );
  expect(JSON.parse(output.mock.calls[0]![0] as string)).toEqual({ status });

  await runSourceSyncCli(['--task', 'task-1'], resolveBase);
  expect(output.mock.calls[1]![0]).toContain('source sync: pending');
  expect(output.mock.calls[1]![0]).toContain('preview-dist/index.html');
});

it('reports that a compile is needed once source is ahead of the output', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(
    JSON.stringify({ status: { ...status, state: 'idle', pendingEdits: 0, awaitingCompile: true } }),
  )));
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});

  await runSourceSyncCli(['status', '--task', 'task-1'], resolveBase);

  expect(output.mock.calls[0]![0]).toContain('compile to apply it');
});

it('merges the source-sync directive into a prompt the caller already wrote', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'source-sync-cli-'));
  const promptFile = path.join(root, 'prompt.txt');
  await writeFile(promptFile, '把首页标题改成蓝色\n');
  const flushed = {
    status: { ...status, state: 'idle', pendingEdits: 0 },
    flushed: true,
    directive: '【源码同步】必须修改源码',
    diff: '### preview-dist/index.html\n+<h1>blue</h1>',
    file: 'preview-dist/index.html',
  };
  const request = vi.fn(async () => new Response(JSON.stringify(flushed)));
  vi.stubGlobal('fetch', request);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});

  try {
    await runSourceSyncCli(['flush', '--task', 'task-1', '--prompt-file', promptFile], resolveBase);
    expect(request).toHaveBeenCalledExactlyOnceWith(
      'http://127.0.0.1:1234/api/projects/task-1/source-sync/flush',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(output.mock.calls[0]![0]).toBe('把首页标题改成蓝色\n\n【源码同步】必须修改源码');

    await runSourceSyncCli(['flush', '--task', 'task-1', '--prompt-file', promptFile, '--json'], resolveBase);
    expect(JSON.parse(output.mock.calls[1]![0] as string)).toEqual({
      ...flushed,
      prompt: '把首页标题改成蓝色\n\n【源码同步】必须修改源码',
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('leaves the prompt alone when no manual edit is pending', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'source-sync-cli-'));
  const promptFile = path.join(root, 'prompt.txt');
  await writeFile(promptFile, '只回答一句话');
  const empty = {
    status: { ...status, state: 'idle', pendingEdits: 0 },
    flushed: false,
    directive: '',
    diff: '',
    file: null,
  };
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(empty))));
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});

  try {
    await runSourceSyncCli(['flush', '--task', 'task-1', '--prompt-file', promptFile], resolveBase);
    expect(output.mock.calls[0]![0]).toBe('只回答一句话');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('retries through the retry endpoint and refuses an unknown action', async () => {
  const request = vi.fn(async () => new Response(JSON.stringify({ status: { ...status, state: 'running' } })));
  vi.stubGlobal('fetch', request);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

  await runSourceSyncCli(['retry', '--task', 'task-1'], resolveBase);
  expect(request).toHaveBeenCalledExactlyOnceWith(
    'http://127.0.0.1:1234/api/projects/task-1/source-sync/retry',
    expect.objectContaining({ method: 'POST' }),
  );
  expect(output.mock.calls[0]![0]).toContain('source sync: running');

  await runSourceSyncCli(['release', '--task', 'task-1'], resolveBase);
  expect(request).toHaveBeenLastCalledWith(
    'http://127.0.0.1:1234/api/projects/task-1/source-sync/release',
    expect.objectContaining({ method: 'POST' }),
  );
  expect(output.mock.calls[1]![0]).toContain('source sync: running');

  await runSourceSyncCli(['explode', '--task', 'task-1'], resolveBase);
  expect(request).toHaveBeenCalledTimes(2);
  expect(process.exitCode).toBe(2);
  expect(errors.mock.calls[0]![0]).toContain('Unknown source-sync action: explode');
});

it('surfaces the daemon error message', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(
    JSON.stringify({ error: { code: 'SOURCE_SYNC_UNAVAILABLE', message: 'Source sync is not available' } }),
    { status: 404 },
  )));
  await expect(runSourceSyncCli(['status', '--task', 'task-1'], resolveBase))
    .rejects.toThrow('Source sync is not available');
});
