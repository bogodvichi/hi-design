import { describe, expect, it } from 'vitest';

import { isActiveProjectGitWorktreeState } from '../src/api/projects.js';

describe('isActiveProjectGitWorktreeState', () => {
  it('treats missing state as legacy active metadata', () => {
    expect(isActiveProjectGitWorktreeState(undefined)).toBe(true);
    expect(isActiveProjectGitWorktreeState('active')).toBe(true);
  });

  it('does not treat deferred states as active', () => {
    expect(isActiveProjectGitWorktreeState('pending')).toBe(false);
    expect(isActiveProjectGitWorktreeState('switching')).toBe(false);
  });
});
