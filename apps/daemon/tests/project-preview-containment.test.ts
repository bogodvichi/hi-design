import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ProjectPreviewUrlResponse, TaskDependenciesResponse } from '@open-design/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ensureWorkspaceProject, getProject, openDatabase, updateProject } from '../src/db.js';
import { startServer } from '../src/server.js';
import { rewriteOutsideExecutableHtmlRanges } from '../src/routes/project/index.js';
import { bindTaskDependency } from '../src/artifacts/task-dependencies.js';

vi.mock('../src/artifacts/application-build.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/artifacts/application-build.js')>();
  const { cp } = await import('node:fs/promises');
  const { TaskDependencyError } = await import('../src/artifacts/task-dependencies.js');
  return { ...actual, prepareApplicationBuild: (input: Parameters<typeof actual.prepareApplicationBuild>[0]) =>
    actual.prepareApplicationBuild({ ...input, build: async ({ cwd, outDir }) => {
      try { await cp(path.join(cwd, 'dist'), outDir, { recursive: true }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new TaskDependencyError('PREVIEW_BUILD_REQUIRED', 'Fixture compiler has no output'); throw error; }
    } }) };
});

describe('project preview containment routes', () => {
  let server: http.Server;
  let baseUrl: string;
  const projectsToClean: string[] = [];
  const cleanupWorkspaceHeaders = new Map<string, Record<string, string>>();

  beforeAll(async () => {
    const started = (await startServer({ port: 0, returnServer: true })) as {
      url: string;
      server: http.Server;
    };
    baseUrl = started.url;
    server = started.server;
  });

  afterAll(async () => {
    for (const id of projectsToClean.splice(0)) {
      const headers = cleanupWorkspaceHeaders.get(id);
      await fetch(`${baseUrl}/api/projects/${id}`, {
        method: 'DELETE',
        ...(headers ? { headers } : {}),
      }).catch(() => {});
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function createProject(metadata: Record<string, unknown> = {}): Promise<string> {
    const id = `preview-containment-${randomUUID()}`;
    const response = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id,
        name: 'Preview containment project',
        metadata,
      }),
    });
    expect(response.ok).toBe(true);
    projectsToClean.push(id);
    return id;
  }

  async function writeProjectFile(projectId: string, name: string, content: string): Promise<void> {
    const response = await fetch(`${baseUrl}/api/projects/${projectId}/files`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, content }),
    });
    expect(response.ok).toBe(true);
  }

  function workspaceHeaders(workspaceId: string, workspaceMemberId: string): Record<string, string> {
    return {
      'x-od-workspace-id': workspaceId,
      'x-od-workspace-member-id': workspaceMemberId,
      'x-od-workspace-type': 'personal',
      'x-od-workspace-role': 'member',
      'x-od-workspace-member-status': 'active',
      'x-od-workspace-lifecycle-state': 'active',
      'x-od-workspace-can-share-projects': 'true',
      'x-od-workspace-can-write-synced-files': 'true',
    };
  }

  it('retains authenticated process reads but refuses to serve them as application assets', async () => {
    const taskId = await createProject();
    const name = '.od-process/run-1/results.json';
    await writeProjectFile(taskId, name, '{"diagnostic":"kept"}');
    await writeProjectFile(taskId, 'index.html', '<h1>Business</h1>');
    const source = await fetch(`${baseUrl}/api/projects/${taskId}/files/${name}`);
    expect(source.status).toBe(200);
    expect(await source.text()).toBe('{"diagnostic":"kept"}');
    const list = await fetch(`${baseUrl}/api/projects/${taskId}/files`).then(res => res.json()) as { files: { name: string }[] };
    expect(list.files.map(file => file.name)).toEqual(['index.html']);
    const preview = await fetch(`${baseUrl}/api/projects/${taskId}/preview-url?file=index.html`).then(res => res.json()) as ProjectPreviewUrlResponse;
    const taskDir = path.join(process.env.OD_DATA_DIR!, 'projects', taskId);
    await symlink(path.join(taskDir, '.od-process/run-1'), path.join(taskDir, 'diagnostic-alias'),
      process.platform === 'win32' ? 'junction' : 'dir');
    for (const url of [
      `${baseUrl}/api/projects/${taskId}/raw/${name}`,
      `${baseUrl}/api/projects/${taskId}/powered/${name}`,
      new URL(preview.url.replace('index.html', name), baseUrl).href,
      `${baseUrl}/api/projects/${taskId}/raw/diagnostic-alias/results.json`,
    ]) {
      const response = await fetch(url);
      expect(response.status, url).toBe(403);
      const failure = await response.json() as { error: { code: string } };
      expect(failure.error.code).toBe('PROCESS_FILE_NOT_RUNTIME');
    }
  });

  it('requires independent resource authority for warm previews and ZIPs while keeping business source readable', async () => {
    const taskId = await createProject();
    await writeProjectFile(taskId, 'index.html', '<h1>Business source remains editable</h1>');
    await writeProjectFile(taskId, 'bundle.js', 'window.compiledPrivateRuntime = 1;');
    const warm = await fetch(`${baseUrl}/api/projects/${taskId}/raw/bundle.js`);
    expect(warm.status).toBe(200);
    const etag = warm.headers.get('etag')!;
    const prepared = await fetch(`${baseUrl}/api/projects/${taskId}/preview-url?file=index.html`);
    expect(prepared.status).toBe(200);
    const preview = await prepared.json() as ProjectPreviewUrlResponse;
    const cwd = path.join(process.env.OD_DATA_DIR!, 'projects', taskId);
    const root = '.od-resources/vela-protected-runtime';
    await mkdir(path.join(cwd, root), { recursive: true });
    await writeFile(path.join(cwd, root, 'runtime.js'), 'window.privateRuntime = 1;');
    const binding = { ...await bindTaskDependency(cwd, root, ['runtime.js']), source: { provider: 'vela' as const, authorityId: 'a'.repeat(64), workspaceId: 'workspace-protected', resourceKind: 'plugin' as const, resourceId: 'plugin-private', versionId: 'version-1' } };
    // A daemon-owned fixture registration; public metadata writes cannot forge provenance.
    const db = openDatabase(process.cwd(), { dataDir: process.env.OD_DATA_DIR! });
    const task = getProject(db, taskId)!;
    updateProject(db, taskId, { metadata: { ...task.metadata, runtimeDependencies: [binding] } });
    const source = await fetch(`${baseUrl}/api/projects/${taskId}/files/index.html`);
    expect(source.status).toBe(200);
    expect(await source.text()).toContain('Business source remains editable');
    for (const route of [
      `/api/projects/${taskId}/raw/${root}/runtime.js`,
      `/api/projects/${taskId}/raw/bundle.js`,
      preview.url,
      `/api/projects/${taskId}/preview-url?file=index.html`,
      `/api/projects/${taskId}/files/html-thumbnails?files=index.html`,
      `/api/projects/${taskId}/archive`,
    ]) {
      const response = await fetch(`${baseUrl}${route}`, { headers: { 'if-none-match': etag } });
      expect(response.status).not.toBe(304);
      expect([403, 503], route).toContain(response.status);
      const failure = await response.json() as { error: { code: string; message: string } };
      expect(failure.error.code).toBe(response.status === 403 ? 'DEPENDENCY_ACCESS_DENIED' : 'DEPENDENCY_AUTHORITY_UNAVAILABLE');
      expect(failure.error.message).not.toContain('window.privateRuntime');
    }
    expect((await fetch(`${baseUrl}/api/projects/${taskId}/files`)).status).toBe(200);
  });

  it('resolves old Git resource URLs in scoped previews without serving stale public copies', async () => {
    const id = await createProject();
    await writeProjectFile(id, 'index.html', '<html>legacy</html>');
    const preview = await fetch(`${baseUrl}/api/projects/${id}/preview-url?file=index.html`).then(r => r.json()) as ProjectPreviewUrlResponse;
    const db = openDatabase(process.cwd(), { dataDir: process.env.OD_DATA_DIR! });
    const task = getProject(db, id)!;
    const cwd = path.join(process.env.OD_DATA_DIR!, 'projects', id, '.worktree');
    const alias = `od-resources/git-${'b'.repeat(64)}`;
    const root = '.' + alias;
    await mkdir(path.join(cwd, root), { recursive: true });
    await mkdir(path.join(cwd, alias), { recursive: true });
    await writeFile(path.join(cwd, root, 'style.css'), 'body{}');
    await writeFile(path.join(cwd, alias, 'style.css'), 'stale');
    const binding = await bindTaskDependency(cwd, root, ['style.css']);
    const metadata = { ...task.metadata, defaultGitBranch: { repositoryUrl: 'https://example.com/team/app.git', branch: 'main' } };
    updateProject(db, id, { metadata: { ...metadata, runtimeDependencies: [binding] } });
    const url = new URL(`${alias}/style.css`, baseUrl + preview.url);
    expect(await fetch(url).then(r => r.text())).toBe('body{}');
    updateProject(db, id, { metadata: { ...metadata, runtimeDependencies: [] } });
    expect((await fetch(url)).ok).toBe(false);
  });

  it('isolates application origins, serves root assets, and keeps scoped authorization', async () => {
    const taskId = await createProject();
    const other = await createProject();
    for (const id of [taskId, other]) {
      await writeProjectFile(id, 'app/package.json', JSON.stringify({ devDependencies: { vite: '*' } }));
      await writeProjectFile(id, 'app/index.html', '<script type="module" src="/src/main.ts"></script>');
      await writeProjectFile(id, 'app/dist/index.html', '<script type="module" src="/assets/main.js"></script>');
      await writeProjectFile(id, 'app/dist/assets/main.js', `window.task=${JSON.stringify(id)}`);
    }
    const prepare = async (id: string) => {
      const response = await fetch(`${baseUrl}/api/projects/${id}/preview-url?file=app/index.html&runtime=application`);
      expect(response.status).toBe(200);
      return await response.json() as import('@open-design/contracts').ProjectPreviewUrlResponse;
    };
    const first = await prepare(taskId);
    const second = await prepare(other);
    expect(first.application).toBeDefined();
    expect(first.application?.transport).toBe('document-url');
    expect(new URL(first.application!.url).origin).not.toBe(new URL(second.application!.url).origin);
    expect(new URL((await prepare(taskId)).application!.url).origin).toBe(new URL(first.application!.url).origin);
    const reused = await fetch(`${baseUrl}/api/projects/${taskId}/preview-url?file=app/index.html&runtime=application&scope=${new URL(first.application!.url).searchParams.get('scope')}`, {
      headers: { 'x-od-preview-scope-renewal': '1' },
    });
    const reusedBody = await reused.json() as import('@open-design/contracts').ProjectPreviewUrlResponse;
    expect(reusedBody.application?.url).toBe(first.application!.url);
    const host = new URL(first.application!.url).host;
    // Node fetch normalizes Host; native HTTP preserves the preview hostname
    // while connecting to the fixture's loopback listener without DNS setup.
    const previewFetch = (pathname: string, targetHost = host, cookie?: string, method = 'GET', extraHeaders: Record<string, string> = {}) => new Promise<Response>((resolve, reject) => {
      const request = http.request(`${baseUrl}${pathname}`, { method, headers: { host: targetHost, ...(cookie ? { cookie } : {}), ...extraHeaders } }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          const headers = new Headers();
          for (const [key, value] of Object.entries(response.headers)) {
            if (value) headers.set(key, Array.isArray(value) ? value.join(',') : value);
          }
          resolve(new Response(Buffer.concat(chunks), { status: response.statusCode!, headers }));
        });
      });
      request.on('error', reject);
      request.end();
    });
    const bootstrap = await previewFetch(`${new URL(first.application!.url).pathname}${new URL(first.application!.url).search}`);
    expect(bootstrap.status).toBe(200);
    const cookie = bootstrap.headers.get('set-cookie')!.split(';')[0]!;
    expect(cookie).toMatch(/^__Host-od-preview=/u);
    expect(await bootstrap.text()).toContain('bridge.srcdoc=html');
    const asset = await previewFetch('/assets/main.js', host, cookie);
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain(taskId);
    const runtimeRoot = path.join(process.env.OD_DATA_DIR!, 'projects', taskId, '.od-resources/components-v1');
    await mkdir(runtimeRoot, { recursive: true });
    await writeFile(path.join(runtimeRoot, 'runtime.js'), 'window.externalResourceVersion = 1;');
    await writeFile(path.join(runtimeRoot, 'knowledge.md'), 'Generation context');
    expect((await previewFetch('/.od-resources/components-v1/runtime.js', host, cookie)).ok).toBe(false);
    const stagingArchive = await fetch(`${baseUrl}/api/projects/${taskId}/archive?root=${encodeURIComponent('.od-resources/components-v1')}`);
    expect(stagingArchive.status).toBe(400);
    const registered = await fetch(`${baseUrl}/api/projects/${taskId}/dependencies`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root: '.od-resources/components-v1', files: ['runtime.js'] }),
    });
    expect(registered.status).toBe(200);
    expect((await registered.json() as TaskDependenciesResponse).dependencies[0]?.kind).toBe('runtime');
    const runtime = await previewFetch('/.od-resources/components-v1/runtime.js', host, cookie);
    expect(runtime.status).toBe(200);
    expect(await runtime.text()).toContain('externalResourceVersion = 1');
    expect((await previewFetch('/.od-resources/components-v1/knowledge.md', host, cookie)).ok).toBe(false);
    const visible = await (await fetch(`${baseUrl}/api/projects/${taskId}/files`)).text();
    expect(visible).not.toContain('.od-resources');
    const undeclared = await fetch(`${baseUrl}/api/projects/${taskId}/dependencies`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root: '.od-resources/components-v1' }),
    });
    expect(undeclared.status).toBe(400);
    const providerRoot = path.join(path.dirname(runtimeRoot), 'vela-private-source');
    await mkdir(providerRoot);
    await writeFile(path.join(providerRoot, 'runtime.js'), 'Acquired resource bytes');
    const bypass = await fetch(`${baseUrl}/api/projects/${taskId}/dependencies`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root: '.od-resources/vela-private-source', files: ['runtime.js'] }),
    });
    expect(bypass.status).toBe(400);
    expect((await bypass.json() as { error: { code: string } }).error.code).toBe('DEPENDENCY_SOURCE_REQUIRED');
    await writeFile(path.join(runtimeRoot, 'runtime.js'), 'changed externally');
    expect((await previewFetch('/.od-resources/components-v1/runtime.js', host, cookie)).ok).toBe(false);
    const document = await fetch(`${baseUrl}${first.application!.documentUrl}`);
    expect(await document.text()).toContain('src="/assets/main.js"');
    for (const endpoint of ['/api/projects', '/api/config', '/api/health']) {
      expect((await previewFetch(endpoint, host, cookie)).status).toBe(403);
    }
    expect((await previewFetch('/assets/main.js')).status).toBe(403);
    expect((await previewFetch('/assets/main.js', new URL(second.application!.url).host, cookie)).status).toBe(403);
    expect((await previewFetch('/assets/main.js', host, cookie, 'POST')).status).toBe(403);
    await writeFile(path.join(runtimeRoot, 'runtime.js'), 'window.externalResourceVersion = 1;');
    await writeProjectFile(taskId, 'app/package.json', '{"devDependencies":{"vite":"*"},"dependencies":{"vue-router":"*"}}');
    const native = await prepare(taskId);
    expect(native.application?.transport).toBe('document-url');
    const nativeUrl = new URL(native.application!.url);
    const nativeHost = nativeUrl.host;
    const nativeBootstrap = await previewFetch(`${nativeUrl.pathname}${nativeUrl.search}`, nativeHost);
    const nativeCookie = nativeBootstrap.headers.get('set-cookie')!.split(';')[0]!;
    const shell = await nativeBootstrap.text();
    expect(shell).toContain('bridge.srcdoc=html');
    const entryUrl = new URL(JSON.parse(/var entry=("[^"]*")/.exec(shell)![1]!), nativeUrl);
    expect(new URL('api/meta', entryUrl).pathname).toBe('/api/meta');
    expect((await previewFetch(entryUrl.pathname + entryUrl.search, nativeHost)).status).toBe(200);
    expect((await previewFetch(entryUrl.pathname + entryUrl.search, new URL(second.application!.url).host)).status).toBe(403);
    expect((await previewFetch('/assets/main.js', nativeHost, undefined, 'GET', { referer: entryUrl.href })).status).toBe(200);
    const navigation = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe', accept: 'text/html' };
    const route = await previewFetch('/rooms/42', nativeHost, nativeCookie, 'GET', navigation);
    expect(route.status).toBe(200);
    expect(route.headers.get('document-isolation-policy')).toBe('isolate-and-credentialless');
    expect(await route.text()).toContain('src="/assets/main.js"');
    expect((await previewFetch('/rooms/42', nativeHost, nativeCookie)).status).toBe(404);
    expect((await previewFetch('/assets/missing.js', nativeHost, nativeCookie, 'GET', navigation)).status).toBe(404);
    expect((await previewFetch('/.od-skills/missing', nativeHost, nativeCookie, 'GET', navigation)).status).toBe(404);
    expect((await previewFetch('/api/health', nativeHost, nativeCookie, 'GET', navigation)).status).toBe(403);
    await fetch(`${baseUrl}/api/projects/${taskId}`, { method: 'DELETE' });
    expect((await previewFetch('/assets/main.js', host, cookie)).status).toBe(404);
    const deletedBootstrap = await previewFetch(`${new URL(first.application!.url).pathname}${new URL(first.application!.url).search}`);
    expect(deletedBootstrap.status).toBe(404);
    expect(await deletedBootstrap.text()).toBeTruthy();
  });

  it('versions new previews without migrating historical tasks or losing the version on metadata edits', async () => {
    const taskId = await createProject();
    await writeProjectFile(taskId, 'index.html', '<h1>Application</h1>');
    const edit = (metadata: unknown) => fetch(`${baseUrl}/api/projects/${taskId}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ metadata }),
    });
    const edited = await edit({ kind: 'prototype', entryFile: 'index.html' });
    expect(edited.status).toBe(200);
    const database = openDatabase(process.cwd(), { dataDir: process.env.OD_DATA_DIR! });
    const metadata = { ...getProject(database, taskId)!.metadata };
    expect(metadata.applicationPreviewVersion).toBe(1);
    delete metadata.applicationPreviewVersion;
    updateProject(database, taskId, { metadata });
    const legacy = await fetch(`${baseUrl}/api/projects/${taskId}/preview-url?file=index.html&runtime=application`);
    expect(legacy.status).toBe(200);
    expect(await legacy.json()).not.toHaveProperty('application');
    const thumbnail = await fetch(`${baseUrl}/api/projects/${taskId}/preview-url?file=index.html&runtime=thumbnail`);
    const { application } = await thumbnail.json() as ProjectPreviewUrlResponse;
    expect(new URL(application!.url).hostname).toMatch(/^od-preview-[a-f0-9]{32}\.localhost$/);
    expect(application!.documentUrl).toContain(`/api/projects/${taskId}/preview/`);
    const nested = await fetch(`${baseUrl}/api/projects/${taskId}/preview-url?file=index.html&runtime=nested`);
    const portal = await nested.json() as ProjectPreviewUrlResponse;
    expect(new URL(portal.application!.url).origin).toBe(new URL(application!.url).origin);
    expect(portal.application!.transport).toBeUndefined();
    expect(getProject(database, taskId)!.metadata?.applicationPreviewVersion).toBeUndefined();
    expect((await edit({ kind: 'prototype', applicationPreviewVersion: 1 })).status).toBe(400);
    expect(await (await fetch(`${baseUrl}/api/projects/${taskId}/raw/index.html`)).text()).toBe('<h1>Application</h1>');
  });

  it('reports a missing Vite build without executing scripts or changing source', async () => {
    const taskId = await createProject();
    const html = '<script type="module" src="/src/main.ts"></script>';
    await writeProjectFile(taskId, 'app/index.html', html);
    const response = await fetch(`${baseUrl}/api/projects/${taskId}/preview-url?file=app/index.html&runtime=application`);
    expect(response.status).toBe(409);
    expect(await response.text()).toContain('PREVIEW_BUILD_REQUIRED');
    expect(await (await fetch(`${baseUrl}/api/projects/${taskId}/raw/app/index.html`)).text()).toBe(html);
    await writeProjectFile(taskId, 'app/package.json', '{"devDependencies":{"vite":"*"},"dependencies":{"vue":"*"}}');
    const nativeApplication = await fetch(`${baseUrl}/api/projects/${taskId}/preview-url?file=app/index.html&runtime=application`);
    expect(nativeApplication.status).toBe(409);
    await writeProjectFile(taskId, 'app/dist/index.html', '<h1>Built application without a router package</h1>');
    const builtApplication = await fetch(`${baseUrl}/api/projects/${taskId}/preview-url?file=app/index.html&runtime=application`);
    expect((await builtApplication.json() as ProjectPreviewUrlResponse).application?.transport).toBe('document-url');
    await writeProjectFile(taskId, 'app/package.json', '{}');
    await writeProjectFile(taskId, 'app/index.html', '<script>history.pushState(null,"","/rooms");localStorage.getItem("state")</script>');
    const nativeHtml = await fetch(`${baseUrl}/api/projects/${taskId}/preview-url?file=app/index.html&runtime=application`);
    expect(nativeHtml.status).toBe(200);
    expect((await nativeHtml.json() as ProjectPreviewUrlResponse).application?.transport).toBe('document-url');
    await writeProjectFile(taskId, 'app/index.html', '<script type="importmap">{"imports":{"runtime":"./runtime.js"}}</script><script type="module">import "runtime";</script>');
    const inlineModule = await fetch(`${baseUrl}/api/projects/${taskId}/preview-url?file=app/index.html&runtime=application`);
    expect(inlineModule.status).toBe(200);
    expect((await inlineModule.json() as ProjectPreviewUrlResponse).application?.transport).toBe('document-url');
  });

  it('serves marked local Vue 2 HTML through the isolated srcDoc shell', async () => {
    const taskId = await createProject();
    const html = '<script type="importmap">{"imports":{"vue":"./assets/vue.esm.browser.js"}}</script>'
      + '<span :data-comment-row-key="row.code" data-comment-col-key="name"></span>'
      + '<script type="module" src="./app.js"></script>';
    await writeProjectFile(taskId, 'index.html', html);
    const response = await fetch(`${baseUrl}/api/projects/${taskId}/preview-url?file=index.html&runtime=application`);
    expect(response.status).toBe(200);
    const { application } = await response.json() as ProjectPreviewUrlResponse;
    expect(application).toBeDefined();
    expect(application?.transport).toBeUndefined();
    expect(await (await fetch(new URL(application!.documentUrl, baseUrl))).text()).toBe(html);
  });

  it('pins staged resources across preview, metadata updates, task duplication and unbinding', async () => {
    const taskId = await createProject({ kind: 'prototype', entryFile: 'app/index.html' });
    const resourceRoot = path.join(process.env.OD_DATA_DIR!, 'projects', taskId, '.od-skills/demo');
    await mkdir(resourceRoot, { recursive: true });
    await writeFile(path.join(resourceRoot, 'SKILL.md'), '# Demo');
    await writeFile(path.join(resourceRoot, 'runtime.js'), 'window.resourceVersion = 1;');
    await writeProjectFile(taskId, 'app/index.html', '<script src="../.od-skills/demo/runtime.js"></script>');
    const endpoint = `${baseUrl}/api/projects/${taskId}/dependencies`;
    const bindingResponse = await fetch(endpoint, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ root: '.od-skills/demo' }),
    });
    const pinned = await bindingResponse.json() as TaskDependenciesResponse;
    expect(bindingResponse.status, JSON.stringify(pinned)).toBe(200);
    expect(pinned.dependencies).toHaveLength(1);
    const patch = (metadata: unknown) => fetch(`${baseUrl}/api/projects/${taskId}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ metadata }),
    });
    expect((await patch({ kind: 'prototype', runtimeDependencies: [] })).status).toBe(400);
    expect((await patch(null)).status).toBe(400);
    expect((await patch({ kind: 'prototype', entryFile: 'app/index.html' })).status).toBe(200);
    expect((await (await fetch(endpoint)).json() as TaskDependenciesResponse).dependencies).toEqual(pinned.dependencies);
    const write = await fetch(`${baseUrl}/api/projects/${taskId}/files`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '.od-skills/demo/runtime.js', content: 'modified' }),
    });
    expect(write.ok).toBe(false);
    const preview = await (await fetch(`${baseUrl}/api/projects/${taskId}/preview-url?file=app/index.html`)).json() as { url: string };
    const asset = new URL('../.od-skills/demo/runtime.js', `${baseUrl}${preview.url}`);
    expect(await (await fetch(asset)).text()).toContain('resourceVersion = 1');
    const duplicate = await fetch(`${baseUrl}/api/projects/${taskId}/duplicate`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    expect(duplicate.status).toBe(200);
    const copied = await duplicate.json() as { project: { id: string } };
    projectsToClean.push(copied.project.id);
    expect(await (await fetch(`${baseUrl}/api/projects/${copied.project.id}/raw/.od-skills/demo/runtime.js`)).text()).toContain('resourceVersion = 1');
    const unbind = await fetch(endpoint, {
      method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'demo' }),
    });
    expect((await unbind.json() as TaskDependenciesResponse).dependencies).toEqual([]);
    expect(await (await fetch(`${baseUrl}/api/projects/${taskId}/raw/.od-skills/demo/runtime.js`)).text()).toContain('resourceVersion = 1');
  });

  it('requires the same workspace authority for dependency reads and mutations', async () => {
    const taskId = await createProject();
    bindPersonalProject(taskId, `workspace-${randomUUID()}`, `member-${randomUUID()}`);
    for (const method of ['GET', 'POST', 'DELETE']) {
      const response = await fetch(`${baseUrl}/api/projects/${taskId}/dependencies`, {
        method,
        headers: { ...workspaceHeaders('foreign-workspace', 'foreign-member'), ...(method === 'GET' ? {} : { 'content-type': 'application/json' }) },
        ...(method === 'GET' ? {} : { body: JSON.stringify({ root: '.od-skills/demo', id: 'demo' }) }),
      });
      expect(response.ok, `${method}: ${await response.text()}`).toBe(false);
      expect([401, 403]).toContain(response.status);
    }
  });

  function bindPersonalProject(
    projectId: string,
    workspaceId: string,
    workspaceMemberId: string,
  ): void {
    const dataDir = process.env.OD_DATA_DIR;
    if (!dataDir) throw new Error('OD_DATA_DIR is required by the daemon test harness');
    const db = openDatabase(process.cwd(), { dataDir });
    ensureWorkspaceProject(db, {
      projectId,
      workspaceId,
      visibility: 'personal',
      resourceState: 'active',
      createdByWorkspaceMemberId: workspaceMemberId,
      updatedByWorkspaceMemberId: workspaceMemberId,
      resourceHubResourceId: null,
      cloudTombstonedAt: null,
      syncState: 'local_only',
    });
    cleanupWorkspaceHeaders.set(projectId, workspaceHeaders(workspaceId, workspaceMemberId));
  }

  it('does not turn read-only preview or ZIP access into permission to run an application compiler', async () => {
    const projectId = await createProject({ kind: 'prototype' });
    await writeProjectFile(projectId, 'app/index.html', '<script type="module" src="/src/main.js"></script>');
    await writeProjectFile(projectId, 'app/package.json', '{"devDependencies":{"vite":"6.1.0"}}');
    await writeProjectFile(projectId, 'app/dist/index.html', '<h1>Unverified author build</h1>');
    const db = openDatabase(process.cwd(), { dataDir: process.env.OD_DATA_DIR! });
    ensureWorkspaceProject(db, { projectId, workspaceId: 'readonly-build-team', visibility: 'team',
      resourceState: 'active', createdByWorkspaceMemberId: null, updatedByWorkspaceMemberId: null,
      resourceHubResourceId: null, cloudTombstonedAt: null, syncState: 'synced' });
    const headers = workspaceHeaders('readonly-build-team', 'recipient');
    for (const route of ['preview-url?file=app/index.html&runtime=application', 'archive']) {
      const response = await fetch(`${baseUrl}/api/projects/${projectId}/${route}`, { headers });
      expect(response.status).toBe(409);
      expect((await response.json() as { error: { code: string } }).error.code).toBe('PREVIEW_BUILD_REQUIRED');
    }
    bindPersonalProject(projectId, 'readonly-build-team', 'recipient');
  });

  it('returns a scoped preview URL with sandbox guidance and serves it with an opaque-origin CSP', async () => {
    const projectId = await createProject({ entryFile: 'pages/index.html' });
    await writeProjectFile(
      projectId,
      'pages/index.html',
      '<!doctype html><title>Preview</title><link rel="stylesheet" href="../styles/app.css">',
    );
    await writeProjectFile(projectId, 'styles/app.css', 'body { color: black; }');

    const urlResponse = await fetch(
      `${baseUrl}/api/projects/${projectId}/preview-url?file=${encodeURIComponent('pages/index.html')}`,
    );
    expect(urlResponse.ok).toBe(true);
    expect(urlResponse.headers.get('cache-control')).toBe('no-store');
    const body = await urlResponse.json() as {
      url: string;
      file: string;
      csp: string;
      iframeSandbox: string;
      opaqueOrigin: true;
      expiresAt: number;
    };

    expect(body.file).toBe('pages/index.html');
    expect(body.url).toContain(`/api/projects/${projectId}/preview/`);
    expect(body.url).toMatch(/\/preview\/[A-Za-z0-9_-]{8,128}\/pages\/index\.html$/u);
    expect(body.iframeSandbox).toBe('allow-scripts allow-forms');
    expect(body.iframeSandbox).not.toContain('allow-same-origin');
    expect(body.csp).toContain('sandbox allow-scripts allow-forms');
    expect(body.csp).toContain("connect-src 'none'");
    expect(body.csp).not.toContain('allow-same-origin');
    expect(body.opaqueOrigin).toBe(true);
    expect(body.expiresAt).toBeGreaterThan(Date.now());

    const renewalScope = /\/preview\/([^/]+)\//u.exec(body.url)?.[1];
    expect(renewalScope).toBeTruthy();
    const rejectedRenewal = await fetch(
      `${baseUrl}/api/projects/${projectId}/preview/${renewalScope}/renew`,
      { method: 'POST' },
    );
    expect(rejectedRenewal.status).toBe(403);
    const renewal = await fetch(
      `${baseUrl}/api/projects/${projectId}/preview/${renewalScope}/renew`,
      {
        method: 'POST',
        headers: { 'x-od-preview-scope-renewal': '1' },
      },
    );
    expect(renewal.status).toBe(200);
    const renewed = await renewal.json() as { expiresAt: number };
    expect(renewed.expiresAt).toBeGreaterThanOrEqual(body.expiresAt);

    const previewResponse = await fetch(`${baseUrl}${body.url}`, {
      headers: { Origin: 'null' },
    });
    expect(previewResponse.status).toBe(200);
    expect(previewResponse.headers.get('access-control-allow-origin')).toBe('*');
    expect(previewResponse.headers.get('cache-control')).toBe('no-store');
    expect(previewResponse.headers.get('x-content-type-options')).toBe('nosniff');
    const csp = previewResponse.headers.get('content-security-policy') ?? '';
    expect(csp).toContain('sandbox allow-scripts allow-forms');
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toContain('allow-same-origin');
    expect(await previewResponse.text()).toContain('<title>Preview</title>');

    const scope = body.url.match(/\/preview\/([^/]+)\//u)?.[1];
    expect(scope).toBeTruthy();
    const assetResponse = await fetch(
      `${baseUrl}/api/projects/${projectId}/preview/${scope}/styles/app.css`,
      { headers: { Origin: 'null' } },
    );
    expect(assetResponse.status).toBe(200);
    expect(assetResponse.headers.get('access-control-allow-origin')).toBe('*');
    expect(assetResponse.headers.get('content-type')).toContain('text/css');
    expect(await assetResponse.text()).toContain('color: black');
  });

  it('preserves script contents while rewriting workspace-scoped asset URLs', async () => {
    const workspaceId = `workspace-${randomUUID()}`;
    const workspaceMemberId = `member-${randomUUID()}`;
    const projectId = await createProject({ entryFile: 'index.html' });
    const script = [
      'const src = "assets/runtime.png";',
      'const markup = \'<link href="styles/runtime.css">'
        + '<img src="assets/runtime.png" srcset="assets/runtime.png 1x">\';',
      "const cssText = 'background: url(\"assets/runtime.png\")';",
      "const url = 'blob:preview'; URL.revokeObjectURL(url);",
    ].join(' ');
    const inlineHandler = 'URL.revokeObjectURL(url)';
    const dataUrl = 'data:text/html,<script>URL.revokeObjectURL(url)</script>';
    const newlineJavascriptUrl = 'java\nscript:URL.revokeObjectURL(url)';
    const tabJavascriptUrl = 'java\tscript:URL.revokeObjectURL(url)';
    const vbscriptUrl = 'vbscript:URL.revokeObjectURL(url)';
    const xlinkJavascriptUrl = "javascript:url('assets/executable.svg')";
    const xlinkDataUrl = "data:image/svg+xml,<svg onload=url('assets/data.svg')></svg>";
    await writeProjectFile(
      projectId,
      'index.html',
      [
        '<!doctype html>',
        '<html><head>',
        '<!-- code sample: <script> -->',
        '<textarea><script></textarea>',
        '<script src="assets/external.js"></script>',
        `<script>${script}</script>`,
        '</head><body>',
        `<button onclick="${inlineHandler}" style="background: url(assets/button.png)">Revoke</button>`,
        `<img src="assets/image.png" srcset="assets/image-1x.png 1x" onerror="${inlineHandler}">`,
        `<link onload="${inlineHandler}" href="assets/theme-before.css" rel="stylesheet">`,
        `<link href="assets/theme-after.css" onload="${inlineHandler}" rel="stylesheet">`,
        `<iframe src="${dataUrl}"></iframe>`,
        `<a href="${newlineJavascriptUrl}">Newline executable URL</a>`,
        `<a href="${tabJavascriptUrl}">Tab executable URL</a>`,
        `<a href="${vbscriptUrl}">Legacy executable URL</a>`,
        `<svg><a xlink:href="${xlinkJavascriptUrl}">Namespaced executable URL</a></svg>`,
        `<svg><a xlink:href="${xlinkDataUrl}">Namespaced data URL</a></svg>`,
        '<style>.hero { background: url("assets/background.png"); }</style>',
        '</body></html>',
      ].join(''),
    );
    bindPersonalProject(projectId, workspaceId, workspaceMemberId);

    const scopeQuery = new URLSearchParams({ workspaceId, workspaceMemberId });
    const response = await fetch(
      `${baseUrl}/api/projects/${projectId}/raw/index.html?${scopeQuery}`,
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    const scopedAssetUrl = (assetPath: string) =>
      `/api/projects/${projectId}/raw/${assetPath}?workspaceId=${workspaceId}`
      + `&workspaceMemberId=${workspaceMemberId}`;

    expect(html).toContain(`<script>${script}</script>`);
    expect(html).toContain(
      `onclick="${inlineHandler}" style="background: url(${scopedAssetUrl('assets/button.png')})"`,
    );
    expect(html).toContain(`<script src="${scopedAssetUrl('assets/external.js')}">`);
    expect(html).toContain(
      `<img src="${scopedAssetUrl('assets/image.png')}"`
      + ` srcset="${scopedAssetUrl('assets/image-1x.png')} 1x" onerror="${inlineHandler}">`,
    );
    expect(html).toContain(`srcset="${scopedAssetUrl('assets/image-1x.png')} 1x"`);
    expect(html).toContain(
      `<link onload="${inlineHandler}" href="${scopedAssetUrl('assets/theme-before.css')}"`,
    );
    expect(html).toContain(
      `<link href="${scopedAssetUrl('assets/theme-after.css')}" onload="${inlineHandler}"`,
    );
    expect(html).toContain(`<iframe src="${dataUrl}"></iframe>`);
    expect(html).toContain(`<a href="${newlineJavascriptUrl}">Newline executable URL</a>`);
    expect(html).toContain(`<a href="${tabJavascriptUrl}">Tab executable URL</a>`);
    expect(html).toContain(`<a href="${vbscriptUrl}">Legacy executable URL</a>`);
    expect(html).toContain(`xlink:href="${xlinkJavascriptUrl}"`);
    expect(html).toContain(`xlink:href="${xlinkDataUrl}"`);
    expect(html).toContain(`url("${scopedAssetUrl('assets/background.png')}")`);
  });

  it('serves generated PNG assets through preview scopes and clearly 404s missing image references', async () => {
    const projectId = await createProject({ entryFile: 'index.html' });
    await writeProjectFile(
      projectId,
      'index.html',
      '<!doctype html><title>PNG Preview</title><img src="assets/hero.png"><img src="assets/missing.png">',
    );
    await writeProjectFile(projectId, 'assets/hero.png', 'png-bytes');

    const urlResponse = await fetch(
      `${baseUrl}/api/projects/${projectId}/preview-url?file=${encodeURIComponent('index.html')}`,
    );
    expect(urlResponse.ok).toBe(true);
    const body = await urlResponse.json() as { url: string };
    const scope = body.url.match(/\/preview\/([^/]+)\//u)?.[1];
    expect(scope).toBeTruthy();

    const existingAsset = await fetch(
      `${baseUrl}/api/projects/${projectId}/preview/${scope}/assets/hero.png`,
      { headers: { Origin: 'null' } },
    );
    expect(existingAsset.status).toBe(200);
    expect(existingAsset.headers.get('access-control-allow-origin')).toBe('*');
    expect(existingAsset.headers.get('content-type')).toContain('image/png');
    expect(await existingAsset.text()).toBe('png-bytes');

    const missingAsset = await fetch(
      `${baseUrl}/api/projects/${projectId}/preview/${scope}/assets/missing.png`,
      { headers: { Origin: 'null' } },
    );
    expect(missingAsset.status).toBe(404);
    expect(missingAsset.headers.get('access-control-allow-origin')).toBe('*');
    expect(missingAsset.headers.get('content-type')).toContain('application/json');
    const missingBody = await missingAsset.json() as { error?: { message?: string } };
    expect(missingBody.error?.message).toContain('ENOENT');
    expect(missingBody.error?.message?.replaceAll('\\', '/')).toContain('assets/missing.png');
  });

  it('derives Workspace authority for headerless project previews and their runtime-created assets', async () => {
    const workspaceId = `workspace-${randomUUID()}`;
    const workspaceMemberId = `member-${randomUUID()}`;
    const projectId = await createProject({ entryFile: 'brand.html' });
    await writeProjectFile(
      projectId,
      'brand.html',
      [
        '<!doctype html><html><head><title>Brand</title></head><body>',
        '<script type="application/json" id="brand">{"logo":"logos/mark.png"}</script>',
        '<script>const img = document.createElement("img"); img.src = JSON.parse(document.querySelector("#brand").textContent).logo; document.body.append(img);</script>',
        '</body></html>',
      ].join(''),
    );
    await writeProjectFile(projectId, 'logos/mark.png', 'brand-logo-bytes');
    bindPersonalProject(projectId, workspaceId, workspaceMemberId);

    const scopeQuery = new URLSearchParams({ workspaceId, workspaceMemberId });
    const scopedPlainRawResponse = await fetch(
      `${baseUrl}/api/projects/${projectId}/raw/brand.html?${scopeQuery}`,
    );
    expect(scopedPlainRawResponse.status).toBe(200);
    expect(await scopedPlainRawResponse.text()).not.toContain('<base href=');

    const unscopedRawResponse = await fetch(
      `${baseUrl}/api/projects/${projectId}/raw/brand.html`,
    );
    expect(unscopedRawResponse.status).toBe(200);
    expect(await unscopedRawResponse.text()).not.toContain('<base href=');

    const unscopedLogoResponse = await fetch(
      `${baseUrl}/api/projects/${projectId}/raw/logos/mark.png`,
    );
    expect(unscopedLogoResponse.status).toBe(200);
    expect(await unscopedLogoResponse.text()).toBe('brand-logo-bytes');

    const previewUrlResponse = await fetch(
      `${baseUrl}/api/projects/${projectId}/preview-url?file=brand.html`,
    );
    expect(previewUrlResponse.status).toBe(200);
    const previewUrlBody = await previewUrlResponse.json() as { url?: string };
    expect(previewUrlBody.url).toMatch(
      new RegExp(`^/api/projects/${projectId}/preview/[A-Za-z0-9_-]{8,128}/brand\\.html$`, 'u'),
    );
    const headerlessPreviewResponse = await fetch(
      new URL(previewUrlBody.url!, baseUrl),
    );
    expect(headerlessPreviewResponse.status).toBe(200);
    expect(await headerlessPreviewResponse.text()).toContain('<title>Brand</title>');

    scopeQuery.append('odPreviewBridge', 'scroll');
    const rawResponse = await fetch(
      `${baseUrl}/api/projects/${projectId}/raw/brand.html?${scopeQuery}`,
    );
    expect(rawResponse.status).toBe(200);
    const html = await rawResponse.text();
    const baseHref = html.match(/<base\s+href="([^"]+)"/i)?.[1];
    expect(baseHref).toMatch(
      new RegExp(`^/api/projects/${projectId}/preview/[A-Za-z0-9_-]{8,128}/$`, 'u'),
    );
    expect(html).toContain('data-od-project-preview-base');
    expect(html).toContain('data-od-preview-base-bridge');
    expect(html).toContain("type: 'od:preview-base-scope'");

    const workspaceScope = /\/preview\/([^/]+)\//u.exec(baseHref!)?.[1];
    const workspaceRenewal = await fetch(
      `${baseUrl}/api/projects/${projectId}/preview/${workspaceScope}/renew`,
      {
        method: 'POST',
        headers: { 'x-od-preview-scope-renewal': '1' },
      },
    );
    expect(workspaceRenewal.status).toBe(200);

    // The browser resolves runtime-created `img.src = "logos/mark.png"`
    // against <base>. A query-scoped raw document cannot do this because URL
    // resolution never inherits the document query string.
    const runtimeLogoUrl = new URL('logos/mark.png', new URL(baseHref!, baseUrl));
    expect(runtimeLogoUrl.search).toBe('');
    expect(runtimeLogoUrl.pathname).toContain(`/api/projects/${projectId}/preview/`);
    const logoResponse = await fetch(runtimeLogoUrl);
    expect(logoResponse.status).toBe(200);
    expect(await logoResponse.text()).toBe('brand-logo-bytes');

    const wrongWorkspaceQuery = new URLSearchParams({
      workspaceId: `wrong-${randomUUID()}`,
      workspaceMemberId,
      odPreviewBridge: 'scroll',
    });
    const wrongWorkspaceResponse = await fetch(
      `${baseUrl}/api/projects/${projectId}/raw/brand.html?${wrongWorkspaceQuery}`,
    );
    expect(wrongWorkspaceResponse.status).toBe(403);
    expect(await wrongWorkspaceResponse.text()).not.toContain('/preview/');

    const foreignProjectId = await createProject({ entryFile: 'brand.html' });
    await writeProjectFile(foreignProjectId, 'logos/mark.png', 'foreign-logo-bytes');
    bindPersonalProject(
      foreignProjectId,
      `foreign-workspace-${randomUUID()}`,
      `foreign-member-${randomUUID()}`,
    );
    const borrowedTokenUrl = new URL(runtimeLogoUrl);
    borrowedTokenUrl.pathname = borrowedTokenUrl.pathname.replace(projectId, foreignProjectId);
    const borrowedTokenResponse = await fetch(borrowedTokenUrl);
    expect(borrowedTokenResponse.status).toBe(404);
  });

  it('serves minted preview HTML and assets without bearer headers when API token auth is enabled', async () => {
    const previousToken = process.env.OD_API_TOKEN;
    const token = `preview-token-${randomUUID()}`;
    process.env.OD_API_TOKEN = token;
    let tokenServer: http.Server | undefined;
    let shutdown: (() => Promise<void> | void) | undefined;
    let tokenBaseUrl = '';
    const projectId = `preview-token-${randomUUID()}`;

    try {
      const started = (await startServer({ port: 0, returnServer: true })) as {
        url: string;
        server: http.Server;
        shutdown?: () => Promise<void> | void;
      };
      tokenBaseUrl = started.url;
      tokenServer = started.server;
      shutdown = started.shutdown;
      const authHeaders = {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      };

      const createResponse = await fetch(`${tokenBaseUrl}/api/projects`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          id: projectId,
          name: 'Token preview containment project',
          metadata: { entryFile: 'pages/index.html' },
        }),
      });
      expect(createResponse.ok).toBe(true);

      const writeIndex = await fetch(`${tokenBaseUrl}/api/projects/${projectId}/files`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          name: 'pages/index.html',
          content: '<!doctype html><title>Hosted Preview</title><link rel="stylesheet" href="../styles/app.css">',
        }),
      });
      expect(writeIndex.ok).toBe(true);

      const writeAsset = await fetch(`${tokenBaseUrl}/api/projects/${projectId}/files`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          name: 'styles/app.css',
          content: 'body { color: rebeccapurple; }',
        }),
      });
      expect(writeAsset.ok).toBe(true);

      const urlResponse = await fetch(
        `${tokenBaseUrl}/api/projects/${projectId}/preview-url?file=${encodeURIComponent('pages/index.html')}`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      expect(urlResponse.ok).toBe(true);
      const body = await urlResponse.json() as { url: string };
      const scope = body.url.match(/\/preview\/([^/]+)\//u)?.[1];
      expect(scope).toBeTruthy();

      const previewResponse = await fetch(`${tokenBaseUrl}${body.url}`, {
        headers: { Origin: 'null' },
      });
      expect(previewResponse.status).toBe(200);
      expect(previewResponse.headers.get('access-control-allow-origin')).toBe('*');
      expect(await previewResponse.text()).toContain('<title>Hosted Preview</title>');

      const assetResponse = await fetch(
        `${tokenBaseUrl}/api/projects/${projectId}/preview/${scope}/styles/app.css`,
        { headers: { Origin: 'null' } },
      );
      expect(assetResponse.status).toBe(200);
      expect(await assetResponse.text()).toContain('rebeccapurple');

      const forgedResponse = await fetch(
        `${tokenBaseUrl}/api/projects/${projectId}/preview/${randomUUID()}/pages/index.html`,
        { headers: { Origin: 'null' } },
      );
      expect(forgedResponse.status).toBe(404);
    } finally {
      if (tokenBaseUrl) {
        await fetch(`${tokenBaseUrl}/api/projects/${projectId}`, {
          method: 'DELETE',
          headers: { authorization: `Bearer ${token}` },
        }).catch(() => {});
      }
      if (shutdown) await Promise.resolve(shutdown());
      if (tokenServer) await new Promise<void>((resolve) => tokenServer!.close(() => resolve()));
      if (previousToken === undefined) delete process.env.OD_API_TOKEN;
      else process.env.OD_API_TOKEN = previousToken;
    }
  });

  it('rejects invalid preview scopes and escaping preview-url paths', async () => {
    const projectId = await createProject();
    await writeProjectFile(projectId, 'index.html', '<!doctype html>');

    const invalidScope = await fetch(`${baseUrl}/api/projects/${projectId}/preview/bad/index.html`);
    expect(invalidScope.status).toBe(400);

    const escapingPath = await fetch(
      `${baseUrl}/api/projects/${projectId}/preview-url?file=${encodeURIComponent('../index.html')}`,
    );
    expect(escapingPath.status).toBe(400);
  });
});

describe('project preview HTML rewriting', () => {
  const rewriteReference = (reference: string): string => `/preview/${reference}`;

  it('preserves scripts while rewriting CSS URLs elsewhere in the document', () => {
    const script = "const css = 'url(\"assets/runtime.png\")'; "
      + "const url = 'blob:preview'; URL.revokeObjectURL(url);";
    const html = [
      '<!doctype html><html><head>',
      '<!-- code sample: <script> -->',
      '<textarea><script></textarea>',
      `<script>${script}</script>`,
      '</head><body>',
      '<style>.hero { background: url("assets/hero.png"); }</style>',
      '</body></html>',
    ].join('');

    const rewritten = rewriteOutsideExecutableHtmlRanges(html, (chunk) =>
      chunk.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (match, quote: string, reference: string) => {
        const rewrittenReference = rewriteReference(reference);
        return rewrittenReference === reference
          ? match
          : `url(${quote}${rewrittenReference}${quote})`;
      }));

    expect(rewritten).toContain(`<script>${script}</script>`);
    expect(rewritten).toContain('url("/preview/assets/hero.png")');
  });

  it('preserves executable HTML attributes while rewriting CSS URLs', () => {
    const html = [
      '<button onclick="URL.revokeObjectURL(url)" style="background: url(assets/hero.png)">Revoke</button>',
      '<a href="javascript:URL.revokeObjectURL(url)">Revoke</a>',
      '<iframe srcdoc="<script>URL.revokeObjectURL(url)</script>"></iframe>',
    ].join('');

    const rewritten = rewriteOutsideExecutableHtmlRanges(html, (chunk) =>
      chunk.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (_match, quote: string, reference: string) =>
        `url(${quote}${rewriteReference(reference)}${quote})`));

    expect(rewritten).toContain(
      'onclick="URL.revokeObjectURL(url)" style="background: url(/preview/assets/hero.png)"',
    );
    expect(rewritten).toContain('href="javascript:URL.revokeObjectURL(url)"');
    expect(rewritten).toContain('srcdoc="<script>URL.revokeObjectURL(url)</script>"');
  });

  it('preserves an unclosed script through the end of the document', () => {
    const html = '<script>const url = "blob:preview"; URL.revokeObjectURL(url)';

    expect(rewriteOutsideExecutableHtmlRanges(html, (chunk) =>
      chunk.replace('blob:preview', rewriteReference('blob:preview')))).toBe(html);
  });

  it('treats a self-closing slash on an HTML script as unclosed', () => {
    const html = '<script/>const url = "blob:preview"; URL.revokeObjectURL(url)';

    expect(rewriteOutsideExecutableHtmlRanges(html, (chunk) =>
      chunk.replace('blob:preview', rewriteReference('blob:preview')))).toBe(html);
  });

  it('continues rewriting after a self-closing SVG script', () => {
    const html = '<svg><script src="runtime.js" /></svg>'
      + '<style>body { background: url(assets/hero.png); }</style>';

    expect(rewriteOutsideExecutableHtmlRanges(html, (chunk) =>
      chunk.replace('assets/hero.png', rewriteReference('assets/hero.png'))))
      .toContain('url(/preview/assets/hero.png)');
  });

  it('avoids collisions with protected range markers already in the document', () => {
    const script = 'const marker = "__OD_PROTECTED_HTML_RANGE_";';
    const html = `<style>.__OD_PROTECTED_HTML_RANGE_ { background: url(assets/hero.png); }</style>`
      + `<script>${script}</script>`;

    const rewritten = rewriteOutsideExecutableHtmlRanges(html, (chunk) =>
      chunk.replace('assets/hero.png', rewriteReference('assets/hero.png')));

    expect(rewritten).toContain('.__OD_PROTECTED_HTML_RANGE_');
    expect(rewritten).toContain('url(/preview/assets/hero.png)');
    expect(rewritten).toContain(`<script>${script}</script>`);
  });

  it('bounds marker allocation for long prefix-like input', () => {
    const script = 'const url = "blob:preview"; URL.revokeObjectURL(url);';
    const html = `${'_'.repeat(100_000)}__OD_PROTECTED_HTML_RANGE_`
      + `<style>body { background: url(assets/hero.png); }</style>`
      + `<script>${script}</script>`;
    const startedAt = performance.now();

    const rewritten = rewriteOutsideExecutableHtmlRanges(html, (chunk) =>
      chunk.replace('assets/hero.png', rewriteReference('assets/hero.png')));

    expect(performance.now() - startedAt).toBeLessThan(2_000);
    expect(rewritten).toContain('url(/preview/assets/hero.png)');
    expect(rewritten).toContain(`<script>${script}</script>`);
  }, 15_000);
});
