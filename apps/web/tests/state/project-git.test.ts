import { afterEach, describe, expect, it, vi } from 'vitest';

import type { WorkspaceCollabContext } from '@open-design/contracts';

import {
  generateProjectGitCommitMessageDraft,
  pullProjectGitBranch,
  submitProjectGitCommit,
  submitProjectGitPush,
} from '../../src/state/project-git';
import { workspaceContextFixture } from '../helpers/workspace-context';

const workspaceContext: WorkspaceCollabContext = workspaceContextFixture({
  workspaceId: 'workspace-git',
  workspaceMemberId: 'member-git',
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('project git API helpers', () => {
  it('sends scoped pull requests and returns the contract response', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({
      projectId: 'project-git',
      branch: 'main',
      selectedBranch: 'main',
      upstreamCommit: 'abc123',
      fetchedAt: '2026-01-01T00:00:00.000Z',
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(pullProjectGitBranch('project-git', workspaceContext))
      .resolves.toMatchObject({ selectedBranch: 'main' });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/projects/project-git/git/pull');
    expect(init?.method).toBe('POST');
    const headers = new Headers(init?.headers);
    expect(headers.get('x-od-workspace-id')).toBe('workspace-git');
    expect(headers.get('x-od-workspace-member-id')).toBe('member-git');
  });

  it('submits a commit message through the scoped linked-branch endpoint', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({
      projectId: 'project-git',
      branch: 'main',
      selectedBranch: 'main',
      commit: 'abc123',
      changedFiles: 2,
    }));
    vi.stubGlobal('fetch', fetchMock);

    const request = { message: 'update deliverables' };
    await expect(submitProjectGitCommit('project-git', request, workspaceContext))
      .resolves.toMatchObject({ branch: 'main', commit: 'abc123', changedFiles: 2 });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/projects/project-git/git/commit');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify(request));
    const headers = new Headers(init?.headers);
    expect(headers.get('x-od-workspace-id')).toBe('workspace-git');
    expect(headers.get('x-od-workspace-member-id')).toBe('member-git');
  });

  it('pushes the linked branch through the exact scoped endpoint', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({
      projectId: 'project-git',
      branch: 'main',
      selectedBranch: 'main',
      commit: 'abc123',
      pushed: true,
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(submitProjectGitPush('project-git', workspaceContext))
      .resolves.toMatchObject({ pushed: true });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/projects/project-git/git/push');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({}));
    const headers = new Headers(init?.headers);
    expect(headers.get('x-od-workspace-id')).toBe('workspace-git');
    expect(headers.get('x-od-workspace-member-id')).toBe('member-git');
  });

  it('preserves a linked-branch push rejection for the caller', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      error: {
        code: 'GIT_PUSH_REJECTED',
        message: 'linked branch advanced',
        details: { remoteCommit: 'def456' },
      },
    }, { status: 409 })));

    await expect(submitProjectGitPush('project-git', workspaceContext)).rejects.toMatchObject({
      name: 'ProjectGitOperationError',
      status: 409,
      code: 'GIT_PUSH_REJECTED',
      message: 'linked branch advanced',
      details: { remoteCommit: 'def456' },
    });
  });

  it('preserves runner gate details from a managed Git failure', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      error: {
        code: 'GIT_RUNNER_CONFLICT',
        message: 'the task Git runner has origin merge conflicts to resolve',
        details: {
          runnerRefresh: {
            state: 'refreshed',
            runner: {
              updatedPaths: [],
              mergedPaths: ['pages/index.html'],
              conflictedPaths: ['pages/index.html'],
              removedPaths: [],
            },
          },
          activation: {
            worktreeState: 'active',
            worktreeReady: true,
          },
        },
      },
    }, { status: 409 })));

    await expect(pullProjectGitBranch('project-git', workspaceContext)).rejects.toMatchObject({
      code: 'GIT_RUNNER_CONFLICT',
      details: {
        runnerRefresh: {
          runner: { conflictedPaths: ['pages/index.html'] },
        },
        activation: {
          worktreeState: 'active',
          worktreeReady: true,
        },
      },
    });
  });

  it('preserves daemon AI error codes from the response envelope', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      error: {
        code: 'EMPTY_CONTEXT',
        message: 'no task output changes',
      },
    }, { status: 400 })));

    await expect(generateProjectGitCommitMessageDraft('project-git', workspaceContext))
      .rejects.toMatchObject({
        name: 'ProjectGitOperationError',
        status: 400,
        code: 'EMPTY_CONTEXT',
        message: 'no task output changes',
      });
  });

  it('fails closed without a workspace identity', async () => {
    await expect(pullProjectGitBranch('project-git', null)).rejects.toMatchObject({
      code: 'WORKSPACE_UNAVAILABLE',
      status: 409,
    });
  });
});
