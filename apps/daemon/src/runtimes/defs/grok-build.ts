import { DEFAULT_MODEL_OPTION } from './shared.js';
import { sanitizeCustomModel } from '../models.js';
import type { RuntimeModelOption } from '../types.js';
import type { RuntimeAgentDef } from '../types.js';

export function parseGrokBuildModels(stdout: string): RuntimeModelOption[] | null {
  const seen = new Set<string>();
  const out: RuntimeModelOption[] = [DEFAULT_MODEL_OPTION];
  let inCatalog = false;
  for (const rawLine of String(stdout || '').split('\n')) {
    const line = rawLine.trim();
    if (line === 'Available models:') {
      inCatalog = true;
      continue;
    }
    const match = /^[-*]\s+(.+?)(?:\s+\(default\))?$/u.exec(line);
    const id = sanitizeCustomModel(match?.[1] ?? (!inCatalog && line.startsWith('grok-') ? line : null));
    if (!id || seen.has(id)) continue;
    if (!inCatalog && !id.startsWith('grok-')) continue;
    seen.add(id);
    out.push({ id, label: id });
  }
  return out.length > 1 ? out : null;
}

function grokModelSupportsReasoningEffort(model: string | null | undefined): boolean {
  if (!model || model === DEFAULT_MODEL_OPTION.id || model === 'grok-build') return false;
  return /reasoning/i.test(model);
}

// The CLI reads browser credentials, XAI_API_KEY, and custom model
// definitions from its own configuration.
export const grokBuildAgentDef = {
  id: 'grok-build',
  name: 'Grok Build',
  bin: 'grok',
  versionArgs: ['--version'],
  versionProbeTimeoutMs: 15_000,
  helpArgs: ['-p', '--help'],
  listModels: {
    args: ['models'],
    timeoutMs: 25_000,
    parse: parseGrokBuildModels,
  },
  fallbackModels: [DEFAULT_MODEL_OPTION],
  // Grok Build CLI v0.1.212+ enforces `-p, --single <PROMPT>` as value-
  // required, while normal OD composed prompts exceed safe argv budgets.
  // Use the CLI's explicit prompt-file transport instead. Headless runs also
  // need plan mode disabled and tool calls auto-approved: otherwise a write
  // request is permission-cancelled while the CLI still exits successfully.
  buildArgs: (_prompt, _imagePaths, _extra = [], options = {}, runtimeContext = {}) => {
    if (!runtimeContext.promptFilePath) {
      throw new Error('grok-build requires runtimeContext.promptFilePath');
    }
    const args = [
      '--prompt-file',
      runtimeContext.promptFilePath,
      '--no-plan',
      '--always-approve',
      '--output-format',
      'streaming-json',
    ];
    if (options.model && options.model !== DEFAULT_MODEL_OPTION.id) {
      args.push('--model', options.model);
    }
    if (options.reasoning && grokModelSupportsReasoningEffort(options.model)) {
      args.push('--effort', options.reasoning);
    }
    return args;
  },
  reasoningOptions: [
    { id: 'low', label: 'low' },
    { id: 'medium', label: 'medium' },
    { id: 'high', label: 'high' },
    { id: 'xhigh', label: 'xhigh' },
    { id: 'max', label: 'max' },
  ],
  promptViaFile: true,
  promptViaStdin: false,
  streamFormat: 'json-event-stream',
  eventParser: 'grok-build',
  installUrl: 'https://docs.grok.com/build/overview#install',
  docsUrl: 'https://docs.grok.com/build/overview',
} satisfies RuntimeAgentDef;
