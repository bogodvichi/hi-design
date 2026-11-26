import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildProjectPoweredFileUrl, type WorkspaceCollabContext } from '@open-design/contracts';
import {
  resolvePoweredBaseOrigin,
  resolveApplicationPreview,
  __resetPreviewIsolationCache,
  swapLoopbackHost,
} from '../../src/runtime/powered-preview';

afterEach(() => {
  __resetPreviewIsolationCache();
  vi.unstubAllGlobals();
});

describe('application preview resolution', () => {
  const app = 'http://od-preview-01234567890123456789012345678901.localhost:17456';
  it('uses the scoped build document and the task origin supplied by the daemon', async () => {
    vi.stubGlobal('window', { location: { origin: 'http://127.0.0.1:17457', href: 'http://127.0.0.1:17457/' } });
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ supported: true, baseOrigin: 'http://127.0.0.1:17456' }))
      .mockResolvedValueOnce(Response.json({ expiresAt: 123456, application: { url: `${app}/_od_bootstrap?scope=lease`, baseHref: `${app}/`, documentUrl: '/api/projects/task-1/preview/lease/dist/index.html' } }))
      .mockResolvedValueOnce(new Response('<h1>Built application</h1>'));
    vi.stubGlobal('fetch', fetch);
    const result = await resolveApplicationPreview('task-1', 'index.html');
    expect(result).toMatchObject({ status: 'ready', preview: { source: '<h1>Built application</h1>', baseHref: `${app}/`, expiresAt: 123456 } });
    expect(fetch.mock.calls[1]![0]).toBe('/api/projects/task-1/preview-url?file=index.html&runtime=application');
    expect(fetch.mock.calls[2]![0]).toBe('/api/projects/task-1/preview/lease/dist/index.html');
  });

  it('does not request a browser-local application origin through a remote web host', async () => {
    vi.stubGlobal('window', { location: { origin: 'https://design.example.com' } });
    const fetch = vi.fn().mockResolvedValue(Response.json({ supported: true, baseOrigin: 'http://127.0.0.1:17456' }));
    vi.stubGlobal('fetch', fetch);
    expect(await resolveApplicationPreview('task-1', 'index.html')).toEqual({ status: 'unsupported' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the ordinary project scope returned by a daemon without application transport', async () => {
    const href = 'http://127.0.0.1:17457/';
    vi.stubGlobal('window', { location: { origin: 'http://127.0.0.1:17457', href } });
    vi.stubGlobal('location', { href });
    const expiresAt = Date.now() + 60_000;
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ supported: true, baseOrigin: 'http://127.0.0.1:17456' }))
      .mockResolvedValueOnce(Response.json({ url: '/api/projects/task-1/preview/lease/pages/index.html', expiresAt }));
    vi.stubGlobal('fetch', fetch);
    expect(await resolveApplicationPreview('task-1', 'pages/index.html')).toEqual({
      status: 'unsupported',
      previewBase: { href: `${href}api/projects/task-1/preview/lease/pages/`, expiresAt },
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('uses only the platform-provisioned isolated origin for remote applications', async () => {
    vi.stubGlobal('window', { location: { origin: 'https://design.example.com', href: 'https://design.example.com/' } });
    const remote = 'https://od-preview-01234567890123456789012345678901.preview.example.net';
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ supported: true, baseOrigin: 'http://127.0.0.1:17456', applicationOrigin: 'https://preview.example.net' }))
      .mockResolvedValueOnce(Response.json({ expiresAt: 123456, application: { url: `${remote}/_od_bootstrap?scope=lease`, baseHref: `${remote}/_od/lease/`, documentUrl: '/api/projects/task-1/preview/lease/index.html' } }))
      .mockResolvedValueOnce(new Response('<h1>Remote app</h1>'));
    vi.stubGlobal('fetch', fetch);
    expect(await resolveApplicationPreview('task-1', 'index.html')).toMatchObject({ status: 'ready', preview: { url: `${remote}/_od_bootstrap?scope=lease` } });
  });

  it('mints an application lease for the exact receiver workspace identity', async () => {
    vi.stubGlobal('window', { location: { origin: 'http://127.0.0.1:17457', href: 'http://127.0.0.1:17457/' } });
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ supported: true, baseOrigin: 'http://127.0.0.1:17456' }))
      .mockResolvedValueOnce(Response.json({ expiresAt: 123456, application: { url: `${app}/_od_bootstrap?scope=lease`, baseHref: `${app}/`, documentUrl: '/api/projects/task-1/preview/lease/index.html' } }))
      .mockResolvedValueOnce(new Response('<h1>Shared app</h1>'));
    vi.stubGlobal('fetch', fetch);
    const context = { workspaceId: 'shared-team', workspaceMemberId: 'receiver', workspaceType: 'team',
      role: 'member', memberStatus: 'active', lifecycleState: 'active', permissions: { canShareProjects: false, canWriteSyncedFiles: false } } as WorkspaceCollabContext;
    expect(await resolveApplicationPreview('task-1', 'index.html', undefined, context)).toMatchObject({ status: 'ready' });
    expect(fetch.mock.calls[1]?.[1]?.headers).toMatchObject({
      'x-od-workspace-id': 'shared-team', 'x-od-workspace-member-id': 'receiver',
    });
  });

  it('keeps a missing build distinguishable from unsupported transport', async () => {
    vi.stubGlobal('window', { location: { origin: 'http://127.0.0.1:17457' } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ supported: true, baseOrigin: 'http://127.0.0.1:17456' }))
      .mockResolvedValueOnce(Response.json({ code: 'PREVIEW_BUILD_REQUIRED' }, { status: 409 })));
    expect(await resolveApplicationPreview('task-1', 'index.html')).toEqual({ status: 'failed', buildRequired: true, retainPrevious: true });
  });
});

describe('swapLoopbackHost', () => {
  it('swaps 127.0.0.1 <-> localhost, preserving scheme and port', () => {
    expect(swapLoopbackHost('http://127.0.0.1:17456')).toBe('http://localhost:17456');
    expect(swapLoopbackHost('http://localhost:17456')).toBe('http://127.0.0.1:17456');
  });

  it('leaves non-loopback hosts unchanged (no safe swap exists)', () => {
    expect(swapLoopbackHost('http://192.168.1.20:8080')).toBe('http://192.168.1.20:8080');
    expect(swapLoopbackHost('https://example.com')).toBe('https://example.com');
  });

  it('returns the input unchanged when it is not a valid URL', () => {
    expect(swapLoopbackHost('not a url')).toBe('not a url');
  });
});

describe('resolvePoweredBaseOrigin', () => {
  it('returns the host-swapped loopback origin for powered previews', () => {
    vi.stubGlobal('window', {
      location: { origin: 'http://127.0.0.1:17456' },
    });

    expect(resolvePoweredBaseOrigin('http://127.0.0.1:17456')).toBe('http://localhost:17456');
    vi.stubGlobal('window', {
      location: { origin: 'http://localhost:17456' },
    });
    expect(resolvePoweredBaseOrigin('http://localhost:17456')).toBe('http://127.0.0.1:17456');
  });

  it('normalizes a base with a trailing path down to its origin', () => {
    expect(resolvePoweredBaseOrigin('http://127.0.0.1:17456/')).toBe('http://localhost:17456');
  });

  it('returns null when no preview-only host swap exists', () => {
    expect(resolvePoweredBaseOrigin('http://192.168.1.20:17456')).toBeNull();
    expect(resolvePoweredBaseOrigin('https://example.com')).toBeNull();
  });

  it('does not send a reverse-proxied app shell to the browser loopback interface', () => {
    vi.stubGlobal('window', {
      location: { origin: 'https://design.example.com' },
    });

    expect(resolvePoweredBaseOrigin('http://127.0.0.1:17456')).toBeNull();
  });

  it('keeps powered previews available to the packaged app custom protocol', () => {
    vi.stubGlobal('window', {
      location: { origin: 'od://app' },
    });

    expect(resolvePoweredBaseOrigin('http://127.0.0.1:17456')).toBe('http://localhost:17456');
  });

  it('returns null for an unparseable base', () => {
    expect(resolvePoweredBaseOrigin('::::')).toBeNull();
  });
});

describe('buildProjectPoweredFileUrl', () => {
  it('joins an absolute cross-origin base with the /powered/ route', () => {
    expect(buildProjectPoweredFileUrl('http://127.0.0.1:17456', 'p1', 'index.html')).toBe(
      'http://127.0.0.1:17456/api/projects/p1/powered/index.html',
    );
  });

  it('encodes each path segment but keeps slashes as separators', () => {
    expect(
      buildProjectPoweredFileUrl('http://127.0.0.1:17456', 'p 1', 'sub dir/app.html'),
    ).toBe('http://127.0.0.1:17456/api/projects/p%201/powered/sub%20dir/app.html');
  });

  it('strips a trailing slash from the base origin', () => {
    expect(buildProjectPoweredFileUrl('http://127.0.0.1:17456/', 'p1', 'a.html')).toBe(
      'http://127.0.0.1:17456/api/projects/p1/powered/a.html',
    );
  });

  it('returns null for empty / non-string file paths', () => {
    expect(buildProjectPoweredFileUrl('http://127.0.0.1:17456', 'p1', '')).toBeNull();
    expect(buildProjectPoweredFileUrl('http://127.0.0.1:17456', 'p1', undefined)).toBeNull();
    expect(buildProjectPoweredFileUrl('http://127.0.0.1:17456', 'p1', '///')).toBeNull();
  });
});
