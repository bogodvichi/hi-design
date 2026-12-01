import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access as accessFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import type { Application, Context } from 'egg';
import type { Knex } from 'knex';
import { SHARE_REVIEW_LOOPBACK } from '../../../packages/contracts/src/api/auth.ts';
import {
  isWorkspaceOverviewReviewType,
  overviewReviewMatchesFile,
  overviewReviewUsesSingleFile,
  validOverviewPath,
  workspaceOverviewPreparedHtmlPath,
  type WorkspaceOverviewFileKind,
  type WorkspaceOverviewFileMove,
  type WorkspaceOverviewItem,
  type WorkspaceOverviewResponse,
  type WorkspaceOverviewReviewBinding,
  type WorkspaceOverviewReviewBindingWrite,
  type WorkspaceOverviewSource,
  type WorkspaceOverviewSourceNode,
} from '../../../packages/contracts/src/api/workspace-overview.ts';
import { validWorkspaceLibraryName, workspaceLibraryNameKey } from '../../../packages/contracts/src/api/workspace-library.ts';
import type { LibraryActor } from './workspace-library.ts';
import { injectOverviewReviewBridge, overviewAssetKey, overviewPreviewData, rewriteOverviewShareAssets, validOverviewAssetKey } from './workspace-overview-share.ts';
import { ReviewArchiveError, type ReviewArchiveReference } from './workspace-overview-review-archive.ts';
import { buildOverviewReviewManuscript } from './workspace-overview-review-manuscript.ts';

const require = createRequire(import.meta.url);
const { createKnex } = require('./knex.js');
const blobs = require('./blob-store.js');
const KIND = 'workspace_overview';
const isId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(value);
type OverviewActor = LibraryActor & { canEdit: boolean };
interface TaskRow { project_id: string; resource_id: string; display_name: string | null; folder_id: string | null; owner_member_id: string }
interface Version { resource_id: string; version: number; manifest_digest: string; created_at: Date }
interface Entry { path: string; digest: string; size: number }
interface Saved { revision: number; folderSequence: number; items: WorkspaceOverviewItem[]; requestId?: string; requestDigest?: string; reviewBinding?: WorkspaceOverviewReviewBindingWrite }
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
    const key = workspaceLibraryNameKey(name);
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
    if (await row().first('id')) {
      await row().update({ metadata, updated_at: new Date() });
    } else {
      await db('resources').insert({ id, workspace_id: workspaceId, kind: KIND, owner_member_id: actor.workspace_member_id, metadata });
    }
  }
  return { load, save };
}

function overviewCatalog(db: Knex, workspaceId: string) {
  const tasks = db('team_projects as t').join('resources as r', function () {
    this.on('r.id', '=', 't.resource_id').andOn('r.workspace_id', '=', 't.workspace_id');
  }).where({ 't.workspace_id': workspaceId, 'r.kind': 'project' }).whereNull('r.deleted_at')
    .select<TaskRow[]>('t.project_id', 't.resource_id', 't.display_name', 't.folder_id', 'r.owner_member_id');
  const versions = (resourceId: string) => db<Version>('resource_versions').where({ resource_id: resourceId });
  const manifests = new Map<string, Promise<{ files: Entry[]; preparedHtml: Map<string, Entry>; moves: WorkspaceOverviewFileMove[] }>>();
  function manifestFor(version: Version) {
    const digest = version.manifest_digest;
    if (!/^[a-f0-9]{64}$/.test(digest)) fail(503, 'SOURCE_UNAVAILABLE');
    let manifest = manifests.get(digest);
    if (!manifest) {
      manifest = blobs.readBlob(digest).then((bytes: Buffer) => {
        const payload = JSON.parse(bytes.toString('utf8'));
        if (!Array.isArray(payload.entries)) fail(503, 'SOURCE_UNAVAILABLE');
        const entries = (payload.entries as Entry[]).filter(entry => entry && typeof entry.path === 'string' && /^[a-f0-9]{64}$/.test(entry.digest));
        const files = entries.filter(entry => validOverviewPath(entry.path));
        const preparedHtml = new Map(entries.filter(entry => entry.path.startsWith(workspaceOverviewPreparedHtmlPath('')))
          .map(entry => [entry.path, entry]));
        const moves = Array.isArray(payload.overviewFileMoves)
          ? (payload.overviewFileMoves as WorkspaceOverviewFileMove[]).filter(move => move && isId(move.id)
            && validOverviewPath(move.from) && (move.to === null || validOverviewPath(move.to))) : [];
        return { files, preparedHtml, moves };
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
    return { file, files: previous.files, updated, updatedAt,
      preparedHtml: previous.preparedHtml.get(workspaceOverviewPreparedHtmlPath(file.path)) };
  }
  async function reviewEntries(version: Version) {
    const { files, preparedHtml } = await manifestFor(version);
    return files.map(file => preparedHtml.has(workspaceOverviewPreparedHtmlPath(file.path))
      ? { ...preparedHtml.get(workspaceOverviewPreparedHtmlPath(file.path))!, path: file.path } : file);
  }
  return { tasks, head, entries, reviewEntries, resolve };
}

function describeSource(task: TaskRow, id: string, file: Entry, updatedAt: number, updated: boolean): WorkspaceOverviewSource {
  return { id, taskId: task.project_id, conversation: task.display_name ?? task.project_id,
    name: posix.basename(file.path), path: file.path, updatedAt, updated, ...describeFile(file.path) };
}

async function sourcesFor(db: Knex, workspaceId: string, items: WorkspaceOverviewItem[]) {
  const catalog = overviewCatalog(db, workspaceId);
  const refs = [...new Set(items.flatMap(item => item.kind === 'reference' ? [item.sourceId] : []))];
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
  return sources.filter(source => source !== undefined);
}

async function responseFor(db: Knex, workspaceId: string, actor: OverviewActor, saved: Saved): Promise<WorkspaceOverviewResponse> {
  return { revision: saved.revision, folderSequence: saved.folderSequence, items: saved.items,
    role: actor.role as WorkspaceOverviewResponse['role'], canEdit: actor.canEdit,
    sources: await sourcesFor(db, workspaceId, saved.items) };
}

async function resolveReference(db: Knex, workspaceId: string, itemId: string) {
  const { items } = await overviewStore(db, workspaceId).load();
  const item = items.find(item => item.id === itemId);
  if (item?.kind !== 'reference') fail(404, 'NOT_FOUND');
  const binding = decodeSource(item.sourceId);
  if (!binding) fail(404, 'NOT_FOUND');
  const catalog = overviewCatalog(db, workspaceId);
  const task = (await catalog.tasks.where('t.resource_id', binding.resourceId))[0];
  const head = task && await catalog.head(task);
  const result = head && await catalog.resolve(task!, binding, head);
  if (!head || !result) fail(404, 'NOT_FOUND');
  return { ...result, task: task!, sourceId: item.sourceId, manifest: head.manifest_digest };
}

async function serveReferenceFile(ctx: Context, file: Entry, primary: boolean, keyFor?: (path: string) => string, files: Entry[] = [], preparedHtml?: Entry) {
  const info = describeFile(file.path);
  const filename = posix.basename(file.path);
  const extension = posix.extname(filename).toLowerCase();
  ctx.set('X-Content-Type-Options', 'nosniff');
  if (keyFor && info.preview === 'html') {
    // Standalone bundles embed modules as data URLs. Vue's runtime compiler
    // also needs evaluation, which remains confined to the opaque sandbox.
    const embeddedRuntime = preparedHtml ? " data: blob: 'unsafe-eval'" : '';
    ctx.set('Content-Security-Policy',
      `sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline' https:${embeddedRuntime}; style-src 'self' 'unsafe-inline' https:; img-src 'self' https: data: blob:; media-src 'self' https: data: blob:; font-src 'self' https: data:; frame-src 'self'; base-uri 'none'; form-action 'none'`);
  } else {
    ctx.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; font-src 'self' data:; base-uri 'none'; form-action 'none'");
  }
  if (info.preview === 'text' && primary) {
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
  if (primary && info.preview === 'unsupported') fail(415, 'PREVIEW_UNAVAILABLE');
  const rewritable = info.preview === 'html' ? 'html' : extension === '.css' ? 'css'
    : ['.js', '.mjs', '.cjs'].includes(extension) ? 'js' : undefined;
  if (keyFor && rewritable) {
    const bytes = await blobs.readBlob(preparedHtml?.digest ?? file.digest);
    ctx.type = { html: 'text/html', css: 'text/css', js: 'text/javascript' }[rewritable];
    const source = bytes.toString('utf8');
    if (primary && rewritable === 'html' && !preparedHtml && source.includes('.od-resources/')) {
      ctx.body = '<!doctype html><meta charset="utf-8"><p>此成果物的运行依赖尚未随预览发布，请联系会话创建者重新同步。</p>';
      return;
    }
    const content = preparedHtml ? source : rewriteOverviewShareAssets(source, file.path, rewritable, files, keyFor);
    ctx.body = primary && rewritable === 'html' ? injectOverviewReviewBridge(content) : content;
    return;
  }
  // The authenticated shell reads HTML as source and mounts it in an opaque iframe.
  ctx.type = info.preview === 'html' ? 'text/plain' : posix.extname(filename);
  const blobPath = blobs.blobPath(file.digest) as string;
  await accessFile(blobPath);
  ctx.body = createReadStream(blobPath);
}

interface OverviewShareRow { id: string; token: string; workspace_id: string }

async function publicWorkspace(db: Knex, workspaceId: string) {
  const workspace = await db('workspaces').where({ workspace_id: workspaceId }).first();
  if (!workspace || workspace.deleted_at || workspace.lifecycle_state === 'deleted') fail(404, 'NOT_FOUND');
  return workspace;
}

function publicShareRead(handler: () => Promise<void>, ctx: Context) {
  ctx.set('Cache-Control', 'no-store');
  ctx.set('Referrer-Policy', 'no-referrer');
  return handler().catch(error => {
    const missing = error.code === 'ENOENT';
    ctx.status = error instanceof OverviewError ? error.status : missing ? 404 : 503;
    ctx.body = { error: error instanceof OverviewError ? error.message : missing ? 'NOT_FOUND' : 'SHARE_UNAVAILABLE' };
    if (ctx.status === 503) ctx.logger.warn('[workspace-overview] public share read failed', error);
  });
}

export async function resolveWorkspaceOverviewReview(db: Knex, link: OverviewShareRow, referenceId: unknown) {
  if (!isId(referenceId)) fail(404, 'NOT_FOUND');
  await publicWorkspace(db, link.workspace_id);
  const { task, file } = await resolveReference(db, link.workspace_id, referenceId);
  if (describeFile(file.path).preview !== 'html') fail(404, 'NOT_FOUND');
  return { projectId: task.project_id, ownerMemberId: task.owner_member_id, filePath: file.path };
}

export function viewWorkspaceOverviewShare(ctx: Context, db: Knex, link: OverviewShareRow,
  render: (data: ReturnType<typeof overviewPreviewData>) => Promise<string>,
) {
  return publicShareRead(async () => {
    const { workspace_name: name } = await publicWorkspace(db, link.workspace_id);
    const { items } = await overviewStore(db, link.workspace_id).load();
    const sources = await sourcesFor(db, link.workspace_id, items);
    const base = ctx.path.endsWith('/') ? './' : `./${encodeURIComponent(link.token)}/`;
    ctx.set('Content-Security-Policy', `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; frame-src 'self'; connect-src 'self' ${SHARE_REVIEW_LOOPBACK}; base-uri 'none'; form-action 'none'`);
    ctx.set('X-Content-Type-Options', 'nosniff');
    ctx.type = 'text/html';
    ctx.body = await render(overviewPreviewData(name, base, items, sources));
  }, ctx);
}

export function serveWorkspaceOverviewShareFile(ctx: Context, db: Knex) {
  return publicShareRead(async () => {
    const { token, itemId, asset } = ctx.params;
    if (!isId(itemId) || !validOverviewPath(asset)) fail(404, 'NOT_FOUND');
    const link = await db('share_links').where({ token, project_id: null }).first();
    if (!link) fail(404, 'NOT_FOUND');
    await publicWorkspace(db, link.workspace_id);
    const reference = await resolveReference(db, link.workspace_id, itemId);
    const keyFor = (path: string) => overviewAssetKey(link.id, itemId, reference.sourceId, reference.manifest, path);
    const primary = asset === reference.file.path;
    const file = primary ? reference.file : reference.files.find(entry => entry.path === asset);
    if (!file || (!primary && (describeFile(reference.file.path).preview !== 'html'
      || !validOverviewAssetKey(ctx.query.asset_key, keyFor(asset))))) fail(404, 'NOT_FOUND');
    ctx.set('Access-Control-Allow-Origin', '*');
    await serveReferenceFile(ctx, file, primary, keyFor, reference.files,
      primary && describeFile(file.path).preview === 'html' ? reference.preparedHtml : undefined);
  }, ctx);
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
  app.router.get(`${prefix}/review-binding`, access('workspaceOverview', 'manage'), handle(async (ctx, db, workspaceId) => {
    const { reviewBinding } = await overviewStore(db, workspaceId).load();
    ctx.body = { uedroReviewId: reviewBinding?.uedroReviewId ?? null } satisfies WorkspaceOverviewReviewBinding;
  }));
  app.router.put(`${prefix}/review-binding`, access('workspaceOverview', 'manage'), handle(async (ctx, db, workspaceId, actor) => {
    const { uedroReviewId, submittedAt } = ctx.request.body ?? {};
    if (!isId(uedroReviewId) || !Number.isSafeInteger(submittedAt) || submittedAt <= 0) fail(400, 'INVALID_REQUEST');
    await db.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`workspace-overview:${workspaceId}`]);
      const store = overviewStore(trx, workspaceId);
      const prior = await store.load();
      if (prior.reviewBinding && prior.reviewBinding.submittedAt >= submittedAt) return;
      await store.save({ ...prior, reviewBinding: { uedroReviewId, submittedAt } }, actor);
    });
    ctx.status = 204;
  }));
  app.router.get(`${prefix}/review-archive`, access('workspaceOverview', 'manage'), handle(async (ctx, db, workspaceId) => {
    if (ctx.query?.access === '1') {
      ctx.status = 204;
      return;
    }
    const reviewType = ctx.query?.reviewType ?? '12';
    const referenceId = ctx.query?.referenceId;
    if (!isWorkspaceOverviewReviewType(reviewType)
      || (referenceId !== undefined && (!overviewReviewUsesSingleFile(reviewType) || !isId(referenceId)))) {
      fail(400, 'INVALID_REQUEST');
    }
    const snapshot = await db.transaction(async trx => {
      const { revision, items } = await overviewStore(trx, workspaceId).load();
      const catalog = overviewCatalog(trx, workspaceId);
      const tasks = await catalog.tasks;
      const heads = new Map(await Promise.all(tasks.map(async task => [task.resource_id, await catalog.head(task)] as const)));
      const references: ReviewArchiveReference[] = [];
      for (const item of items) {
        if (item.kind !== 'reference') continue;
        const binding = decodeSource(item.sourceId)!;
        const task = tasks.find(row => row.resource_id === binding.resourceId);
        const version = heads.get(binding.resourceId);
        const result = task && version && await catalog.resolve(task, binding, version).catch(() => undefined);
        if (!result && (!referenceId || item.id === referenceId) && overviewReviewMatchesFile(reviewType, binding.path)) {
          fail(409, `缺少评审文件：${task?.project_id ?? binding.resourceId}/${binding.path}`);
        }
        if (task && result) {
          references.push({ itemId: item.id, taskId: task.project_id, path: result.file.path });
        }
      }
      return { revision, items, references, tasks: await Promise.all(tasks.flatMap(task => {
        const head = heads.get(task.resource_id);
        return head && isId(task.project_id) ? [(async () => ({
          taskId: task.project_id, version: head.version, manifest: head.manifest_digest,
          files: await catalog.reviewEntries(head).catch(() => []),
        }))()] : [];
      })) };
    }, { isolationLevel: 'repeatable read', readOnly: true });
    try {
      const file = await buildOverviewReviewManuscript({ workspaceId, ...snapshot, readBlob: blobs.readBlob }, reviewType, referenceId);
      ctx.body = file.bytes;
      ctx.type = file.contentType;
      ctx.set('x-od-review-type', reviewType);
      ctx.set('x-od-review-filename', file.filename);
    } catch (error) {
      if (error instanceof ReviewArchiveError) fail(422, error.message);
      throw error;
    }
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
      const next = { ...prior, revision: prior.revision + 1, folderSequence, items: nodes, requestId, requestDigest };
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
    const result = await resolveReference(db, workspaceId, ctx.params.itemId);
    const asset = ctx.params.asset;
    const file = validOverviewPath(asset) && (asset === result.file.path ? result.file
      : describeFile(result.file.path).preview === 'html' ? result.files.find(entry => entry.path === asset) : undefined);
    if (!file) fail(404, 'NOT_FOUND');
    await serveReferenceFile(ctx, file, asset === result.file.path);
  }));
}
