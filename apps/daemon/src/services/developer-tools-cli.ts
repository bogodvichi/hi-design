import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  developerToolsApiPath, TASK_FILE_DELETE_REQUEST_API_PATH, TASK_SCRATCH_API_PATH, taskFileApprovalsApiPath,
  type AgentToolApiResponse, type DeveloperToolsAction, type DeveloperToolsResponse,
  type TaskFileDeleteApprovalsResponse, type TaskFileDeleteResult, type TaskScratchResponse,
  type TaskBrowserErrorCode, type TaskBrowserResponse,
} from '@open-design/contracts';
import { installProjectPnpmDependencies } from './developer-pnpm.js';
import { requestTaskCommandLogScope } from './task-command-logs.js';

function readJsonArgument(file: string) {
  return JSON.parse(readFileSync(file === '-' ? 0 : file, 'utf8').replace(/^\uFEFF/, ''));
}

export async function runDeveloperToolsCli(args: string[], resolveBase: (flags: Record<string, unknown>) => Promise<string>): Promise<void> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    task: { type: 'string' }, conversation: { type: 'string' }, workspace: { type: 'string' },
    'workspace-member': { type: 'string' }, 'workspace-type': { type: 'string' },
    'daemon-url': { type: 'string' }, 'config-file': { type: 'string' }, file: { type: 'string' },
    path: { type: 'string' },
    'build-id': { type: 'string' }, 'source-file': { type: 'string' }, 'recipe-file': { type: 'string' }, error: { type: 'string' },
    volatile: { type: 'string', multiple: true },
    url: { type: 'string' }, 'run-id': { type: 'string' }, 'instance-id': { type: 'string' },
    pnpm: { type: 'string' }, 'check-only': { type: 'boolean' },
    'scratch-id': { type: 'string' }, 'approval-id': { type: 'string' }, decision: { type: 'string' },
    'screenshot-file': { type: 'string' },
    json: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  const [action = 'status'] = positionals;
  if (values.help) {
    console.log('od dev-tools <status|prompt-preview|prompt-build|start|stop|restart|capture-cover|capture-offline-page|attach-preview|browser|begin-build|set-build-output|use-build|build-complete|build-failed> --task <id> --conversation <id> [--json]\n'
      + 'install-pnpm [--pnpm <executable-or-script>] [--check-only] [--json]   Validate project npm registries and install from the current package directory\n'
      + 'run-logged [--build-id <id>] [--json] -- <executable> [args...]   Run a daemon-owned process inside the current task and retain stdout/stderr; use --build-id for compile commands\n'
      + 'scratch-allocate [--json] | scratch-release --scratch-id <id> [--json]   Manage temporary files for the active Run\n'
      + 'request-file-delete --file <task-relative file> [--json]   Wait for a user decision in the active Run\n'
      + 'file-delete-approvals [--approval-id <id> --decision <approve|deny>] --task <id> --conversation <id> [--json]\n'
      + 'start --config-file <path|->   Built-in static JSON {static:true,cwd?,path?,spa?} or process JSON {command,args,cwd?,path?} with {port}\n'
      + 'build-complete --build-id <id> --file <path> [--source-file <entry>] [--recipe-file <path|->]   Register verified HTML and reusable {cwd,buildCommand,verifyCommand,configFiles?}\n'
      + 'build-failed --build-id <id> --error <reason>   Record a failed compilation\n'
      + 'attach-preview --url <local-http-url>   Connect an existing service without taking process ownership\n'
      + 'capture-offline-page --file <preview-dist/x.html> [--path <route>]   Convert the running preview page into an offline document\n'
      + 'browser --config-file <path|-> [--screenshot-file <new-png-path>]   Send a JSON operation to the current Run\'s task browser\n'
      + 'prompt-build   Start an offline HTML compilation attempt and return the build instructions\n'
      + 'begin-build --build-id <id> --file <output.html> --source-file <entry> [--volatile <untracked-path>...]   Capture inputs for the current build attempt\n'
      + 'set-build-output --build-id <id> --file <output.html>   Declare the final output location of an in-progress build\n'
      + 'use-build   Reuse the verified current build for this Run\n'
      + 'Optional: --workspace <id> --workspace-member <id> --workspace-type <personal|team> --daemon-url <url> --run-id <id> --instance-id <id>');
    return;
  }
  if (action === 'scratch-allocate' || action === 'scratch-release' || action === 'request-file-delete') {
    const { OD_DAEMON_URL: daemonUrl, OD_TOOL_TOKEN: token } = process.env;
    if (!daemonUrl || !token) throw new Error('This operation requires an active task Run');
    if (action === 'scratch-release' && !values['scratch-id']) throw new Error('scratch-release requires --scratch-id');
    if (action === 'request-file-delete' && !values.file) throw new Error('request-file-delete requires --file');
    const endpoint = action === 'request-file-delete' ? TASK_FILE_DELETE_REQUEST_API_PATH : TASK_SCRATCH_API_PATH;
    const body = action === 'scratch-allocate' ? { action: 'allocate' }
      : action === 'scratch-release' ? { action: 'release', id: values['scratch-id'] }
      : { file: values.file };
    const response = await fetch(new URL(endpoint, daemonUrl), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(110_000),
      headers: { 'Content-Type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const result = await response.json() as AgentToolApiResponse<TaskScratchResponse | TaskFileDeleteResult>;
    if ('error' in result) throw new Error(result.error.message);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    console.log(JSON.stringify(result, null, values.json ? undefined : 2));
    if ('outcome' in result && result.outcome !== 'deleted') process.exitCode = 1;
    return;
  }
  if (action === 'run-logged') {
    const separator = args.indexOf('--');
    const [command, ...commandArgs] = args.slice(separator + 1);
    if (separator < 0 || !command || positionals.length !== commandArgs.length + 2) {
      throw new Error('Usage: od dev-tools run-logged [--json] -- <executable> [args...]');
    }
    const daemonUrl = process.env.OD_DAEMON_URL;
    if (!daemonUrl) throw new Error('This operation requires an active task Run');
    const context = process.env.OD_DEVTOOLS_CONTEXT
      ? JSON.parse(process.env.OD_DEVTOOLS_CONTEXT) as Record<string, string> : {};
    if (!context.task || !context.conversation) {
      throw new Error('This operation requires task and conversation context');
    }
    const buildId = values['build-id']?.trim() || undefined;
    const scope = await requestTaskCommandLogScope();
    const response = await fetch(new URL(developerToolsApiPath(context.task, context.conversation), daemonUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: `Bearer ${process.env.OD_TOOL_TOKEN}` },
      body: JSON.stringify({ action: 'run-logged', command, args: commandArgs, cwd: process.cwd(), scope, ...(buildId ? { buildId } : {}) } satisfies DeveloperToolsAction),
    });
    const result = await response.json() as DeveloperToolsResponse & { error?: string | { message?: string } };
    if (!response.ok) {
      const message = typeof result.error === 'string' ? result.error : result.error?.message ?? `HTTP ${response.status}`;
      throw new Error(message);
    }
    const run = result.run;
    if (!run) throw new Error('Daemon did not return a logged command result');
    const output = values.json ? JSON.stringify(run) : [
      `Exit code: ${run.exitCode}${run.signal ? ` (${run.signal})` : ''}`,
      run.launchError,
      `stdout: ${run.stdout.file} (${run.stdout.bytes} bytes)`,
      run.stdout.tail,
      `stderr: ${run.stderr.file} (${run.stderr.bytes} bytes)`,
      run.stderr.tail,
    ].filter(Boolean).join('\n');
    await new Promise<void>((resolve, reject) => {
      process.stdout.write(output + '\n', (error) => error ? reject(error) : resolve());
    });
    process.exitCode = run.exitCode;
    return;
  }
  if (action === 'install-pnpm') {
    const exitCode = await installProjectPnpmDependencies({
      cwd: process.cwd(),
      ...(values.pnpm ? { pnpm: values.pnpm } : {}),
      ...(values['check-only'] ? { checkOnly: true } : {}),
      ...(values.json ? { outputToStderr: true } : {}),
    });
    if (values.json) console.log(JSON.stringify({ ok: exitCode === 0, exitCode }));
    process.exitCode = exitCode;
    return;
  }
  const context = process.env.OD_DEVTOOLS_CONTEXT ? JSON.parse(process.env.OD_DEVTOOLS_CONTEXT) as Record<string, string> : {};
  for (const [flag, field] of [['task', 'task'], ['conversation', 'conversation'], ['workspace', 'workspace'],
    ['workspace-member', 'member'], ['workspace-type', 'workspaceType'], ['daemon-url', 'daemonUrl']] as const) {
    const value = context[field];
    if (!values[flag] && value) values[flag] = value;
  }
  if (!values.task || !values.conversation) throw new Error('--task and --conversation are required');
  if (action === 'file-delete-approvals') {
    if (process.env.OD_TOOL_TOKEN) throw new Error('File deletion approvals must be decided by the user');
    const id = values['approval-id'];
    const decision = values.decision;
    if ((id || decision) && (!id || (decision !== 'approve' && decision !== 'deny'))) {
      throw new Error('Provide --approval-id and --decision <approve|deny> together');
    }
    const base = await resolveBase(values);
    const response = await fetch(new URL(taskFileApprovalsApiPath(values.task, values.conversation), base), {
      method: id ? 'POST' : 'GET',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        ...(process.env.OD_API_TOKEN ? { authorization: `Bearer ${process.env.OD_API_TOKEN}` } : {}),
        ...(values.workspace ? { 'x-od-workspace-id': values.workspace } : {}),
        ...(values['workspace-member'] ? { 'x-od-workspace-member-id': values['workspace-member'] } : {}),
        ...(values['workspace-type'] ? { 'x-od-workspace-type': values['workspace-type'] } : {}),
      },
      ...(id ? { body: JSON.stringify({ id, decision }) } : {}),
    });
    const result = await response.json() as AgentToolApiResponse<TaskFileDeleteApprovalsResponse | TaskFileDeleteResult>;
    if ('error' in result) throw new Error(result.error.message);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    console.log(JSON.stringify(result, null, values.json ? undefined : 2));
    return;
  }
  let body: DeveloperToolsAction | undefined;
  if (action === 'start') {
    if (!values['config-file']) throw new Error('start requires --config-file <path|->');
    body = { action, config: readJsonArgument(values['config-file']) };
  } else if (action === 'attach-preview') {
    if (!values.url) throw new Error('attach-preview requires --url');
    body = { action, url: values.url };
  } else if (action === 'browser') {
    if (!values['config-file'] || !process.env.OD_TOOL_TOKEN) throw new Error('Browser operations require --config-file and an active task Run');
    body = { action, command: readJsonArgument(values['config-file']) };
  } else if (action === 'begin-build') {
    if (!values['build-id']?.trim()) throw new Error('begin-build requires the --build-id from prompt-build.');
    if (!values.file || !values['source-file']) throw new Error('begin-build requires --file and --source-file');
    body = { action, file: values.file, sourceFile: values['source-file'], buildId: values['build-id'],
      ...(values.volatile?.length ? { volatile: values.volatile } : {}) };
  } else if (action === 'set-build-output') {
    if (!values['build-id']?.trim()) throw new Error('set-build-output requires the --build-id from prompt-build.');
    if (!values.file) throw new Error('set-build-output requires --file');
    body = { action, buildId: values['build-id'], file: values.file };
  } else if (action === 'build-complete') {
    if (!values.file || !values['build-id']) throw new Error('build-complete requires --file and --build-id');
    body = { action, file: values.file, buildId: values['build-id'], ...(values['source-file'] ? { sourceFile: values['source-file'] } : {}),
      ...(values['recipe-file'] ? { recipe: readJsonArgument(values['recipe-file']) } : {}) };
  } else if (action === 'build-failed') {
    if (!values['build-id'] || !values.error) throw new Error('build-failed requires --build-id and --error');
    body = { action, buildId: values['build-id'], error: values.error };
  } else if (action === 'capture-offline-page') {
    if (!values.file) throw new Error('capture-offline-page requires --file <preview-dist/xxx.html>');
    body = { action, file: values.file, ...(values.path ? { path: values.path } : {}) };
  } else if (action === 'stop' || action === 'restart' || action === 'prompt-preview'
    || action === 'prompt-build' || action === 'use-build' || action === 'capture-cover') body = { action };
  else if (action !== 'status') throw new Error(`Unknown dev-tools action: ${action}`);
  const runId = values['run-id'] ?? context.runId;
  if (body && runId) body.runId = runId;
  if (body && (body.action === 'stop' || body.action === 'restart') && values['instance-id']) body.instanceId = values['instance-id'];
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (process.env.OD_TOOL_TOKEN) headers.authorization = `Bearer ${process.env.OD_TOOL_TOKEN}`;
  if (values.workspace) headers['x-od-workspace-id'] = values.workspace;
  if (values['workspace-member']) headers['x-od-workspace-member-id'] = values['workspace-member'];
  if (values['workspace-type']) headers['x-od-workspace-type'] = values['workspace-type'];
  const base = (await resolveBase(values)).replace(/\/$/, '');
  const query = !body && values['run-id'] ? `?runId=${encodeURIComponent(values['run-id'])}` : '';
  const response = await fetch(`${base}${developerToolsApiPath(values.task, values.conversation)}${query}`, {
    method: body ? 'POST' : 'GET', headers, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (action === 'browser' && response.ok) {
    const { screenshot, ...result } = await response.json() as TaskBrowserResponse;
    const screenshotFile = values['screenshot-file'];
    if (screenshot && screenshotFile) writeFileSync(screenshotFile, Buffer.from(screenshot, 'base64'), { flag: 'wx' });
    console.log(JSON.stringify({ ...result, ...(screenshot ? screenshotFile ? { screenshotFile } : { screenshot } : {}) }, null, 2));
    if (result.state === 'unavailable') process.exitCode = 1;
    return;
  }
  const result = await response.json() as DeveloperToolsResponse & { error?: string | { message?: string; details?: { browserCode?: TaskBrowserErrorCode } } };
  if (!response.ok) {
    const message = typeof result.error === 'string' ? result.error : result.error?.message ?? `HTTP ${response.status}`;
    const code = typeof result.error === 'object' ? result.error?.details?.browserCode : undefined;
    if (action === 'browser' && values.json && code) {
      console.log(JSON.stringify({ code, message }));
      process.exitCode = 1;
      return;
    }
    throw new Error(message);
  }
  console.log(values.json ? JSON.stringify(result, null, 2)
    : result.prompt ?? JSON.stringify(result.capture ? { capture: result.capture, status: result.status } : result.status, null, 2));
  if (result.status.preview.state === 'failed' &&
      (action === 'start' || action === 'restart' || (action === 'prompt-preview' && !result.prompt))) process.exitCode = 1;
}
