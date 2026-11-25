import type { ConnectionModelDefinition } from '@open-design/contracts';

const CATALOG_URL = 'https://models.dev/api.json';
const REFRESH_INTERVAL_MS = 4 * 60 * 60 * 1000;
const RETRY_INTERVAL_MS = 60 * 1000;

interface PublicModel {
  name?: string;
  status?: string;
  release_date?: string;
  tool_call?: boolean;
  modalities?: { input?: string[]; output?: string[] };
}

type PublicCatalog = Record<string, { models?: Record<string, PublicModel> }>;

export function createPresetProviderModelLookup() {
  let catalog: PublicCatalog = {};
  let refreshAfter = 0;
  let pending: Promise<void> | undefined;

  async function refresh() {
    try {
      const response = await fetch(CATALOG_URL, {
        signal: AbortSignal.timeout(20_000),
        headers: { 'Accept-Encoding': 'br' },
        redirect: 'error',
        credentials: 'omit',
      });
      if (!response.ok) throw new Error('Public model catalog unavailable');
      const next = await response.json() as PublicCatalog;
      if (!next?.openai?.models) throw new Error('Invalid public model catalog');
      catalog = next;
      refreshAfter = Date.now() + REFRESH_INTERVAL_MS;
    } catch {
      refreshAfter = Date.now() + RETRY_INTERVAL_MS;
    }
  }

  return async (provider: string): Promise<ConnectionModelDefinition[]> => {
    if (Date.now() >= refreshAfter) {
      pending ??= refresh().finally(() => { pending = undefined; });
      await pending;
    }
    if (!Object.hasOwn(catalog, provider)) return [];
    return Object.entries(catalog[provider]?.models ?? {})
      .filter(([id, model]) => id.length <= 512 && model?.tool_call === true &&
        model.status !== 'deprecated' &&
        model.modalities?.input?.includes('text') && model.modalities?.output?.includes('text'))
      .sort(([, a], [, b]) =>
        Number(Boolean(a.status)) - Number(Boolean(b.status)) ||
        (b.release_date ?? '').localeCompare(a.release_date ?? ''))
      .slice(0, 24)
      .map(([id, model]) => ({
        id,
        label: model.name?.slice(0, 512) || id,
        supportsImageInput: model.modalities?.input?.includes('image') ?? false,
      }));
  };
}
