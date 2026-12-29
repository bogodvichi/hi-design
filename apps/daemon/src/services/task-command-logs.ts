import { spawn } from 'node:child_process';
import { open, realpath, type FileHandle } from 'node:fs/promises';
import { constants } from 'node:os';
import path from 'node:path';
import { TASK_COMMAND_LOGS_API_PATH, type TaskCommandLogScope } from '@open-design/contracts';
import { createCommandInvocation, pathContains } from '@open-design/platform';
import { resolveNodeCommand, withNodeRuntimeEnv } from '../node-bin.js';

const TAIL_BYTES = 4096;

export interface LoggedCommandProcess {
  pid: number | null;
  closed: Promise<void>;
}

async function readTail(file: FileHandle): Promise<{ tail: string; bytes: number }> {
  const { size } = await file.stat();
  const offset = Math.max(0, size - TAIL_BYTES);
  const buffer = Buffer.alloc(size - offset);
  const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
  return { tail: buffer.toString('utf8', 0, bytesRead), bytes: size };
}

function taskCommandLogFile(directory: string, stream: 'stdout' | 'stderr'): string {
  return path.join(directory, `${stream}.log`);
}

/** The subprocess inherits file descriptors and runs under the caller's Agent sandbox. */
export async function runTaskCommandWithLogs(input: {
  command: string;
  args: string[];
  cwd: string;
  scope: TaskCommandLogScope;
  signal?: AbortSignal;
  onSpawn?: (child: LoggedCommandProcess) => void;
}) {
  const { command, args, scope, signal } = input;
  signal?.throwIfAborted();
  const cwd = await realpath(input.cwd);
  signal?.throwIfAborted();
  const root = await realpath(scope.taskRoot);
  signal?.throwIfAborted();
  const roots = [root];
  if (scope.runtimeRoot) roots.push(await realpath(scope.runtimeRoot));
  signal?.throwIfAborted();
  if (!roots.some(root => pathContains(root, cwd))) {
    throw new Error('Run the command from inside the current task directory or its Git runtime directory');
  }
  const storageRoot = await realpath(scope.processRoot ?? root);
  signal?.throwIfAborted();
  const target = path.resolve(storageRoot, scope.logDirectory);
  const directory = await realpath(target);
  signal?.throwIfAborted();
  if (directory !== target || !pathContains(storageRoot, directory)
      || !/^\.od-process\/[a-zA-Z0-9_-]{1,128}\/command-[a-zA-Z0-9]+$/.test(scope.logDirectory)) {
    throw new Error('Invalid allocated command log directory');
  }

  // Logged build/verify commands run on the official Node runtime rather than
  // the daemon's own executable, which in packaged installs is Electron.
  const env = withNodeRuntimeEnv(Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(?:OD_TOOL_TOKEN|OD_API_TOKEN)$/i.test(name))));
  const invocation = createCommandInvocation({ command: resolveNodeCommand(command), args, env });
  // Process materials live in the task root, which is not necessarily the
  // directory the command ran from, so callers receive absolute locations.
  const stdoutFile = taskCommandLogFile(directory, 'stdout');
  const stderrFile = taskCommandLogFile(directory, 'stderr');
  signal?.throwIfAborted();
  const stdout = await open(taskCommandLogFile(directory, 'stdout'), 'wx+', 0o600);
  try {
    signal?.throwIfAborted();
    const stderr = await open(taskCommandLogFile(directory, 'stderr'), 'wx+', 0o600);
    try {
      // This check and spawn are one synchronous turn: once cancelled no
      // pending build can cross into a real child process.
      const result = await new Promise<{ exitCode: number; signal: NodeJS.Signals | null; launchError?: string }>((resolve) => {
        signal?.throwIfAborted();
        const child = spawn(invocation.command, invocation.args, {
          cwd, env, windowsHide: true, windowsVerbatimArguments: invocation.windowsVerbatimArguments,
          stdio: ['inherit', stdout.fd, stderr.fd],
        });
        input.onSpawn?.({
          pid: child.pid ?? null,
          closed: new Promise<void>(resolve => child.once('close', () => resolve())),
        });
        let launchError: string | undefined;
        child.once('error', (error) => { launchError = error.message; });
        child.once('close', (code, signal) => resolve({
          exitCode: code !== null && code >= 0 ? code : signal ? 128 + constants.signals[signal] : 1,
          signal,
          ...(launchError ? { launchError } : {}),
        }));
      });
      const [out, err] = await Promise.all([readTail(stdout), readTail(stderr)]);
      return { ...result, stdout: { file: stdoutFile, ...out }, stderr: { file: stderrFile, ...err } };
    } finally {
      await stderr.close();
    }
  } finally {
    await stdout.close();
  }
}

export async function requestTaskCommandLogScope(): Promise<TaskCommandLogScope> {
  const token = process.env.OD_TOOL_TOKEN;
  const daemonUrl = process.env.OD_DAEMON_URL;
  if (!token || !daemonUrl) throw new Error('Command logging requires an active task Run environment');
  const response = await fetch(new URL(TASK_COMMAND_LOGS_API_PATH, daemonUrl), {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  const scope = await response.json() as Partial<TaskCommandLogScope> & { error?: { message?: string } };
  if (!response.ok) throw new Error(scope.error?.message ?? `Could not allocate command logs (HTTP ${response.status})`);
  if (typeof scope.taskRoot !== 'string' || typeof scope.logDirectory !== 'string'
    || scope.processRoot !== undefined && typeof scope.processRoot !== 'string'
    || scope.runtimeRoot !== undefined && typeof scope.runtimeRoot !== 'string') {
    throw new Error('Invalid command log scope from daemon');
  }
  return {
    taskRoot: scope.taskRoot,
    ...(scope.processRoot ? { processRoot: scope.processRoot } : {}),
    logDirectory: scope.logDirectory,
    ...(scope.runtimeRoot ? { runtimeRoot: scope.runtimeRoot } : {}),
  };
}
