import { homedir } from 'node:os';
import path from 'node:path';

import { agentCapabilities } from '../capabilities.js';
import { DEFAULT_MODEL_OPTION } from './shared.js';
import { loadMmdRouteModels } from '../mmd-routes.js';
import { asModelConfig, configuredModel, readModelConfig } from '../local-model-config.js';
import type { RuntimeAgentDef, RuntimeEnv, RuntimeModelOption } from '../types.js';

const CLAUDE_FALLBACK_MODELS = [
  DEFAULT_MODEL_OPTION,
  { id: 'sonnet', label: 'Sonnet (alias)' },
  { id: 'opus', label: 'Opus (alias)' },
  { id: 'haiku', label: 'Haiku (alias)' },
  { id: 'claude-opus-4-5', label: 'claude-opus-4-5' },
  { id: 'claude-sonnet-4-5', label: 'claude-sonnet-4-5' },
  { id: 'claude-haiku-4-5', label: 'claude-haiku-4-5' },
];

async function fetchClaudeModels(_bin: string, env: RuntimeEnv) {
  const userConfig = env.CLAUDE_CONFIG_DIR?.trim() || path.join(homedir(), '.claude');
  const [settings, routes] = await Promise.all([
    readModelConfig(path.join(userConfig, 'settings.json')),
    loadMmdRouteModels(env, []),
  ]);
  const settingsEnv = asModelConfig(settings?.env);
  const picker = asModelConfig(settings?.modelPicker);
  const configured = new Map<string, RuntimeModelOption>();
  function add(id: unknown, name?: unknown) {
    const model = configuredModel(id, name, 'claude');
    if (model && !configured.has(model.id)) configured.set(model.id, model);
  }
  for (const row of Array.isArray(picker?.options) ? picker.options : []) {
    const entry = asModelConfig(row);
    add(entry?.model, entry?.label);
  }
  add(env.ANTHROPIC_MODEL ?? settingsEnv?.ANTHROPIC_MODEL ?? settings?.model ??
    env.ANTHROPIC_DEFAULT_MODEL ?? settingsEnv?.ANTHROPIC_DEFAULT_MODEL);
  const replaceBuiltIn = picker?.replaceBuiltInOptions === true && Array.isArray(picker.options);
  if (!replaceBuiltIn) {
    add(env.ANTHROPIC_CUSTOM_MODEL_OPTION ?? settingsEnv?.ANTHROPIC_CUSTOM_MODEL_OPTION,
      env.ANTHROPIC_CUSTOM_MODEL_OPTION_NAME ?? settingsEnv?.ANTHROPIC_CUSTOM_MODEL_OPTION_NAME);
    for (const model of routes ?? []) add(model.id, model.label);
  }
  const allowed = Array.isArray(settings?.availableModels)
    ? settings.availableModels.flatMap(id => {
        const model = configuredModel(id, undefined, 'claude');
        return model ? [model] : [];
      })
    : [];
  if (allowed.length > 0 && !replaceBuiltIn) {
    // Surface the declared selections. The CLI enforces model families and
    // organization policy when it resolves a specific model.
    return [DEFAULT_MODEL_OPTION, ...new Map(allowed.map(model => [
      model.id, configured.get(model.id) ?? model,
    ])).values()];
  }
  if (configured.size === 0 && !replaceBuiltIn) return null;
  const fallback = replaceBuiltIn ? [] : CLAUDE_FALLBACK_MODELS.filter(
    model => model.id !== DEFAULT_MODEL_OPTION.id && !configured.has(model.id),
  );
  return [DEFAULT_MODEL_OPTION, ...configured.values(), ...fallback];
}

export const claudeAgentDef = {
    id: 'claude',
    name: 'Claude Code',
    bin: 'claude',
    // Drop-in forks that ship a CLI argv-compatible with `claude`. Tried in
    // order if `claude` itself isn't on PATH, so users on a single-binary
    // install (e.g. only OpenClaude — https://github.com/Gitlawb/openclaude
    // — issue #235) get auto-detected without writing wrapper scripts.
    fallbackBins: ['openclaude'],
    versionArgs: ['--version'],
    versionProbeTimeoutMs: 10_000,
    authProbe: {
      args: ['auth', 'status'],
      timeoutMs: 5000,
    },
    helpArgs: ['-p', '--help'],
    capabilityFlags: {
      // Flag string -> capability key. After probing `--help`, we set
      // `agentCapabilities[id][key] = true` for each substring that matches.
      // `--add-dir` and `--include-partial-messages` live under `claude -p`
      // subcommand, so we probe `claude -p --help` instead of `claude --help`.
      // Fixes issue #430: --add-dir never detected because it wasn't in global help.
      '--include-partial-messages': 'partialMessages',
      '--forward-subagent-text': 'forwardSubagentText',
      '--agents': 'customAgents',
      '--add-dir': 'addDir',
    },
    fallbackModels: CLAUDE_FALLBACK_MODELS,
    fetchModels: fetchClaudeModels,
    // Prompt delivered via stdin to avoid both Linux `spawn E2BIG`
    // (MAX_ARG_STRLEN caps a single argv entry at ~128 KB) and Windows
    // `spawn ENAMETOOLONG` (CreateProcess caps the full command line at
    // ~32 KB direct, ~8 KB via .cmd shim). `claude -p` with no positional
    // prompt reads the prompt from stdin under `--input-format text` (the
    // default), which has no length cap. Mirrors the codex/gemini/opencode/
    // cursor/qwen entries below.
    buildArgs: (_prompt, _imagePaths, extraAllowedDirs = [], options = {}, runtimeContext = {}) => {
      const caps = agentCapabilities.get('claude') || {};
      // `--input-format stream-json` lets the daemon stream multiple JSONL
      // messages into stdin instead of closing it after the initial prompt,
      // keeping the turn open so the daemon can stream further user messages
      // mid-conversation. Paired with `--output-format stream-json` so the
      // adapter parses structured events (see claude-stream.ts).
      const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];
      // `--include-partial-messages` lands richer streaming events but only
      // exists in newer Claude Code builds. Older installs reject it with
      // "unknown option" and exit 1, killing the chat. Gate on the probe.
      if (caps.partialMessages) {
        args.push('--include-partial-messages');
      }
      if (runtimeContext.observeNativeChildBehavior === true) {
        if (!caps.forwardSubagentText) {
          throw new TypeError(
            'Claude native Child behavior observation requires advertised --forward-subagent-text support.',
          );
        }
        args.push('--forward-subagent-text');
      }
      if (options.model && options.model !== 'default') {
        args.push('--model', options.model);
      }
      const nativeBindings = runtimeContext.nativeBuildPackageBindings ?? [];
      if (nativeBindings.length > 0) {
        if (!caps.customAgents) {
          throw new TypeError(
            'Claude native Build Package execution requires advertised --agents support.',
          );
        }
        if (
          new Set(nativeBindings.map(({ nativeAgentHandle }) => nativeAgentHandle)).size
            !== nativeBindings.length
        ) {
          throw new TypeError('Claude native Build Package handles must be unique.');
        }
        args.push('--agents', JSON.stringify(Object.fromEntries(nativeBindings.map((binding) => [
          binding.nativeAgentHandle,
          {
            description: 'Execute one daemon-bound OD Next Build Package.',
            prompt: 'Execute only the task supplied by the parent Agent. Do not spawn another subagent.',
          },
        ]))));
      }
      const dirs = (extraAllowedDirs || []).filter(
        (d) => typeof d === 'string' && d.length > 0,
      );
      // `--add-dir` is older but still gate it for symmetry — old/forked
      // builds may lack it.
      if (dirs.length > 0 && caps.addDir !== false) {
        args.push('--add-dir', ...dirs);
      }
      // Continue Claude's own CLI session across turns so it keeps its
      // working memory (files read, edits made, tool history) instead of
      // re-deriving everything from the rendered transcript each turn.
      // `--resume <id>` continues a stored session; `--session-id <uuid>`
      // starts a new one with an id the daemon controls and persists.
      if (typeof runtimeContext.resumeSessionId === 'string' && runtimeContext.resumeSessionId) {
        args.push('--resume', runtimeContext.resumeSessionId);
      } else if (typeof runtimeContext.newSessionId === 'string' && runtimeContext.newSessionId) {
        args.push('--session-id', runtimeContext.newSessionId);
      }
      args.push('--permission-mode', 'bypassPermissions');
      return args;
    },
    promptViaStdin: true,
    promptInputFormat: 'stream-json',
    streamFormat: 'claude-stream-json',
    // Claude Code auto-loads `.mcp.json` from the project cwd at spawn,
    // so the daemon writes the user's external MCP servers there before
    // launching (server.ts handles the cwd guard).
    externalMcpInjection: 'claude-mcp-json',
    resumesSessionViaCli: true,
} satisfies RuntimeAgentDef;
