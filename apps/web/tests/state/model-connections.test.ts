// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import type {
  ModelConnection,
  SaveModelConnectionRequest,
} from '@open-design/contracts';
import { DEFAULT_CONFIG } from '../../src/state/config';

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  vi.resetModules();
});

it('imports independent legacy providers and a keyless local endpoint once while retaining rollback config', async () => {
  const catalogue: ModelConnection[] = [];
  const saved: SaveModelConnectionRequest[] = [];
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      const input = JSON.parse(String(init.body)) as SaveModelConnectionRequest;
      saved.push(input);
      const { apiKey, ...publicInput } = input;
      catalogue.push({
        ...publicInput,
        id: url.split('/').at(-1)!,
        requiresApiKey: input.requiresApiKey !== false,
        apiKeyConfigured: Boolean(apiKey),
      });
    }
    return { ok: true, json: async () => ({ connections: catalogue }) };
  });
  vi.stubGlobal('fetch', request);
  const store = await import('../../src/state/model-connections');
  const config = {
    ...DEFAULT_CONFIG,
    baseUrl: 'https://first.test/v1',
    apiProtocol: 'openai' as const,
    apiKey: 'first-key',
    model: 'one',
    byokProviderConfigDrafts: {
      'openai:unfinished': { apiConfig: { baseUrl: 'unfinished-url', apiKey: 'draft-key', model: '' } },
      'openai:https://second.test/v1': {
        apiConfig: {
          baseUrl: 'https://second.test/v1',
          apiKey: 'second-key',
          model: 'two',
        },
      },
    },
    apiProtocolConfigs: {
      ollama: { baseUrl: 'http://localhost:11434', apiKey: '', model: 'local' },
    },
  };
  const original = JSON.stringify(config);
  localStorage.setItem('open-design:config', original);
  await store.migrateLegacyModelConnections(config);
  await store.migrateLegacyModelConnections(config);
  expect(saved).toHaveLength(3);
  expect(new Set(catalogue.map((c) => c.id)).size).toBe(3);
  expect(saved.find((c) => c.protocol === 'ollama')?.requiresApiKey).toBe(
    false,
  );
  expect(saved.find((c) => c.baseUrl === 'https://first.test/v1')?.apiKey).toBe(
    'first-key',
  );
  expect(
    saved.find((c) => c.baseUrl === 'https://second.test/v1')?.apiKey,
  ).toBe('second-key');
  expect(localStorage.getItem('open-design:config:before-model-switch')).toBe(
    original,
  );
  expect(localStorage.getItem('open-design:config')).toBe(original);
});

it('rejects a malformed catalogue without replacing the last usable snapshot', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }),
  );
  const store = await import('../../src/state/model-connections');
  await expect(store.refreshModelConnections()).rejects.toThrow(/catalogue/);
});
