// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { ChatComposer } from '../../src/components/ChatComposer';
import { flushMounts } from '../helpers/lexical-composer';

const state = vi.hoisted(() => ({ workspace: null as WorkspaceCollabContext | null }));
vi.mock('../../src/collab/collab-context', async (original) => {
  const actual = await original<typeof import('../../src/collab/collab-context')>();
  return { ...actual, useProjectCollabContext: () => ({ ...actual.useProjectCollabContext(), workspaceContext: state.workspace }) };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('keeps a disconnected community MCP disconnected when reopening a conversation that referenced it', async () => {
  state.workspace = { workspaceId: 'team-project', workspaceMemberId: 'alice-team', workspaceType: 'team', role: 'owner', lifecycleState: 'active', memberStatus: 'active', permissions: {} } as WorkspaceCollabContext;
  const existing = { id: 'other-server', label: 'Other MCP', transport: 'http', url: 'https://example.invalid/other', enabled: true };
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === '/api/mcp/servers') {
      return Response.json({ servers: init?.method === 'PUT' ? JSON.parse(String(init.body)).servers : [existing], templates: [] });
    }
    return Response.json({ skills: [], plugins: [], servers: [], templates: [] });
  });
  vi.stubGlobal('fetch', fetcher);
  render(<ChatComposer projectId="project" projectFiles={[]} streaming={false} onEnsureProject={async () => 'project'} onSend={vi.fn()} onStop={vi.fn()} skills={[]}
    projectMetadata={{ kind: 'prototype', usedMcpIds: ['disconnected-community-mcp'], contextMcpServers: [{ id: 'disconnected-community-mcp', label: 'Disconnected MCP', transport: 'http', url: 'https://example.invalid/disconnected' }] }} />);
  await flushMounts();
  await flushMounts();
  const writes = fetcher.mock.calls.filter(([input, init]) => String(input) === '/api/mcp/servers' && init?.method === 'PUT');
  expect(writes, 'Opening history must not reconnect a community MCP that the current account disconnected').toHaveLength(0);
});
