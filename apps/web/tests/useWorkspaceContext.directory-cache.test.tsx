// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

import { resetCoalescedGet } from '../src/lib/coalesced-get';
import {
  readWorkspaceDirectoryForCurrentGeneration,
  resetWorkspaceContextCache,
} from '../src/collab/useWorkspaceContext';
import {
  workspaceContextFixture,
  workspaceDirectoryFixture,
} from './helpers/workspace-context';

const TEAM_CONTEXT = workspaceContextFixture({
  workspaceId: 'workspace-team',
  workspaceMemberId: 'member-team',
  workspaceName: 'Team workspace',
});

function jsonDirectory(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('workspace directory stable cache', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetCoalescedGet();
    resetWorkspaceContextCache();
  });

  it('serves repeated reads from the stable cache before the TTL expires', async () => {
    let directoryReads = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/workspace/directory') {
        directoryReads += 1;
        return jsonDirectory(workspaceDirectoryFixture([TEAM_CONTEXT]));
      }
      throw new Error(`unexpected fetch ${String(input)}`);
    }));

    const first = await readWorkspaceDirectoryForCurrentGeneration();
    const second = await readWorkspaceDirectoryForCurrentGeneration();

    expect(directoryReads).toBe(1);
    expect(first).toBe(second);
  });

  it('keeps object identity when revalidation sees the same directory', async () => {
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    let directoryReads = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/workspace/directory') {
        directoryReads += 1;
        return jsonDirectory(workspaceDirectoryFixture([TEAM_CONTEXT]));
      }
      throw new Error(`unexpected fetch ${String(input)}`);
    }));

    const first = await readWorkspaceDirectoryForCurrentGeneration();
    clock = 31_000;
    const second = await readWorkspaceDirectoryForCurrentGeneration();

    expect(directoryReads).toBe(2);
    expect(second).toBe(first);
  });

  it('keeps the last-good directory when a transient upstream read fails', async () => {
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    let directoryReads = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) !== '/api/workspace/directory') {
        throw new Error(`unexpected fetch ${String(input)}`);
      }
      directoryReads += 1;
      if (directoryReads === 1) {
        return jsonDirectory(workspaceDirectoryFixture([TEAM_CONTEXT]));
      }
      throw Object.assign(new Error('workspace-directory 503'), { status: 503 });
    }));

    const first = await readWorkspaceDirectoryForCurrentGeneration();
    clock = 31_000;
    const second = await readWorkspaceDirectoryForCurrentGeneration();
    const third = await readWorkspaceDirectoryForCurrentGeneration();

    expect(directoryReads).toBe(2);
    expect(second).toBe(first);
    expect(third).toBe(first);
  });

  it('does not reuse the last-good directory after an authentication failure', async () => {
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    let directoryReads = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) !== '/api/workspace/directory') {
        throw new Error(`unexpected fetch ${String(input)}`);
      }
      directoryReads += 1;
      if (directoryReads === 1) {
        return jsonDirectory(workspaceDirectoryFixture([TEAM_CONTEXT]));
      }
      return new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED' } }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    }));

    await readWorkspaceDirectoryForCurrentGeneration();
    clock = 31_000;

    await expect(
      readWorkspaceDirectoryForCurrentGeneration(),
    ).rejects.toMatchObject({ status: 401 });
    expect(directoryReads).toBe(2);
  });
});
