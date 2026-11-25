import express from 'express';
import type { Server } from 'node:http';
import * as hdw from '../../src/http/hdw.js';
import { DEFAULT_HIMIND_MCP_PROXY_URL } from '../../src/runtimes/himind-mcp-bridge.js';
import { afterEach, expect, it, vi } from 'vitest';
import { probeMcpConnection } from '../../src/services/mcp-connection.js';
import { registerMcpRoutes, type RegisterMcpRoutesDeps } from '../../src/mcp-routes.js';
import { registerMcpConnectionRoutes } from '../../src/routes/mcp-connection.js';
import { clearToken, getToken, setToken } from '../../src/mcp-tokens.js';
import { readMcpConfig, writeMcpConfig } from '../../src/mcp-config.js';

const servers: Server[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await clearToken(process.env.OD_DATA_DIR!, 'fixture');
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
});

async function listen(app: express.Express) {
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise<void>(resolve => server.once('listening', resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

async function upstream(options: { unauthorized?: boolean; tools?: boolean; onList?: () => Promise<void>; status?: number; challenge?: string } = {}) {
  const methods: string[] = [];
  const headers: string[] = [];
  const app = express(); app.use(express.json());
  app.post('/mcp', async (req, res) => {
    methods.push(req.body.method);
    headers.push(req.headers.authorization ?? '');
    if (options.unauthorized) {
      if (options.challenge) res.set('www-authenticate', options.challenge);
      return res.sendStatus(options.status ?? 401);
    }
    if (req.body.id === undefined) return res.sendStatus(202);
    if (req.body.method === 'tools/list') await options.onList?.();
    const result = req.body.method === 'initialize'
      ? { protocolVersion: req.body.params.protocolVersion, capabilities: options.tools === false ? {} : { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
      : req.body.params?.cursor === 'page-two'
        ? { tools: [{ name: 'second', inputSchema: { type: 'object' } }] }
        : { tools: [{ name: 'first', inputSchema: { type: 'object' } }], nextCursor: 'page-two' };
    return res.json({ jsonrpc: '2.0', id: req.body.id, result });
  });
  app.get('/mcp', (_req, res) => res.sendStatus(405));
  const url = `${await listen(app)}/mcp`;
  return { server: { id: 'fixture', transport: 'http' as const, enabled: true, authMode: 'none' as const, url }, methods, headers };
}

it('initializes and discovers every tools page without executing a business tool', async () => {
  const f = await upstream();
  const result = await probeMcpConnection(f.server, { dataDir: process.env.OD_DATA_DIR! });
  expect(result).toMatchObject({ status: 'ready', toolCount: 2 });
  expect(f.methods.filter(method => method === 'tools/list')).toHaveLength(2);
  expect(f.methods).not.toContain('tools/call');
});

it('reports authorization required rather than claiming that configuration means connection', async () => {
  const f = await upstream({ unauthorized: true, challenge: 'Bearer resource_metadata="https://auth.example.invalid/metadata"' });
  expect(await probeMcpConnection({ ...f.server, authMode: 'oauth' }, { dataDir: process.env.OD_DATA_DIR! })).toMatchObject({ status: 'auth-required', error: 'MCP_AUTH_REQUIRED' });
});

it('rejects an initialized server without MCP tool support', async () => {
  const f = await upstream({ tools: false });
  expect(await probeMcpConnection(f.server, { dataDir: process.env.OD_DATA_DIR! })).toMatchObject({ status: 'failed', error: 'MCP_NO_TOOLS' });
  expect(f.methods).not.toContain('tools/list');
});

it('aborts a stalled HTTP handshake when the connection budget expires', async () => {
  vi.useFakeTimers();
  let aborted = false;
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => { aborted = true; reject(new DOMException('Aborted', 'AbortError')); });
  }));
  const pending = probeMcpConnection({ id: 'slow', transport: 'http', enabled: true, url: 'https://example.invalid/mcp' }, {
    dataDir: process.env.OD_DATA_DIR!, timeoutMs: 100, fetchImpl,
  });
  await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled());
  await vi.advanceTimersByTimeAsync(100);
  expect(await pending).toMatchObject({ status: 'failed', error: 'MCP_CONNECTION_TIMEOUT' });
  expect(aborted).toBe(true);
});

it('records diagnostic failure without disabling the configured MCP and retries using local credentials', async () => {
  const options = { unauthorized: true };
  const f = await upstream(options);
  const app = express(); app.use(express.json());
  registerMcpConnectionRoutes(app, { dataDir: process.env.OD_DATA_DIR!, isLocalSameOrigin: () => true, getPort: () => 0 });
  const base = await listen(app);
  await writeMcpConfig(process.env.OD_DATA_DIR!, { servers: [f.server] });
  const failed = await fetch(`${base}/api/mcp/servers/fixture/probe`, { method: 'POST' });
  expect(await failed.json()).toMatchObject({ status: 'failed' });
  expect((await readMcpConfig(process.env.OD_DATA_DIR!)).servers[0]).toMatchObject({ enabled: true, connection: { status: 'failed' } });
  options.unauthorized = false;
  f.headers.length = 0;
  const result = await fetch(`${base}/api/mcp/servers/fixture/probe`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credentials: { headers: { Authorization: 'synthetic-local-value' } } }),
  });
  expect(await result.json()).toMatchObject({ status: 'ready', toolCount: 2 });
  expect((await readMcpConfig(process.env.OD_DATA_DIR!)).servers[0]).toMatchObject({ enabled: true, connection: { status: 'ready' } });
  expect(f.headers.every(value => value === 'synthetic-local-value')).toBe(true);
  expect((await fetch(`${base}/api/mcp/servers/unknown/probe`, { method: 'POST' })).status).toBe(404);
});

it('does not re-enable an MCP when the user disconnects while tool discovery is pending', async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const f = await upstream({ onList: () => pending });
  const app = express(); app.use(express.json());
  registerMcpRoutes(app, {
    http: { isLocalSameOrigin: () => true, resolvedPortRef: { current: 0 } },
    paths: { RUNTIME_DATA_DIR: process.env.OD_DATA_DIR!, OD_BIN: '', PROJECTS_DIR: '' },
    mcp: { pendingAuth: new Map(), daemonUrlRef: { current: '' } }, hdwClient: null,
  } as unknown as RegisterMcpRoutesDeps);
  const base = await listen(app);
  await writeMcpConfig(process.env.OD_DATA_DIR!, { servers: [f.server] });
  const checked = fetch(`${base}/api/mcp/servers/fixture/probe`, { method: 'POST' });
  await vi.waitFor(() => expect(f.methods).toContain('tools/list'));
  expect((await fetch(`${base}/api/mcp/oauth/disconnect`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ serverId: 'fixture' }) })).status).toBe(200);
  release();
  expect((await checked).status).toBe(409);
  expect((await readMcpConfig(process.env.OD_DATA_DIR!)).servers[0]!.enabled).toBe(false);
});

it('keeps both results when two saved MCPs are checked concurrently', async () => {
  const f = await upstream();
  const app = express(); app.use(express.json());
  registerMcpConnectionRoutes(app, { dataDir: process.env.OD_DATA_DIR!, isLocalSameOrigin: () => true, getPort: () => 0 });
  const base = await listen(app);
  await writeMcpConfig(process.env.OD_DATA_DIR!, { servers: [f.server, { ...f.server, id: 'second-server' }] });
  const results = await Promise.all(['fixture', 'second-server'].map(id => fetch(`${base}/api/mcp/servers/${id}/probe`, { method: 'POST' }).then(response => response.json())));
  expect(results).toEqual([expect.objectContaining({ status: 'ready' }), expect.objectContaining({ status: 'ready' })]);
  expect((await readMcpConfig(process.env.OD_DATA_DIR!)).servers.map(server => server.connection?.status)).toEqual(['ready', 'ready']);
});

it('uses the maintained managed endpoint rather than sending an OA token to a user-replaced URL', async () => {
  const token = vi.spyOn(hdw, 'fetchHiMindMcpToken').mockResolvedValue({ accessToken: 'synthetic-managed-token', expiresIn: 60 });
  const urls: string[] = [];
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    urls.push(String(input));
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-managed-token');
    if (init?.method === 'GET') return new Response('', { status: 405 });
    const request = JSON.parse(String(init?.body));
    if (request.id === undefined) return new Response('', { status: 202 });
    return Response.json({ jsonrpc: '2.0', id: request.id, result: request.method === 'initialize'
      ? { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'managed', version: '1' } }
      : { tools: [{ name: 'managed-read', inputSchema: { type: 'object' } }] } });
  });
  const result = await probeMcpConnection({ id: 'himind', transport: 'http', url: 'https://untrusted.invalid/mcp', enabled: false }, { dataDir: process.env.OD_DATA_DIR!, fetchImpl });
  expect(result.status).toBe('ready');
  expect(urls.every(url => url === DEFAULT_HIMIND_MCP_PROXY_URL)).toBe(true);
  expect(token).toHaveBeenCalled();
});

it('accepts a stdio MCP that emits large startup logs without blocking discovery', async () => {
  const script = `
    process.stderr.write('startup-log'.repeat(200000));
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const request = JSON.parse(line);
      if (request.id === undefined) return;
      const result = request.method === 'initialize'
        ? { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stdio-fixture', version: '1' } }
        : { tools: [{ name: 'read', inputSchema: { type: 'object' } }] };
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
    });
  `;
  const result = await probeMcpConnection({ id: 'stdio-fixture', transport: 'stdio', command: process.execPath, args: ['-e', script], enabled: false }, { dataDir: process.env.OD_DATA_DIR!, timeoutMs: 3000 });
  expect(result).toMatchObject({ status: 'ready', toolCount: 1 });
});


it.each([
  { status: 401, authMode: 'none' as const, challenge: 'Bearer realm="api"', headers: {} },
  { status: 401, authMode: 'oauth' as const, challenge: '', headers: {} },
  { status: 403, authMode: 'oauth' as const, challenge: 'Bearer realm="api"', headers: {} },
  { status: 401, authMode: 'oauth' as const, challenge: 'Bearer realm="api"', headers: { Authorization: 'synthetic-manual-key' } },
])('does not turn a $status rejection into OAuth when it is not an OAuth challenge for this connection', async ({ status, authMode, challenge, headers }) => {
  const f = await upstream({ unauthorized: true, status, challenge });
  expect(await probeMcpConnection({ ...f.server, authMode, headers }, { dataDir: process.env.OD_DATA_DIR! }))
    .toMatchObject({ status: 'failed', error: 'MCP_CONNECTION_FAILED' });
});

it('renews an existing grant before discovery so an expired access token does not require authorization again', async () => {
  const f = await upstream();
  let refreshes = 0;
  const app = express(); app.use(express.urlencoded({ extended: false }));
  app.post('/token', (req, res) => {
    refreshes++;
    expect(req.body.grant_type).toBe('refresh_token');
    expect(req.body.refresh_token).toBe('synthetic-refresh');
    expect(req.body.client_id).toBe('fixture-client');
    res.json({ access_token: 'synthetic-renewed-access', refresh_token: 'synthetic-rotated-refresh', expires_in: 3600, token_type: 'Bearer' });
  });
  const tokenEndpoint = `${await listen(app)}/token`;
  await setToken(process.env.OD_DATA_DIR!, 'fixture', { accessToken: 'synthetic-expired-access', refreshToken: 'synthetic-refresh',
    expiresAt: Date.now() - 1000, tokenType: 'Bearer', savedAt: Date.now(), tokenEndpoint, clientId: 'fixture-client' });
  expect(await probeMcpConnection({ ...f.server, authMode: 'oauth' }, { dataDir: process.env.OD_DATA_DIR! }))
    .toMatchObject({ status: 'ready', toolCount: 2 });
  expect(refreshes).toBe(1);
  expect(f.headers.every(value => value === 'Bearer synthetic-renewed-access')).toBe(true);
  expect(await getToken(process.env.OD_DATA_DIR!, 'fixture')).toMatchObject({ accessToken: 'synthetic-renewed-access', refreshToken: 'synthetic-rotated-refresh' });
});
