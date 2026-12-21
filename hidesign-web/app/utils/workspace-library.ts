import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import type { Knex } from 'knex';
import type { Application, Context } from 'egg';
import { extractWorkspaceLibraryText, workspaceLibraryCanIndex } from './workspace-library-text.ts';
import { WorkspaceTaskFileUnavailableError, workspaceTaskFileCatalog, type ResolvedWorkspaceTaskFile, type TaskRow, type WorkspaceTaskFileBinding } from './workspace-task-files.ts';
import { validOverviewPath } from '../../../packages/contracts/src/api/workspace-overview.ts';
import {
  WORKSPACE_LIBRARY_MAX_BYTES, WORKSPACE_LIBRARY_NAME_MAX_LENGTH, WORKSPACE_LIBRARY_REVISION_MAX_CHARS, formatWorkspaceLibraryRevisionTime, validWorkspaceLibraryName, workspaceLibraryFilenameParts, workspaceLibraryKind, workspaceLibraryRenameName,
  type WorkspaceLibraryBatchResponse, type WorkspaceLibraryMaterial, type WorkspaceLibraryOperation,
  type WorkspaceLibraryErrorCode, type WorkspaceLibraryRevisionResponse, type WorkspaceLibraryTaskFile,
} from '../../../packages/contracts/src/api/workspace-library.ts';

const require = createRequire(import.meta.url);
const { createKnex } = require('./knex.js');
const { getSharedSpaceTeamId } = require('./ids.js');
const blobStore = require('./blob-store.js');
export const WORKSPACE_LIBRARY_RESOURCE_KIND = 'workspace_library';
export interface LibraryActor { workspace_member_id: string; role: string; username: string; displayname?: string }
interface StoredMaterial extends Omit<WorkspaceLibraryMaterial, 'permissions' | 'taskFile'> {
  text?: string;
  taskFile?: WorkspaceLibraryTaskFile & WorkspaceTaskFileBinding;
}
interface ResourceRow { id: string; metadata: StoredMaterial | string }
export interface LibraryUpload { bytes: Buffer; mime: string }
export class WorkspaceLibraryError extends Error {
  code: WorkspaceLibraryErrorCode;
  status: number;
  constructor(code: WorkspaceLibraryErrorCode, status = 400) { super(code); this.code = code; this.status = status; }
}
function issue(code: WorkspaceLibraryErrorCode, status = 400): never { throw new WorkspaceLibraryError(code, status); }
const metadata = (row: ResourceRow): StoredMaterial => typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata;
const writable = (actor: LibraryActor) => ['owner', 'admin', 'member'].includes(actor.role);
function referenceName(name: string, conversation: string, siblings: StoredMaterial[]) {
  const taken = new Set(siblings.map(item => item.name.toLocaleLowerCase()));
  if (!taken.has(name.toLocaleLowerCase())) return name;
  const parts = workspaceLibraryFilenameParts({ name, kind: workspaceLibraryKind(name) });
  // Leave room for the origin label even if the original suffix is unusually long.
  const extension = parts.extension.length < WORKSPACE_LIBRARY_NAME_MAX_LENGTH / 2 ? parts.extension : '';
  const stem = extension ? parts.baseName : name;
  for (let index = 1; ; index++) {
    const sequence = index === 1 ? '' : ` ${index}`;
    const available = WORKSPACE_LIBRARY_NAME_MAX_LENGTH - extension.length - sequence.length - 2;
    const label = conversation.slice(0, Math.max(Math.floor(available / 2), available - stem.length));
    const candidate = `${stem.slice(0, available - label.length)}（${label}${sequence}）${extension}`;
    if (!taken.has(candidate.toLocaleLowerCase())) return candidate;
  }
}
const revisionHeader = '# 修改记录\n\n| 时间 | 人员 | 具体事项 |\n| --- | --- | --- |\n';
const revisionId = (workspaceId: string) => `wl-log-${createHash('sha256').update(workspaceId).digest('hex')}`;
const revisionCell = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\|/g, '&#124;').replace(/\r\n?|\n/g, '<br>');
const revisionDisplayText = (text: string) => text.replace(/^\| (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) \|/gm, (_row, time: string) => `| ${formatWorkspaceLibraryRevisionTime(time)} |`);
function permissions(item: StoredMaterial, actor: LibraryActor) {
  const edit = writable(actor) && !item.pinned && (item.ownerId === actor.workspace_member_id || ['owner', 'admin'].includes(actor.role));
  return { download: writable(actor), reference: writable(actor), rename: edit, delete: edit, move: writable(actor) && !item.pinned };
}
function publicMaterial(item: StoredMaterial, actor: LibraryActor, query = '', source?: ResolvedWorkspaceTaskFile): WorkspaceLibraryMaterial {
  const { text, taskFile, ...details } = item;
  const allowed = permissions(item, actor);
  return {
    ...details,
    ...(taskFile && { taskFile: { taskId: taskFile.taskId, path: source?.file.path ?? taskFile.path,
      ...(source ? { updatedAt: source.updated ? source.updatedAt : undefined } : { unavailable: true as const }) } }),
    ...(source && { digest: (source.preparedHtml ?? source.file).digest, size: (source.preparedHtml ?? source.file).size }),
    matchesQuery: !query || [item.name, text, item.url].some(value => value?.toLocaleLowerCase().includes(query)),
    permissions: taskFile && !source ? { ...allowed, download: false, reference: false } : allowed,
  };
}
export async function initializeWorkspaceLibrary(k: Knex, workspaceId: string, actor: LibraryActor, now = new Date()) {
  const id = revisionId(workspaceId);
  const text = `${revisionHeader}| ${formatWorkspaceLibraryRevisionTime(now)} | ${revisionCell(actor.displayname || actor.username)} | 创建项目 |\n`;
  const item: StoredMaterial = { id, workspaceId, parentId: null, name: '修改记录.md', kind: 'document', ownerId: actor.workspace_member_id, updatedBy: actor.displayname || actor.username, updatedAt: now.getTime(), size: Buffer.byteLength(text), mime: 'text/markdown', text, pinned: true };
  await k('resources').insert({ id, workspace_id: workspaceId, kind: WORKSPACE_LIBRARY_RESOURCE_KIND, owner_member_id: actor.workspace_member_id, metadata: JSON.stringify(item), created_at: now, updated_at: now }).onConflict('id').ignore();
}

/** Business metadata uses the existing resource table; binary bytes remain in the existing blob store. */
export function createWorkspaceLibraryService(k: Knex, blobs = blobStore) {
  const rows = (db: Knex, workspaceId: string) => db('resources').where({ workspace_id: workspaceId, kind: WORKSPACE_LIBRARY_RESOURCE_KIND }).whereNull('deleted_at');
  async function stored(db: Knex, workspaceId: string): Promise<StoredMaterial[]> { return (await rows(db, workspaceId).select('id', 'metadata')).map(metadata); }
  function sourceCatalog(workspaceId: string, sources: WorkspaceLibraryTaskFile[], db = k) {
    const catalog = workspaceTaskFileCatalog(db, workspaceId, blobs.readBlob);
    const taskIds = [...new Set(sources.map(source => source.taskId))];
    const heads = new Map<string, ReturnType<typeof catalog.head>>();
    let tasks: Promise<TaskRow[]> | undefined;
    async function publishedTask(taskId: string) {
      tasks ??= Promise.resolve(catalog.tasks.whereIn('t.project_id', taskIds));
      const task = (await tasks).find(candidate => candidate.project_id === taskId);
      if (!task) return;
      let published = heads.get(taskId);
      if (!published) { published = catalog.head(task); heads.set(taskId, published); }
      const head = await published;
      if (head) return { task, head };
    }
    return {
      async bind(source: WorkspaceLibraryTaskFile) {
        const entry = await publishedTask(source.taskId);
        if (!entry) return;
        const file = (await catalog.entries(entry.head)).find(file => file.path === source.path);
        if (!file) return;
        const conversation = entry.task.display_name?.replace(/[/\\\x00-\x1f\x7f]/gu, ' ').trim() || entry.task.project_id;
        return { binding: { taskId: source.taskId, path: file.path, resourceId: entry.task.resource_id, version: entry.head.version }, size: file.size, conversation };
      },
      async resolve(source: StoredMaterial['taskFile']) {
        if (!source) return;
        const entry = await publishedTask(source.taskId);
        if (entry?.task.resource_id !== source.resourceId) return;
        try { return await catalog.resolve(entry.task, source, entry.head); }
        catch (error) {
          if (!(error instanceof WorkspaceTaskFileUnavailableError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      },
    };
  }
  async function list(workspaceId: string, actor: LibraryActor, query = '') {
    const items = await stored(k, workspaceId);
    const term = query.trim().toLocaleLowerCase();
    const sources = items.flatMap(item => item.taskFile ? [item.taskFile] : []);
    const catalog = sources.length ? sourceCatalog(workspaceId, sources) : null;
    const resolved = await Promise.all(items.map(item => catalog?.resolve(item.taskFile)));
    const materials: WorkspaceLibraryMaterial[] = [];
    for (const [index, item] of items.entries()) {
      const source = resolved[index];
      const material = publicMaterial(item, actor, term, source);
      if (term && source && !material.matchesQuery && source.file.size <= WORKSPACE_LIBRARY_MAX_BYTES && workspaceLibraryCanIndex(source.file.path)) {
        try {
          const indexed = await extractWorkspaceLibraryText(source.file.path, await blobs.readBlob(source.file.digest));
          material.matchesQuery = Boolean(indexed.text?.toLocaleLowerCase().includes(term));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
      materials.push(material);
    }
    return materials;
  }
  async function content(workspaceId: string, id: string, actor: LibraryActor, download: boolean) {
    const row = await rows(k, workspaceId).where({ id }).first();
    if (!row) issue('NOT_FOUND', 404);
    const item = metadata(row);
    if (download && !permissions(item, actor).download) issue('FORBIDDEN', 403);
    if (item.kind === 'folder') issue('INVALID_REQUEST');
    if (item.taskFile) {
      const source = await sourceCatalog(workspaceId, [item.taskFile]).resolve(item.taskFile);
      if (!source) issue('SOURCE_UNAVAILABLE', 404);
      const bytes = await blobs.readBlob((source.preparedHtml ?? source.file).digest);
      return { item: publicMaterial(item, actor, '', source), bytes };
    }
    const bytes = item.digest ? await blobs.readBlob(item.digest) : Buffer.from(item.pinned ? revisionDisplayText(item.text ?? '') : item.text ?? item.url ?? '');
    return { item: publicMaterial(item, actor), bytes };
  }
  async function batch(workspaceId: string, actor: LibraryActor, operations: WorkspaceLibraryOperation[], files: Map<string, LibraryUpload> = new Map(), query = ''): Promise<WorkspaceLibraryBatchResponse> {
    if (!writable(actor)) issue('FORBIDDEN', 403);
    if (!Array.isArray(operations) || operations.some(operation => !operation || !['create', 'rename', 'move', 'delete'].includes(operation.action))) issue('INVALID_REQUEST');
    const total = [...files.values()].reduce((sum, file) => sum + file.bytes.length, 0)
      + operations.reduce((sum, operation) => sum + (operation.action === 'create' && !operation.fileKey && typeof operation.text === 'string' ? Buffer.byteLength(operation.text) : 0), 0);
    if (total > WORKSPACE_LIBRARY_MAX_BYTES) issue('SIZE_LIMIT', 413);
    const results: WorkspaceLibraryBatchResponse['results'] = [];
    const team = workspaceId !== getSharedSpaceTeamId();
    for (const operation of operations) {
      const id = typeof operation?.id === 'string' ? operation.id : '';
      try {
        if (!/^[a-zA-Z0-9_-]{1,200}$/.test(id)) issue('INVALID_REQUEST');
        const file = operation.action === 'create' && operation.fileKey ? files.get(operation.fileKey) : undefined;
        if (operation.action === 'create' && ((operation.fileKey && !file) || (operation.text !== undefined && typeof operation.text !== 'string'))) issue('INVALID_REQUEST');
        const bytes = file?.bytes ?? Buffer.from(operation.action === 'create' ? operation.text ?? '' : '');
        // Parsing Office/PDF content must not hold the project's database lock.
        const index = operation.action === 'create' && operation.kind === 'file' && validWorkspaceLibraryName(operation.name) ? await extractWorkspaceLibraryText(operation.name, bytes) : {};
        const taskFile = operation.action === 'create' && operation.kind === 'reference' ? operation.taskFile : undefined;
        if (operation.action === 'create' && operation.kind === 'reference') {
          if (!team) issue('FORBIDDEN', 403);
          if (!validTaskFile(taskFile) || operation.text !== undefined || operation.url !== undefined || operation.fileKey !== undefined
            || operation.name !== posix.basename(taskFile.path)) issue('INVALID_REQUEST');
          if (!validWorkspaceLibraryName(operation.name)) issue('INVALID_NAME');
        }
        await k.transaction(async trx => {
          // Serialize sibling-name and tree validation across workers, not only browser tabs.
          await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`workspace-library:${workspaceId}`]);
          const items = await stored(trx, workspaceId);
          const existing = items.find(item => item.id === id);
          const parent = (parentId: string | null) => {
            if (parentId !== null && (typeof parentId !== 'string' || !items.some(item => item.id === parentId && item.kind === 'folder'))) issue('INVALID_PARENT');
          };
          const name = (value: string, parentId: string | null, exceptId?: string) => {
            if (!validWorkspaceLibraryName(value)) issue('INVALID_NAME');
            if (items.some(item => item.id !== exceptId && item.parentId === parentId && item.name.toLocaleLowerCase() === value.trim().toLocaleLowerCase())) issue('DUPLICATE_NAME', 409);
          };
          let item: StoredMaterial;
          if (operation.action === 'create') {
            if (!['folder', 'file', 'link', 'reference'].includes(operation.kind)) issue('INVALID_REQUEST');
            parent(operation.parentId);
            if (!taskFile) name(operation.name, operation.parentId, existing?.id);
            let url: string | undefined;
            if (operation.kind === 'link') {
              try { const parsed = new URL(operation.url ?? ''); if (!['http:', 'https:'].includes(parsed.protocol)) issue('INVALID_URL'); url = parsed.href; }
              catch { issue('INVALID_URL'); }
            }
            const digest = operation.kind === 'file' ? createHash('sha256').update(bytes).digest('hex') : undefined;
            if (existing) {
              if (existing.pinned) issue('FORBIDDEN', 403);
              if (existing.ownerId !== actor.workspace_member_id || (!taskFile && existing.name !== operation.name.trim()) || existing.parentId !== operation.parentId || existing.digest !== digest || existing.url !== url
                || existing.taskFile?.taskId !== taskFile?.taskId || existing.taskFile?.path !== taskFile?.path) issue('DUPLICATE_NAME', 409);
              return; // Retry of the same successful create never overwrites content.
            }
            const catalog = taskFile ? sourceCatalog(workspaceId, [taskFile], trx) : undefined;
            const source = taskFile && await catalog?.bind(taskFile);
            if (taskFile && !source) issue('SOURCE_UNAVAILABLE', 409);
            if (await trx('resources').where({ id }).first()) issue('DUPLICATE_NAME', 409);
            let displayName = operation.name.trim();
            if (source && catalog) {
              const siblings = items.filter(item => item.parentId === operation.parentId);
              const references = siblings.filter(item => item.taskFile?.resourceId === source.binding.resourceId && item.taskFile.taskId === source.binding.taskId);
              const resolved = await Promise.all(references.map(item => catalog.resolve(item.taskFile)));
              if (resolved.some(entry => entry?.file.path === source.binding.path)) issue('DUPLICATE_SOURCE', 409);
              displayName = referenceName(displayName, source.conversation, siblings);
            }
            item = { id, workspaceId, parentId: operation.parentId, name: displayName, kind: operation.kind === 'folder' ? 'folder' : operation.kind === 'link' ? 'website' : workspaceLibraryKind(operation.name), ownerId: actor.workspace_member_id, updatedBy: actor.displayname || actor.username, updatedAt: Date.now(), size: source?.size ?? (operation.kind === 'file' ? bytes.length : 0), mime: source ? undefined : file?.mime || 'text/plain', digest, url, taskFile: source?.binding, ...index };
            if (digest) {
              await blobs.writeBlob(digest, bytes);
              await trx('blobs').insert({ digest, size: bytes.length, storage_path: `blob/${digest}` }).onConflict('digest').ignore();
              await trx('workspace_blob_refs').insert({ workspace_id: workspaceId, digest }).onConflict().ignore();
            }
            await trx('resources').insert({ id, workspace_id: workspaceId, kind: WORKSPACE_LIBRARY_RESOURCE_KIND, owner_member_id: actor.workspace_member_id, metadata: JSON.stringify(item) });
          } else {
            if (!existing) issue('NOT_FOUND', 404);
            const allowed = permissions(existing, actor);
            item = { ...existing, updatedBy: actor.displayname || actor.username, updatedAt: Date.now() };
            if (operation.action === 'rename') {
              if (!allowed.rename) issue('FORBIDDEN', 403);
              if (!validWorkspaceLibraryName(operation.name)) issue('INVALID_NAME');
              const nextName = workspaceLibraryRenameName(item, operation.name);
              name(nextName, item.parentId, id);
              item.name = nextName;
              if (item.kind !== 'folder' && !item.url) item.kind = workspaceLibraryKind(item.name);
            } else if (operation.action === 'move') {
              if (!allowed.move) issue('FORBIDDEN', 403);
              parent(operation.parentId);
              const visited = new Set([id]);
              let current = operation.parentId;
              while (current) { if (visited.has(current)) issue('INVALID_MOVE'); visited.add(current); current = items.find(candidate => candidate.id === current)?.parentId ?? null; }
              name(item.name, operation.parentId, id);
              item.parentId = operation.parentId;
            } else if (operation.action === 'delete') {
              const deleted = new Set([id]);
              for (const itemId of deleted) for (const child of items) if (child.parentId === itemId) deleted.add(child.id);
              if (items.some(child => deleted.has(child.id) && !permissions(child, actor).delete)) issue('FORBIDDEN', 403);
              await rows(trx, workspaceId).whereIn('id', [...deleted]).del();
              return;
            } else issue('INVALID_REQUEST');
            await rows(trx, workspaceId).where({ id }).update({ metadata: JSON.stringify(item), updated_at: new Date(item.updatedAt) });
          }
        });
        results.push({ id, ok: true });
      } catch (error) { results.push({ id, ok: false, error: error instanceof WorkspaceLibraryError ? error.code : 'UNAVAILABLE' }); }
    }
    return { results, items: await list(workspaceId, actor, query) };
  }
  async function appendRevision(workspaceId: string, actor: LibraryActor, content: unknown, taskId?: unknown): Promise<WorkspaceLibraryRevisionResponse> {
    if (!writable(actor)) issue('FORBIDDEN', 403);
    if (typeof content !== 'string' || !content.trim()) issue('INVALID_REQUEST');
    if (content.length > WORKSPACE_LIBRARY_REVISION_MAX_CHARS) issue('SIZE_LIMIT', 413);
    return k.transaction(async trx => {
      await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [`workspace-library:${workspaceId}`]);
      if (taskId !== undefined) {
        if (typeof taskId !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(taskId)) issue('INVALID_REQUEST');
        const { tasks } = workspaceTaskFileCatalog(trx, workspaceId, blobs.readBlob);
        if (!await tasks.where({ 't.project_id': taskId }).first()) issue('FORBIDDEN', 403);
      }
      const items = await stored(trx, workspaceId);
      const existing = items.find(item => item.pinned);
      if (!existing && items.some(item => item.parentId === null && item.name.toLocaleLowerCase() === '修改记录.md')) issue('DUPLICATE_NAME', 409);
      const now = new Date();
      const author = actor.displayname || actor.username;
      const text = `${revisionDisplayText(existing?.text ?? revisionHeader)}| ${formatWorkspaceLibraryRevisionTime(now)} | ${revisionCell(author)} | ${revisionCell(content.trim())} |\n`;
      const item: StoredMaterial = {
        ...existing, id: existing?.id ?? revisionId(workspaceId), workspaceId, parentId: null,
        name: existing?.name ?? '修改记录.md', kind: 'document', ownerId: existing?.ownerId ?? actor.workspace_member_id,
        updatedBy: author, updatedAt: now.getTime(), size: Buffer.byteLength(text), mime: 'text/markdown', indexStatus: 'ready', pinned: true, text,
      };
      if (existing) await rows(trx, workspaceId).where({ id: item.id }).update({ metadata: JSON.stringify(item), updated_at: now });
      else await trx('resources').insert({ id: item.id, workspace_id: workspaceId, kind: WORKSPACE_LIBRARY_RESOURCE_KIND, owner_member_id: item.ownerId, metadata: JSON.stringify(item), created_at: now, updated_at: now });
      return { item: publicMaterial(item, actor) };
    });
  }
  async function preview(workspaceId: string, id: string, actor: LibraryActor) {
    const row = await rows(k, workspaceId).where({ id }).first();
    if (!row) issue('NOT_FOUND', 404);
    const item = metadata(row);
    if (!item.taskFile) return { text: item.text, indexStatus: item.indexStatus };
    const latest = await content(workspaceId, id, actor, false);
    return extractWorkspaceLibraryText(latest.item.taskFile!.path, latest.bytes);
  }
  return { list, batch, content, appendRevision, preview };
}

function validTaskFile(value: WorkspaceLibraryTaskFile | undefined): value is WorkspaceLibraryTaskFile {
  return Boolean(value && typeof value.taskId === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(value.taskId) && validOverviewPath(value.path));
}

export async function readWorkspaceLibraryBatch(ctx: Context) {
  let operations = ctx.request.body?.operations;
  const files = new Map<string, LibraryUpload>();
  if (ctx.is('multipart')) {
    const parts = ctx.multipart({ checkFile: () => {}, limits: { fileSize: WORKSPACE_LIBRARY_MAX_BYTES + 1, files: Infinity, parts: Infinity, fields: Infinity, fieldSize: 16 * 1024 * 1024 } });
    let total = 0;
    for (let part = await parts(); part; part = await parts()) {
      if (Array.isArray(part)) {
        if (part[2] || part[3]) issue('INVALID_REQUEST');
        if (part[0] === 'operations') { try { operations = JSON.parse(part[1]); } catch { issue('INVALID_REQUEST'); } }
        continue;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of part) {
        const bytes = Buffer.from(chunk);
        total += bytes.length;
        if (total > WORKSPACE_LIBRARY_MAX_BYTES) issue('SIZE_LIMIT', 413);
        chunks.push(bytes);
      }
      if (part.truncated || files.has(part.fieldname)) issue('INVALID_REQUEST');
      files.set(part.fieldname, { bytes: Buffer.concat(chunks), mime: part.mimeType || 'application/octet-stream' });
    }
  }
  return { operations: operations as WorkspaceLibraryOperation[], files };
}

/** Egg 2 loads CommonJS routes; Node 24 loads this TypeScript implementation directly. */
export function registerWorkspaceLibraryRoutes(app: Application, access: (domain: string, action: string) => (ctx: Context, next: () => Promise<void>) => Promise<void>) {
  const service = () => createWorkspaceLibraryService(createKnex(app.config.db));
  const prefix = '/hdw/api/workspaces/:workspaceId/library';
  const handle = (fn: (ctx: Context, actor: LibraryActor) => Promise<void>) => async (ctx: Context) => {
    try { await fn(ctx, ctx.state.libraryActor); }
    catch (error) {
      ctx.status = error instanceof WorkspaceLibraryError ? error.status : 503;
      ctx.body = { error: error instanceof WorkspaceLibraryError ? error.code : 'UNAVAILABLE' };
      if (!(error instanceof WorkspaceLibraryError)) ctx.logger.error('[workspace-library] operation failed', error);
    }
  };
  app.router.get(prefix, access('workspaceLibrary', 'list'), handle(async (ctx, actor) => {
    ctx.set('Cache-Control', 'no-store');
    ctx.body = { items: await service().list(ctx.params.workspaceId, actor, String(ctx.query.q || '')) };
  }));
  app.router.post(`${prefix}/batch`, access('workspaceLibrary', 'write'), handle(async (ctx, actor) => {
    const { operations, files } = await readWorkspaceLibraryBatch(ctx);
    ctx.body = await service().batch(ctx.params.workspaceId, actor, operations, files, String(ctx.query.q || ''));
  }));
  app.router.post(`${prefix}/revisions`, access('workspaceLibrary', 'write'), handle(async (ctx, actor) => {
    ctx.body = await service().appendRevision(ctx.params.workspaceId, actor, ctx.request.body?.content, ctx.request.body?.taskId);
  }));
  app.router.get(`${prefix}/:itemId/content`, access('workspaceLibrary', 'preview'), handle(async (ctx, actor) => {
    const download = ctx.query.download === '1';
    const { item, bytes } = await service().content(ctx.params.workspaceId, ctx.params.itemId, actor, download);
    ctx.set('Cache-Control', 'no-store');
    ctx.set('X-Content-Type-Options', 'nosniff');
    ctx.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:");
    if (item.taskFile) ctx.type = posix.extname(item.taskFile.path).toLowerCase() || 'application/octet-stream';
    else ctx.set('Content-Type', item.mime || 'application/octet-stream');
    ctx.set('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(item.name)}`);
    ctx.body = bytes;
  }));
  app.router.get(`${prefix}/:itemId/reference`, access('workspaceLibrary', 'preview'), handle(async (ctx, actor) => {
    const { item, bytes } = await service().content(ctx.params.workspaceId, ctx.params.itemId, actor, true);
    ctx.set('Cache-Control', 'no-store');
    ctx.body = { item, contentBase64: bytes.toString('base64') };
  }));
  app.router.get(`${prefix}/:itemId/preview`, access('workspaceLibrary', 'preview'), handle(async (ctx, actor) => {
    const item = await service().preview(ctx.params.workspaceId, ctx.params.itemId, actor);
    if (item.text === undefined) { ctx.status = 415; ctx.body = { error: 'PREVIEW_UNAVAILABLE', indexStatus: item.indexStatus }; return; }
    ctx.set('Cache-Control', 'no-store');
    ctx.body = { text: item.text };
  }));
}
