import { tmpdir } from 'node:os';

import { detectAcpModels, DEFAULT_MODEL_OPTION } from './shared.js';
import type { RuntimeAgentDef } from '../types.js';

export const traeCliAgentDef = {
    id: 'trae-cli',
    name: 'Trae CLI',
    bin: 'traecli',
    fallbackBins: ['traex'],
    versionArgs: ['--version'],
    versionProbeTimeoutMs: 10_000,
    authProbe: { args: ['login', 'status'], timeoutMs: 8_000 },
    fetchModels: async (resolvedBin, env) => {
      const models = await detectAcpModels({
        bin: resolvedBin,
        args: ['acp', 'serve'],
        cwd: tmpdir(),
        env,
        timeoutMs: 15_000,
        defaultModelOption: DEFAULT_MODEL_OPTION,
      });
      return models.some(model => model.id !== DEFAULT_MODEL_OPTION.id) ? models : null;
    },
    fallbackModels: [DEFAULT_MODEL_OPTION],
    buildArgs: () => ['acp', 'serve', '--yolo'],
    streamFormat: 'acp-json-rpc',
    mcpDiscovery: 'mature-acp',
    externalMcpInjection: 'acp-merge',
} satisfies RuntimeAgentDef;
