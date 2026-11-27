import type { TaskDependencySource, WorkspaceDirectoryItem } from '@open-design/contracts';
import { expect, it, vi } from 'vitest';
import { createTaskDependencyAccess } from '../src/collab/task-dependency-authority.js';

function fixture() {
  const member: WorkspaceDirectoryItem = { workspaceId: 'workspace-1', workspaceName: 'Team', workspaceType: 'team', workspaceMemberId: 'member-1', role: 'member', memberStatus: 'active', lifecycleState: 'active' };
  const source: TaskDependencySource = { provider: 'vela', authorityId: 'a'.repeat(64), workspaceId: member.workspaceId, resourceKind: 'plugin', resourceId: 'plugin-runtime', versionId: 'old-version' };
  const readDirectory = vi.fn(async () => ({ ok: true, items: [member] }));
  const readResources = vi.fn(async () => JSON.stringify({ resources: [{ id: source.resourceId, kind: source.resourceKind, publishedVersion: { id: 'new-version' } }] }));
  const access = createTaskDependencyAccess({ identity: () => 'account-a', authorityId: () => 'a'.repeat(64), readDirectory, readResources });
  return { member, source, readDirectory, readResources, access };
}

it('checks current membership and the exact independently shared resource, retaining an authorized old snapshot', async () => {
  const f = fixture();
  expect(await f.access.authorize(f.source)).toBe(true);
  expect(f.readResources).toHaveBeenCalledWith('workspace-1');
  f.readResources.mockResolvedValueOnce('{"resources":[]}');
  expect(await f.access.authorize(f.source)).toBe(false);
  expect(f.readResources).toHaveBeenCalledTimes(2);
});

it('shares overlapping checks for the same identity and source, then checks again after they settle', async () => {
  const f = fixture();
  type Directory = Awaited<ReturnType<typeof f.readDirectory>>;
  let deliverDirectory!: (value: Directory) => void;
  const directory = new Promise<Directory>(resolve => { deliverDirectory = resolve; });
  f.readDirectory.mockReturnValue(directory);
  const first = f.access.authorize(f.source);
  const second = f.access.authorize(f.source);
  const directoryReads = f.readDirectory.mock.calls.length;
  deliverDirectory({ ok: true, items: [f.member] });
  await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
  expect(directoryReads).toBe(1);

  f.readResources.mockResolvedValueOnce('{"resources":[]}');
  await expect(f.access.authorize(f.source)).resolves.toBe(false);
  expect(f.readResources).toHaveBeenCalledTimes(2);
});

it('does not reuse a snapshot against another provider endpoint or profile with coincident resource ids', async () => {
  const f = fixture();
  expect(await f.access.authorize({ ...f.source, authorityId: 'b'.repeat(64) })).toBe(false);
  expect(f.readDirectory).not.toHaveBeenCalled();
  expect(f.readResources).not.toHaveBeenCalled();
});

it.each(['removed', 'inactive-workspace', 'other-workspace', 'personal'] as const)('does not read resource content for %s membership', async reason => {
  const f = fixture();
  if (reason === 'removed') f.member.memberStatus = 'removed';
  if (reason === 'inactive-workspace') f.member.lifecycleState = 'deleted';
  if (reason === 'other-workspace') f.member.workspaceId = 'workspace-2';
  if (reason === 'personal') f.member.workspaceType = 'personal';
  expect(await f.access.authorize(f.source)).toBe(false);
  expect(f.readResources).not.toHaveBeenCalled();
});

it.each([
  { id: 'other-resource', kind: 'plugin', publishedVersion: { id: 'v1' } },
  { id: 'plugin-runtime', kind: 'skill', publishedVersion: { id: 'v1' } },
  { id: 'plugin-runtime', kind: 'plugin', publishedVersion: null },
  { id: 'plugin-runtime', kind: 'plugin', publishedVersion: { id: 'v1' }, deletedAt: '2026-11-20' },
])('rejects an unrelated, unpublished or removed resource: %j', async resource => {
  const f = fixture();
  f.readResources.mockResolvedValueOnce(JSON.stringify({ resources: [resource] }));
  expect(await f.access.authorize(f.source)).toBe(false);
});

it('does not turn authority outages or malformed listings into an authorized cached read', async () => {
  const f = fixture();
  f.readDirectory.mockResolvedValueOnce({ ok: false, items: [] });
  await expect(f.access.authorize(f.source)).rejects.toThrow('unavailable');
  f.readResources.mockResolvedValueOnce('invalid-json');
  await expect(f.access.authorize(f.source)).rejects.toThrow();
  f.readResources.mockResolvedValueOnce('{}');
  await expect(f.access.authorize(f.source)).rejects.toThrow('unavailable');
});
