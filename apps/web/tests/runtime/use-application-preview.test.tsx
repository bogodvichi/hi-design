// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useApplicationPreview } from '../../src/runtime/use-application-preview';
import { resolveApplicationPreview } from '../../src/runtime/powered-preview';
import { renewProjectPreviewBaseScope } from '../../src/providers/registry';

vi.mock('../../src/runtime/powered-preview', () => ({ resolveApplicationPreview: vi.fn() }));
vi.mock('../../src/providers/registry', () => ({ renewProjectPreviewBaseScope: vi.fn() }));

afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); });

it.each([false, true])('reloads unchanged HTML for changed static assets only (compiled=%s)', async (compiled) => {
  const preview = { url: 'http://od-preview-fixture.localhost/_od_bootstrap?scope=fixture', baseHref: 'http://od-preview-fixture.localhost/', source: '<script src="app.js"></script>', scopeHref: '/preview/fixture/index.html', expiresAt: Date.now() + 120_000, compiled };
  vi.mocked(resolveApplicationPreview).mockImplementation(async () => ({ status: 'ready', preview: { ...preview } }));
  const { result, rerender } = renderHook(({ revision }) => useApplicationPreview({ taskId: 'task', file: 'index.html', revision, assetVersion: revision, enabled: true, active: true }), { initialProps: { revision: 'v1' } });
  await act(async () => {});
  rerender({ revision: 'v2' }); await act(async () => {});
  expect(result.current).toMatchObject({ status: 'ready', preview: { assetRevision: compiled ? 0 : 1 } });
  vi.mocked(resolveApplicationPreview).mockResolvedValueOnce({ status: 'ready', preview: { ...preview, source: '<h1>Manual edit</h1>' } });
  rerender({ revision: 'v3' }); await act(async () => {});
  expect(result.current).toMatchObject({ status: 'ready', preview: { assetRevision: compiled ? 0 : 1 } });
});

it('renews the existing lease after hide/show without re-resolving or replacing the app', async () => {
  vi.useFakeTimers();
  const url = 'http://od-preview-fixture.localhost/_od_bootstrap?scope=fixture';
  vi.mocked(resolveApplicationPreview).mockResolvedValue({ status: 'ready', preview: { url, baseHref: 'http://od-preview-fixture.localhost/', source: '<h1>App</h1>', scopeHref: 'http://localhost/api/projects/task/preview/fixture/index.html', expiresAt: Date.now() + 120_000 } });
  vi.mocked(renewProjectPreviewBaseScope).mockImplementation(async () => Date.now() + 120_000);
  const { result, rerender } = renderHook(({ active }) => useApplicationPreview({ taskId: 'task', file: 'index.html', revision: 'v1', enabled: true, active }), { initialProps: { active: true } });
  await act(async () => {});
  expect(result.current).toMatchObject({ status: 'ready', preview: { url } });
  rerender({ active: false });
  rerender({ active: true });
  expect(resolveApplicationPreview).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(59_999); });
  expect(renewProjectPreviewBaseScope).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(renewProjectPreviewBaseScope).toHaveBeenCalledTimes(1);
  expect(result.current).toMatchObject({ status: 'ready', preview: { url } });
});

it('keeps a static application instance across file-list invalidation when business files are unchanged', async () => {
  const preview = { url: 'http://od-preview-fixture.localhost/_od_bootstrap?scope=fixture', baseHref: 'http://od-preview-fixture.localhost/', source: '<script src="app.js"></script>', scopeHref: '/preview/fixture/index.html', expiresAt: Date.now() + 120_000 };
  vi.mocked(resolveApplicationPreview).mockImplementation(async () => ({ status: 'ready', preview: { ...preview } }));
  const { result, rerender } = renderHook(({ revision, assetVersion }) => useApplicationPreview({ taskId: 'task', file: 'index.html', revision, assetVersion, enabled: true, active: true }), { initialProps: { revision: 'v1', assetVersion: 'unchanged-files' } });
  await act(async () => {});
  rerender({ revision: 'v2', assetVersion: 'unchanged-files' }); await act(async () => {});
  expect(result.current).toMatchObject({ status: 'ready', preview: { assetRevision: 0 } });
  rerender({ revision: 'v2', assetVersion: 'edited-external-js' }); await act(async () => {});
  expect(result.current).toMatchObject({ status: 'ready', preview: { assetRevision: 1 } });
});

it('does no runtime preparation for an ordinary HTML document', async () => {
  const { result } = renderHook(() => useApplicationPreview({ taskId: 'task', file: 'index.html', revision: 'v1', enabled: false, active: true }));
  await act(async () => {});
  expect(result.current).toBeNull();
  expect(resolveApplicationPreview).not.toHaveBeenCalled();
});

it('retains the same application while its source is being classified, but drops blocked or other-account leases', async () => {
  const preview = { url: 'http://od-preview-fixture.localhost/_od_bootstrap?scope=fixture', baseHref: 'http://od-preview-fixture.localhost/', source: '<h1>App</h1>', scopeHref: 'http://localhost/api/projects/task/preview/fixture/index.html', expiresAt: Date.now() + 120_000 };
  vi.mocked(resolveApplicationPreview).mockResolvedValueOnce({ status: 'ready', preview });
  const { result, rerender } = renderHook(({ enabled, classifying, authority }) => useApplicationPreview({
    taskId: 'task', file: 'index.html', revision: 'v1', active: true, enabled, classifying, authority,
  }), { initialProps: { enabled: true, classifying: false, authority: 'member-a' } });
  await act(async () => {});
  rerender({ enabled: false, classifying: true, authority: 'member-a' });
  expect(result.current).toMatchObject({ status: 'ready', refreshing: true, preview });
  expect(resolveApplicationPreview).toHaveBeenCalledTimes(1);
  rerender({ enabled: false, classifying: true, authority: 'member-b' });
  expect(result.current).toBeNull();
  rerender({ enabled: false, classifying: false, authority: 'member-a' });
  expect(result.current).toBeNull();
});

it('keeps the running app while refreshing a revision and never reuses another authority lease', async () => {
  const preview = { url: 'http://od-preview-fixture.localhost/_od_bootstrap?scope=fixture', baseHref: 'http://od-preview-fixture.localhost/', source: '<h1>v1</h1>', scopeHref: 'http://localhost/api/projects/task/preview/fixture/index.html', expiresAt: Date.now() + 120_000 };
  vi.mocked(resolveApplicationPreview).mockResolvedValueOnce({ status: 'ready', preview });
  const { result, rerender } = renderHook(({ revision, authority }) => useApplicationPreview({ taskId: 'task', file: 'index.html', revision, authority, enabled: true, active: true }), { initialProps: { revision: 'v1', authority: 'member-a' } });
  await act(async () => {});
  let complete!: (value: Awaited<ReturnType<typeof resolveApplicationPreview>>) => void;
  vi.mocked(resolveApplicationPreview).mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  rerender({ revision: 'v2', authority: 'member-a' });
  expect(result.current).toMatchObject({ status: 'ready', refreshing: true, preview: { source: '<h1>v1</h1>' } });
  expect(resolveApplicationPreview).toHaveBeenLastCalledWith('task', 'index.html', preview, undefined, expect.any(AbortSignal));
  await act(async () => { complete({ status: 'ready', preview: { ...preview, source: '<h1>v2</h1>' } }); });
  expect(result.current).toMatchObject({ status: 'ready', refreshing: false, preview: { source: '<h1>v2</h1>' } });
  vi.mocked(resolveApplicationPreview).mockResolvedValueOnce({ status: 'unsupported' });
  rerender({ revision: 'v2', authority: 'member-b' });
  expect(result.current).toBeNull();
  expect(resolveApplicationPreview).toHaveBeenLastCalledWith('task', 'index.html', undefined, undefined, expect.any(AbortSignal));
  await act(async () => {});
});

it('retains an explicitly stale successful build after compiler failure, and aborts unused preparation', async () => {
  const preview = { url: 'http://od-preview-fixture.localhost/_od_bootstrap?scope=fixture', baseHref: 'http://od-preview-fixture.localhost/', source: '<h1>v1</h1>', scopeHref: 'http://localhost/api/projects/task/preview/fixture/index.html', expiresAt: Date.now() + 120_000 };
  vi.mocked(resolveApplicationPreview).mockResolvedValueOnce({ status: 'ready', preview });
  const { result, rerender, unmount } = renderHook(({ revision }) => useApplicationPreview({ taskId: 'task', file: 'index.html', revision, enabled: true, active: true }), { initialProps: { revision: 'v1' } });
  await act(async () => {});
  vi.mocked(resolveApplicationPreview).mockResolvedValueOnce({ status: 'failed', buildRequired: true, retainPrevious: true });
  rerender({ revision: 'v2' }); await act(async () => {});
  expect(result.current).toMatchObject({ status: 'ready', stale: true, refreshing: false, preview });
  const signal = vi.mocked(resolveApplicationPreview).mock.calls.at(-1)![4]!;
  expect(signal.aborted).toBe(false); unmount(); expect(signal.aborted).toBe(true);
});
