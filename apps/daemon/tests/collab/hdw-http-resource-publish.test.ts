import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { workspaceOverviewPreparedHtmlPath } from '@open-design/contracts';
import { bindTaskDependency } from '../../src/artifacts/task-dependencies.js';
import { prepareProjectPublicationFiles } from '../../src/projects.js';
import { createHdwHttpResourceAdapter } from '../../src/collab/hdw-http-resource-adapter.js';
import { createHdwCloudClient, type HdwCloudClient, type HdwManifest } from '../../src/integrations/hdw-cloud.js';
import { createCollabRuntime } from '../../src/collab/runtime.js';

const incompleteNonGitMetadata = {
  vueArtifactCheck: {
    status: 'pending' as const,
    checkedAt: 1,
    source: 'daemon' as const,
  },
};

const incompleteGitMetadata = {
  defaultGitBranch: {
    repositoryUrl: 'https://example.com/repo.git',
    branch: 'main',
    worktreeState: 'pending' as const,
  },
  ...incompleteNonGitMetadata,
};

describe('HDW resource blob uploads', () => {
  it('protects published files on watcher startup but syncs edits and deletion of the last file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdw-watch-start-'));
    const principal = { teamId: 'team', memberId: 'owner', role: 'owner', lifecycleState: 'active' } as const;
    const publishResource = vi.fn(async (_workspace: string, _resource: string, { manifest }: { manifest: HdwManifest }) => ({
      version: manifest.entries.length ? 9 : 10, missingBlobs: [],
    }));
    const getPublishedHead = vi.fn<HdwCloudClient['getPublishedHead']>().mockResolvedValue({ version: 8, versionId: 'v8' });
    const adapter = createHdwHttpResourceAdapter({
      resolveProjectDir: () => dir,
      resourceIdFor: () => 'resource',
      hasTeamIdentity: () => true,
      describeProject: () => ({ metadata: incompleteGitMetadata }),
      client: { publishResource, getPublishedHead } as unknown as HdwCloudClient,
    });
    const publish = (reason: string) => adapter.publish({ projectId: 'task', principal, reason });
    try {
      await mkdir(join(dir, '.git'));
      await writeFile(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main');
      await publish('watch-start');
      expect(publishResource).not.toHaveBeenCalled();
      expect(getPublishedHead).toHaveBeenCalledWith('team', 'resource', 'published');

      const file = join(dir, 'app.ts');
      await writeFile(file, 'initial');
      await publish('watch-start');
      await writeFile(file, 'updated');
      await publish('file-change');
      await rm(file);
      await publish('file-change');
      expect(publishResource.mock.calls.map(([, , body]) => body.manifest.entries.map(entry => entry.path)))
        .toEqual([['app.ts'], ['app.ts'], []]);
      expect(getPublishedHead).toHaveBeenCalledOnce();

      getPublishedHead.mockRejectedValueOnce(new Error('unreachable'));
      await expect(publish('watch-start')).rejects.toThrow('unreachable');
      expect(publishResource).toHaveBeenCalledTimes(3);
      getPublishedHead.mockResolvedValueOnce(null);
      await publish('watch-start');
      expect(publishResource).toHaveBeenCalledTimes(4);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('publishes only generated overview HTML with embedded styles, keeping runtime files and private metadata out', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hdw-overview-publish-'));
    const dir = join(root, 'task');
    const runtime = '.od-resources/fixture';
    const page = 'pages/index.html';
    const preview = workspaceOverviewPreparedHtmlPath(page);
    const uploaded = new Map<string, Buffer>();
    const publishResource = vi.fn(async (_workspace: string, _resource: string, { manifest }: { manifest: HdwManifest }) => ({
      version: 1, missingBlobs: manifest.entries.map(entry => entry.digest).filter(digest => !uploaded.has(digest)),
    }));
    try {
      await mkdir(join(dir, runtime), { recursive: true });
      await mkdir(join(dir, 'pages'));
      await writeFile(join(dir, runtime, 'hui.css'), 'body { color: rebeccapurple }');
      await writeFile(join(dir, page), `<link rel="stylesheet" href="../${runtime}/hui.css">`);
      const binding = await bindTaskDependency(dir, runtime, ['hui.css']);
      const metadata = { runtimeDependencies: [{ ...binding, source: {
        provider: 'static-web', baseUrl: 'https://fixture.invalid/', revision: binding.digest, manifest: binding.files,
      } }] };
      const adapter = createHdwHttpResourceAdapter({
        resolveProjectDir: () => dir, hasTeamIdentity: () => true, resourceIdFor: () => 'resource',
        prepareProjectFiles: async id => {
          const prepared = await prepareProjectPublicationFiles(root, id, metadata, join(root, 'publication'), {
            dependencyAccess: { identity: () => 'fixture', authorize: async () => true },
          });
          if (!prepared) throw new Error('Expected a prepared HTML preview');
          await writeFile(join(prepared.dir, '.open-design/project.json'), 'private');
          await writeFile(join(prepared.dir, workspaceOverviewPreparedHtmlPath('unrelated.html')), 'unrelated');
          return prepared;
        },
        client: { publishResource, uploadBlob: async (_: string, digest: string, bytes: Buffer) => {
          uploaded.set(digest, bytes);
        } } as unknown as HdwCloudClient,
      });
      await adapter.publish({ projectId: 'task', reason: 'share',
        principal: { teamId: 'team', memberId: 'member', role: 'owner', lifecycleState: 'active' } });
      const entries = publishResource.mock.calls[0]![2].manifest.entries;
      expect(entries.map(entry => entry.path).sort()).toEqual([preview, page]);
      expect(uploaded.get(entries.find(entry => entry.path === preview)!.digest)?.toString()).toContain('rebeccapurple');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('publishes an unclassified non-Git task directory without a Vue gate', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdw-non-git-publish-'));
    const publishResource = vi.fn(
      async (_workspace: string, _resource: string, _input: { manifest: HdwManifest }) => ({
        version: 1,
        missingBlobs: [],
      }),
    );
    try {
      await writeFile(join(dir, 'index.html'), '<html></html>');
      const adapter = createHdwHttpResourceAdapter({
        describeProject: () => ({ name: 'Task Output', metadata: incompleteNonGitMetadata }),
        resolveProjectDir: () => dir,
        resourceIdFor: () => 'non-git-project',
        hasTeamIdentity: () => true,
        client: { publishResource } as unknown as HdwCloudClient,
      });

      await expect(adapter.publish({
        projectId: 'non-git-project',
        reason: 'share',
        principal: {
          teamId: 'team',
          memberId: 'member',
          role: 'owner',
          lifecycleState: 'active',
        },
      })).resolves.toMatchObject({ version: 1 });
      expect(publishResource.mock.calls[0]![2].manifest.entries.map(entry => entry.path))
        .toEqual(['index.html']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('publishes a Git-backed task directory while Vue classification is pending', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdw-git-publish-'));
    const publishResource = vi.fn(
      async (_workspace: string, _resource: string, _input: { manifest: HdwManifest }) => ({
        version: 1,
        missingBlobs: [],
      }),
    );
    try {
      await writeFile(join(dir, 'index.html'), '<html></html>');
    const adapter = createHdwHttpResourceAdapter({
      describeProject: () => ({ name: 'Git Task', metadata: incompleteGitMetadata }),
        resolveProjectDir: () => dir,
        resourceIdFor: () => 'git-project',
      hasTeamIdentity: () => true,
        client: { publishResource } as unknown as HdwCloudClient,
    });

      await expect(adapter.publish({
        projectId: 'git-project',
        reason: 'share',
        principal: {
          teamId: 'team',
          memberId: 'member',
          role: 'owner',
          lifecycleState: 'active',
        },
      })).resolves.toMatchObject({ version: 1 });
      expect(publishResource.mock.calls[0]![2].manifest.entries.map(entry => entry.path))
        .toEqual(['index.html']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('pulls an unclassified non-Git project into the task root', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdw-non-git-pull-'));
    const downloadBlob = vi.fn(async () => Buffer.from('task output'));
    const pullResource = vi.fn(async () => ({
      version: 1,
      manifest: {
        entries: [{ path: 'app.js', digest: 'digest', size: 11 }] as HdwManifest['entries'],
      },
    }));
    try {
      const adapter = createHdwHttpResourceAdapter({
        resolveProjectDir: () => dir,
        resolvePullDir: () => dir,
        resourceIdFor: () => 'non-git-pull',
        hasTeamIdentity: () => true,
        client: { pullResource, downloadBlob } as unknown as HdwCloudClient,
      });

      await expect(adapter.pull!({
        projectId: 'non-git-pull',
        principal: {
          teamId: 'team',
          memberId: 'member',
          role: 'owner',
          lifecycleState: 'active',
        },
        metadata: incompleteNonGitMetadata,
      })).resolves.toMatchObject({ version: 1 });
      await expect(readFile(join(dir, 'app.js'), 'utf8')).resolves.toBe('task output');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('pulls a Git-backed task directory while Vue classification is pending', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdw-git-pull-'));
    const downloadBlob = vi.fn(async () => Buffer.from('task output'));
    const pullResource = vi.fn(async () => ({
      version: 1,
      manifest: {
        entries: [{ path: 'app.js', digest: 'digest', size: 11 }] as HdwManifest['entries'],
      },
    }));
    const adapter = createHdwHttpResourceAdapter({
      resolveProjectDir: () => dir,
      resolvePullDir: () => dir,
      resourceIdFor: () => 'git-pull',
      hasTeamIdentity: () => true,
      client: { pullResource, downloadBlob } as unknown as HdwCloudClient,
    });

    await expect(adapter.pull!({
      projectId: 'git-pull',
      principal: {
        teamId: 'team',
        memberId: 'member',
        role: 'owner',
        lifecycleState: 'active',
      },
      metadata: incompleteGitMetadata,
    })).resolves.toMatchObject({ version: 1 });
    await expect(readFile(join(dir, 'app.js'), 'utf8')).resolves.toBe('task output');
  });

  it('publishes a confirmed Vue task directory but omits pages that cannot open offline', async () => {
    const source = await mkdtemp(join(tmpdir(), 'hdw-vue-source-'));
    let manifest: HdwManifest | undefined;
    try {
      await mkdir(join(source, 'apps/web/dist/assets'), { recursive: true });
      await mkdir(join(source, 'packages/ui/.output'), { recursive: true });
      await mkdir(join(source, 'preview-dist'), { recursive: true });
      await mkdir(join(source, 'src'), { recursive: true });
      await mkdir(join(source, 'node_modules/left-pad'), { recursive: true });
      await mkdir(join(source, '.od-process/run-1'), { recursive: true });
      await writeFile(join(source, 'index.html'), '<script type="module" src="/src/main.js"></script>');
      await writeFile(join(source, 'src/main.js'), 'console.log("source")');
      await writeFile(join(source, 'src/page.html'), '<h1>Source page</h1>');
      await writeFile(join(source, '.gitignore'), 'node_modules\n');
      await writeFile(join(source, '.env.local'), 'SECRET=1');
      await writeFile(join(source, 'node_modules/left-pad/index.js'), 'module.exports = 1');
      await writeFile(join(source, '.od-process/run-1/state.json'), '{}');
      await writeFile(join(source, 'apps/web/dist/index.html'), '<script type="module" src="./assets/main.js"></script>');
      await writeFile(join(source, 'apps/web/dist/assets/main.js'), 'console.log("prepared")');
      await writeFile(join(source, 'packages/ui/.output/index.html'), '<html></html>');
      await writeFile(join(source, 'preview-dist/index.html'), '<h1>Compiled preview</h1>');
      const metadata = {
        framework: 'vue' as const,
        vueArtifactCheck: {
          status: 'confirmed' as const,
          checkedAt: 1,
          source: 'daemon' as const,
        },
      };
      const adapter = createHdwHttpResourceAdapter({
        describeProject: () => ({
          name: 'Vue App',
          metadata,
        }),
        resolveProjectDir: () => source,
        resourceIdFor: () => 'vue',
        hasTeamIdentity: () => true,
        client: { publishResource: vi.fn(async (_workspace: string, _resource: string, input: { manifest: HdwManifest }) => {
          manifest = input.manifest;
          return { version: 1, missingBlobs: [] };
        }) } as unknown as HdwCloudClient,
      });
      await adapter.publish({ projectId: 'prepared', reason: 'share', principal: {
        teamId: 'team', memberId: 'member', role: 'owner', lifecycleState: 'active',
      } });
      expect(manifest?.entries.map(entry => entry.path).sort()).toEqual([
        '.gitignore',
        'apps/web/dist/assets/main.js',
        'apps/web/dist/index.html',
        'packages/ui/.output/index.html',
        'preview-dist/index.html',
        'src/main.js',
      ]);
    } finally { await rm(source, { recursive: true, force: true }); }
  });
  it('carries a transfer destination folder and original author through the runtime and HTTP adapter', async () => {
    const cloudFetch = vi.fn<typeof fetch>(async () => Response.json({
      resourceId: 'transferred-resource', workspaceId: 'target', version: 3, versionId: 'version-3',
      targetOwnerMemberId: 'target-author', folderId: 'target-folder',
    }));
    const client = createHdwCloudClient({ config: { baseUrl: 'https://cloud.example', pathPrefix: '/hdw', token: null }, fetch: cloudFetch });
    const upsert = vi.fn();
    const runtime = createCollabRuntime({ teamProjectCatalog: { upsert, remove: vi.fn() }, adapter: createHdwHttpResourceAdapter({
      resolveProjectDir: () => { throw new Error('Transfer must not read project files'); },
      hasTeamIdentity: () => true, client,
    }) });
    try {
      const result = await runtime.requestTeamTransfer('project', 'source', 'target', {
        teamId: 'target', memberId: 'target-mover', role: 'member', lifecycleState: 'active',
      }, null, 'target-folder');
      expect(cloudFetch).toHaveBeenCalledOnce();
      const [url, init] = cloudFetch.mock.calls[0]!;
      expect(String(url)).toBe('https://cloud.example/hdw/api/workspaces/source/team-projects/project/transfer');
      expect(JSON.parse(init!.body as string)).toEqual({ targetWorkspaceId: 'target', targetOwnerMemberId: 'target-mover', targetFolderId: 'target-folder' });
      expect(result).toMatchObject({ resourceId: 'transferred-resource', targetOwnerMemberId: 'target-author', folderId: 'target-folder' });
      expect(runtime.projectOwnerMemberId('project')).toBe('target-author');
      expect(upsert).not.toHaveBeenCalled();
    } finally { runtime.dispose(); }
  });

  it.each([false, true])('bounds concurrent transfers and finishes reads before returning (failure=%s)', async (fail) => {
    const dir = await mkdtemp(join(tmpdir(), 'hdw-publish-'));
    let active = 0;
    let peak = 0;
    let completed = 0;
    const publishResource = vi.fn(async (_workspace: string, _resource: string, input: { manifest: HdwManifest }) => ({
      version: 1,
      missingBlobs: completed === 0 ? input.manifest.entries.map(entry => entry.digest) : [],
    }));
    const uploadBlob = vi.fn(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>(resolve => setTimeout(resolve, 5));
      active--;
      completed++;
      if (fail && completed === 1) throw new Error('upload failed');
    });
    try {
      await Promise.all(Array.from({ length: 24 }, (_, i) => writeFile(join(dir, `${i}.md`), `Reference ${i}`)));
      await mkdir(join(dir, '.od-resources/acquired'), { recursive: true });
      await writeFile(join(dir, '.od-resources/acquired/knowledge.md'), 'Not a published runtime declaration');
      await mkdir(join(dir, '.od-process/run-1'), { recursive: true });
      await writeFile(join(dir, '.od-process/run-1/results.json'), '{"diagnostic":"not shared"}');
      const adapter = createHdwHttpResourceAdapter({
        kind: 'skill', resolveProjectDir: () => dir, hasTeamIdentity: () => true,
        client: { publishResource, uploadBlob } as unknown as HdwCloudClient,
      });
      const publish = adapter.publish({ projectId: 'skill', reason: 'share', principal: {
        teamId: 'team', memberId: 'member', role: 'owner', lifecycleState: 'active',
      } });
      if (fail) await expect(publish).rejects.toThrow('upload failed');
      else await expect(publish).resolves.toMatchObject({ version: 1 });
      expect(active).toBe(0);
      expect(completed).toBe(24);
      expect(peak).toBeGreaterThan(1);
      expect(peak).toBeLessThanOrEqual(8);
      expect(publishResource).toHaveBeenCalledTimes(fail ? 1 : 2);
      expect(publishResource.mock.calls[0]![2].manifest.entries).toHaveLength(24);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
