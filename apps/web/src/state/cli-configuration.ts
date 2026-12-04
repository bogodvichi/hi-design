import type { AppConfig } from '../types';
import type { Dict } from '../i18n/types';

/** Commit one card without copying its stale snapshot over another card or chat. */
export function mergeCliConfiguration(current: AppConfig, draft: AppConfig, agentId: string): AppConfig {
  const merge = <T>(currentMap: Record<string, T> | undefined, draftMap: Record<string, T> | undefined) => {
    const next = { ...currentMap };
    if (draftMap?.[agentId] !== undefined) next[agentId] = draftMap[agentId];
    else delete next[agentId];
    return next;
  };
  return { ...current,
    agentModels: merge(current.agentModels, draft.agentModels),
    agentCliEnv: merge(current.agentCliEnv, draft.agentCliEnv),
    agentCliEnvIntent: merge(current.agentCliEnvIntent, draft.agentCliEnvIntent),
  };
}

export const AGENT_CLI_ENV_FIELDS = [
  {
    agentId: 'qoder',
    envKey: 'QODER_CONFIG_DIR',
    labelKey: 'settings.cliConfigurationDirectory',
    placeholder: '~/.qoder',
  },
  {
    agentId: 'mimo',
    envKey: 'MIMOCODE_HOME',
    labelKey: 'settings.cliConfigurationDirectory',
    placeholder: '',
  },
  {
    agentId: 'kimi',
    envKey: 'KIMI_CODE_HOME',
    labelKey: 'settings.cliConfigurationDirectory',
    placeholder: '~/.kimi-code',
  },
  {
    agentId: 'qwen',
    envKey: 'QWEN_HOME',
    labelKey: 'settings.cliConfigurationDirectory',
    placeholder: '~/.qwen',
  },
  {
    agentId: 'grok-build',
    envKey: 'GROK_HOME',
    labelKey: 'settings.cliConfigurationDirectory',
    placeholder: '~/.grok',
  },
  {
    agentId: 'deepseek-harness',
    envKey: 'DSH_HOME',
    labelKey: 'settings.dshHome',
    placeholder: '~/.dsh',
  },
  {
    agentId: 'trae-cli',
    envKey: 'TRAE_HOME',
    labelKey: 'settings.cliConfigurationDirectory',
    placeholder: '~/.trae',
  },
  {
    agentId: 'trae-cli',
    envKey: 'TRAECLI_HOST',
    labelKey: 'settings.baseUrl',
    labelSuffix: 'TRAECLI_HOST',
    placeholder: '',
  },
  {
    agentId: 'opencode',
    envKey: 'OPENCODE_CONFIG',
    labelKey: 'settings.cliConfigurationFile',
    labelSuffix: 'OPENCODE_CONFIG',
    placeholder: '~/.config/opencode/opencode.json',
  },
  {
    agentId: 'opencode',
    envKey: 'OPENCODE_CONFIG_DIR',
    labelKey: 'settings.cliConfigurationDirectory',
    labelSuffix: 'OPENCODE_CONFIG_DIR',
    placeholder: '',
  },
  {
    agentId: 'codebuddy',
    envKey: 'CODEBUDDY_CONFIG_DIR',
    labelKey: 'settings.cliConfigurationDirectory',
    placeholder: '~/.codebuddy',
  },
  {
    agentId: 'copilot',
    envKey: 'COPILOT_HOME',
    labelKey: 'settings.cliConfigurationDirectory',
    placeholder: '~/.copilot',
  },
  {
    agentId: 'copilot',
    envKey: 'COPILOT_PROVIDERS_CONFIG',
    labelKey: 'settings.cliConfigurationFile',
    labelSuffix: 'COPILOT_PROVIDERS_CONFIG',
    placeholder: '~/.copilot/providers.json',
  },
  {
    agentId: 'claude',
    envKey: 'CLAUDE_CONFIG_DIR',
    labelKey: 'settings.cliEnvClaudeConfigDir',
    placeholder: '~/.claude-2',
  },
  {
    agentId: 'claude',
    envKey: 'ANTHROPIC_BASE_URL',
    labelKey: 'settings.cliEnvClaudeBaseUrl',
    placeholder: 'https://your-proxy.example.com',
  },
  {
    agentId: 'claude',
    envKey: 'ANTHROPIC_API_KEY',
    labelKey: 'settings.cliEnvClaudeApiKey',
    placeholder: 'Paste CLI API key',
    secret: true,
  },
  {
    agentId: 'claude',
    envKey: 'ANTHROPIC_AUTH_TOKEN',
    labelKey: 'settings.cliEnvClaudeAuthToken',
    placeholder: '',
    secret: true,
  },
  {
    agentId: 'claude',
    envKey: 'MMD_MODEL_ROUTES_FILE',
    labelKey: 'settings.cliEnvClaudeRoutesFile',
    placeholder: '',
  },
  {
    agentId: 'codex',
    envKey: 'CODEX_HOME',
    labelKey: 'settings.cliEnvCodexHome',
    placeholder: '~/.codex-alt',
  },
  {
    agentId: 'codex',
    envKey: 'CODEX_BIN',
    labelKey: 'settings.cliEnvCodexBin',
    placeholder: '/absolute/path/to/codex',
  },
  {
    agentId: 'codex',
    envKey: 'OPENAI_BASE_URL',
    labelKey: 'settings.cliEnvCodexBaseUrl',
    placeholder: 'https://your-proxy.example.com/v1',
  },
  {
    agentId: 'codex',
    envKey: 'CODEX_API_KEY',
    labelKey: 'settings.cliEnvCodexApiKey',
    labelSuffix: 'CODEX_API_KEY',
    placeholder: 'Paste CODEX_API_KEY',
    secret: true,
  },
  {
    agentId: 'codex',
    envKey: 'OPENAI_API_KEY',
    labelKey: 'settings.cliEnvCodexApiKey',
    labelSuffix: 'OPENAI_API_KEY',
    placeholder: 'Paste OPENAI_API_KEY',
    secret: true,
  },
] as const;

const CLI_BINARY_KEYS: Record<string, string> = {
  aider: 'AIDER_BIN', claude: 'CLAUDE_BIN', codebuddy: 'CODEBUDDY_BIN', codex: 'CODEX_BIN', copilot: 'COPILOT_BIN',
  'cursor-agent': 'CURSOR_AGENT_BIN', deepseek: 'DEEPSEEK_BIN', 'deepseek-harness': 'DSH_BIN', devin: 'DEVIN_BIN',
  mimo: 'MIMO_BIN', hermes: 'HERMES_BIN', kimi: 'KIMI_BIN', kiro: 'KIRO_BIN',
  kilo: 'KILO_BIN', opencode: 'OPENCODE_BIN', pi: 'PI_BIN', qoder: 'QODER_BIN',
  qwen: 'QWEN_BIN', 'trae-cli': 'TRAE_CLI_BIN', vibe: 'VIBE_BIN',
  'grok-build': 'GROK_BIN',
};

export function cliEnvFieldsForAgent(agentId: string): Array<{
  agentId: string; envKey: string; labelKey: keyof Dict; placeholder: string;
  labelSuffix?: string; secret?: boolean;
}> {
  const fields = AGENT_CLI_ENV_FIELDS.filter(field => field.agentId === agentId);
  const binKey = CLI_BINARY_KEYS[agentId];
  return binKey && !fields.some(field => field.envKey === binKey)
    ? [...fields, { agentId, envKey: binKey, labelKey: 'settings.cliExecutablePath', placeholder: '' }]
    : fields;
}

const AGENT_CLI_AUTH_ENV_KEYS = new Set([
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CODEX_API_KEY',
  'OPENAI_API_KEY',
]);
const AGENT_CLI_BASE_URL_ENV_KEYS = new Set(['ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL']);

export function updateAgentCliEnvValue(
  config: AppConfig,
  agentId: string,
  envKey: string,
  rawValue: string,
): AppConfig {
  const value = rawValue.trim();
  const agentCliEnv = { ...(config.agentCliEnv ?? {}) };
  const agentCliEnvIntent = { ...(config.agentCliEnvIntent ?? {}) };
  const nextAgentEnv = { ...(agentCliEnv[agentId] ?? {}) };
  const nextAgentIntent = { ...(agentCliEnvIntent[agentId] ?? {}) };
  if (value) {
    nextAgentEnv[envKey] = value;
  } else {
    delete nextAgentEnv[envKey];
  }

  const hasAuthKey = Object.keys(nextAgentEnv).some((key) => AGENT_CLI_AUTH_ENV_KEYS.has(key));
  if (
    (AGENT_CLI_AUTH_ENV_KEYS.has(envKey) && value) ||
    (AGENT_CLI_BASE_URL_ENV_KEYS.has(envKey) && hasAuthKey)
  ) {
    nextAgentIntent.apiKeyOverride = true;
  } else if (AGENT_CLI_AUTH_ENV_KEYS.has(envKey) && !hasAuthKey) {
    delete nextAgentIntent.apiKeyOverride;
  }

  if (Object.keys(nextAgentEnv).length > 0) {
    agentCliEnv[agentId] = nextAgentEnv;
  } else {
    delete agentCliEnv[agentId];
  }

  if (Object.keys(nextAgentEnv).length > 0 && Object.keys(nextAgentIntent).length > 0) {
    agentCliEnvIntent[agentId] = nextAgentIntent;
  } else {
    delete agentCliEnvIntent[agentId];
  }

  return {
    ...config,
    agentCliEnv: Object.keys(agentCliEnv).length > 0 ? agentCliEnv : {},
    agentCliEnvIntent: Object.keys(agentCliEnvIntent).length > 0 ? agentCliEnvIntent : {},
  };
}
