import { describe, expect, it } from 'vitest';

import {
  deriveGitRepositoryUrl,
  parseGitRepository,
  projectGitRepositoryKey,
  resolveGitRepositoryUrlEdit,
  toAutoAppendedGitSuffix,
} from '../../src/lib/git-repository';

describe('projectGitRepositoryKey', () => {
  it('matches SSH and HTTPS aliases while keeping hosts, namespaces and custom ports distinct', () => {
    const key = projectGitRepositoryKey('https://example.com/group/sub/repo.git');
    expect(projectGitRepositoryKey('git@EXAMPLE.com:group/sub/repo')).toBe(key);
    expect(projectGitRepositoryKey('ssh://git@example.com:22/group/sub/repo.git/')).toBe(key);
    expect(projectGitRepositoryKey('https://other.com/group/sub/repo.git')).not.toBe(key);
    expect(projectGitRepositoryKey('https://example.com/other/sub/repo.git')).not.toBe(key);
    expect(projectGitRepositoryKey('ssh://git@example.com:2222/group/sub/repo.git')).not.toBe(key);
  });
});

describe('parseGitRepository', () => {
  it('reads owner and name from https, ssh and scp-like addresses', () => {
    expect(parseGitRepository('https://iris.hikvision.com.cn/huidesign/platform/aibuilder.git'))
      .toEqual({ name: 'platform / aibuilder', provider: 'iris.hikvision.com.cn' });
    expect(parseGitRepository('ssh://git@gitlab.example.com/user/server.git'))
      .toEqual({ name: 'user / server', provider: 'GitLab' });
    expect(parseGitRepository('git@github.com:user/server'))
      .toEqual({ name: 'user / server', provider: 'GitHub' });
  });

  it('rejects inputs that are not repository addresses', () => {
    expect(parseGitRepository('')).toBeNull();
    expect(parseGitRepository('https://gitlab.example.com/user')).toBeNull();
    expect(parseGitRepository('http://gitlab.example.com/user/server.git')).toBeNull();
    expect(parseGitRepository('not a url')).toBeNull();
  });
});

describe('deriveGitRepositoryUrl', () => {
  it('appends the .git suffix to a repository address without one', () => {
    expect(deriveGitRepositoryUrl('https://iris.hikvision.com.cn/huidesign/platform/aibuilder'))
      .toBe('https://iris.hikvision.com.cn/huidesign/platform/aibuilder.git');
    expect(deriveGitRepositoryUrl('https://github.com/user/server'))
      .toBe('https://github.com/user/server.git');
  });

  it('keeps addresses that already carry the suffix', () => {
    expect(deriveGitRepositoryUrl('https://gitlab.example.com/user/server.git'))
      .toBe('https://gitlab.example.com/user/server.git');
    expect(deriveGitRepositoryUrl('https://gitlab.example.com/user/server.GIT'))
      .toBe('https://gitlab.example.com/user/server.GIT');
  });

  it('trims whitespace and trailing slashes', () => {
    expect(deriveGitRepositoryUrl('  https://gitlab.example.com/user/server/  '))
      .toBe('https://gitlab.example.com/user/server.git');
    expect(deriveGitRepositoryUrl('https://gitlab.example.com/user/server.git/'))
      .toBe('https://gitlab.example.com/user/server.git');
  });

  it('keeps the configured protocol for ssh addresses', () => {
    expect(deriveGitRepositoryUrl('git@iris.hikvision.com.cn:yebo/hi-design'))
      .toBe('git@iris.hikvision.com.cn:yebo/hi-design.git');
    expect(deriveGitRepositoryUrl('ssh://git@gitlab.example.com/user/server'))
      .toBe('ssh://git@gitlab.example.com/user/server.git');
  });

  it('leaves inputs that are not repository addresses unchanged', () => {
    expect(deriveGitRepositoryUrl('')).toBe('');
    expect(deriveGitRepositoryUrl('   ')).toBe('');
    expect(deriveGitRepositoryUrl('https://gitlab.example.com/user')).toBe('https://gitlab.example.com/user');
    expect(deriveGitRepositoryUrl('not a url')).toBe('not a url');
    expect(deriveGitRepositoryUrl('https://gitlab.example.com/user/server?ref_type=heads'))
      .toBe('https://gitlab.example.com/user/server?ref_type=heads');
  });

  it('leaves browser URLs of a repository page unchanged', () => {
    expect(deriveGitRepositoryUrl('https://iris.hikvision.com.cn/huidesign/platform/aibuilder/-/tree/dev'))
      .toBe('https://iris.hikvision.com.cn/huidesign/platform/aibuilder/-/tree/dev');
    expect(deriveGitRepositoryUrl('https://github.com/user/server/tree/main'))
      .toBe('https://github.com/user/server/tree/main');
    expect(deriveGitRepositoryUrl('https://gitee.com/user/server/src/branch/main'))
      .toBe('https://gitee.com/user/server/src/branch/main');
  });
});

describe('auto-appended .git suffix', () => {
  const base = 'https://iris.hikvision.com.cn/huidesign/platform/aibuilder';
  const derived = `${base}.git`;

  it('records only a suffix the derivation appended', () => {
    expect(toAutoAppendedGitSuffix(base, derived)).toEqual({ base, derived });
    expect(toAutoAppendedGitSuffix(derived, derived)).toBeNull();
    expect(toAutoAppendedGitSuffix(`${base}/`, derived)).toBeNull();
  });

  it('keeps the suffix while the field stays untouched', () => {
    const appended = toAutoAppendedGitSuffix(base, derived);
    expect(resolveGitRepositoryUrlEdit(derived, appended)).toEqual({ value: derived, appended });
  });

  it('replaces the suffix with characters typed behind it', () => {
    const appended = toAutoAppendedGitSuffix(base, derived);
    expect(resolveGitRepositoryUrlEdit(`${derived}-web`, appended))
      .toEqual({ value: `${base}-web`, appended: null });
    expect(resolveGitRepositoryUrlEdit(`${derived}/`, appended))
      .toEqual({ value: `${base}/`, appended: null });
    expect(resolveGitRepositoryUrlEdit(`${derived}.git`, appended))
      .toEqual({ value: derived, appended: null });
  });

  it('drops the suffix while it is being deleted', () => {
    const appended = toAutoAppendedGitSuffix(base, derived);
    expect(resolveGitRepositoryUrlEdit(`${base}.gi`, appended))
      .toEqual({ value: base, appended: null });
    expect(resolveGitRepositoryUrlEdit(base, appended))
      .toEqual({ value: base, appended: null });
  });

  it('keeps edits made elsewhere in the address', () => {
    const appended = toAutoAppendedGitSuffix(base, derived);
    expect(resolveGitRepositoryUrlEdit(`${base}x${'.git'}`, appended))
      .toEqual({ value: `${base}x.git`, appended: null });
    expect(resolveGitRepositoryUrlEdit('https://gitlab.example.com/user/server', appended))
      .toEqual({ value: 'https://gitlab.example.com/user/server', appended: null });
  });

  it('keeps the typed value when nothing was appended', () => {
    expect(resolveGitRepositoryUrlEdit(`${base}.git-web`, null))
      .toEqual({ value: `${base}.git-web`, appended: null });
  });
});
