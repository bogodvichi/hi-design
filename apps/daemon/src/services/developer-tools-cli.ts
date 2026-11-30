import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { developerToolsApiPath, type DeveloperToolsAction, type DeveloperToolsResponse } from '@open-design/contracts';
import { installProjectPnpmDependencies } from './developer-pnpm.js';
import { requestTaskCommandLogScope, runTaskCommandWithLogs } from './task-command-logs.js';

export async function runDeveloperToolsCli(args: string[], resolveBase: (flags: Record<string, unknown>) => Promise<string>): Promise<void> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    task: { type: 'string' }, conversation: { type: 'string' }, workspace: { type: 'string' },
    'workspace-member': { type: 'string' }, 'workspace-type': { type: 'string' },
    'daemon-url': { type: 'string' }, 'config-file': { type: 'string' }, file: { type: 'string' },
    'build-id': { type: 'string' }, 'source-file': { type: 'string' }, error: { type: 'string' },
    url: { type: 'string' }, 'run-id': { type: 'string' }, 'instance-id': { type: 'string' },
    pnpm: { type: 'string' }, 'check-only': { type: 'boolean' },
    json: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  const [action = 'status'] = positionals;
  if (values.help) {
    console.log('od dev-tools <status|prompt-preview|prompt-build|start|stop|restart|attach-preview|begin-build|use-build|build-complete|build-failed> --task <id> --conversation <id> [--json]\n'
      + 'install-pnpm [--pnpm <executable-or-script>] [--check-only] [--json]   Validate project npm registries and install from the current package directory\n'
      + 'run-logged [--json] -- <executable> [args...]   Run inside the current task and retain stdout/stderr in the active Run\n'
      + 'start --config-file <path|->   JSON {command,args,cwd?,path?}, args contain {port}\n'
      + 'build-complete --build-id <id> --file <path> [--source-file <entry>]   Register verified standalone HTML\n'
      + 'build-failed --build-id <id> --error <reason>   Record a failed compilation\n'
      + 'attach-preview --url <local-http-url>   Connect an existing service without taking process ownership\n'
      + 'begin-build --file <output.html> --source-file <entry>   Capture inputs before compiling/verifying\n'
      + 'use-build   Reuse the verified current build for this Run\n'
      + 'Optional: --workspace <id> --workspace-member <id> --workspace-type <personal|team> --daemon-url <url> --run-id <id> --instance-id <id>');
    return;
  }
  if (action === 'run-logged') {
    const separator = args.indexOf('--');
    const [command, ...commandArgs] = args.slice(separator + 1);
    if (separator < 0 || !command || positionals.length !== commandArgs.length + 2) {
      throw new Error('Usage: od dev-tools run-logged [--json] -- <executable> [args...]');
    }
    const result = await runTaskCommandWithLogs({
      command, args: commandArgs, cwd: process.cwd(), scope: await requestTaskCommandLogScope(),
    });
    const output = values.json ? JSON.stringify(result) : [
      `Exit code: ${result.exitCode}${result.signal ? ` (${result.signal})` : ''}`,
      result.launchError,
      `stdout: ${result.stdout.file} (${result.stdout.bytes} bytes)`,
      result.stdout.tail,
      `stderr: ${result.stderr.file} (${result.stderr.bytes} bytes)`,
      result.stderr.tail,
    ].filter(Boolean).join('\n');
    await new Promise<void>((resolve, reject) => {
      process.stdout.write(output + '\n', (error) => error ? reject(error) : resolve());
    });
    process.exitCode = result.exitCode;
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
  let body: DeveloperToolsAction | undefined;
  if (action === 'start') {
    if (!values['config-file']) throw new Error('start requires --config-file <path|->');
    body = { action, config: JSON.parse(readFileSync(values['config-file'] === '-' ? 0 : values['config-file'], 'utf8')) };
  } else if (action === 'attach-preview') {
    if (!values.url) throw new Error('attach-preview requires --url');
    body = { action, url: values.url };
  } else if (action === 'begin-build') {
    if (!values.file || !values['source-file']) throw new Error('begin-build requires --file and --source-file');
    body = { action, file: values.file, sourceFile: values['source-file'], ...(values['build-id'] ? { buildId: values['build-id'] } : {}) };
  } else if (action === 'build-complete') {
    if (!values.file || !values['build-id']) throw new Error('build-complete requires --file and --build-id');
    body = { action, file: values.file, buildId: values['build-id'], ...(values['source-file'] ? { sourceFile: values['source-file'] } : {}) };
  } else if (action === 'build-failed') {
    if (!values['build-id'] || !values.error) throw new Error('build-failed requires --build-id and --error');
    body = { action, buildId: values['build-id'], error: values.error };
  } else if (action === 'stop' || action === 'restart' || action === 'prompt-preview' || action === 'prompt-build' || action === 'use-build') body = { action };
  else if (action !== 'status') throw new Error(`Unknown dev-tools action: ${action}`);
  const runId = values['run-id'] ?? context.runId;
  if (body && runId) body.runId = runId;
  if (body && (body.action === 'stop' || body.action === 'restart') && values['instance-id']) body.instanceId = values['instance-id'];
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (values.workspace) headers['x-od-workspace-id'] = values.workspace;
  if (values['workspace-member']) headers['x-od-workspace-member-id'] = values['workspace-member'];
  if (values['workspace-type']) headers['x-od-workspace-type'] = values['workspace-type'];
  const base = (await resolveBase(values)).replace(/\/$/, '');
  const query = !body && values['run-id'] ? `?runId=${encodeURIComponent(values['run-id'])}` : '';
  const response = await fetch(`${base}${developerToolsApiPath(values.task, values.conversation)}${query}`, {
    method: body ? 'POST' : 'GET', headers, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json() as DeveloperToolsResponse & { error?: string | { message?: string } };
  if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : result.error?.message ?? `HTTP ${response.status}`);
  console.log(values.json ? JSON.stringify(result, null, 2) : result.prompt ?? JSON.stringify(result.status, null, 2));
  if (result.status.preview.state === 'failed' && (action === 'start' || action === 'restart')) process.exitCode = 1;
}
