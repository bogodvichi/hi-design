import type { ModelConnectionsResponse } from '@open-design/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { registerModelConnectionRoutes } from '../../src/routes/model-connections.js';

let server: Server;
let dir: string;
afterEach(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});
it('uses the same redacted HTTP connection catalogue for UI and CLI', async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'od-connection-api-'));
  const app = express();
  app.use(express.json());
  let gates = 0;
  const testConnection = vi
    .fn()
    .mockResolvedValue({ ok: true, kind: 'success' });
  registerModelConnectionRoutes(app, {
    testConnection,
    paths: { RUNTIME_DATA_DIR: dir },
    http: {
      requireLocalDaemonRequest: (_req, _res, next) => {
        gates++;
        next();
      },
    },
  });
  server = await new Promise<Server>((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No listener');
  const base = `http://127.0.0.1:${address.port}/api/model-connections`;
  expect(
    ((await (await fetch(base)).json()) as ModelConnectionsResponse)
      .connections[0]?.id,
  ).toBe('lanz');
  const saved = await fetch(`${base}/custom`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Custom',
      protocol: 'openai',
      baseUrl: 'https://example.test/v1',
      model: 'm',
      apiKey: 'never-return-this',
    }),
  });
  expect(saved.ok).toBe(true);
  expect(await saved.text()).not.toContain('never-return-this');
  const invalid = await fetch(`${base}/custom`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Invalid',
      protocol: 'openai',
      baseUrl: 'https://example.test/v1',
      model: 'm',
      apiKey: 123,
    }),
  });
  expect(invalid.status).toBe(400);
  const incomplete = await fetch(`${base}/incomplete`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Incomplete',
      protocol: 'openai',
      baseUrl: 'https://example.test/v1',
      model: '',
      apiKey: 'key',
    }),
  });
  expect(incomplete.status).toBe(400);
  const checked = await (
    await fetch(`${base}/custom/test`, { method: 'POST' })
  ).json();
  expect(checked).toMatchObject({
    availability: 'available',
    checkedAt: expect.any(Number),
  });
  expect(JSON.stringify(checked)).not.toContain('never-return-this');
  await fetch(`${base}/custom/test`, { method: 'POST' });
  expect(testConnection).toHaveBeenCalledTimes(1);
  const catalogue = (await (
    await fetch(base)
  ).json()) as ModelConnectionsResponse;
  expect(
    catalogue.connections.find((c: { id: string }) => c.id === 'custom')
      ?.apiKeyConfigured,
  ).toBe(true);
  expect(
    catalogue.connections.find((c) => c.id === 'custom')?.availability,
  ).toBe('available');
  await fetch(`${base}/custom`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Custom',
      protocol: 'openai',
      baseUrl: 'https://example.test/v1',
      model: 'm',
      apiKey: 'rotated-key',
    }),
  });
  const invalidated = (await (
    await fetch(base)
  ).json()) as ModelConnectionsResponse;
  expect(
    invalidated.connections.find((c) => c.id === 'custom')?.availability,
  ).toBe('unknown');
  testConnection.mockResolvedValue({ ok: false, kind: 'auth_failed' });
  expect(
    await (await fetch(`${base}/custom/test`, { method: 'POST' })).json(),
  ).toMatchObject({ availability: 'unavailable' });
  expect(testConnection).toHaveBeenCalledTimes(2);
  expect((await fetch(`${base}/custom`, { method: 'DELETE' })).ok).toBe(true);
  expect(
    ((await (await fetch(base)).json()) as ModelConnectionsResponse)
      .connections,
  ).toHaveLength(1);
  expect(gates).toBe(12);
});
