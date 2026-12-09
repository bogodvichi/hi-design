import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@open-design/contracts';

import {
  findProjectOutputContainmentViolation,
  resolveProjectOutputContainmentRoot,
} from '../../src/runtimes/project-output-containment.js';

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, {
    recursive: true,
    force: true,
  })));
});

function activeWorktreeMetadata(): ProjectMetadata {
  return {
    kind: 'prototype',
    defaultGitBranch: {
      repositoryUrl: 'https://example.com/team/repo.git',
      branch: 'feature/one',
    },
  } as unknown as ProjectMetadata;
}

function toolUse(name: string, input: unknown) {
  return { type: 'tool_use', name, input };
}

describe('resolveProjectOutputContainmentRoot', () => {
  it('keeps a plain project writable without Git markers', async () => {
    const projectsRoot = await mkdtemp(path.join(tmpdir(), 'od-output-plain-'));
    temporaryRoots.push(projectsRoot);
    const projectId = 'plain-project';
    const cwd = path.join(projectsRoot, projectId);
    await mkdir(cwd, { recursive: true });

    await expect(resolveProjectOutputContainmentRoot({
      projectsRoot,
      projectId,
      metadata: { kind: 'prototype' } as unknown as ProjectMetadata,
      cwd,
    })).resolves.toBeNull();
  });

  it('activates only when the task root contains Git admin metadata', async () => {
    const projectsRoot = await mkdtemp(path.join(tmpdir(), 'od-output-git-'));
    temporaryRoots.push(projectsRoot);
    const projectId = 'managed-project';
    const worktreeRoot = path.join(projectsRoot, projectId);
    const metadata = activeWorktreeMetadata();

    await expect(resolveProjectOutputContainmentRoot({
      projectsRoot,
      projectId,
      metadata,
      cwd: worktreeRoot,
    })).resolves.toBeNull();

    await expect(resolveProjectOutputContainmentRoot({
      projectsRoot,
      projectId,
      metadata,
      cwd: worktreeRoot,
    })).resolves.toBeNull();

    await mkdir(path.join(worktreeRoot, '.git'), { recursive: true });
    await expect(resolveProjectOutputContainmentRoot({
      projectsRoot,
      projectId,
      metadata,
      cwd: worktreeRoot,
    })).resolves.toBe(worktreeRoot);
  });
});

describe('findProjectOutputContainmentViolation', () => {
  it('allows relative writes below the managed output directory', () => {
    const outputRoot = path.resolve('/projects/task');
    expect(findProjectOutputContainmentViolation(
      toolUse('Write', { file_path: 'assets/icon.png' }),
      outputRoot,
      outputRoot,
    )).toBeNull();
  });

  it('rejects absolute, traversal, and Git metadata writes', () => {
    const outputRoot = path.resolve('/projects/task');
    const outsideRoot = path.resolve('/projects/other-task');
    const events = [
      toolUse('Write', { file_path: path.join(outsideRoot, 'assets', 'icon.png') }),
      toolUse('Write', { file_path: '../escaped.html' }),
      toolUse('Edit', { file_path: path.join(outputRoot, '.git', 'HEAD') }),
      toolUse('Edit', { file_path: path.join(outputRoot, '.file-versions', 'snapshot.json') }),
    ];

    for (const event of events) {
      expect(findProjectOutputContainmentViolation(event, outputRoot, outputRoot))
        .not.toBeNull();
    }
  });

  it('ignores non-write tools and unconfigured roots', () => {
    const outputRoot = path.resolve('/projects/task');
    expect(findProjectOutputContainmentViolation(
      toolUse('Bash', { command: 'echo x > ../outside.html' }),
      outputRoot,
      outputRoot,
    )).toBeNull();
    expect(findProjectOutputContainmentViolation(
      toolUse('Write', { file_path: '../outside.html' }),
      null,
      outputRoot,
    )).toBeNull();
  });

  it('allows writes in an extra writable root but still protects its Git metadata', () => {
    const outputRoot = path.resolve('/projects/task');
    const runtimeRoot = path.resolve('/data/git-context-cache/repo/branch');
    expect(findProjectOutputContainmentViolation(
      toolUse('Write', { file_path: path.join(runtimeRoot, 'src', 'main.ts') }),
      outputRoot,
      outputRoot,
      [runtimeRoot],
    )).toBeNull();
    expect(findProjectOutputContainmentViolation(
      toolUse('Edit', { file_path: path.join(runtimeRoot, '.git', 'HEAD') }),
      outputRoot,
      outputRoot,
      [runtimeRoot],
    )).not.toBeNull();
  });
});
