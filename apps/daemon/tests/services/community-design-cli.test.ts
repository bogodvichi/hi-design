import { afterEach, expect, it, vi } from 'vitest';
import { runCommunityDesignCli } from '../../src/services/community-design-cli.js';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('analyzes and publishes edited design notes with the same task endpoints as the UI', async () => {
  const http = vi.fn(async (_url: string, _options: RequestInit) =>
    Response.json(_url.endsWith('/community-design') ? { designNotes: 'Two columns' } : { name: 'card' }));
  vi.stubGlobal('fetch', http);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const base = async () => 'http://localhost:1234';
  await runCommunityDesignCli(['analyze', '--task', 'one', '--conversation', 'active', '--json'], base);
  expect(JSON.parse(String(http.mock.calls[0]?.[1].body))).toMatchObject({ conversationId: 'active' });
  expect(http.mock.calls[0]?.[0]).toBe('http://localhost:1234/api/projects/one/community-design');
  expect(JSON.parse(output.mock.calls[0]?.[0])).toEqual({ designNotes: 'Two columns' });
  await runCommunityDesignCli(['publish', '--task', 'one', '--title', 'Card', '--notes', 'Edited', '--workspace', 'ws', '--member', 'me', '--json'], base);
  expect(http.mock.calls[1]?.[1].headers).toMatchObject({
    'x-od-workspace-id': 'ws', 'x-od-workspace-member-id': 'me',
  });
  expect(http.mock.calls[1]?.[0]).toBe('http://localhost:1234/api/projects/one/publish-community');
  expect(JSON.parse(String(http.mock.calls[1]?.[1].body))).toMatchObject({ designNotes: 'Edited', title: 'Card' });
});

it('passes the analysis identifier to the cancellation endpoint', async () => {
  const http = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ cancelled: true }));
  vi.stubGlobal('fetch', http);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const analysisId = 'test-analysis-123456';
  await runCommunityDesignCli(['cancel', '--analysis-id', analysisId, '--json'], async () => 'http://localhost:1234');
  expect(http.mock.calls[0]?.[0]).toBe('http://localhost:1234/api/community/design-analysis/cancel');
  expect(JSON.parse(String(http.mock.calls[0]?.[1].body))).toEqual({ analysisId });
  expect(JSON.parse(output.mock.calls[0]?.[0])).toEqual({ cancelled: true });
});

it('prepares the selected template version and returns the task binding', async () => {
  const template = { name: 'grid', version: '2', mode: 'reference', snapshotId: 'a'.repeat(64) };
  const http = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ template }));
  vi.stubGlobal('fetch', http);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const base = async () => 'http://localhost:1234';
  const args = ['context', '--template', 'grid', '--version', '2', '--json'];
  await expect(runCommunityDesignCli([...args, '--mode', 'other'], base)).rejects.toThrow();
  await runCommunityDesignCli([...args, '--mode', 'reference'], base);
  expect(http).toHaveBeenCalledTimes(1);
  expect(http.mock.calls[0]?.[0]).toBe('http://localhost:1234/api/marketplaces/hdw-community/plugins/grid/design-context');
  expect(JSON.parse(String(http.mock.calls[0]?.[1].body))).toEqual({ version: '2', mode: 'reference' });
  expect(JSON.parse(output.mock.calls[0]?.[0])).toEqual({ template });
});

it('creates an editable copy with the selected version and prints the project and conversation', async () => {
  const result = { ok: true, project: { id: 'copy' }, conversationId: 'first', pluginId: null, message: 'Created' };
  const http = vi.fn(async (_url: string, _options: RequestInit) => Response.json(result));
  vi.stubGlobal('fetch', http);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const base = async () => 'http://localhost:1234';
  const args = ['reuse', '--template', 'grid'];
  await expect(runCommunityDesignCli(args, base)).rejects.toThrow();
  await runCommunityDesignCli([...args, '--version', '2', '--json'], base);
  expect(http).toHaveBeenCalledOnce();
  expect(http.mock.calls[0]?.[0]).toBe('http://localhost:1234/api/marketplaces/hdw-community/plugins/grid/remix');
  expect(http.mock.calls[0]?.[1].method).toBe('POST');
  expect(JSON.parse(String(http.mock.calls[0]?.[1].body))).toEqual({ version: '2' });
  expect(JSON.parse(output.mock.calls[0]?.[0])).toEqual(result);
});
