import express from 'express';
import type http from 'node:http';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, openDatabase } from '../src/db.js';
import {
  HDW_BASE,
  HDW_MARKETPLACE_ID,
  HDW_MARKETPLACE_URL,
  readCoverDigests,
  readHdwCommunityDeletions,
  writeCoverDigest,
  writeHdwCommunityDeletion,
} from '../src/http/hdw.js';
import { writeSsoConfigFile } from '../src/http/hik_logins/hicoo.js';
import {
  ensureMarketplaceManifest,
  getMarketplace,
} from '../src/plugins/marketplaces.js';
import { registerPluginMarketplaceRoutes } from '../src/routes/plugins/marketplaces.js';

type PluginEntry = Record<string, unknown>;
type MarketplacePlugins = PluginEntry[] | ((url: URL) => PluginEntry[] | 'fail');

interface HarnessOptions {
  plugins?: PluginEntry[];
  deleteResponse?: unknown | ((url: URL) => unknown);
  publishResponse?: unknown;
  marketplacePlugins?: MarketplacePlugins;
  marketplaceFetchManifest?: PluginEntry[];
  downloadCommunityArchive?: () => Promise<Buffer | null>;
}

const tempRoots: string[] = [];
const archiveDigest = 'a'.repeat(64);
const coverDigest = 'c'.repeat(64);
const deletedAt = '2026-01-02T00:00:00.000Z';

afterEach(async () => {
  vi.unstubAllGlobals();
  closeDatabase();
  await Promise.all(tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function hdwOk(data: unknown): unknown {
  return { code: 0, msg: 'ok', data };
}

function hdwFail(message: string): unknown {
  return { code: -1, msg: message, error: message };
}

function marketplaceManifest(plugins: PluginEntry[]): Record<string, unknown> {
  return {
    specVersion: '1.0.0',
    name: 'HDW community',
    version: '1.0.0',
    plugins,
  };
}

function pluginEntry(
  name: string,
  publisher = 'alice',
  overrides: PluginEntry = {},
): PluginEntry {
  return {
    name,
    title: 'Community plugin',
    version: '1.0.0',
    source: 'hdw-community',
    publisher: { id: publisher },
    ...overrides,
  };
}

async function createHarness(options: HarnessOptions = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'od-marketplace-community-delete-'));
  tempRoots.push(root);
  const dataDir = path.join(root, 'data');
  await mkdir(dataDir, { recursive: true });
  const db = openDatabase(root, { dataDir });
  const pluginName = 'community-plugin';
  const seededPlugins = options.plugins ?? [pluginEntry(pluginName)];
  const seeded = ensureMarketplaceManifest(db, {
    id: HDW_MARKETPLACE_ID,
    url: HDW_MARKETPLACE_URL,
    trust: 'trusted',
    manifestText: JSON.stringify(marketplaceManifest(seededPlugins)),
  });
  if (!seeded.ok) throw new Error('marketplace fixture failed to seed');

  writeSsoConfigFile(dataDir, {
    username: 'alice',
    cookies: [{ name: 'session', value: 'fixture-cookie', domain: 'pixso.hikvision.com.cn' }],
  });

  const nativeFetch = globalThis.fetch;
  const upstreamCalls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const fetcher: typeof fetch = (input, init) => {
    const url = input instanceof URL
      ? input.toString()
      : typeof input === 'string'
        ? input
        : input.url;
    if (!url.startsWith(HDW_BASE)) return nativeFetch(input, init);

    upstreamCalls.push({ url, init });
    const parsedUrl = new URL(url);
    if (init?.method === 'DELETE') {
      const body = typeof options.deleteResponse === 'function'
        ? options.deleteResponse(parsedUrl)
        : options.deleteResponse ?? hdwOk({ deleted: true });
      return Promise.resolve(Response.json(body));
    }
    if (init?.method === 'POST' && parsedUrl.pathname.endsWith('/community/plugins')) {
      return Promise.resolve(Response.json(
        options.publishResponse ?? hdwOk({
          pluginId: 'plugin-id',
          versionId: 'version-id',
          name: pluginName,
          version: '1.0.0',
        }),
      ));
    }
    if (url.startsWith(HDW_MARKETPLACE_URL)) {
      const selected = typeof options.marketplacePlugins === 'function'
        ? options.marketplacePlugins(parsedUrl)
        : options.marketplacePlugins ?? [];
      if (selected === 'fail') {
        return Promise.resolve(Response.json(
          hdwFail('marketplace unavailable'),
          { status: 503 },
        ));
      }
      return Promise.resolve(Response.json(hdwOk(marketplaceManifest(selected))));
    }
    return Promise.resolve(Response.json(
      { code: -1, msg: 'unexpected upstream request' },
      { status: 500 },
    ));
  };
  vi.stubGlobal('fetch', fetcher);

  const app = express();
  app.use(express.json());
  registerPluginMarketplaceRoutes(app, {
    db,
    dataDir,
    bundledMarketplaceEntries: [],
    createMarketplaceFetcher: () => async () => {
      if (!options.marketplaceFetchManifest) {
        return { ok: false, status: 500, text: async () => '' };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(marketplaceManifest(options.marketplaceFetchManifest!)),
      };
    },
    ...(options.downloadCommunityArchive ? { downloadCommunityArchive: options.downloadCommunityArchive } : {}),
    marketplaceRegistryIdFromUrl: () => null,
  });
  const server = await listen(app);

  return {
    dataDir,
    db,
    pluginName,
    server,
    upstreamCalls,
  };
}

async function withHarness<T>(
  options: HarnessOptions,
  run: (harness: Awaited<ReturnType<typeof createHarness>>) => Promise<T>,
): Promise<T> {
  const harness = await createHarness(options);
  try {
    return await run(harness);
  } finally {
    await close(harness.server.server);
  }
}

function storedPlugins(harness: Awaited<ReturnType<typeof createHarness>>): PluginEntry[] {
  const row = getMarketplace(harness.db, HDW_MARKETPLACE_ID);
  return (row?.manifest.plugins ?? []) as PluginEntry[];
}

function marketplaceCalls(harness: Awaited<ReturnType<typeof createHarness>>) {
  return harness.upstreamCalls.filter((call) => call.url.startsWith(HDW_MARKETPLACE_URL));
}

async function seedDeleteCaches(
  harness: Awaited<ReturnType<typeof createHarness>>,
  entry: PluginEntry,
): Promise<string> {
  writeHdwCommunityDeletion(harness.dataDir, harness.pluginName, deletedAt, {
    entry,
    archiveDigest,
  });
  writeCoverDigest(harness.dataDir, harness.pluginName, coverDigest);
  const previewDir = path.join(harness.dataDir, 'hdw-preview', harness.pluginName, '1.0.0');
  await mkdir(previewDir, { recursive: true });
  await writeFile(path.join(previewDir, 'index.html'), '<html>cached preview</html>');
  return previewDir;
}

describe('HDW marketplace community plugin deletion', () => {
  it('permanently deletes upstream and clears every local cache without refreshing', async () => {
    const entry = pluginEntry('community-plugin', 'alice', {
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    const sibling = pluginEntry('sibling-plugin', 'alice');
    await withHarness({
      plugins: [entry, sibling],
      marketplacePlugins: [entry],
    }, async (harness) => {
      const previewDir = await seedDeleteCaches(harness, entry);

      const response = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}`,
        { method: 'DELETE' },
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
      const ownerCalls = marketplaceCalls(harness);
      expect(ownerCalls).toHaveLength(1);
      expect(new URL(ownerCalls[0]!.url).searchParams.get('publisher_username')).toBe('alice');

      const deleteCall = upstreamCall(
        harness,
        'DELETE',
        `/community/plugins/${harness.pluginName}`,
      );
      const deleteUrl = new URL(deleteCall.url);
      expect(deleteUrl.pathname).toBe(
        `${new URL(HDW_BASE).pathname.replace(/\/$/, '')}/community/plugins/${harness.pluginName}`,
      );
      expect(deleteUrl.searchParams.get('publisherUsername')).toBe('alice');
      expect(deleteUrl.searchParams.get('permanent')).toBe('true');
      expect(deleteCall.init?.headers).toMatchObject({ Cookie: 'session=fixture-cookie' });

      expect(readHdwCommunityDeletions(harness.dataDir)[harness.pluginName]).toBeUndefined();
      expect(readCoverDigests(harness.dataDir)[harness.pluginName]).toBeUndefined();
      await expect(access(previewDir)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(storedPlugins(harness).map((plugin) => plugin.name)).toEqual(['sibling-plugin']);
      expect(marketplaceCalls(harness)).toHaveLength(1);
    });
  });

  it('treats alreadyDeleted as permanent-delete success and still clears local caches', async () => {
    const entry = pluginEntry('community-plugin', 'alice', {
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    await withHarness({
      plugins: [entry],
      marketplacePlugins: [entry],
      deleteResponse: hdwOk({ alreadyDeleted: true }),
    }, async (harness) => {
      const previewDir = await seedDeleteCaches(harness, entry);

      const response = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}`,
        { method: 'DELETE' },
      );

      expect(response.status).toBe(200);
      expect(readHdwCommunityDeletions(harness.dataDir)[harness.pluginName]).toBeUndefined();
      expect(readCoverDigests(harness.dataDir)[harness.pluginName]).toBeUndefined();
      await expect(access(previewDir)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(storedPlugins(harness)).toEqual([]);
      expect(marketplaceCalls(harness)).toHaveLength(1);
    });
  });

  it.each([
    ['deleted false', hdwOk({ deleted: false })],
    ['missing flags', hdwOk({})],
    ['upstream error', hdwFail('delete rejected')],
  ])('returns 502 and preserves every local cache when HDW returns %s', async (_label, responseBody) => {
    const entry = pluginEntry('community-plugin', 'alice', {
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    await withHarness({
      plugins: [entry],
      marketplacePlugins: [entry],
      deleteResponse: responseBody,
    }, async (harness) => {
      const previewDir = await seedDeleteCaches(harness, entry);

      const response = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}`,
        { method: 'DELETE' },
      );

      expect(response.status).toBe(502);
      expect(readHdwCommunityDeletions(harness.dataDir)[harness.pluginName]).toMatchObject({
        deletedAt,
        archiveDigest,
        entry,
      });
      expect(readCoverDigests(harness.dataDir)[harness.pluginName]).toBe(coverDigest);
      await expect(access(previewDir)).resolves.toBeUndefined();
      expect(storedPlugins(harness).map((plugin) => plugin.name)).toEqual([harness.pluginName]);
      expect(marketplaceCalls(harness)).toHaveLength(1);
    });
  });

  it('forbids permanent deletion when the SSO principal is not the publisher', async () => {
    const bobEntry = pluginEntry('community-plugin', 'bob', {
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    await withHarness({
      plugins: [bobEntry],
      marketplacePlugins: [bobEntry],
    }, async (harness) => {
      const response = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}`,
        { method: 'DELETE' },
      );

      expect(response.status).toBe(403);
      expect(harness.upstreamCalls.some((call) => call.init?.method === 'DELETE')).toBe(false);
    });
  });

  it('falls back to the local SQLite entry for permanent deletion when owner lookup fails', async () => {
    const entry = pluginEntry('community-plugin', 'alice', {
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    await withHarness({
      plugins: [entry],
      marketplacePlugins: () => 'fail',
    }, async (harness) => {
      const previewDir = await seedDeleteCaches(harness, entry);

      const response = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}`,
        { method: 'DELETE' },
      );

      expect(response.status).toBe(200);
      const deleteCall = upstreamCall(
        harness,
        'DELETE',
        `/community/plugins/${harness.pluginName}`,
      );
      expect(new URL(deleteCall.url).searchParams.get('permanent')).toBe('true');
      expect(readHdwCommunityDeletions(harness.dataDir)[harness.pluginName]).toBeUndefined();
      expect(readCoverDigests(harness.dataDir)[harness.pluginName]).toBeUndefined();
      await expect(access(previewDir)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(storedPlugins(harness)).toEqual([]);
    });
  });

  it('unpublishes with the owner query, keeps a republish snapshot, and returns deletedAt', async () => {
    const upstreamDeletedAt = '2026-03-04T05:06:07.000Z';
    const entry = pluginEntry('community-plugin', 'alice', {
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    await withHarness({
      plugins: [entry],
      marketplacePlugins: [entry],
      deleteResponse: hdwOk({ deleted: true, deletedAt: upstreamDeletedAt }),
    }, async (harness) => {
      const response = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}/unpublish`,
        { method: 'POST' },
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, deletedAt: upstreamDeletedAt });

      const ownerCall = marketplaceCalls(harness)[0]!;
      expect(new URL(ownerCall.url).searchParams.get('publisher_username')).toBe('alice');
      const deleteCall = upstreamCall(
        harness,
        'DELETE',
        `/community/plugins/${harness.pluginName}`,
      );
      const deleteUrl = new URL(deleteCall.url);
      expect(deleteUrl.searchParams.get('publisherUsername')).toBe('alice');
      expect(deleteUrl.searchParams.get('permanent')).toBeNull();
      expect(deleteCall.init?.headers).toMatchObject({ Cookie: 'session=fixture-cookie' });

      expect(readHdwCommunityDeletions(harness.dataDir)[harness.pluginName]).toEqual({
        deletedAt: upstreamDeletedAt,
        entry,
        archiveDigest,
      });
    });
  });

  it('treats alreadyDeleted as unpublish success and still saves the snapshot', async () => {
    const entry = pluginEntry('community-plugin', 'alice', {
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    await withHarness({
      plugins: [entry],
      marketplacePlugins: [entry],
      deleteResponse: hdwOk({ alreadyDeleted: true }),
    }, async (harness) => {
      const response = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}/unpublish`,
        { method: 'POST' },
      );

      expect(response.status).toBe(200);
      const state = readHdwCommunityDeletions(harness.dataDir)[harness.pluginName];
      expect(state?.deletedAt).toBeTypeOf('string');
      expect(state).toMatchObject({ entry, archiveDigest });
    });
  });

  it.each([
    ['upstream rejects', hdwFail('unpublish rejected')],
    ['deleted false', hdwOk({ deleted: false })],
  ])('does not save an unpublish snapshot when %s', async (_label, responseBody) => {
    const entry = pluginEntry('community-plugin', 'alice', {
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    await withHarness({
      plugins: [entry],
      marketplacePlugins: [entry],
      deleteResponse: responseBody,
    }, async (harness) => {
      const response = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}/unpublish`,
        { method: 'POST' },
      );

      expect(response.status).toBe(502);
      expect(readHdwCommunityDeletions(harness.dataDir)[harness.pluginName]).toBeUndefined();
    });
  });

  it('projects a remote soft-deleted record into the owner list on another device', async () => {
    const remoteDeletedAt = '2026-04-05T06:07:08.000Z';
    const live = pluginEntry('alice-live', 'alice');
    const remoteDeleted = pluginEntry('alice-deleted', 'alice', {
      deleted_at: remoteDeletedAt,
    });
    const bobLive = pluginEntry('bob-live', 'bob');
    await withHarness({
      plugins: [],
      marketplacePlugins: [live, remoteDeleted, bobLive],
    }, async (harness) => {
      expect(readHdwCommunityDeletions(harness.dataDir)).toEqual({});

      const ownerResponse = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins?username=alice`,
      );
      const ownerBody = await ownerResponse.json() as { plugins: PluginEntry[] };
      expect(ownerBody.plugins.map((plugin) => plugin.name)).toEqual([
        'alice-live',
        'alice-deleted',
      ]);
      expect(ownerBody.plugins.find((plugin) => plugin.name === 'alice-deleted'))
        .toMatchObject({ deletedAt: remoteDeletedAt });

      const publicResponse = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins`,
      );
      const publicBody = await publicResponse.json() as { plugins: PluginEntry[] };
      expect(publicBody.plugins.map((plugin) => plugin.name)).toEqual([
        'alice-live',
        'bob-live',
      ]);
    });
  });

  it('does not let a stale local tombstone override an active remote record', async () => {
    const entry = pluginEntry('community-plugin', 'alice', {
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    await withHarness({
      plugins: [entry],
      marketplacePlugins: [entry],
    }, async (harness) => {
      writeHdwCommunityDeletion(harness.dataDir, harness.pluginName, '2025-01-01T00:00:00.000Z', {
        entry,
        archiveDigest,
      });

      const ownerResponse = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins?username=alice`,
      );
      const ownerBody = await ownerResponse.json() as { plugins: PluginEntry[] };
      expect(ownerBody.plugins.map((plugin) => plugin.name)).toEqual([harness.pluginName]);
      expect(ownerBody.plugins[0]?.deletedAt).toBeUndefined();

      const publicResponse = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins`,
      );
      const publicBody = await publicResponse.json() as { plugins: PluginEntry[] };
      expect(publicBody.plugins.map((plugin) => plugin.name)).toEqual([harness.pluginName]);
      expect(publicBody.plugins[0]?.deletedAt).toBeUndefined();
    });
  });

  it('restores only the current owner snapshot when remote is unavailable and keeps public lists published-only', async () => {
    const aliceLive = pluginEntry('alice-live', 'alice');
    const bobLive = pluginEntry('bob-live', 'bob');
    const aliceCachedDeleted = pluginEntry('alice-cached-deleted', 'alice');
    const aliceSnapshotOnly = pluginEntry('alice-snapshot-deleted', 'alice');
    const bobSnapshotOnly = pluginEntry('bob-snapshot-deleted', 'bob');
    await withHarness({
      plugins: [aliceLive, bobLive, aliceCachedDeleted],
      marketplacePlugins: () => 'fail',
    }, async (harness) => {
      writeHdwCommunityDeletion(harness.dataDir, 'alice-cached-deleted', deletedAt, {
        entry: aliceCachedDeleted,
        archiveDigest,
      });
      writeHdwCommunityDeletion(harness.dataDir, 'alice-snapshot-deleted', deletedAt, {
        entry: aliceSnapshotOnly,
        archiveDigest,
      });
      writeHdwCommunityDeletion(harness.dataDir, 'bob-snapshot-deleted', deletedAt, {
        entry: bobSnapshotOnly,
        archiveDigest,
      });

      const aliceResponse = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins?username=alice`,
      );
      const aliceBody = await aliceResponse.json() as { plugins: PluginEntry[] };
      expect(aliceBody.plugins.map((plugin) => plugin.name).sort()).toEqual([
        'alice-cached-deleted',
        'alice-live',
        'alice-snapshot-deleted',
      ]);
      expect(aliceBody.plugins.find((plugin) => plugin.name === 'alice-cached-deleted'))
        .toMatchObject({ deletedAt });
      expect(aliceBody.plugins.find((plugin) => plugin.name === 'alice-snapshot-deleted'))
        .toMatchObject({ deletedAt });
      expect(aliceBody.plugins.find((plugin) => plugin.name === 'bob-snapshot-deleted'))
        .toBeUndefined();

      const publicResponse = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins`,
      );
      const publicBody = await publicResponse.json() as { plugins: PluginEntry[] };
      expect(publicBody.plugins.map((plugin) => plugin.name).sort()).toEqual([
        'alice-live',
        'bob-live',
      ]);
    });
  });

  it('filters remote deleted and non-published records from the public list', async () => {
    const published = pluginEntry('published', 'alice');
    const draft = pluginEntry('draft', 'alice', { status: 'draft' });
    const remoteDeleted = pluginEntry('remote-deleted', 'alice', {
      deletedAt: '2026-01-02T00:00:00.000Z',
    });
    await withHarness({
      plugins: [],
      marketplacePlugins: [published, draft, remoteDeleted],
    }, async (harness) => {
      const response = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins`,
      );
      const body = await response.json() as { plugins: PluginEntry[] };
      expect(body.plugins.map((plugin) => plugin.name)).toEqual(['published']);
    });
  });

  it.each([
    ['snapshot deletedAt', { snapshotDeletedAt: deletedAt }],
    ['entry deletedAt', { entryOverride: { deletedAt } }],
    ['entry deleted_at', { entryOverride: { deleted_at: deletedAt } }],
    ['non-published status', { entryOverride: { status: 'draft' } }],
  ] as Array<[string, { snapshotDeletedAt?: string; entryOverride?: PluginEntry }]>)(
    'returns 404 for preview and remix when %s',
    async (_label, setup) => {
      const entry = pluginEntry('community-plugin', 'alice', setup.entryOverride ?? {});
      await withHarness({ plugins: [entry] }, async (harness) => {
        if (setup.snapshotDeletedAt) {
          writeHdwCommunityDeletion(harness.dataDir, harness.pluginName, setup.snapshotDeletedAt);
        }

        const preview = await fetch(
          `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}/preview`,
        );
        const remix = await fetch(
          `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}/remix`,
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
        );

        expect(preview.status).toBe(404);
        expect(remix.status).toBe(404);
      });
    },
  );

  it('previews the owner snapshot after unpublish even when the public catalog no longer lists it', async () => {
    const entry = pluginEntry('community-plugin', 'alice', {
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    const zip = new JSZip();
    zip.file('index.html', '<main>unpublished preview</main>');
    const archive = await zip.generateAsync({ type: 'nodebuffer' });
    const downloadCommunityArchive = vi.fn(async () => archive);
    await withHarness({
      plugins: [],
      marketplacePlugins: [],
      downloadCommunityArchive,
    }, async (harness) => {
      writeHdwCommunityDeletion(harness.dataDir, harness.pluginName, deletedAt, {
        entry,
        archiveDigest,
      });

      const preview = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}/preview`,
      );

      expect(preview.status).toBe(200);
      expect(preview.headers.get('content-type')).toContain('text/html');
      expect(await preview.text()).toContain('unpublished preview');
      expect(downloadCommunityArchive).toHaveBeenCalledWith(
        harness.pluginName,
        '1.0.0',
        harness.dataDir,
        HDW_MARKETPLACE_URL,
      );

      // Remix still requires a published catalog entry.
      const remix = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}/remix`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      );
      expect(remix.status).toBe(404);
    });
  });

  it('does not preview another publisher snapshot after unpublish', async () => {
    const entry = pluginEntry('community-plugin', 'alice', {
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    const downloadCommunityArchive = vi.fn(async () => null);
    await withHarness({
      plugins: [],
      marketplacePlugins: [],
      downloadCommunityArchive,
    }, async (harness) => {
      writeSsoConfigFile(harness.dataDir, {
        username: 'bob',
        cookies: [{ name: 'session', value: 'fixture-cookie', domain: 'pixso.hikvision.com.cn' }],
      });
      writeHdwCommunityDeletion(harness.dataDir, harness.pluginName, deletedAt, {
        entry,
        archiveDigest,
      });

      const preview = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}/preview`,
      );

      expect(preview.status).toBe(404);
      expect(downloadCommunityArchive).not.toHaveBeenCalled();
    });
  });

  it('republishes from the saved snapshot and clears the snapshot after HDW succeeds', async () => {
    const entry = pluginEntry('community-plugin', 'alice', {
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    await withHarness({ plugins: [entry], marketplacePlugins: [] }, async (harness) => {
      writeHdwCommunityDeletion(harness.dataDir, harness.pluginName, deletedAt, {
        entry,
        archiveDigest,
      });

      const response = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}/publish`,
        { method: 'POST' },
      );

      expect(response.status).toBe(200);
      const publishCall = upstreamCall(harness, 'POST', '/community/plugins');
      expect(JSON.parse(String(publishCall.init?.body))).toMatchObject({
        name: harness.pluginName,
        version: '1.0.0',
        publisherUsername: 'alice',
        archiveDigest,
        archiveIntegrity: `sha256-${archiveDigest}`,
      });
      expect(readHdwCommunityDeletions(harness.dataDir)[harness.pluginName]).toBeUndefined();
    });
  });

  it('keeps the snapshot when republish fails upstream', async () => {
    const entry = pluginEntry('community-plugin', 'alice', {
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    await withHarness({
      plugins: [entry],
      marketplacePlugins: [],
      publishResponse: hdwFail('publish rejected'),
    }, async (harness) => {
      writeHdwCommunityDeletion(harness.dataDir, harness.pluginName, deletedAt, {
        entry,
        archiveDigest,
      });

      const response = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}/publish`,
        { method: 'POST' },
      );

      expect(response.status).toBe(502);
      expect(readHdwCommunityDeletions(harness.dataDir)[harness.pluginName]).toMatchObject({
        deletedAt,
        archiveDigest,
        entry,
      });
    });
  });

  it('recovers a remote soft-deleted record without any local snapshot', async () => {
    const remoteDeleted = pluginEntry('community-plugin', 'alice', {
      deleted_at: deletedAt,
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    await withHarness({
      plugins: [],
      marketplacePlugins: [remoteDeleted],
    }, async (harness) => {
      const response = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}/publish`,
        { method: 'POST' },
      );

      expect(response.status).toBe(200);
      const publishCall = upstreamCall(harness, 'POST', '/community/plugins');
      expect(JSON.parse(String(publishCall.init?.body))).toMatchObject({
        publisherUsername: 'alice',
        archiveDigest,
      });
      expect(readHdwCommunityDeletions(harness.dataDir)[harness.pluginName]).toBeUndefined();
    });
  });

  it('treats an active remote published record as idempotent and clears a stale snapshot without POST', async () => {
    const entry = pluginEntry('community-plugin', 'alice', {
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    await withHarness({
      plugins: [entry],
      marketplacePlugins: [entry],
    }, async (harness) => {
      writeHdwCommunityDeletion(harness.dataDir, harness.pluginName, deletedAt, {
        entry,
        archiveDigest,
      });

      const response = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}/publish`,
        { method: 'POST' },
      );

      expect(response.status).toBe(200);
      expect(harness.upstreamCalls.some((call) => call.init?.method === 'POST')).toBe(false);
      expect(readHdwCommunityDeletions(harness.dataDir)[harness.pluginName]).toBeUndefined();
    });
  });

  it('forbids a different SSO principal from republishing a saved snapshot', async () => {
    const bobEntry = pluginEntry('community-plugin', 'bob', {
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    await withHarness({
      plugins: [bobEntry],
      marketplacePlugins: [],
    }, async (harness) => {
      writeHdwCommunityDeletion(harness.dataDir, harness.pluginName, deletedAt, {
        entry: bobEntry,
        archiveDigest,
      });

      const response = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}/publish`,
        { method: 'POST' },
      );

      expect(response.status).toBe(403);
      expect(harness.upstreamCalls.some((call) => call.init?.method === 'POST')).toBe(false);
    });
  });

  it('rejects republish with 409 when no usable archive snapshot exists', async () => {
    await withHarness({ marketplacePlugins: [] }, async (harness) => {
      writeHdwCommunityDeletion(
        harness.dataDir,
        harness.pluginName,
        deletedAt,
      );

      const response = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}/publish`,
        { method: 'POST' },
      );

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: 'COMMUNITY_PLUGIN_SNAPSHOT_UNAVAILABLE',
      });
    });
  });

  it('falls back to the SQLite cache when HDW owner lookup is unavailable', async () => {
    const entry = pluginEntry('community-plugin', 'alice', {
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    await withHarness({
      plugins: [entry],
      marketplacePlugins: () => 'fail',
    }, async (harness) => {
      const response = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}/publish`,
        { method: 'POST' },
      );

      expect(response.status).toBe(200);
      const publishCall = upstreamCall(harness, 'POST', '/community/plugins');
      expect(JSON.parse(String(publishCall.init?.body))).toMatchObject({
        publisherUsername: 'alice',
        archiveDigest,
      });
    });
  });

  it('does not borrow another owner snapshot archiveDigest during publish fallback', async () => {
    const aliceCached = pluginEntry('community-plugin', 'alice');
    const bobSnapshot = pluginEntry('community-plugin', 'bob', {
      dist: { integrity: `sha256-${archiveDigest}` },
    });
    await withHarness({
      plugins: [aliceCached],
      marketplacePlugins: [],
    }, async (harness) => {
      writeHdwCommunityDeletion(harness.dataDir, harness.pluginName, deletedAt, {
        entry: bobSnapshot,
        archiveDigest,
      });

      const response = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/plugins/${harness.pluginName}/publish`,
        { method: 'POST' },
      );

      expect(response.status).toBe(409);
      expect(harness.upstreamCalls.some((call) => call.init?.method === 'POST')).toBe(false);
    });
  });

  it('projects tombstones out of marketplace list, detail, trust, and refresh responses', async () => {
    const published = pluginEntry('published-plugin');
    const deleted = pluginEntry('community-plugin');
    await withHarness({
      plugins: [published, deleted],
      marketplaceFetchManifest: [published, deleted],
    }, async (harness) => {
      writeHdwCommunityDeletion(
        harness.dataDir,
        harness.pluginName,
        '2026-01-02T00:00:00.000Z',
      );

      const listResponse = await fetch(`${harness.server.url}/api/marketplaces`);
      const listBody = await listResponse.json() as {
        marketplaces: Array<{ id: string; manifest: { plugins: PluginEntry[] } }>;
      };
      const listRow = listBody.marketplaces.find((row) => row.id === HDW_MARKETPLACE_ID);
      expect(listRow?.manifest.plugins.map((plugin) => plugin.name)).toEqual([
        'published-plugin',
      ]);

      const detailResponse = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}`,
      );
      const detailBody = await detailResponse.json() as {
        manifest: { plugins: PluginEntry[] };
      };
      expect(detailBody.manifest.plugins.map((plugin) => plugin.name)).toEqual([
        'published-plugin',
      ]);

      const trustResponse = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/trust`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ trust: 'official' }),
        },
      );
      const trustBody = await trustResponse.json() as {
        manifest: { plugins: PluginEntry[] };
      };
      expect(trustBody.manifest.plugins.map((plugin) => plugin.name)).toEqual([
        'published-plugin',
      ]);

      const refreshResponse = await fetch(
        `${harness.server.url}/api/marketplaces/${HDW_MARKETPLACE_ID}/refresh`,
        { method: 'POST' },
      );
      const refreshBody = await refreshResponse.json() as {
        manifest: { plugins: PluginEntry[] };
      };
      expect(refreshBody.manifest.plugins.map((plugin) => plugin.name)).toEqual([
        'published-plugin',
      ]);
    });
  });
});

function upstreamCall(
  harness: Awaited<ReturnType<typeof createHarness>>,
  method: string,
  pathSuffix: string,
): { url: string; init: RequestInit | undefined } {
  const call = harness.upstreamCalls.find((candidate) => (
    candidate.init?.method === method
    && new URL(candidate.url).pathname.endsWith(pathSuffix)
  ));
  if (!call) throw new Error(`missing upstream ${method} ${pathSuffix}`);
  return call;
}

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
