import { detectAcpModels, DEFAULT_MODEL_OPTION } from './shared.js';
import { tmpdir } from 'node:os';
import type { RuntimeAgentDef } from '../types.js';

export const kimiAgentDef = {
    id: 'kimi',
    name: 'Kimi CLI',
    bin: 'kimi',
    versionArgs: ['--version'],
    versionProbeTimeoutMs: 15_000,
    fallbackModels: [DEFAULT_MODEL_OPTION],
    fetchModels: async (resolvedBin, env) => {
      const models = await detectAcpModels({
        bin: resolvedBin,
        args: ['acp'],
        cwd: tmpdir(),
        env,
        timeoutMs: 30_000,
        defaultModelOption: DEFAULT_MODEL_OPTION,
      });
      return models.length > 1 ? models : null;
    },
    buildArgs: () => ['acp'],
    streamFormat: 'acp-json-rpc',
    mcpDiscovery: 'mature-acp',
    externalMcpInjection: 'acp-merge',
    // 0.37.0 replaced the stdio branch of Kimi's `session/new` MCP handler with
    // a throw ("does not declare a runtime identity"), and no entry shape
    // restores it — the code that built stdio servers is gone. Verified against
    // the published tarballs: 0.35.0/0.36.1 accept, 0.37.0/0.37.1/0.37.2/0.38.0
    // reject. Above this version the session sends only http/sse MCP servers.
    acpStdioMcpRemovedInVersion: '0.37.0',
} satisfies RuntimeAgentDef;
