import { LANZ_DEFAULT_MODEL, LANZ_OPENAI_BASE_URL, type ModelConnectionsResponse } from '@open-design/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { registerModelConnectionRoutes } from '../../src/routes/model-connections.js';
import { ModelConnectionStore } from '../../src/storage/model-connections.js';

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
    .mockResolvedValueOnce({ ok: false, kind: 'timeout' })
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
  const crossOrigin = await fetch(`${base}/custom/key`, {
    method: 'POST', headers: { Origin: 'http://localhost:3000', 'Sec-Fetch-Site': 'cross-site' },
  });
  expect(crossOrigin.status).toBe(403);
  const proxyOrigin = new URL(base).origin;
  const sameOriginWithoutMetadata = await fetch(`${base}/custom/key`, {
    method: 'POST', headers: { Origin: proxyOrigin },
  });
  expect(sameOriginWithoutMetadata.status).toBe(200);
  expect(await sameOriginWithoutMetadata.json()).toEqual({ apiKey: 'never-return-this' });
  const otherOriginWithoutMetadata = await fetch(`${base}/custom/key`, {
    method: 'POST', headers: { Origin: 'http://localhost:3000' },
  });
  expect(otherOriginWithoutMetadata.status).toBe(403);
  const crossSiteWithoutOrigin = await fetch(`${base}/custom/key`, {
    method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' },
  });
  expect(crossSiteWithoutOrigin.status).toBe(403);
  const revealed = await fetch(`${base}/custom/key`, { method: 'POST' });
  expect(revealed.headers.get('cache-control')).toBe('no-store');
  expect(await revealed.json()).toEqual({ apiKey: 'never-return-this' });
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
  expect(testConnection).toHaveBeenCalledTimes(2);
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
  expect(testConnection).toHaveBeenCalledTimes(3);
  expect((await fetch(`${base}/custom`, { method: 'DELETE' })).ok).toBe(true);
  expect(
    ((await (await fetch(base)).json()) as ModelConnectionsResponse)
      .connections,
  ).toHaveLength(1);
  expect(gates).toBe(17);
});

it('bootstraps a signed-in Lanz connection once without persisting the account key', async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'od-connection-api-'));
  const app = express();
  const load = vi.fn().mockResolvedValue({
    ok: true, username: 'fixture', apiKey: 'account-key', baseUrl: LANZ_OPENAI_BASE_URL, defaultModel: LANZ_DEFAULT_MODEL,
  });
  const models = [{ id: 'another', label: 'Another' }, { id: LANZ_DEFAULT_MODEL, label: LANZ_DEFAULT_MODEL }];
  const listModels = vi.fn().mockResolvedValue({ ok: true, models });
  registerModelConnectionRoutes(app, {
    paths: { RUNTIME_DATA_DIR: dir },
    http: { requireLocalDaemonRequest: (_req, _res, next) => next() },
    readLanzSession: () => ({ username: 'fixture', loginAt: 1, cookies: [{ name: 'sso', value: 'fixture', domain: 'sso.hikvision.com' }] }),
    lanzAccountService: { load },
    listModels,
  });
  server = await new Promise<Server>((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No listener');
  const base = `http://127.0.0.1:${address.port}/api/model-connections`;
  const read = async (): Promise<ModelConnectionsResponse> =>
    (await (await fetch(base)).json()) as ModelConnectionsResponse;
  const [first, second] = await Promise.all([read(), read()]);
  expect(first).toEqual(second);
  expect(first.connections[0]).toMatchObject({ id: 'lanz', apiKeyConfigured: true, model: LANZ_DEFAULT_MODEL, models });
  expect(JSON.stringify(first)).not.toContain('account-key');
  expect(listModels).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledTimes(1);
  expect(await (await fetch(`${base}/lanz/models`)).json()).toEqual({ ok: true, models });
  expect(new ModelConnectionStore(dir).resolve('lanz').apiKey).toBe('');
});
