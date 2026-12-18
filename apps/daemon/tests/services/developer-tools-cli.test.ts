import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { runDeveloperToolsCli } from '../../src/services/developer-tools-cli.js';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('sends task browser operations with the Run token and writes screenshots to the requested output', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'task-browser-cli-'));
  const input = path.join(root, 'browser.json'), file = path.join(root, 'screen.png');
  vi.stubEnv('OD_DEVTOOLS_CONTEXT', JSON.stringify({ task: 'task', conversation: 'conversation', runId: 'run' }));
  vi.stubEnv('OD_TOOL_TOKEN', 'odtt_test');
  const png = 'iVBORw0KGgo=';
  const request = vi.fn(async () => new Response(JSON.stringify({ state: 'open', screenshot: png })));
  vi.stubGlobal('fetch', request);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const command = { operation: 'screenshot' };
    await writeFile(input, JSON.stringify(command));
    await runDeveloperToolsCli(['browser', '--config-file', input, '--screenshot-file', file, '--json'], async () => 'http://127.0.0.1:1234');
    expect(request).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:1234/api/projects/task/conversations/conversation/developer-tools', expect.objectContaining({
      headers: expect.objectContaining({ authorization: 'Bearer odtt_test' }),
      body: JSON.stringify({ action: 'browser', command, runId: 'run' }),
    }));
    expect(await readFile(file)).toEqual(Buffer.from(png, 'base64'));
    expect(JSON.parse(output.mock.calls[0]![0])).toEqual({ state: 'open', screenshotFile: file });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('converts the running preview page into an offline document', async () => {
  vi.stubEnv('OD_DEVTOOLS_CONTEXT', JSON.stringify({ task: 'task', conversation: 'conversation', runId: 'run' }));
  vi.stubEnv('OD_TOOL_TOKEN', 'odtt_test');
  const capture = { file: 'preview-dist/orders.html', url: 'http://127.0.0.1:5173/orders', bytes: 12, inlined: 2, skipped: [] };
  const status = { preview: { state: 'running' } };
  const request = vi.fn(async () => new Response(JSON.stringify({ status, capture })));
  vi.stubGlobal('fetch', request);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const resolveBase = async () => 'http://127.0.0.1:1234';
  await runDeveloperToolsCli(['capture-offline-page', '--file', 'preview-dist/orders.html', '--path', '/orders', '--json'], resolveBase);
  expect(request).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:1234/api/projects/task/conversations/conversation/developer-tools', expect.objectContaining({
    headers: expect.objectContaining({ authorization: 'Bearer odtt_test' }),
    body: JSON.stringify({ action: 'capture-offline-page', file: 'preview-dist/orders.html', path: '/orders', runId: 'run' }),
  }));
  expect(JSON.parse(output.mock.calls[0]![0]).capture).toEqual(capture);
  // Plain output reports the captured file next to the refreshed status.
  await runDeveloperToolsCli(['capture-offline-page', '--file', 'preview-dist/orders.html'], resolveBase);
  expect(request).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({
    body: JSON.stringify({ action: 'capture-offline-page', file: 'preview-dist/orders.html', runId: 'run' }),
  }));
  expect(JSON.parse(output.mock.calls[1]![0])).toEqual({ capture, status });
  await expect(runDeveloperToolsCli(['capture-offline-page', '--path', '/orders'], resolveBase))
    .rejects.toThrow('capture-offline-page requires --file');
  expect(request).toHaveBeenCalledTimes(2);
});

it('returns the structured browser failure and a nonzero exit code in JSON mode', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'task-browser-cli-'));
  const file = path.join(root, 'wait.json');
  const previousExitCode = process.exitCode;
  vi.stubEnv('OD_DEVTOOLS_CONTEXT', JSON.stringify({ task: 'task', conversation: 'conversation' }));
  vi.stubEnv('OD_TOOL_TOKEN', 'odtt_test');
  const message = 'Timed out waiting for visible element';
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: { message, details: { browserCode: 'PAGE_TIMEOUT' } } }), { status: 400 }));
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await writeFile(file, JSON.stringify({ operation: 'waitFor', selector: '#ready' }));
    await runDeveloperToolsCli(['browser', '--config-file', file, '--json'], async () => 'http://127.0.0.1:1234');
    expect(JSON.parse(output.mock.calls[0]![0])).toEqual({ code: 'PAGE_TIMEOUT', message });
    expect(process.exitCode).toBe(1);
  } finally {
    process.exitCode = previousExitCode;
    await rm(root, { recursive: true, force: true });
  }
});

it('continues a client-started build by its ID', async () => {
  const context = ['--task', 'task', '--conversation', 'conversation'];
  const resolveBase = async () => 'http://127.0.0.1:1234';
  const request = vi.fn(async () => new Response(JSON.stringify({
    status: { preview: { state: 'stopped' }, build: { id: 'build', status: 'building', sourceFile: 'index.html' } },
    prompt: 'AI:prompt-build',
  })));
  vi.stubGlobal('fetch', request);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const begin = ['begin-build', '--file', 'review.html', '--source-file', 'index.html', ...context];
  await runDeveloperToolsCli(['prompt-build', ...context], resolveBase);
  expect(request).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
    body: JSON.stringify({ action: 'prompt-build' }),
  }));
  await expect(runDeveloperToolsCli(begin, resolveBase)).rejects.toThrow('requires the --build-id');
  expect(request).toHaveBeenCalledTimes(1);
  await runDeveloperToolsCli([...begin, '--build-id', 'build'], resolveBase);
  expect(request).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
    body: JSON.stringify({ action: 'begin-build', file: 'review.html', sourceFile: 'index.html', buildId: 'build' }),
  }));
  await expect(runDeveloperToolsCli(['set-build-output', '--file', 'dist/index.html', ...context], resolveBase))
    .rejects.toThrow('requires the --build-id');
  await runDeveloperToolsCli(['set-build-output', '--build-id', 'build', '--file', 'dist/index.html', ...context], resolveBase);
  expect(request).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({
    body: JSON.stringify({ action: 'set-build-output', buildId: 'build', file: 'dist/index.html' }),
  }));
});

it('associates Skill registrations with the current physical Run and exact runtime workspace', async () => {
  vi.stubEnv('OD_DEVTOOLS_CONTEXT', JSON.stringify({ task: 'task', conversation: 'conversation', runId: 'run', workspace: 'space', member: 'member', workspaceType: 'team' }));
  vi.stubEnv('OD_TOOL_TOKEN', 'odtt_test');
  const request = vi.fn(async () => new Response(JSON.stringify({ status: { preview: { state: 'running' } } })));
  vi.stubGlobal('fetch', request); vi.spyOn(console, 'log').mockImplementation(() => {});
  await runDeveloperToolsCli(['attach-preview', '--url', 'http://127.0.0.1:5173', '--json'], async () => 'http://127.0.0.1:1234');
  expect(request).toHaveBeenCalledWith(expect.stringContaining('/task/conversations/conversation/'), expect.objectContaining({
    body: JSON.stringify({ action: 'attach-preview', url: 'http://127.0.0.1:5173', runId: 'run' }),
    headers: expect.objectContaining({ authorization: 'Bearer odtt_test', 'x-od-workspace-id': 'space', 'x-od-workspace-member-id': 'member' }),
  }));
});
it('forwards launch argv and explicit workspace identity to the same API as the web menu', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'developer-tools-cli-'));
  const config = { command: 'node', args: ['path with spaces/server.ts', '{port}'], cwd: '.' };
  try {
    const file = path.join(root, 'launch.json'); await writeFile(file, JSON.stringify(config));
    const request = vi.fn(async () => new Response(JSON.stringify({ status: { preview: { state: 'running' } } }), { status: 200 }));
    vi.stubGlobal('fetch', request);
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    await runDeveloperToolsCli(['start', '--task', 'task', '--conversation', 'conversation', '--config-file', file,
      '--workspace', 'space', '--workspace-member', 'member', '--workspace-type', 'team', '--json'], async () => 'http://127.0.0.1:1234');
    expect(request).toHaveBeenCalledWith('http://127.0.0.1:1234/api/projects/task/conversations/conversation/developer-tools', expect.objectContaining({
      method: 'POST', headers: expect.objectContaining({ 'x-od-workspace-id': 'space', 'x-od-workspace-member-id': 'member' }),
      body: JSON.stringify({ action: 'start', config }),
    }));
    expect(JSON.parse(output.mock.calls[0]![0]).status.preview.state).toBe('running');
    const recipe = { cwd: 'source', buildCommand: 'pnpm export', verifyCommand: 'pnpm test:export' };
    const recipeFile = path.join(root, 'recipe.json');
    await writeFile(recipeFile, '\uFEFF' + JSON.stringify(recipe));
    await runDeveloperToolsCli(['build-complete', '--build-id', 'build', '--file', 'review.html', '--task', 'task',
      '--conversation', 'conversation', '--recipe-file', recipeFile], async () => 'http://127.0.0.1:1234');
    expect(request).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({
      body: JSON.stringify({ action: 'build-complete', file: 'review.html', buildId: 'build', recipe }),
    }));
  } finally { await rm(root, { recursive: true, force: true }); }
});
