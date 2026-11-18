import { describe, expect, it } from 'vitest';
import { resolveHdwAddress } from '../src/http/hdw-constants.js';
import { MCP_TEMPLATES } from '../src/mcp-config.js';

import {
  normalizeRunToolBundleForRun,
  parseRunToolBundleForRequest,
  resolveExternalMcpServersForRun,
  summarizeRunToolBundle,
  validateRunToolBundleForAgent,
} from '../src/run-tool-bundle.js';

describe('run-scoped tool bundles', () => {
  it.each(['himind', 'fde-research-reports'])('allows community %s bridges for stdio-only ACP runtimes', (templateId) => {
    const bundle = normalizeRunToolBundleForRun({ mcpServers: [{
      id: `cloud-${templateId}`,
      templateId,
      cloudResourceId: `published-${templateId}`,
      transport: 'http',
      url: MCP_TEMPLATES.find((template) => template.id === templateId)!.url!,
    }] });
    expect(validateRunToolBundleForAgent(bundle, {
      id: 'hermes', name: 'Hermes', externalMcpInjection: 'acp-merge',
    })).toEqual({ ok: true });
    bundle.mcpServers[0]!.url = 'https://unrelated.example/mcp';
    expect(validateRunToolBundleForAgent(bundle, {
      id: 'hermes', name: 'Hermes', externalMcpInjection: 'acp-merge',
    }).ok).toBe(false);
  });

  it('sanitizes MCP servers onto the run and redacts spawn-only details in summaries', () => {
    const bundle = normalizeRunToolBundleForRun({
      mcpServers: [
        {
          id: 'local-tools',
          label: 'Local tools',
          transport: 'stdio',
          command: 'node',
          args: ['server.js', '--token=secret'],
          env: { API_TOKEN: 'secret' },
        },
        {
          id: 'remote-tools',
          transport: 'http',
          url: 'https://example.test/mcp',
          headers: { Authorization: 'Bearer secret' },
        },
        {
          id: '../bad',
          transport: 'stdio',
          command: 'node',
        },
      ],
    });

    expect(bundle.mcpServers).toHaveLength(2);
    expect(bundle.mcpServers[0]).toMatchObject({
      id: 'local-tools',
      command: 'node',
      env: { API_TOKEN: 'secret' },
    });

    const summary = summarizeRunToolBundle(bundle);
    expect(summary).toEqual({
      mcpServers: [
        {
          id: 'local-tools',
          label: 'Local tools',
          transport: 'stdio',
          enabled: true,
        },
        {
          id: 'remote-tools',
          transport: 'http',
          enabled: true,
          authMode: 'oauth',
        },
      ],
    });
    expect(JSON.stringify(summary)).not.toContain('secret');
    expect(JSON.stringify(summary)).not.toContain('server.js');
  });

  it('uses only run-scoped MCP servers in sandbox mode', () => {
    const persistedServers = normalizeRunToolBundleForRun({
      mcpServers: [
        {
          id: 'persisted',
          transport: 'http',
          url: 'https://persisted.example.test/mcp',
        },
      ],
    }).mcpServers;
    const runScopedServers = normalizeRunToolBundleForRun({
      mcpServers: [
        {
          id: 'run-only',
          transport: 'stdio',
          command: 'node',
          args: ['run-tool.js'],
        },
      ],
    }).mcpServers;

    const selection = resolveExternalMcpServersForRun({
      persistedServers,
      runScopedServers,
      sandboxMode: true,
    });

    expect(selection.enabledServers.map((server) => server.id)).toEqual(['run-only']);
    expect([...selection.persistedTokenServerIds]).toEqual([]);
  });

  it('rejects malformed run-scoped MCP server entries for request payloads', () => {
    expect(parseRunToolBundleForRequest('bad')).toEqual({
      ok: false,
      message: 'toolBundle must be an object',
    });
    expect(parseRunToolBundleForRequest({ mcpServers: 'bad' })).toEqual({
      ok: false,
      message: 'toolBundle.mcpServers must be an array',
    });
    expect(parseRunToolBundleForRequest({
      mcpServers: [
        {
          id: 'missing-command',
          transport: 'stdio',
        },
      ],
    })).toEqual({
      ok: false,
      message: 'toolBundle.mcpServers[0] is invalid',
    });
    expect(parseRunToolBundleForRequest({
      mcpServers: [
        {
          id: 'dup',
          transport: 'stdio',
          command: 'node',
        },
        {
          id: 'dup',
          transport: 'http',
          url: 'https://example.test/mcp',
        },
      ],
    })).toEqual({
      ok: false,
      message: 'toolBundle.mcpServers[1] duplicates server id "dup"',
    });
  });

  it('lets a run-scoped server override persisted config without inheriting persisted tokens', () => {
    const persistedServers = normalizeRunToolBundleForRun({
      mcpServers: [
        {
          id: 'shared',
          transport: 'http',
          url: 'https://persisted.example.test/mcp',
        },
        {
          id: 'persisted-only',
          transport: 'http',
          url: 'https://persisted-only.example.test/mcp',
        },
      ],
    }).mcpServers;
    const runScopedServers = normalizeRunToolBundleForRun({
      mcpServers: [
        {
          id: 'shared',
          transport: 'http',
          url: 'https://run.example.test/mcp',
          headers: { Authorization: 'Bearer run-token' },
        },
      ],
    }).mcpServers;

    const selection = resolveExternalMcpServersForRun({
      persistedServers,
      runScopedServers,
      sandboxMode: false,
    });

    expect(selection.enabledServers).toHaveLength(2);
    expect(selection.enabledServers.find((server) => server.id === 'shared')).toMatchObject({
      url: 'https://run.example.test/mcp',
    });
    expect([...selection.persistedTokenServerIds]).toEqual(['persisted-only']);
  });

  it('rejects bundles for runtimes that cannot receive the requested servers', () => {
    const stdioOnly = normalizeRunToolBundleForRun({
      mcpServers: [
        {
          id: 'local',
          transport: 'stdio',
          command: 'node',
        },
      ],
    });
    const remote = normalizeRunToolBundleForRun({
      mcpServers: [
        {
          id: 'remote',
          transport: 'http',
          url: 'https://example.test/mcp',
        },
      ],
    });

    expect(validateRunToolBundleForAgent(stdioOnly, {
      id: 'codex',
      name: 'Codex CLI',
      externalMcpInjection: 'codex-run-bridge',
    })).toEqual({ ok: true });

    expect(validateRunToolBundleForAgent(remote, {
      id: 'hermes',
      name: 'Hermes',
      externalMcpInjection: 'acp-merge',
    })).toEqual({
      ok: false,
      message:
        'toolBundle.mcpServers[0] uses http transport, but Hermes (hermes) only supports stdio run-scoped MCP servers',
    });

    expect(validateRunToolBundleForAgent(remote, {
      id: 'claude',
      name: 'Claude Code',
      externalMcpInjection: 'claude-mcp-json',
    })).toEqual({ ok: true });

    expect(validateRunToolBundleForAgent(remote, {
      id: 'claude',
      name: 'Claude Code',
      externalMcpInjection: 'claude-mcp-json',
    }, {
      deliveryTarget: 'external-project',
    })).toEqual({
      ok: false,
      message:
        'Claude Code (claude) receives run-scoped MCP tool bundles through project .mcp.json, ' +
        'so toolBundle requires a daemon-managed project',
    });
  });

  it('allows managed bridges (HiMind, AI research) for Codex and stdio-only ACP runtimes', () => {
    const himind = normalizeRunToolBundleForRun({
      mcpServers: [{
        id: 'himind',
        transport: 'http',
        authMode: 'none',
        url: `${resolveHdwAddress().baseUrl}${resolveHdwAddress().pathPrefix}/api/mcp/himind`,
      }],
    });

    expect(validateRunToolBundleForAgent(himind, {
      id: 'codex',
      name: 'Codex CLI',
      managedMcpBridges: true,
    })).toEqual({ ok: true });
    expect(validateRunToolBundleForAgent(himind, {
      id: 'hermes',
      name: 'Hermes',
      externalMcpInjection: 'acp-merge',
    })).toEqual({ ok: true });

    const aiResearch = normalizeRunToolBundleForRun({
      mcpServers: [{
        id: 'fde-research-reports',
        transport: 'http',
        authMode: 'none',
        url: 'https://drw.hikvision.com/api/research-mcp',
      }],
    });
    expect(validateRunToolBundleForAgent(aiResearch, {
      id: 'codex',
      name: 'Codex CLI',
      managedMcpBridges: true,
    })).toEqual({ ok: true });
  });
});
