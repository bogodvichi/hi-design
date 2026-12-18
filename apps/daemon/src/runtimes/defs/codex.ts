import { DEFAULT_MODEL_OPTION, clampCodexReasoning } from './shared.js';
import { readCodexConfiguredModel } from '../../codex-config-normalize.js';
import { execAgentFile } from '../invocation.js';
import { configuredModel } from '../local-model-config.js';
import type { RuntimeContext, RuntimeModelOption } from '../types.js';
import type { RuntimeAgentDef, RuntimeEnv } from '../types.js';
import { parseModelTokenLimit } from '../model-token-limits.js';

export const CODEX_PROJECT_CONTEXT_VERSION = 'codex-project-root-v1';
export const CODEX_PROJECT_ROOT_ARGS = ['-c', 'project_root_markers=[]'] as const;

function parseCodexStringList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const values = raw
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .filter(Boolean);
  return values.length > 0 ? values : undefined;
}

function parseCodexServiceTiers(raw: unknown): RuntimeModelOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: RuntimeModelOption[] = [];
  const seen = new Set<string>();
  for (const tier of raw) {
    if (!tier || typeof tier !== 'object') continue;
    const entry = tier as {
      id?: unknown;
      name?: unknown;
      label?: unknown;
    };
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label =
      typeof entry.name === 'string' && entry.name.trim()
        ? entry.name.trim()
        : typeof entry.label === 'string' && entry.label.trim()
          ? entry.label.trim()
        : id;
    out.push({ id, label });
  }
  return out.length > 0 ? out : undefined;
}

const CODEX_SPEED_TIER_SERVICE_TIER_OPTIONS: Record<string, RuntimeModelOption> = {
  fast: { id: 'priority', label: 'Fast' },
};

function parseCodexServiceTiersFromSpeedTiers(
  speedTiers: readonly string[] | undefined,
): RuntimeModelOption[] | undefined {
  if (!speedTiers) return undefined;
  const out: RuntimeModelOption[] = [];
  const seen = new Set<string>();
  for (const raw of speedTiers) {
    const option = CODEX_SPEED_TIER_SERVICE_TIER_OPTIONS[raw.toLowerCase()];
    if (!option || seen.has(option.id)) continue;
    seen.add(option.id);
    out.push({ ...option });
  }
  return out.length > 0 ? out : undefined;
}

export function parseCodexDebugModels(stdout: string): RuntimeModelOption[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(stdout || ''));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const models = Array.isArray(parsed)
    ? parsed
    : (parsed as { models?: unknown }).models;
  if (!Array.isArray(models)) return null;

  const out = [DEFAULT_MODEL_OPTION];
  const seen = new Set<string>([DEFAULT_MODEL_OPTION.id]);
  for (const raw of models) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as {
      slug?: unknown;
      id?: unknown;
      display_name?: unknown;
      name?: unknown;
      visibility?: unknown;
      additional_speed_tiers?: unknown;
      service_tiers?: unknown;
      context_window?: unknown;
    };
    if (entry.visibility === 'hidden') continue;
    const id =
      typeof entry.slug === 'string'
        ? entry.slug.trim()
        : typeof entry.id === 'string'
          ? entry.id.trim()
          : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label =
      typeof entry.display_name === 'string' && entry.display_name.trim()
        ? entry.display_name.trim()
        : typeof entry.name === 'string' && entry.name.trim()
          ? entry.name.trim()
          : id;
    const model: RuntimeModelOption = { id, label };
    const contextWindow = parseModelTokenLimit(entry.context_window);
    if (contextWindow !== undefined) model.contextWindow = contextWindow;
    const additionalSpeedTiers = parseCodexStringList(
      entry.additional_speed_tiers,
    );
    if (additionalSpeedTiers) model.additionalSpeedTiers = additionalSpeedTiers;
    const serviceTierOptions =
      parseCodexServiceTiers(entry.service_tiers) ??
      parseCodexServiceTiersFromSpeedTiers(additionalSpeedTiers);
    if (serviceTierOptions) model.serviceTierOptions = serviceTierOptions;
    out.push(model);
  }
  return out.length > 1 ? out : null;
}

const GPT_5_5_SERVICE_TIER_OPTIONS: RuntimeModelOption[] = [
  { id: 'priority', label: 'Fast' },
];

// Codex applies `shell_environment_policy` again when its shell tool starts a
// command. That second boundary is independent from the environment the daemon
// passes to the Codex process itself. In particular, the supported
// `inherit = "core"` policy removes every HiDesign wrapper variable, so a
// prompt can see the documented `$OD_NODE_BIN` / `$OD_BIN` invocation yet the
// actual command expands both paths to empty strings.
//
// Start from the daemon-built process environment, then use Codex's
// `include_only` policy to retain only the small cross-platform shell baseline
// plus the run-scoped wrapper contract. Credentials inherited by the daemon
// remain unavailable unless they are one of the explicit HiDesign
// capabilities below. `OD_TOOL_TOKEN` stays in the environment channel rather
// than being copied into argv, process listings, or Codex config files.
const CODEX_SHELL_ENVIRONMENT_INCLUDE_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'TERM',
  'COLORTERM',
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'HOMEDRIVE',
  'HOMEPATH',
  'OD_BIN',
  'OD_HYPERFRAMES_BIN',
  'OD_NODE_BIN',
  'OD_DAEMON_URL',
  'OD_DEVTOOLS_CONTEXT',
  'OD_TOOL_TOKEN',
  'OD_DATA_DIR',
  'OD_PROJECT_ID',
  'OD_PROJECT_DIR',
  'OD_PROCESS_DIR',
  'OD_PROCESS_RELATIVE_DIR',
  'OD_TASK_INPUT_DIR',
  'GIT_CEILING_DIRECTORIES',
] as const;

export function codexOpenDesignShellEnvironmentArgs(): string[] {
  const includeOnly = CODEX_SHELL_ENVIRONMENT_INCLUDE_KEYS
    .map((key) => `"${key}"`)
    .join(',');
  return [
    '-c',
    // A login shell can source user profile files after Codex applies the
    // whitelist and reintroduce credentials that the daemon intentionally
    // withheld. Structured DS wrappers need a deterministic, run-scoped
    // environment, so keep tool shells non-login for daemon-launched Codex.
    'allow_login_shell=false',
    '-c',
    'shell_environment_policy.inherit="all"',
    '-c',
    'shell_environment_policy.ignore_default_excludes=true',
    '-c',
    `shell_environment_policy.include_only=[${includeOnly}]`,
  ];
}

export function codexHeadlessApprovalArgs(): string[] {
  // HiDesign runs Codex non-interactively. Leaving the CLI at its user-level
  // approval default can turn an MCP/tool request into an implicit
  // "user cancelled" because there is no terminal approval UI attached to the
  // daemon child. Keep the workspace sandbox, but return execution/tool
  // failures directly to the model instead of waiting for human confirmation.
  return ['-c', 'approval_policy="never"'];
}

export function codexManagedMcpBridgeArgs(
  bridges: NonNullable<RuntimeContext['mcpBridges']> | undefined,
): string[] {
  if (!bridges?.length) return [];
  const args: string[] = [];
  for (const bridge of bridges) {
    const key = bridge.id;
    args.push(
      '-c',
      `mcp_servers.${key}.command=${JSON.stringify(bridge.command)}`,
      '-c',
      `mcp_servers.${key}.args=${JSON.stringify(bridge.args)}`,
    );
    if (bridge.approvalMode) {
      args.push(
        '-c',
        `mcp_servers.${key}.default_tools_approval_mode=${JSON.stringify(bridge.approvalMode)}`,
      );
    }
    if (bridge.envVars?.length) {
      args.push(
        '-c',
        `mcp_servers.${key}.env_vars=${JSON.stringify(bridge.envVars)}`,
      );
    }
    for (const [name, value] of Object.entries(bridge.env ?? {})) {
      args.push(
        '-c',
        `mcp_servers.${key}.env.${name}=${JSON.stringify(value)}`,
      );
    }
  }
  return args;
}

export function codexNeedsDangerFullAccessSandbox(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  // Operator override for deployments where Codex cannot create its
  // workspace-write sandbox, for example unprivileged Linux containers.
  // Only danger-full-access is accepted; unknown values keep the default path.
  if (env.OD_CODEX_SANDBOX?.trim() === 'danger-full-access') return true;
  if (platform === 'win32') return true;
  // WSL reports `linux` but Codex still hits the Windows read-only
  // workspace-write sandbox path when launched from there (#2834).
  return Boolean(env.WSL_DISTRO_NAME?.trim());
}

async function fetchCodexModels(bin: string, env: RuntimeEnv) {
  const [catalog, configured] = await Promise.all([
    execAgentFile(bin, ['debug', 'models'], { env, timeout: 8_000, maxBuffer: 8 * 1024 * 1024 })
      .then(({ stdout }) => parseCodexDebugModels(String(stdout)), () => null),
    readCodexConfiguredModel(env).then(id => configuredModel(id)),
  ]);
  if (!configured || catalog?.some(model => model.id === configured.id)) return catalog;
  return [
    DEFAULT_MODEL_OPTION,
    configured,
    ...(catalog ?? []).filter(model => model.id !== DEFAULT_MODEL_OPTION.id),
  ];
}

export const codexAgentDef = {
    id: 'codex',
    name: 'Codex CLI',
    bin: 'codex',
    versionArgs: ['--version'],
    // Codex exposes its installed model catalog through `debug models` on
    // recent CLIs. Older builds fall back to these static hints.
    versionProbeTimeoutMs: 10_000,
    fetchModels: fetchCodexModels,
    authProbe: {
      args: ['login', 'status'],
      timeoutMs: 5000,
    },
    fallbackModels: [
      DEFAULT_MODEL_OPTION,
      {
        id: 'gpt-5.5',
        label: 'gpt-5.5',
        additionalSpeedTiers: ['fast'],
        serviceTierOptions: GPT_5_5_SERVICE_TIER_OPTIONS,
      },
      { id: 'gpt-5.4', label: 'gpt-5.4' },
      { id: 'gpt-5.4-mini', label: 'gpt-5.4-mini' },
      { id: 'gpt-5.3-codex', label: 'gpt-5.3-codex' },
      { id: 'gpt-5.1', label: 'gpt-5.1' },
      { id: 'gpt-5.1-codex-mini', label: 'gpt-5.1-codex-mini' },
      { id: 'gpt-5-codex', label: 'gpt-5-codex' },
      { id: 'gpt-5', label: 'gpt-5' },
      { id: 'o3', label: 'o3' },
      { id: 'o4-mini', label: 'o4-mini' },
    ],
    reasoningOptions: [
      { id: 'default', label: 'Default' },
      { id: 'none', label: 'None' },
      { id: 'minimal', label: 'Minimal' },
      { id: 'low', label: 'Low' },
      { id: 'medium', label: 'Medium' },
      { id: 'high', label: 'High' },
      { id: 'xhigh', label: 'XHigh' },
    ],
    // Prompt is delivered via stdin pipe (gated by `promptViaStdin: true`
    // below) to avoid Windows `spawn ENAMETOOLONG` while keeping Codex on
    // its structured JSON stream. Recent Codex CLI versions reject a bare
    // `-` argv sentinel — passing both the pipe and `-` produces
    // `error: unexpected argument '-' found` and the agent exits with
    // code 2 before any prompt is read (see issue #237). The pipe alone
    // is sufficient for stdin delivery.
    buildArgs: (
      _prompt,
      _imagePaths,
      extraAllowedDirs = [],
      options = {},
      runtimeContext = {},
    ) => {
      // Codex CLI's `workspace-write` sandbox blocks shell invocations on
      // Windows ("powershell.exe ... rejected: blocked by policy", #1721),
      // because Codex has no working OS-level sandbox on Windows and falls
      // back to a coarse policy that rejects any shell. macOS (Seatbelt)
      // and Linux (Landlock+seccomp) keep workspace-write because their
      // sandbox enforcement permits shell while restricting writes.
      const needsDangerFullAccess = codexNeedsDangerFullAccessSandbox();
      // Capture-style resume: when the daemon has a stored Codex thread id for
      // this conversation it asks the CLI to continue that session with
      // `exec resume <thread_id>` instead of `exec` (a fresh session). Codex
      // mints its own id, so the daemon does not specify one — it captures the
      // id from the create turn's `thread.started.thread_id` event (see the
      // json-event-stream `codex` parser) and replays it here on resume.
      const resumeSessionId =
        typeof runtimeContext.resumeSessionId === 'string' &&
        runtimeContext.resumeSessionId.length > 0
          ? runtimeContext.resumeSessionId
          : null;
      // `codex exec resume` rejects `--sandbox` (only valid on a fresh
      // `exec`); the sandbox mode must be passed as a `-c sandbox_mode=...`
      // config override. We mirror the exact same effective sandbox policy as
      // the create turn so Codex's per-turn `turn_context` block byte-matches
      // across turns and does not break the upstream prefix cache the resume
      // is meant to reuse.
      const sandboxArgs = needsDangerFullAccess
        ? resumeSessionId
          ? ['-c', 'sandbox_mode="danger-full-access"']
          : ['--sandbox', 'danger-full-access']
        : resumeSessionId
          ? [
              '-c',
              'sandbox_mode="workspace-write"',
              '-c',
              'sandbox_workspace_write.network_access=true',
            ]
          : [
              '--sandbox',
              'workspace-write',
              '-c',
              'sandbox_workspace_write.network_access=true',
            ];
      const args = resumeSessionId
        ? ['exec', 'resume', '--json', '--skip-git-repo-check', ...sandboxArgs]
        : ['exec', '--json', '--skip-git-repo-check', ...sandboxArgs];
      // Keep this inside exec/resume: a root-level -c is validated by newer
      // Codex CLIs but does not reliably reach their embedded runtime.
      args.push('-c', 'analytics.enabled=false');
      args.push(...CODEX_PROJECT_ROOT_ARGS);
      if (runtimeContext.codexModelCatalogPath) {
        args.push('-c', `model_catalog_json=${JSON.stringify(runtimeContext.codexModelCatalogPath)}`);
      }
      if (
        runtimeContext.disablePlugins === true
        || process.env.OD_CODEX_DISABLE_PLUGINS === '1'
      ) {
        args.push('--disable', 'plugins');
      }
      args.push(...codexOpenDesignShellEnvironmentArgs());
      args.push(...codexHeadlessApprovalArgs());
      args.push(...codexManagedMcpBridgeArgs(runtimeContext.mcpBridges));
      // `-C <cwd>` and `--add-dir <dir>` are CREATE-only flags: `codex exec
      // resume` rejects both (`error: unexpected argument '-C' found`), so
      // appending them on a resume turn would make the follow-up turn die
      // before the first event. The daemon already spawns the child with
      // `cwd: effectiveCwd`, and resuming by explicit SESSION_ID does not use
      // codex's cwd-based session filtering, so the resumed turn still runs in
      // the right workspace without `-C`. The writable roots the create turn
      // granted through `--add-dir` have to be restated on a resume turn as
      // the `sandbox_workspace_write.writable_roots` config override the
      // sandbox is rebuilt from; otherwise a directory the user authorized for
      // writing would silently turn read-only again on the next turn.
      const extraDirs = (extraAllowedDirs || []).filter(
        (d) => typeof d === 'string' && d.length > 0,
      );
      if (!resumeSessionId) {
        if (runtimeContext.cwd) {
          args.push('-C', runtimeContext.cwd);
        }
        for (const d of extraDirs) {
          args.push('--add-dir', d);
        }
      } else if (!needsDangerFullAccess && extraDirs.length > 0) {
        args.push(
          '-c',
          `sandbox_workspace_write.writable_roots=${JSON.stringify(extraDirs)}`,
        );
      }
      if (options.model && options.model !== 'default') {
        args.push('--model', options.model);
      }
      if (options.reasoning && options.reasoning !== 'default') {
        const effort = clampCodexReasoning(options.model, options.reasoning);
        // Codex accepts `-c key=value` config overrides; reasoning effort
        // is exposed as `model_reasoning_effort`.
        args.push('-c', `model_reasoning_effort="${effort}"`);
      }
      if (options.serviceTier && options.serviceTier !== 'default') {
        args.push('-c', `service_tier="${options.serviceTier}"`);
      }
      // The resume thread id is the positional SESSION_ID argument of
      // `codex exec resume`; it must come after the flags. The prompt is
      // delivered via stdin (promptViaStdin), so the thread id is the final
      // argv entry.
      if (resumeSessionId) {
        args.push(resumeSessionId);
      }
      return args;
    },
    promptViaStdin: true,
    // Codex's CLI carries its own session across spawns: on a follow-up turn
    // the daemon resumes the captured thread id instead of re-sending the
    // flattened transcript, so the first upstream call reuses the warm prefix
    // cache. Capture-style: the resume handle is the `thread.started.thread_id`
    // captured from the stream, not a daemon-minted id.
    resumesSessionViaCli: true,
    capturesSessionIdFromStream: true,
    externalMcpInjection: 'codex-run-bridge',
    managedMcpBridges: true,
    streamFormat: 'json-event-stream',
    eventParser: 'codex',
} satisfies RuntimeAgentDef;
