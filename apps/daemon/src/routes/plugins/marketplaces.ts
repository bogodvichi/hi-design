import type { Express, Request } from 'express';
import type { CommunityTemplateRemixRequest } from '@open-design/contracts';
import type { TaskDependencyAccess } from '../../artifacts/task-dependencies.js';
import { createCommunityRemix } from '../../services/community-template-remix.js';
import { prepareTemplateContext } from '../../services/community-template-context.js';
import { extractCommunityArchive } from '../../community-archive.js';
import { buildDocumentPreview } from '../../document-preview.js';
import { kindFor, mimeFor } from '../../projects.js';
import { normalizeHdwCommunityCoverUrls } from '../../http/hdw-community-cover.js';
import type { HdwCommunityDeletionState, HdwCommunityPublishInput } from '../../http/hdw.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type * as BetterSqlite3 from 'better-sqlite3';

type MarketplaceTrust = 'trusted' | 'restricted' | 'official';

type SqliteDbLike = BetterSqlite3.Database;

interface MarketplaceManifest {
  plugins?: unknown[];
  [key: string]: unknown;
}

interface MarketplaceRow {
  id: string;
  url: string;
  version?: string;
  specVersion?: string;
  trust?: MarketplaceTrust;
  manifest: MarketplaceManifest;
  [key: string]: unknown;
}

interface MarketplaceMutationResult {
  ok: boolean;
  status: number;
  message: string;
  errors?: unknown[];
  row: MarketplaceRow;
}

type MarketplaceFetcher = (url: string) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

const HDW_COMMUNITY_MARKETPLACE_ID = 'hdw-community';

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function stringValue(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.every((item): item is string => typeof item === 'string')
    ? value
    : undefined;
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  const record = recordValue(value);
  if (!record) return undefined;
  const entries = Object.entries(record).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function communityPublisherId(entry: Record<string, unknown>): string | undefined {
  return stringValue(recordValue(entry.publisher)?.id);
}

function communityEntryDeletedAt(entry: Record<string, unknown>): string | undefined {
  return stringValue(entry.deletedAt) ?? stringValue(entry.deleted_at);
}

function communityEntryIsPublished(entry: Record<string, unknown>): boolean {
  const status = stringValue(entry.status);
  return !status || status === 'published';
}

function communityEntryIsUsable(
  entry: Record<string, unknown>,
  deletedAt?: string,
): boolean {
  return !deletedAt
    && !communityEntryDeletedAt(entry)
    && communityEntryIsPublished(entry);
}

function communityDeletionMatchesOwner(
  state: HdwCommunityDeletionState[string] | undefined,
  ownerUsername: string,
): boolean {
  const snapshot = recordValue(state?.entry);
  const publisher = snapshot ? communityPublisherId(snapshot) : undefined;
  return !publisher || publisher === ownerUsername;
}

function communitySha256Digest(value: unknown): string | undefined {
  const candidate = stringValue(value);
  if (!candidate) return undefined;
  const prefixed = candidate.match(/sha256-([a-f0-9]{64})/i)?.[1];
  if (prefixed) return prefixed.toLowerCase();
  return /^[a-f0-9]{64}$/i.test(candidate) ? candidate.toLowerCase() : undefined;
}

function communityArchiveDigest(entry: Record<string, unknown>): string | undefined {
  const dist = recordValue(entry.dist);
  return communitySha256Digest(entry.archiveDigest)
    ?? communitySha256Digest(entry.archive_digest)
    ?? communitySha256Digest(dist?.integrity)
    ?? communitySha256Digest(dist?.archiveDigest)
    ?? communitySha256Digest(dist?.archive_digest);
}

function projectCommunityPlugins(
  plugins: unknown[],
  deletions: HdwCommunityDeletionState,
  ownerUsername?: string,
  options: { remoteAvailable?: boolean } = {},
): Array<Record<string, unknown>> {
  const cloned = structuredClone(plugins) as unknown[];
  normalizeHdwCommunityCoverUrls(cloned);
  const entries = cloned
    .map((plugin) => recordValue(plugin))
    .filter((plugin): plugin is Record<string, unknown> => Boolean(plugin));

  if (!ownerUsername) {
    return entries.filter((entry) => {
      const name = stringValue(entry.name);
      const state = name ? deletions[name] : undefined;
      return (options.remoteAvailable || !state?.deletedAt)
        && !communityEntryDeletedAt(entry)
        && communityEntryIsPublished(entry);
    });
  }

  const visible = entries.filter((entry) => communityPublisherId(entry) === ownerUsername);
  const byName = new Map<string, Record<string, unknown>>();
  for (const entry of visible) {
    const name = stringValue(entry.name);
    if (!name) continue;
    const deletion = deletions[name];
    const localDeletedAt = communityDeletionMatchesOwner(deletion, ownerUsername)
      ? deletion?.deletedAt
      : undefined;
    const remoteDeletedAt = communityEntryDeletedAt(entry);
    if (remoteDeletedAt && !stringValue(entry.deletedAt)) entry.deletedAt = remoteDeletedAt;
    if (!options.remoteAvailable && localDeletedAt) entry.deletedAt = localDeletedAt;
    byName.set(name, entry);
  }

  // Only rebuild missing owner snapshots when the remote owner list is
  // unavailable. A successful remote response is authoritative, so a stale
  // local tombstone must not overwrite an active published record.
  for (const [name, state] of Object.entries(deletions)) {
    if (options.remoteAvailable || !state.deletedAt || byName.has(name)) continue;
    const snapshot = recordValue(state.entry);
    if (!snapshot || communityPublisherId(snapshot) !== ownerUsername) continue;
    const restored = structuredClone(snapshot);
    restored.deletedAt = state.deletedAt;
    normalizeHdwCommunityCoverUrls([restored]);
    visible.push(restored);
    byName.set(name, restored);
  }
  return visible;
}

function projectMarketplaceRow(
  row: MarketplaceRow,
  deletions: HdwCommunityDeletionState,
  ownerUsername?: string,
): MarketplaceRow {
  const projected = structuredClone(row);
  if (projected.id !== HDW_COMMUNITY_MARKETPLACE_ID || !Array.isArray(projected.manifest.plugins)) {
    return projected;
  }
  projected.manifest.plugins = projectCommunityPlugins(
    projected.manifest.plugins,
    deletions,
    ownerUsername,
  );
  return projected;
}

interface CommunityOwnerLookup {
  remoteAvailable: boolean;
  entries: Array<Record<string, unknown>>;
}

async function fetchCommunityOwnerEntries(
  dataDir: string,
  username: string,
): Promise<CommunityOwnerLookup> {
  try {
    const { HDW_MARKETPLACE_URL, fetchHdwMarketplaceManifestText } =
      await import('../../http/hdw.js');
    const manifestText = await fetchHdwMarketplaceManifestText(
      HDW_MARKETPLACE_URL,
      dataDir,
      { publisher_username: username },
    );
    if (!manifestText) return { remoteAvailable: false, entries: [] };
    const manifest = JSON.parse(manifestText) as { plugins?: unknown };
    const plugins = Array.isArray(manifest.plugins) ? manifest.plugins : [];
    const entries = plugins
      .map((plugin) => recordValue(plugin))
      .filter((plugin): plugin is Record<string, unknown> => Boolean(plugin));
    return { remoteAvailable: true, entries };
  } catch {
    return { remoteAvailable: false, entries: [] };
  }
}

function findCommunityPluginByName(
  entries: Array<Record<string, unknown>>,
  name: string,
): Record<string, unknown> | undefined {
  return entries.find((entry) => stringValue(entry.name) === name);
}

function removeCommunityPreviewCache(dataDir: string, pluginName: string): boolean {
  if (!pluginName || pluginName !== path.basename(pluginName)) return false;
  const previewRoot = path.resolve(dataDir, 'hdw-preview');
  const target = path.resolve(previewRoot, pluginName);
  const relative = path.relative(previewRoot, target);
  if (
    !relative
    || relative === '..'
    || relative.startsWith(`..${path.sep}`)
    || path.isAbsolute(relative)
  ) {
    return false;
  }
  try {
    fs.rmSync(target, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

function publishInputFromSnapshot(
  entry: Record<string, unknown>,
  archiveDigest: string,
  fallbackCoverDigest?: string,
): HdwCommunityPublishInput | null {
  const publisher = recordValue(entry.publisher);
  const publisherUsername = stringValue(publisher?.id);
  const name = stringValue(entry.name);
  const version = stringValue(entry.version);
  if (!publisherUsername || !name || !version) return null;

  const dist = recordValue(entry.dist);
  const archiveIntegrity = stringValue(dist?.integrity) ?? `sha256-${archiveDigest}`;
  const manifestDigest = stringValue(dist?.manifestDigest);
  const archiveSizeValue = dist?.archiveSize ?? dist?.archive_size ?? entry.archiveSize ?? entry.archive_size;
  const archiveSize = typeof archiveSizeValue === 'number'
    ? archiveSizeValue
    : typeof archiveSizeValue === 'string' && /^\d+$/.test(archiveSizeValue)
      ? Number(archiveSizeValue)
      : undefined;
  const titleI18n = stringRecord(entry.title_i18n) ?? stringRecord(entry.titleI18n);
  const descriptionI18n = stringRecord(entry.description_i18n) ?? stringRecord(entry.descriptionI18n);
  const coverUrl = stringValue(entry.coverUrl);
  const coverFromUrl = coverUrl?.match(/\/community\/cover\/([a-f0-9]{64})(?:$|[?#])/i)?.[1]?.toLowerCase();
  const coverDigest = coverFromUrl
    ?? (typeof entry.cover_digest === 'string' ? entry.cover_digest.toLowerCase() : undefined)
    ?? fallbackCoverDigest;

  return {
    name,
    version,
    archiveDigest,
    archiveIntegrity,
    ...(archiveSize !== undefined ? { archiveSize } : {}),
    ...(manifestDigest ? { manifestDigest } : {}),
    ...(stringValue(entry.prompt) ? { prompt: stringValue(entry.prompt)! } : {}),
    ...(stringValue(entry.title) ? { title: stringValue(entry.title)! } : {}),
    ...(titleI18n ? { titleI18n } : {}),
    ...(stringValue(entry.description) ? { description: stringValue(entry.description)! } : {}),
    ...(descriptionI18n ? { descriptionI18n } : {}),
    ...(stringValue(entry.icon) ? { icon: stringValue(entry.icon)! } : {}),
    ...(stringArray(entry.tags) ? { tags: stringArray(entry.tags)! } : {}),
    ...(stringArray(entry.capabilitiesSummary) ? {
      capabilitiesSummary: stringArray(entry.capabilitiesSummary)!,
    } : stringArray(entry.capabilities_summary) ? {
      capabilitiesSummary: stringArray(entry.capabilities_summary)!,
    } : {}),
    ...(coverDigest ? { coverDigest } : {}),
    ...(stringValue(entry.homepage) ? { homepage: stringValue(entry.homepage)! } : {}),
    ...(stringValue(entry.license) ? { license: stringValue(entry.license)! } : {}),
    publisherUsername,
    ...(stringValue(publisher?.displayName) ? { publisherDisplayname: stringValue(publisher?.displayName)! } : {}),
    ...(stringValue(publisher?.github) ? { publisherGithub: stringValue(publisher?.github)! } : {}),
    ...(stringValue(publisher?.url) ? { publisherUrl: stringValue(publisher?.url)! } : {}),
    ...(stringValue(publisher?.memberId) ? { publisherMemberId: stringValue(publisher?.memberId)! } : {}),
    ...(stringValue(publisher?.workspaceId) ? { publisherWorkspaceId: stringValue(publisher?.workspaceId)! } : {}),
  };
}

export interface RegisterPluginMarketplaceRoutesDeps {
  taskDependencyAccess?: TaskDependencyAccess;
  awaitCommunityCatalog?: () => Promise<void>;
  db: SqliteDbLike;
  bundledMarketplaceEntries: unknown;
  createMarketplaceFetcher: (seedId: string | null, bundled: unknown) => MarketplaceFetcher;
  marketplaceRegistryIdFromUrl: (url: string) => string | null;
  dataDir: string;
  /** Defaults to the HDW client; injectable so tests can serve archives offline. */
  downloadCommunityArchive?: (
    name: string,
    version: string,
    dataDir: string,
    manifestUrl?: string,
  ) => Promise<Buffer | null>;
  triggerCoverForProjectEntry?: (
    projectId: string,
    projectMeta: { name?: string; metadata?: Record<string, unknown> | null } | null,
  ) => void;
}


const COMMUNITY_PREVIEW_SKIP_FILES = new Set([
  'skill.md',
  'design-handoff.md',
  'design-manifest.json',
  'open-design.json',
]);

const COMMUNITY_PREVIEW_SKIP_DIRS = new Set([
  '.git',
  '.od',
  'node_modules',
]);

async function listCommunityPreviewFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const queue: Array<{ dir: string; rel: string; depth: number }> = [
    { dir: root, rel: '', depth: 0 },
  ];

  while (queue.length > 0 && files.length < 2000) {
    const current = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.name === '.extracted') continue;
      const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (current.depth >= 6) continue;
        if (COMMUNITY_PREVIEW_SKIP_DIRS.has(entry.name.toLowerCase())) continue;
        queue.push({
          dir: path.join(current.dir, entry.name),
          rel,
          depth: current.depth + 1,
        });
        continue;
      }
      if (!entry.isFile()) continue;
      files.push(rel);
      if (files.length >= 2000) break;
    }
  }

  return files;
}

type CommunityPreviewKind = 'html' | 'markdown' | 'document' | 'image' | 'text';

function communityPreviewKind(file: string): CommunityPreviewKind | null {
  if (COMMUNITY_PREVIEW_SKIP_FILES.has(path.posix.basename(file).toLowerCase())) return null;
  if (/\.md(?:own)?$/i.test(file)) return 'markdown';
  const kind = kindFor(file);
  if (kind === 'html') return 'html';
  if (['pdf', 'document', 'presentation', 'spreadsheet'].includes(kind)) return 'document';
  if (mimeFor(file).startsWith('image/')) return 'image';
  if (kind === 'text' || kind === 'code' || /\.(csv|tsv|ya?ml|xml|log)$/i.test(file)) return 'text';
  return null;
}

function previewPathRank(rel: string, kind: CommunityPreviewKind): number {
  const normalized = rel.replace(/\\/g, '/');
  const lower = normalized.toLowerCase();
  const base = path.posix.basename(lower);
  const depth = normalized.split('/').length - 1;

  if (kind === 'html') {
    const exact = [
      'preview/index.html',
      'index.html',
      'examples/index.html',
      'assets/index.html',
      'assets/preview.html',
      'assets/example.html',
      'public/index.html',
      'dist/index.html',
    ].indexOf(lower);
    if (exact >= 0) return exact;
    if (/^index\.html?$/i.test(base)) return 20 + depth;
    if (/\b(preview|home|landing|main|app|showcase)\b/i.test(base)) return 30 + depth;
    return 50 + depth;
  }

  if (kind === 'markdown') {
    if (COMMUNITY_PREVIEW_SKIP_FILES.has(base)) return Number.POSITIVE_INFINITY;
    if (/^readme\.md$/i.test(base)) return 0 + depth;
    if (/^(index|overview|main)\.md$/i.test(base)) return 10 + depth;
    return 20 + depth;
  }

  if (/\b(cover|preview|main|final|report)\b/i.test(base)) return 0 + depth;
  return 10 + depth;
}

function selectCommunityPreviewFile(
  files: string[],
  kind: CommunityPreviewKind,
): string | null {
  const candidates = files
    .filter((rel) => communityPreviewKind(rel) === kind)
    .map((rel) => ({ rel, rank: previewPathRank(rel, kind) }))
    .filter((item) => Number.isFinite(item.rank))
    .sort((a, b) => a.rank - b.rank || a.rel.localeCompare(b.rel));

  return candidates[0]?.rel ?? null;
}

/** Preview entries declared by the archive manifests, whether or not the cache still has them. */
async function readDeclaredCommunityEntries(root: string): Promise<string[]> {
  const declared: string[] = [];
  for (const manifestName of ['open-design.json', 'DESIGN-MANIFEST.json']) {
    try {
      const manifest = JSON.parse(await fs.promises.readFile(path.join(root, manifestName), 'utf8'));
      const entry = manifestName === 'open-design.json' ? manifest.od?.preview?.entry : manifest.entryFile;
      const rel = typeof entry === 'string' ? entry.trim().replace(/^\.\//, '').replace(/\\/g, '/') : '';
      if (!rel || rel.startsWith('/') || rel.split('/').includes('..')) continue;
      declared.push(rel);
    } catch { /* Older archives may have no entry metadata. */ }
  }
  return declared;
}

async function readCommunityManifestEntry(root: string, files: string[]): Promise<string | null> {
  for (const rel of await readDeclaredCommunityEntries(root)) {
    // Only select files enumerated inside the extracted archive, never a
    // manifest-supplied absolute path, traversal, or symlink.
    if (files.includes(rel) && communityPreviewKind(rel)) return rel;
  }
  return null;
}

async function resolveCommunityPreviewFile(root: string, files: string[]): Promise<string | null> {
  const manifestEntry = await readCommunityManifestEntry(root, files);
  if (manifestEntry && communityPreviewKind(manifestEntry) === 'html') return manifestEntry;
  const html = selectCommunityPreviewFile(files, 'html');
  if (html) return html;
  if (manifestEntry) return manifestEntry;
  for (const kind of ['html', 'markdown', 'document', 'image', 'text'] as const) {
    const rel = selectCommunityPreviewFile(files, kind);
    if (rel) return rel;
  }
  return null;
}

interface CommunityPreviewMarker {
  extractedAt: number;
  /** Declared entries the archive itself does not contain. */
  missingEntries: string[];
}

async function readCommunityPreviewMarker(markerPath: string): Promise<CommunityPreviewMarker | null> {
  let raw: string;
  try {
    raw = await fs.promises.readFile(markerPath, 'utf8');
  } catch {
    return null;
  }
  const text = raw.trim();
  // Legacy markers hold only the extraction timestamp.
  if (/^\d+$/.test(text)) return { extractedAt: Number(text), missingEntries: [] };
  try {
    const parsed = JSON.parse(text) as { extractedAt?: unknown; missingEntries?: unknown };
    if (parsed && typeof parsed === 'object') {
      return {
        extractedAt: typeof parsed.extractedAt === 'number' ? parsed.extractedAt : 0,
        missingEntries: Array.isArray(parsed.missingEntries)
          ? parsed.missingEntries.filter((item): item is string => typeof item === 'string')
          : [],
      };
    }
  } catch { /* Unreadable marker: treat it as present but uninformative. */ }
  return { extractedAt: 0, missingEntries: [] };
}

async function missingDeclaredEntries(root: string, files: string[]): Promise<string[]> {
  const declared = await readDeclaredCommunityEntries(root);
  return declared.filter((rel) => !files.includes(rel)).sort();
}

type CommunityPreviewLoad =
  | { status: 'ready'; rel: string; files: string[] }
  | { status: 'empty'; files: string[] }
  | { status: 'unavailable' };

async function loadCommunityPreview(
  cacheDir: string,
  download: () => Promise<Buffer | null>,
): Promise<CommunityPreviewLoad> {
  const markerPath = path.join(cacheDir, '.extracted');
  const marker = await readCommunityPreviewMarker(markerPath);
  let files = await listCommunityPreviewFiles(cacheDir);
  const missing = await missingDeclaredEntries(cacheDir, files);

  // The marker alone does not prove the cache is whole: an earlier extraction
  // could have been truncated. Re-extract once when a declared entry is missing
  // and the marker has not already recorded it as absent from the archive.
  const truncated = missing.length > 0 && marker?.missingEntries.join('\n') !== missing.join('\n');
  if (!marker || truncated) {
    const archive = await download();
    if (archive) {
      try {
        await extractCommunityArchive(archive, cacheDir);
        files = await listCommunityPreviewFiles(cacheDir);
        await fs.promises.writeFile(markerPath, JSON.stringify({
          extractedAt: Date.now(),
          missingEntries: await missingDeclaredEntries(cacheDir, files),
        }));
      } catch (error) {
        // Keep serving the previous cache; the next request retries.
        if (!marker) throw error;
        files = await listCommunityPreviewFiles(cacheDir);
      }
    } else if (!marker) {
      return { status: 'unavailable' };
    }
  }

  const rel = await resolveCommunityPreviewFile(cacheDir, files);
  if (!rel) return { status: 'empty', files };
  return { status: 'ready', rel, files };
}

export function registerPluginMarketplaceRoutes(app: Express, deps: RegisterPluginMarketplaceRoutesDeps): void {
 const { db, createMarketplaceFetcher, marketplaceRegistryIdFromUrl } = deps;
 const dataDir = deps.dataDir;
 const projectsDir = path.join(dataDir, 'projects');
  const previewLocks = new Map<string, Promise<void>>();
  const downloadCommunityArchive = deps.downloadCommunityArchive ?? (async (name: string, version: string, dir: string, manifestUrl?: string) => {
    const { downloadHdwCommunityArchive } = await import('../../http/hdw.js');
    return downloadHdwCommunityArchive(name, version, dir, manifestUrl);
  });

  async function refreshCommunityMarketplace(row: Pick<MarketplaceRow, 'id' | 'trust'>) {
    const { HDW_MARKETPLACE_ID, HDW_MARKETPLACE_URL, fetchHdwMarketplaceManifestText } = await import('../../http/hdw.js');
    if (row.id !== HDW_MARKETPLACE_ID) return null;
    const manifestText = await fetchHdwMarketplaceManifestText(HDW_MARKETPLACE_URL, dataDir);
    if (!manifestText) return null;
    const { ensureMarketplaceManifest } = await import('../../plugins/marketplaces.js');
    const result = ensureMarketplaceManifest(db, {
      id: row.id, url: HDW_MARKETPLACE_URL, trust: row.trust ?? 'restricted', manifestText,
    });
    return result.ok ? result.row : null;
  }

  async function resolveMarketplacePlugin(id: string, name: string) {
    const { getMarketplace } = await import('../../plugins/marketplaces.js');
    const row = getMarketplace(db, id);
    const entry = row?.manifest.plugins.find((plugin) => plugin.name === name);
    if (!row || entry) return { row, entry };

    const fresh = await refreshCommunityMarketplace(row).catch(() => null);
    return { row: fresh ?? row, entry: fresh?.manifest.plugins.find((plugin) => plugin.name === name) };
  }

  /** Serializes "ensure extracted, then read" per cache directory. */
  function withCommunityPreviewLock<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = previewLocks.get(key) ?? Promise.resolve();
    const result = previous.then(() => run());
    const settled = result.then(() => {}, () => {});
    previewLocks.set(key, settled);
    void settled.then(() => {
      if (previewLocks.get(key) === settled) previewLocks.delete(key);
    });
    return result;
  }

  // Only community requests wait for the initial download; login stays usable.
  app.use('/api/marketplaces/hdw-community', async (_req, _res, next) => {
    await deps.awaitCommunityCatalog?.();
    next();
  });

  // Augment marketplace plugin entries with prompt from locally installed
  // plugins SKILL.md files. The HDW backend may not return prompt in the
  // marketplace manifest, so we fill it in from installed plugins that were
  // remixed/used locally, mirroring how coverUrl is augmented from local digests.
  function augmentPluginsWithLocalPrompt(plugins: unknown[]): void {
    if (!plugins.length) return;
    const rows = db.prepare(`SELECT source_marketplace_entry_name, fs_path FROM installed_plugins WHERE source_marketplace_entry_name IS NOT NULL`).all() as Array<{ source_marketplace_entry_name: string; fs_path: string }>;
    const fsPathByName = new Map<string, string>();
    for (const row of rows) {
      if (row.source_marketplace_entry_name && row.fs_path) {
        fsPathByName.set(row.source_marketplace_entry_name, row.fs_path);
      }
    }
    if (!fsPathByName.size) return;
    for (const entry of plugins as Array<Record<string, unknown>>) {
      if (typeof entry.prompt === 'string' && entry.prompt.trim()) continue;
      const name = typeof entry.name === 'string' ? entry.name : undefined;
      if (!name) continue;
      const fsPath = fsPathByName.get(name);
      if (!fsPath) continue;
      try {
        const skillMd = fs.readFileSync(path.join(fsPath, 'SKILL.md'), 'utf8');
        if (skillMd.trim()) entry.prompt = skillMd;
      } catch { /* SKILL.md missing, skip */ }
    }
  }

  const readBody = (req: Request): Record<string, unknown> =>
    req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};

  app.get('/api/marketplaces', async (_req, res) => {
    try {
      const { listMarketplaces } = await import('../../plugins/marketplaces.js');
      const { readHdwCommunityDeletions } = await import('../../http/hdw.js');
      const deletions = readHdwCommunityDeletions(dataDir);
      res.json({
        marketplaces: listMarketplaces(db).map((row) => projectMarketplaceRow(row as unknown as MarketplaceRow, deletions)),
      });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });
  app.post('/api/marketplaces', async (req, res) => {
    try {
      const body = readBody(req);
      const url = typeof body.url === 'string' ? body.url : '';
      if (!url) return res.status(400).json({ error: 'url is required' });
      const trust = body.trust === 'trusted' || body.trust === 'official' ? body.trust : 'restricted';
      const { addMarketplace } = await import('../../plugins/marketplaces.js');
      const result = await addMarketplace(db, {
        url,
        trust,
        fetcher: createMarketplaceFetcher(marketplaceRegistryIdFromUrl(url), deps.bundledMarketplaceEntries),
      }) as MarketplaceMutationResult;
      if (!result.ok) return res.status(result.status).json({ error: { code: 'marketplace-add-failed', message: result.message, data: { errors: result.errors ?? [] } } });
      const { readHdwCommunityDeletions } = await import('../../http/hdw.js');
      res.status(201).json(projectMarketplaceRow(result.row, readHdwCommunityDeletions(dataDir)));
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });
  app.get('/api/marketplaces/:id', async (req, res) => {
    try {
      const { getMarketplace } = await import('../../plugins/marketplaces.js');
      const row = getMarketplace(db, req.params.id) as MarketplaceRow | null;
      if (!row) return res.status(404).json({ error: 'marketplace not found' });
      const { readHdwCommunityDeletions } = await import('../../http/hdw.js');
      res.json(projectMarketplaceRow(row, readHdwCommunityDeletions(dataDir)));
    } catch (err) { res.status(500).json({ error: String(err) }); }
  });
  app.delete('/api/marketplaces/:id', async (req, res) => {
    try {
      const { removeMarketplace } = await import('../../plugins/marketplaces.js');
      const ok = removeMarketplace(db, req.params.id);
      if (!ok) return res.status(404).json({ error: 'marketplace not found' });
      res.json({ ok: true });
    } catch (err) { res.status(500).json({ error: String(err) }); }
  });
  app.post('/api/marketplaces/:id/refresh', async (req, res) => {
    try {
      const { getMarketplace, refreshMarketplace } = await import('../../plugins/marketplaces.js');
      const row = getMarketplace(db, req.params.id) as MarketplaceRow | null;
      const seedId = row ? marketplaceRegistryIdFromUrl(row.url) ?? req.params.id : req.params.id;
      const result = await refreshMarketplace(db, req.params.id, createMarketplaceFetcher(seedId, deps.bundledMarketplaceEntries)) as MarketplaceMutationResult;
      if (!result.ok) return res.status(result.status).json({ error: { code: 'marketplace-refresh-failed', message: result.message, data: { errors: result.errors ?? [] } } });
      try {
        const { recordPluginEvent } = await import('../../plugins/events.js');
        recordPluginEvent({ kind: 'plugin.marketplace-refreshed', pluginId: '', details: { marketplaceId: req.params.id, marketplaceVersion: result.row.version, specVersion: result.row.specVersion } });
      } catch {}
      const { readHdwCommunityDeletions } = await import('../../http/hdw.js');
      res.json(projectMarketplaceRow(result.row, readHdwCommunityDeletions(dataDir)));
    } catch (err) { res.status(500).json({ error: String(err) }); }
  });
  app.post('/api/marketplaces/:id/trust', async (req, res) => {
    try {
      const body = readBody(req);
      const trust = body.trust === 'trusted' || body.trust === 'restricted' || body.trust === 'official' ? body.trust : null;
      if (!trust) return res.status(400).json({ error: 'trust must be one of: trusted, restricted, official' });
      const { setMarketplaceTrust } = await import('../../plugins/marketplaces.js');
      const row = setMarketplaceTrust(db, req.params.id, trust) as MarketplaceRow | null;
      if (!row) return res.status(404).json({ error: 'marketplace not found' });
      const { readHdwCommunityDeletions } = await import('../../http/hdw.js');
      res.json(projectMarketplaceRow(row, readHdwCommunityDeletions(dataDir)));
    } catch (err) { res.status(500).json({ error: String(err) }); }
  });
  app.get('/api/marketplaces/:id/plugins', async (req, res) => {
    try {
      const { getMarketplace } = await import('../../plugins/marketplaces.js');
      const row = getMarketplace(db, req.params.id) as MarketplaceRow | null;
      if (!row) return res.status(404).json({ error: 'marketplace not found' });
      const username = typeof req.query.username === 'string' ? req.query.username.trim() : '';
      const cachedPlugins = structuredClone(row.manifest.plugins ?? []) as unknown[];

      if (req.params.id !== HDW_COMMUNITY_MARKETPLACE_ID) {
        const visiblePlugins = username
          ? cachedPlugins.filter((plugin) => {
            const entry = recordValue(plugin);
            return entry ? communityPublisherId(entry) === username : false;
          })
          : cachedPlugins;
        augmentPluginsWithLocalPrompt(visiblePlugins);
        res.json({ plugins: visiblePlugins });
        return;
      }
      const { readHdwCommunityDeletions } = await import('../../http/hdw.js');
      const deletions = readHdwCommunityDeletions(dataDir);
      let sourcePlugins = cachedPlugins;
      let remoteAvailable = false;

      if (username) {
        // Owner-scoped queries must never replace the shared full-catalog cache.
        try {
          const { HDW_MARKETPLACE_URL, fetchHdwMarketplaceManifestText } = await import('../../http/hdw.js');
          const manifestText = await fetchHdwMarketplaceManifestText(
            HDW_MARKETPLACE_URL,
            dataDir,
            { publisher_username: username },
          );
          if (manifestText) {
            const manifest = JSON.parse(manifestText) as { plugins?: unknown };
            sourcePlugins = Array.isArray(manifest.plugins) ? manifest.plugins : [];
            remoteAvailable = true;
          }
        } catch { /* fall back to the cached marketplace snapshot */ }
      } else {
        // Only the unfiltered catalog can replace the shared marketplace cache.
        const fresh = await refreshCommunityMarketplace(row).catch(() => null);
        if (fresh) {
          sourcePlugins = fresh.manifest.plugins ?? [];
          remoteAvailable = true;
        }
      }

      const visiblePlugins = projectCommunityPlugins(
        sourcePlugins,
        deletions,
        username || undefined,
        { remoteAvailable },
      );
      augmentPluginsWithLocalPrompt(visiblePlugins);
      res.json({ plugins: visiblePlugins });
    } catch (err) { res.status(500).json({ error: String(err) }); }
  });
  app.post('/api/marketplaces/:id/plugins/:name/unpublish', async (req, res) => {
    try {
      const {
        HDW_MARKETPLACE_ID,
        HDW_MARKETPLACE_URL,
        fetchHdwMarketplaceManifestText,
        hdwDelete,
        writeHdwCommunityDeletion,
      } = await import('../../http/hdw.js');
      const { readSsoConfigFile, readSsoUsername } = await import('../../http/hik_logins/hicoo.js');
      if (req.params.id !== HDW_MARKETPLACE_ID) {
        return res.status(400).json({ error: 'unpublish is only supported for the HDW community marketplace' });
      }
      const { getMarketplace, ensureMarketplaceManifest } = await import('../../plugins/marketplaces.js');
      const row = getMarketplace(db, req.params.id) as MarketplaceRow | null;
      if (!row) return res.status(404).json({ error: 'marketplace not found' });

      const username = readSsoUsername(dataDir);
      const session = readSsoConfigFile(dataDir);
      if (!username || !session?.cookies?.length) {
        return res.status(401).json({ error: 'SSO session is required to unpublish a community plugin' });
      }

      const pluginName = String(req.params.name);
      const lookup = await fetchCommunityOwnerEntries(dataDir, username);
      if (!lookup.remoteAvailable) {
        return res.status(502).json({ error: 'failed to load community plugin from HDW' });
      }
      const entry = findCommunityPluginByName(lookup.entries, pluginName);
      if (!entry) return res.status(404).json({ error: 'plugin not found in marketplace' });
      if (communityPublisherId(entry) !== username) {
        return res.status(403).json({ error: 'not authorized to unpublish this plugin' });
      }

      const deleted = await hdwDelete<{
        deleted?: boolean;
        alreadyDeleted?: boolean;
        deletedAt?: string;
      }>(
        `/community/plugins/${encodeURIComponent(pluginName)}`,
        session.cookies,
        { publisherUsername: username },
      );
      if (deleted?.deleted !== true && deleted?.alreadyDeleted !== true) {
        return res.status(502).json({ error: 'failed to unpublish community plugin from HDW' });
      }

      const deletedAt = stringValue(deleted.deletedAt)
        ?? communityEntryDeletedAt(entry)
        ?? new Date().toISOString();
      const archiveDigest = communityArchiveDigest(entry);
      const persisted = writeHdwCommunityDeletion(dataDir, pluginName, deletedAt, {
        entry: structuredClone(entry),
        ...(archiveDigest ? { archiveDigest } : {}),
      });
      if (!persisted) return res.status(500).json({ error: 'failed to persist unpublish state' });

      try {
        const manifestText = await fetchHdwMarketplaceManifestText(HDW_MARKETPLACE_URL, dataDir);
        if (manifestText) {
          ensureMarketplaceManifest(db, {
            id: req.params.id,
            url: row.url,
            manifestText,
            trust: row.trust ?? 'restricted',
          });
        }
      } catch { /* local tombstone remains authoritative if refresh fails */ }
      res.json({ ok: true, deletedAt });
    } catch (err) { res.status(500).json({ error: String(err) }); }
  });

  app.post('/api/marketplaces/hdw-community/plugins/:name/design-context', async (req, res) => {
    const { mode, version } = req.body ?? {};
    const name = req.params.name;
    const validPart = (value: unknown): value is string =>
      typeof value === 'string' && /^[a-zA-Z0-9_-][a-zA-Z0-9._+-]{0,191}$/.test(value);
    if (!validPart(name) || !validPart(version) || (mode !== 'reference' && mode !== 'reuse')) {
      return res.status(400).json({ error: 'Invalid template selection' });
    }
    try {
      const { row, entry } = await resolveMarketplacePlugin('hdw-community', name);
      if (!row || !entry) return res.status(404).json({ error: 'Template not found' });
      if (entry.version !== version) return res.status(409).json({ error: 'Template version changed' });
      const root = path.join(dataDir, 'hdw-preview', name, version);
      const prepared = await withCommunityPreviewLock(root, async () => {
        // Reuse already has the editable files. Do not download a second archive.
        const preview = mode === 'reference'
          ? await loadCommunityPreview(root, () => downloadCommunityArchive(name, version, dataDir, row.url))
              .catch(() => null)
          : null;
        const files = preview && preview.status !== 'unavailable'
          ? preview.files
          : mode === 'reuse' && await readCommunityPreviewMarker(path.join(root, '.extracted'))
            ? await listCommunityPreviewFiles(root)
            : [];
        return prepareTemplateContext({
          dataDir, entry, request: { mode, version },
          archive: files.length ? { root, files, primary: preview?.status === 'ready' ? preview.rel : null } : null,
        });
      });
      if (!prepared) return res.status(502).json({ error: 'No template evidence available' });
      return res.json(prepared);
    } catch {
      return res.status(500).json({ error: 'Could not prepare template context' });
    }
  });

  app.post('/api/marketplaces/:id/plugins/:name/publish', async (req, res) => {
    try {
      const {
        HDW_MARKETPLACE_ID,
        HDW_MARKETPLACE_URL,
        fetchHdwMarketplaceManifestText,
        publishHdwCommunityPluginDetailed,
        readCoverDigests,
        readHdwCommunityDeletions,
        removeHdwCommunityDeletion,
      } = await import('../../http/hdw.js');
      const { readSsoConfigFile, readSsoUsername } = await import('../../http/hik_logins/hicoo.js');
      if (req.params.id !== HDW_MARKETPLACE_ID) {
        return res.status(400).json({ error: 'publish is only supported for the HDW community marketplace' });
      }
      const { getMarketplace, ensureMarketplaceManifest } = await import('../../plugins/marketplaces.js');
      const row = getMarketplace(db, req.params.id) as MarketplaceRow | null;
      if (!row) return res.status(404).json({ error: 'marketplace not found' });

      const username = readSsoUsername(dataDir);
      const session = readSsoConfigFile(dataDir);
      if (!username || !session?.cookies?.length) {
        return res.status(401).json({ error: 'SSO session is required to publish a community plugin' });
      }

      const pluginName = String(req.params.name);
      const state = readHdwCommunityDeletions(dataDir)[pluginName];
      const cachedEntry = ((row.manifest.plugins ?? []) as Array<Record<string, unknown>>)
        .find((plugin) => plugin.name === pluginName);
      const lookup = await fetchCommunityOwnerEntries(dataDir, username);
      const remoteEntry = findCommunityPluginByName(lookup.entries, pluginName);

      if (remoteEntry) {
        if (communityPublisherId(remoteEntry) !== username) {
          return res.status(403).json({ error: 'not authorized to publish this plugin' });
        }
        if (communityEntryIsUsable(remoteEntry)) {
          if (!removeHdwCommunityDeletion(dataDir, pluginName)) {
            return res.status(500).json({ error: 'failed to clear local unpublish state' });
          }
          try {
            const manifestText = await fetchHdwMarketplaceManifestText(HDW_MARKETPLACE_URL, dataDir);
            if (manifestText) {
              ensureMarketplaceManifest(db, {
                id: req.params.id,
                url: row.url,
                manifestText,
                trust: row.trust ?? 'restricted',
              });
            }
          } catch { /* remote is already authoritative */ }
          return res.json({ ok: true });
        }
      }

      const remoteDeletedEntry = remoteEntry && communityEntryDeletedAt(remoteEntry) ? remoteEntry : undefined;
      const snapshot = recordValue(state?.entry);
      const ownedSnapshot = snapshot && communityPublisherId(snapshot) === username ? snapshot : undefined;
      const ownedCachedEntry = cachedEntry && communityPublisherId(cachedEntry) === username
        ? cachedEntry
        : undefined;
      const entry = remoteDeletedEntry ?? ownedSnapshot ?? ownedCachedEntry;
      if (!entry) {
        if (snapshot || cachedEntry) {
          return res.status(403).json({ error: 'not authorized to publish this plugin' });
        }
        return res.status(409).json({ error: 'COMMUNITY_PLUGIN_SNAPSHOT_UNAVAILABLE' });
      }
      if (communityPublisherId(entry) !== username) {
        return res.status(403).json({ error: 'not authorized to publish this plugin' });
      }

      const archiveDigest = communityArchiveDigest(entry)
        ?? (ownedSnapshot ? state?.archiveDigest : undefined)
        ?? (ownedCachedEntry ? communityArchiveDigest(ownedCachedEntry) : undefined);
      if (!archiveDigest) {
        return res.status(409).json({ error: 'COMMUNITY_PLUGIN_SNAPSHOT_UNAVAILABLE' });
      }
      const fallbackCoverDigest = readCoverDigests(dataDir)[pluginName];
      const input = publishInputFromSnapshot(entry, archiveDigest, fallbackCoverDigest);
      if (!input) {
        return res.status(409).json({ error: 'COMMUNITY_PLUGIN_SNAPSHOT_UNAVAILABLE' });
      }

      const published = await publishHdwCommunityPluginDetailed(input, dataDir);
      if (!published.ok) {
        return res.status(502).json({
          error: 'failed to republish community plugin to HDW',
          ...(published.errorCode !== undefined ? { code: published.errorCode } : {}),
          ...(published.errorMsg ? { message: published.errorMsg } : {}),
        });
      }
      if (!removeHdwCommunityDeletion(dataDir, pluginName)) {
        return res.status(500).json({ error: 'failed to clear local unpublish state' });
      }

      try {
        const manifestText = await fetchHdwMarketplaceManifestText(HDW_MARKETPLACE_URL, dataDir);
        if (manifestText) {
          ensureMarketplaceManifest(db, {
            id: req.params.id,
            url: row.url,
            manifestText,
            trust: row.trust ?? 'restricted',
          });
        }
      } catch { /* local tombstone has already been cleared */ }
      res.json({ ok: true });
    } catch (err) { res.status(500).json({ error: String(err) }); }
  });
  app.delete('/api/marketplaces/:id/plugins/:name', async (req, res) => {
    try {
      const {
        HDW_MARKETPLACE_ID,
        hdwDelete,
        readHdwCommunityDeletions,
        removeCoverDigest,
        removeHdwCommunityDeletion,
      } = await import('../../http/hdw.js');
      const { readSsoConfigFile, readSsoUsername } = await import('../../http/hik_logins/hicoo.js');
      if (req.params.id !== HDW_MARKETPLACE_ID) {
        return res.status(400).json({ error: 'delete is only supported for the HDW community marketplace' });
      }
      const { getMarketplace, removeMarketplacePlugin } = await import('../../plugins/marketplaces.js');
      const row = getMarketplace(db, req.params.id) as MarketplaceRow | null;
      if (!row) return res.status(404).json({ error: 'marketplace not found' });

      const username = readSsoUsername(dataDir);
      const session = readSsoConfigFile(dataDir);
      if (!username || !session?.cookies?.length) {
        return res.status(401).json({ error: 'SSO session is required to delete a community plugin' });
      }

      const pluginName = String(req.params.name);
      const cachedEntry = ((row.manifest.plugins ?? []) as Array<Record<string, unknown>>)
        .find((plugin) => plugin.name === pluginName);
      const lookup = await fetchCommunityOwnerEntries(dataDir, username);
      const snapshot = recordValue(readHdwCommunityDeletions(dataDir)[pluginName]?.entry);
      const entry = findCommunityPluginByName(lookup.entries, pluginName)
        ?? snapshot
        ?? cachedEntry;
      if (!entry) return res.status(404).json({ error: 'plugin not found in marketplace' });
      if (communityPublisherId(entry) !== username) {
        return res.status(403).json({ error: 'not authorized to delete this plugin' });
      }

      const deleted = await hdwDelete<{
        deleted?: boolean;
        alreadyDeleted?: boolean;
      }>(
        `/community/plugins/${encodeURIComponent(pluginName)}`,
        session.cookies,
        { publisherUsername: username, permanent: 'true' },
      );
      if (deleted?.deleted !== true && deleted?.alreadyDeleted !== true) {
        return res.status(502).json({ error: 'failed to delete community plugin from HDW' });
      }

      // The remote delete is permanent, so every local cache must go too and
      // no refresh may run afterwards or it could re-import the stale entry.
      removeHdwCommunityDeletion(dataDir, pluginName);
      removeCoverDigest(dataDir, pluginName);
      removeCommunityPreviewCache(dataDir, pluginName);
      removeMarketplacePlugin(db, HDW_MARKETPLACE_ID, pluginName);
      res.json({ ok: true });
    } catch (err) { res.status(500).json({ error: String(err) }); }
  });
 app.get('/api/marketplaces/:id/plugins/:name/preview', async (req, res) => {
   try {
     const { HDW_MARKETPLACE_ID, readHdwCommunityDeletions } = await import('../../http/hdw.js');
     if (req.params.id !== HDW_MARKETPLACE_ID) {
       return res.status(400).json({ error: 'preview is only supported for the HDW community marketplace' });
     }
     const requestedName = String(req.params.name);
     const { row, entry: catalogEntry } = await resolveMarketplacePlugin(req.params.id, requestedName);
     if (!row) return res.status(404).json({ error: 'marketplace not found' });
     const deletion = readHdwCommunityDeletions(dataDir)[requestedName];

     // Unpublishing removes the plugin from the public catalog, so the owner's
     // "unpublished" card can only be resolved from the snapshot saved at
     // unpublish time. Only the signed-in publisher may use it; HDW likewise
     // serves the withdrawn archive to the publisher, so the preview keeps
     // working even when it was never cached locally before.
     const { readSsoUsername } = await import('../../http/hik_logins/hicoo.js');
     const username = readSsoUsername(dataDir);
     const snapshot = deletion?.deletedAt && username && communityDeletionMatchesOwner(deletion, username)
       ? recordValue(deletion.entry)
       : undefined;
     const unpublishedEntry = snapshot && stringValue(snapshot.name) === requestedName
       ? snapshot
       : undefined;
     if (deletion?.deletedAt && !unpublishedEntry) {
       return res.status(404).json({ error: 'plugin not found in marketplace' });
     }
     const entry = unpublishedEntry ?? catalogEntry;
     if (!entry || (!unpublishedEntry && !communityEntryIsUsable(entry))) {
       return res.status(404).json({ error: 'plugin not found in marketplace' });
     }

     const pluginName = String(entry.name ?? '');
     const pluginVersion = String(entry.version ?? '');
      const pluginTitle = String(entry.title ?? pluginName);
      const cacheDir = path.join(dataDir, 'hdw-preview', pluginName, pluginVersion);

      const preview = await withCommunityPreviewLock(cacheDir, async () => {
        const selection = await loadCommunityPreview(
          cacheDir,
          () => downloadCommunityArchive(pluginName, pluginVersion, dataDir, row.url),
        );
        if (selection.status !== 'ready') return selection;
        const buffer = await fs.promises.readFile(path.join(cacheDir, ...selection.rel.split('/')));
        return { ...selection, buffer };
      });
      if (preview.status === 'unavailable') {
        return res.status(502).json({ error: 'Failed to download archive from HDW' });
      }
      if (preview.status === 'ready') {
        const { rel: previewRel, buffer } = preview;
        const kind = communityPreviewKind(previewRel);
       res.setHeader('X-Content-Type-Options', 'nosniff');
       res.setHeader('X-Open-Design-Preview-File', encodeURIComponent(previewRel));
       if (kind === 'html') {
         res.setHeader('Content-Type', 'text/html; charset=utf-8');
         res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data: blob:; media-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'none'; frame-ancestors 'self'");
         return res.send(buffer);
       }
       if (kind === 'document') {
         return res.json(await buildDocumentPreview({ name: path.posix.basename(previewRel), buffer }));
       }
       if (kind === 'image') {
         res.setHeader('Content-Type', mimeFor(previewRel));
         res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
         return res.send(buffer);
       }
       res.setHeader('Content-Type', kind === 'markdown' ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8');
       return res.send(buffer);
     }

     const desc = String(entry.description ?? '');
     const esc = (s: string) => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
     const fallbackHtml = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;height:100%;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#f8fafc;color:#64748b}h1{font-size:20px;font-weight:700;color:#1e293b}</style></head><body><div><h1>' + esc(pluginTitle) + '</h1>' + (desc ? '<p>' + esc(desc) + '</p>' : '') + '</div></body></html>';
     res.setHeader('Content-Type', 'text/html; charset=utf-8');
     res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
     return res.send(fallbackHtml);
   } catch (err) { res.status(500).json({ error: String(err) }); }
 });
  app.post('/api/marketplaces/:id/plugins/:name/remix', async (req, res) => {
    try {
      const { HDW_MARKETPLACE_ID, readHdwCommunityDeletions } = await import('../../http/hdw.js');
      if (req.params.id !== HDW_MARKETPLACE_ID) {
        return res.status(400).json({ error: 'Remix is only supported for the HDW community marketplace' });
      }
      const requested = (req.body as Partial<CommunityTemplateRemixRequest> | undefined)?.version;
      if (requested !== undefined && (typeof requested !== 'string' || !requested.trim())) {
        return res.status(400).json({ error: 'Invalid template version' });
      }
      const { row, entry } = await resolveMarketplacePlugin(HDW_MARKETPLACE_ID, req.params.name);
      if (!row || !entry) return res.status(404).json({ error: 'Template not found' });
      if (requested !== undefined && requested !== entry.version) {
        return res.status(409).json({ error: 'Template version changed' });
      }

      const deletion = readHdwCommunityDeletions(dataDir)[String(entry.name)];
      if (!communityEntryIsUsable(entry, deletion?.deletedAt)) {
        return res.status(404).json({ error: 'plugin not found in marketplace' });
      }

      // Only older clients without a version can reuse a matching installed copy.
      // Versioned selections always use the published archive, never a local fork.
      const { getInstalledPlugin } = await import('../../plugins/registry.js');
      const local = requested === undefined ? getInstalledPlugin(db, entry.name) : null;
      const installed = local?.version === entry.version ? local : null;
      const archive = installed ? null : await downloadCommunityArchive(entry.name, entry.version, dataDir, row.url);
      if (!archive && !installed) return res.status(502).json({ error: 'Could not download template' });
      const result = await createCommunityRemix({
        db, dataDir, projectsDir, entry, version: entry.version, resolveEntry: resolveCommunityPreviewFile,
        source: installed ? { installedPath: installed.fsPath, pluginId: installed.id } : { archive: archive! },
        ...(deps.taskDependencyAccess ? { access: deps.taskDependencyAccess } : {}),
      });
      deps.triggerCoverForProjectEntry?.(result.project.id, {
        name: result.project.name, metadata: { ...result.project.metadata },
      });
      return res.json(result);
    } catch {
      return res.status(500).json({ error: 'Could not create an editable template copy' });
    }
  });
}
