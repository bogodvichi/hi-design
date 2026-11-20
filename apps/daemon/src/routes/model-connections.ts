import type { Express } from 'express';
import { createHash } from 'node:crypto';
import type { ModelConnectionHealthResponse } from '@open-design/contracts';
import { testProviderConnection } from '../connectionTest.js';
import type { ServerContext } from '../server-context.js';
import { ModelConnectionStore } from '../storage/model-connections.js';
import { listProviderModels } from '../integrations/provider-models.js';
import { LanzAccountService } from '../integrations/lanz-account.js';
import { readSsoConfigFile } from '../http/hik_logins/hicoo.js';

export interface RegisterModelConnectionRoutesDeps {
  paths: Pick<ServerContext['paths'], 'RUNTIME_DATA_DIR'>;
  http: Pick<ServerContext['http'], 'requireLocalDaemonRequest'>;
  testConnection?: typeof testProviderConnection;
}

export function registerModelConnectionRoutes(
  app: Express,
  deps: RegisterModelConnectionRoutesDeps,
): void {
  const dataDir = deps.paths.RUNTIME_DATA_DIR;
  const local = deps.http.requireLocalDaemonRequest;
  const store = new ModelConnectionStore(dataDir);
  const lanz = new LanzAccountService(dataDir);
  const health = new Map<
    string,
    ModelConnectionHealthResponse & { fingerprint: string }
  >();
  const fingerprint = (id: string) =>
    createHash('sha256')
      .update(
        JSON.stringify({
          connection: store.resolve(id),
          account: id === 'lanz' ? readSsoConfigFile(dataDir) : null,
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
  app.get('/api/model-connections', local, async (_req, res) => {
    const connections = store.list();
    const account = readSsoConfigFile(dataDir);
    if (account?.username)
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
  app.put('/api/model-connections/:id', local, (req, res) => {
    try {
      const id = String(req.params.id);
      const connection = store.save(
        id,
        req.body,
        id === 'lanz' && Boolean(readSsoConfigFile(dataDir)?.username),
      );
      health.delete(id);
      res.json({ connection });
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
        id === 'lanz' && connection.model.trim() ? await lanz.load() : null;
      const apiKey = account?.ok ? account.apiKey : connection.apiKey;
      const complete = Boolean(
        connection.model.trim() && (!connection.requiresApiKey || apiKey),
      );
      const result = complete
        ? await (deps.testConnection ?? testProviderConnection)({
            ...connection,
            apiKey,
          })
        : { ok: false };
      const checked: ModelConnectionHealthResponse = {
        availability: result.ok ? 'available' : 'unavailable',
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
      const connection = store.resolve(String(req.params.id));
      if (req.query.discover !== '1' && connection.models != null) return res.json({ ok: true, models: connection.models.map(m => ({ ...m, label: m.label || m.id })) });
      const account = connection.id === 'lanz' ? await lanz.load() : null;
      res.json(
        await listProviderModels({
          ...connection,
          apiKey: account?.ok ? account.apiKey : connection.apiKey,
          lanzSession: readSsoConfigFile(dataDir),
        }),
      );
    } catch {
      res
        .status(400)
        .json({ error: { message: 'Cannot load models for this connection' } });
    }
  });
}
