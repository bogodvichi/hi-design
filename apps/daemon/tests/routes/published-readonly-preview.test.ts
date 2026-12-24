import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ProjectPreviewUrlResponse } from '@open-design/contracts';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { bindTaskDependency, TaskDependencyError } from '../../src/artifacts/task-dependencies.js';
import * as projectFiles from '../../src/projects.js';
import { registerProjectFileRoutes } from '../../src/routes/project/index.js';

async function startPublishedPreviewFixture(taskIds: string[], options: { withImportMap?: boolean; padding?: number; html?: string } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'od-published-preview-'));
  const dir = path.join(root, taskIds[0]!);
  await mkdir(dir);
  const runtimeRoot = '.od-resources/fixed-hui';
  const importMap = options.withImportMap ? `<script type="importmap">{"imports":{"hui":"./${runtimeRoot}/hui.js"}}</script>` : '';
  const html = options.html ?? `${importMap}<script type="module" src="./vue.js"></script>${' '.repeat(options.padding ?? 0)}`;
  const dependency = 'export const vue = "published";';
  await writeFile(path.join(dir, 'index.html'), html);
  await writeFile(path.join(dir, 'vue.js'), dependency);
  const hui = 'import "./locale.js"; export const hui = "pinned";';
  await mkdir(path.join(dir, runtimeRoot), { recursive: true });
  await writeFile(path.join(dir, runtimeRoot, 'hui.js'), hui);
  await writeFile(path.join(dir, runtimeRoot, 'locale.js'), 'export const locale = "pinned";');
  await writeFile(path.join(dir, runtimeRoot, 'private.js'), 'not in the runtime binding');
  const metadata = { runtimeDependencies: [await bindTaskDependency(dir, runtimeRoot, ['hui.js', 'locale.js'])] };
  for (const id of taskIds.slice(1)) {
    await cp(dir, path.join(root, id), { recursive: true });
  }
  const entry = (name: string, content: string) => ({ path: name, size: Buffer.byteLength(content), digest: createHash('sha256').update(content).digest('hex') });
  const context = { workspaceId: 'workspace', workspaceMemberId: 'member', workspaceType: 'team', role: 'member' };
  const scopes = new Map<string, {
    taskId: string;
    workspace: { workspaceId: string; workspaceMemberId: string };
    expiresAt: number;
  }>();
  const published = { version: 3, versionId: 'revision-3', manifest: { entries: [entry('index.html', html), entry('vue.js', dependency)] } };
  const pullResource = vi.fn(async () => published);
  const verifyAuthority = vi.fn(async (_request: { get: (name: string) => string | undefined }) => ({
    ok: true,
    context: { ...context },
  }));
  let actor = 'account-1';
  const readFile = vi.fn(projectFiles.readProjectFile);
  const recheckDependencies = vi.fn(async () => {});
  const beginDependencies = () => {
    const identity = actor;
    return { recheck: recheckDependencies, assertIdentity: () => {
      if (identity !== actor) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Dependency account changed');
    } };
  };
  const checkDependencies = vi.fn(async () => {
    const authority = beginDependencies();
    await authority.recheck();
    return authority;
  });
  function resolveScope(taskId: string, scope: string) {
    const record = scopes.get(scope);
    return record?.taskId === taskId && record.expiresAt > Date.now() ? record : undefined;
  }
  const app = express();
  registerProjectFileRoutes(app, {
    db: {},
    http: { sendApiError: (res: express.Response, status: number, code: string) => res.status(status).json({ error: { code } }) },
    paths: { PROJECTS_DIR: root, RUNTIME_DATA_DIR: root, DESIGN_SYSTEMS_DIR: '', USER_DESIGN_SYSTEMS_DIR: '' },
    uploads: { upload: { single: () => (_req: unknown, _res: unknown, next: () => void) => next() } }, node: { fs },
    projectStore: { getProject: (_db: unknown, id: string) => taskIds.includes(id) ? { id, metadata } : null, getWorkspaceProject: () => null, getWorkspaceProjectByProjectId: () => context },
    authorizeProjectRequest: async () => true,
    verifyWorkspaceRequestAuthority: verifyAuthority,
    dependencyActorIdentity: () => actor,
    hdwCloudClient: {
      getTeamProject: async (_workspace: string, taskId: string) => ({ resourceId: taskId }),
      pullResource,
    },
    projectFiles: { ...projectFiles, readProjectFile: readFile, checkTaskDependencyAccess: checkDependencies, beginTaskDependencyAccess: beginDependencies }, documents: {}, artifacts: {},
    projectPreviewScopes: {
      mint: (taskId: string, workspace: typeof context) => {
        const id = randomUUID();
        scopes.set(id, { taskId, workspace, expiresAt: Date.now() + 60_000 });
        return id;
      },
      revoke: (scope: string) => scopes.delete(scope),
      resolve: (taskId: string, scope: string) => resolveScope(taskId, scope)?.workspace,
      validate: (taskId: string, scope: string) => Boolean(resolveScope(taskId, scope)),
      expiresAt: (taskId: string, scope: string) => resolveScope(taskId, scope)?.expiresAt,
    },
  } as unknown as Parameters<typeof registerProjectFileRoutes>[1]);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture address');
  const base = `http://127.0.0.1:${address.port}`;
  return {
    base, dir, html, dependency, runtimeRoot, hui, readFile, pullResource, verifyAuthority, published, context, recheckDependencies,
    switchActor: () => { actor = 'account-2'; },
    clearRuntimeBindings: () => { metadata.runtimeDependencies = []; },
    prepareUrl: (taskId: string) => `${base}/api/projects/${taskId}/preview-url?file=index.html&publishedVersion=3`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    },
  };
}

it('checks dependency access once per immutable cached response and immediately honors revocation', async () => {
  const fixture = await startPublishedPreviewFixture(['task']);
  try {
    const preview = await (await fetch(fixture.prepareUrl('task'))).json() as ProjectPreviewUrlResponse;
    const url = fixture.base + preview.url.replace('index.html', 'vue.js');
    fixture.recheckDependencies.mockClear();

    expect(await (await fetch(url)).text()).toBe(fixture.dependency);
    expect(fixture.recheckDependencies).toHaveBeenCalledTimes(1);

    fixture.recheckDependencies.mockRejectedValueOnce(new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Dependency no longer shared'));
    const revoked = await fetch(url);
    expect(revoked.status).toBe(403);
    expect(await revoked.json()).toEqual({ error: { code: 'DEPENDENCY_ACCESS_DENIED' } });
  } finally {
    await fixture.close();
  }
});

it('serves ordinary scoped scripts after one live check and immediately honors revocation', async () => {
  const fixture = await startPublishedPreviewFixture(['task']);
  try {
    const first = await fetch(fixture.base + '/api/projects/task/preview-url?file=index.html');
    expect(first.status).toBe(200);
    const preview = await first.json() as ProjectPreviewUrlResponse;
    const url = fixture.base + preview.url.replace('index.html', 'vue.js');
    fixture.recheckDependencies.mockClear();

    expect(await (await fetch(url)).text()).toBe(fixture.dependency);
    expect(fixture.recheckDependencies).toHaveBeenCalledTimes(1);

    fixture.recheckDependencies.mockRejectedValueOnce(new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Dependency no longer shared'));
    const revoked = await fetch(url);
    expect(revoked.status).toBe(403);
    expect(await revoked.json()).toEqual({ error: { code: 'DEPENDENCY_ACCESS_DENIED' } });
  } finally {
    await fixture.close();
  }
});

it('returns same-scope preload URLs for verified static imports and drops hints for changed bytes', async () => {
  const fixture = await startPublishedPreviewFixture(['task']);
  try {
    const { dir, runtimeRoot } = fixture;
    await writeFile(path.join(dir, 'index.html'), '<script type="importmap">{"imports":{"hui":"./'
      + runtimeRoot + '/hui.js"}}</script><script type="module" src="./vue.js"></script>');
    const prepare = fixture.base + '/api/projects/task/preview-url?file=index.html&runtime=application';
    const response = await fetch(prepare);
    expect(response.status).toBe(200);
    const preview = await response.json() as ProjectPreviewUrlResponse;
    const href = (name: string) => preview.url.replace('index.html', runtimeRoot + '/' + name);
    expect(preview.modulePreloadDependencies).toEqual([{ module: href('hui.js'), imports: [href('locale.js')] }]);

    fixture.recheckDependencies.mockClear();
    expect(await (await fetch(fixture.base + href('locale.js'))).text()).toBe('export const locale = "pinned";');
    expect(fixture.recheckDependencies).toHaveBeenCalledTimes(1);
    fixture.recheckDependencies.mockRejectedValueOnce(new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Dependency no longer shared'));
    expect((await fetch(fixture.base + href('locale.js'))).status).toBe(403);
    fixture.recheckDependencies.mockImplementationOnce(async () => fixture.switchActor());
    expect((await fetch(fixture.base + href('locale.js'))).status).toBe(403);

    await writeFile(path.join(dir, runtimeRoot, 'hui.js'), 'import "./private.js";');
    const changed = await (await fetch(prepare)).json() as ProjectPreviewUrlResponse;
    expect(changed.modulePreloadDependencies).toBeUndefined();
    expect((await fetch(fixture.base + href('hui.js'))).status).toBe(409);

    fixture.recheckDependencies.mockImplementationOnce(async () => fixture.clearRuntimeBindings());
    const replaced = await fetch(fixture.base + href('locale.js'));
    expect(replaced.status).toBe(409);
    expect(await replaced.json()).toEqual({ error: { code: 'DEPENDENCY_CHANGED' } });
  } finally {
    await fixture.close();
  }
});

it('returns scoped preload dependencies from the verified published HTML and pinned runtime', async () => {
  const fixture = await startPublishedPreviewFixture(['task'], { withImportMap: true });
  try {
    const prepare = fixture.prepareUrl('task');
    const response = await fetch(prepare);
    expect(response.status).toBe(200);
    const preview = await response.json() as ProjectPreviewUrlResponse;
    const runtime = preview.url.replace('index.html', fixture.runtimeRoot);
    expect(preview.modulePreloadDependencies).toEqual([{
      module: runtime + '/hui.js', imports: [runtime + '/locale.js'],
    }]);
    expect(preview.publishedSource).toBeUndefined();
    const bootstrap = await (await fetch(prepare + '&document=source')).json() as ProjectPreviewUrlResponse;
    expect(bootstrap.url).toBe(preview.url);
    expect(bootstrap.publishedSource).toBe(fixture.html);
    expect(bootstrap.modulePreloadDependencies).toEqual(preview.modulePreloadDependencies);
    // The first module request verifies pinned bytes without the generic file read.
    fixture.readFile.mockClear();
    expect(await (await fetch(fixture.base + runtime + '/locale.js')).text()).toBe('export const locale = "pinned";');
    expect(fixture.readFile).not.toHaveBeenCalled();

    await writeFile(path.join(fixture.dir, fixture.runtimeRoot, 'hui.js'), 'import "./private.js";');
    expect((await (await fetch(prepare)).json() as ProjectPreviewUrlResponse).modulePreloadDependencies).toBeUndefined();
    expect((await fetch(fixture.base + runtime + '/hui.js')).status).toBe(409);
    fixture.recheckDependencies.mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Dependency no longer shared'));
    const revoked = await fetch(prepare + '&document=source');
    expect(revoked.status).toBe(403);
    expect(await revoked.json()).toEqual({ error: { code: 'DEPENDENCY_ACCESS_DENIED' } });
  } finally {
    await fixture.close();
  }
});

it.each([
  {
    name: 'inline chart scripts',
    head: '<html><head>',
    content: `</head><body><script>const image = '<body><img src="chart.png"></body>'; window.echarts = {};</script>`,
    tail: '</body></html><!-- </body> -->',
  },
  {
    name: 'comments, quoted attributes and raw text',
    head: '<html><!-- <head> --><HEAD data-label="a > b">',
    content: `<style>p::before { content: "</body>" }</style></HEAD><body><textarea></body></textarea>`,
    tail: '</BODY ></html>',
  },
  {
    name: 'a doctype with omitted document tags',
    head: '<!doctype html>',
    content: `<script>const sample = '<head></body> data-od-url-scroll-bridge';</script><main>Chart</main>`,
    tail: '',
  },
])('preserves $name when injecting published preview bridges', async ({ head, content, tail }) => {
  const html = head + content + tail;
  const fixture = await startPublishedPreviewFixture(['task'], { html });
  try {
    const preview = await (await fetch(fixture.prepareUrl('task'))).json() as ProjectPreviewUrlResponse;
    const result = await (await fetch(fixture.base + preview.url)).text();
    expect(result.startsWith(head + '<script data-od-preview-observability>')).toBe(true);
    expect(result.includes(content)).toBe(true);
    expect(result.endsWith(tail)).toBe(true);
    const bodyScripts = result.slice(result.indexOf(content) + content.length, result.length - tail.length);
    for (const bridge of ['scroll', 'selection', 'snapshot']) {
      expect(bodyScripts).toContain(`<script data-od-url-${bridge}-bridge>`);
    }
  } finally {
    await fixture.close();
  }
});

it('keeps large published HTML on the existing scoped document route', async () => {
  const fixture = await startPublishedPreviewFixture(['task'], { padding: 64 * 1024 });
  try {
    const response = await fetch(fixture.prepareUrl('task') + '&document=source');
    expect(response.ok).toBe(true);
    const preview = await response.json() as ProjectPreviewUrlResponse;
    expect(preview.publishedSource).toBeUndefined();
    expect(await (await fetch(fixture.base + preview.url + '?document=source')).text()).toBe(fixture.html);
  } finally {
    await fixture.close();
  }
});

it('shares the authorized published HTML and dependencies while rejecting local edits and a changed actor', async () => {
  const fixture = await startPublishedPreviewFixture(['task']);
  const { base, dir, html, dependency, runtimeRoot, hui, readFile } = fixture;
  const prepare = fixture.prepareUrl('task');
  try {
    const first = await fetch(prepare);
    expect(first.status).toBe(200);
    const preview = await first.json() as ProjectPreviewUrlResponse;
    expect(preview.iframeSandbox).toBe('allow-scripts');
    expect(preview.publishedEntryRevision).toEqual({ mtime: expect.any(Number), size: Buffer.byteLength(html) });
    const second = await fetch(prepare).then(response => response.json()) as ProjectPreviewUrlResponse;
    expect(second.url).toBe(preview.url);
    expect(await (await fetch(base + preview.url)).text()).toContain(html);
    const documentSource = await fetch(`${base}${preview.url}?document=source`);
    expect(documentSource.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(await documentSource.text()).toBe(html);
    expect(await (await fetch(base + preview.url.replace('index.html', 'vue.js'))).text()).toBe(dependency);
    const huiUrl = base + preview.url.replace('index.html', `${runtimeRoot}/hui.js`);
    expect(await (await fetch(huiUrl)).text()).toBe(hui);
    expect(await (await fetch(huiUrl)).text()).toBe(hui);
    expect((await fetch(huiUrl.replace('hui.js', 'private.js'))).status).toBe(404);
    expect(readFile).toHaveBeenCalledTimes(2);

    await writeFile(path.join(dir, 'draft.js'), 'private draft');
    expect((await fetch(prepare)).status).toBe(409);
    expect((await fetch(base + preview.url.replace('index.html', 'draft.js'))).status).toBe(404);
    fixture.switchActor();
    expect((await fetch(base + preview.url)).status).toBe(403);
    expect((await fetch(`${base}${preview.url}?document=source`)).status).toBe(403);
  } finally {
    await fixture.close();
  }
});

it('restores an evicted snapshot for a delayed document and concurrent asset requests on the original scope', async () => {
  const fixture = await startPublishedPreviewFixture(['task-a', 'task-b', 'task-c']);
  const { base, dependency, html, pullResource, readFile, runtimeRoot, hui, verifyAuthority } = fixture;
  try {
    const first = await fetch(fixture.prepareUrl('task-a'));
    expect(first.status).toBe(200);
    const preview = await first.json() as ProjectPreviewUrlResponse;
    for (const id of ['task-b', 'task-c']) {
      expect((await fetch(fixture.prepareUrl(id))).status).toBe(200);
    }

    expect(preview.expiresAt).toBeGreaterThan(Date.now());
    readFile.mockClear();
    pullResource.mockClear();
    verifyAuthority.mockClear();
    const [document, script, runtime] = await Promise.all([
      fetch(base + preview.url),
      fetch(base + preview.url.replace('index.html', 'vue.js')),
      fetch(base + preview.url.replace('index.html', `${runtimeRoot}/hui.js`)),
    ]);
    expect(document.status).toBe(200);
    expect(await document.text()).toContain(html);
    expect(await script.text()).toBe(dependency);
    expect(await runtime.text()).toBe(hui);
    expect(pullResource).toHaveBeenCalledTimes(1);
    expect(readFile).toHaveBeenCalledTimes(2);
    expect(verifyAuthority).toHaveBeenCalledTimes(1);
    const restoreRequest = verifyAuthority.mock.calls[0]![0];
    expect(restoreRequest.get('x-od-workspace-id')).toBe('workspace');
    expect(restoreRequest.get('x-od-workspace-member-id')).toBe('member');

    const reopened = await fetch(fixture.prepareUrl('task-a'));
    expect(reopened.status).toBe(200);
    expect((await reopened.json() as ProjectPreviewUrlResponse).url).toBe(preview.url);
  } finally {
    await fixture.close();
  }
});

it('keeps an evicted published scope bound to its original version, membership and verified bytes', async () => {
  const fixture = await startPublishedPreviewFixture(['task-a', 'task-b', 'task-c']);
  const { base, dependency, dir, published, pullResource, verifyAuthority, context } = fixture;
  try {
    const first = await fetch(fixture.prepareUrl('task-a'));
    expect(first.status).toBe(200);
    const preview = await first.json() as ProjectPreviewUrlResponse;
    for (const id of ['task-b', 'task-c']) {
      expect((await fetch(fixture.prepareUrl(id))).status).toBe(200);
    }

    const url = base + preview.url;
    async function expectSnapshotUnavailable(response: Response) {
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: { code: 'PUBLISHED_PREVIEW_UNAVAILABLE' } });
    }
    pullResource.mockResolvedValueOnce({ ...published, versionId: 'different-revision-3' });
    await expectSnapshotUnavailable(await fetch(url));

    verifyAuthority.mockResolvedValueOnce({ ok: true, context: { ...context, role: 'guest' } });
    await expectSnapshotUnavailable(await fetch(url));

    const draft = dependency.replace('published', 'localedit');
    expect(Buffer.byteLength(draft)).toBe(Buffer.byteLength(dependency));
    await writeFile(path.join(dir, 'vue.js'), draft);
    await expectSnapshotUnavailable(await fetch(url.replace('index.html', 'vue.js')));

    await writeFile(path.join(dir, 'vue.js'), dependency);
    expect(await (await fetch(url.replace('index.html', 'vue.js'))).text()).toBe(dependency);
  } finally {
    await fixture.close();
  }
});
