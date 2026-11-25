import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import {
  workspaceOverviewApiPath,
  type WorkspaceOverviewResponse,
  type WorkspaceOverviewSaveRequest,
} from '@open-design/contracts';

export async function runWorkspaceOverviewCli(
  args: string[],
  resolveBase: (flags: Record<string, unknown>) => Promise<string>,
) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    workspace: { type: 'string' }, 'prompt-file': { type: 'string' }, json: { type: 'boolean' },
    help: { type: 'boolean' },
  } });
  const [command, value] = positionals;
  if (!command || values.help) {
    console.log('od project-overview <list|sources [taskId]|save|preview <referenceId>> --workspace <id> [--json]\n'
      + '  save --prompt-file <path|->    Save {revision,items,folderSequence} from list\n'
      + '  preview <referenceId>         Resolve the access-checked content URL');
    return;
  }
  if (!values.workspace) throw new Error('--workspace is required');
  const base = (await resolveBase(values)).replace(/\/$/, '');
  const url = `${base}${workspaceOverviewApiPath(values.workspace)}`;
  async function request<T>(target: string, init?: RequestInit): Promise<T> {
    const response = await fetch(target, init);
    const payload = await response.json() as { error?: string | { code?: string } };
    if (!response.ok) {
      const code = typeof payload.error === 'string' ? payload.error : payload.error?.code;
      throw new Error(code ?? `HTTP ${response.status}`);
    }
    return payload as T;
  }
  let result: unknown;
  if (command === 'list') {
    result = await request(url);
  } else if (command === 'sources') {
    result = await request(`${url}/sources${value ? '/' + encodeURIComponent(value) : ''}`);
  } else if (command === 'save' && values['prompt-file']) {
    const input = JSON.parse(readFileSync(values['prompt-file'] === '-' ? 0 : values['prompt-file'], 'utf8')) as WorkspaceOverviewSaveRequest;
    const body = { ...input, requestId: input.requestId ?? randomUUID() };
    result = await request(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } else if (command === 'preview' && value) {
    const overview = await request<WorkspaceOverviewResponse>(url);
    const item = overview.items.find(item => item.id === value && item.kind === 'reference');
    const source = overview.sources.find(source => source.id === item?.sourceId);
    if (!source) throw new Error('Source file unavailable');
    result = { ...source, url: `${url}/references/${encodeURIComponent(value)}/content/${source.path.split('/').map(encodeURIComponent).join('/')}` };
  } else {
    throw new Error('Unknown command or missing argument. See od project-overview --help');
  }
  console.log(JSON.stringify(result, null, 2));
}
