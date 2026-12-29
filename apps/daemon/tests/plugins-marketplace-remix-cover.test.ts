import express from 'express';
import type http from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPluginRecord } from '@open-design/contracts';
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

    return { cacheDir, server: await listen(app) };
  }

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

  it.each(['preview', 'remix'])('refreshes a stale catalog on direct %s of a new project', async (action) => {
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
      const url = `${server.url}/api/marketplaces/hdw-community/plugins/${published.name}/${action}`;
      const response = await fetch(url, { method: action === 'preview' ? 'GET' : 'POST' });
      expect(response.status).toBe(200);
      if (action === 'preview') {
        expect(await response.text()).toContain('<h1>New project</h1>');
      } else {
        expect(await response.json()).toMatchObject({
          ok: true, project: { name: published.title, metadata: { entryFile: 'index.html' } },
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
