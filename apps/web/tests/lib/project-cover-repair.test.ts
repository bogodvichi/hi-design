import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  requestProjectCoverChecksIfNeeded,
  resetProjectCoverChecksForTests,
} from '../../src/lib/project-cover-repair';
import type { ProjectMetadata } from '@open-design/contracts';

const context = {
  workspaceId: 'workspace-1',
  workspaceType: 'personal',
  workspaceMemberId: 'member-1',
  role: 'owner',
  memberStatus: 'active',
  lifecycleState: 'active',
  permissions: { canShareProjects: true, canWriteSyncedFiles: true },
} as any;

const metadata: ProjectMetadata = { kind: 'other' };

describe('project cover repair checks', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetProjectCoverChecksForTests();
    fetchMock = vi.fn(async () => new Response(
      JSON.stringify({ data: { changedTasks: [] } }),
      { status: 200 },
    ));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetProjectCoverChecksForTests();
  });

  it('checks visible ready tasks once and skips catalog placeholders', async () => {
    await requestProjectCoverChecksIfNeeded([
      { id: 'ready', metadata },
      { id: 'ready', metadata },
      { id: 'placeholder', metadata: { ...metadata, sharedProjectPlaceholderAt: 1 } },
    ], context);
    await requestProjectCoverChecksIfNeeded([{ id: 'ready', metadata }], context);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/projects/cover/check');
    expect(init.headers).toMatchObject({ 'x-od-workspace-id': 'workspace-1' });
    expect(JSON.parse(init.body)).toEqual({ taskIds: ['ready'] });
  });

  it('asks the task view check to refresh Vue classification', async () => {
    await requestProjectCoverChecksIfNeeded(
      [{ id: 'task', metadata }],
      context,
      { refreshVueClassification: true },
    );
    expect(fetchMock).toHaveBeenCalledOnce();
    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse(init.body)).toEqual({
      taskIds: ['task'],
      refreshVueClassification: true,
    });
  });

  it('joins concurrent checks for the same task', async () => {
    let release!: () => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => {
      release = () => resolve(new Response(JSON.stringify({ data: { changedTasks: [] } }), { status: 200 }));
    }));
    const first = requestProjectCoverChecksIfNeeded([{ id: 'task', metadata }], null);
    await Promise.resolve();
    const second = requestProjectCoverChecksIfNeeded([{ id: 'task', metadata }], null);
    release();
    await Promise.all([first, second]);

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('retries after a failed check but not after a successful check', async () => {
    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 500 }));
    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 500 }));
    await requestProjectCoverChecksIfNeeded([{ id: 'task', metadata }], null);
    await requestProjectCoverChecksIfNeeded([{ id: 'task', metadata }], null);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockImplementationOnce(async () =>
      new Response(JSON.stringify({ data: { changedTasks: [] } }), { status: 200 }));
    await requestProjectCoverChecksIfNeeded([{ id: 'task', metadata }], null);
    await requestProjectCoverChecksIfNeeded([{ id: 'task', metadata }], null);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
