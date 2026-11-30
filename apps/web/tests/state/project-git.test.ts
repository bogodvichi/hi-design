import { afterEach, describe, expect, it, vi } from 'vitest';

import type { WorkspaceCollabContext } from '@open-design/contracts';

import {
  checkProjectGitMergeRequest,
  clearProjectGitLabToken,
  generateProjectGitCommitMessageDraft,
  getProjectGitLabTokenStatus,
  projectGitTaskBranch,
  pullProjectGitBranch,
  ProjectGitOperationError,
  saveProjectGitLabToken,
  submitProjectGitMergeRequest,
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
      branch: 'feature/hd_project-git',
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

  it('submits the MR description through the exact scoped endpoint', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({
      projectId: 'project-git',
      branch: 'feature/hd_project-git',
      selectedBranch: 'main',
      commit: 'abc123',
      changedFiles: 2,
      pushed: true,
      mergeRequestCreated: true,
      mergeRequestUrl: 'https://example.com/mr/1',
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(submitProjectGitMergeRequest(
      'project-git',
      { description: 'update deliverables' },
      workspaceContext,
    )).resolves.toMatchObject({ mergeRequestCreated: true });

    const [, init] = fetchMock.mock.calls[0]!;
    expect(init?.body).toBe(JSON.stringify({ description: 'update deliverables' }));
  });

  it('checks MR readiness through the exact scoped endpoint', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({
      projectId: 'project-git',
      branch: 'feature/hd_project-git',
      selectedBranch: 'main',
      targetCommit: 'abc123',
      state: 'already-merged',
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(checkProjectGitMergeRequest('project-git', workspaceContext))
      .resolves.toMatchObject({ state: 'already-merged' });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/projects/project-git/git/mr-check');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ fetchRemote: true }));
    const headers = new Headers(init?.headers);
    expect(headers.get('x-od-workspace-id')).toBe('workspace-git');
    expect(headers.get('x-od-workspace-member-id')).toBe('member-git');
  });

  it('pushes the task branch through the exact scoped endpoint', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({
      projectId: 'project-git',
      branch: 'feature/hd_project-git',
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

  it('skips a second remote fetch after an explicit pull', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({
      projectId: 'project-git',
      branch: 'feature/hd_project-git',
      selectedBranch: 'main',
      targetCommit: 'abc123',
      state: 'ready',
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(checkProjectGitMergeRequest(
      'project-git',
      workspaceContext,
      { fetchRemote: false },
    )).resolves.toMatchObject({ state: 'ready' });

    const [, init] = fetchMock.mock.calls[0]!;
    expect(init?.body).toBe(JSON.stringify({ fetchRemote: false }));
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

  it('loads GitLab token status through the scoped status endpoint', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({
      configured: true,
      source: 'stored',
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(getProjectGitLabTokenStatus('project-git', workspaceContext))
      .resolves.toEqual({ configured: true, source: 'stored' });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/projects/project-git/git/mr-token/status');
    expect(init?.method).toBe('POST');
    const headers = new Headers(init?.headers);
    expect(headers.get('x-od-workspace-id')).toBe('workspace-git');
  });

  it('saves GitLab tokens through the scoped write endpoint', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({
      configured: true,
      source: 'stored',
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(saveProjectGitLabToken('project-git', 'api-token', workspaceContext))
      .resolves.toEqual({ configured: true, source: 'stored' });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/projects/project-git/git/mr-token');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ token: 'api-token' }));
  });

  it('clears GitLab tokens through the scoped clear endpoint', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({
      configured: false,
      source: null,
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(clearProjectGitLabToken('project-git', workspaceContext))
      .resolves.toEqual({ configured: false, source: null });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/projects/project-git/git/mr-token/clear');
    expect(init?.method).toBe('POST');
  });

  it('derives the immutable task branch from the project id', () => {
    expect(projectGitTaskBranch('project-git')).toBe('feature/hd_project-git');
  });
});
