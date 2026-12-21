import { describe, expect, it } from 'vitest';
import type { ProjectGitContextFile } from '@open-design/contracts';

import {
  gitContextFileToWorkspaceFile,
  isGitContextFile,
  isGitContextPagePath,
  mergeGitContextFiles,
  workspaceFileSourceKey,
} from '../../../src/components/design-files/gitContextFiles';
import type { ProjectFile } from '../../../src/types';

function taskFile(name: string): ProjectFile {
  return {
    name,
    path: name,
    type: 'file',
    size: 10,
    mtime: 1,
    kind: 'html',
    mime: 'text/html',
  };
}

function runnerFile(relativePath: string): ProjectGitContextFile {
  return {
    relativePath,
    name: relativePath.split('/').at(-1) ?? relativePath,
    size: 20,
    mtime: 2,
  };
}

describe('mergeGitContextFiles', () => {
  it('keeps task files first and preserves runner directory structure', () => {
    const merged = mergeGitContextFiles(
      [taskFile('local/index.html')],
      [runnerFile('docs/home.html'), runnerFile('docs/about.html')],
      { caseInsensitivePaths: false },
    );

    expect(merged.map((file) => file.name)).toEqual([
      'local/index.html',
      'docs/home.html',
      'docs/about.html',
    ]);
    expect(merged.slice(1).every(isGitContextFile)).toBe(true);
  });

  it('lets an exact task path shadow its runner page', () => {
    const merged = mergeGitContextFiles(
      [taskFile('docs/home.html')],
      [runnerFile('docs/home.html'), runnerFile('docs/about.html')],
      { caseInsensitivePaths: false },
    );

    expect(merged.map((file) => file.name)).toEqual([
      'docs/home.html',
      'docs/about.html',
    ]);
    expect(isGitContextFile(merged[0]!)).toBe(false);
  });

  it('shadows case variants when the daemon filesystem is case-insensitive', () => {
    const merged = mergeGitContextFiles(
      [taskFile('Docs/HOME.html')],
      [runnerFile('docs/home.html'), runnerFile('docs/about.html')],
      { caseInsensitivePaths: true },
    );

    expect(merged.map((file) => file.name)).toEqual([
      'Docs/HOME.html',
      'docs/about.html',
    ]);
  });

  it('keeps case variants distinct on a case-sensitive daemon filesystem', () => {
    const merged = mergeGitContextFiles(
      [taskFile('Docs/HOME.html')],
      [runnerFile('docs/home.html')],
      { caseInsensitivePaths: false },
    );

    expect(merged.map((file) => file.name)).toEqual([
      'Docs/HOME.html',
      'docs/home.html',
    ]);
  });

  it('does not duplicate runner paths that differ only by separator spelling', () => {
    const merged = mergeGitContextFiles(
      [],
      [runnerFile('docs/home.html'), runnerFile('docs\\home.html')],
      { caseInsensitivePaths: false },
    );

    expect(merged).toHaveLength(1);
  });

  it('never surfaces non-page repository resources as runner cards', () => {
    const merged = mergeGitContextFiles(
      [],
      [
        runnerFile('docs/home.html'),
        runnerFile('docs/legacy.HTM'),
        runnerFile('docs/app.js'),
        runnerFile('docs/theme.css'),
        runnerFile('docs/logo.png'),
        runnerFile('docs/data.json'),
        runnerFile('docs'),
      ],
      { caseInsensitivePaths: false },
    );

    expect(merged.map((file) => file.name)).toEqual([
      'docs/home.html',
      'docs/legacy.HTM',
    ]);
  });
});

describe('isGitContextPagePath', () => {
  it('accepts page extensions in any case and separator spelling', () => {
    expect(isGitContextPagePath('docs/home.html')).toBe(true);
    expect(isGitContextPagePath('docs\\legacy.HTM')).toBe(true);
    expect(isGitContextPagePath('docs/home.html.bak')).toBe(false);
    expect(isGitContextPagePath('docs/app.js')).toBe(false);
    expect(isGitContextPagePath('docs/folder.html/asset.css')).toBe(false);
  });
});

describe('workspaceFileSourceKey', () => {
  it('gives task and runner bytes distinct identities at the same path', () => {
    const task = taskFile('docs/home.html');
    const runner = gitContextFileToWorkspaceFile(runnerFile('docs/home.html'));

    expect(workspaceFileSourceKey(task)).toBe('task:docs/home.html');
    expect(workspaceFileSourceKey(runner)).toBe('git-context:docs/home.html');
  });
});
