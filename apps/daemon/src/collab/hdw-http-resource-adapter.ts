import type { ProjectMetadata } from '@open-design/contracts';
// hdw HTTP transport for the publish/pull machinery. Instead of shelling out
// to `vela resource push/pull/head/remove`, this adapter talks directly to
// the hdw REST API through the HdwCloudClient. It implements the same
// ResourcePublishAdapter interface so the CollabPublishScheduler can use it
// as a drop-in replacement.
//
// The publish flow is a two-phase content-addressed protocol:
//   1. Scan the project dir, compute file digests, build a manifest.
//   2. PUT the manifest to hdw. hdw checks which blobs it already has and
//      returns either a committed version (all blobs present) or a list of
//      missing digests.
//   3. Upload each missing blob, then re-PUT the manifest. hdw now has all
//      blobs and creates the version + advances the published ref.
//
// The pull flow:
//   1. POST materialize → hdw returns the manifest + list of blob digests.
//   2. Download each blob.
//   3. Write files to the local pull directory based on the manifest.

import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, mkdirSync, renameSync } from 'node:fs';
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import type { HdwCloudClient, HdwManifest, HdwManifestEntry } from '../integrations/hdw-cloud.js';
import type { PrepareProjectPublicationFiles, PublishedResourceVersion, ResourcePublishAdapter } from './publish-scheduler.js';
import type { ResourceHubPrincipal } from './resource-principal.js';
import { projectResourceIdFor } from '../integrations/vela-team-projects.js';
import { IGNORED_PROJECT_DIR_NAMES } from '../project-ignored-dirs.js';
import {
  isConfirmedVueProjectMetadata,
  isVueArtifactCheckComplete,
} from '../projects/vue-artifact.js';
import { isVueArtifactInspectionRequired } from './project-share-dir.js';
import { isAllowedTransferPath } from './vue-project-transfer.js';
import type { TeamResourceVersionStore } from './team-resource-version-store.js';
import { ConcurrencyGate } from './concurrency-gate.js';

const PUBLISHED_REF = 'published';
const PROJECT_KIND = 'project';

// Same exclusion list as the vela CLI adapter — secret-bearing entries and
// generated/installed trees must never leave the author's machine.
const EXCLUDED_ENTRIES = new Set([
  '.file-versions',
  '.live-artifacts',
  '.od-skills',
  '.od-resources',
  '.od-process',
  '.od-frames',
  '.git',
  'node_modules',
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  '.aws',
  '.ssh',
  '.azure',
  '.docker',
  '.gnupg',
  '.kube',
  '.pulumi',
  '.terraform',
  '.git-credentials',
  '.netrc',
  '.pypirc',
  'terraform.tfstate',
  'terraform.tfstate.backup',
]);

const EXCLUDED_PREFIXES = ['.env'];

function shouldSkipEntry(name: string, isDirectory: boolean): boolean {
  if (EXCLUDED_ENTRIES.has(name)) return true;
  for (const prefix of EXCLUDED_PREFIXES) {
    if (prefix.endsWith('/') && isDirectory && name === prefix.slice(0, -1)) return true;
    if (!prefix.endsWith('/') && name.startsWith(prefix)) return true;
  }
  return false;
}

async function collectManifestEntries(
  dir: string,
  relDir = '',
  out: HdwManifestEntry[] = [],
  prepared = false,
): Promise<HdwManifestEntry[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return out;
    throw err;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') && !prepared) continue;
    if (entry.name.endsWith('.artifact.json')) continue;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (shouldSkipEntry(entry.name, true)) continue;
      // Also check against IGNORED_PROJECT_DIR_NAMES for directory-only matching
      if (!prepared && IGNORED_PROJECT_DIR_NAMES.has(entry.name)) continue;
      await collectManifestEntries(full, rel, out, prepared);
      continue;
    }
    if (!entry.isFile()) continue;
    if (shouldSkipEntry(entry.name, false)) continue;
    try {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(full)) hash.update(chunk);
      const digest = hash.digest('hex');
      const st = await stat(full);
      out.push({ path: rel, digest, size: st.size, mode: st.mode & 0o777 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw err;
    }
  }
  return out;
}

const OWNER_CONTENT = 'owner-project-content';

type OwnerContent = PublishedResourceVersion & {
  files: Record<string, string>;
};

function contentDigests(entries: HdwManifestEntry[]): Record<string, string> {
  return Object.fromEntries(entries.map(entry => [entry.path, entry.digest]));
}

function sameContent(left: Record<string, string>, right: Record<string, string>): boolean {
  return Object.keys(left).length === Object.keys(right).length
    && Object.entries(left).every(([path, digest]) => Object.hasOwn(right, path) && right[path] === digest);
}

function canTransferOwnerFile(path: string, metadata: unknown): boolean {
  return !path.includes('\\') && isAllowedTransferPath(path, metadata)
    && !path.endsWith('.artifact.json')
    && path.split('/').every(part => !part.startsWith('.') && !shouldSkipEntry(part, false));
}

/** Check every existing component before creating any destination directories. */
function assertRegularOwnerDestination(root: string, relative: string): void {
  const components = relative.split('/');
  let target = root;
  for (const [index, component] of components.entries()) {
    target = join(target, component);
    const entry = lstatSync(target, { throwIfNoEntry: false });
    if (!entry) return;
    if (index === components.length - 1 ? !entry.isFile() : !entry.isDirectory()) {
      throw new Error('owner content destination contains an unsupported entry');
    }
  }
}

export interface HdwHttpResourceAdapterOptions {
  /** The project's source directory to publish (managed-project root). */
  resolveProjectDir: (projectId: string) => string | Promise<string>;
  prepareProjectFiles?: PrepareProjectPublicationFiles;
  /** Where a member materializes pulled content. Defaults to the project dir. */
  resolvePullDir?: (
    projectId: string,
    metadata?: Record<string, unknown> | null,
  ) => string | Promise<string>;
  /** Resource-index metadata for team project discovery/cards. */
  describeProject?: (
    projectId: string,
  ) => Record<string, unknown> | null | Promise<Record<string, unknown> | null>;
  /** (projectId, principal) -> hub resourceId. */
  resourceIdFor?: (projectId: string, principal?: ResourceHubPrincipal | null) => string | Promise<string>;
  /** Require an existing resource when publishing a replacement package. */
  updateOnly?: boolean;
  /** Hub resource kind. */
  kind?: string;
  /** Whether the caller currently has a team identity. */
  hasTeamIdentity: (
    principal?: ResourceHubPrincipal | null,
  ) => boolean | Promise<boolean>;
  /** The hdw cloud client. */
  client: HdwCloudClient;
  ownerContentVersions?: TeamResourceVersionStore;
}

export function createHdwHttpResourceAdapter(
  options: HdwHttpResourceAdapterOptions,
): ResourcePublishAdapter {
  const resolvePullDir = options.resolvePullDir ?? options.resolveProjectDir;
  const resourceIdFor = options.resourceIdFor ?? projectResourceIdFor;
  const kind = options.kind ?? PROJECT_KIND;

  async function resolveResourceId(projectId: string, principal?: ResourceHubPrincipal | null) {
    if (kind === PROJECT_KIND && !options.resourceIdFor && principal) {
      const record = await options.client.getTeamProject(principal.teamId, projectId);
      if (record) return record.resourceId;
    }
    return resourceIdFor(projectId, principal);
  }

  const ownerVersions = options.ownerContentVersions;
  const ownerContentKey = (projectId: string, resourceId: string, principal: ResourceHubPrincipal) =>
    JSON.stringify([projectId, resourceId, principal.memberId]);

  function readOwnerContent(workspaceId: string, key: string): OwnerContent | null {
    const stored = ownerVersions?.get(workspaceId, OWNER_CONTENT, key);
    return stored ? JSON.parse(stored) as OwnerContent : null;
  }

  async function recordOwnerContent(
    workspaceId: string,
    key: string,
    result: PublishedResourceVersion,
    files: Record<string, string>,
  ): Promise<void> {
    await ownerVersions?.set(workspaceId, OWNER_CONTENT, key, JSON.stringify({ ...result, files }));
  }

  async function gated<T>(
    principal: ResourceHubPrincipal | null | undefined,
    fn: () => Promise<T>,
    fallback: T,
  ): Promise<T> {
    return (await options.hasTeamIdentity(principal)) ? fn() : fallback;
  }

  return {
   async publish({ projectId, principal, reason, resourceScope, metadata: metadataOverride }) {
      return gated(principal, async () => {
       const describedMetadata = await options.describeProject?.(projectId);
       const moves = kind === PROJECT_KIND ? (describedMetadata?.metadata as ProjectMetadata | undefined)?.overviewFileMoves : undefined;
       const prepared = kind === PROJECT_KIND ? await options.prepareProjectFiles?.(projectId) : null;
       if (
         kind === PROJECT_KIND
         && isVueArtifactInspectionRequired(describedMetadata?.metadata)
         && !isVueArtifactCheckComplete(describedMetadata?.metadata)
       ) {
         throw new Error('Vue project inspection metadata is missing or incomplete');
       }
       if (
         kind === PROJECT_KIND
         && !prepared
         && isConfirmedVueProjectMetadata(describedMetadata?.metadata)
       ) {
         throw new Error('Vue artifact publication staging is unavailable');
       }
       try {
       const dir = prepared?.dir ?? await options.resolveProjectDir(projectId);
       const resourceId = await resolveResourceId(projectId, principal);
       const workspaceId = principal!.teamId;
       const entries = await collectManifestEntries(dir, '', [], Boolean(prepared));
       const ownerKey = kind === PROJECT_KIND && !prepared && ownerVersions
         ? ownerContentKey(projectId, resourceId, principal!)
         : null;
       const files = ownerKey ? contentDigests(entries) : null;
       if (ownerKey && files && reason === 'file-change') {
         const baseline = readOwnerContent(workspaceId, ownerKey);
         if (baseline && sameContent(files, baseline.files)) {
           const { version, versionId } = baseline;
           return { resourceId, version, ...(versionId ? { versionId } : {}) };
         }
       }
       const manifest: HdwManifest = { entries, ...(moves?.length ? { overviewFileMoves: moves } : {}) };
       const metadata = {
         ...(describedMetadata ?? {}),
         ...(metadataOverride ?? {}),
       };

       // Phase 1: send manifest, find out what the server still needs.
      await prepared?.check();
      let result = await options.client.publishResource(workspaceId, resourceId, {
        kind,
        manifest,
        ...(metadata && Object.keys(metadata).length > 0
          ? { metadata }
          : {}),
        ref: PUBLISHED_REF,
        ownerMemberId: principal!.memberId,
        ...(resourceScope ? { scope: resourceScope } : {}),
        ...(options.updateOnly ? { updateOnly: true } : {}),
      });

      // Phase 2: upload missing blobs and retry.
      let attempts = 0;
      while (result.missingBlobs.length > 0 && attempts < 3) {
        await uploadMissingBlobs(options.client, dir, workspaceId, result.missingBlobs, entries);
        await prepared?.check();
        result = await options.client.publishResource(workspaceId, resourceId, {
          kind,
          manifest,
          ...(metadata && Object.keys(metadata).length > 0
            ? { metadata }
            : {}),
          ref: PUBLISHED_REF,
          ownerMemberId: principal!.memberId,
          ...(resourceScope ? { scope: resourceScope } : {}),
          ...(options.updateOnly ? { updateOnly: true } : {}),
        });
          attempts++;
        }

        if (result.missingBlobs.length > 0) {
          throw new Error(
            `hdw publish failed: ${result.missingBlobs.length} blobs still missing after ${attempts} attempts`,
          );
        }

        await prepared?.check();
        const published = {
          resourceId,
          version: result.version,
          ...(result.versionId ? { versionId: result.versionId } : {}),
        };
        if (ownerKey && files) {
          // The head is already committed even when local bookkeeping fails.
          await recordOwnerContent(workspaceId, ownerKey, published, files).catch(() => {});
        }
        return published;
       } finally { await prepared?.dispose(); }
      }, null);
    },

    syncLatest({ projectId, principal }) {
      return gated(principal, async () => {
        const resourceId = await resolveResourceId(projectId, principal);
        const head = await options.client.getPublishedHead(
          principal!.teamId,
          resourceId,
          PUBLISHED_REF,
        );
        if (!head) return null;
        return {
          version: head.version,
          ...(head.versionId ? { versionId: head.versionId } : {}),
        };
      }, null);
    },

    async pull({ projectId, principal, metadata }) {
      return gated(principal, async () => {
        if (
          kind === PROJECT_KIND
          && isVueArtifactInspectionRequired(metadata)
          && !isVueArtifactCheckComplete(metadata)
        ) {
          throw new Error('Vue project inspection metadata is missing or incomplete');
        }
        const dir = await resolvePullDir(projectId, metadata);
        const resourceId = await resolveResourceId(projectId, principal);
        const workspaceId = principal!.teamId;

        const result = await options.client.pullResource(
          workspaceId,
          resourceId,
          PUBLISHED_REF,
        );
        if (!result) return null;

        // Download all blobs and write files.
        const entries = result.manifest.entries
          .map(entry => {
          const path = entry.path.replaceAll('\\', '/');
          if (/^(?:\/|[a-zA-Z]:)/u.test(path) || path.split('/').some(segment => !segment || segment === '.' || segment === '..')) {
            throw new Error('resource manifest contains an unsafe path');
          }
          return { ...entry, path };
          })
          .filter(entry => isAllowedTransferPath(entry.path, metadata));
        const blobCache = new Map<string, Buffer>();
        for (const entry of entries) {
          let data = blobCache.get(entry.digest);
          if (!data) {
            data = await options.client.downloadBlob(workspaceId, entry.digest);
            blobCache.set(entry.digest, data);
          }
          const filePath = join(dir, entry.path);
          await mkdir(dirname(filePath), { recursive: true });
          await writeFile(filePath, data, { mode: entry.mode ?? 0o644 });
        }

        return {
          resourceId,
         version: result.version,
          ...(result.versionId ? { versionId: result.versionId } : {}),
        };
      }, null);
    },

    async pullOwned({ projectId, principal, metadata, canApply }) {
      if (!ownerVersions || kind !== PROJECT_KIND || !principal || !canApply()) return null;
      return gated(principal, async () => {
        const workspaceId = principal.teamId;
        const record = await options.client.getTeamProject(workspaceId, projectId);
        if (!record || record.ownerMemberId !== principal.memberId) return null;
        const resourceId = record.resourceId;
        const key = ownerContentKey(projectId, resourceId, principal);
        const baseline = readOwnerContent(workspaceId, key);
        if (baseline) {
          const head = await options.client.getPublishedHead(workspaceId, resourceId, PUBLISHED_REF);
          if (!head) return null;
          if (head.version === baseline.version) {
            return { resourceId, ...head, filesChanged: false };
          }
          if (head.version < baseline.version) return null;
        }
        const result = await options.client.pullResource(workspaceId, resourceId, PUBLISHED_REF);
        if (!result || (baseline && result.version <= baseline.version)) return null;
        const dir = await resolvePullDir(projectId, metadata);
        const localEntries = await collectManifestEntries(dir);
        const local = contentDigests(localEntries);
        const entries = result.manifest.entries.filter(entry => canTransferOwnerFile(entry.path, metadata));
        const incoming = contentDigests(entries);
        if (baseline) {
          // Accept incoming files already landed by an interrupted application.
          // Any other change, including a local deletion, belongs to the user.
          if (Object.keys(baseline.files).some(path => !Object.hasOwn(local, path))
            || Object.entries(local).some(([path, digest]) =>
              baseline.files[path] !== digest && incoming[path] !== digest)) return null;
        } else {
          // An older client never recorded a baseline. Only replace bytes the
          // hub already knows, and leave locally added files alone.
          for (const entry of localEntries) {
            if (!Object.hasOwn(incoming, entry.path)) return null;
            if (incoming[entry.path] === entry.digest) continue;
            const previous = await options.client.downloadBlob(workspaceId, entry.digest).catch(() => null);
            if (!previous || createHash('sha256').update(previous).digest('hex') !== entry.digest) {
              return null;
            }
          }
        }
        const changed = entries.filter(entry => local[entry.path] !== entry.digest);
        const published = { resourceId, version: result.version, versionId: result.versionId };
        if (!canApply()) return null;
        if (changed.length === 0) {
          await recordOwnerContent(workspaceId, key, published, local);
          return { ...published, filesChanged: false };
        }

        // Fetch everything before touching the working copy. Atomic per-file
        // replacements keep readers from ever seeing a partial HTML file.
        const stage = await mkdtemp(join(dir, '.od-owner-sync-'));
        try {
          for (const [index, entry] of changed.entries()) {
            const bytes = await options.client.downloadBlob(workspaceId, entry.digest);
            if (createHash('sha256').update(bytes).digest('hex') !== entry.digest) {
              throw new Error('published project blob digest does not match its manifest');
            }
            await writeFile(join(stage, String(index)), bytes, { mode: entry.mode ?? 0o644 });
          }
          const latestOwner = await options.client.getTeamProject(workspaceId, projectId);
          if (latestOwner?.ownerMemberId !== principal.memberId || latestOwner.resourceId !== resourceId) {
            return null;
          }
          if (!sameContent(local, contentDigests(await collectManifestEntries(dir))) || !canApply()) {
            return null;
          }
          for (const entry of changed) assertRegularOwnerDestination(dir, entry.path);
          for (const [index, entry] of changed.entries()) {
            const target = join(dir, entry.path);
            mkdirSync(dirname(target), { recursive: true });
            renameSync(join(stage, String(index)), target);
          }
          await recordOwnerContent(workspaceId, key, published, { ...local, ...incoming });
          return { ...published, filesChanged: true };
        } finally {
          await rm(stage, { recursive: true, force: true });
        }
      }, null);
    },

    async unpublish({ projectId, principal }) {
      await gated(principal, async () => {
        // Remove project discovery, public grants and resource in one transaction.
        // A split resource/catalog delete can invalidate the second request.
        if (kind === PROJECT_KIND) {
          await options.client.removeTeamProject(principal!.teamId, projectId, true);
        } else {
          const resourceId = await resolveResourceId(projectId, principal);
          await options.client.removeResource(principal!.teamId, resourceId);
        }
      }, undefined);
    },

   async transferToWorkspace({ projectId, principal, sourceWorkspaceId, targetWorkspaceId, coverDigest, targetFolderId }) {
     return gated(principal, async () => {
       const result = await options.client.transferProject(
         sourceWorkspaceId,
         projectId,
         targetWorkspaceId,
          principal?.memberId,
          coverDigest,
          targetFolderId,
       );
       return {
         resourceId: result.resourceId,
         version: result.version,
         ...(result.versionId ? { versionId: result.versionId } : {}),
         ...(result.targetOwnerMemberId ? { targetOwnerMemberId: result.targetOwnerMemberId } : {}),
         ...(result.folderId !== undefined ? { folderId: result.folderId } : {}),
       };
     }, null);
   },
  };
}

/** Read each file whose digest is in the missing list and upload it. */
async function uploadMissingBlobs(
  client: HdwCloudClient,
  dir: string,
  workspaceId: string,
  missingDigests: string[],
  entries: HdwManifestEntry[],
): Promise<void> {
  const digestToPath = new Map<string, string>();
  for (const entry of entries) {
    digestToPath.set(entry.digest, entry.path);
  }
  const gate = new ConcurrencyGate(8);
  const transfers = await Promise.allSettled(
    missingDigests.map((digest) => gate.run(async () => {
      const relPath = digestToPath.get(digest);
      if (!relPath) return; // server asked for a blob we don't have
      const data = await readFile(join(dir, relPath));
      await client.uploadBlob(workspaceId, digest, data);
    })),
  );
  // Let in-flight/queued reads finish before the caller removes its temp directory.
  const failed = transfers.find((transfer) => transfer.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;
}
