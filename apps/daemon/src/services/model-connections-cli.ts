import { readFile } from 'node:fs/promises';
import type { ConversationExecutionSelection } from '@open-design/contracts';

interface ModelCommandFlags {
  file?: string;
  task?: string;
  conversation?: string;
  agent?: string;
  connection?: string;
  model?: string;
  reasoning?: string;
}

export async function runModelConnectionCommand(
  subcommand: string | undefined,
  id: string | undefined,
  flags: ModelCommandFlags,
  getDaemonUrl: () => Promise<string>,
  workspaceHeaders: Record<string, string> = {},
): Promise<void> {
  let route = '/api/model-connections';
  let method = 'GET';
  let body: unknown;
  if (subcommand === 'memory') {
    route = '/api/memory/config';
    if (flags.file) { method = 'PATCH'; body = JSON.parse(await readFile(flags.file, 'utf8')); }
    else route = '/api/memory';
  } else if (subcommand === 'save' || subcommand === 'remove') {
    if (!id || id.startsWith('-'))
      throw new Error('A connection ID is required');
    route += `/${encodeURIComponent(id)}`;
    method = subcommand === 'save' ? 'PUT' : 'DELETE';
    if (subcommand === 'save') {
      if (!flags.file)
        throw new Error('Use --file <json> to configure a connection');
      body = JSON.parse(await readFile(flags.file, 'utf8'));
    }
  } else if (subcommand === 'test') {
    if (!id || id.startsWith('-'))
      throw new Error('A connection ID is required');
    route += `/${encodeURIComponent(id)}/test`;
    method = 'POST';
  } else if (subcommand === 'key' || subcommand === 'preset') {
    if (!id || id.startsWith('-')) throw new Error('A provider or connection ID is required');
    if (subcommand === 'key') {
      route += `/${encodeURIComponent(id)}/key`;
      method = 'POST';
    } else {
      route += `/preset-models?provider=${encodeURIComponent(id)}`;
    }
  } else if (subcommand === 'select') {
    if (!flags.task || !flags.conversation)
      throw new Error('Both --task and --conversation are required');
    if (Boolean(flags.agent) === Boolean(flags.connection))
      throw new Error('Choose exactly one of --agent or --connection');
    if (flags.connection && !flags.model)
      throw new Error('An API connection requires --model');
    const selection: ConversationExecutionSelection = flags.connection
      ? { kind: 'api', connectionId: flags.connection, model: flags.model! }
      : {
          kind: 'cli',
          agentId: flags.agent!,
          ...(flags.reasoning ? { reasoning: flags.reasoning } : {}),
          ...(flags.model ? { model: flags.model } : {}),
        };
    route = `/api/projects/${encodeURIComponent(flags.task)}/conversations/${encodeURIComponent(flags.conversation)}`;
    method = 'PATCH';
    body = { executionSelection: selection };
  } else if (subcommand === 'list') {
    if (id) route += `/${encodeURIComponent(id)}/models`;
  } else {
    console.log(
      'od models memory [--file <json>] | list [connection-id] | preset <provider-id> | key <connection-id> | test <id> | save <id> --file <json> | remove <id> | select --task <id> --conversation <id> (--agent <id> | --connection <id> --model <id>) [--json]',
    );
    return;
  }
  const base = (await getDaemonUrl()).replace(/\/$/, '');
  const response = await fetch(base + route, {
    method,
    headers: { 'content-type': 'application/json', ...workspaceHeaders },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(JSON.stringify(data));
  console.log(JSON.stringify(data, null, 2));
}
