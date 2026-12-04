import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

import { DEFAULT_MODEL_OPTION, detectAcpModels } from './shared.js';
import { asModelConfig, configuredModel, readModelConfig } from '../local-model-config.js';
import type { RuntimeAgentDef, RuntimeEnv } from '../types.js';

async function readCopilotProviderModels(env: RuntimeEnv) {
  const config = await readModelConfig(
    env.COPILOT_PROVIDERS_CONFIG?.trim() ||
      path.join(env.COPILOT_HOME?.trim() || path.join(homedir(), '.copilot'), 'providers.json'),
  );
  if (!Array.isArray(config?.models) || !config.models.length) {
    const legacy = !Array.isArray(config?.providers) || !config.providers.length;
    const model = legacy && env.COPILOT_PROVIDER_BASE_URL ? configuredModel(env.COPILOT_MODEL) : null;
    return model ? [model] : [];
  }
  const providerNames = new Set(
    (Array.isArray(config.providers) ? config.providers : [])
      .map(provider => asModelConfig(provider)?.name)
      .filter(name => typeof name === 'string' && name.length > 0 && !name.includes('/')),
  );
  return config.models.flatMap(row => {
    const entry = asModelConfig(row);
    if (typeof entry?.provider !== 'string' || !providerNames.has(entry.provider) || typeof entry.id !== 'string') return [];
    const model = configuredModel(`${entry.provider}/${entry.id}`, entry.name);
    return model ? [model] : [];
  });
}

async function fetchCopilotModels(bin: string, env: RuntimeEnv) {
  const [configured, advertised] = await Promise.all([
    readCopilotProviderModels(env),
    detectAcpModels({ bin, env, cwd: tmpdir(), args: ['--acp'], timeoutMs: 12_000 })
      .catch(() => []),
  ]);
  const models = new Map([...advertised, ...configured].map(model => [model.id, model]));
  models.delete(DEFAULT_MODEL_OPTION.id);
  return models.size > 0 ? [DEFAULT_MODEL_OPTION, ...models.values()] : null;
}

export const copilotAgentDef = {
    id: 'copilot',
    name: 'GitHub Copilot CLI',
    bin: 'copilot',
    versionArgs: ['--version'],
    versionProbeTimeoutMs: 10_000,
    // Prompt is delivered via stdin (gated by `promptViaStdin: true`
    // below) to avoid Windows `spawn ENAMETOOLONG` (issue #705):
    // `copilot -p <body>` ships the full composed prompt as a single
    // argv entry, and CreateProcess caps `lpCommandLine` at ~32 KB
    // direct or ~8 KB through a `.cmd` shim. Any non-trivial Open
    // Design prompt blows past that — even a "Hi" expands to several
    // thousand chars after skills + design-system context are composed
    // in.
    //
    // The programmatic CLI accepts piped prompts when --prompt is omitted.
    //
    // `--allow-all-tools` is still required for non-interactive runs:
    // without it the CLI blocks waiting for human approval on every
    // tool call. Unlike Codex (where `exec` is a dedicated headless
    // subcommand with auto-approve baked in) or Claude Code (which
    // inherits its permission policy from the user's settings.json),
    // Copilot always prompts unless this flag is passed explicitly.
    //
    // `--output-format json` produces JSONL that copilot-stream.js
    // parses into the same typed events as claude-stream.js.
    //
    // `--add-dir` (repeatable, same flag as Claude Code's) widens
    // Copilot's path-level sandbox to skill seeds + design-system
    // specs outside the project cwd.
    //
    fetchModels: fetchCopilotModels,
    fallbackModels: [
      DEFAULT_MODEL_OPTION,
      { id: 'claude-sonnet-4.6', label: 'Claude Sonnet 4.6' },
      { id: 'gpt-5.2', label: 'GPT-5.2' },
    ],
    buildArgs: (_prompt, _imagePaths, extraAllowedDirs = [], options = {}) => {
      const args = [
        '--allow-all-tools',
        '--output-format',
        'json',
      ];
      if (options.model && options.model !== 'default') {
        args.push('--model', options.model);
      }
      const dirs = (extraAllowedDirs || []).filter(
        (d) => typeof d === 'string' && d.length > 0,
      );
      for (const d of dirs) args.push('--add-dir', d);
      return args;
    },
    promptViaStdin: true,
    streamFormat: 'copilot-stream-json',
    // GitHub Copilot's deck-generation and large-prompt turns go silent
    // (no stdout, no streamed events) for stretches that exceed the
    // 10-minute global default — the model is still working but the
    // CLI does not emit keepalive frames. The default watchdog used to
    // kill those runs as `stalled` even though the agent was healthy
    // (issue #2467: "GitHub Copilot agent getting stuck after 10 mins
    // and few seconds"). 30 minutes gives the heavy turns room to land
    // while still bounding genuine hangs; operators can override via
    // `OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS` if they want it tighter.
    inactivityTimeoutMs: 30 * 60 * 1000,
} satisfies RuntimeAgentDef;
