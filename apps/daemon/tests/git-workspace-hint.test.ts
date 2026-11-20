import { describe, expect, it } from 'vitest';
import path from 'node:path';
import type { ProjectMetadata } from '@open-design/contracts';
import {
  renderDefaultGitWorkspaceHint,
  resolveDefaultGitWorkspaceDir,
} from '../src/git-workspace-hint.js';

describe('renderDefaultGitWorkspaceHint', () => {
  it('pins checkout to the gitlabs directory named by workspace_git_refs id', () => {
    const metadata = {
        kind: 'prototype',
        defaultGitBranch: {
          repositoryUrl: 'https://example.com/team/repo.git',
          branch: 'release/1.2',
          gitRefId: '42',
        },
    } as unknown as ProjectMetadata;
    const hint = renderDefaultGitWorkspaceHint(
      metadata,
      'C:\\oda-data\\root',
    );

    expect(hint).toContain(JSON.stringify(path.join('C:\\oda-data\\root', 'gitlabs', '42')));
    expect(hint).toContain('release/1.2');
    expect(hint).toContain('workspace_git_refs row id "42"');
    expect(hint).toContain('highest-priority repository context');
    expect(hint).toContain('Do not create another clone');
  });

  it('resolves the exact daemon-owned workspace directory', () => {
    const metadata = {
      kind: 'prototype',
      defaultGitBranch: {
        repositoryUrl: 'https://example.com/team/repo.git',
        branch: 'main',
        gitRefId: '42',
      },
    };
    expect(resolveDefaultGitWorkspaceDir(metadata, '/data/root')).toBe(
      path.join('/data/root', 'gitlabs', '42'),
    );
    expect(resolveDefaultGitWorkspaceDir({ kind: 'prototype' }, '/data/root')).toBeNull();
  });

  it('does not emit a rule when the branch has no usable git ref id', () => {
    expect(renderDefaultGitWorkspaceHint(
      {
        kind: 'prototype',
        defaultGitBranch: {
          repositoryUrl: 'https://example.com/team/repo.git',
          branch: 'main',
        },
      },
      '/data',
    )).toBe('');
  });
});
