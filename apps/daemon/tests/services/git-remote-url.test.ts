import { describe, expect, it } from 'vitest';

import { gitRemoteUrlAttempts, toHttpsGitRemoteUrl } from '../../src/services/git-remote-url.js';

describe('toHttpsGitRemoteUrl', () => {
  it('converts scp-like SSH addresses to HTTPS', () => {
    expect(toHttpsGitRemoteUrl('git@iris.hikvision.com.cn:yebo/hi-design.git'))
      .toBe('https://iris.hikvision.com.cn/yebo/hi-design.git');
    expect(toHttpsGitRemoteUrl('git@iris.hikvision.com.cn:huidesign/platform/aibuilder.git'))
      .toBe('https://iris.hikvision.com.cn/huidesign/platform/aibuilder.git');
  });

  it('keeps a single slash between host and path', () => {
    expect(toHttpsGitRemoteUrl('git@example.com:/team/repo.git'))
      .toBe('https://example.com/team/repo.git');
    expect(toHttpsGitRemoteUrl('git@[::1]:team/repo.git'))
      .toBe('https://[::1]/team/repo.git');
  });

  it('drops userinfo and the transport port from SSH URL forms', () => {
    expect(toHttpsGitRemoteUrl('ssh://git@iris.hikvision.com.cn:2222/yebo/hi-design.git'))
      .toBe('https://iris.hikvision.com.cn/yebo/hi-design.git');
    expect(toHttpsGitRemoteUrl('git+ssh://git@example.com/team/repo.git'))
      .toBe('https://example.com/team/repo.git');
    expect(toHttpsGitRemoteUrl('ssh+git://git@example.com/team/repo.git'))
      .toBe('https://example.com/team/repo.git');
  });

  it('leaves every non-SSH address untouched', () => {
    for (const value of [
      'https://example.com/team/repo.git',
      'https://example.com:8443/team/repo.git',
      'http://example.com/team/repo.git',
      'git://example.com/team/repo.git',
      'file:///tmp/server.git',
      'C:\\Users\\me\\remote.git',
      '/srv/git/remote.git',
      '../remote.git',
      '',
    ]) {
      expect(toHttpsGitRemoteUrl(value)).toBe(value);
    }
  });

  it('trims surrounding whitespace', () => {
    expect(toHttpsGitRemoteUrl('  git@example.com:team/repo.git  '))
      .toBe('https://example.com/team/repo.git');
  });
});

describe('gitRemoteUrlAttempts', () => {
  it('tries an SSH address first and its HTTPS form second', () => {
    expect(gitRemoteUrlAttempts('git@iris.hikvision.com.cn:yebo/hi-design.git')).toEqual([
      'git@iris.hikvision.com.cn:yebo/hi-design.git',
      'https://iris.hikvision.com.cn/yebo/hi-design.git',
    ]);
    expect(gitRemoteUrlAttempts('  ssh://git@example.com:2222/team/repo.git  ')).toEqual([
      'ssh://git@example.com:2222/team/repo.git',
      'https://example.com/team/repo.git',
    ]);
  });

  it('tries an address that is not SSH exactly once', () => {
    for (const value of [
      'https://example.com/team/repo.git',
      'http://example.com/team/repo.git',
      'git://example.com/team/repo.git',
      'file:///tmp/server.git',
      '/srv/git/remote.git',
    ]) {
      expect(gitRemoteUrlAttempts(value)).toEqual([value]);
    }
  });
});
