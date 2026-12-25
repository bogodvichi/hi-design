import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
  resolveProjectPullTransferDir,
  resolveProjectShareDir,
  resolveProjectTransferDir,
} from '../src/collab/project-share-dir.js';
import {
  isAllowedTransferPath,
  materializeFilteredProjectPull,
} from '../src/collab/project-transfer.js';
import { detectVueArtifactOutput } from '../src/projects/vue-artifact.js';

const vueMetadata = {
  framework: 'vue' as const,
  vueArtifactCheck: {
    status: 'confirmed' as const,
    checkedAt: 1,
    source: 'daemon' as const,
  },
};

const otherMetadata = {
  framework: 'other' as const,
  vueArtifactCheck: {
    status: 'not-applicable' as const,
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
  vueArtifactCheck: {
    status: 'pending' as const,
    checkedAt: 1,
    source: 'daemon' as const,
  },
};

const incompleteNonGitMetadata = {
  vueArtifactCheck: {
    status: 'pending' as const,
    checkedAt: 1,
    source: 'daemon' as const,
  },
};

describe('resolveProjectShareDir', () => {
  it('passes project metadata through when resolving a team-share source directory', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-share-import-'));
    const metadata = {
      ...vueMetadata,
      kind: 'prototype',
      baseDir: root,
    };
    const resolveProjectDir = vi.fn(() => root);

    try {
      const dir = resolveProjectShareDir(
        '/managed/projects',
        'project-imported',
        { id: 'project-imported', metadata },
        resolveProjectDir,
      );

      expect(dir).toBe(path.resolve(root));
      expect(resolveProjectDir).toHaveBeenCalledWith(
        '/managed/projects',
        'project-imported',
        metadata,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('fails when the project row is missing', () => {
    expect(() =>
      resolveProjectShareDir('/managed/projects', 'missing-project', null, vi.fn()),
    ).toThrow('Project missing-project not found');
  });
});

describe('Project transfer boundary', () => {
  it('uses the task root as the transfer destination before and after classification', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-pull-'));
    try {
      expect(path.relative(root, resolveProjectTransferDir(root, vueMetadata))).toBe('');
      expect(path.relative(root, resolveProjectTransferDir(root, otherMetadata))).toBe('');
      expect(path.relative(root, resolveProjectTransferDir(root, incompleteGitMetadata))).toBe('');
      expect(path.relative(root, resolveProjectPullTransferDir(root, vueMetadata))).toBe('');
      expect(path.relative(root, resolveProjectTransferDir(root, incompleteNonGitMetadata))).toBe('');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('filters a materialized pull to the task directory while excluding private and process entries', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-project-pull-materialize-'));
    const materialized = await mkdtemp(path.join(tmpdir(), 'od-project-pull-source-'));
    try {
      await mkdir(path.join(root, 'src'), { recursive: true });
      await writeFile(path.join(root, 'src', 'App.vue'), '<template />');
      await mkdir(path.join(materialized, 'dist', 'node_modules'), { recursive: true });
      await mkdir(path.join(materialized, 'apps', 'web', '.output'), { recursive: true });
      await mkdir(path.join(materialized, '.next'), { recursive: true });
      await mkdir(path.join(materialized, '.od-process'), { recursive: true });
      await mkdir(path.join(materialized, '.open-design'), { recursive: true });
      await writeFile(path.join(materialized, 'readme.md'), 'task notes');
      await writeFile(path.join(materialized, '.gitignore'), 'node_modules\n');
      await writeFile(path.join(materialized, 'dist', 'app.js'), 'root output');
      await writeFile(
        path.join(materialized, 'dist', 'node_modules', 'ignore.js'),
        'forbidden',
      );
      await writeFile(
        path.join(materialized, 'apps', 'web', '.output', 'index.html'),
        '<html></html>',
      );
      await writeFile(path.join(materialized, '.env.local'), 'SECRET=1');
      await writeFile(
        path.join(materialized, '.npmrc'),
        '//registry.npmjs.org/:_authToken=secret',
      );
      await writeFile(path.join(materialized, '.next', 'app.js'), 'cache');
      await writeFile(path.join(materialized, '.od-process', 'state.json'), '{}');
      await writeFile(path.join(materialized, '.open-design', 'state.json'), '{}');

      await materializeFilteredProjectPull({
        projectRoot: root,
        materializedRoot: materialized,
      });

      await expect(readFile(path.join(root, 'readme.md'), 'utf8'))
        .resolves.toBe('task notes');
      await expect(readFile(path.join(root, '.gitignore'), 'utf8'))
        .resolves.toBe('node_modules\n');
      await expect(readFile(
        path.join(root, 'apps', 'web', '.output', 'index.html'),
        'utf8',
      )).resolves.toBe('<html></html>');
      await expect(readFile(path.join(root, 'src', 'App.vue'), 'utf8'))
        .resolves.toBe('<template />');
      await expect(readFile(path.join(root, 'dist', 'app.js'), 'utf8'))
        .resolves.toBe('root output');
      await expect(lstat(path.join(root, 'dist', 'node_modules'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await expect(lstat(path.join(root, '.env.local'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await expect(lstat(path.join(root, '.npmrc'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await expect(lstat(path.join(root, '.next'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await expect(lstat(path.join(root, '.od-process'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await expect(lstat(path.join(root, '.open-design'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(materialized, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('rejects a symbolic link in a materialized pull', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-project-pull-link-'));
    const materialized = await mkdtemp(path.join(tmpdir(), 'od-project-pull-link-src-'));
    const outside = await mkdtemp(path.join(tmpdir(), 'od-project-pull-outside-'));
    try {
      await symlink(outside, path.join(materialized, 'linked'), 'dir');

      await expect(materializeFilteredProjectPull({
        projectRoot: root,
        materializedRoot: materialized,
      })).rejects.toThrow(/symbolic link/u);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(materialized, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('ignores symbolic links inside excluded trees', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-project-pull-link-excluded-'));
    const materialized = await mkdtemp(path.join(tmpdir(), 'od-project-pull-link-excluded-src-'));
    const outside = await mkdtemp(path.join(tmpdir(), 'od-project-pull-outside-'));
    try {
      await mkdir(path.join(materialized, 'node_modules'), { recursive: true });
      await symlink(outside, path.join(materialized, 'node_modules', 'linked'), 'dir');
      await writeFile(path.join(materialized, 'readme.md'), 'task notes');

      await materializeFilteredProjectPull({
        projectRoot: root,
        materializedRoot: materialized,
      });

      await expect(readFile(path.join(root, 'readme.md'), 'utf8')).resolves.toBe('task notes');
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(materialized, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('rejects unsafe and excluded manifest paths', () => {
    expect(isAllowedTransferPath('src/app.js')).toBe(true);
    expect(isAllowedTransferPath('dist/app.js')).toBe(true);
    expect(isAllowedTransferPath('apps/web/.output/app.js')).toBe(true);
    expect(isAllowedTransferPath('preview-dist/index.html')).toBe(true);
    expect(isAllowedTransferPath('.gitignore')).toBe(true);
    expect(isAllowedTransferPath('node_modules/app.js')).toBe(false);
    expect(isAllowedTransferPath('.env.local')).toBe(false);
    expect(isAllowedTransferPath('.npmrc')).toBe(false);
    expect(isAllowedTransferPath('.next/app.js')).toBe(false);
    expect(isAllowedTransferPath('.git/config')).toBe(false);
    expect(isAllowedTransferPath('../app.js')).toBe(false);
    expect(isAllowedTransferPath('/etc/passwd')).toBe(false);
  });
});

describe('detectVueArtifactOutput', () => {
  it('ignores internal skill, process and resource trees but inspects business directories', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-internal-'));
    try {
      for (const dir of ['.od-skills', '.od-resources', '.od-process']) {
        const demo = path.join(root, dir, 'reference-demo');
        await mkdir(demo, { recursive: true });
        await writeFile(path.join(demo, 'vite.config.js'), '');
        await writeFile(path.join(demo, 'package.json'), '{"dependencies":{"vue":"3"}}');
      }
      await writeFile(path.join(root, 'index.html'), '<main>Dashboard</main>');
      expect(await detectVueArtifactOutput({ projectRoot: root })).toMatchObject({
        framework: 'other', status: 'not-applicable', scanComplete: true,
      });
      await mkdir(path.join(root, 'app'));
      await writeFile(path.join(root, 'app', 'vite.config.ts'), '');
      expect(await detectVueArtifactOutput({ projectRoot: root })).toMatchObject({ framework: 'vue' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('classifies a dependency-only package as Vue', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-detect-dep-'));
    try {
      await writeFile(path.join(root, 'package.json'), JSON.stringify({
        dependencies: { vue: '^3.0.0' },
      }));

      await expect(
        detectVueArtifactOutput({ projectRoot: root }),
      ).resolves.toMatchObject({ framework: 'vue', status: 'confirmed' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('classifies an empty non-Vue task as complete and not applicable', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-detect-other-'));
    try {
      await writeFile(path.join(root, 'package.json'), JSON.stringify({}));

      await expect(
        detectVueArtifactOutput({ projectRoot: root }),
      ).resolves.toMatchObject({
        framework: 'other',
        status: 'not-applicable',
        scanComplete: true,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not inspect installed dependency trees', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-detect-deps-'));
    try {
      await writeFile(path.join(root, 'package.json'), JSON.stringify({
        dependencies: { vue: '^3.0.0' },
      }));
      await mkdir(path.join(root, 'node_modules', 'ignore'), { recursive: true });
      await writeFile(path.join(root, 'node_modules', 'ignore', 'package.json'), '{}');

      await expect(
        detectVueArtifactOutput({ projectRoot: root, maxEntries: 1 }),
      ).resolves.toMatchObject({
        framework: 'vue',
        status: 'confirmed',
        scanComplete: true,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('fails closed when a project tree contains an uninspected symbolic link', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-detect-link-'));
    const outside = await mkdtemp(path.join(tmpdir(), 'od-vue-detect-outside-'));
    try {
      await symlink(path.join(outside, 'linked.txt'), path.join(root, 'linked'));

      await expect(
        detectVueArtifactOutput({ projectRoot: root }),
      ).resolves.toMatchObject({
        framework: null,
        status: 'unresolved',
        scanComplete: false,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('treats Vue evidence as decisive when the scan is incomplete', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-detect-link-evidence-'));
    const outside = await mkdtemp(path.join(tmpdir(), 'od-vue-detect-outside-evidence-'));
    try {
      await writeFile(path.join(root, 'src', 'vite.config.ts'), 'export default {}');
      await symlink(path.join(outside, 'linked.txt'), path.join(root, 'linked'));

      await expect(
        detectVueArtifactOutput({ projectRoot: root }),
      ).resolves.toMatchObject({
        framework: 'vue',
        status: 'confirmed',
        scanComplete: false,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('does not treat Vue component files as project evidence', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-detect-component-'));
    try {
      await mkdir(path.join(root, 'packages', 'web', 'src'), { recursive: true });
      await writeFile(
        path.join(root, 'packages', 'web', 'src', 'App.vue'),
        '<template />',
      );

      await expect(
        detectVueArtifactOutput({ projectRoot: root }),
      ).resolves.toMatchObject({
        framework: 'other',
        status: 'not-applicable',
        scanComplete: true,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('finds a nested Vue config file', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-detect-config-'));
    try {
      await mkdir(path.join(root, 'packages', 'web'), { recursive: true });
      await writeFile(
        path.join(root, 'packages', 'web', 'vite.config.mts'),
        'export default {}',
      );

      await expect(
        detectVueArtifactOutput({ projectRoot: root }),
      ).resolves.toMatchObject({
        framework: 'vue',
        status: 'confirmed',
        scanComplete: true,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('finds a nested Vue package dependency', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-detect-package-'));
    try {
      await mkdir(path.join(root, 'packages', 'web'), { recursive: true });
      await writeFile(
        path.join(root, 'packages', 'web', 'package.json'),
        JSON.stringify({ dependencies: { nuxt: '^3.0.0' } }),
      );

      await expect(
        detectVueArtifactOutput({ projectRoot: root }),
      ).resolves.toMatchObject({
        framework: 'vue',
        status: 'confirmed',
        scanComplete: true,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
