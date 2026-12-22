import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  sourceSyncApiPath,
  sourceSyncFlushApiPath,
  sourceSyncReleaseApiPath,
  sourceSyncRetryApiPath,
  type SourceSyncFlushResponse,
  type SourceSyncStatus,
  type SourceSyncStatusResponse,
} from '@open-design/contracts';

const HELP = [
  'od source-sync <status|flush|release|retry> --task <id> [--json]',
  '  status   Report whether hand-edited compiled outputs still need a source sync.',
  '  flush    Hand the pending net change to the calling session instead of a hidden run.',
  '           --prompt-file <path|->  Append the source-sync directive to this prompt and print the result.',
  '  release  Hand a flushed change back because the calling session could not send it.',
  '  retry    Start the pending source sync now instead of waiting for the quiet window.',
  'Optional: --daemon-url <url> --workspace <id> --workspace-member <id> --workspace-type <personal|team>',
].join('\n');

const ACTIONS = new Set(['status', 'flush', 'release', 'retry']);

function readPrompt(file: string): string {
  return readFileSync(file === '-' ? 0 : file, 'utf8').replace(/^\uFEFF/u, '');
}

function describeStatus(status: SourceSyncStatus): string {
  const lines = [`source sync: ${status.state}`];
  if (!status.supported) lines.push('  this task has no linked Git branch; manual edits need no source sync');
  if (status.file) lines.push(`  file: ${status.file}`);
  if (status.pendingEdits > 0) lines.push(`  pending outputs: ${status.pendingEdits}`);
  if (status.awaitingCompile) lines.push('  source is ahead of the compiled output; compile to apply it');
  if (status.lastError) lines.push(`  last error: ${status.lastError}`);
  if (status.lastCompletedAt) lines.push(`  last completed: ${new Date(status.lastCompletedAt).toISOString()}`);
  return lines.join('\n');
}

/**
 * `od source-sync` — the CLI half of the source sync that keeps a linked Git
 * branch's source in step with hand-edited compiled deliverables.
 *
 * `flush` is the command an agent in a visible session uses to take a pending
 * manual edit over: the daemon stops the quiet window, hands the net change
 * back as a directive, and the caller edits source itself.
 */
export async function runSourceSyncCli(
  args: string[],
  resolveBase: (flags: Record<string, unknown>) => Promise<string>,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      task: { type: 'string' },
      'daemon-url': { type: 'string' },
      workspace: { type: 'string' },
      'workspace-member': { type: 'string' },
      'workspace-type': { type: 'string' },
      'prompt-file': { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  const [action = 'status'] = positionals;
  if (values.help) {
    console.log(HELP);
    return;
  }
  if (!ACTIONS.has(action) || positionals.length > 1) {
    console.error(`Unknown source-sync action: ${positionals.join(' ') || action}`);
    console.error(HELP);
    process.exitCode = 2;
    return;
  }
  let context: Record<string, string> = {};
  try {
    context = process.env.OD_DEVTOOLS_CONTEXT
      ? JSON.parse(process.env.OD_DEVTOOLS_CONTEXT) as Record<string, string>
      : {};
  } catch {
    context = {};
  }
  const task = values.task ?? context.task ?? process.env.OD_PROJECT_ID;
  if (!task) throw new Error('--task is required');

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  // OD_API_TOKEN passes the daemon's own API guard; a Run token only exists
  // inside a task Run, where the daemon already trusts the local caller.
  const token = process.env.OD_API_TOKEN?.trim() || process.env.OD_TOOL_TOKEN;
  if (token) headers.authorization = `Bearer ${token}`;
  const workspace = values.workspace ?? context.workspace;
  const workspaceMember = values['workspace-member'] ?? context.member;
  const workspaceType = values['workspace-type'] ?? context.workspaceType;
  if (workspace) headers['x-od-workspace-id'] = workspace;
  if (workspaceMember) headers['x-od-workspace-member-id'] = workspaceMember;
  if (workspaceType) headers['x-od-workspace-type'] = workspaceType;

  const base = (await resolveBase(values)).replace(/\/$/u, '');
  const request = async <T>(path: string, method: 'GET' | 'POST'): Promise<T> => {
    const response = await fetch(`${base}${path}`, { method, redirect: 'error', headers });
    const text = await response.text();
    let payload: unknown = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const error = (payload as { error?: string | { message?: string } } | null)?.error;
      const message = typeof error === 'string' ? error : error?.message ?? `HTTP ${response.status}`;
      throw new Error(message);
    }
    return payload as T;
  };

  if (action === 'status') {
    const result = await request<SourceSyncStatusResponse>(sourceSyncApiPath(task), 'GET');
    console.log(values.json ? JSON.stringify(result, null, 2) : describeStatus(result.status));
    return;
  }
  if (action === 'retry') {
    const result = await request<SourceSyncStatusResponse>(sourceSyncRetryApiPath(task), 'POST');
    console.log(values.json ? JSON.stringify(result, null, 2) : describeStatus(result.status));
    return;
  }
  if (action === 'release') {
    const result = await request<SourceSyncStatusResponse>(sourceSyncReleaseApiPath(task), 'POST');
    console.log(values.json ? JSON.stringify(result, null, 2) : describeStatus(result.status));
    return;
  }

  const result = await request<SourceSyncFlushResponse>(sourceSyncFlushApiPath(task), 'POST');
  const promptFile = values['prompt-file'];
  if (promptFile) {
    // A visible session sends one prompt: its own request plus the directive
    // that turns the hand-edited deliverable into a source change.
    const prompt = readPrompt(promptFile).trim();
    const merged = result.flushed
      ? [prompt, result.directive].filter(Boolean).join('\n\n')
      : prompt;
    console.log(values.json ? JSON.stringify({ ...result, prompt: merged }, null, 2) : merged);
    return;
  }
  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(result.flushed ? result.directive : describeStatus(result.status));
}
