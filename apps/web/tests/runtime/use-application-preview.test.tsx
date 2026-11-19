// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useApplicationPreview } from '../../src/runtime/use-application-preview';
import { resolveApplicationPreview } from '../../src/runtime/powered-preview';
import { renewProjectPreviewBaseScope } from '../../src/providers/registry';

vi.mock('../../src/runtime/powered-preview', () => ({ resolveApplicationPreview: vi.fn() }));
vi.mock('../../src/providers/registry', () => ({ renewProjectPreviewBaseScope: vi.fn() }));

afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); });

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

it('does no runtime preparation for an ordinary HTML document', async () => {
  const { result } = renderHook(() => useApplicationPreview({ taskId: 'task', file: 'index.html', revision: 'v1', enabled: false, active: true }));
  await act(async () => {});
  expect(result.current).toBeNull();
  expect(resolveApplicationPreview).not.toHaveBeenCalled();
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
  expect(resolveApplicationPreview).toHaveBeenLastCalledWith('task', 'index.html', preview);
  await act(async () => { complete({ status: 'ready', preview: { ...preview, source: '<h1>v2</h1>' } }); });
  expect(result.current).toMatchObject({ status: 'ready', refreshing: false, preview: { source: '<h1>v2</h1>' } });
  vi.mocked(resolveApplicationPreview).mockResolvedValueOnce({ status: 'unsupported' });
  rerender({ revision: 'v2', authority: 'member-b' });
  expect(result.current).toBeNull();
  expect(resolveApplicationPreview).toHaveBeenLastCalledWith('task', 'index.html', undefined);
  await act(async () => {});
});
