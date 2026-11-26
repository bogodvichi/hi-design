import { afterEach, expect, it, vi } from 'vitest';
import { prepareApplicationExport } from '../../src/artifacts/application-export.js';

afterEach(() => vi.unstubAllGlobals());

it('exports the current isolated document without granting compilation and revokes its lease', async () => {
  const scope = 'export-scope';
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ application: {
    documentUrl: `/api/projects/task/preview/${scope}/app/.od-preview/version/index.html`,
    baseHref: `http://od-preview-${'a'.repeat(32)}.localhost/_od/${scope}/`,
  } })).mockResolvedValueOnce(new Response('<h1>Current build</h1>'));
  vi.stubGlobal('fetch', fetcher);
  const revoke = vi.fn(); const controller = new AbortController();
  const output = await prepareApplicationExport({ daemonUrl: 'http://127.0.0.1:17000', taskId: 'task', file: 'app/index.html',
    scopes: { revoke }, signal: controller.signal, workspace: { workspaceId: 'team', workspaceMemberId: 'reader' } });
  expect(fetcher.mock.calls[0]![1]).toMatchObject({ signal: controller.signal, headers: {
    'x-od-preview-readonly': '1', 'x-od-workspace-id': 'team', 'x-od-workspace-member-id': 'reader',
  } });
  expect(output?.html).toContain('Current build');
  expect(output?.sourceUrl).toBe(`http://od-preview-${'a'.repeat(32)}.localhost/_od/${scope}/index.html`);
  expect(revoke).not.toHaveBeenCalled(); output?.dispose(); expect(revoke).toHaveBeenCalledWith(scope);
});

it('fails closed on denied resources and discards an unavailable prepared document', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ error: { code: 'DEPENDENCY_ACCESS_DENIED' } }, { status: 403 }));
  vi.stubGlobal('fetch', fetcher); const revoke = vi.fn();
  const input = { daemonUrl: 'http://127.0.0.1:17000', taskId: 'task', file: 'index.html', scopes: { revoke } };
  await expect(prepareApplicationExport(input)).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  expect(fetcher).toHaveBeenCalledTimes(1);
  fetcher.mockResolvedValueOnce(Response.json({ application: { documentUrl: '/api/projects/task/preview/new-scope/index.html', baseHref: 'http://isolated.localhost/_od/new-scope/' } }))
    .mockResolvedValueOnce(new Response('', { status: 403 }));
  await expect(prepareApplicationExport(input)).rejects.toMatchObject({ code: 'PREVIEW_BUILD_REQUIRED' });
  expect(revoke).toHaveBeenCalledWith('new-scope');
});
