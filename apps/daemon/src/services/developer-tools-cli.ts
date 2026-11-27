import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { developerToolsApiPath, type DeveloperToolsAction, type DeveloperToolsResponse } from '@open-design/contracts';

export async function runDeveloperToolsCli(args: string[], resolveBase: (flags: Record<string, unknown>) => Promise<string>): Promise<void> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    task: { type: 'string' }, conversation: { type: 'string' }, workspace: { type: 'string' },
    'workspace-member': { type: 'string' }, 'workspace-type': { type: 'string' },
    'daemon-url': { type: 'string' }, 'config-file': { type: 'string' }, file: { type: 'string' },
    'build-id': { type: 'string' }, 'source-file': { type: 'string' }, error: { type: 'string' },
    json: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  const [action = 'status'] = positionals;
  if (values.help) {
    console.log('od dev-tools <status|prompt-preview|prompt-build|start|stop|restart|build-complete|build-failed> --task <id> --conversation <id> [--json]\n'
      + 'start --config-file <path|->   JSON {command,args,cwd?,path?}, args contain {port}\n'
      + 'build-complete --build-id <id> --file <path> [--source-file <entry>]   Register verified standalone HTML\n'
      + 'build-failed --build-id <id> --error <reason>   Record a failed compilation\n'
      + 'Optional: --workspace <id> --workspace-member <id> --workspace-type <personal|team> --daemon-url <url>');
    return;
  }
  if (!values.task || !values.conversation) throw new Error('--task and --conversation are required');
  let body: DeveloperToolsAction | undefined;
  if (action === 'start') {
    if (!values['config-file']) throw new Error('start requires --config-file <path|->');
    body = { action, config: JSON.parse(readFileSync(values['config-file'] === '-' ? 0 : values['config-file'], 'utf8')) };
  } else if (action === 'build-complete') {
    if (!values.file || !values['build-id']) throw new Error('build-complete requires --file and --build-id');
    body = { action, file: values.file, buildId: values['build-id'], ...(values['source-file'] ? { sourceFile: values['source-file'] } : {}) };
  } else if (action === 'build-failed') {
    if (!values['build-id'] || !values.error) throw new Error('build-failed requires --build-id and --error');
    body = { action, buildId: values['build-id'], error: values.error };
  } else if (action === 'stop' || action === 'restart' || action === 'prompt-preview' || action === 'prompt-build') body = { action };
  else if (action !== 'status') throw new Error(`Unknown dev-tools action: ${action}`);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (values.workspace) headers['x-od-workspace-id'] = values.workspace;
  if (values['workspace-member']) headers['x-od-workspace-member-id'] = values['workspace-member'];
  if (values['workspace-type']) headers['x-od-workspace-type'] = values['workspace-type'];
  const base = (await resolveBase(values)).replace(/\/$/, '');
  const response = await fetch(`${base}${developerToolsApiPath(values.task, values.conversation)}`, {
    method: body ? 'POST' : 'GET', headers, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json() as DeveloperToolsResponse & { error?: string | { message?: string } };
  if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : result.error?.message ?? `HTTP ${response.status}`);
  console.log(values.json ? JSON.stringify(result, null, 2) : result.prompt ?? JSON.stringify(result.status, null, 2));
  if (result.status.preview.state === 'failed' && (action === 'start' || action === 'restart')) process.exitCode = 1;
}
