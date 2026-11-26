import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import {
  WORKSPACE_OVERVIEW_SHARE_API_PATH,
  WORKSPACE_OVERVIEW_SHARE_TARGET,
  workspaceOverviewApiPath,
  type HdwRuntimeConfigResponse,
  type WorkspaceOverviewResponse,
  type WorkspaceOverviewSaveRequest,
  type WorkspaceOverviewShareLink,
  type WorkspaceOverviewShareTarget,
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
    console.log('od project-overview <list|sources [taskId]|save|preview <referenceId>|share <create|get|revoke>> --workspace <id> [--json]\n'
      + '  save --prompt-file <path|->    Save {revision,items,folderSequence} from list\n'
      + '  preview <referenceId>         Resolve the access-checked content URL');
    return;
  }
  if (!values.workspace) throw new Error('--workspace is required');
  const base = (await resolveBase(values)).replace(/\/$/, '');
  const url = `${base}${workspaceOverviewApiPath(values.workspace)}`;
  async function request<T>(target: string, init?: RequestInit): Promise<T> {
    const response = await fetch(target, init);
    const payload = await response.json() as { code?: number; error?: string | { code?: string } };
    if (!response.ok || (typeof payload.code === 'number' && payload.code !== 0)) {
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
  } else if (command === 'share' && (value === 'create' || value === 'get' || value === 'revoke')) {
    const target: WorkspaceOverviewShareTarget = {
      target_type: WORKSPACE_OVERVIEW_SHARE_TARGET,
      workspace_id: values.workspace,
    };
    if (value !== 'revoke') {
      const config = await request<HdwRuntimeConfigResponse>(`${base}/api/hdw/runtime-config`);
      target.public_base = config.sharePublicBase;
    }
    const shareUrl = `${base}${WORKSPACE_OVERVIEW_SHARE_API_PATH}`;
    if (value === 'create') {
      const response = await request<{ data: WorkspaceOverviewShareLink }>(`${shareUrl}/generate`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(target),
      });
      result = response.data;
    } else {
      const response = await request<{ data: WorkspaceOverviewShareLink | { deleted: true } | null }>(
        `${shareUrl}?${new URLSearchParams({ ...target })}`, { method: value === 'revoke' ? 'DELETE' : 'GET' });
      result = response.data;
    }
  } else {
    throw new Error('Unknown command or missing argument. See od project-overview --help');
  }
  console.log(JSON.stringify(result, null, 2));
}
