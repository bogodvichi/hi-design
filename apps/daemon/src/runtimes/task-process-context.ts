import { lstat, mkdir, mkdtemp, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { TaskCommandLogScope } from '@open-design/contracts';
import { PROJECT_GIT_WORKTREE_DIR_NAME } from '../task-temp-files.js';

export const TASK_PROCESS_DIRECTORY = '.od-process';

export function isTaskProcessPath(name: string): boolean {
  return name.replaceAll('\\', '/').split('/').some(segment => segment.toLowerCase() === TASK_PROCESS_DIRECTORY);
}

/**
 * Directory that owns `.od-process` for a run. A Git-backed task keeps its
 * business files in `<task root>/.worktree`, but platform process materials
 * belong to the task root itself and must never be created inside the
 * worktree.
 */
export function taskProcessRoot(cwd: string): string {
  return path.basename(cwd).toLowerCase() === PROJECT_GIT_WORKTREE_DIR_NAME
    ? path.dirname(cwd)
    : cwd;
}

export function taskProcessRelativeRoot(runId: string): string {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(runId)) throw new Error('Invalid process run ID');
  return `${TASK_PROCESS_DIRECTORY}/${runId}`;
}

/** Per-turn fact, kept after the request rather than in the cached instructions.
 * Also works for transports whose persistent manager cannot inherit run env. */
export function taskProcessRuntimeFact(cwd: string, runId: string): string {
  const relativeRoot = taskProcessRelativeRoot(runId);
  return `<platform_process_storage>\n${JSON.stringify({ relativeRoot, absoluteRoot: path.join(taskProcessRoot(cwd), relativeRoot) })}\n</platform_process_storage>`;
}

/** Inside the authorized task root, outside its business file namespace.
 * Retained with the task for diagnosis; each run gets a separate directory. */
export async function prepareTaskProcessDirectory(cwd: string, runId: string): Promise<string> {
  const root = await realpath(taskProcessRoot(await realpath(cwd)));
  const relative = taskProcessRelativeRoot(runId);
  let directory = root;
  for (const segment of relative.split('/')) {
    directory = path.join(directory, segment);
    await mkdir(directory, { recursive: true });
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error('Platform process storage must be a real directory');
    }
  }
  return directory;
}

export async function allocateTaskCommandLogs(
  cwd: string,
  runId: string,
  runtimeRoot?: string,
): Promise<TaskCommandLogScope> {
  const taskRoot = await realpath(taskProcessRoot(await realpath(cwd)));
  const processRoot = await prepareTaskProcessDirectory(taskRoot, runId);
  if (await realpath(processRoot) !== processRoot) throw new Error('Invalid task process directory');
  const directory = await mkdtemp(path.join(processRoot, 'command-'));
  if (await realpath(directory) !== directory) throw new Error('Invalid command log directory');
  return {
    taskRoot,
    logDirectory: path.relative(taskRoot, directory).split(path.sep).join('/'),
    ...(runtimeRoot ? { runtimeRoot } : {}),
  };
}

export function taskProcessPrompt(): string {
  return [
    '## Platform file destinations',
    '',
    'The platform has prepared a separate directory for this run\'s process materials.',
    'The final `<platform_process_storage>` fact supplies its absoluteRoot and relativeRoot. Use those paths directly with existing file tools; no separate server or tool installation is needed. Native tool shells also expose `OD_PROCESS_DIR` and `OD_PROCESS_RELATIVE_DIR` as aliases.',
    'Keep the page, its editable business source, runtime assets, and reports explicitly requested by the user in ordinary task files.',
    'Put work-only verification scripts/results, generation manifests, evidence/read ledgers, pending trackers, debug captures and logs under `OD_PROCESS_DIR`. This platform destination also applies when a Skill specifies logical filenames such as generation-manifest.json, pending.json or evidence/verify.cjs: retain those names below the process directory. Do not write a second copy into business folders.',
    'Use `"$OD_PROCESS_DIR/report.json"` in shell commands or `"$OD_PROCESS_RELATIVE_DIR/report.json"` with the existing `od files write` wrapper. For tools without shell expansion, use the supplied absoluteRoot instead. Do not dump environment variables or print tokens to discover these paths.',
    'For temporary command input/output, prefer stdin/stdout. If a temporary file is needed, use `OD_PROCESS_DIR` or the runtime `TMPDIR`/`TEMP` directory. Do not hardcode system-wide `/tmp` or `/var/tmp` paths; those are outside the authorized task.',
    'For disposable browser profiles and similar working directories, use the injected OD_NODE_BIN + OD_BIN wrapper with `dev-tools scratch-allocate --json`, then use the returned directory. After closing the browser or subprocess, use `dev-tools scratch-release --scratch-id <returned id> --json`. Keep logs and evidence outside that disposable directory. Leave any older unregistered profiles in place and allocate a fresh one. Do not use shell deletion for cleanup.',
    'If deleting an individual business file is necessary, use the same wrapper with `dev-tools request-file-delete --file <task-relative path> --json`. The call waits for a real user decision. Continue based on its outcome. Do not retry a denial or use shell deletion as a fallback. Do not create a question form to approve a file deletion.',
    'To retain a command’s stdout and stderr, run `od dev-tools run-logged -- <executable> [args...]` using the injected OD_NODE_BIN + OD_BIN wrapper from the authorized working directory (the task directory, or the Git runtime directory when this task is linked to a Git branch) or one of its subdirectories. Pass arguments separately. The platform saves both streams in this run’s process directory and returns their locations and the exit status.',
    'Keep running verification from the authorized working directory (the task directory, or the Git runtime directory for Git-linked tasks) so it can read business source. Process files are retained for diagnosis but are not application runtime dependencies or ordinary delivery files. Do not import them from business code or promise their inclusion in a shared/offline application.',
    'Do not move, delete or hide pre-existing files based on their name or extension. User-requested JSON, test suites and audit reports remain deliverables when they are the requested result.',
  ].join('\n');
}
