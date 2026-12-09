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
});

describe('findProjectOutputDestructiveCommandViolation', () => {
  it.each([
    ['win32', 'Write-Output "Please avoid Remove-Item here"'],
    ['win32', "Write-Output 'Remove-Item -LiteralPath example'"],
    ['win32', 'Write-Output "Remove-Item"'],
    ['linux', "printf '%s' 'please avoid rm here'"],
  ] as const)('ignores deletion examples in string arguments on %s', (platform, command) => {
    expect(findProjectOutputDestructiveCommandViolation(toolUse('bash', { command }), platform)).toBeNull();
  });

  it.each([
    ['win32', 'Write-Output "$(Remove-Item -LiteralPath index.html)"'],
    ['win32', "pwsh -Command 'Remove-Item -LiteralPath index.html'"],
    ['win32', '& "Remove-Item" -LiteralPath index.html'],
    ['linux', "bash -c 'rm index.html'"],
  ] as const)('still recognizes executable deletion on %s', (platform, command) => {
    expect(findProjectOutputDestructiveCommandViolation(toolUse('bash', { command }), platform))
      .toMatchObject({ matchedOperation: 'shell deletion inside the managed output directory' });
  });

  it('blocks destructive Git commands before execution', () => {
    const commands = [
      'git clean -fd',
      'git reset --hard HEAD',
      'git push --force origin feature/hd/task',
      'git branch -D feature/hd/task',
      'git rebase origin/feature/hd/task',
      'git filter-repo --force',
      'git reflog expire --all',
      'git checkout -- .',
      'git restore index.html',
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
      input: { command: 'rm -rf assets' },
    })).toMatchObject({ matchedOperation: 'shell deletion inside the managed output directory' });
    expect(findProjectOutputDestructiveCommandViolation({
      type: 'tool_use',
      name: 'Bash',
      input: { command: 'Remove-Item -Recurse -Force .' },
    })).toMatchObject({ matchedOperation: 'shell deletion inside the managed output directory' });
  });

  it.each([
      'find . -name "*.html" -delete',
      'find . -name "*.tmp" -exec rm {} \\;',
      'git ls-files --others -z | xargs -0 rm --',
      'node -e "require(\'fs\').rmSync(\'index.html\')"',
      'python -c "import os; os.remove(\'index.html\')"',
      'mv index.html renamed.html',
      'Move-Item index.html renamed.html',
      'echo replace > index.html',
  ])('%s', (command) => {
      expect(findProjectOutputDestructiveCommandViolation({
        type: 'tool_use',
        name: 'Bash',
        input: { command },
      })?.matchedOperation).toBeTruthy();
  });

  it('allows normal tracking and MR commands', () => {
    const commands = [
      'git add --all -- .',
      'git commit -m "update deliverables"',
      'git push --set-upstream origin feature/hd/task',
      'git status --porcelain -- .',
      'echo append >> index.html',
    ];

    for (const command of commands) {
      expect(findProjectOutputDestructiveCommandViolation({
        type: 'tool_use',
        name: 'Bash',
        input: { command },
      })).toBeNull();
    }
  });

  it.each([
    '& $env:OD_NODE_BIN $env:OD_BIN --help 2>&1 | Out-String',
    'git status --short --branch 2>&1',
    'pnpm.cmd install --frozen-lockfile 2>&1 | Tee-Object -FilePath "$env:OD_PROCESS_DIR/install.log"',
    'git status 1>&2',
  ])('allows diagnostic redirection: %s', (command) => {
    expect(findProjectOutputDestructiveCommandViolation(toolUse('Bash', { command }))).toBeNull();
  });

  it.each([
    ['win32', 'git sparse-checkout list 2>$null'],
    ['win32', 'git status 2>NUL'],
    ['win32', 'git status 2>"nul"'],
    ['linux', 'git status 2>/dev/null'],
    ['linux', 'git status 2> "/dev/null"'],
  ] as const)('allows null sinks on %s: %s', (platform, command) => {
    expect(findProjectOutputDestructiveCommandViolation(toolUse('Bash', { command }), platform)).toBeNull();
  });

  it.each(['git status >NUL', 'git status >$null'])('protects ordinary POSIX files named like Windows null sinks: %s', (command) => {
    expect(findProjectOutputDestructiveCommandViolation(toolUse('Bash', { command }), 'linux'))
      .toMatchObject({ matchedOperation: 'shell output truncation inside the managed output directory' });
  });

  it.each([
    'echo replace>index.html',
    'echo replace 2>&1 > index.html',
    'echo replace 2>&1>index.html',
    'echo replace 2>$null > index.html',
    'echo replace >$null.html',
    'echo replace >NUL.html',
    "echo replace >'$null'",
    'echo replace >&output.html',
  ])('still blocks file truncation after diagnostic redirection: %s', (command) => {
    expect(findProjectOutputDestructiveCommandViolation(toolUse('Bash', { command })))
      .toMatchObject({ matchedOperation: 'shell output truncation inside the managed output directory' });
  });

  it('allows the recorded Playwright path check with a quoted arrow', () => {
    const command = String.raw`$paths = @("source\node_modules\playwright","source\node_modules\playwright-core","$env:LOCALAPPDATA\ms-playwright"); foreach ($p in $paths) { "$p => $(Test-Path $p)" }; echo "--- global npm root ---"; if (Test-Path source\node_modules) { Get-ChildItem source\node_modules -Filter "playwright*" -Directory | Select-Object Name }`;
    expect(findProjectOutputDestructiveCommandViolation(toolUse('bash', { command }), 'win32')).toBeNull();
  });

  it.each([
    ['win32', 'Write-Output "path => exists"'],
    ['win32', "Write-Output 'path > exists'"],
    ['win32', 'Write-Output "say `"path > exists`""'],
    ['win32', "Write-Output 'it''s > here'"],
    ['win32', 'Write-Output path`>exists'],
    ['win32', 'Write-Output @"\nA "quoted > example"\n"@'],
    ['win32', "Write-Output @'\nA 'quoted > example'\n'@"],
    ['win32', 'Write-Output "$(Write-Output \'inner > text\') => result"'],
    ['linux', 'printf "%s" "path => exists"'],
    ['linux', "printf '%s' 'path > exists'"],
    ['linux', String.raw`printf '%s' "say \"path > exists\""`],
    ['linux', String.raw`echo path\>exists`],
    ['linux', 'printf "%s" "$(printf \'inner > text\') => result"'],
    ['linux', 'printf "%s" "`printf \'inner > text\'` => result"'],
    ['linux', "echo bash -c 'path > exists'"],
    ['linux', "bash -c 'printf \"path > exists\"'"],
    ['linux', `/bin/zsh -c "cat <<'END_OD_CHECK'\ncheck => passed\nEND_OD_CHECK"`],
    ['linux', `cat <<"INPUT"\ncheck => passed\nINPUT`],
  ] as const)('allows literal greater-than text on %s: %s', (platform, command) => {
    expect(findProjectOutputDestructiveCommandViolation(toolUse('bash', { command }), platform)).toBeNull();
  });

  it.each([
    ['win32', 'Write-Output "path => exists" > "index.html"'],
    ['win32', 'Write-Output "$(Write-Output x > index.html)"'],
    ['win32', 'Write-Output "$(Write-Output (Get-Date) > index.html)"'],
    ['win32', 'Write-Output @"\n$(Write-Output x > index.html)\n"@'],
    ['win32', "pwsh -Command 'Write-Output x > index.html'"],
    ['win32', "Write-Output 'it''s > here'; Write-Output x > index.html"],
    ['linux', 'printf "%s" "path => exists" > "index.html"'],
    ['linux', 'echo "$(printf x > index.html)"'],
    ['linux', 'echo "`printf x > index.html`"'],
    ['linux', "bash -c 'printf x > index.html'"],
    ['linux', '"bash" -c "printf x > index.html"'],
    ['linux', "env bash -lc 'printf x > index.html'"],
    ['linux', `cat <<'INPUT' > index.html\ncheck => passed\nINPUT`],
    ['linux', `cat <<'INPUT'\ncheck => passed\nINPUT\nprintf x > index.html`],
    ['linux', `sh <<'INPUT'\nprintf x > index.html\nINPUT`],
    ['win32', '& "pwsh.exe" -NoProfile -Command "Write-Output x > index.html"'],
    ['linux', String.raw`echo "safe \"quote\"" >index.html`],
  ] as const)('still detects executable redirection on %s: %s', (platform, command) => {
    expect(findProjectOutputDestructiveCommandViolation(toolUse('bash', { command }), platform))
      .toMatchObject({ matchedOperation: 'shell output truncation inside the managed output directory' });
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
