// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CloudMcpList } from '../../src/components/CloudMcpList';
import { I18nProvider } from '../../src/i18n';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function fixture() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === '/api/mcp/servers') return Response.json({ servers: [{ id: 'private-local', label: 'Private local MCP', transport: 'stdio', command: 'private', enabled: true }] });
    if (String(input).startsWith('/api/workspace/mcp/cloud?')) return Response.json({ templates: [
      { id: 'same-name', resourceId: 'mcp-team', label: 'Team MCP', transport: 'http', url: 'https://mcp.example',
        publicationSourceType: 'reference', communitySourceResourceId: 'source-mcp', ownerMemberId: 'team-member', homeWorkspaceId: 'team', homeWorkspaceMemberId: 'team-member', homeWorkspaceType: 'team', canManage: true },
      { id: 'same-name', resourceId: 'mcp-other', label: 'Other MCP', transport: 'http', ownerMemberId: 'other', canManage: false },
    ] });
    return Response.json({ ok: true });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<I18nProvider initial="zh-CN"><CloudMcpList workspaceId="personal" workspaceMemberId="personal-member" workspaceType="team" mode="square" scope="public" /></I18nProvider>);
  return fetchMock;
}
describe('public MCP catalog', () => {
  it('retains same-name public resources from different workspaces and excludes private local MCPs', async () => {
    fixture();
    expect(await screen.findByText('Team MCP')).toBeTruthy();
    expect(screen.getByText('Other MCP')).toBeTruthy();
    expect(screen.queryByText('Private local MCP')).toBeNull();
  });
  it('only exposes cancellation and manual update for a reference, never deletion', async () => {
    const fetchMock = fixture();
    const title = await screen.findByText('Team MCP');
    fireEvent.click(title.closest('article')!.querySelector('button')!);
    expect(screen.queryByRole('menuitem', { name: '删除' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: '更新发布' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: '取消发布' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/你可以在「我的发布」中再次发布/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消发布' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/workspace/mcp/cloud/mcp-team/unpublish',
      expect.objectContaining({ method: 'POST', headers: expect.objectContaining({
        'x-od-workspace-id': 'team', 'x-od-workspace-member-id': 'team-member',
      }) })));
  });
  it('updates the publication snapshot without changing source identity', async () => {
    const fetchMock = fixture();
    const title = await screen.findByText('Team MCP');
    fireEvent.click(title.closest('article')!.querySelector('button')!);
    fireEvent.click(screen.getByRole('menuitem', { name: '更新发布' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/workspace/mcp/cloud/mcp-team/update-publication',
      expect.objectContaining({ method: 'POST' })));
  });
});

it('ignores a slower All response after switching to the department range', async () => {
  let finishAll!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/api/workspace/mcp/cloud?')) {
      if (url.includes('range=department')) return Response.json({ templates: [{ id: 'dept', resourceId: 'dept', label: 'Department MCP', transport: 'http' }] });
      return new Promise<Response>(resolve => { finishAll = resolve; });
    }
    return Response.json({ servers: [] });
  }));
  const props = { workspaceId: 'personal', workspaceMemberId: 'member', workspaceType: 'team', mode: 'square', scope: 'community' } as const;
  const { rerender } = render(<I18nProvider initial="zh-CN"><CloudMcpList {...props} communityRange="all" /></I18nProvider>);
  await waitFor(() => expect(finishAll).toBeTypeOf('function'));
  rerender(<I18nProvider initial="zh-CN"><CloudMcpList {...props} communityRange="department" /></I18nProvider>);
  await screen.findByText('Department MCP');
  finishAll(Response.json({ templates: [{ id: 'all', resourceId: 'all', label: 'All MCP', transport: 'http' }] }));
  await waitFor(() => expect(screen.queryByText('All MCP')).toBeNull());
  expect(screen.getByText('Department MCP')).toBeTruthy();
});
