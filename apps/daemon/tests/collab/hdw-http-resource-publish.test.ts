import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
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

  it('receives an owner publication without overwriting unpublished edits or publishing an echo', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdw-owner-sync-'));
    const file = join(dir, 'example.html');
    const old = Buffer.from('<h1 style="color:red">Title</h1>');
    const next = Buffer.from('<h1 style="color:#374151">Title</h1>');
    const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    const principal = { teamId: 'team', memberId: 'owner', role: 'owner', lifecycleState: 'active' } as const;
    const publishResource = vi.fn();
    const downloadBlob = vi.fn(async (_workspace: string, key: string) =>
      key === digest(old) ? old : key === digest(next) ? next : Buffer.alloc(0));
    let version = 8;
    const pullResource = vi.fn(async () => ({
      version, versionId: `v${version}`, missingBlobs: [],
      manifest: { entries: [{ path: 'example.html', digest: digest(next), size: next.length }] },
    }));
    let saved: string | null = null;
    const adapter = createHdwHttpResourceAdapter({
      resolveProjectDir: () => dir,
      hasTeamIdentity: () => true,
      ownerContentVersions: {
        get: () => saved,
        set: async (_workspace, _kind, _resource, value) => { saved = value; },
        delete: async () => { saved = null; },
      },
      client: {
        getTeamProject: async () => ({ ownerMemberId: 'owner', resourceId: 'example' }),
        getPublishedHead: async () => ({ version, versionId: `v${version}` }),
        pullResource, downloadBlob, publishResource,
      } as unknown as HdwCloudClient,
    });
    const request = { projectId: 'example', principal, canApply: () => true };
    try {
      await writeFile(file, 'unpublished');
      await expect(adapter.pullOwned!(request)).resolves.toBeNull();
      await expect(readFile(file, 'utf8')).resolves.toBe('unpublished');

      await writeFile(file, old);
      await expect(adapter.pullOwned!(request)).resolves.toMatchObject({ version: 8, filesChanged: true });
      await expect(readFile(file)).resolves.toEqual(next);
      await expect(adapter.publish({ ...request, reason: 'file-change' })).resolves.toMatchObject({ version: 8 });
      expect(publishResource).not.toHaveBeenCalled();
      await expect(adapter.pullOwned!(request)).resolves.toMatchObject({ version: 8, filesChanged: false });

      // Once there is a baseline, even an intentional revert to known cloud
      // bytes counts as a local edit and is preserved against a newer head.
      version = 9;
      await writeFile(file, old);
      downloadBlob.mockClear();
      await expect(adapter.pullOwned!(request)).resolves.toBeNull();
      await expect(readFile(file)).resolves.toEqual(old);
      expect(downloadBlob).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('still requires Git-backed projects to finish Vue inspection before publication', async () => {
    const adapter = createHdwHttpResourceAdapter({
      describeProject: () => ({ name: 'Git Task', metadata: incompleteGitMetadata }),
      resolveProjectDir: () => {
        throw new Error('incomplete Git metadata must fail before resolving files');
      },
      hasTeamIdentity: () => true,
      client: {} as unknown as HdwCloudClient,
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
    })).rejects.toThrow(/inspection metadata is missing or incomplete/u);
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

  it('rejects a Git-backed pull before Vue inspection completes', async () => {
    const pullResource = vi.fn(async () => null);
    const adapter = createHdwHttpResourceAdapter({
      resolveProjectDir: () => {
        throw new Error('incomplete Git metadata must fail before resolving files');
      },
      resolvePullDir: () => {
        throw new Error('incomplete Git metadata must fail before resolving files');
      },
      hasTeamIdentity: () => true,
      client: { pullResource } as unknown as HdwCloudClient,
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
    })).rejects.toThrow(/inspection metadata is missing or incomplete/u);
    expect(pullResource).not.toHaveBeenCalled();
  });

  it('publishes prepared application builds and releases the prepared snapshot', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hdw-prepared-'));
    const dispose = vi.fn(async () => {});
    const check = vi.fn(async () => {});
    let manifest: HdwManifest | undefined;
    try {
      await mkdir(join(dir, 'vue-app/dist/assets/build'), { recursive: true });
      await writeFile(join(dir, 'vue-app/index.html'), '<script type="module" src="/src/main.js"></script>');
      await writeFile(join(dir, 'vue-app/dist/index.html'), '<script type="module" src="./assets/main.js"></script>');
      await writeFile(join(dir, 'vue-app/dist/assets/main.js'), 'console.log("prepared")');
      await writeFile(join(dir, 'vue-app/dist/assets/build/theme.css'), 'body{color:red}');
      const adapter = createHdwHttpResourceAdapter({
        describeProject: () => ({
          name: 'Prepared Vue App',
          metadata: {
            framework: 'vue',
            vueArtifactCheck: {
              status: 'confirmed',
              checkedAt: 1,
              source: 'daemon',
            },
          },
        }),
        resolveProjectDir: () => { throw new Error('Prepared publication must use its own snapshot'); },
        resourceIdFor: () => 'prepared',
        prepareProjectFiles: async () => ({ dir, check, dispose }),
        hasTeamIdentity: () => true,
        client: { publishResource: vi.fn(async (_workspace: string, _resource: string, input: { manifest: HdwManifest }) => {
          manifest = input.manifest;
          return { version: 1, missingBlobs: [] };
        }) } as unknown as HdwCloudClient,
      });
      await adapter.publish({ projectId: 'prepared', reason: 'share', principal: {
        teamId: 'team', memberId: 'member', role: 'owner', lifecycleState: 'active',
      } });
      expect(manifest?.entries.map(entry => entry.path)).toEqual([
        'vue-app/dist/assets/build/theme.css', 'vue-app/dist/assets/main.js',
        'vue-app/dist/index.html', 'vue-app/index.html',
      ]);
      expect(check).toHaveBeenCalled();
      expect(dispose).toHaveBeenCalledOnce();
    } finally { await rm(dir, { recursive: true, force: true }); }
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
