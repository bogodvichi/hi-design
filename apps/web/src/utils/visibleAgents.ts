import type { AgentInfo } from '../types';

const HIDDEN_LOCAL_CLI_AGENT_IDS = new Set(['byok-opencode', 'amr']);

export function isVisibleLocalCliAgent(agent: Pick<AgentInfo, 'id'>): boolean {
  return !HIDDEN_LOCAL_CLI_AGENT_IDS.has(agent.id);
}

/**
 * How many detected agents the picker will actually present as usable.
 *
 * Counting the raw detection list instead would include agents that are
 * deliberately hidden from the UI, so a rescan could announce more CLIs than
 * the list beneath it ever renders — "3 available" above a list of two.
 */
export function availableVisibleAgentCount(agents: AgentInfo[]): number {
  return agents.filter((agent) => isVisibleLocalCliAgent(agent) && agent.available)
    .length;
}

export function deepSeekHarnessNeedsSetup(agent: AgentInfo): boolean {
  return (
    agent.id === 'deepseek-harness' &&
    !agent.available &&
    Boolean(agent.path) &&
    Boolean(
      agent.diagnostics?.some(
        (diagnostic) => diagnostic.reason === 'runtime-profile-incompatible',
      ),
    )
  );
}

export function isInstalledLocalCliAgent(agent: AgentInfo): boolean {
  if (agent.available || deepSeekHarnessNeedsSetup(agent)) return true;
  return agent.id === 'deepseek-harness' && Boolean(agent.path) && Boolean(agent.diagnostics?.some(
    ({ reason }) => reason === 'version-probe-failed' || reason === 'runtime-profile-probe-failed',
  ));
}

// The settings catalog recommends a subset of the CLIs that HiDesign can run.
// Keep compatibility adapters, including Cursor Agent, out of new installs.
const INSTALLABLE_LOCAL_CLI_IDS = [
  'deepseek-harness',
  'qwen',
  'kimi',
  'qoder',
  'mimo',
  'codebuddy',
  'trae-cli',
  'opencode',
  'claude',
  'codex',
  'copilot',
  'grok-build',
];

export function listInstallableLocalCliAgents(agents: AgentInfo[]): AgentInfo[] {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  return INSTALLABLE_LOCAL_CLI_IDS.flatMap((id) => {
    const agent = byId.get(id);
    return agent && !isInstalledLocalCliAgent(agent) ? [agent] : [];
  });
}

const INSTALLED_CLI_NAMES_KEY = 'open-design:installed-cli-names';
type CliIdentity = Pick<AgentInfo, 'id' | 'name'>;

// Only labels are retained for pending rows. Availability, paths and models
// must always come from the current daemon scan.
export function rememberInstalledCliNames(agents: AgentInfo[]): void {
  const names = agents.filter(isVisibleLocalCliAgent).filter(isInstalledLocalCliAgent)
    .map(({ id, name }) => ({ id, name }));
  try { localStorage.setItem(INSTALLED_CLI_NAMES_KEY, JSON.stringify(names)); } catch { /* Storage is optional. */ }
}

export function readInstalledCliNames(): CliIdentity[] {
  try {
    const names: unknown = JSON.parse(localStorage.getItem(INSTALLED_CLI_NAMES_KEY) ?? '[]');
    if (Array.isArray(names)) return names.filter((item): item is CliIdentity =>
      typeof item?.id === 'string' && typeof item.name === 'string');
  } catch { /* A fresh scan works without storage. */ }
  return [];
}
