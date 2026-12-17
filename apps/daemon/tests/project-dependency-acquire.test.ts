import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import type { AcquireTaskDependencyResponse, EnterpriseGitTaskDependencySource, Project, TaskDependenciesResponse, TaskContextResponse } from '@open-design/contracts';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ signedIn: true, account: 'fixture-account', identity: null as (() => string | null) | null, public: true, repositoryReadable: true, rawReads: 0, abortedReads: 0, block: false, onRead: null as (() => void) | null }));
vi.mock('../src/http/hik_logins/hicoo.js', async original => ({
  ...await original<typeof import('../src/http/hik_logins/hicoo.js')>(),
  readSsoConfigFile: () => state.signedIn ? { username: state.account, cookies: [{ name: 'fixture-session', value: 'fixture', domain: 'sso.hikvision.com' }] } : null,
}));
vi.mock('../src/collab/task-dependency-authority.js', async original => {
  const actual = await original<typeof import('../src/collab/task-dependency-authority.js')>();
  return { ...actual, createTaskDependencyAccess: (input: Parameters<typeof actual.createTaskDependencyAccess>[0]) => {
    state.identity = input.identity;
    return actual.createTaskDependencyAccess(input);
  } };
});
vi.mock('../src/integrations/enterprise-git-resources.js', async original => {
  const actual = await original<typeof import('../src/integrations/enterprise-git-resources.js')>();
  return { ...actual, createEnterpriseGitResources: (dataDir: string) => actual.createEnterpriseGitResources(dataDir, {
    request: async (method, url, signal) => {
      const body = Buffer.from('window.platformRuntime = "fixed-v1";');
      const sourcePath = 'assets/runtime.js';
      const result = (value: unknown) => ({ status: 200, headers: {}, body: Buffer.from(JSON.stringify(value)) });
      if (url.includes('/repository/branches?per_page=1')) return state.public && state.repositoryReadable ? result([]) : { status: 403, headers: {}, body: Buffer.alloc(0) };
      if (url.includes('/repository/commits/')) return result({ id: 'a'.repeat(40) });
      if (!url.includes('/repository/files/')) return result({ path_with_namespace: 'team/runtime', visibility: state.public ? 'public' : 'private' });
      expect(url).toContain(encodeURIComponent(sourcePath));
      expect(new URL(url).searchParams.get('ref')).toBe('a'.repeat(40));
      if (method === 'HEAD') return { status: 200, body: Buffer.alloc(0), headers: { 'x-gitlab-size': String(body.length), 'x-gitlab-commit-id': 'a'.repeat(40), 'x-gitlab-blob-id': createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex') } };
      state.rawReads++;
      if (state.block) {
        state.onRead?.();
        return new Promise((_resolve, reject) => {
          if (signal?.aborted) reject(new Error('canceled'));
          else signal?.addEventListener('abort', () => { state.abortedReads++; reject(new Error('canceled')); }, { once: true });
        });
      }
      return { status: 200, headers: {}, body };
    },
  }) };
});
vi.mock('../src/integrations/static-web-resources.js', async original => {
  const actual = await original<typeof import('../src/integrations/static-web-resources.js')>();
  return { ...actual, createStaticWebResources: (dataDir: string) => actual.createStaticWebResources(dataDir, {
    request: async (method, url) => ({ status: state.repositoryReadable ? 200 : 403, headers: { etag: '"fixture-static"' },
      body: method === 'HEAD' ? Buffer.alloc(0) : url.endsWith('/theme.css') ? Buffer.from('@font-face{src:url("fonts/fixture.woff")}') : Buffer.from('window.staticRuntime = true;') }),
  }) };
});
import { startServer } from '../src/server.js';
import { getProject, openDatabase, updateProject } from '../src/db.js';
import { PROJECT_CONTEXT_TOOL_ENDPOINT, PROJECT_DEPENDENCY_ACQUIRE_TOOL_ENDPOINT, toolTokenRegistry } from '../src/tool-tokens.js';

let server: http.Server;
let baseUrl: string;
const tasks: string[] = [];
const source: EnterpriseGitTaskDependencySource = { provider: 'enterprise-git', origin: 'https://iris.hikvision.com.cn', repository: 'team/runtime', revision: 'a'.repeat(40) };
const request = { source, files: ['assets/runtime.js'] };
beforeAll(async () => {
  const started = await startServer({ port: 0, returnServer: true }) as { server: http.Server; url: string };
  server = started.server; baseUrl = started.url;
});
afterEach(() => {
  state.signedIn = true;
  state.account = 'fixture-account';
  state.public = true;
  state.repositoryReadable = true;
  state.block = false;
  state.onRead = null;
});
afterAll(async () => {
  for (const task of tasks) await fetch(`${baseUrl}/api/projects/${task}`, { method: 'DELETE' }).catch(() => {});
  await new Promise<void>(resolve => server.close(() => resolve()));
});
async function task() {
  const id = `acquire-${randomUUID()}`;
  const response = await fetch(`${baseUrl}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, name: 'Runtime acquisition fixture' }) });
  expect(response.status).toBe(200); tasks.push(id); return id;
}
const acquire = (id: string, body: unknown = request, signal?: AbortSignal) => fetch(`${baseUrl}/api/projects/${id}/dependencies/acquire`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });

it('acquires static web assets as pinned hidden runtime files and preserves them through export', async () => {
  const id = await task();
  const result = await acquire(id, { source: { provider: 'static-web', baseUrl: 'https://pixso.hikvision.com.cn/fixture/assets' }, files: ['runtime.js', 'theme.css'] });
  expect(result.status).toBe(200);
  const { dependency } = await result.json() as AcquireTaskDependencyResponse;
  expect(dependency.root).toMatch(/^\.od-resources\/web-/);
  expect(dependency.source?.provider).toBe('static-web');
  expect(dependency.files.map(file => file.path)).toEqual(['fonts/fixture.woff', 'runtime.js', 'theme.css']);
  await fetch(`${baseUrl}/api/projects/${id}/files`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'index.html', content: `<link rel="stylesheet" href="${dependency.root}/theme.css"><h1>Static resource</h1><script src="${dependency.root}/runtime.js"></script>` }) });
  const listing = await (await fetch(`${baseUrl}/api/projects/${id}/files`)).json() as { files: { name: string }[] };
  expect(listing.files.map(file => file.name)).toEqual(['index.html']);
  const exported = await fetch(`${baseUrl}/api/projects/${id}/archive`);
  expect(exported.status).toBe(200);
  const zip = await JSZip.loadAsync(await exported.arrayBuffer());
  expect(await zip.file(dependency.root + '/runtime.js')!.async('string')).toBe('window.staticRuntime = true;');
  expect(zip.file(dependency.root + '/fonts/fixture.woff')).not.toBeNull();
  await rm(path.join(process.env.OD_DATA_DIR!, 'projects', id, dependency.root), { recursive: true });
  expect(await (await fetch(`${baseUrl}/api/projects/${id}/raw/${dependency.root}/runtime.js`)).text()).toBe('window.staticRuntime = true;');
  const form = new FormData(); form.set('file', new Blob([await zip.generateAsync({ type: 'uint8array' })], { type: 'application/zip' }), 'static.zip');
  const imported = await fetch(`${baseUrl}/api/import/project-zip`, { method: 'POST', body: form });
  expect(imported.status).toBe(200);
  const copy = (await imported.json() as { project: Project }).project; tasks.push(copy.id);
  expect(copy.metadata?.runtimeDependencies).toEqual([dependency]);
  state.repositoryReadable = false;
  expect((await fetch(`${baseUrl}/api/projects/${id}/raw/${dependency.root}/runtime.js`)).status).toBe(403);
});

it('reads external Skill context in fresh tasks and accounts without home directories or business-file copies', async () => {
  const firstTask = await task();
  const context = (id: string, body: unknown) => fetch(`${baseUrl}/api/projects/${id}/context`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const prepared = await context(firstTask, { operation: 'acquire', source: { ...source, ref: 'HEAD', revision: undefined } });
  expect(prepared.status).toBe(200);
  const { context: binding } = await prepared.json() as TaskContextResponse;
  const read = { operation: 'read', id: binding.id, path: 'assets/runtime.js' };
  const before = state.rawReads;
  expect(await (await context(firstTask, read)).json()).toMatchObject({ content: 'window.platformRuntime = "fixed-v1";' });
  expect(state.rawReads).toBe(before + 1);
  state.account = 'fresh-authorized-account';
  const secondTask = await task();
  expect((await context(secondTask, read)).status).toBe(403);
  const second = await context(secondTask, { operation: 'acquire', source });
  expect(second.status).toBe(200);
  expect((await second.json() as TaskContextResponse).context.id).toBe(binding.id);
  expect(await (await context(secondTask, read)).json()).toMatchObject({ content: 'window.platformRuntime = "fixed-v1";' });
  expect(state.rawReads).toBe(before + 1);
  const project = (await (await fetch(`${baseUrl}/api/projects/${secondTask}`)).json() as { project: Project }).project;
  expect(project.metadata?.linkedDirs ?? []).toEqual([]);
  expect(await readdir(path.join(process.env.OD_DATA_DIR!, 'projects', secondTask)).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  })).toEqual([]);
  state.repositoryReadable = false;
  expect((await context(secondTask, read)).status).toBe(403);
});

it('scopes knowledge tools to the run account and task, and rejects forged context metadata', async () => {
  const id = await task(), other = await task();
  const grant = toolTokenRegistry.mint({ runId: 'context-fixture', projectId: id, actorIdentity: state.identity!()!,
    allowedEndpoints: [PROJECT_CONTEXT_TOOL_ENDPOINT], allowedOperations: ['project:context'] });
  const call = (target: string) => fetch(`${baseUrl}/api/projects/${target}/context`, { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${grant.token}` },
    body: JSON.stringify({ operation: 'acquire', source }) });
  try {
    expect((await call(id)).status).toBe(200);
    const wrongRun = await fetch(`${baseUrl}/api/projects/${id}/context`, { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${grant.token}` },
      body: JSON.stringify({ operation: 'release-pack', runId: 'another-run', path: 'latest.json' }) });
    expect(wrongRun.status).toBe(403);
    expect(await wrongRun.json()).toMatchObject({ error: { code: 'DEPENDENCY_ACCESS_DENIED' } });
    expect((await call(other)).status).toBe(403);
    state.account = 'different-account';
    expect((await call(id)).status).toBe(403);
    state.account = 'fixture-account';
    toolTokenRegistry.revokeToken(grant.token, 'manual');
    expect((await call(id)).status).toBe(401);
    const forged = await fetch(`${baseUrl}/api/projects/${other}`, { method: 'PATCH',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ metadata: { kind: 'prototype', contextSources: [{ id: 'forged', source }] } }) });
    expect(forged.status).toBe(400);
  } finally { state.account = 'fixture-account'; toolTokenRegistry.revokeToken(grant.token, 'manual'); }
});

it('cancels automatic cold recovery when the preview request closes and retains its fixed declaration', async () => {
  const id = await task();
  const { dependency } = await (await acquire(id)).json() as AcquireTaskDependencyResponse;
  const root = path.join(process.env.OD_DATA_DIR!, 'projects', id, '.od-resources');
  await rm(path.join(process.env.OD_DATA_DIR!, 'projects', id, dependency.root), { recursive: true });
  let started!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  state.block = true; state.onRead = started;
  const controller = new AbortController(), before = state.abortedReads;
  const result = fetch(`${baseUrl}/api/projects/${id}/raw/${dependency.root}/assets/runtime.js`, { signal: controller.signal });
  const cancelled = expect(result).rejects.toMatchObject({ name: 'AbortError' });
  await reading; controller.abort(); await cancelled;
  await vi.waitFor(() => expect(state.abortedReads).toBeGreaterThan(before));
  await vi.waitFor(async () => expect(await readdir(root)).toEqual([]));
  const declarations = await (await fetch(`${baseUrl}/api/projects/${id}/dependencies`)).json() as TaskDependenciesResponse;
  expect(declarations.dependencies).toEqual([dependency]);
});

it('automatically restores missing pinned resources on read without changing bindings or source authority', async () => {
  const id = await task();
  const { dependency } = await (await acquire(id)).json() as AcquireTaskDependencyResponse;
  const resourceDir = path.join(process.env.OD_DATA_DIR!, 'projects', id, dependency.root);
  const resourcePath = path.join(resourceDir, 'assets/runtime.js');
  const read = () => fetch(`${baseUrl}/api/projects/${id}/raw/${dependency.root}/assets/runtime.js`);
  let previous = state.rawReads;
  await rm(resourceDir, { recursive: true });
  expect((await read()).status).toBe(200);
  expect(state.rawReads).toBe(++previous);
  await rm(resourcePath);
  expect((await read()).status).toBe(200);
  expect(state.rawReads).toBe(++previous);
  const listing = await (await fetch(`${baseUrl}/api/projects/${id}/dependencies`)).json() as TaskDependenciesResponse;
  expect(listing.dependencies).toEqual([dependency]);
  await rm(resourceDir, { recursive: true });
  expect((await fetch(`${baseUrl}/api/projects/${id}/archive`)).status).toBe(200);
  expect(state.rawReads).toBe(++previous);
  await rm(resourceDir, { recursive: true });
  const copied = await fetch(`${baseUrl}/api/projects/${id}/duplicate`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Recovered copy' }),
  });
  expect(copied.status).toBe(200);
  const { project: copy } = await copied.json() as { project: Project };
  tasks.push(copy.id);
  expect(copy.metadata?.runtimeDependencies).toEqual([dependency]);
  expect(state.rawReads).toBe(++previous);
  await writeFile(resourcePath, 'modified local bytes');
  expect((await read()).status).toBe(409);
  expect(await readFile(resourcePath, 'utf8')).toBe('modified local bytes');
  expect(state.rawReads).toBe(previous);
  await rm(resourceDir, { recursive: true });
  state.repositoryReadable = false;
  expect((await read()).status).toBe(403);
  expect(state.rawReads).toBe(previous);
});

it('recovers a missing resource snapshot when duplicating a managed Git worktree task', async () => {
  const id = `worktree-${randomUUID()}`;
  const created = await fetch(`${baseUrl}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, name: 'Git worktree duplication fixture', metadata: {
      defaultGitBranch: { repositoryUrl: 'https://iris.hikvision.com.cn/team/worktree.git', branch: 'main' },
    } }) });
  expect(created.status).toBe(200);
  tasks.push(id);
  // A settled pull activates the managed worktree; the pull route needs a real
  // repository, so settle the state the same way the daemon records it.
  const db = openDatabase(process.cwd(), { dataDir: process.env.OD_DATA_DIR! });
  const current = getProject(db, id)!;
  updateProject(db, id, { metadata: { ...current.metadata,
    defaultGitBranch: { ...current.metadata?.defaultGitBranch, worktreeState: 'active' } } });
  const worktree = path.join(process.env.OD_DATA_DIR!, 'projects', id, '.worktree');
  const resolved = await (await fetch(`${baseUrl}/api/projects/${id}`)).json() as { resolvedDir: string };
  expect(resolved.resolvedDir).toBe(worktree);
  const { dependency } = await (await acquire(id)).json() as AcquireTaskDependencyResponse;
  expect(await readdir(worktree)).toContain(dependency.root.split('/')[0]);
  await rm(path.join(worktree, dependency.root), { recursive: true });
  const previous = state.rawReads;
  const copied = await fetch(`${baseUrl}/api/projects/${id}/duplicate`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Recovered worktree copy' }),
  });
  expect(copied.status, await copied.clone().text()).toBe(200);
  const { project: copy } = await copied.json() as { project: Project };
  tasks.push(copy.id);
  expect(copy.metadata?.runtimeDependencies).toEqual([dependency]);
  expect(state.rawReads).toBe(previous + 1);
  // Archive export resolves the same worktree directory and recovers by id too.
  await rm(path.join(worktree, dependency.root), { recursive: true });
  const archive = await fetch(`${baseUrl}/api/projects/${id}/archive`);
  expect(archive.status, await archive.clone().text()).toBe(200);
  const zip = await JSZip.loadAsync(await archive.arrayBuffer());
  expect(await zip.file(`${dependency.root}/assets/runtime.js`)!.async('string')).toBe('window.platformRuntime = "fixed-v1";');
  expect(state.rawReads).toBe(previous + 2);
});

it('preserves an ordinary ZIP with an unrelated same-named JSON file', async () => {
  const zip = new JSZip();
  zip.file('index.html', '<h1>Ordinary import</h1>');
  zip.file('.od-runtime.json', '{"custom":"existing file"}');
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  const form = new FormData();
  form.set('file', new Blob([bytes], { type: 'application/zip' }), 'ordinary.zip');
  const response = await fetch(`${baseUrl}/api/import/project-zip`, { method: 'POST', body: form });
  expect(response.status).toBe(200);
  const { project } = await response.json() as { project: Project };
  tasks.push(project.id);
  expect(project.metadata?.runtimeDependencies).toBeUndefined();
  expect(await readFile(path.join(process.env.OD_DATA_DIR!, 'projects', project.id, '.od-runtime.json'), 'utf8')).toBe('{"custom":"existing file"}');
});

it('preserves runtime bindings across archive export and import without exposing internal files', async () => {
  const id = await task();
  const { dependency } = await (await acquire(id)).json() as AcquireTaskDependencyResponse;
  const business = `<h1>Round trip</h1><script src="/${dependency.root}/assets/runtime.js"></script>`;
  await fetch(`${baseUrl}/api/projects/${id}/files`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'index.html', content: business }) });
  const exported = await fetch(`${baseUrl}/api/projects/${id}/archive`);
  expect(exported.status).toBe(200);
  const bytes = await exported.arrayBuffer();
  const form = new FormData();
  form.set('file', new Blob([bytes], { type: 'application/zip' }), 'round-trip.zip');
  const imported = await fetch(`${baseUrl}/api/import/project-zip`, { method: 'POST', body: form });
  expect(imported.status).toBe(200);
  const { project } = await imported.json() as { project: Project };
  tasks.push(project.id);
  expect(project.metadata?.runtimeDependencies).toEqual([dependency]);
  const resource = await fetch(`${baseUrl}/api/projects/${project.id}/raw/${dependency.root}/assets/runtime.js`);
  expect(resource.status).toBe(200);
  expect(await resource.text()).toContain('fixed-v1');
  expect(await (await fetch(`${baseUrl}/api/projects/${project.id}/files/index.html`)).text()).toBe(business);
  const visible = await (await fetch(`${baseUrl}/api/projects/${project.id}/files`)).text();
  expect(visible).not.toContain('.od-resources');
  expect(visible).not.toContain('.od-runtime.json');
  state.repositoryReadable = false;
  expect((await fetch(`${baseUrl}/api/projects/${project.id}/raw/${dependency.root}/assets/runtime.js`)).status).toBe(403);
  const deniedForm = new FormData();
  deniedForm.set('file', new Blob([bytes], { type: 'application/zip' }), 'denied.zip');
  const denied = await fetch(`${baseUrl}/api/import/project-zip`, { method: 'POST', body: deniedForm });
  expect(denied.status).toBe(403);
  expect(await denied.json()).toMatchObject({ error: { code: 'DEPENDENCY_ACCESS_DENIED' } });
});

it('prepares a fixed source through the real API, reuses and recovers it, and retains matching preview/export bytes', async () => {
  const id = await task();
  const before = state.rawReads;
  expect((await acquire(id, { source: { ...source, revision: 'main' }, files: request.files })).status).toBe(400);
  const missingVersion = await acquire(id, { source: { ...source, revision: 'b'.repeat(40) }, files: request.files });
  expect(missingVersion.status).toBe(409);
  expect(await missingVersion.json()).toMatchObject({ error: { code: 'DEPENDENCY_VERSION_UNAVAILABLE' } });
  expect(state.rawReads).toBe(before);
  const first = await acquire(id);
  if (!first.ok) throw new Error(`Acquisition failed (${first.status}): ${await first.text()}`);
  const { dependency } = await first.json() as AcquireTaskDependencyResponse;
  expect(dependency.source).toEqual(source);
  expect(dependency.root).toMatch(/^\.od-resources\/git-[a-f0-9]{64}$/);
  expect(state.rawReads).toBe(before + 1);
  const business = `<h1>Business source</h1><script src="/${dependency.root}/assets/runtime.js"></script>`;
  expect((await fetch(`${baseUrl}/api/projects/${id}/files`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'index.html', content: business }) })).status).toBe(200);
  const resource = await fetch(`${baseUrl}/api/projects/${id}/raw/${dependency.root}/assets/runtime.js`);
  expect(resource.status).toBe(200);
  expect(await resource.text()).toContain('fixed-v1');
  const etag = resource.headers.get('etag')!;
  const visible = await (await fetch(`${baseUrl}/api/projects/${id}/files`)).text();
  expect(visible).not.toContain('.od-resources');
  const warm = await acquire(id);
  expect((await warm.json() as AcquireTaskDependencyResponse).dependency).toEqual(dependency);
  expect(state.rawReads).toBe(before + 1);
  await rm(path.join(process.env.OD_DATA_DIR!, 'projects', id, dependency.root), { recursive: true });
  const restored = await acquire(id);
  expect(restored.status).toBe(200);
  expect((await restored.json() as AcquireTaskDependencyResponse).dependency.digest).toBe(dependency.digest);
  expect(state.rawReads).toBe(before + 2);
  const interactionArchive = `${baseUrl}/api/projects/${id}/archive?format=interaction-review&entryFile=index.html`;
  const zipResponse = await fetch(interactionArchive);
  expect(zipResponse.status).toBe(200);
  const zip = await JSZip.loadAsync(await zipResponse.arrayBuffer());
  expect(await zip.file('index.html')!.async('string')).toBe(business);
  const bytes = await zip.file(`${dependency.root}/assets/runtime.js`)!.async('nodebuffer');
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(dependency.files[0]!.sha256);
  expect(await readFile(path.join(process.env.OD_DATA_DIR!, 'projects', id, 'index.html'), 'utf8')).toBe(business);
  state.repositoryReadable = false;
  try {
    const denied = await fetch(`${baseUrl}/api/projects/${id}/raw/${dependency.root}/assets/runtime.js`, { headers: { 'if-none-match': etag } });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: 'DEPENDENCY_ACCESS_DENIED' } });
    expect((await fetch(`${baseUrl}/api/projects/${id}/archive`)).status).toBe(403);
    expect((await fetch(interactionArchive)).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/projects/${id}/files/index.html`)).status).toBe(200);
  } finally { state.repositoryReadable = true; }
  state.public = false;
  try {
    const denied = await fetch(`${baseUrl}/api/projects/${id}/raw/${dependency.root}/assets/runtime.js`, { headers: { 'if-none-match': etag } });
    expect(denied.status).toBe(403);
    expect((await fetch(`${baseUrl}/api/projects/${id}/archive`)).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/projects/${id}/files/index.html`)).status).toBe(200);
  } finally { state.public = true; }
});

it('cancels disconnected acquisition before binding, and completes cleanup before releasing its task lock', async () => {
  const id = await task();
  state.block = true;
  let started!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  state.onRead = started;
  const controller = new AbortController();
  const pending = acquire(id, request, controller.signal);
  const canceled = expect(pending).rejects.toThrow();
  await reading;
  controller.abort();
  await canceled;
  const listing = await fetch(`${baseUrl}/api/projects/${id}/dependencies`);
  const result = await listing.json() as TaskDependenciesResponse;
  expect(result.dependencies).toEqual([]);
  expect(result.stagedRoots).toEqual([]);
  state.block = false; state.onRead = null;
});

it('uses a run-scoped tool grant and rejects task overrides, changed accounts and expired grants', async () => {
  const id = await task();
  const other = await task();
  const grant = toolTokenRegistry.mint({ runId: 'resource-acquisition-fixture', projectId: id, actorIdentity: state.identity!()!, allowedEndpoints: [PROJECT_DEPENDENCY_ACQUIRE_TOOL_ENDPOINT], allowedOperations: ['project:acquire-dependency'] });
  const call = (target: string) => fetch(`${baseUrl}/api/projects/${target}/dependencies/acquire`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${grant.token}` }, body: JSON.stringify(request) });
  try {
    expect((await call(id)).status).toBe(200);
    const before = state.rawReads;
    expect((await call(other)).status).toBe(403);
    state.account = 'another-fixture-account';
    expect((await call(id)).status).toBe(403);
    expect(state.rawReads).toBe(before);
    state.account = 'fixture-account';
    toolTokenRegistry.revokeToken(grant.token, 'manual');
    expect((await call(id)).status).toBe(401);
  } finally {
    state.account = 'fixture-account';
    toolTokenRegistry.revokeToken(grant.token, 'manual');
  }
});
