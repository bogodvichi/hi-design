import { randomUUID } from 'node:crypto';
import type { Express, Request } from 'express';
import type { McpConnectionProbeRequest } from '@open-design/contracts';
import { readMcpConfig, sanitizeMcpServer, updateMcpServer } from '../mcp-config.js';
import { accountResourceScope } from '../services/account-resources.js';
import { mcpConnectionConfigKey, probeMcpConnection } from '../services/mcp-connection.js';

export function registerMcpConnectionRoutes(app: Express, options: {
  dataDir: string;
  isLocalSameOrigin: (req: Request, port: number) => boolean;
  getPort: () => number;
}): void {
  app.post('/api/mcp/servers/:serverId/probe', async (req, res) => {
    if (!options.isLocalSameOrigin(req, options.getPort())) return res.status(403).json({ error: 'CROSS_ORIGIN_REQUEST' });
    const owner = accountResourceScope(options.dataDir)?.workspaceId;
    const controller = new AbortController();
    const cancel = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', cancel);
    try {
      const cfg = await readMcpConfig(options.dataDir);
      if (!cfg.servers.some(server => server.id === req.params.serverId)) return res.status(404).json({ error: 'MCP_SERVER_NOT_FOUND' });
      const credentials = (req.body as McpConnectionProbeRequest | undefined)?.credentials;
      const attempt = randomUUID();
      const server = await updateMcpServer(options.dataDir, String(req.params.serverId), current => {
        if (controller.signal.aborted || accountResourceScope(options.dataDir)?.workspaceId !== owner) return null;
        const next = sanitizeMcpServer({ ...current, ...(credentials?.env ? { env: credentials.env } : {}),
          ...(credentials?.headers ? { headers: credentials.headers } : {}), connectionAttemptId: attempt });
        if (next) delete next.connection;
        return next;
      });
      if (!server) return res.status(409).json({ error: 'MCP_CONFIG_CHANGED' });
      if (accountResourceScope(options.dataDir)?.workspaceId !== owner) return res.status(409).json({ error: 'ACCOUNT_CHANGED' });
      const result = await probeMcpConnection(server, { dataDir: options.dataDir, signal: controller.signal });
      if (controller.signal.aborted) return;
      if (accountResourceScope(options.dataDir)?.workspaceId !== owner) return res.status(409).json({ error: 'ACCOUNT_CHANGED' });
      const active = await updateMcpServer(options.dataDir, server.id, current => {
        if (controller.signal.aborted || accountResourceScope(options.dataDir)?.workspaceId !== owner || current.connectionAttemptId !== attempt
          || mcpConnectionConfigKey(current) !== mcpConnectionConfigKey(server)) return null;
        delete current.connectionAttemptId;
        return { ...current, connection: result };
      });
      if (!active) return res.status(409).json({ error: 'MCP_CONFIG_CHANGED' });
      return res.json(result);
    } catch {
      if (!controller.signal.aborted) return res.status(500).json({ error: 'MCP_CONNECTION_FAILED' });
    } finally {
      res.off('close', cancel);
    }
  });
}
