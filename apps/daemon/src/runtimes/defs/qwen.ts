import { tmpdir } from 'node:os';
import { DEFAULT_MODEL_OPTION, detectAcpModels } from './shared.js';
import { sanitizeCustomModel } from '../models.js';
import { loadQwenSettingsModels } from '../qwen-settings.js';
import type { RuntimeAgentDef } from '../types.js';

const QWEN_FALLBACK_MODELS = [DEFAULT_MODEL_OPTION];
const QWEN_AUTH_TYPES = new Set([
  'openai', 'openai-responses', 'anthropic', 'qwen-oauth', 'qwen-subscription', 'gemini', 'vertex-ai',
]);

function qualifiedModelId(id: string): string | null {
  const entry = /^(.+)\(([a-z-]+)\)$/u.exec(id);
  if (!entry) return sanitizeCustomModel(id);
  const [, model, authType] = entry;
  if (!authType || !QWEN_AUTH_TYPES.has(authType)) return null;
  return sanitizeCustomModel(`qwen-auth/${authType}/${model}`);
}

export const qwenAgentDef = {
    id: 'qwen',
    name: 'Qwen Code',
    bin: 'qwen',
    versionArgs: ['--version'],
    versionProbeTimeoutMs: 15_000,
    fallbackModels: QWEN_FALLBACK_MODELS,
    fetchModels: async (resolvedBin, env) => {
      try {
        const models = await detectAcpModels({
          bin: resolvedBin, args: ['--acp'], cwd: tmpdir(), env, timeoutMs: 25_000,
        });
        const choices = models.flatMap(({ id, label }) => {
          const value = qualifiedModelId(id);
          return value ? [{ id: value, label }] : [];
        });
        if (choices.length > 1) return choices;
      } catch {
        // Older versions or unauthenticated sessions can lack an ACP catalog.
      }
      return loadQwenSettingsModels(env, QWEN_FALLBACK_MODELS);
    },
    // Prompt delivered via stdin (gated by `promptViaStdin: true`) to avoid Windows
    // `spawn ENAMETOOLONG` for large composed prompts. Qwen Code is a
    // Gemini-CLI fork and supports the same `--yolo` non-interactive mode.
    // Qwen Code reads from piped stdin when no positional prompt is supplied.
    // Current Qwen treats/rejects a bare `-` rather than needing it as a stdin sentinel.
    buildArgs: (_prompt, _imagePaths, _extra, options = {}) => {
      const args = ['--yolo', '--output-format', 'stream-json'];
      if (options.model && options.model !== 'default') {
        const qualified = /^qwen-auth\/([a-z-]+)\/(.+)$/u.exec(options.model);
        const [, authType, modelId] = qualified ?? [];
        if (modelId && authType && QWEN_AUTH_TYPES.has(authType)) {
          args.push('--auth-type', authType, '--model', modelId);
        } else {
          args.push('--model', options.model);
        }
      }
      return args;
    },
    promptViaStdin: true,
    streamFormat: 'claude-stream-json',
} satisfies RuntimeAgentDef;
