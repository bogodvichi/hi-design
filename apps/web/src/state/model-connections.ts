import { useEffect, useSyncExternalStore } from 'react';
import type {
  ConversationExecutionSelection,
  ModelConnection,
  SaveModelConnectionRequest,
  ModelConnectionHealthResponse,
} from '@open-design/contracts';
import { defaultAgentModelId, effectiveAgentModelId } from '../components/agentModelSelection';
import type { AgentInfo, AppConfig } from '../types';
import { isVisibleLocalCliAgent } from '../utils/visibleAgents';
import { KNOWN_PROVIDERS } from './config';
import { byokProviderRequiresApiKey } from '../utils/byokProvider';

let connections: ModelConnection[] = [];
let started = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const healthRequests = new Map<string, Promise<void>>();
const healthRevisions = new Map<string, number>();
const notifyConnections = () => listeners.forEach((listener) => listener());
export function checkModelConnectionAvailability(id: string): Promise<void> {
  const existing = healthRequests.get(id);
  if (existing) return existing;
  const connection = connections.find((connection) => connection.id === id);
  if (!connection) return Promise.resolve();
  connections = connections.map((connection) =>
    connection.id === id
      ? { ...connection, availability: 'checking' }
      : connection,
  );
  notifyConnections();
  const revision = healthRevisions.get(id) ?? 0;
  const request: Promise<void> = (async () => {
    let result: ModelConnectionHealthResponse;
    try {
      const response = await fetch(
        `/api/model-connections/${encodeURIComponent(id)}/test`,
        { method: 'POST' },
      );
      if (!response.ok) throw new Error('Cannot check connection');
      result = await response.json();
      if (!['available', 'unavailable'].includes(result.availability))
        throw new Error('Invalid availability');
    } catch {
      result = { availability: 'unavailable', checkedAt: Date.now() };
    }
    if ((healthRevisions.get(id) ?? 0) !== revision) return;
    connections = connections.map((connection) =>
      connection.id === id ? { ...connection, ...result } : connection,
    );
    notifyConnections();
  })().finally(() => {
    if (healthRequests.get(id) === request) healthRequests.delete(id);
  });
  healthRequests.set(id, request);
  return request;
}
export async function refreshModelConnections(
  { forceCheck = false }: { forceCheck?: boolean } = {},
) {
  const response = await fetch('/api/model-connections');
  if (!response.ok) throw new Error('Cannot load model connections');
  const data = await response.json();
  if (!Array.isArray(data?.connections))
    throw new Error('Invalid model connection catalogue');
  for (const next of data.connections as ModelConnection[]) {
    const previous = connections.find(
      (connection) => connection.id === next.id,
    );
    const identity = (connection: ModelConnection) => {
      const { availability: _state, checkedAt: _at, ...config } = connection;
      return JSON.stringify(config);
    };
    if (previous && identity(previous) !== identity(next)) {
      healthRevisions.set(next.id, (healthRevisions.get(next.id) ?? 0) + 1);
      healthRequests.delete(next.id);
    } else if (healthRequests.has(next.id)) {
      next.availability = 'checking';
    }
  }
  for (const previous of connections) {
    if (
      !data.connections.some((next: ModelConnection) => next.id === previous.id)
    ) {
      healthRevisions.set(
        previous.id,
        (healthRevisions.get(previous.id) ?? 0) + 1,
      );
      healthRequests.delete(previous.id);
    }
  }
  connections = data.connections;
  notifyConnections();
  const checks: Promise<void>[] = [];
  for (const connection of connections) {
    if (
      !connection.model.trim() ||
      (connection.requiresApiKey && !connection.apiKeyConfigured)
    ) {
      connections = connections.map((item) =>
        item.id === connection.id
          ? { ...item, availability: 'unavailable' }
          : item,
      );
    } else if (
      forceCheck ||
      connection.availability === undefined ||
      connection.availability === 'unknown' ||
      !connection.checkedAt ||
      Date.now() - connection.checkedAt > 60_000
    ) {
      checks.push(checkModelConnectionAvailability(connection.id));
    }
  }
  notifyConnections();
  // Manual rechecks bypass the freshness cache and stay busy until results arrive.
  if (forceCheck) await Promise.all(checks);
}
export function useModelConnections() {
  const result = useSyncExternalStore(
    subscribe,
    () => connections,
    () => connections,
  );
  useEffect(() => {
    if (!started) {
      started = true;
      void refreshModelConnections().catch(() => {
        started = false;
      });
    } else {
      for (const connection of connections) {
        if (
          connection.model.trim() &&
          (!connection.requiresApiKey || connection.apiKeyConfigured) &&
          (!connection.checkedAt || Date.now() - connection.checkedAt > 60_000)
        )
          void checkModelConnectionAvailability(connection.id);
      }
    }
  }, []);
  return result;
}
export async function saveModelConnection(
  id: string,
  input: SaveModelConnectionRequest,
) {
  const response = await fetch(
    `/api/model-connections/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  if (!response.ok)
    throw new Error(
      (await response.json()).error?.message ?? 'Cannot save connection',
    );
  healthRevisions.set(id, (healthRevisions.get(id) ?? 0) + 1);
  healthRequests.delete(id);
  await refreshModelConnections();
}
export function configForExecution(
  config: AppConfig,
  selection: ConversationExecutionSelection | null | undefined,
  providers: ModelConnection[],
): AppConfig {
  if (!selection) return config;
  if (selection.kind === 'cli')
    return {
      ...config,
      executionSelection: selection,
      mode: 'daemon',
      agentId: selection.agentId,
      agentModels: {
        ...config.agentModels,
        [selection.agentId]: {
          model: selection.model,
          reasoning: selection.reasoning,
          serviceTier: selection.serviceTier,
        },
      },
    };
  const c = providers.find((p) => p.id === selection.connectionId);
  return {
    ...config,
    executionSelection: selection,
    mode: 'api',
    apiProtocol: c?.protocol ?? 'openai',
    baseUrl: c?.baseUrl ?? '',
    apiProviderBaseUrl: c?.baseUrl,
    apiKey:
      c?.apiKeyConfigured || c?.requiresApiKey === false
        ? 'stored-connection'
        : '',
    apiVersion: c?.apiVersion,
    maxTokens: c?.maxTokens,
    byokImageModel: c?.byokImageModel,
    byokVideoModel: c?.byokVideoModel,
    byokSpeechModel: c?.byokSpeechModel,
    byokSpeechVoice: c?.byokSpeechVoice,
    model: selection.model,
  };
}
function legacyConnectionId(protocol: string, baseUrl: string) {
  if (baseUrl.includes('lanz.hikvision.com')) return 'lanz';
  let hash = 2166136261;
  for (const char of `${protocol}:${baseUrl}`)
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return `legacy-${(hash >>> 0).toString(16)}`;
}
export function isSelectableCliConnection(agent: AgentInfo): boolean {
  return agent.available && agent.authStatus !== 'missing' && isVisibleLocalCliAgent(agent);
}

export function configWithDefaultCli(config: AppConfig, agents: AgentInfo[]): AppConfig {
  if (config.executionSelection || config.mode !== 'daemon') return config;
  const current = agents.find((agent) => agent.id === config.agentId);
  if (config.agentId && !isVisibleLocalCliAgent({ id: config.agentId })) return config;
  if (current && isSelectableCliConnection(current)) return config;

  const agent = agents.find(isSelectableCliConnection);
  if (!agent) return config.agentId ? { ...config, agentId: null } : config;

  const choice = config.agentModels?.[agent.id];
  const model = choice?.model ?? defaultAgentModelId(agent);
  return {
    ...config,
    agentId: agent.id,
    agentModels: model
      ? { ...config.agentModels, [agent.id]: { ...choice, model } }
      : config.agentModels,
  };
}

export type ModelCheckResult = { config: AppConfig; agents: AgentInfo[] };
export type WaitForModelCheck = () => Promise<ModelCheckResult | null>;

export function amrProfileForConfig(config: AppConfig): string | null {
  const profile = config.agentCliEnv?.amr?.OPEN_DESIGN_AMR_PROFILE;
  return typeof profile === 'string' && profile ? profile : null;
}

export function isSameVerifiedCliModel(before: ModelCheckResult, after: ModelCheckResult): boolean {
  const id = before.config.agentId;
  if (!id || after.config.mode !== 'daemon' || after.config.agentId !== id) return false;
  if (amrProfileForConfig(before.config) !== amrProfileForConfig(after.config)) return false;
  const agent = after.agents.find((candidate) => candidate.id === id);
  if (!agent?.available || agent.authStatus === 'missing') return false;
  const previous = before.agents.find((candidate) => candidate.id === id);
  const model = effectiveAgentModelId(previous, before.config.agentModels?.[id]);
  if (model !== effectiveAgentModelId(agent, after.config.agentModels?.[id])) return false;
  return !previous?.models?.some((option) => option.id === model)
    || agent.models?.some((option) => option.id === model && option.enabled !== false) === true;
}

export function selectionForConfig(
  config: AppConfig,
): ConversationExecutionSelection | undefined {
  if (config.executionSelection) return config.executionSelection;
  if (config.mode === 'daemon') {
    if (!config.agentId) return undefined;
    return {
      kind: 'cli',
      agentId: config.agentId,
      ...config.agentModels?.[config.agentId],
    };
  }
  const protocol = config.apiProtocol ?? 'openai';
  const legacyId = legacyConnectionId(protocol, config.baseUrl);
  const connection = connections.find((c) => c.protocol === protocol && c.baseUrl === config.baseUrl)
    ?? connections.find((c) => c.id === legacyId);
  return {
    kind: 'api',
    connectionId: connection?.id ?? legacyId,
    model: config.model || connection?.model || '',
  };
}

/** Import complete legacy provider slots once; retained originals make source rollback non-destructive. */
export function preserveModelSwitchRollbackConfig() {
  const backupKey = 'open-design:config:before-model-switch';
  if (localStorage.getItem(backupKey) === null) {
    const previous = localStorage.getItem('open-design:config');
    if (previous !== null) localStorage.setItem(backupKey, previous);
  }
}
export async function migrateLegacyModelConnections(config: AppConfig) {
  preserveModelSwitchRollbackConfig();
  const entries = [
    ...Object.entries(config.apiProtocolConfigs ?? {}).map(([protocol, c]) => ({
      ...c!,
      protocol,
    })),
    ...Object.entries(config.byokProviderConfigDrafts ?? {}).map(
      ([key, d]) => ({ ...d.apiConfig, protocol: key.split(':')[0]! }),
    ),
    { ...config, protocol: config.apiProtocol ?? 'openai' },
  ];
  for (const c of entries) {
    const requiresApiKey = byokProviderRequiresApiKey(
      c.protocol as ModelConnection['protocol'],
      KNOWN_PROVIDERS.find(
        (p) => p.protocol === c.protocol && p.baseUrl === c.baseUrl,
      ),
      c.baseUrl,
    );
    if (
      !c.baseUrl ||
      !c.model?.trim() ||
      (requiresApiKey && !c.apiKey) ||
      c.apiKey === 'stored-connection' ||
      c.protocol === 'bedrock'
    )
      continue;
    // An unfinished legacy draft must not block the remaining valid connections.
    let url: URL;
    try {
      url = new URL(c.baseUrl);
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password
      )
        continue;
    } catch {
      continue;
    }
    const id = legacyConnectionId(c.protocol, c.baseUrl);
    if (id === 'lanz' && config.lanzAccountUsername) continue;
    if (
      connections.some(
        (p) => p.id === id && (id !== 'lanz' || p.apiKeyConfigured),
      )
    )
      continue;
    await saveModelConnection(id, {
      name: url.hostname,
      protocol: c.protocol as ModelConnection['protocol'],
      baseUrl: c.baseUrl,
      model: c.model ?? '',
      apiKey: c.apiKey,
      apiVersion: c.apiVersion,
      requiresApiKey,
      maxTokens:
        'maxTokens' in c && typeof c.maxTokens === 'number'
          ? c.maxTokens
          : undefined,
      byokImageModel: c.byokImageModel,
      byokVideoModel: c.byokVideoModel,
      byokSpeechModel: c.byokSpeechModel,
      byokSpeechVoice: c.byokSpeechVoice,
    });
  }
}
