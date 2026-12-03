import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runModelConnectionCommand } from '../src/services/model-connections-cli.js';
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it('lists the selected local CLI catalog from agent detection', async () => {
  const agent = { id: 'deepseek-harness', available: true, modelsSource: 'live', models: [{ id: 'provider/model', label: 'Model' }] };
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ agents: [{ id: 'other' }, agent] }) });
  vi.stubGlobal('fetch', fetchMock);
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await runModelConnectionCommand('list', undefined, { agent: agent.id }, async () => 'http://localhost');
  expect(fetchMock).toHaveBeenCalledWith('http://localhost/api/agents', expect.objectContaining({ method: 'GET' }));
  expect(JSON.parse(log.mock.calls[0]![0])).toEqual(agent);
});

it('sends model catalogues and Memory overrides to their own endpoints', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'model-command-'));
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
  vi.stubGlobal('fetch', fetchMock); vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const file = path.join(dir, 'config.json');
    await writeFile(file, JSON.stringify({ models: [{ id: 'one', label: 'One' }] }));
    await runModelConnectionCommand('save', 'test', { file }, async () => 'http://localhost');
    expect(fetchMock).toHaveBeenLastCalledWith('http://localhost/api/model-connections/test', expect.objectContaining({ method: 'PUT' }));
    await writeFile(file, JSON.stringify({ extraction: null }));
    await runModelConnectionCommand('memory', undefined, { file }, async () => 'http://localhost');
    expect(fetchMock).toHaveBeenLastCalledWith('http://localhost/api/memory/config', expect.objectContaining({ method: 'PATCH', body: '{"extraction":null}' }));
    await runModelConnectionCommand('preset', 'openai', {}, async () => 'http://localhost');
    expect(fetchMock).toHaveBeenLastCalledWith('http://localhost/api/model-connections/preset-models?provider=openai', expect.objectContaining({ method: 'GET' }));
    await runModelConnectionCommand('key', 'test', {}, async () => 'http://localhost');
    expect(fetchMock).toHaveBeenLastCalledWith('http://localhost/api/model-connections/test/key', expect.objectContaining({ method: 'POST' }));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
