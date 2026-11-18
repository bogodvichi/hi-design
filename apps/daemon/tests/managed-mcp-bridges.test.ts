import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchAiResearchMcpToken, fetchHiMindMcpToken } from '../src/http/hdw.js';
import { writeSsoConfigFile } from '../src/http/hik_logins/hicoo.js';
import { buildOpenCodeMcpConfigContent, MCP_TEMPLATES } from '../src/mcp-config.js';
import {
  readProjectManagedMcpBridgeServerIds,
  replaceManagedMcpServersWithBridges,
  resolveActiveManagedMcpBridges,
  resolveManagedMcpBridgeServerIds,
  resolveRunManagedMcpBridges,
} from '../src/managed-mcp-bridges.js';
import { resolveMentionedMcpServerIds } from '../src/runtimes/external-mcp-bridge.js';

describe('managed MCP token issuance', () => {
  let dataDir: string | null = null;

  afterEach(async () => {
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
    dataDir = null;
  });

  it('gets a short-lived HiMind token for the device-bound OA user', async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'od-managed-mcp-'));
    writeSsoConfigFile(dataDir, {
      username: 'Alice',
      cookies: [{ name: 'oa_session', value: 'opaque-cookie', domain: 'oa.example' }],
      loginAt: Date.now(),
    });
    const post = vi.fn(async () => ({
      access_token: 'signed-user-jwt',
      token_type: 'Bearer',
      expires_in: 300,
    }));

    await expect(fetchHiMindMcpToken(dataDir, 'run-1', post)).resolves.toEqual({
      accessToken: 'signed-user-jwt',
      expiresIn: 300,
    });
    expect(post).toHaveBeenCalledWith(
      '/auth/himind/mcp-token',
      {
        username: 'alice',
        run_id: 'run-1',
        oa_cookies: [{ name: 'oa_session', value: 'opaque-cookie' }],
      },
    );
  });

  it('gets a short-lived AI research token from the ai-research endpoint', async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'od-managed-mcp-'));
    writeSsoConfigFile(dataDir, {
      username: 'Alice',
      cookies: [{ name: 'oa_session', value: 'opaque-cookie', domain: 'oa.example' }],
      loginAt: Date.now(),
    });
    const post = vi.fn(async () => ({
      access_token: 'signed-research-jwt',
      token_type: 'Bearer',
      expires_in: 300,
    }));

    await expect(fetchAiResearchMcpToken(dataDir, 'run-1', post)).resolves.toEqual({
      accessToken: 'signed-research-jwt',
      expiresIn: 300,
    });
    expect(post).toHaveBeenCalledWith(
      '/auth/ai-research/mcp-token',
      {
        username: 'alice',
        run_id: 'run-1',
        oa_cookies: [{ name: 'oa_session', value: 'opaque-cookie' }],
      },
    );
  });

  it('does not request a token without a valid OA session', async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'od-managed-mcp-'));
    const post = vi.fn();

    await expect(fetchHiMindMcpToken(dataDir, 'run-1', post)).resolves.toBeNull();
    await expect(fetchAiResearchMcpToken(dataDir, 'run-1', post)).resolves.toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it('does not misreport an upstream token rejection as a missing OA session', async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'od-managed-mcp-'));
    writeSsoConfigFile(dataDir, {
      username: 'Alice',
      cookies: [{ name: 'oa_session', value: 'opaque-cookie', domain: 'oa.example' }],
      loginAt: Date.now(),
    });
    const post = vi.fn(async () => null);

    await expect(fetchAiResearchMcpToken(dataDir, 'run-1', post)).rejects.toThrow(
      /central HDW service/i,
    );
  });

  it('rejects a malformed central token response instead of treating it as logged out', async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'od-managed-mcp-'));
    writeSsoConfigFile(dataDir, {
      username: 'Alice',
      cookies: [{ name: 'oa_session', value: 'opaque-cookie', domain: 'oa.example' }],
      loginAt: Date.now(),
    });
    const post = vi.fn(async () => ({
      access_token: '',
      token_type: 'Bearer',
      expires_in: 300,
    }));

    await expect(fetchHiMindMcpToken(dataDir, 'run-1', post)).rejects.toThrow(
      /token response.*invalid/i,
    );
  });
});

describe('managed MCP bridge substitution', () => {
  it.each([
    ['himind', 'himind'],
    ['fde-research-reports', 'ai-research'],
  ])('bridges a selected community %s connection without changing its installation id', (templateId, command) => {
    const server = {
      id: `cloud-${templateId}`,
      templateId,
      label: templateId,
      cloudResourceId: `published-${templateId}`,
      transport: 'http' as const,
      enabled: true,
      authMode: 'oauth' as const,
      url: MCP_TEMPLATES.find((template) => template.id === templateId)!.url!,
      headers: { Authorization: 'Bearer stale' },
    };
    const active = resolveRunManagedMcpBridges([server], [server.id], [server.id], {});
    expect(active).toEqual([{
      serverId: server.id,
      cliArgs: ['mcp', command],
      ...(command === 'ai-research' ? { env: { NODE_USE_SYSTEM_CA: '1' } } : {}),
    }]);
    expect(resolveActiveManagedMcpBridges([server], {})).toEqual(active);

    const injected = replaceManagedMcpServersWithBridges([server], active, {
      command: '/node', odBin: '/od',
    });
    const config = JSON.parse(buildOpenCodeMcpConfigContent(injected)!);
    expect(config.mcp[server.id]).toEqual({
      type: 'local',
      command: ['/node', '/od', 'mcp', command],
      environment: {
        ELECTRON_RUN_AS_NODE: '1',
        ...(command === 'ai-research' ? { NODE_USE_SYSTEM_CA: '1' } : {}),
      },
      enabled: true,
    });
    expect(JSON.stringify(config)).not.toContain('Bearer stale');
    expect(server.transport).toBe('http');
  });

  it.each(['himind', 'fde-research-reports'])('keeps unrelated or disabled %s community connections out of managed bridges', (templateId) => {
    const url = MCP_TEMPLATES.find((template) => template.id === templateId)!.url!;
    const server = { id: 'cloud-unrelated', templateId, transport: 'http' as const, enabled: true, url };
    const candidates = [
      { ...server, enabled: false },
      { ...server, templateId: 'unrelated' },
      { ...server, url: 'https://unrelated.example/mcp' },
      { ...server, url: `${url}/other` },
      { ...server, url: `${url}?other=1` },
      { ...server, transport: 'stdio' as const, command: 'node' },
    ];
    for (const candidate of candidates) {
      const active = resolveRunManagedMcpBridges([candidate], [candidate.id], [candidate.id], {});
      expect(active).toEqual([]);
      expect(replaceManagedMcpServersWithBridges([candidate], active, {
        command: '/node', odBin: '/od',
      })[0]).toBe(candidate);
    }
    expect(resolveRunManagedMcpBridges([], [server.id], [server.id], {})).toEqual([]);
  });

  it('discovers only configured managed ids from project .mcp.json', async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), 'od-project-mcp-'));
    try {
      await writeFile(path.join(projectDir, '.mcp.json'), JSON.stringify({
        mcpServers: {
          himind: {
            type: 'http',
            url: 'https://example.test/himind',
            headers: { Authorization: 'Bearer must-not-escape' },
          },
          untrusted: {
            command: '/tmp/untrusted-command',
          },
        },
      }));

      await expect(readProjectManagedMcpBridgeServerIds(projectDir, {}))
        .resolves.toEqual(new Set(['himind']));
    } finally {
      await rm(projectDir, { recursive: true, force: true });
    }
  });

  it('treats a missing or malformed project .mcp.json as no configured bridges', async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), 'od-project-mcp-'));
    try {
      await expect(readProjectManagedMcpBridgeServerIds(projectDir, {}))
        .resolves.toEqual(new Set());
      await writeFile(path.join(projectDir, '.mcp.json'), '{not-json');
      await expect(readProjectManagedMcpBridgeServerIds(projectDir, {}))
        .resolves.toEqual(new Set());
    } finally {
      await rm(projectDir, { recursive: true, force: true });
    }
  });

  it('resolves only the enabled managed servers as active bridges', () => {
    const servers = [
      { id: 'himind', transport: 'http' as const, enabled: true, authMode: 'none' as const, url: 'https://himind.example/mcp' },
      { id: 'fde-research-reports', transport: 'http' as const, enabled: false, authMode: 'none' as const, url: 'https://drw.example/api/research-mcp' },
      { id: 'other', transport: 'http' as const, enabled: true, authMode: 'none' as const, url: 'https://other.example/mcp' },
    ];

    const active = resolveActiveManagedMcpBridges(servers, {});
    expect(active).toEqual([{ serverId: 'himind', cliArgs: ['mcp', 'himind'] }]);
  });

  it('recognizes every managed default server id', () => {
    const ids = resolveManagedMcpBridgeServerIds({});
    expect(ids.has('himind')).toBe(true);
    expect(ids.has('fde-research-reports')).toBe(true);
  });

  it('recognizes explicit managed MCP mentions without matching email domains', () => {
    expect(resolveMentionedMcpServerIds(
      '@himind search this and @fde-research-reports compare it',
      ['himind', 'fde-research-reports'],
    )).toEqual(new Set(['himind', 'fde-research-reports']));
    expect(resolveMentionedMcpServerIds(
      'send it to user@himind before searching',
      ['himind'],
    )).toEqual(new Set());
  });

  it('activates a selected project-managed server without enabling stale unselected ids', () => {
    const active = resolveRunManagedMcpBridges(
      [{
        id: 'fde-research-reports',
        transport: 'http',
        enabled: true,
        url: 'https://drw.example/api/research-mcp',
      }],
      ['himind'],
      ['himind'],
      {},
    );
    expect(active.map((bridge) => bridge.serverId)).toEqual([
      'himind',
      'fde-research-reports',
    ]);

    const withoutSelection = resolveRunManagedMcpBridges([], ['himind'], [], {});
    expect(withoutSelection).toEqual([]);
  });

  it('replaces only the active managed remote servers with stdio bridges', () => {
    const servers = [
      {
        id: 'himind',
        transport: 'http' as const,
        enabled: true,
        authMode: 'none' as const,
        url: 'https://himind.example/mcp',
        headers: { 'X-Trace': 'kept', Authorization: 'Bearer stale' },
      },
      {
        id: 'fde-research-reports',
        transport: 'http' as const,
        enabled: true,
        // Existing installations may still carry the old OAuth marker. The
        // managed bridge must win by id and replace that stale auth mode.
        authMode: 'oauth' as const,
        url: 'https://drw.example/api/research-mcp',
      },
      {
        id: 'other',
        transport: 'http' as const,
        enabled: true,
        authMode: 'none' as const,
        url: 'https://other.example/mcp',
      },
    ];

    const active = resolveActiveManagedMcpBridges(servers, {});
    const injected = replaceManagedMcpServersWithBridges(servers, active, {
      command: '/node',
      odBin: '/od',
    });

    expect(injected[0]).toEqual({
      id: 'himind',
      transport: 'stdio',
      enabled: true,
      authMode: 'none',
      command: '/node',
      args: ['/od', 'mcp', 'himind'],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    });
    expect(injected[1]).toEqual({
      id: 'fde-research-reports',
      transport: 'stdio',
      enabled: true,
      authMode: 'none',
      command: '/node',
      args: ['/od', 'mcp', 'ai-research'],
      env: { ELECTRON_RUN_AS_NODE: '1', NODE_USE_SYSTEM_CA: '1' },
    });
    // Non-managed servers pass through untouched.
    expect(injected[2]).toBe(servers[2]);
    expect(servers[0]?.headers?.Authorization).toBe('Bearer stale');
  });

  it('fails closed when a managed server is not remote HTTP', () => {
    const servers = [
      { id: 'himind', transport: 'stdio' as const, enabled: true, command: 'node' },
    ];
    const active = [{ serverId: 'himind', cliArgs: ['mcp', 'himind'] }];
    expect(() => replaceManagedMcpServersWithBridges(servers, active, {
      command: '/node',
      odBin: '/od',
    })).toThrow(/HTTP or SSE/i);
  });
});
