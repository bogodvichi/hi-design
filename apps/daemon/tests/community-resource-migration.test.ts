import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { Express } from 'express';
import { registerCommunityResourceMigrationRoutes } from '../src/routes/community-resource-migration.js';
import { HdwCloudError } from '../src/integrations/hdw-cloud.js';

function fixture(allowed = true) {
  const handlers: Record<string, any> = {};
  const request = vi.fn(async () => ({ payload: { code: 0, data: { readyCount: 2 } } }));
  registerCommunityResourceMigrationRoutes({ get: (_: string, handler: any) => { handlers.get = handler; }, post: (_: string, handler: any) => { handlers.post = handler; } } as Express,
    { hdwClient: { request }, http: { isLocalSameOrigin: () => allowed, resolvedPortRef: { current: 1 } } } as any);
  const res: any = { statusCode: 200, status(code: number) { this.statusCode = code; return this; }, json(body: any) { this.body = body; return this; } };
  return { handlers, request, res };
}
describe('community migration API', () => {
  it('forwards preview without an execution body', async () => {
    const f = fixture(); await f.handlers.get({}, f.res);
    expect(f.request).toHaveBeenCalledWith('GET', '/api/community/resource-migrations', undefined);
    expect(f.res.body).toEqual({ readyCount: 2 });
  });
  it('executes only a valid reviewed plan and rejects cross-origin requests', async () => {
    for (const [allowed, planId, expected] of [[false, 'a'.repeat(64), 403], [true, 'invalid', 400]] as const) {
      const f = fixture(allowed); await f.handlers.post({ body: { planId } }, f.res);
      expect(f.res.statusCode).toBe(expected); expect(f.request).not.toHaveBeenCalled();
    }
    const f = fixture(); await f.handlers.post({ body: { planId: 'a'.repeat(64), username: 'forged' } }, f.res);
    expect(f.request).toHaveBeenCalledWith('POST', '/api/community/resource-migrations', { planId: 'a'.repeat(64) });
  });
  it('preserves stale-plan and unavailable-service failures', async () => {
    const f = fixture();
    f.request.mockRejectedValueOnce(new HdwCloudError(409, 'MIGRATION_PLAN_CHANGED', 'changed'));
    await f.handlers.post({ body: { planId: 'a'.repeat(64) } }, f.res);
    expect(f.res.statusCode).toBe(409); expect(f.res.body).toEqual({ error: 'MIGRATION_PLAN_CHANGED' });
  });
});
it('CLI previews and applies the same API using the saved plan JSON from stdin', async () => {
  const requests: Array<{ method: string | undefined; url: string | undefined; body: string }> = [];
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    requests.push({ method: req.method, url: req.url, body });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.method === 'GET' ? { planId: 'b'.repeat(64), readyCount: 1, blockedCount: 0, items: [] } : { migratedCount: 1, alreadyApplied: false }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  try {
    const run = promisify(execFile);
    const output = await run(process.execPath, ['--import', 'tsx', cli, 'community', 'migrate', 'plan', '--daemon-url', base, '--json']);
    const applied = await new Promise<string>((resolve, reject) => {
      const child = execFile(process.execPath, ['--import', 'tsx', cli, 'community', 'migrate', 'apply', '--prompt-file', '-', '--daemon-url', base, '--json'], (error, stdout) => error ? reject(error) : resolve(stdout));
      child.stdin!.end(output.stdout);
    });
    expect(JSON.parse(applied)).toMatchObject({ migratedCount: 1 });
    expect(requests).toEqual([{ method: 'GET', url: '/api/community/resource-migrations', body: '' }, { method: 'POST', url: '/api/community/resource-migrations', body: JSON.stringify({ planId: 'b'.repeat(64) }) }]);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
