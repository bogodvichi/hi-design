import { useEffect, useSyncExternalStore } from 'react';
import type {
  ConversationExecutionSelection,
  ModelConnection,
  SaveModelConnectionRequest,
} from '@open-design/contracts';
import type { AppConfig } from '../types';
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
export async function refreshModelConnections() {
  const response = await fetch('/api/model-connections');
  if (!response.ok) throw new Error('Cannot load model connections');
  const data = await response.json();
  if (!Array.isArray(data?.connections))
    throw new Error('Invalid model connection catalogue');
  connections = data.connections;
  listeners.forEach((l) => l());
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
export function selectionForConfig(
  config: AppConfig,
): ConversationExecutionSelection {
  return (
    config.executionSelection ??
    (config.mode === 'daemon'
      ? {
          kind: 'cli',
          agentId: config.agentId ?? 'codex',
          ...config.agentModels?.[config.agentId ?? ''],
        }
      : {
          kind: 'api',
          connectionId:
            connections.find(
              (c) =>
                c.protocol === config.apiProtocol &&
                c.baseUrl === config.baseUrl,
            )?.id ??
            legacyConnectionId(config.apiProtocol ?? 'openai', config.baseUrl),
          model: config.model,
        })
  );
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
      (requiresApiKey && !c.apiKey) ||
      c.apiKey === 'stored-connection' ||
      c.protocol === 'bedrock'
    )
      continue;
    // An unfinished legacy draft must not block the remaining valid connections.
    let url: URL;
    try {
      url = new URL(c.baseUrl);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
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
    });
  }
}
