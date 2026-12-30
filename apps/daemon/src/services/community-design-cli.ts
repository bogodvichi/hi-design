import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type {
  CommunityTemplateContextRequest, CommunityTemplateContextResponse,
  CommunityTemplateRemixRequest, CommunityTemplateRemixResponse,
  CommunityDesignCancelRequest, CommunityDesignCancelResponse, CommunityDesignRequest, CommunityDesignResponse, ProjectPublishCommunityRequest, ProjectPublishCommunityResponse,
} from '@open-design/contracts';

export async function runCommunityDesignCli(args: string[], resolveBase: (flags: Record<string, unknown>) => Promise<string>) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    template: { type: 'string' }, version: { type: 'string' }, mode: { type: 'string' },
    workspace: { type: 'string' }, member: { type: 'string' },
    'analysis-id': { type: 'string' }, conversation: { type: 'string' }, task: { type: 'string' }, entry: { type: 'string' }, title: { type: 'string' },
    description: { type: 'string' }, notes: { type: 'string' }, 'prompt-file': { type: 'string' },
    'daemon-url': { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  const [action] = positionals;
  const usage = 'od community-design analyze --task <id> [--analysis-id <id>] [--conversation <id>] [--entry <file>] [--json]\n'
    + 'od community-design cancel --analysis-id <id> [--json]\n'
    + 'od community-design publish --task <id> [--conversation <id>] [--workspace <id> --member <id>] --title <title> [--description <text>] [--entry <file>] '
    + '[--notes <text> | --prompt-file <path|->] [--json]\nWithout notes, publishing starts background analysis.\n'
    + 'od community-design context --template <name> --version <version> --mode reference|reuse [--json]\n'
    + 'od community-design reuse --template <name> --version <version> [--json]';
  if (values.help) return console.log(usage);
  const analysisId = values['analysis-id'];
  if (action === 'cancel') {
    if (!analysisId || positionals.length !== 1) throw new Error(usage);
    const url = new URL('/api/community/design-analysis/cancel', await resolveBase(values));
    const response = await fetch(url.href, {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ analysisId } satisfies CommunityDesignCancelRequest),
    });
    if (!response.ok) throw new Error('Design cancellation failed (HTTP ' + response.status + ')');
    const result = await response.json() as CommunityDesignCancelResponse;
    return console.log(values.json ? JSON.stringify(result) : result.cancelled ? 'Cancelled' : 'No active analysis');
  }
  if (action === 'context' || action === 'reuse') {
    const { template, version, mode } = values;
    if (positionals.length !== 1 || !template?.trim() || !version?.trim()) throw new Error(usage);
    let body: CommunityTemplateContextRequest | CommunityTemplateRemixRequest;
    if (action === 'context') {
      if (mode !== 'reference' && mode !== 'reuse') throw new Error(usage);
      body = { version, mode };
    } else {
      if (mode !== undefined || values['prompt-file'] !== undefined || values.notes !== undefined) throw new Error(usage);
      body = { version };
    }
    const operation = action === 'context' ? 'design-context' : 'remix';
    const url = new URL(`/api/marketplaces/hdw-community/plugins/${encodeURIComponent(template)}/${operation}`, await resolveBase(values));
    const response = await fetch(url.href, {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`Community ${action} failed (HTTP ${response.status})`);
    const result = await response.json() as CommunityTemplateContextResponse | CommunityTemplateRemixResponse;
    if (values.json) return console.log(JSON.stringify(result));
    return console.log('template' in result ? result.template.snapshotId : `${result.project.id}\t${result.conversationId}`);
  }
  if (!values.task || !['analyze', 'publish'].includes(action ?? '') || positionals.length !== 1
    || (action === 'publish' && !values.title?.trim())
    || (values.notes !== undefined && values['prompt-file'] !== undefined)) throw new Error(usage);
  if (Boolean(values.workspace) !== Boolean(values.member)) throw new Error(usage);
  const file = values['prompt-file'];
  const notes = file === undefined ? values.notes : readFileSync(file === '-' ? 0 : file, 'utf8');
  const entry = { ...(values.entry ? { entryFile: values.entry } : {}), ...(values.conversation ? { conversationId: values.conversation } : {}) };
  const body: CommunityDesignRequest | ProjectPublishCommunityRequest = action === 'analyze'
    ? { analysisId: analysisId ?? randomUUID(), ...entry }
    : { title: values.title!, description: values.description ?? '', ...entry,
        ...(notes === undefined ? { designAnalysisId: randomUUID() } : { designNotes: notes }) };
  const url = new URL('/api/projects/' + encodeURIComponent(values.task) + '/'
    + (action === 'analyze' ? 'community-design' : 'publish-community'), await resolveBase(values));
  const response = await fetch(url.href, {
    method: 'POST', redirect: 'error', headers: {
      'Content-Type': 'application/json',
      ...(values.workspace && values.member ? {
        'x-od-workspace-id': values.workspace, 'x-od-workspace-member-id': values.member,
      } : {}),
    }, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Community ${action} failed (HTTP ${response.status})`);
  if (response.status === 204) return console.log(values.json ? JSON.stringify({ cancelled: true }) : 'Cancelled');
  const result = await response.json() as CommunityDesignResponse | ProjectPublishCommunityResponse;
  console.log(values.json ? JSON.stringify(result) : 'designNotes' in result ? result.designNotes : result.name);
}
