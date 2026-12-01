import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WORKSPACE_LIBRARY_MAX_BYTES } from '@open-design/contracts';
import { runWorkspaceLibraryCli } from '../src/services/workspace-library-cli.js';

let directory: string | undefined;
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); process.exitCode = 0; if (directory) await rm(directory, { recursive: true, force: true }); directory = undefined; });
const base = async () => 'http://daemon';

describe('od project-library', () => {
  it('captures a synced task file through the shared batch endpoint without sending local bytes', async () => {
    const fetcher = vi.fn(async (_url: string, _options?: RequestInit) => Response.json({ items: [], results: [] }));
    vi.stubGlobal('fetch', fetcher);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await runWorkspaceLibraryCli(['capture', 'screens/index.html', '--workspace', 'workspace', '--project', 'task', '--parent', 'folder', '--json'], base);
    expect(fetcher.mock.calls[0]?.[0]).toBe('http://daemon/api/hdw/api/workspaces/workspace/library/batch');
    const form = fetcher.mock.calls[0]?.[1]?.body as FormData;
    expect([...form.keys()]).toEqual(['operations']);
    expect(JSON.parse(String(form.get('operations')))).toEqual([{
      action: 'create', id: expect.any(String), parentId: 'folder', name: 'index.html', kind: 'reference', taskFile: { taskId: 'task', path: 'screens/index.html' },
    }]);
  });
  it('generates revision drafts without appending them and rejects oversized manual entries', async () => {
    const fetcher = vi.fn(async (_url: string, _options?: RequestInit) => Response.json({ content: 'Generated draft' }));
    vi.stubGlobal('fetch', fetcher); vi.spyOn(console, 'log').mockImplementation(() => {});
    await runWorkspaceLibraryCli(['revision', '--generate', '--workspace', 'workspace', '--project', 'task', '--conversation', 'conversation', '--member', 'member', '--json'], base);
    expect(fetcher.mock.calls[0]?.[0]).toBe('http://daemon/api/projects/task/library-revision-draft');
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({ workspaceId: 'workspace', conversationId: 'conversation' });
    await expect(runWorkspaceLibraryCli(['revision', '中'.repeat(2001), '--workspace', 'workspace'], base)).rejects.toThrow('2000');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('appends manual revisions using the same endpoint as the web dialog and supports prompt files', async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'library-revision-cli-'));
    const file = path.join(directory, 'revision.txt');
    await writeFile(file, '确认导航布局\n调整间距');
    const fetcher = vi.fn(async (_url: string, _options?: RequestInit) => Response.json({ item: { id: 'revision-log', pinned: true } }));
    vi.stubGlobal('fetch', fetcher); vi.spyOn(console, 'log').mockImplementation(() => {});
    await runWorkspaceLibraryCli(['revision', '--prompt-file', file, '--workspace', 'workspace', '--json'], base);
    expect(fetcher).toHaveBeenCalledWith('http://daemon/api/hdw/api/workspaces/workspace/library/revisions', expect.objectContaining({ method: 'POST', body: JSON.stringify({ content: '确认导航布局\n调整间距' }) }));
    await expect(runWorkspaceLibraryCli(['revision', '--workspace', 'workspace'], base)).rejects.toThrow('requires content');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('sends more than ten files as original multipart bytes through the shared API', async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'library-cli-'));
    const files = await Promise.all(Array.from({ length: 25 }, async (_, index) => { const file = path.join(directory!, `${index}.md`); await writeFile(file, 'original'); return file; }));
    const fetcher = vi.fn(async (_url: string, _options?: RequestInit) => Response.json({ items: [], results: [] }));
    vi.stubGlobal('fetch', fetcher); vi.spyOn(console, 'log').mockImplementation(() => {});
    await runWorkspaceLibraryCli(['upload', ...files, '--workspace', 'workspace', '--json'], base);
    expect(fetcher.mock.calls[0]?.[0]).toBe('http://daemon/api/hdw/api/workspaces/workspace/library/batch');
    const form = fetcher.mock.calls[0]?.[1]?.body as FormData;
    const operations = JSON.parse(String(form.get('operations')));
    expect(operations).toHaveLength(25);
    expect(await (form.get(operations[0].fileKey) as File).text()).toBe('original');
  });
  it('rejects combined oversize before reading file content or sending any request', async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'library-cli-'));
    const files = await Promise.all(['a', 'b'].map(async name => { const file = path.join(directory!, name); await writeFile(file, ''); await truncate(file, WORKSPACE_LIBRARY_MAX_BYTES / 2 + 1); return file; }));
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    await expect(runWorkspaceLibraryCli(['upload', ...files, '--workspace', 'workspace'], base)).rejects.toThrow('combined upload');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('exposes partial failure to automation instead of returning a successful exit status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ items: [], results: [{ id: 'allowed', ok: true }, { id: 'denied', ok: false, error: 'FORBIDDEN' }] })));
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    await runWorkspaceLibraryCli(['move', 'allowed', 'denied', '--workspace', 'workspace', '--json'], base);
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(String(output.mock.calls[0]?.[0])).results).toHaveLength(2);
  });
});
