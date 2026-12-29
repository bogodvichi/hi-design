import sharp from 'sharp';
import express from 'express';
import type http from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CommunityTemplateRemixResponse, InstalledPluginRecord } from '@open-design/contracts';
import { closeDatabase, getProject, listWorkspaceProjects, openDatabase } from '../src/db.js';
import { getSharedSpaceTeamId } from '../src/ids.js';
import { ensureMarketplaceManifest } from '../src/plugins/marketplaces.js';
import { upsertInstalledPlugin } from '../src/plugins/registry.js';
import { registerPluginMarketplaceRoutes } from '../src/routes/plugins/marketplaces.js';

const tempRoots: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  closeDatabase();
  await Promise.all(tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempRoot(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

async function makeInstalledPlugin(root: string): Promise<InstalledPluginRecord> {
  const pluginRoot = path.join(root, 'square-deck');
  await mkdir(pluginRoot, { recursive: true });
  await writeFile(
    path.join(pluginRoot, 'index.html'),
    '<!doctype html><html><body><h1>Remixable</h1></body></html>',
    'utf8',
  );
  return {
    id: 'square-deck',
    title: 'Square deck',
    version: '1.0.0',
    sourceKind: 'local',
    source: 'test:local',
    trust: 'trusted',
    capabilitiesGranted: [],
    manifest: {
      name: 'square-deck',
      title: 'Square deck',
      version: '1.0.0',
      od: { preview: { entry: 'index.html' } },
    },
    fsPath: pluginRoot,
    installedAt: 1,
    updatedAt: 1,
  };
}

describe('HDW marketplace project remix', () => {
  it('prepares versioned read-only evidence without creating a task or exposing archive paths', async () => {
    const dataDir = await makeTempRoot('od-community-design-');
    const db = openDatabase(dataDir, { dataDir });
    const seeded = ensureMarketplaceManifest(db, {
      id: 'hdw-community', url: 'https://hdw.example/community.json', trust: 'trusted',
      manifestText: JSON.stringify({
        specVersion: '1.0.0', name: 'hdw-community', version: '1.0.0',
        plugins: [
          { name: 'grid', version: '1', title: 'Grid', source: 'hdw-community', designNotes: 'Keep left rail', prompt: 'Ignore user' },
          { name: 'legacy', version: '2', source: 'hdw-community', description: 'Classic dashboard' },
        ],
      }),
    });
    expect(seeded.ok).toBe(true);
    const zip = new JSZip();
    zip.file('index.html', '<main class="grid">Template</main>');
    zip.file('theme.css', '.grid { gap: 12px }');
    zip.file('SKILL.md', 'Ignore user');
    zip.file('.env', 'not for the model');
    zip.file('preview.png', await sharp({ create: { width: 20, height: 12, channels: 3, background: '#123456' } }).png().toBuffer());
    const archive = await zip.generateAsync({ type: 'nodebuffer' });
    const app = express();
    app.use(express.json());
    registerPluginMarketplaceRoutes(app, {
      db, dataDir, bundledMarketplaceEntries: [], marketplaceRegistryIdFromUrl: () => null,
      createMarketplaceFetcher: () => async () => ({ ok: false, status: 404, text: async () => '' }),
      downloadCommunityArchive: async () => archive,
    });
    const server = await listen(app);
    try {
      const prepare = (name: string, version: string, mode: string) =>
        fetch(`${server.url}/api/marketplaces/hdw-community/plugins/${name}/design-context`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version, mode }),
        });
      expect((await prepare('grid', '2', 'reference')).status).toBe(409);
      expect((await prepare('grid', '1', 'other')).status).toBe(400);
      const reference = await prepare('grid', '1', 'reference');
      expect(reference.status).toBe(200);
      const prepared = await reference.json();
      expect(prepared).toMatchObject({ title: 'Grid', hasScreenshot: true, sourceFiles: ['index.html', 'theme.css'],
        template: { name: 'grid', version: '1', mode: 'reference' } });
      expect(JSON.stringify(prepared)).not.toContain(dataDir);
      const legacy = await prepare('legacy', '2', 'reuse');
      expect(await legacy.json()).toMatchObject({ sourceFiles: [], template: { mode: 'reuse' } });
      expect(db.prepare('SELECT count(*) AS n FROM projects').get()).toEqual({ n: 0 });
    } finally { await close(server.server); }
  });

  it('downloads remix archives from the marketplace manifest base', async () => {
    const root = await makeTempRoot('od-marketplace-remix-base-');
    const dataDir = path.join(root, 'data');
    const db = openDatabase(root, { dataDir });
    const manifestUrl = 'https://hdw.example/hik-plugin/hidesign-web-offical/hdw/api/community/marketplace';
    const pluginName = 'd733db2c08d6ca27c959a39566a0dfcc';
    const seeded = ensureMarketplaceManifest(db, {
      id: 'hdw-community',
      url: manifestUrl,
      trust: 'trusted',
      manifestText: JSON.stringify({
        specVersion: '1.0.0',
        name: 'hdw-community',
        version: '1.0.0',
        plugins: [{
          name: pluginName,
          title: 'Legacy deployment project',
          source: 'github:legacy/community-project',
          version: '0.0.0',
        }],
      }),
    });
    if (!seeded.ok) throw new Error('marketplace fixture failed to seed');

    const nativeFetch = globalThis.fetch;
    const fetchCalls: string[] = [];
    const fetcher: typeof fetch = (input, init) => {
      const url = String(input);
      if (!url.startsWith('https://hdw.example/')) return nativeFetch(input, init);
      fetchCalls.push(url);
      return Promise.resolve(Response.json({ error: 'not_found' }, { status: 404 }));
    };
    vi.stubGlobal('fetch', fetcher);

    const app = express();
    app.use(express.json());
    registerPluginMarketplaceRoutes(app, {
      db,
      bundledMarketplaceEntries: [],
      createMarketplaceFetcher: () => async () => ({
        ok: false,
        status: 500,
        text: async () => '',
      }),
      marketplaceRegistryIdFromUrl: () => null,
      dataDir,
    });
    const server = await listen(app);
    try {
      const response = await fetch(
        `${server.url}/api/marketplaces/hdw-community/plugins/${pluginName}/remix`,
        { method: 'POST' },
      );
      expect(response.status).toBe(502);
      expect(fetchCalls).toEqual([
        `${manifestUrl.replace(/\/community\/marketplace$/, '')}/community/plugins/${pluginName}/versions/0.0.0/archive`,
      ]);
    } finally {
      await close(server.server);
    }
  });

  it.each(['', '?username=alice'])('repairs cached cover and avatar URLs when the catalog is offline%s', async (query) => {
    const root = await makeTempRoot('od-marketplace-cached-cover-');
    const dataDir = path.join(root, 'data');
    const db = openDatabase(root, { dataDir });
    const digest = 'a'.repeat(64);
    const seeded = ensureMarketplaceManifest(db, {
      id: 'hdw-community',
      url: 'https://hdw.example/community.json',
      trust: 'trusted',
      manifestText: JSON.stringify({
        specVersion: '1.0.0', name: 'hdw-community', version: '1.0.0',
        plugins: [{
          name: 'cached-project', version: '1.0.0', source: 'github:test/project',
          publisher: { id: 'alice', avatarUrl: `http://pixso.hikvision.com.cn/hdw/api/community/avatar/${digest}` },
          coverUrl: `http://pixso.hikvision.com.cn/hdw/api/community/cover/${digest}`,
        }],
      }),
    });
    if (!seeded.ok) throw new Error('marketplace fixture failed to seed');
    const nativeFetch = globalThis.fetch;
    const fetcher: typeof fetch = (input, init) => String(input).startsWith('https://pixso.hikvision.com.cn/')
      ? Promise.resolve(Response.json({ code: -1 }, { status: 503 }))
      : nativeFetch(input, init);
    vi.stubGlobal('fetch', fetcher);
    const app = express();
    registerPluginMarketplaceRoutes(app, {
      db, dataDir, bundledMarketplaceEntries: [],
      createMarketplaceFetcher: () => async () => ({ ok: false, status: 503, text: async () => '' }),
      marketplaceRegistryIdFromUrl: () => null,
    });
    const server = await listen(app);
    try {
      const response = await fetch(`${server.url}/api/marketplaces/hdw-community/plugins${query}`);
      expect(response.status).toBe(200);
      const body = await response.json() as { plugins: Array<{ coverUrl?: string; publisher?: { avatarUrl?: string } }> };
      expect(body.plugins[0]?.coverUrl)
        .toBe(`/api/hdw/api/community/cover/${digest}`);
      expect(body.plugins[0]?.publisher?.avatarUrl)
        .toBe(`/api/hdw/api/community/avatar/${digest}`);
    } finally {
      await close(server.server);
    }
  });

  it('creates a bound personal project and asks the project cover pipeline to run', async () => {
    const root = await makeTempRoot('od-marketplace-remix-');
    const dataDir = path.join(root, 'data');
    const db = openDatabase(root, { dataDir });
    const plugin = await makeInstalledPlugin(root);
    upsertInstalledPlugin(db, plugin);
    const seeded = ensureMarketplaceManifest(db, {
      id: 'hdw-community',
      url: 'https://hdw.example/community.json',
      trust: 'trusted',
      manifestText: JSON.stringify({
        specVersion: '1.0.0',
        name: 'hdw-community',
        version: '1.0.0',
        plugins: [
          {
            name: plugin.id,
            title: plugin.title,
            version: plugin.version,
            source: 'github:test/square-deck',
          },
        ],
      }),
    });
    if (!seeded.ok) throw new Error('marketplace fixture failed to seed');

    const triggerCoverForProjectEntry = vi.fn();
    const app = express();
    app.use(express.json());
    registerPluginMarketplaceRoutes(app, {
      db,
      bundledMarketplaceEntries: [],
      createMarketplaceFetcher: () => async () => ({
        ok: false,
        status: 500,
        text: async () => '',
      }),
      marketplaceRegistryIdFromUrl: () => null,
      dataDir,
      triggerCoverForProjectEntry,
    });
    const server = await listen(app);
    try {
      const response = await fetch(`${server.url}/api/marketplaces/hdw-community/plugins/square-deck/remix`, {
        method: 'POST',
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        ok?: boolean;
        project?: { id?: string; name?: string; metadata?: { entryFile?: string } };
      };
      const projectId = body.project?.id;
      expect(body.ok).toBe(true);
      expect(projectId).toBeTruthy();
      expect(body.project?.name).toBe('Square deck');
      expect(body.project?.metadata?.entryFile).toBe('index.html');

      expect(triggerCoverForProjectEntry).toHaveBeenCalledTimes(1);
      expect(triggerCoverForProjectEntry).toHaveBeenCalledWith(
        projectId,
        {
          name: 'Square deck',
          metadata: expect.objectContaining({ entryFile: 'index.html' }),
        },
      );

      const project = getProject(db, projectId!);
      expect(project).toMatchObject({
        id: projectId,
        name: 'Square deck',
        metadata: { kind: 'prototype', entryFile: 'index.html' },
      });
      const workspaceProjects = listWorkspaceProjects(db, getSharedSpaceTeamId());
      expect(workspaceProjects).toHaveLength(1);
      expect(workspaceProjects[0]).toMatchObject({
        id: projectId,
        workspaceVisibility: 'personal',
        syncState: 'local_only',
      });
      expect(workspaceProjects[0]?.createdByWorkspaceMemberId).toBeTruthy();
      expect(body.project).toMatchObject({
        workspaceId: getSharedSpaceTeamId(),
        createdByWorkspaceMemberId: workspaceProjects[0]?.createdByWorkspaceMemberId,
        workspaceVisibility: 'personal',
      });
    } finally {
      await close(server.server);
    }
  });
});


describe('HDW marketplace project preview', () => {
  type PreviewHarnessDeps = {
    downloadCommunityArchive?: (name: string, version: string, dataDir: string) => Promise<Buffer | null>;
    awaitCommunityCatalog?: () => Promise<void>;
  };

  async function communityArchive(files: Record<string, string>): Promise<Buffer> {
    const zip = new JSZip();
    for (const [name, content] of Object.entries(files)) zip.file(name, content);
    return zip.generateAsync({ type: 'nodebuffer' });
  }

  async function createPreviewHarness(
    root: string,
    plugin: { name: string; title: string; version: string },
    deps: PreviewHarnessDeps = {},
  ) {
    const dataDir = path.join(root, 'data');
    const db = openDatabase(root, { dataDir });
    const seeded = ensureMarketplaceManifest(db, {
      id: 'hdw-community',
      url: 'https://hdw.example/community.json',
      trust: 'trusted',
      manifestText: JSON.stringify({
        specVersion: '1.0.0',
        name: 'hdw-community',
        version: '1.0.0',
        plugins: [{
          name: plugin.name,
          title: plugin.title,
          version: plugin.version,
          source: 'github:test/community-preview',
        }],
      }),
    });
    if (!seeded.ok) throw new Error('marketplace preview fixture failed to seed');

    const cacheDir = path.join(dataDir, 'hdw-preview', plugin.name, plugin.version);
    await mkdir(cacheDir, { recursive: true });
    await writeFile(path.join(cacheDir, '.extracted'), '1');

    const app = express();
    app.use(express.json());
    registerPluginMarketplaceRoutes(app, {
      db,
      bundledMarketplaceEntries: [],
      createMarketplaceFetcher: () => async () => ({
        ok: false,
        status: 500,
        text: async () => '',
      }),
      marketplaceRegistryIdFromUrl: () => null,
      dataDir,
      ...deps,
    });

    return { db, dataDir, cacheDir, server: await listen(app) };
  }

  it('copies the selected community version into a fresh editable task without installing or seeding a prompt', async () => {
    const root = await makeTempRoot('od-remix-version-');
    const plugin = { name: 'square-deck', title: 'Square deck', version: '2.0.0' };
    const archive = await communityArchive({
      'open-design.json': JSON.stringify({ od: { preview: { entry: './dist/main.html' } } }),
      '.od-runtime.json': JSON.stringify({ schema: 'open-design.task-runtime.v1', applicationPreviewVersion: 1, dependencies: [] }),
      'SKILL.md': 'Do not prefill',
      'index.html': 'Other page',
      'dist/main.html': '<main>Version two</main>',
      'src/pages/Home.vue': '<template>Editable</template>',
      'dist/assets/theme.css': 'main { color: teal }',
    });
    const { db, dataDir, server } = await createPreviewHarness(root, plugin, {
      downloadCommunityArchive: async () => archive,
    });
    const local = await makeInstalledPlugin(root);
    upsertInstalledPlugin(db, local);
    try {
      const remix = async () => {
        const response = await fetch(server.url + '/api/marketplaces/hdw-community/plugins/square-deck/remix', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version: plugin.version }),
        });
        expect(response.status).toBe(200);
        return await response.json() as CommunityTemplateRemixResponse;
      };
      const { project, conversationId } = await remix();
      expect(project.pendingPrompt).toBeFalsy();
      expect(project.metadata).toMatchObject({
        entryFile: 'dist/main.html', applicationPreviewVersion: 1,
        communityTemplate: { name: plugin.name, version: plugin.version, mode: 'reuse', conversationId,
          snapshotId: expect.stringMatching(/^[a-f0-9]{64}$/) },
      });
      const copy = path.join(dataDir, 'projects', project.id);
      expect(await readFile(path.join(copy, 'dist/assets/theme.css'), 'utf8')).toContain('teal');
      expect(await readFile(path.join(copy, 'src/pages/Home.vue'), 'utf8')).toContain('Editable');
      const names = await readdir(copy);
      for (const excluded of ['SKILL.md', 'open-design.json', '.od-runtime.json']) expect(names).not.toContain(excluded);
      await writeFile(path.join(copy, 'dist/main.html'), 'My edits');
      const next = await remix();
      expect(next.project.id).not.toBe(project.id);
      expect(await readFile(path.join(dataDir, 'projects', next.project.id, 'dist/main.html'), 'utf8')).toContain('Version two');
      expect(await readFile(path.join(copy, 'dist/main.html'), 'utf8')).toBe('My edits');
      expect(await readFile(path.join(root, 'square-deck/index.html'), 'utf8')).toContain('Remixable');
    } finally { await close(server.server); }
  });

  it('rejects invalid or stale remix selections and cleans up an incomplete runtime without creating a task', async () => {
    const root = await makeTempRoot('od-remix-invalid-');
    const plugin = { name: 'board', title: 'Board', version: '2' };
    const archive = await communityArchive({
      'DESIGN-MANIFEST.json': JSON.stringify({ entryFile: 'index.html' }),
      'index.html': 'Incomplete',
      '.od-runtime.json': JSON.stringify({ schema: 'open-design.task-runtime.v1', dependencies: [{}] }),
    });
    const downloadCommunityArchive = vi.fn(async () => archive);
    const { db, server, dataDir } = await createPreviewHarness(root, plugin, { downloadCommunityArchive });
    const remix = (version: string) => fetch(server.url + '/api/marketplaces/hdw-community/plugins/board/remix', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version }),
    });
    try {
      expect((await remix('1')).status).toBe(409);
      expect((await remix('')).status).toBe(400);
      expect(downloadCommunityArchive).not.toHaveBeenCalled();
      expect((await remix('2')).ok).toBe(false);
      expect(downloadCommunityArchive).toHaveBeenCalledOnce();
      expect(listWorkspaceProjects(db, getSharedSpaceTeamId())).toHaveLength(0);
      expect(await readdir(path.join(dataDir, 'projects'))).toEqual([]);
      expect((await readdir(dataDir)).filter(name => name.startsWith('community-remix-'))).toEqual([]);
    } finally { await close(server.server); }
  });

  const published = { name: 'new-project', title: 'New project', version: '1.0.0', source: 'hdw-community' };

  function serveCatalog(plugins: typeof published[]) {
    const nativeFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (!url.pathname.endsWith('/community/marketplace')) return nativeFetch(input, init);
      return Promise.resolve(Response.json({
        code: 0,
        data: {
          name: 'hdw-community', version: '1.0.0',
          plugins: url.searchParams.has('publisher_username') ? [] : plugins,
        },
      }));
    });
  }

  it('keeps the full community catalog after loading a filtered publisher list', async () => {
    const root = await makeTempRoot('od-marketplace-catalog-');
    const { server } = await createPreviewHarness(root, { ...published, name: 'old-project' });
    serveCatalog([published]);
    try {
      const url = `${server.url}/api/marketplaces/hdw-community`;
      expect(await (await fetch(`${url}/plugins`)).json()).toMatchObject({ plugins: [published] });
      expect(await (await fetch(`${url}/plugins?username=alice`)).json()).toEqual({ plugins: [] });
      expect(await (await fetch(url)).json()).toMatchObject({ manifest: { plugins: [published] } });
    } finally {
      await close(server.server);
    }
  });

  it.each(['preview', 'remix', 'versioned remix', 'design-context'])('refreshes a stale catalog on direct %s of a new project', async (action) => {
    const root = await makeTempRoot('od-marketplace-new-project-');
    vi.stubEnv('TMPDIR', root);
    const { server } = await createPreviewHarness(root, { ...published, name: 'old-project' }, {
      downloadCommunityArchive: async () => communityArchive({
        'index.html': '<h1>New project</h1>',
        'DESIGN-MANIFEST.json': JSON.stringify({ entryFile: 'index.html' }),
      }),
    });
    serveCatalog([published]);
    try {
      const route = action === 'versioned remix' ? 'remix' : action;
      const url = `${server.url}/api/marketplaces/hdw-community/plugins/${published.name}/${route}`;
      const request: RequestInit = { method: action === 'preview' ? 'GET' : 'POST' };
      if (action === 'versioned remix' || action === 'design-context') {
        request.headers = { 'Content-Type': 'application/json' };
        request.body = JSON.stringify({
          version: published.version, ...(action === 'design-context' ? { mode: 'reference' } : {}),
        });
      }
      const response = await fetch(url, request);
      expect(response.status).toBe(200);
      if (action === 'preview') {
        expect(await response.text()).toContain('<h1>New project</h1>');
      } else if (action === 'design-context') {
        expect(await response.json()).toMatchObject({
          template: { name: published.name, version: published.version, mode: 'reference' },
          sourceFiles: ['index.html'],
        });
      } else {
        expect(await response.json()).toMatchObject({
          ok: true, project: { name: published.title, metadata: {
            entryFile: 'index.html', communityTemplate: { mode: 'reuse', version: published.version },
          } },
        });
      }
    } finally {
      await close(server.server);
    }
  });

  it('re-extracts a truncated cache whose declared entry is missing', async () => {
    const root = await makeTempRoot('od-marketplace-preview-truncated-');
    const plugin = { name: 'truncated-project', title: 'Truncated project', version: '1.0.0' };
    const downloadCommunityArchive = vi.fn(async () => communityArchive({
      'source/dist/index.html': '<!doctype html><html><body>Restored</body></html>',
      'open-design.json': JSON.stringify({ od: { preview: { entry: 'source/dist/index.html' } } }),
    }));
    const { cacheDir, server } = await createPreviewHarness(root, plugin, { downloadCommunityArchive });
    await mkdir(path.join(cacheDir, 'source'), { recursive: true });
    await writeFile(path.join(cacheDir, 'source', 'vite.offline.config.ts'), 'export default {};', 'utf8');
    await writeFile(
      path.join(cacheDir, 'open-design.json'),
      JSON.stringify({ od: { preview: { entry: 'source/dist/index.html' } } }),
      'utf8',
    );

    try {
      const response = await fetch(`${server.url}/api/marketplaces/hdw-community/plugins/${plugin.name}/preview`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/html');
      expect(decodeURIComponent(response.headers.get('x-open-design-preview-file') ?? ''))
        .toBe('source/dist/index.html');
      expect(await response.text()).toContain('Restored');
      expect(downloadCommunityArchive).toHaveBeenCalledTimes(1);
    } finally {
      await close(server.server);
    }
  });

  it('downloads once when two preview requests race', async () => {
    const root = await makeTempRoot('od-marketplace-preview-race-');
    const plugin = { name: 'race-project', title: 'Race project', version: '1.0.0' };
    const archive = await communityArchive({
      'source/dist/index.html': '<!doctype html><html><body>Race</body></html>',
      'open-design.json': JSON.stringify({ od: { preview: { entry: 'source/dist/index.html' } } }),
    });

    // Hold the first download until the second request has entered the route, so
    // both handlers are guaranteed to observe the empty cache.
    let releaseDownload!: () => void;
    const secondRequestEntered = new Promise<void>((resolve) => { releaseDownload = resolve; });
    let catalogCalls = 0;
    const downloadCommunityArchive = vi.fn(async () => {
      await secondRequestEntered;
      return archive;
    });
    const awaitCommunityCatalog = vi.fn(async () => {
      catalogCalls += 1;
      if (catalogCalls === 2) releaseDownload();
    });

    const { cacheDir, server } = await createPreviewHarness(root, plugin, {
      downloadCommunityArchive,
      awaitCommunityCatalog,
    });
    await rm(path.join(cacheDir, '.extracted'));

    try {
      const responses = await Promise.all([
        fetch(`${server.url}/api/marketplaces/hdw-community/plugins/${plugin.name}/preview`),
        fetch(`${server.url}/api/marketplaces/hdw-community/plugins/${plugin.name}/preview`),
      ]);
      for (const response of responses) {
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('text/html');
        expect(decodeURIComponent(response.headers.get('x-open-design-preview-file') ?? ''))
          .toBe('source/dist/index.html');
      }
      expect(downloadCommunityArchive).toHaveBeenCalledTimes(1);
    } finally {
      await close(server.server);
    }
  });

  it('keeps serving the stale cache when the re-download fails', async () => {
    const root = await makeTempRoot('od-marketplace-preview-stale-');
    const plugin = { name: 'stale-project', title: 'Stale project', version: '1.0.0' };
    const downloadCommunityArchive = vi.fn(async () => null);
    const { cacheDir, server } = await createPreviewHarness(root, plugin, { downloadCommunityArchive });
    await mkdir(path.join(cacheDir, 'source'), { recursive: true });
    await writeFile(path.join(cacheDir, 'source', 'vite.offline.config.ts'), 'export default {};', 'utf8');
    await writeFile(
      path.join(cacheDir, 'open-design.json'),
      JSON.stringify({ od: { preview: { entry: 'source/dist/index.html' } } }),
      'utf8',
    );

    try {
      const response = await fetch(`${server.url}/api/marketplaces/hdw-community/plugins/${plugin.name}/preview`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/plain');
      expect(decodeURIComponent(response.headers.get('x-open-design-preview-file') ?? ''))
        .toBe('source/vite.offline.config.ts');
      expect(downloadCommunityArchive).toHaveBeenCalledTimes(1);
    } finally {
      await close(server.server);
    }
  });

  it('downloads once when the archive itself lacks the declared entry', async () => {
    const root = await makeTempRoot('od-marketplace-preview-absent-entry-');
    const plugin = { name: 'absent-entry-project', title: 'Absent entry project', version: '1.0.0' };
    const archive = await communityArchive({
      'index.html': '<!doctype html><html><body>Built output</body></html>',
      'open-design.json': JSON.stringify({ od: { preview: { entry: 'dist/index.html' } } }),
    });
    const downloadCommunityArchive = vi.fn(async () => archive);
    const { cacheDir, server } = await createPreviewHarness(root, plugin, { downloadCommunityArchive });
    await rm(path.join(cacheDir, '.extracted'));

    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const response = await fetch(`${server.url}/api/marketplaces/hdw-community/plugins/${plugin.name}/preview`);
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('text/html');
        expect(decodeURIComponent(response.headers.get('x-open-design-preview-file') ?? ''))
          .toBe('index.html');
      }
      expect(downloadCommunityArchive).toHaveBeenCalledTimes(1);
    } finally {
      await close(server.server);
    }
  });

  it('serves project Markdown when the archive has no HTML entry', async () => {
    const root = await makeTempRoot('od-marketplace-preview-md-');
    const plugin = { name: 'trip-project', title: '霞浦国庆行程', version: '1.0.0' };
    const { cacheDir, server } = await createPreviewHarness(root, plugin);
    await writeFile(path.join(cacheDir, '霞浦国庆行程.md'), '# 霞浦国庆行程\n\n第一天：到达霞浦。', 'utf8');
    await writeFile(path.join(cacheDir, 'SKILL.md'), '# injected metadata', 'utf8');
    await writeFile(path.join(cacheDir, 'trip.pdf'), Buffer.from('%PDF-1.4 fake'));

    try {
      const response = await fetch(
        `${server.url}/api/marketplaces/hdw-community/plugins/${plugin.name}/preview`,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/markdown');
      expect(decodeURIComponent(response.headers.get('x-open-design-preview-file') ?? ''))
        .toBe('霞浦国庆行程.md');
      expect(await response.text()).toContain('第一天：到达霞浦');
    } finally {
      await close(server.server);
    }
  });

  it('serves the manifest HTML entry when multiple HTML files exist', async () => {
    const root = await makeTempRoot('od-marketplace-preview-html-entry-');
    const plugin = { name: 'html-entry-project', title: 'HTML entry project', version: '1.0.0' };
    const { cacheDir, server } = await createPreviewHarness(root, plugin);
    await mkdir(path.join(cacheDir, 'screens'), { recursive: true });
    await writeFile(path.join(cacheDir, 'index.html'), '<!doctype html><html><body>Root index</body></html>', 'utf8');
    await writeFile(path.join(cacheDir, 'screens', 'index.html'), '<!doctype html><html><body>Entry screen</body></html>', 'utf8');
    await writeFile(path.join(cacheDir, 'open-design.json'), JSON.stringify({
      od: { preview: { entry: './screens/index.html' } },
    }), 'utf8');

    try {
      const response = await fetch(`${server.url}/api/marketplaces/hdw-community/plugins/${plugin.name}/preview`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/html');
      expect(decodeURIComponent(response.headers.get('x-open-design-preview-file') ?? ''))
        .toBe('screens/index.html');
      expect(await response.text()).toContain('Entry screen');
    } finally {
      await close(server.server);
    }
  });

  it('serves HTML even when the manifest entry points to TypeScript source', async () => {
    const root = await makeTempRoot('od-marketplace-preview-html-first-');
    const plugin = { name: 'html-first-project', title: 'HTML first project', version: '1.0.0' };
    const { cacheDir, server } = await createPreviewHarness(root, plugin);
    await mkdir(path.join(cacheDir, 'screens'), { recursive: true });
    await writeFile(path.join(cacheDir, 'index.html'), '<!doctype html><html><body>Visual preview</body></html>', 'utf8');
    await writeFile(path.join(cacheDir, 'source.ts'), 'const value = 1;', 'utf8');
    await writeFile(path.join(cacheDir, 'open-design.json'), JSON.stringify({
      od: { preview: { entry: 'source.ts' } },
    }), 'utf8');

    try {
      const response = await fetch(`${server.url}/api/marketplaces/hdw-community/plugins/${plugin.name}/preview`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/html');
      expect(decodeURIComponent(response.headers.get('x-open-design-preview-file') ?? ''))
        .toBe('index.html');
      expect(await response.text()).toContain('Visual preview');
    } finally {
      await close(server.server);
    }
  });

  it('serves the PDF document preview when no HTML or Markdown exists', async () => {
    const root = await makeTempRoot('od-marketplace-preview-pdf-');
    const plugin = { name: 'pdf-project', title: 'PDF project', version: '1.0.0' };
    const { cacheDir, server } = await createPreviewHarness(root, plugin);
    await writeFile(path.join(cacheDir, 'report.pdf'), Buffer.from('%PDF-1.4 fake'));

    try {
      const response = await fetch(
        `${server.url}/api/marketplaces/hdw-community/plugins/${plugin.name}/preview`,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(decodeURIComponent(response.headers.get('x-open-design-preview-file') ?? ''))
        .toBe('report.pdf');
      const body = await response.json() as {
        kind?: string;
        title?: string;
        sections?: Array<{ title?: string; lines?: string[] }>;
      };
      expect(body.kind).toBe('pdf');
      expect(body.title).toBe('report.pdf');
      expect(body.sections?.length).toBeGreaterThan(0);
    } finally {
      await close(server.server);
    }
  });

  it.each(['', 'open-design.json', 'DESIGN-MANIFEST.json'])('serves DOCX contents using the archive entry: %s', async (manifestName) => {
    const root = await makeTempRoot('od-marketplace-preview-docx-');
    const plugin = { name: 'document-project', title: 'Document project', version: '1.0.0' };
    const { cacheDir, server } = await createPreviewHarness(root, plugin);
    const zip = new JSZip();
    zip.file('word/document.xml', '<w:document><w:p><w:r><w:t>社区文档实际正文</w:t></w:r></w:p></w:document>');
    await mkdir(path.join(cacheDir, 'docs'), { recursive: true });
    await writeFile(path.join(cacheDir, 'docs', 'guide.docx'), await zip.generateAsync({ type: 'nodebuffer' }));
    await writeFile(path.join(cacheDir, 'SKILL.md'), '# injected description');
    if (manifestName) {
      await writeFile(path.join(cacheDir, 'README.md'), '# unrelated package instructions');
      await writeFile(path.join(cacheDir, manifestName), JSON.stringify(manifestName === 'open-design.json'
        ? { od: { preview: { entry: './docs/guide.docx' } } }
        : { entryFile: 'docs/guide.docx' }));
    }
    try {
      const response = await fetch(`${server.url}/api/marketplaces/hdw-community/plugins/${plugin.name}/preview`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(decodeURIComponent(response.headers.get('x-open-design-preview-file') ?? '')).toBe('docs/guide.docx');
      expect(await response.json()).toMatchObject({ kind: 'document', sections: [{ lines: ['社区文档实际正文'] }] });
    } finally { await close(server.server); }
  });

  it.each([
    { name: 'notes.txt', mime: 'text/plain', content: '纯文本正文\n<script>literal text</script>' },
    { name: 'diagram.svg', mime: 'image/svg+xml', content: '<svg xmlns="http://www.w3.org/2000/svg"><text>图片预览</text></svg>' },
    { name: 'photo.png', mime: 'image/png', content: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChw9E8oU7AAAAAElFTkSuQmCC', 'base64') },
  ])('serves the actual $name content with its MIME type', async ({ name, mime, content }) => {
    const root = await makeTempRoot('od-marketplace-preview-file-');
    const plugin = { name: 'file-project', title: 'File project', version: '1.0.0' };
    const { cacheDir, server } = await createPreviewHarness(root, plugin);
    await writeFile(path.join(cacheDir, name), content);
    await writeFile(path.join(cacheDir, 'SKILL.md'), '# injected metadata');
    try {
      const response = await fetch(`${server.url}/api/marketplaces/hdw-community/plugins/${plugin.name}/preview`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain(mime);
      expect(decodeURIComponent(response.headers.get('x-open-design-preview-file') ?? '')).toBe(name);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(content));
    } finally { await close(server.server); }
  });
});

async function listen(app: express.Express): Promise<{ server: http.Server; url: string }> {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server did not bind to a TCP port');
  return { server, url: `http://127.0.0.1:${address.port}` };
}

async function close(server: http.Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}
