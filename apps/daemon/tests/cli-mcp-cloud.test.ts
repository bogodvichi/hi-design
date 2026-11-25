import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, '../../..');
let server: http.Server;
let base: string;
const requests: Array<{ url: string | undefined; headers: http.IncomingHttpHeaders; body: string; method?: string }> = [];
beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = ''; req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      requests.push({ url: req.url, headers: req.headers, body, ...(req.method ? { method: req.method } : {}) });
      res.setHeader('content-type', 'application/json');
      if (req.url?.endsWith('/probe')) return res.end(JSON.stringify({ status: 'ready', checkedAt: '2026-11-24', toolCount: 1 }));
      if (req.url === '/api/mcp/oauth/start') return res.end(JSON.stringify({ authorizeUrl: 'https://auth.example.invalid/authorize' }));
      if (req.url?.includes('/install')) return res.end(JSON.stringify({ installed: true, serverId: 'local-mcp' }));
      res.end(JSON.stringify(req.method !== 'GET' ? { ok: true } : { templates: [{ resourceId: 'mcp-team', label: 'Team MCP' }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });
beforeEach(() => { requests.length = 0; });

async function cli(args: string[], kind = 'mcp') {
  return run(process.execPath, [path.join(root, 'node_modules/tsx/dist/cli.mjs'), path.join(root, 'apps/daemon/src/cli.ts'), kind, ...args,
    '--workspace', 'team', '--workspace-member', 'team-member', '--daemon-url', base, '--json'], { cwd: root, timeout: 15_000, env: { ...process.env, NODE_OPTIONS: undefined } });
}
describe('cloud MCP CLI', () => {
  it.each(['skill', 'mcp'])('deletes an owned %s cloud resource through the source workspace API', async (kind) => {
    const result = await cli([...(kind === 'mcp' ? ['cloud'] : []), 'delete', 'cloud-resource'], kind);
    expect(JSON.parse(result.stdout)).toEqual({ ok: true });
    expect(requests).toEqual([expect.objectContaining({ url: `/api/workspace/${kind === 'skill' ? 'skills' : 'mcp'}/cloud/cloud-resource`,
      headers: expect.objectContaining({ 'x-od-workspace-id': 'team', 'x-od-workspace-member-id': 'team-member' }), body: '' })]);
  });
  it.each([false, true])('lists community MCPs with mine=%s through the shared API', async (mine) => {
    const result = await cli(['cloud', 'list', ...(mine ? ['--mine'] : [])]);
    expect(JSON.parse(result.stdout)).toMatchObject({ templates: [{ resourceId: 'mcp-team' }] });
    const params = new URL(requests[0]!.url!, base).searchParams;
    expect(params.get('scope')).toBe('community');
    expect(params.get('range')).toBe('all');
    expect(params.get('owner_member_id')).toBe(mine ? 'team-member' : null);
  });
  it.each(['public', 'department:platform'])('publishes an existing MCP with %s scope and source identity', async (publicationScope) => {
    const result = await cli(['publish', 'mcp-team', '--scope', publicationScope, '--description', 'Team description']);
    expect(JSON.parse(result.stdout)).toEqual({ ok: true });
    expect(requests).toEqual([expect.objectContaining({ url: '/api/workspace/mcp/cloud/mcp-team/publish',
      headers: expect.objectContaining({ 'x-od-workspace-id': 'team', 'x-od-workspace-member-id': 'team-member' }),
      body: JSON.stringify({ publicationScope, description: 'Team description' }) })]);
  });
  it.each(['connect', 'disconnect'])('uses the same community identity for MCP %s', async (action) => {
    const result = await cli(['cloud', action, 'resource-id', '--home-workspace', 'publisher-home']);
    expect(JSON.parse(result.stdout)).toMatchObject(action === 'connect' ? { installed: true } : { ok: true });
    expect(requests).toHaveLength(1);
    const request = new URL(requests[0]!.url!, base);
    expect(request.pathname).toBe(`/api/workspace/mcp/cloud/resource-id/${action === 'connect' ? 'install' : 'uninstall'}`);
    expect(request.searchParams.get('home_workspace_id')).toBe('publisher-home');
    expect(requests[0]!.method).toBe(action === 'connect' ? 'POST' : 'DELETE');
  });

  it.each(['skill', 'mcp'])('supports explicit %s publication update and cancellation', async (kind) => {
    for (const action of ['update-publication', 'unpublish']) {
      await cli([...(kind === 'mcp' ? ['cloud'] : []), action, 'publication'], kind);
      expect(requests.at(-1)).toMatchObject({ url: `/api/workspace/${kind === 'skill' ? 'skills' : 'mcp'}/cloud/publication/${action}`, method: 'POST' });
    }
  });
  it('probes an installed MCP through the same connection endpoint', async () => {
    expect(JSON.parse((await cli(['probe', 'local-mcp'])).stdout)).toMatchObject({ status: 'ready', toolCount: 1 });
    expect(requests[0]!.url).toBe('/api/mcp/servers/local-mcp/probe');
  });
  it('starts authorization only through the explicit conversation command', async () => {
    expect(JSON.parse((await cli(['authorize', 'local-mcp'])).stdout)).toEqual({ authorizeUrl: 'https://auth.example.invalid/authorize' });
    expect(requests).toEqual([expect.objectContaining({ url: '/api/mcp/oauth/start', method: 'POST', body: JSON.stringify({ serverId: 'local-mcp' }) })]);
  });

});
