import { DEFAULT_MODEL_OPTION } from './shared.js';
import { parseOpenCodeModels } from './opencode.js';
import type { RuntimeAgentDef } from '../types.js';

// MiMo appends window and compaction information to catalog rows, even
// without --verbose. OpenCode's parser expects a bare provider/model id.
export function parseMiMoModels(stdout: string) {
  return parseOpenCodeModels(stdout.replace(/^(\S+\/\S+)\s+— window [^\r\n]+$/gmu, '$1'));
}

export const mimoAgentDef = {
  id: 'mimo',
  name: 'MiMo Code',
  bin: 'mimo',
  versionArgs: ['--version'],
  versionProbeTimeoutMs: 15_000,
  listModels: { args: ['models'], timeoutMs: 30_000, parse: parseMiMoModels },
  fallbackModels: [DEFAULT_MODEL_OPTION],
  buildArgs: (_prompt, _imagePaths, _extra, options = {}) => {
    const args = ['run', '--format', 'json'];
    if (options.model && options.model !== 'default') {
      args.push('--model', options.model);
    }
    return args;
  },
  promptViaStdin: true,
  streamFormat: 'json-event-stream',
  eventParser: 'opencode',
  // MiMo reads MCP servers from its layered config using the same
  // JSON schema as OpenCode's `mcp` config, but under the MIMOCODE_
  // env namespace instead of OPENCODE_. The daemon serialises the
  // enabled MCP servers into MIMOCODE_CONFIG_CONTENT following the
  // same structure as OPENCODE_CONFIG_CONTENT.
  externalMcpInjection: 'mimo-env-content',
} satisfies RuntimeAgentDef;
