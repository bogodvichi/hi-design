import { readFile, readdir, lstat, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { WORKSPACE_LIBRARY_MAX_BYTES, WORKSPACE_LIBRARY_REVISION_MAX_CHARS, type WorkspaceLibraryOperation, type WorkspaceLibraryListResponse, type WorkspaceLibraryBatchResponse, type WorkspaceLibraryReferenceResponse, type WorkspaceLibraryRevisionRequest, type WorkspaceLibraryRevisionResponse, type WorkspaceLibraryRevisionDraftRequest, type WorkspaceLibraryRevisionDraftResponse } from '@open-design/contracts';

export async function runWorkspaceLibraryCli(args: string[], resolveBase: (flags: Record<string, unknown>) => Promise<string>): Promise<void> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    workspace: { type: 'string' }, parent: { type: 'string' }, name: { type: 'string' }, query: { type: 'string' }, out: { type: 'string' },
    project: { type: 'string' }, member: { type: 'string' }, new: { type: 'string' }, 'prompt-file': { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' },
    generate: { type: 'boolean' }, conversation: { type: 'string' },
  } });
  const [command, ...inputs] = positionals;
  if (values.help || !command) {
    console.log('od project-library <list|upload|capture|mkdir|link|rename|move|delete|download|reference|revision|batch> --workspace <id> [--json]\n'
      + 'upload <file|directory>... [--parent <folder>]   Upload up to 100 MiB total\n'
      + 'capture <task-file>... --project <id> [--parent <folder>]   Add references to synced task files\n'
      + 'mkdir <name> [--parent <folder>]              Create a folder\n'
      + 'link <url> --name <name> [--parent <folder>]   Add an external link\n'
      + 'rename <id> --name <name>                    Rename a material\n'
      + 'move <id>... [--parent <folder>]              Move materials (omit parent for root)\n'
      + 'delete <id>...                              Permanently delete materials\n'
      + 'download <id> --out <file>                   Download a material\n'
      + 'reference <id>... --member <id> --project <id> | --new <name>\n'
      + 'revision <content> | --prompt-file <path|->   Append a manual revision record\n'
      + 'revision --generate --project <id> --conversation <id> --member <id>   Generate a draft without saving\n'
      + 'batch --prompt-file <path|->                Submit JSON {operations:[...]}');
    return;
  }
  if (!values.workspace) throw new Error('--workspace is required');
  const base = (await resolveBase(values)).replace(/\/$/, '');
  const url = `${base}/api/hdw/api/workspaces/${encodeURIComponent(values.workspace)}/library`;
  async function request<T>(target: string, init?: RequestInit): Promise<T> {
    const response = await fetch(target, init);
    const body = await response.json() as { error?: string };
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    return body as T;
  }
  if (command === 'list') {
    const body: WorkspaceLibraryListResponse = await request(`${url}?q=${encodeURIComponent(values.query || '')}`);
    console.log(JSON.stringify({ ...body, items: body.items.filter(item => item.matchesQuery !== false) }, null, 2)); return;
  }
  if (command === 'revision') {
    if (values.generate) {
      if (!values.project || !values.conversation || !values.member) throw new Error('revision --generate requires --project, --conversation and --member');
      const body: WorkspaceLibraryRevisionDraftRequest = { workspaceId: values.workspace, conversationId: values.conversation };
      const result: WorkspaceLibraryRevisionDraftResponse = await request(`${base}/api/projects/${encodeURIComponent(values.project)}/library-revision-draft`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-od-workspace-id': values.workspace, 'x-od-workspace-member-id': values.member, 'x-od-workspace-type': 'team' }, body: JSON.stringify(body),
      });
      console.log(JSON.stringify(result, null, 2)); return;
    }
    const content = (values['prompt-file'] ? values['prompt-file'] === '-' ? readFileSync(0, 'utf8') : await readFile(values['prompt-file'], 'utf8') : inputs.join(' ')).trim();
    if (!content) throw new Error('revision requires content or --prompt-file');
    if (content.length > WORKSPACE_LIBRARY_REVISION_MAX_CHARS) throw new Error(`revision supports up to ${WORKSPACE_LIBRARY_REVISION_MAX_CHARS} characters`);
    const body: WorkspaceLibraryRevisionRequest = { content };
    const result: WorkspaceLibraryRevisionResponse = await request(`${url}/revisions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    console.log(JSON.stringify(result, null, 2)); return;
  }
  if (command === 'download') {
    if (!inputs[0] || !values.out) throw new Error('download requires an id and --out');
    const response = await fetch(`${url}/${encodeURIComponent(inputs[0])}/content?download=1`);
    if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
    await writeFile(values.out, Buffer.from(await response.arrayBuffer()), { flag: 'wx' });
    console.log(JSON.stringify({ ok: true, file: values.out })); return;
  }
  if (command === 'reference') {
    if (!values.member || (!values.project && !values.new) || !inputs.length) throw new Error('reference requires --member, material ids, and --project or --new');
    const headers = { 'Content-Type': 'application/json', 'x-od-workspace-id': values.workspace, 'x-od-workspace-member-id': values.member, 'x-od-workspace-type': 'team' };
    const created = values.new ? await request<{ project: { id: string }; conversationId: string }>(`${base}/api/projects`, { method: 'POST', headers, body: JSON.stringify({ id: randomUUID(), name: values.new, skillId: null, designSystemId: null, metadata: { kind: 'prototype' } }) }) : null;
    const projectId = created?.project.id ?? values.project!;
    const result: WorkspaceLibraryReferenceResponse = await request(`${base}/api/projects/${encodeURIComponent(projectId)}/library-references`, { method: 'POST', headers, body: JSON.stringify({ workspaceId: values.workspace, itemIds: inputs }) });
    console.log(JSON.stringify({ ...result, projectId, conversationId: created?.conversationId ?? null }, null, 2));
    if (result.results.some((item: { ok: boolean }) => !item.ok)) process.exitCode = 1;
    return;
  }
  const operations: WorkspaceLibraryOperation[] = [];
  const data = new FormData();
  const parentId = values.parent || null;
  if (command === 'upload') {
    if (!inputs.length) throw new Error('upload requires at least one file or directory');
    let total = 0;
    const pending: Array<{ id: string; file: string; name: string }> = [];
    async function visit(file: string, parentId: string | null) {
      const info = await lstat(file);
      if (info.isSymbolicLink()) throw new Error('Symbolic links are not supported for library uploads');
      const id = randomUUID();
      const name = path.basename(file);
      if (info.isDirectory()) {
        operations.push({ action: 'create', id, parentId, name, kind: 'folder' });
        for (const entry of await readdir(file)) await visit(path.join(file, entry), id);
      } else if (info.isFile()) {
        total += info.size;
        if (total > WORKSPACE_LIBRARY_MAX_BYTES) throw new Error('The combined upload exceeds 100 MiB');
        operations.push({ action: 'create', id, parentId, name, kind: 'file', fileKey: id });
        pending.push({ id, file, name });
      }
    }
    for (const file of inputs) await visit(file, parentId);
    for (const entry of pending) data.append(entry.id, new File([await readFile(entry.file)], entry.name));
  } else if (command === 'capture') {
    const taskId = values.project;
    if (!taskId || !inputs.length) throw new Error('capture requires task file paths and --project');
    for (const file of inputs) operations.push({ action: 'create', id: randomUUID(), parentId, name: path.posix.basename(file), kind: 'reference', taskFile: { taskId, path: file } });
  } else if (command === 'mkdir') operations.push({ action: 'create', id: randomUUID(), parentId, name: inputs[0] || '', kind: 'folder' });
  else if (command === 'link') operations.push({ action: 'create', id: randomUUID(), parentId, name: values.name || '', kind: 'link', url: inputs[0] || '' });
  else if (command === 'rename') operations.push({ action: 'rename', id: inputs[0] || '', name: values.name || '' });
  else if (command === 'move') inputs.forEach(id => operations.push({ action: 'move', id, parentId }));
  else if (command === 'delete') inputs.forEach(id => operations.push({ action: 'delete', id }));
  else if (command === 'batch' && values['prompt-file']) {
    const text = values['prompt-file'] === '-' ? readFileSync(0, 'utf8') : await readFile(values['prompt-file'], 'utf8');
    operations.push(...JSON.parse(text).operations);
  } else throw new Error('Unknown command or missing --prompt-file; use --help');
  data.append('operations', JSON.stringify(operations));
  const result: WorkspaceLibraryBatchResponse = await request(`${url}/batch`, { method: 'POST', body: data });
  console.log(JSON.stringify(result, null, 2));
  if (result.results.some((item: { ok: boolean }) => !item.ok)) process.exitCode = 1;
}
