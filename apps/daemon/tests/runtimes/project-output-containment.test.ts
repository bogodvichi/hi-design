import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@open-design/contracts';

import {
  findProjectOutputDestructiveCommandViolation,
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

  it('activates only when both Git admin and output markers exist', async () => {
    const projectsRoot = await mkdtemp(path.join(tmpdir(), 'od-output-git-'));
    temporaryRoots.push(projectsRoot);
    const projectId = 'managed-project';
    const worktreeRoot = path.join(projectsRoot, projectId);
    const outputRoot = path.join(worktreeRoot, '.hidesign', projectId);
    const metadata = activeWorktreeMetadata();

    await expect(resolveProjectOutputContainmentRoot({
      projectsRoot,
      projectId,
      metadata,
      cwd: outputRoot,
    })).resolves.toBeNull();

    await mkdir(outputRoot, { recursive: true });
    await expect(resolveProjectOutputContainmentRoot({
      projectsRoot,
      projectId,
      metadata,
      cwd: outputRoot,
    })).resolves.toBeNull();

    await mkdir(path.join(worktreeRoot, '.git'), { recursive: true });
    await expect(resolveProjectOutputContainmentRoot({
      projectsRoot,
      projectId,
      metadata,
      cwd: outputRoot,
    })).resolves.toBe(outputRoot);
  });
});

describe('findProjectOutputContainmentViolation', () => {
  it('allows relative writes below the managed output directory', () => {
    const outputRoot = path.resolve('/projects/task/.hidesign/task');
    expect(findProjectOutputContainmentViolation(
      toolUse('Write', { file_path: 'assets/icon.png' }),
      outputRoot,
      outputRoot,
    )).toBeNull();
  });

  it('rejects absolute, traversal, and Git metadata writes', () => {
    const outputRoot = path.resolve('/projects/task/.hidesign/task');
    const worktreeRoot = path.resolve('/projects/task');
    const events = [
      toolUse('Write', { file_path: path.join(worktreeRoot, 'assets', 'icon.png') }),
      toolUse('Write', { file_path: '../escaped.html' }),
      toolUse('Edit', { file_path: path.join(worktreeRoot, '.git', 'HEAD') }),
      toolUse('MultiEdit', { path: path.join(worktreeRoot, 'README.md') }),
    ];

    for (const event of events) {
      expect(findProjectOutputContainmentViolation(event, outputRoot, outputRoot))
        .not.toBeNull();
    }
  });

  it('ignores non-write tools and unconfigured roots', () => {
    const outputRoot = path.resolve('/projects/task/.hidesign/task');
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
});

describe('findProjectOutputDestructiveCommandViolation', () => {
  it('blocks destructive Git commands before execution', () => {
    const commands = [
      'git clean -fd',
      'git reset --hard HEAD',
      'git push --force origin feature/hd/task',
      'git branch -D feature/hd/task',
      'git rebase origin/feature/hd/task',
      'git filter-repo --force',
      'git reflog expire --all',
      'git checkout -- .hidesign/task',
      'git restore .hidesign/task/index.html',
      'git rm -r assets',
      'git stash',
      'git worktree remove ../other',
    ];

    for (const command of commands) {
      expect(findProjectOutputDestructiveCommandViolation(
        { type: 'tool_use', name: 'Bash', input: { command } },
      )?.matchedOperation).toBeTruthy();
    }
  });

  it('blocks shell deletion in a managed output directory', () => {
    expect(findProjectOutputDestructiveCommandViolation({
      type: 'tool_use',
      name: 'Bash',
      input: { command: 'rm -rf .hidesign/task/assets' },
    })).toMatchObject({ matchedOperation: 'shell deletion inside the managed output directory' });
    expect(findProjectOutputDestructiveCommandViolation({
      type: 'tool_use',
      name: 'Bash',
      input: { command: 'Remove-Item -Recurse -Force .' },
    })).toMatchObject({ matchedOperation: 'shell deletion inside the managed output directory' });
  });

  it.each([
      'find .hidesign/task -name "*.html" -delete',
      'find . -name "*.tmp" -exec rm {} \\;',
      'git ls-files --others -z | xargs -0 rm --',
      'node -e "require(\'fs\').rmSync(\'.hidesign/task/index.html\')"',
      'python -c "import os; os.remove(\'.hidesign/task/index.html\')"',
      'mv .hidesign/task/index.html .hidesign/task/renamed.html',
      'Move-Item .hidesign/task/index.html .hidesign/task/renamed.html',
      'echo replace > .hidesign/task/index.html',
  ])('%s', (command) => {
      expect(findProjectOutputDestructiveCommandViolation({
        type: 'tool_use',
        name: 'Bash',
        input: { command },
      })?.matchedOperation).toBeTruthy();
  });

  it('allows normal tracking and MR commands', () => {
    const commands = [
      'git add --all -- .hidesign/task',
      'git commit -m "update deliverables"',
      'git push --set-upstream origin feature/hd/task',
      'git status --porcelain -- .hidesign/task',
      'echo append >> .hidesign/task/index.html',
    ];

    for (const command of commands) {
      expect(findProjectOutputDestructiveCommandViolation({
        type: 'tool_use',
        name: 'Bash',
        input: { command },
      })).toBeNull();
    }
  });

  it('ignores non-tool events and commands without shell input', () => {
    expect(findProjectOutputDestructiveCommandViolation(
      { type: 'tool_result', content: 'git clean' },
    )).toBeNull();
    expect(findProjectOutputDestructiveCommandViolation(
      { type: 'tool_use', name: 'Write', input: { file_path: 'index.html' } },
    )).toBeNull();
  });
});
