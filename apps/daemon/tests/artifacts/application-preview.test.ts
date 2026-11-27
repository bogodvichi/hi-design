import { expect, it } from 'vitest';
import { createApplicationPreviews } from '../../src/artifacts/application-preview.js';
import type { ProjectPreviewScopeDeps } from '../../src/server-context.js';

it('preserves an older immutable build lease when a new version reuses its scope', () => {
  const scopes = { validate: () => true, resolve: () => null, mint: () => 'new-version' } as unknown as ProjectPreviewScopeDeps;
  const previews = createApplicationPreviews({ scopes, daemonOrigin: () => 'http://127.0.0.1:17000' });
  const first = previews.prepare('task', 'old-version', `app/.od-preview/${'a'.repeat(64)}`, `app/.od-preview/${'a'.repeat(64)}/index.html`)!;
  const next = previews.prepare('task', 'old-version', `app/.od-preview/${'b'.repeat(64)}`, `app/.od-preview/${'b'.repeat(64)}/index.html`)!;
  expect(new URL(next.url).origin).toBe(new URL(first.url).origin);
  expect(new URL(first.url).searchParams.get('scope')).toBe('old-version');
  expect(new URL(next.url).searchParams.get('scope')).toBe('new-version');
});

it('keeps a stable origin per task/application/member without coupling it to a lease token', () => {
  const scopes: ProjectPreviewScopeDeps = {
    mint: () => 'unused', revoke: () => {}, expiresAt: () => Date.now() + 60_000,
    renew: () => Date.now() + 60_000, validate: () => true,
    resolve: (_task, scope) => ({ workspaceId: 'workspace', workspaceMemberId: scope.startsWith('member-a') ? 'member-a' : 'member-b' }),
  };
  const previews = createApplicationPreviews({ scopes, daemonOrigin: () => 'http://127.0.0.1:17000' });
  const origin = (scope: string, root = '.') => new URL(previews.prepare('task', scope, root, `${root === '.' ? '' : `${root}/`}index.html`)!.url).origin;
  expect(origin('member-a-lease-1')).toBe(origin('member-a-lease-2'));
  expect(origin('member-b-lease-1')).not.toBe(origin('member-a-lease-1'));
  expect(origin('member-a-lease-1', 'another-app')).not.toBe(origin('member-a-lease-1'));
  expect(origin('member-a-lease-1', `app/.od-preview/${'a'.repeat(64)}`))
    .toBe(origin('member-a-lease-2', `app/.od-preview/${'b'.repeat(64)}`));
});

it('uses a provisioned HTTPS preview domain for remote clients and rejects unsafe configuration', () => {
  const scopes = { validate: () => true, resolve: () => null } as unknown as ProjectPreviewScopeDeps;
  const previews = createApplicationPreviews({ scopes, daemonOrigin: () => 'http://127.0.0.1:17000', applicationOrigin: 'https://preview.example.net' });
  const result = previews.prepare('task', 'scope', '.', 'index.html')!;
  expect(new URL(result.url).hostname).toMatch(/^od-preview-[a-f0-9]{32}\.preview\.example\.net$/);
  expect(result.baseHref).toContain('/_od/scope/');
  expect(result.documentUrl).toBe('/api/projects/task/preview/scope/index.html');
  for (const origin of ['http://preview.example.net', 'https://user:password@preview.example.net', 'https://preview.example.net/path']) {
    expect(() => createApplicationPreviews({ scopes, daemonOrigin: () => 'http://127.0.0.1:17000', applicationOrigin: origin })).toThrow('HTTPS wildcard origin');
  }
});
