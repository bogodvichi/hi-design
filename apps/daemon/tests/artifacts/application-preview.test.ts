import { expect, it } from 'vitest';
import { createApplicationPreviews } from '../../src/artifacts/application-preview.js';
import type { ProjectPreviewScopeDeps } from '../../src/server-context.js';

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
});
