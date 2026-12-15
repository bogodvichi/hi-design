import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { EnterpriseGitTaskDependencySource } from '@open-design/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { createEnterpriseGitResources, requestResourceBytes, validateEnterpriseGitSource, type EnterpriseGitRequest, type EnterpriseGitResponse } from '../../src/integrations/enterprise-git-resources.js';

vi.mock('node:https', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:https')>(),
  request: vi.fn(),
}));

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const source: EnterpriseGitTaskDependencySource = { provider: 'enterprise-git', origin: 'https://iris.hikvision.com.cn', repository: 'group/nested/runtime', revision: 'a'.repeat(40) };
const json = (value: unknown): EnterpriseGitResponse => ({ status: 200, headers: {}, body: Buffer.from(JSON.stringify(value)) });

it('uses the configured HTTPS proxy for a public CDN while keeping enterprise resources direct', async () => {
  const proxy = 'http://proxy.example.test:8080';
  vi.stubEnv('HTTPS_PROXY', proxy);
  vi.stubEnv('https_proxy', proxy);
  vi.stubEnv('NO_PROXY', '');
  vi.stubEnv('no_proxy', '');
  const request = vi.mocked(httpsRequest);
  const stop = new Error('request intercepted');
  request.mockImplementation(() => { throw stop; });
  const agentOptions = (index: number) => {
    const options = request.mock.calls[index]?.[1] as { agent?: { options?: { proxyEnv?: { HTTPS_PROXY?: string } } } };
    return options?.agent?.options;
  };
  try {
    await expect(requestResourceBytes('HEAD', 'https://cdn.jsdelivr.net/runtime.js')).rejects.toBe(stop);
    await expect(requestResourceBytes('GET', source.origin)).rejects.toBe(stop);
    expect(agentOptions(0)?.proxyEnv?.HTTPS_PROXY).toBe(proxy);
    expect(agentOptions(1)?.proxyEnv).toBeUndefined();
  } finally {
    request.mockReset();
    vi.unstubAllEnvs();
  }
});

async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), 'od-enterprise-runtime-'));
  roots.push(dir);
  const bytes = Buffer.from([0xff, 0, 0x80, 1, 2]);
  const state = { signedIn: true, visibility: 'public', repositoryReadable: true, returnedRevision: source.revision, wrongBytes: false };
  const request = vi.fn<EnterpriseGitRequest>(async (method, url) => {
    if (url.includes('/repository/branches?per_page=1')) return state.visibility === 'public' && state.repositoryReadable ? json([]) : { status: 403, headers: {}, body: Buffer.alloc(0) };
    if (url.includes('/repository/commits/')) return json({ id: state.returnedRevision });
    if (!url.includes('/repository/files/')) return json({ path_with_namespace: source.repository, visibility: state.visibility });
    if (method === 'HEAD') return { status: 200, body: Buffer.alloc(0), headers: { 'x-gitlab-size': String(bytes.length), 'x-gitlab-blob-id': createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), 'x-gitlab-commit-id': state.returnedRevision } };
    return { status: 200, headers: {}, body: state.wrongBytes ? Buffer.from('different bytes') : bytes };
  });
  const client = createEnterpriseGitResources('/unused-runtime-root', { request, readSession: () => state.signedIn ? { username: 'account-a', cookies: [{ name: 'test-session', value: 'not-forwarded-to-git', domain: 'sso.hikvision.com' }] } : null });
  return { dir, bytes, state, request, client };
}

it('reads only selected paths at the fixed commit and preserves exact binary bytes', async () => {
  const f = await fixture();
  await f.client.materialize(source, f.dir, ['assets/font.bin']);
  expect(await readFile(path.join(f.dir, 'assets/font.bin'))).toEqual(f.bytes);
  const files = f.request.mock.calls.filter(([, url]) => url.includes('/repository/files/'));
  expect(files.map(([method]) => method)).toEqual(['HEAD', 'GET']);
  expect(files.every(([, url]) => new URL(url).searchParams.get('ref') === source.revision)).toBe(true);
  expect(files.every(([, url]) => url.includes('assets%2Ffont.bin'))).toBe(true);
});

it('resolves an external knowledge ref to a verified fixed source without any repository checkout', async () => {
  const f = await fixture();
  const { revision: _revision, ...repository } = source;
  expect(await f.client.resolveContext({ ...repository, ref: 'release/next' })).toEqual(source);
  expect(f.request.mock.calls.map(([, url]) => url)).toContain(`${source.origin}/api/v4/projects/${encodeURIComponent(source.repository)}/repository/commits/release%2Fnext`);
  expect(f.request.mock.calls.some(([, url]) => url.includes('/repository/files/'))).toBe(false);
  await expect(f.client.resolveContext({ ...source, revision: 'b'.repeat(40) })).rejects.toMatchObject({ code: 'DEPENDENCY_VERSION_UNAVAILABLE' });
});

it('browses one bounded directory page at the pinned revision and rejects unsafe entries', async () => {
  const f = await fixture();
  f.request.mockResolvedValueOnce({ ...json([{ path: 'docs/指南.md', type: 'blob' }]), headers: { 'x-next-page': '2' } });
  expect(await f.client.listContext(source, 'docs', 1)).toEqual({ entries: [{ path: 'docs/指南.md', kind: 'file' }], nextPage: 2 });
  const query = new URL(f.request.mock.calls[0]![1]).searchParams;
  expect(query.get('ref')).toBe(source.revision); expect(query.get('per_page')).toBe('100');
  f.request.mockResolvedValueOnce(json([{ path: '../secret', type: 'blob' }]));
  await expect(f.client.listContext(source, '', 1)).rejects.toThrow();
});

it('lists repository dotfiles as knowledge instead of applying runtime resource restrictions', async () => {
  const f = await fixture();
  f.request.mockResolvedValueOnce(json([{ path: '.gitignore', type: 'blob' }, { path: '.agents', type: 'tree' }]));
  expect(await f.client.listContext(source, '', 1)).toEqual({ entries: [{ path: '.gitignore', kind: 'file' }, { path: '.agents', kind: 'directory' }], nextPage: null });
});

it('checks bounded context bytes at the pinned commit and rejects oversized files before downloading', async () => {
  const f = await fixture();
  expect(await f.client.readContextFile(source, '.config/reference.txt')).toEqual(f.bytes);
  expect(f.request.mock.calls[0]![1]).toContain('.config%2Freference.txt');
  f.request.mockResolvedValueOnce({ status: 200, body: Buffer.alloc(0), headers: {
    'x-gitlab-size': String(4 * 1024 * 1024 + 1), 'x-gitlab-blob-id': 'b'.repeat(40), 'x-gitlab-commit-id': source.revision,
  } });
  const before = f.request.mock.calls.length;
  await expect(f.client.readContextFile(source, 'huge.txt')).rejects.toMatchObject({ code: 'DEPENDENCY_TOO_LARGE' });
  expect(f.request.mock.calls.length).toBe(before + 1);
});

it('checks current repository access without resolving an immutable commit again on cache reads', async () => {
  const f = await fixture();
  expect(await f.client.authorize(source)).toBe(true);
  expect(f.request).toHaveBeenCalledOnce();
  expect(f.request.mock.calls[0]![1]).toBe(`${source.origin}/api/v4/projects/${encodeURIComponent(source.repository)}/repository/branches?per_page=1`);
  expect(new URL(f.request.mock.calls[0]![1]).searchParams.has('ref')).toBe(false);
});

it.each([
  { origin: 'http://iris.hikvision.com.cn' }, { origin: 'https://127.0.0.1' },
  { origin: 'https://iris.hikvision.com.cn@untrusted.example' }, { repository: 'group/../secret' },
  { repository: 'group/repo?token=secret' }, { revision: 'main' },
])('rejects an unapproved host, unsafe repository or moving ref before network access: %j', async patch => {
  const f = await fixture();
  expect(() => validateEnterpriseGitSource({ ...source, ...patch })).toThrow();
  await expect(f.client.authorize({ ...source, ...patch })).rejects.toMatchObject({ code: 'INVALID_DEPENDENCY_SOURCE' });
  expect(f.request).not.toHaveBeenCalled();
});

it('requires the current platform login and does not treat a private repository as anonymous authorized access', async () => {
  const f = await fixture();
  f.state.signedIn = false;
  await expect(f.client.authorize(source)).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  expect(f.request).not.toHaveBeenCalled();
  f.state.signedIn = true;
  f.state.visibility = 'private';
  await expect(f.client.materialize(source, f.dir, ['assets/font.bin'])).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  expect(f.request.mock.calls.some(([, url]) => url.includes('/repository/files/'))).toBe(false);
});

it('does not substitute changed commits or file bytes', async () => {
  const f = await fixture();
  f.state.returnedRevision = 'b'.repeat(40);
  await expect(f.client.materialize(source, f.dir, ['assets/font.bin'])).rejects.toMatchObject({ code: 'DEPENDENCY_VERSION_UNAVAILABLE' });
  f.state.returnedRevision = source.revision;
  f.state.wrongBytes = true;
  await expect(f.client.materialize(source, f.dir, ['assets/font.bin'])).rejects.toMatchObject({ code: 'DEPENDENCY_CHANGED' });
  await expect(readFile(path.join(f.dir, 'assets/font.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('does not follow login redirects or convert a denied response into a valid resource', async () => {
  const f = await fixture();
  f.request.mockResolvedValueOnce({ status: 302, headers: { location: 'https://untrusted.example' }, body: Buffer.alloc(0) });
  await expect(f.client.authorize(source)).rejects.toMatchObject({ code: 'DEPENDENCY_SOURCE_UNAVAILABLE' });
  expect(f.request).toHaveBeenCalledOnce();
});

it('denies cached and cold access when a public project restricts its repository feature', async () => {
  const f = await fixture();
  f.state.repositoryReadable = false;
  expect(await f.client.authorize(source)).toBe(false);
  await expect(f.client.materialize(source, f.dir, ['assets/font.bin'])).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  expect(f.request.mock.calls.some(([, url]) => url.includes('/repository/files/'))).toBe(false);
});

it.each([401, 403, 404])('treats a repository read status %i as access not granted', async status => {
  const f = await fixture();
  f.request.mockResolvedValueOnce({ status, headers: {}, body: Buffer.alloc(0) });
  expect(await f.client.authorize(source)).toBe(false);
});

it('requires a repository API response rather than accepting public project metadata as a grant', async () => {
  const f = await fixture();
  f.request.mockResolvedValueOnce(json({ path_with_namespace: source.repository, visibility: 'public' }));
  await expect(f.client.authorize(source)).rejects.toMatchObject({ code: 'DEPENDENCY_SOURCE_UNAVAILABLE' });
});

it('checks repository access again after downloading bytes', async () => {
  const f = await fixture();
  const transport = f.request.getMockImplementation()!;
  f.request.mockImplementation(async (method, url, signal) => {
    const response = await transport(method, url, signal);
    if (url.includes('/raw?')) f.state.repositoryReadable = false;
    return response;
  });
  await expect(f.client.materialize(source, f.dir, ['assets/font.bin'])).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  expect(f.request.mock.calls.filter(([, url]) => url.includes('/repository/branches?')).length).toBe(2);
});

it('retains the canonical repository check before downloading a cold snapshot', async () => {
  const f = await fixture();
  const transport = f.request.getMockImplementation()!;
  f.request.mockImplementation(async (method, url, signal) => url === `${source.origin}/api/v4/projects/${encodeURIComponent(source.repository)}`
    ? json({ path_with_namespace: 'another/repository', visibility: 'public' })
    : transport(method, url, signal));
  await expect(f.client.materialize(source, f.dir, ['assets/font.bin'])).rejects.toMatchObject({ code: 'DEPENDENCY_CHANGED' });
  expect(f.request.mock.calls.some(([, url]) => url.includes('/repository/files/'))).toBe(false);
});
