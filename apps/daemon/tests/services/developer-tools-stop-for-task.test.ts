// A task delete must be able to take a task down while it is still working:
// a preview server, a compile, or any other daemon-owned command must be
// force-stopped (SIGTERM, then SIGKILL) and must not survive the stop. Other
// tasks keep running — the stop is scoped to the task's conversations and its
// task directory.

import { expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isProcessAlive } from '@open-design/platform';
import type { TaskCommandLogScope } from '@open-design/contracts';
import { createDeveloperToolsService } from '../../src/services/developer-tools.js';

/** A preview server that becomes HTTP-ready immediately and runs until killed. */
const PREVIEW_SCRIPT = "require('node:http').createServer((req, res) => {"
  + " res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>preview</html>');"
  + " }).listen({port}, '127.0.0.1');";
/** A command that reports its own pid and then stays alive until killed. */
const IDLE_SCRIPT = 'console.log(process.pid); setTimeout(() => {}, 60000);';
/** Same, as a preview recipe: it never listens, so readiness never arrives. */
const IDLE_PREVIEW_SCRIPT = `${IDLE_SCRIPT} // {port}`;

async function createTaskRoot(prefix: string) {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  await writeFile(path.join(root, 'source.html'), '<script type="module" src="/main.ts"></script>');
  await writeFile(path.join(root, 'index.html'), '<html><body>preview</body></html>');
  return root;
}

async function startLoggedCommand(
  service: ReturnType<typeof createDeveloperToolsService>,
  key: string,
  root: string,
  command: string,
  buildId?: string,
) {
  const logDirectory = `.od-process/run/${command}`;
  await mkdir(path.join(root, logDirectory), { recursive: true });
  const scope: TaskCommandLogScope = { taskRoot: root, logDirectory };
  const done = service.runLogged(key, root, {
    command: 'node',
    args: ['-e', IDLE_SCRIPT],
    cwd: root,
    scope,
    ...(buildId ? { buildId } : {}),
  });
  return { pid: await waitForLoggedPid(path.join(root, logDirectory, 'stdout.log')), done };
}

/**
 * The spawned process reports its own pid on stdout, which is the only signal
 * that it really started — a fixed sleep would race the spawn.
 */
async function waitForLoggedPid(logFile: string): Promise<number> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const text = await readFile(logFile, 'utf8').catch(() => '');
    const pid = Number.parseInt(text.trim().split(/\r?\n/)[0] ?? '', 10);
    if (Number.isInteger(pid) && pid > 0) return pid;
    if (Date.now() > deadline) throw new Error(`command did not start: ${logFile}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

/** The preview records its pid as soon as the process is spawned. */
async function waitForPreviewPid(
  service: ReturnType<typeof createDeveloperToolsService>,
  key: string,
  root: string,
): Promise<number> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const pid = service.previewStatus(key, root).pid;
    if (typeof pid === 'number') return pid;
    if (Date.now() > deadline) throw new Error('preview did not spawn');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

it('force-stops a task preview, its compile and its other logged commands, and leaves another task alone', async () => {
  const root = await createTaskRoot('stop-for-task-');
  const otherRoot = await createTaskRoot('stop-for-task-other-');
  const service = createDeveloperToolsService();
  try {
    const started = await service.start('conversation', root, {
      command: 'node', args: ['-e', PREVIEW_SCRIPT], cwd: '.', path: '/',
    });
    expect(started.preview.state).toBe('running');
    const previewPid = started.preview.pid!;

    const buildId = (await service.beginBuild('conversation', root, {
      file: 'preview-dist/index.html', sourceFile: 'source.html',
    })).build!.id;
    const build = await startLoggedCommand(service, 'conversation', root, 'command-000001', buildId);
    // A command whose conversation row is already gone still belongs to the task
    // directory, so it must be stopped as well.
    const devServer = await startLoggedCommand(service, 'orphan-conversation', root, 'command-000002');

    await service.start('bystander', otherRoot, { static: true, cwd: '.', path: '/' });
    const bystander = await startLoggedCommand(service, 'bystander', otherRoot, 'command-000001');

    await service.stopForTask({ conversationIds: ['conversation'], root });

    await Promise.all([build.done, devServer.done]);
    expect(isProcessAlive(previewPid)).toBe(false);
    expect(isProcessAlive(build.pid)).toBe(false);
    expect(isProcessAlive(devServer.pid)).toBe(false);
    expect((await service.status('conversation', root)).preview.state).toBe('stopped');

    expect((await service.status('bystander', otherRoot)).preview.state).toBe('running');
    expect(isProcessAlive(bystander.pid)).toBe(true);
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    await rm(otherRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

it('force-stops a preview that has not become HTTP-ready yet', async () => {
  const root = await createTaskRoot('stop-for-task-starting-');
  const service = createDeveloperToolsService();
  try {
    // Never listens, so the preview stays in its HTTP readiness poll.
    const starting = service.start('conversation', root, {
      command: 'node', args: ['-e', IDLE_PREVIEW_SCRIPT], cwd: '.', path: '/',
    });
    const pid = await waitForPreviewPid(service, 'conversation', root);

    await service.stopForTask({ conversationIds: ['conversation'], root });

    const status = await starting;
    expect(status.preview.state).not.toBe('running');
    expect(isProcessAlive(pid)).toBe(false);
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
