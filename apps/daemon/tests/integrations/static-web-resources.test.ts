import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { createStaticWebResources } from '../../src/integrations/static-web-resources.js';
import type { EnterpriseGitRequest } from '../../src/integrations/enterprise-git-resources.js';

vi.mock('../../src/http/hik_logins/hicoo.js', () => ({ readSsoConfigFile: () => ({ username: 'fixture', cookies: [{ name: 'session', value: 'not-sent' }] }) }));
const roots: string[] = [];
const cdnBaseUrl = 'https://cdn.jsdelivr.net/npm/fixture@1.0.0';
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'od-static-')); roots.push(root);
  const state = { bytes: Buffer.from('window.fixture = true;'), etag: '"version-1"', allowed: true, downloads: 0 };
  const request = vi.fn<EnterpriseGitRequest>(async (method, _url, _signal, headers) => {
    if (!state.allowed) return { status: 403, headers: {}, body: Buffer.alloc(0) };
    if (method === 'HEAD') return { status: 200, headers: {}, body: Buffer.alloc(0) };
    if (headers?.['If-None-Match'] === state.etag) return { status: 304, headers: {}, body: Buffer.alloc(0) };
    state.downloads++;
    return { status: 200, headers: { etag: state.etag }, body: state.bytes };
  });
  const client = createStaticWebResources(root, { request });
  const input = { baseUrl: cdnBaseUrl };
  return { root, state, request, client, input };
}

it.each([
  cdnBaseUrl,
  'https://af.hikvision.com.cn/artifactory/api/npm/npm-down',
])('pins exact bytes, reuses ETags across tasks, and keeps credentials out of requests to %s', async baseUrl => {
  const f = await fixture();
  const source = await f.client.resolve({ baseUrl }, ['runtime.js']);
  expect(f.request.mock.calls[0]![1]).toBe(`${baseUrl}/runtime.js`);
  expect(await f.client.resolve({ baseUrl }, ['runtime.js'])).toEqual(source);
  expect(f.state.downloads).toBe(1);
  expect(f.request.mock.calls[1]![3]).toMatchObject({ 'If-None-Match': '"version-1"' });
  expect(f.request.mock.calls.every(call => !JSON.stringify(call[3]).includes('not-sent'))).toBe(true);
  const dir = path.join(f.root, 'task'); await mkdir(dir);
  await f.client.materialize(source, dir, ['runtime.js']);
  expect(await readFile(path.join(dir, 'runtime.js'))).toEqual(f.state.bytes);
  expect(f.state.downloads).toBe(1);
  f.state.allowed = false;
  expect(await f.client.authorize(source)).toBe(false);
});

it('uses HTTPS for the HTTP tarball URLs advertised by the company npm registry', async () => {
  const f = await fixture();
  const baseUrl = 'https://af.hikvision.com.cn/artifactory/api/npm/npm-down/hui-vue-next/-';
  const file = 'hui-vue-next-1.2.3.tgz';
  const source = await f.client.resolve({ baseUrl: baseUrl.replace('https:', 'http:') }, [file]);
  expect(source.baseUrl).toBe(baseUrl);
  expect(await f.client.authorize(source)).toBe(true);
  expect(f.request.mock.calls.map(([method, url]) => [method, url])).toEqual([
    ['GET', `${baseUrl}/${file}`],
    ['HEAD', `${baseUrl}/${file}`],
  ]);
});

it('includes only executable stylesheet dependencies, preserving relative font paths and ignoring data URLs and comments', async () => {
  const f = await fixture();
  const css = Buffer.from('/* url(unused.woff) */ @font-face{src:url("fonts/icons.woff?#iefix")} .a{background:url(data:image/svg+xml;base64,AAAA)}');
  f.request.mockImplementation(async (method, url) => ({ status: 200, headers: {}, body: method === 'HEAD' ? Buffer.alloc(0) : url.endsWith('/ui.css') ? css : Buffer.from('font bytes') }));
  const source = await f.client.resolve(f.input, ['ui.css']);
  expect(source.manifest.map(file => file.path)).toEqual(['fonts/icons.woff', 'ui.css']);
  expect(f.request.mock.calls.some(([, url]) => url.includes('unused.woff') || url.includes('data:'))).toBe(false);
  const target = path.join(f.root, 'task'); await mkdir(target);
  await f.client.materialize(source, target, source.manifest.map(file => file.path));
  expect(await readFile(path.join(target, 'fonts/icons.woff'), 'utf8')).toBe('font bytes');
});

it('restores missing cache only at the pinned content version and leaves changed cache bytes untouched', async () => {
  const f = await fixture(), source = await f.client.resolve(f.input, ['runtime.js']);
  const target = path.join(f.root, 'task'); await mkdir(target);
  const cached = path.join(f.root, 'static-resource-cache', 'blobs', source.manifest[0]!.sha256);
  await writeFile(cached, 'modified local bytes');
  await expect(f.client.materialize(source, target, ['runtime.js'])).rejects.toMatchObject({ code: 'DEPENDENCY_CHANGED' });
  expect(await readFile(cached, 'utf8')).toBe('modified local bytes');
  await rm(cached);
  f.state.bytes = Buffer.from('changed upstream version'); f.state.etag = '"version-2"';
  await expect(f.client.materialize(source, target, ['runtime.js'])).rejects.toMatchObject({ code: 'DEPENDENCY_CHANGED' });
  await expect(readFile(path.join(target, 'runtime.js'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it.each([
  'http://cdn.jsdelivr.net/libs',
  'https://127.0.0.1/libs',
  'https://cdn.jsdelivr.net@evil.example/libs',
  'https://user:password@cdn.jsdelivr.net/libs',
  'https://cdn.jsdelivr.net/libs?token=private',
  'http://af.hikvision.com.cn/libs',
  'http://af.hikvision.com.cn:8080/artifactory/api/npm/npm-down',
  'http://user:password@af.hikvision.com.cn/artifactory/api/npm/npm-down',
  'https://af.hikvision.com.cn:8443/libs',
  'https://af.hikvision.com.cn.example.org/libs',
  'https://af.hikvision.com.cn/libs?token=private',
])('rejects an unapproved or credential-bearing source before network access: %s', async baseUrl => {
  const f = await fixture();
  await expect(f.client.resolve({ baseUrl }, ['runtime.js'])).rejects.toMatchObject({ code: 'INVALID_DEPENDENCY_SOURCE' });
  expect(f.request).not.toHaveBeenCalled();
});
