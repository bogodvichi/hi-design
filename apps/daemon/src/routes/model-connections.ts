import type { Express } from 'express';
import { createHash } from 'node:crypto';
import { LANZ_DEFAULT_MODEL, type ModelConnectionHealthResponse, type ModelConnectionKeyResponse, type PresetProviderModelsResponse } from '@open-design/contracts';
import { testProviderConnection } from '../connectionTest.js';
import type { ServerContext } from '../server-context.js';
import { ModelConnectionStore } from '../storage/model-connections.js';
import { listProviderModels } from '../integrations/provider-models.js';
import { accountStamp, LanzAccountService } from '../integrations/lanz-account.js';
import { readSsoConfigFile } from '../http/hik_logins/hicoo.js';
import { createPresetProviderModelLookup } from '../integrations/preset-provider-models.js';

export interface RegisterModelConnectionRoutesDeps {
  paths: Pick<ServerContext['paths'], 'RUNTIME_DATA_DIR'>;
  http: Pick<ServerContext['http'], 'requireLocalDaemonRequest'>;
  testConnection?: typeof testProviderConnection;
  listModels?: typeof listProviderModels;
  readLanzSession?: () => ReturnType<typeof readSsoConfigFile>;
  lanzAccountService?: Pick<LanzAccountService, 'load'>;
}

export function registerModelConnectionRoutes(
  app: Express,
  deps: RegisterModelConnectionRoutesDeps,
): void {
  const dataDir = deps.paths.RUNTIME_DATA_DIR;
  const local = deps.http.requireLocalDaemonRequest;
  const store = new ModelConnectionStore(dataDir);
  const readLanzSession = deps.readLanzSession ?? (() => readSsoConfigFile(dataDir));
  const lanz = deps.lanzAccountService ?? new LanzAccountService(dataDir, { readSession: readLanzSession });
  const listModels = deps.listModels ?? listProviderModels;
  const testConnection = deps.testConnection ?? testProviderConnection;
  const presetModels = createPresetProviderModelLookup();
  const health = new Map<
    string,
    ModelConnectionHealthResponse & { fingerprint: string }
  >();
  const fingerprint = (id: string) =>
    createHash('sha256')
      .update(
        JSON.stringify({
          connection: store.resolve(id),
          account: id === 'lanz' ? accountStamp(readLanzSession()) : null,
        }),
      )
      .digest('hex');
  const cachedHealth = (id: string) => {
    const cached = health.get(id);
    return cached &&
      cached.fingerprint === fingerprint(id) &&
      Date.now() - cached.checkedAt < 60_000
      ? cached
      : null;
  };
  let lanzBootstrap: { stamp: string; retryAfter: number; promise: Promise<boolean> } | undefined;
  async function bootstrapLanz(): Promise<boolean> {
    const session = readLanzSession();
    const stamp = accountStamp(session);
    if (!stamp) return false;
    const current = store.resolve('lanz');
    const needsCatalog = !current.model || current.models == null;
    if (!needsCatalog && current.apiKey) return false;
    if (lanzBootstrap?.stamp === stamp && Date.now() < lanzBootstrap.retryAfter) return lanzBootstrap.promise;
    const revision = fingerprint('lanz');
    const promise = (async () => {
      const [account, result] = await Promise.all([
        current.apiKey ? null : lanz.load(),
        needsCatalog ? listModels({ ...current, lanzSession: session }) : null,
      ]);
      if (stamp !== accountStamp(readLanzSession())) return false;
      const automatedKeyAvailable = Boolean(account?.ok);
      if ((!current.apiKey && !automatedKeyAvailable) || !result?.ok || !result.models?.length || revision !== fingerprint('lanz')) return automatedKeyAvailable;
      const models = result.models.slice(0, 500).map(({ id, label, supportsImageInput }) => ({
        id, label, ...(supportsImageInput === undefined ? {} : { supportsImageInput }),
      }));
      const defaultModel = models.find((model) => model.id === LANZ_DEFAULT_MODEL) ?? models[0]!;
      if (current.model && !models.some((model) => model.id === current.model)) {
        if (models.length === 500) models.pop();
        models.unshift({ id: current.model, label: current.model });
      }
      store.save('lanz', { ...current, models, model: current.model || defaultModel.id }, automatedKeyAvailable);
      health.delete('lanz');
      return automatedKeyAvailable;
    })().catch(() => false).finally(() => {
      if (lanzBootstrap?.promise === promise) lanzBootstrap.retryAfter = Date.now() + 60_000;
    });
    lanzBootstrap = { stamp, retryAfter: Infinity, promise };
    return promise;
  }

  app.get('/api/model-connections', local, async (_req, res) => {
    const automatedKeyAvailable = await bootstrapLanz();
    const connections = store.list();
    if (automatedKeyAvailable)
      connections.find((c) => c.id === 'lanz')!.apiKeyConfigured = true;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      connections: connections.map((connection) => {
        const result = cachedHealth(connection.id);
        return {
          ...connection,
          availability: result?.availability ?? 'unknown',
          ...(result ? { checkedAt: result.checkedAt } : {}),
        };
      }),
    });
  });
  app.get('/api/model-connections/preset-models', local, async (req, res) => {
    const provider = req.query.provider;
    if (typeof provider !== 'string' || !/^[a-z0-9-]{1,64}$/.test(provider)) {
      return res.status(400).json({ error: { message: 'Invalid public provider ID' } });
    }
    return res.json({ models: await presetModels(provider) } satisfies PresetProviderModelsResponse);
  });
  app.post('/api/model-connections/:id/key', local, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const fetchSite = req.get('sec-fetch-site');
    const origin = req.get('origin');
    // The web sidecar rewrites its own origin to the daemon origin. Use that
    // exact match when the browser sends Origin without Fetch Metadata.
    const requestOrigin = `${req.protocol}://${req.get('host')}`;
    if (fetchSite !== undefined ? fetchSite !== 'same-origin' : origin && origin !== requestOrigin) {
      return res.status(403).json({ error: { message: 'A same-origin request is required' } });
    }
    try {
      const connection = store.resolve(String(req.params.id));
      const account = connection.id === 'lanz' && !connection.apiKey ? await lanz.load() : null;
      const apiKey = connection.apiKey || (account?.ok ? account.apiKey : '');
      if (!apiKey) return res.status(404).json({ error: { message: 'No API key available' } });
      return res.json({ apiKey } satisfies ModelConnectionKeyResponse);
    } catch {
      return res.status(404).json({ error: { message: 'No API key available' } });
    }
  });
  app.put('/api/model-connections/:id', local, async (req, res) => {
    try {
      const id = String(req.params.id);
      const useAutomaticCredential = id === 'lanz' && !(req.body?.apiKey ?? store.resolve(id).apiKey);
      const account = useAutomaticCredential ? await lanz.load() : null;
      const connection = store.save(
        id,
        req.body,
        Boolean(account?.ok),
      );
      if (id === 'lanz') lanzBootstrap = undefined;
      health.delete(id);
      res.json({ connection: account?.ok ? { ...connection, apiKeyConfigured: true } : connection });
    } catch (error) {
      res.status(400).json({
        error: {
          message:
            error instanceof Error ? error.message : 'Invalid connection',
        },
      });
    }
  });
  app.delete('/api/model-connections/:id', local, (req, res) => {
    try {
      store.remove(String(req.params.id));
      health.delete(String(req.params.id));
      res.json({ ok: true });
    } catch {
      res
        .status(400)
        .json({ error: { message: 'Cannot remove this connection' } });
    }
  });
  app.post('/api/model-connections/:id/test', local, async (req, res) => {
    const id = String(req.params.id);
    try {
      const cached = cachedHealth(id);
      if (cached)
        return res.json({
          availability: cached.availability,
          checkedAt: cached.checkedAt,
        });
      const connection = store.resolve(id);
      const revision = fingerprint(id);
      const account =
        id === 'lanz' && !connection.apiKey && connection.model.trim() ? await lanz.load() : null;
      const apiKey = connection.apiKey || (account?.ok ? account.apiKey : '');
      const complete = Boolean(
        connection.model.trim() && (!connection.requiresApiKey || apiKey),
      );
      let available = false;
      if (complete) {
        const input = { ...connection, apiKey };
        let result = await testConnection(input);
        if (!result.ok && result.kind === 'timeout' && fingerprint(id) === revision) {
          result = await testConnection(input);
        }
        available = result.ok;
      }
      const checked: ModelConnectionHealthResponse = {
        availability: available ? 'available' : 'unavailable',
        checkedAt: Date.now(),
      };
      health.set(id, { ...checked, fingerprint: revision });
      return res.json(checked);
    } catch {
      return res.json({
        availability: 'unavailable',
        checkedAt: Date.now(),
      } satisfies ModelConnectionHealthResponse);
    }
  });
  app.get('/api/model-connections/:id/models', local, async (req, res) => {
    try {
      const id = String(req.params.id);
      if (id === 'lanz' && req.query.discover !== '1') await bootstrapLanz();
      const connection = store.resolve(id);
      if (req.query.discover !== '1' && connection.models != null) return res.json({ ok: true, models: connection.models.map(m => ({ ...m, label: m.label || m.id })) });
      res.json(
        await listModels({
          ...connection,
          lanzSession: readLanzSession(),
        }),
      );
    } catch {
      res
        .status(400)
        .json({ error: { message: 'Cannot load models for this connection' } });
    }
  });
}
