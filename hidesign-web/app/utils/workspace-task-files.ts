import type { Knex } from 'knex';
import { validOverviewPath, workspaceOverviewPreparedHtmlPath, type WorkspaceOverviewFileMove } from '../../../packages/contracts/src/api/workspace-overview.ts';

export interface TaskRow { project_id: string; resource_id: string; display_name: string | null; folder_id: string | null; owner_member_id: string; cover_digest: string | null }
interface Version { resource_id: string; version: number; manifest_digest: string; created_at: Date }
export interface Entry { path: string; digest: string; size: number }
export interface WorkspaceTaskFileBinding { resourceId: string; version: number; path: string }
export interface ResolvedWorkspaceTaskFile {
  file: Entry;
  files: Entry[];
  updated: boolean;
  updatedAt: number;
  preparedHtml?: Entry;
}
const isId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(value);
export class WorkspaceTaskFileUnavailableError extends Error {
  constructor() { super('SOURCE_UNAVAILABLE'); }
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

export function workspaceTaskFileCatalog(db: Knex, workspaceId: string, readBlob: (digest: string) => Promise<Buffer>) {
  const tasks = db('team_projects as t').join('resources as r', function () {
    this.on('r.id', '=', 't.resource_id').andOn('r.workspace_id', '=', 't.workspace_id');
  }).where({ 't.workspace_id': workspaceId, 'r.kind': 'project' }).whereNull('r.deleted_at')
    .select<TaskRow[]>('t.project_id', 't.resource_id', 't.display_name', 't.folder_id', 'r.owner_member_id', 't.cover_digest');
  const versions = (resourceId: string) => db<Version>('resource_versions').where({ resource_id: resourceId });
  const manifests = new Map<string, Promise<{ files: Entry[]; preparedHtml: Map<string, Entry>; moves: WorkspaceOverviewFileMove[] }>>();
  function manifestFor(version: Version) {
    const digest = version.manifest_digest;
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new WorkspaceTaskFileUnavailableError();
    let manifest = manifests.get(digest);
    if (!manifest) {
      manifest = readBlob(digest).then((bytes: Buffer) => {
        const payload = JSON.parse(bytes.toString('utf8'));
        if (!Array.isArray(payload.entries)) throw new WorkspaceTaskFileUnavailableError();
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

  async function resolve(task: TaskRow, binding: WorkspaceTaskFileBinding, latest: Version): Promise<ResolvedWorkspaceTaskFile | undefined> {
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
