import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

import {
  branchCacheKey,
  gitContextCheckoutPath,
  gitContextRunnerPath,
  gitContextRunnersDir,
  legacyRepositoryObjectCachePath,
  repositoryCacheKey,
  repositoryObjectCachePath,
  resolveRepositoryObjectCachePath,
  sameRepositoryUrlForCache,
} from '../src/git-cache-paths.js';

it('treats an SSH address and its HTTPS form as the same repository', () => {
  expect(sameRepositoryUrlForCache(
    'git@iris.hikvision.com.cn:yebo/hi-design.git',
    'https://iris.hikvision.com.cn/yebo/hi-design.git',
  )).toBe(true);
  expect(sameRepositoryUrlForCache(
    'ssh://git@iris.hikvision.com.cn:2222/yebo/hi-design.git',
    'git@iris.hikvision.com.cn:yebo/hi-design.git',
  )).toBe(true);
  expect(sameRepositoryUrlForCache(
    'git@iris.hikvision.com.cn:yebo/hi-design.git',
    'https://iris.hikvision.com.cn:yebo/other.git',
  )).toBe(false);
  // The cache key stays on the configured address so existing caches and the
  // task worktrees pointing at them keep working.
  expect(repositoryCacheKey('git@iris.hikvision.com.cn:yebo/hi-design.git'))
    .not.toBe(repositoryCacheKey('https://iris.hikvision.com.cn/yebo/hi-design.git'));
});

it('derives short case-insensitive cache keys from normalized repository URLs and branches', () => {
  const repositoryUrl = 'https://example.com/team/repo.git';
  const repositoryKey = repositoryCacheKey(repositoryUrl);
  const branchKey = branchCacheKey('feature/chat-work');

  expect(repositoryKey).toMatch(/^[a-z2-7]{16}$/u);
  expect(branchKey).toMatch(/^[a-z2-7]{16}$/u);
  expect(repositoryCacheKey('https://example.com/team/repo')).toBe(repositoryKey);
  expect(branchCacheKey('  feature/chat-work  ')).toBe(branchKey);
  expect(repositoryCacheKey('https://example.com/team/other.git')).not.toBe(repositoryKey);
  expect(branchCacheKey('main')).not.toBe(branchKey);
  expect(gitContextCheckoutPath('data-root', repositoryUrl, 'main'))
    .toBe(path.join('data-root', 'git-context-cache', repositoryKey, branchCacheKey('main')));
});

it('places task-private runners below the shared repository directory', () => {
  const repositoryUrl = 'https://example.com/team/repo.git';
  const branch = 'feature/chat-work';
  const repositoryKey = repositoryCacheKey(repositoryUrl);
  const branchKey = branchCacheKey(branch);

  expect(gitContextRunnersDir('data-root', repositoryUrl, branch))
    .toBe(path.join('data-root', 'git-context-cache', repositoryKey, 'runners', branchKey));
  expect(gitContextRunnerPath('data-root', repositoryUrl, branch, 'task-1'))
    .toBe(path.join('data-root', 'git-context-cache', repositoryKey, 'runners', branchKey, 'task-1'));
  expect(gitContextRunnerPath('data-root', repositoryUrl, branch, 'task-2'))
    .not.toBe(gitContextRunnerPath('data-root', repositoryUrl, branch, 'task-1'));
});

it('rejects unsafe runner project ids', () => {
  for (const projectId of ['', '.', '..', '../escape', 'task/child', 'a'.repeat(129)]) {
    expect(() => gitContextRunnerPath('data-root', 'https://example.com/team/repo.git', 'main', projectId))
      .toThrow('invalid project id');
  }
});

it('keeps using an existing full-length object cache instead of moving it', async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'git-cache-legacy-'));
  const repositoryUrl = 'https://example.com/team/repo.git';
  try {
    const legacyPath = legacyRepositoryObjectCachePath(dataDir, repositoryUrl);
    await mkdir(legacyPath, { recursive: true });
    await expect(resolveRepositoryObjectCachePath(dataDir, repositoryUrl)).resolves.toBe(legacyPath);

    const shortPath = repositoryObjectCachePath(dataDir, repositoryUrl);
    await mkdir(shortPath, { recursive: true });
    await expect(resolveRepositoryObjectCachePath(dataDir, repositoryUrl)).resolves.toBe(shortPath);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it('places new object caches at the short path', async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'git-cache-short-'));
  try {
    const repositoryUrl = 'https://example.com/team/repo.git';
    await expect(resolveRepositoryObjectCachePath(dataDir, repositoryUrl))
      .resolves.toBe(repositoryObjectCachePath(dataDir, repositoryUrl));
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
