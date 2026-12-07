import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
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
  prepareVueProjectPublicationFiles,
} from '../src/collab/vue-project-transfer.js';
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

describe('Vue project transfer boundary', () => {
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

  it('stages every nested whitelist subtree without source-only files', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-upload-'));
    try {
      await mkdir(path.join(root, 'dist', 'assets'), { recursive: true });
      await mkdir(path.join(root, 'apps', 'web', '.output'), { recursive: true });
      await mkdir(path.join(root, 'packages', 'ui', 'output', 'node_modules'), { recursive: true });
      await mkdir(path.join(root, 'preview-dist'), { recursive: true });
      await mkdir(path.join(root, 'src'), { recursive: true });
      await writeFile(path.join(root, 'dist', 'assets', 'app.js'), 'root output');
      await writeFile(
        path.join(root, 'apps', 'web', '.output', 'index.html'),
        '<html></html>',
      );
      await writeFile(
        path.join(root, 'preview-dist', 'index.html'),
        '<h1>Compiled preview</h1>',
      );
      await writeFile(
        path.join(root, 'packages', 'ui', 'output', 'node_modules', 'ignore.js'),
        'never transfer',
      );
      await writeFile(path.join(root, 'secret.txt'), 'do not share');

      const prepared = await prepareVueProjectPublicationFiles({
        projectRoot: root,
        metadata: vueMetadata,
        getMetadata: () => vueMetadata,
      });
      try {
        expect(prepared).not.toBeNull();
        const files = await readdir(prepared!.dir, {
          recursive: true,
          withFileTypes: true,
        });
        const relativeFiles = files
          .filter((entry) => entry.isFile())
          .map((entry) => path.relative(prepared!.dir, path.join(entry.parentPath, entry.name)))
          .sort();
        expect(relativeFiles).toEqual([
          path.join('apps', 'web', '.output', 'index.html'),
          path.join('dist', 'assets', 'app.js'),
          path.join('preview-dist', 'index.html'),
        ]);
        await expect(prepared!.check()).resolves.toBeUndefined();
      } finally {
        await prepared!.dispose();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('filters a materialized pull to task-relative whitelist paths', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-pull-materialize-'));
    const materialized = await mkdtemp(path.join(tmpdir(), 'od-vue-pull-source-'));
    try {
      await mkdir(path.join(root, 'src'), { recursive: true });
      await writeFile(path.join(root, 'src', 'App.vue'), '<template />');
      await mkdir(path.join(materialized, 'dist', 'node_modules'), { recursive: true });
      await mkdir(path.join(materialized, 'apps', 'web', '.output'), { recursive: true });
      await writeFile(path.join(materialized, 'readme.md'), 'outside');
      await writeFile(path.join(materialized, 'dist', 'app.js'), 'root output');
      await writeFile(
        path.join(materialized, 'dist', 'node_modules', 'ignore.js'),
        'forbidden',
      );
      await writeFile(
        path.join(materialized, 'apps', 'web', '.output', 'index.html'),
        '<html></html>',
      );

      await materializeFilteredProjectPull({
        projectRoot: root,
        materializedRoot: materialized,
        metadata: vueMetadata,
      });

      await expect(readFile(path.join(root, 'dist', 'app.js'), 'utf8'))
        .resolves.toBe('root output');
      await expect(readFile(
        path.join(root, 'apps', 'web', '.output', 'index.html'),
        'utf8',
      )).resolves.toBe('<html></html>');
      await expect(readFile(path.join(root, 'src', 'App.vue'), 'utf8'))
        .resolves.toBe('<template />');
      await expect(lstat(path.join(root, 'dist', 'node_modules'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await expect(lstat(path.join(root, 'readme.md'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(materialized, { recursive: true, force: true });
    }
  });

  it('refuses to publish a confirmed Vue project without whitelist build output', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-upload-empty-'));
    try {
      await mkdir(path.join(root, 'src'), { recursive: true });
      await mkdir(path.join(root, 'dist'), { recursive: true });
      await writeFile(path.join(root, 'src', 'App.vue'), '<template />');

      await expect(prepareVueProjectPublicationFiles({
        projectRoot: root,
        metadata: vueMetadata,
        getMetadata: () => vueMetadata,
      })).rejects.toMatchObject({ code: 'VUE_BUILD_OUTPUT_MISSING' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('transfers an unclassified Git task root without filtering', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-unclassified-git-pull-'));
    const materialized = await mkdtemp(path.join(tmpdir(), 'od-unclassified-git-pull-src-'));
    try {
      await mkdir(path.join(materialized, 'src'), { recursive: true });
      await writeFile(path.join(materialized, 'readme.md'), 'task output');
      await writeFile(path.join(materialized, 'src', 'app.js'), 'console.log(1)');

      await materializeFilteredProjectPull({
        projectRoot: root,
        materializedRoot: materialized,
        metadata: incompleteGitMetadata,
      });

      await expect(readFile(path.join(root, 'readme.md'), 'utf8')).resolves.toBe('task output');
      await expect(readFile(path.join(root, 'src/app.js'), 'utf8')).resolves.toBe('console.log(1)');
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(materialized, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('rejects a symbolic whitelist artifact subtree before staging', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'od-vue-upload-link-'));
    const output = await mkdtemp(path.join(tmpdir(), 'od-vue-upload-real-'));
    try {
      await writeFile(path.join(output, 'app.js'), 'real output');
      await symlink(output, path.join(root, 'dist'), 'dir');

      await expect(prepareVueProjectPublicationFiles({
        projectRoot: root,
        metadata: vueMetadata,
        getMetadata: () => vueMetadata,
      })).rejects.toThrow(/artifact source is a symbolic link/u);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(output, { recursive: true, force: true });
    }
  });

  it('rejects unsafe and non-whitelist manifest paths', () => {
    expect(isAllowedTransferPath('dist/app.js', vueMetadata)).toBe(true);
    expect(isAllowedTransferPath('apps/web/.output/app.js', vueMetadata)).toBe(true);
    expect(isAllowedTransferPath('preview-dist/index.html', vueMetadata)).toBe(true);
    expect(isAllowedTransferPath('src/app.js', vueMetadata)).toBe(false);
    expect(isAllowedTransferPath('dist/node_modules/app.js', vueMetadata)).toBe(false);
    expect(isAllowedTransferPath('../app.js', vueMetadata)).toBe(false);
    expect(isAllowedTransferPath('src/app.js', otherMetadata)).toBe(true);
    expect(isAllowedTransferPath('node_modules/app.js', otherMetadata)).toBe(false);
  });
});

describe('detectVueArtifactOutput', () => {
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
