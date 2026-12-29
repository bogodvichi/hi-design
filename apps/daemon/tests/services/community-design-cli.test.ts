import { afterEach, expect, it, vi } from 'vitest';
import { runCommunityDesignCli } from '../../src/services/community-design-cli.js';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('analyzes and publishes edited design notes with the same task endpoints as the UI', async () => {
  const http = vi.fn(async (_url: string, _options: RequestInit) =>
    Response.json(_url.endsWith('/community-design') ? { designNotes: 'Two columns' } : { name: 'card' }));
  vi.stubGlobal('fetch', http);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const base = async () => 'http://localhost:1234';
  await runCommunityDesignCli(['analyze', '--task', 'one', '--json'], base);
  expect(http.mock.calls[0]?.[0]).toBe('http://localhost:1234/api/projects/one/community-design');
  expect(JSON.parse(output.mock.calls[0]?.[0])).toEqual({ designNotes: 'Two columns' });
  await runCommunityDesignCli(['publish', '--task', 'one', '--title', 'Card', '--notes', 'Edited', '--json'], base);
  expect(http.mock.calls[1]?.[0]).toBe('http://localhost:1234/api/projects/one/publish-community');
  expect(JSON.parse(String(http.mock.calls[1]?.[1].body))).toMatchObject({ designNotes: 'Edited', title: 'Card' });
});
