import type { Express } from 'express';
import type { ServerContext } from '../server-context.js';
import { ModelConnectionStore } from '../storage/model-connections.js';
import { listProviderModels } from '../integrations/provider-models.js';
import { LanzAccountService } from '../integrations/lanz-account.js';
import { readSsoConfigFile } from '../http/hik_logins/hicoo.js';

export interface RegisterModelConnectionRoutesDeps {
  paths: Pick<ServerContext['paths'], 'RUNTIME_DATA_DIR'>;
  http: Pick<ServerContext['http'], 'requireLocalDaemonRequest'>;
}

export function registerModelConnectionRoutes(
  app: Express,
  deps: RegisterModelConnectionRoutesDeps,
): void {
  const dataDir = deps.paths.RUNTIME_DATA_DIR;
  const local = deps.http.requireLocalDaemonRequest;
  const store = new ModelConnectionStore(dataDir);
  const lanz = new LanzAccountService(dataDir);
  app.get('/api/model-connections', local, async (_req, res) => {
    const connections = store.list();
    const account = readSsoConfigFile(dataDir);
    if (account?.username)
      connections.find((c) => c.id === 'lanz')!.apiKeyConfigured = true;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ connections });
  });
  app.put('/api/model-connections/:id', local, (req, res) => {
    try {
      res.json({ connection: store.save(String(req.params.id), req.body) });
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
      res.json({ ok: true });
    } catch {
      res
        .status(400)
        .json({ error: { message: 'Cannot remove this connection' } });
    }
  });
  app.get('/api/model-connections/:id/models', local, async (req, res) => {
    try {
      const connection = store.resolve(String(req.params.id));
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
