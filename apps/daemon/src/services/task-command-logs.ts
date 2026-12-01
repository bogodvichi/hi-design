import { spawn } from 'node:child_process';
import { open, realpath, type FileHandle } from 'node:fs/promises';
import { constants } from 'node:os';
import path from 'node:path';
import { TASK_COMMAND_LOGS_API_PATH, type TaskCommandLogScope } from '@open-design/contracts';
import { createCommandInvocation, pathContains } from '@open-design/platform';
import { findProjectOutputDestructiveCommandViolation } from '../runtimes/project-output-containment.js';

const TAIL_BYTES = 4096;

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
}) {
  const { command, args, scope } = input;
  const cwd = await realpath(input.cwd);
  const root = await realpath(scope.taskRoot);
  if (!pathContains(root, cwd)) throw new Error('Run the command from inside the current task directory');
  const target = path.resolve(root, scope.logDirectory);
  const directory = await realpath(target);
  if (directory !== target || !pathContains(root, directory)
      || !/^\.od-process\/[a-zA-Z0-9_-]{1,128}\/command-[a-zA-Z0-9]+$/.test(scope.logDirectory)) {
    throw new Error('Invalid allocated command log directory');
  }

  if (scope.protectedOutputs) {
    const requestedCommand = [path.basename(command), ...args]
      .map((argument) => /[\s"]/u.test(argument) ? JSON.stringify(argument) : argument).join(' ');
    const violation = findProjectOutputDestructiveCommandViolation({ type: 'tool_use', input: { command: requestedCommand } });
    if (violation) throw new Error(`Command blocked by task output protection: ${violation.matchedOperation}`);
  }

  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(?:OD_TOOL_TOKEN|OD_API_TOKEN)$/i.test(name)));
  const invocation = createCommandInvocation({ command: command === 'node' ? process.execPath : command, args, env });
  const stdoutFile = taskCommandLogFile(scope.logDirectory, 'stdout').split(path.sep).join('/');
  const stderrFile = taskCommandLogFile(scope.logDirectory, 'stderr').split(path.sep).join('/');
  const stdout = await open(taskCommandLogFile(directory, 'stdout'), 'wx+', 0o600);
  try {
    const stderr = await open(taskCommandLogFile(directory, 'stderr'), 'wx+', 0o600);
    try {
      const result = await new Promise<{ exitCode: number; signal: NodeJS.Signals | null; launchError?: string }>((resolve) => {
        const child = spawn(invocation.command, invocation.args, {
          cwd, env, windowsHide: true, windowsVerbatimArguments: invocation.windowsVerbatimArguments,
          stdio: ['inherit', stdout.fd, stderr.fd],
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
  if (typeof scope.taskRoot !== 'string' || typeof scope.logDirectory !== 'string' || typeof scope.protectedOutputs !== 'boolean') {
    throw new Error('Invalid command log scope from daemon');
  }
  return { taskRoot: scope.taskRoot, logDirectory: scope.logDirectory, protectedOutputs: scope.protectedOutputs };
}
