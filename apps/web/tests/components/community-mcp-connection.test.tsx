// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../src/i18n';
import { CloudMcpList } from '../../src/components/CloudMcpList';
import { AddMcpDialog } from '../../src/components/AddMcpDialog';
import { ToastProvider } from '../../src/components/ToastProvider';
import type { WorkspaceCollabContext } from '@open-design/contracts';

vi.mock('../../src/collab/useCommunityWorkspaceContext', () => ({ useCommunityWorkspaceContext: () => ({ context: null, loading: false }) }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const item = { resourceId: 'resource', id: 'template', label: 'Example MCP', transport: 'http', authMode: 'oauth',
  url: 'https://example.invalid/mcp', ownerMemberId: 'publisher', homeWorkspaceId: 'publisher-home', createdAt: '', updatedAt: '' };

it('connects an OAuth-capable MCP in one click without probing, authorizing or opening a check dialog', async () => {
  let installed = false;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/mcp/servers') return Response.json({ servers: installed ? [{ id: 'local', cloudResourceId: 'resource', cloudHomeWorkspaceId: 'publisher-home', enabled: true }] : [] });
    if (url.includes('/install') && init?.method === 'POST') { installed = true; return Response.json({ installed: true, serverId: 'local' }); }
    if (url.includes('/stats/')) return Response.json({});
    if (url.startsWith('/api/workspace/mcp/cloud?')) return Response.json({ templates: [item] });
    throw new Error('Unexpected request: ' + url);
  });
  vi.stubGlobal('fetch', fetcher);
  render(<I18nProvider initial="zh-CN"><ToastProvider><CloudMcpList workspaceId="home" workspaceMemberId="member" workspaceType="team" mode="square" scope="community" /></ToastProvider></I18nProvider>);
  fireEvent.click(await screen.findByRole('button', { name: '连接' }));
  expect(await screen.findByRole('button', { name: '已连接' })).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(fetcher.mock.calls.some(([url]) => /\/probe$|\/oauth\//.test(String(url)))).toBe(false);
});

it('keeps JSON credentials local and retries a failed installation without recreating its saved cloud source', async () => {
  let installs = 0;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/check?')) return Response.json({ exists: false });
    if (url.includes('/install')) {
      expect(JSON.parse(String(init?.body)).credentials.headers.Authorization).toBe('synthetic-local-value');
      return ++installs === 1 ? Response.json({ error: 'temporary' }, { status: 503 }) : Response.json({ installed: true, serverId: 'local' });
    }
    return Response.json({ template: { id: 'template', resourceId: 'resource', label: 'Example MCP', transport: 'http' } });
  });
  vi.stubGlobal('fetch', fetcher);
  const onAdded = vi.fn();
  const context = { workspaceId: 'home', workspaceMemberId: 'member', workspaceType: 'team', role: 'owner', lifecycleState: 'active', memberStatus: 'active', permissions: {} } as WorkspaceCollabContext;
  render(<I18nProvider initial="zh-CN"><ToastProvider><AddMcpDialog open onClose={vi.fn()} onAdded={onAdded} workspaceContext={context} /></ToastProvider></I18nProvider>);
  fireEvent.change(screen.getByRole('textbox', { name: 'MCP 名称' }), { target: { value: 'Example MCP' } });
  fireEvent.change(screen.getByRole('textbox', { name: '完整 JSON 配置' }), { target: { value: JSON.stringify({ type: 'http', url: 'https://example.invalid/mcp', headers: { Authorization: 'synthetic-local-value' } }) } });
  fireEvent.click(screen.getByRole('button', { name: '确认' }));
  await screen.findByRole('alert');
  expect(onAdded).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '确认' }));
  await waitFor(() => expect(onAdded).toHaveBeenCalledWith(expect.objectContaining({ id: 'local' })));
  expect(fetcher.mock.calls.filter(([url, init]) => String(url) === '/api/workspace/mcp/cloud' && init?.method === 'POST')).toHaveLength(1);
  expect(fetcher.mock.calls.some(([url]) => /\/probe$|\/oauth\//.test(String(url)))).toBe(false);
});

it('ignores a late install reply after leaving the page', async () => {
  let finish!: (response: Response) => void;
  let signal!: AbortSignal;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/install')) { signal = init!.signal!; return new Promise<Response>(resolve => { finish = resolve; }); }
    return Response.json(url === '/api/mcp/servers' ? { servers: [] } : { templates: [item] });
  });
  vi.stubGlobal('fetch', fetcher);
  const view = render(<I18nProvider initial="zh-CN"><ToastProvider><CloudMcpList workspaceId="home" workspaceMemberId="member" workspaceType="team" mode="square" scope="community" /></ToastProvider></I18nProvider>);
  fireEvent.click(await screen.findByRole('button', { name: '连接' }));
  await waitFor(() => expect(signal).toBeDefined()); view.unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => finish(Response.json({ installed: true, serverId: 'late-server' })));
  expect(fetcher.mock.calls.some(([url]) => /\/probe$|\/oauth\//.test(String(url)))).toBe(false);
});
