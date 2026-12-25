import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { gitPlatformDataRoots } from '../src/git-cache-paths.js';
import { resolveWritableLinkedDir } from '../src/services/linked-dir-access-requests.js';

describe('resolveWritableLinkedDir', () => {
  let dataDir: string;

  afterEach(() => {
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  it('permits only task-owned runtime roots inside daemon data', () => {
    dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'od-linked-dir-')));
    const gitPlatformRoots = gitPlatformDataRoots(dataDir);
    for (const gitPlatformRoot of gitPlatformRoots) mkdirSync(gitPlatformRoot, { recursive: true });
    const runtimeRoot = join(dataDir, 'git-context-cache', 'runners', 'branch', 'task');
    mkdirSync(runtimeRoot, { recursive: true });
    const otherDataDir = join(dataDir, 'memory');
    mkdirSync(otherDataDir, { recursive: true });

    expect(resolveWritableLinkedDir(runtimeRoot, dataDir)).toEqual({
      error: 'linked dir cannot overlap daemon data',
    });
    expect(resolveWritableLinkedDir(runtimeRoot, dataDir, [runtimeRoot])).toEqual({
      canonical: runtimeRoot,
    });
    for (const gitPlatformRoot of gitPlatformRoots) {
      expect(resolveWritableLinkedDir(gitPlatformRoot, dataDir, gitPlatformRoots)).toEqual({
        canonical: gitPlatformRoot,
      });
    }
    const nestedRuntimeDir = join(runtimeRoot, 'preview-only');
    mkdirSync(nestedRuntimeDir, { recursive: true });
    expect(resolveWritableLinkedDir(nestedRuntimeDir, dataDir, [runtimeRoot])).toEqual({
      canonical: nestedRuntimeDir,
    });
    expect(resolveWritableLinkedDir(otherDataDir, dataDir, [runtimeRoot])).toEqual({
      error: 'linked dir cannot overlap daemon data',
    });
  });
});
