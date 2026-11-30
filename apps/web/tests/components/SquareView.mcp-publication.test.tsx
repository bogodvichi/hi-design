// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SquareView } from '../../src/components/SquareView';
import { I18nProvider } from '../../src/i18n';

const publication = vi.hoisted(() => ({ scope: 'public' }));
vi.mock('../../src/components/PublishDialog', () => ({
  PublishDialog: ({ onPublish }: { onPublish: (input: unknown) => Promise<void> }) => <button onClick={() => { void onPublish({
    label: 'Team MCP', description: 'Team description', config: '', resourceId: 'mcp-team',
    publicationScope: publication.scope,
    workspaceContext: {
      workspaceId: 'team', workspaceMemberId: 'team-member', workspaceType: 'team',
      role: 'owner', lifecycleState: 'active', memberStatus: 'active',
      permissions: { canShareProjects: true, canWriteSyncedFiles: true },
    },
  }); }}>Publish team MCP</button>,
}));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe('community MCP publication request', () => {
  it.each(['public', 'department:gxrj.xt'])('passes source identity and %s scope for independent copy creation', async (scope) => {
    publication.scope = scope;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/workspace/directory') return Response.json({ items: [{ workspaceId: 'personal', workspaceMemberId: 'personal-member', workspaceType: 'team', isDefaultTeam: true, memberStatus: 'active', lifecycleState: 'active' }] });
      if (url === '/api/community/resource-migrations') return Response.json({ items: [], readyCount: 0, blockedCount: 0 });
      if (url === '/api/mcp/servers') return Response.json({ servers: [] });
      if (url.startsWith('/api/workspace/mcp/cloud?')) return Response.json({ templates: [] });
      return Response.json({ ok: true });
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<I18nProvider initial="zh-CN"><SquareView tab="mcp" /></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: '新建发布' }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish team MCP' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/workspace/mcp/cloud/mcp-team/publish', expect.objectContaining({
      method: 'POST', headers: expect.objectContaining({ 'x-od-workspace-id': 'team', 'x-od-workspace-member-id': 'team-member' }),
      body: expect.stringContaining(`"publicationScope":"${scope}"`),
    })));
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/workspace/mcp/cloud')).toBe(false);
  });
});
