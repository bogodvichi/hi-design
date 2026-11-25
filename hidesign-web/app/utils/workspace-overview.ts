import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access as accessFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import type { Application, Context } from 'egg';
import type { Knex } from 'knex';
import {
  validOverviewPath,
  type WorkspaceOverviewFileKind,
  type WorkspaceOverviewFileMove,
  type WorkspaceOverviewItem,
  type WorkspaceOverviewResponse,
  type WorkspaceOverviewSource,
  type WorkspaceOverviewSourceNode,
} from '../../../packages/contracts/src/api/workspace-overview.ts';
import { validWorkspaceLibraryName } from '../../../packages/contracts/src/api/workspace-library.ts';
import type { LibraryActor } from './workspace-library.ts';

const require = createRequire(import.meta.url);
const { createKnex } = require('./knex.js');
const blobs = require('./blob-store.js');
const KIND = 'workspace_overview';
const isId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(value);
type OverviewActor = LibraryActor & { canEdit: boolean };
interface TaskRow { project_id: string; resource_id: string; display_name: string | null; folder_id: string | null }
interface Version { resource_id: string; version: number; manifest_digest: string; created_at: Date }
interface Entry { path: string; digest: string; size: number }
interface Saved { revision: number; folderSequence: number; items: WorkspaceOverviewItem[]; requestId?: string; requestDigest?: string }
interface Binding { resourceId: string; version: number; path: string }

class OverviewError extends Error {
  readonly status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}

function fail(status: number, code: string): never { throw new OverviewError(status, code); }
const sourceId = (binding: Binding) => Buffer.from(JSON.stringify(binding)).toString('base64url');
function decodeSource(id: unknown): Binding | null {
  if (typeof id !== 'string' || id.length > 6500 || !/^[a-zA-Z0-9_-]+$/.test(id)) return null;
  try {
    const value = JSON.parse(Buffer.from(id, 'base64url').toString('utf8'));
    return value && isId(value.resourceId) && Number.isSafeInteger(value.version) && value.version > 0
      && validOverviewPath(value.path) && sourceId({ resourceId: value.resourceId, version: value.version, path: value.path }) === id ? value : null;
  } catch { return null; }
}

export function validateOverviewTree(input: unknown): WorkspaceOverviewItem[] {
  if (!Array.isArray(input) || input.length > 2000) fail(400, 'INVALID_REQUEST');
  const nodes = new Map<string, WorkspaceOverviewItem>();
  const names = new Map<string | null, Set<string>>();
  for (const item of input) {
    if (!item || !isId(item.id) || nodes.has(item.id) || (item.parentId !== null && !isId(item.parentId))) fail(400, 'INVALID_REQUEST');
    if (!validWorkspaceLibraryName(item.name)) fail(400, 'INVALID_NAME');
    const name = item.name.trim();
    const key = name.toLowerCase();
    const siblings = names.get(item.parentId) ?? new Set();
    if (siblings.has(key)) fail(409, 'DUPLICATE_NAME');
    siblings.add(key);
    names.set(item.parentId, siblings);
    const node = { id: item.id, name, parentId: item.parentId };
    if (item.kind === 'folder') nodes.set(item.id, { ...node, kind: 'folder' });
    else if (item.kind === 'reference' && decodeSource(item.sourceId)) {
      nodes.set(item.id, { ...node, kind: 'reference', sourceId: item.sourceId, linkedAt: 0 });
    } else fail(400, 'INVALID_REQUEST');
  }
  for (const item of nodes.values()) {
    const ancestors = new Set([item.id]);
    let parentId = item.parentId;
    while (parentId !== null) {
      const parent = nodes.get(parentId);
      if (parent?.kind !== 'folder' || ancestors.has(parentId)) fail(400, 'INVALID_PARENT');
      ancestors.add(parentId);
      parentId = parent.parentId;
    }
  }
  return [...nodes.values()];
}

export function followOverviewEntry(
  previous: readonly Entry[],
  next: readonly Entry[],
  path: string,
  moves: readonly WorkspaceOverviewFileMove[] = [],
): Entry | undefined {
  let destination: string | null = path;
  for (const move of moves) {
    if (destination === null) break;
    if (move.from === destination) destination = move.to;
  }
  if (destination !== path) return next.find(entry => entry.path === destination);
  const samePath = next.find(entry => entry.path === path);
  if (samePath) return samePath;
  const old = previous.find(entry => entry.path === path);
  if (!old || previous.filter(entry => entry.digest === old.digest).length !== 1) return;
  const matches = next.filter(entry => entry.digest === old.digest);
  if (matches.length !== 1 || previous.some(entry => entry.path === matches[0]!.path)) return;
  return matches[0];
}

function describeFile(path: string): Pick<WorkspaceOverviewSource, 'fileKind' | 'preview'> {
  const extension = posix.extname(path).slice(1).toLowerCase();
  const kinds: Array<[WorkspaceOverviewFileKind, WorkspaceOverviewSource['preview'], string[]]> = [
    ['html', 'html', ['html', 'htm']],
    ['stylesheet', 'text', ['css', 'scss', 'less']],
    ['code', 'text', ['js', 'ts', 'mjs', 'cjs', 'jsx', 'tsx', 'json', 'py', 'sh', 'go', 'rs', 'java', 'vue', 'svelte', 'sql', 'xml', 'yaml', 'yml']],
    ['text', 'text', ['md', 'mdx', 'txt', 'csv', 'log']],
    ['image', 'media', ['svg', 'png', 'jpeg', 'jpg', 'webp', 'gif', 'ico', 'avif', 'bmp']],
    ['sketch', 'text', ['excalidraw']],
    ['pdf', 'media', ['pdf']],
    ['document', 'text', ['docx']],
    ['presentation', 'text', ['pptx']],
    ['spreadsheet', 'text', ['xlsx']],
    ['video', 'media', ['mp4', 'webm', 'mov']],
    ['audio', 'media', ['mp3', 'wav', 'ogg', 'm4a', 'aac']],
  ];
  const [fileKind, preview] = kinds.find(([, , extensions]) => extensions.includes(extension)) ?? ['binary', 'unsupported'];
  return { fileKind, preview };
}

function overviewStore(db: Knex, workspaceId: string) {
  const id = `wo-${createHash('sha256').update(workspaceId).digest('hex')}`;
  const row = () => db('resources').where({ id, workspace_id: workspaceId, kind: KIND }).whereNull('deleted_at');
  async function load(): Promise<Saved> {
    const result = await row().first('metadata');
    if (!result) return { revision: 0, folderSequence: 0, items: [] };
    return typeof result.metadata === 'string' ? JSON.parse(result.metadata) : result.metadata;
  }
  async function save(value: Saved, actor: OverviewActor) {
    const metadata = JSON.stringify(value);
    if (value.revision === 1) {
      await db('resources').insert({ id, workspace_id: workspaceId, kind: KIND, owner_member_id: actor.workspace_member_id, metadata });
    } else {
      await row().update({ metadata, updated_at: new Date() });
    }
  }
  return { load, save };
}

function overviewCatalog(db: Knex, workspaceId: string) {
  const tasks = db('team_projects as t').join('resources as r', function () {
    this.on('r.id', '=', 't.resource_id').andOn('r.workspace_id', '=', 't.workspace_id');
  }).where({ 't.workspace_id': workspaceId, 'r.kind': 'project' }).whereNull('r.deleted_at')
    .select<TaskRow[]>('t.project_id', 't.resource_id', 't.display_name', 't.folder_id');
  const versions = (resourceId: string) => db<Version>('resource_versions').where({ resource_id: resourceId });
  const manifests = new Map<string, Promise<{ files: Entry[]; moves: WorkspaceOverviewFileMove[] }>>();
  function manifestFor(version: Version) {
    const digest = version.manifest_digest;
    if (!/^[a-f0-9]{64}$/.test(digest)) fail(503, 'SOURCE_UNAVAILABLE');
    let manifest = manifests.get(digest);
    if (!manifest) {
      manifest = blobs.readBlob(digest).then((bytes: Buffer) => {
        const payload = JSON.parse(bytes.toString('utf8'));
        if (!Array.isArray(payload.entries)) fail(503, 'SOURCE_UNAVAILABLE');
        const files = (payload.entries as Entry[]).filter(entry => entry && validOverviewPath(entry.path) && /^[a-f0-9]{64}$/.test(entry.digest));
        const moves = Array.isArray(payload.overviewFileMoves)
          ? (payload.overviewFileMoves as WorkspaceOverviewFileMove[]).filter(move => move && isId(move.id)
            && validOverviewPath(move.from) && (move.to === null || validOverviewPath(move.to))) : [];
        return { files, moves };
      });
      manifests.set(digest, manifest!);
    }
    return manifest!;
  }
  const entries = async (version: Version) => (await manifestFor(version)).files;
  async function head(task: TaskRow): Promise<Version | undefined> {
    return db('resource_refs as ref').join('resource_versions as version', function () {
      this.on('version.id', '=', 'ref.version_id').andOn('version.resource_id', '=', 'ref.resource_id');
    }).where({ 'ref.resource_id': task.resource_id, 'ref.ref': 'published' })
      .first('version.version', 'version.manifest_digest', 'version.created_at');
  }

  async function resolve(task: TaskRow, binding: Binding, latest: Version) {
    const history = binding.version === latest.version ? [latest]
      : binding.version < latest.version
        ? await versions(task.resource_id).whereBetween('version', [binding.version, latest.version]).orderBy('version')
        : [];
    if (history[0]?.version !== binding.version || history.at(-1)?.version !== latest.version) return;
    let previous = await manifestFor(history[0]!);
    let file = previous.files.find(entry => entry.path === binding.path);
    if (!file) return;
    let updated = false;
    let updatedAt = new Date(history[0]!.created_at).getTime();
    for (const version of history.slice(1)) {
      const next = await manifestFor(version);
      const known = new Set(previous.moves.map(move => move.id));
      const successor = followOverviewEntry(previous.files, next.files, file.path, next.moves.filter(move => !known.has(move.id)));
      if (!successor) return;
      if (file.digest !== successor.digest) {
        updated = true;
        updatedAt = new Date(version.created_at).getTime();
      }
      previous = next;
      file = successor;
    }
    return { file, files: previous.files, updated, updatedAt };
  }
  return { tasks, head, entries, resolve };
}

function describeSource(task: TaskRow, id: string, file: Entry, updatedAt: number, updated: boolean): WorkspaceOverviewSource {
  return { id, taskId: task.project_id, conversation: task.display_name ?? task.project_id,
    name: posix.basename(file.path), path: file.path, updatedAt, updated, ...describeFile(file.path) };
}

async function responseFor(db: Knex, workspaceId: string, actor: OverviewActor, saved: Saved): Promise<WorkspaceOverviewResponse> {
  const catalog = overviewCatalog(db, workspaceId);
  const refs = [...new Set(saved.items.flatMap(item => item.kind === 'reference' ? [item.sourceId] : []))];
  const tasks = refs.length ? await catalog.tasks : [];
  const heads = new Map<string, ReturnType<typeof catalog.head>>();
  const sources = await Promise.all(refs.map(async id => {
    const binding = decodeSource(id);
    const task = tasks.find(candidate => candidate.resource_id === binding?.resourceId);
    if (!binding || !task) return;
    let head = heads.get(task.resource_id);
    if (!head) { head = catalog.head(task); heads.set(task.resource_id, head); }
    const latest = await head;
    try {
      const result = latest && await catalog.resolve(task, binding, latest);
      if (result && latest) return { ...describeSource(task, id, result.file, result.updatedAt, result.updated), publishedVersion: latest.version };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }));
  return { revision: saved.revision, folderSequence: saved.folderSequence, items: saved.items,
    role: actor.role as WorkspaceOverviewResponse['role'], canEdit: actor.canEdit,
    sources: sources.filter(source => source !== undefined) };
}

export function registerWorkspaceOverviewRoutes(
  app: Application,
  access: (domain: string, action: string) => (ctx: Context, next: () => Promise<void>) => Promise<void>,
  database: () => Knex = () => createKnex(app.config.db),
) {
  const prefix = '/hdw/api/workspaces/:workspaceId/overview';
  const handle = (fn: (ctx: Context, db: Knex, workspaceId: string, actor: OverviewActor) => Promise<void>) => async (ctx: Context) => {
    ctx.set('Cache-Control', 'no-store');
    try { await fn(ctx, database(), ctx.params.workspaceId, ctx.state.libraryActor); }
    catch (error) {
      ctx.status = error instanceof OverviewError ? error.status : 503;
      ctx.body = { error: error instanceof OverviewError ? error.message : 'SOURCE_UNAVAILABLE' };
      if (!(error instanceof OverviewError)) ctx.logger.warn('[workspace-overview] request failed', error);
    }
  };
  app.router.get(prefix, access('workspaceOverview', 'read'), handle(async (ctx, db, workspaceId, actor) => {
    ctx.body = await responseFor(db, workspaceId, actor, await overviewStore(db, workspaceId).load());
  }));
  app.router.put(prefix, access('workspaceOverview', 'write'), handle(async (ctx, db, workspaceId, actor) => {
    const { revision, requestId, items, folderSequence } = ctx.request.body ?? {};
    if (!Number.isSafeInteger(revision) || revision < 0 || !isId(requestId) || !Number.isSafeInteger(folderSequence) || folderSequence < 0) fail(400, 'INVALID_REQUEST');
    const nodes = validateOverviewTree(items);
    const requestDigest = createHash('sha256').update(JSON.stringify({ revision, nodes, folderSequence })).digest('hex');
    const saved = await db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`workspace-overview:${workspaceId}`]);
      const store = overviewStore(trx, workspaceId);
      const prior = await store.load();
      if (prior.requestId === requestId) {
        if (prior.requestDigest !== requestDigest) fail(409, 'REVISION_CONFLICT');
        return prior;
      }
      if (prior.revision !== revision || folderSequence < prior.folderSequence) fail(409, 'REVISION_CONFLICT');
      const existing = new Map(prior.items.map(item => [item.id, item]));
      const catalog = overviewCatalog(trx, workspaceId);
      const tasks = nodes.some(item => item.kind === 'reference' && existing.get(item.id)?.sourceId !== item.sourceId) ? await catalog.tasks : [];
      for (const node of nodes) {
        if (node.kind !== 'reference') continue;
        const previous = existing.get(node.id);
        if (previous?.kind === 'reference' && previous.sourceId === node.sourceId) {
          node.linkedAt = previous.linkedAt;
          continue;
        }
        const binding = decodeSource(node.sourceId)!;
        const task = tasks.find(candidate => candidate.resource_id === binding.resourceId);
        const latest = task && await catalog.head(task);
        const result = latest && await catalog.resolve(task!, binding, latest);
        if (!result) fail(409, 'SOURCE_CHANGED');
        node.sourceId = sourceId({ resourceId: binding.resourceId, version: latest!.version, path: result.file.path });
        node.linkedAt = Date.now();
      }
      const next = { revision: prior.revision + 1, folderSequence, items: nodes, requestId, requestDigest };
      await store.save(next, actor);
      return next;
    });
    ctx.body = await responseFor(db, workspaceId, actor, saved);
  }));
  app.router.get(`${prefix}/sources`, access('workspaceOverview', 'manage'), handle(async (ctx, db, workspaceId) => {
    const folders = await db('folders').where({ workspace_id: workspaceId }).select('folder_id', 'folder_pid', 'folder_name');
    const folderIds = new Set(folders.map(folder => folder.folder_id));
    const tasks = await overviewCatalog(db, workspaceId).tasks;
    const nodes: WorkspaceOverviewSourceNode[] = [
      ...folders.map(folder => ({ id: `folder:${folder.folder_id}`, name: folder.folder_name,
        parentId: folderIds.has(folder.folder_pid) ? `folder:${folder.folder_pid}` : null, kind: 'folder' as const })),
      ...tasks.map(task => ({ id: task.project_id, name: task.display_name ?? task.project_id, taskId: task.project_id,
        parentId: folderIds.has(task.folder_id) ? `folder:${task.folder_id}` : null, kind: 'conversation' as const })),
    ];
    ctx.body = { nodes };
  }));
  app.router.get(`${prefix}/sources/:taskId`, access('workspaceOverview', 'manage'), handle(async (ctx, db, workspaceId) => {
    const catalog = overviewCatalog(db, workspaceId);
    const task = (await catalog.tasks.where('t.project_id', ctx.params.taskId))[0];
    if (!task) fail(404, 'NOT_FOUND');
    const head = await catalog.head(task);
    const files = head ? await catalog.entries(head) : [];
    ctx.body = { sources: files.map(file => describeSource(task, sourceId({ resourceId: task.resource_id, version: head!.version, path: file.path }),
      file, new Date(head!.created_at).getTime(), false)) };
  }));
  app.router.get(`${prefix}/references/:itemId/content/:asset(.*)`, access('workspaceOverview', 'read'), handle(async (ctx, db, workspaceId) => {
    const { items } = await overviewStore(db, workspaceId).load();
    const item = items.find(item => item.id === ctx.params.itemId);
    if (item?.kind !== 'reference') fail(404, 'NOT_FOUND');
    const binding = decodeSource(item.sourceId);
    if (!binding) fail(404, 'NOT_FOUND');
    const catalog = overviewCatalog(db, workspaceId);
    const task = (await catalog.tasks.where('t.resource_id', binding.resourceId))[0];
    const head = task && await catalog.head(task);
    const result = head && await catalog.resolve(task!, binding, head);
    if (!result) fail(404, 'NOT_FOUND');
    const asset = ctx.params.asset;
    const file = validOverviewPath(asset) && (asset === result.file.path ? result.file
      : describeFile(result.file.path).preview === 'html' ? result.files.find(entry => entry.path === asset) : undefined);
    if (!file) fail(404, 'NOT_FOUND');
    const info = describeFile(file.path);
    const filename = posix.basename(file.path);
    ctx.set('X-Content-Type-Options', 'nosniff');
    ctx.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; font-src 'self' data:; base-uri 'none'; form-action 'none'");
    if (info.preview === 'text' && asset === result.file.path) {
      if (file.size > 5 * 1024 * 1024) fail(413, 'PREVIEW_TOO_LARGE');
      const bytes = await blobs.readBlob(file.digest);
      if (['document', 'spreadsheet', 'presentation'].includes(info.fileKind)) {
        const { extractWorkspaceLibraryText } = await import('./workspace-library-text.ts');
        const indexed = await extractWorkspaceLibraryText(filename, bytes);
        if (indexed.text === undefined) fail(415, 'PREVIEW_UNAVAILABLE');
        ctx.body = indexed.text;
      } else ctx.body = bytes.toString('utf8');
      ctx.type = 'text/plain';
      return;
    }
    if (asset === result.file.path && info.preview === 'unsupported') fail(415, 'PREVIEW_UNAVAILABLE');
    // The shell reads HTML as source and mounts it in an opaque iframe.
    // Direct navigation to the content route must not execute task HTML.
    ctx.type = info.preview === 'html' ? 'text/plain' : posix.extname(filename);
    const blobPath = blobs.blobPath(file.digest) as string;
    await accessFile(blobPath);
    ctx.body = createReadStream(blobPath);
  }));
}
