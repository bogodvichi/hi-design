// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CommunityResourceMigration } from '../../src/components/CommunityResourceMigration';
import { I18nProvider } from '../../src/i18n';
import type { CommunityResourceMigrationPlan } from '@open-design/contracts';

const plan: CommunityResourceMigrationPlan = {
  planId: 'a'.repeat(64), readyCount: 1, blockedCount: 1,
  items: [{ resourceId: 'skill-1', kind: 'skill', title: 'Design Skill', sourceWorkspaceId: 'team', sourceOwnerMemberId: 'team-bob', ownerUsername: 'bob', targetWorkspaceId: 'personal', targetOwnerMemberId: 'personal-bob', department: { id: 'platform', name: '技术平台部' }, updatedAt: '1', status: 'ready', reason: null },
    { resourceId: 'mcp-1', kind: 'mcp', title: 'Unknown MCP', sourceWorkspaceId: 'team', sourceOwnerMemberId: 'team-unknown', ownerUsername: null, targetWorkspaceId: 'personal', targetOwnerMemberId: null, department: null, updatedAt: '1', status: 'blocked', reason: 'CREATOR_NOT_FOUND' }],
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
function mount(responsePlan = plan, status = 200) {
  let applied = false;
  const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') {
      if (status !== 200) return Response.json({ error: 'MIGRATION_PLAN_CHANGED' }, { status });
      applied = true;
      return Response.json({ migratedCount: 1, alreadyApplied: false });
    }
    return Response.json(applied ? { ...responsePlan, items: [], readyCount: 0, blockedCount: 0 } : responsePlan);
  });
  vi.stubGlobal('fetch', fetcher);
  render(<I18nProvider initial="zh-CN"><CommunityResourceMigration /></I18nProvider>);
  return fetcher;
}
it('previews creators and departments without automatically migrating; applies the exact reviewed plan', async () => {
  const fetcher = mount();
  fireEvent.click(await screen.findByRole('button', { name: '查看迁移清单' }));
  const dialog = screen.getByRole('dialog');
  expect(within(dialog).getByText('bob')).toBeTruthy();
  expect(within(dialog).getByText('技术平台部')).toBeTruthy();
  expect(within(dialog).getByText('创建者身份待确认')).toBeTruthy();
  expect(fetcher.mock.calls.every(([, init]) => !init?.method)).toBe(true);
  const refreshed = vi.fn();
  window.addEventListener('personal:skill-refresh', refreshed);
  try {
    fireEvent.click(within(dialog).getByRole('button', { name: '迁移可处理项' }));
    await screen.findByText('已迁移 1 项');
    expect(fetcher).toHaveBeenCalledWith('/api/community/resource-migrations', expect.objectContaining({ method: 'POST', body: JSON.stringify({ planId: plan.planId }) }));
    expect(refreshed).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  } finally { window.removeEventListener('personal:skill-refresh', refreshed); }
});
it('does not permit applying a plan containing only unresolved records', async () => {
  const fetcher = mount({ ...plan, readyCount: 0, items: [plan.items[1]!] });
  fireEvent.click(await screen.findByRole('button', { name: '查看迁移清单' }));
  expect(screen.getByRole('button', { name: '迁移可处理项' })).toBeDisabled();
  expect(fetcher.mock.calls).toHaveLength(1);
});
it('requires another review after the server rejects a changed plan', async () => {
  const fetcher = mount(plan, 409);
  fireEvent.click(await screen.findByRole('button', { name: '查看迁移清单' }));
  fireEvent.click(screen.getByRole('button', { name: '迁移可处理项' }));
  await screen.findByRole('alert');
  expect(screen.getByRole('button', { name: '迁移可处理项' })).toBeDisabled();
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '刷新清单' }));
  await waitFor(() => expect(screen.getByRole('button', { name: '迁移可处理项' })).not.toBeDisabled());
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});
