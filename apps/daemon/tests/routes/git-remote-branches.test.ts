import { describe, expect, it } from 'vitest';
import {
  isSupportedGitRemoteUrl,
  parseGitLsRemoteBranches,
} from '../../src/routes/git-remote-branches.js';

describe('git remote branch route helpers', () => {
  it('parses only remote heads from git ls-remote output', () => {
    const stdout = [
      'abc123\trefs/heads/main',
      'def456\trefs/tags/v1.0.0',
      'abc789\trefs/heads/feature/search',
      'bcd123\trefs/heads/feature/hd_task-123',
      'bcd456\trefs/heads/feature/hdfoo',
      '',
    ].join('\n');

    expect(parseGitLsRemoteBranches(stdout)).toEqual([
      'main',
      'feature/search',
      'feature/hdfoo',
    ]);
  });

  it('accepts supported remote URL forms only', () => {
    expect(isSupportedGitRemoteUrl('https://gitlab.example.com/team/server.git')).toBe(true);
    expect(isSupportedGitRemoteUrl('git@gitlab.example.com:team/server.git')).toBe(true);
    expect(isSupportedGitRemoteUrl('file:///tmp/server.git')).toBe(false);
    expect(isSupportedGitRemoteUrl('')).toBe(false);
  });
});
