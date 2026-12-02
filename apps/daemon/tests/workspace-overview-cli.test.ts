import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { runWorkspaceOverviewCli } from '../src/services/workspace-overview-cli.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps the preview URL format for nested files and special characters', async () => {
  const source = { id: 'source-1', path: 'pages/移动端 #1%.html' };
  const fetcher = vi.fn(async () => Response.json({
    items: [{ id: 'ref-1', kind: 'reference', sourceId: source.id }],
    sources: [source],
  }));
  vi.stubGlobal('fetch', fetcher);
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});

  await runWorkspaceOverviewCli(['preview', 'ref-1', '--workspace', 'team-1', '--json'], async () => 'http://daemon/');

  expect(fetcher).toHaveBeenCalledExactlyOnceWith('http://daemon/api/hdw/api/workspaces/team-1/overview', undefined);
  expect(JSON.parse(String(output.mock.calls[0]?.[0]))).toEqual({
    ...source,
    url: 'http://daemon/api/hdw/api/workspaces/team-1/overview/references/ref-1/content/pages/%E7%A7%BB%E5%8A%A8%E7%AB%AF%20%231%25.html',
  });
});

it.each([
  { fields: {}, reviewType: '1' },
  { fields: { reviewType: '12' }, reviewType: '12' },
  { fields: { reviewType: '3', referenceId: 'doc' }, reviewType: '3' },
])('sends review type $reviewType and keeps the request ID', async ({ fields, reviewType }) => {
  const directory = await mkdtemp(join(tmpdir(), 'overview-cli-test-'));
  try {
    const file = join(directory, 'review.json');
    const input = { requestId: 'stable-id', ...fields };
    await writeFile(file, JSON.stringify(input));
    const data = { reviewId: 'review', manuscriptId: 'manuscript' };
    const fetcher = vi.fn(async () => Response.json({ data }));
    vi.stubGlobal('fetch', fetcher);
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});

    await runWorkspaceOverviewCli(['review', '--workspace', 'test', '--prompt-file', file, '--json'], async () => 'http://daemon');

    expect(fetcher).toHaveBeenCalledExactlyOnceWith('http://daemon/api/hik/uedro/reviewAddition', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, overviewWorkspaceId: 'test', reviewType }),
    });
    expect(output).toHaveBeenCalledWith(JSON.stringify(data, null, 2));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('documents how to choose a review type, including the interaction default and older HTML retries', async () => {
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const resolveBase = vi.fn();
  await runWorkspaceOverviewCli(['review', '--help'], resolveBase);
  expect(output).toHaveBeenCalledWith(expect.stringContaining('"1" Interaction (default if omitted)'));
  expect(output).toHaveBeenCalledWith(expect.stringContaining('set "reviewType": "12"'));
  expect(resolveBase).not.toHaveBeenCalled();
});

it('replaces a selected review using the update method and preserves the retry ID', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'overview-cli-test-'));
  try {
    const file = join(directory, 'update.json');
    const input = { requestId: 'same-update', reviewId: 'existing', reviewType: '12' };
    await writeFile(file, JSON.stringify(input));
    const data = { reviewId: 'existing', manuscriptId: 'new-version' };
    const fetcher = vi.fn(async () => Response.json({ data }));
    vi.stubGlobal('fetch', fetcher);
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    await runWorkspaceOverviewCli(['review-update', '--workspace', 'test', '--prompt-file', file, '--json'], async () => 'http://daemon');
    expect(fetcher).toHaveBeenCalledExactlyOnceWith('http://daemon/api/hik/uedro/reUploadConfirm', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, overviewWorkspaceId: 'test' }),
    });
    expect(output).toHaveBeenCalledWith(JSON.stringify(data, null, 2));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
