// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { WorkspaceCollabContext } from '@open-design/contracts';

import { ChatComposer } from '../../src/components/ChatComposer';
import { I18nProvider } from '../../src/i18n';
import { flushMounts } from '../helpers/lexical-composer';

const state = vi.hoisted(() => ({ workspace: null as WorkspaceCollabContext | null }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

vi.mock('../../src/collab/collab-context', async (original) => {
  const actual = await original<typeof import('../../src/collab/collab-context')>();
  return {
    ...actual,
    useProjectCollabContext: () => ({
      ...actual.useProjectCollabContext(),
      workspaceContext: state.workspace,
    }),
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setWorkspace() {
  state.workspace = {
    workspaceId: 'workspace-1',
    workspaceMemberId: 'member-1',
    workspaceType: 'team',
    role: 'owner',
    memberStatus: 'active',
    lifecycleState: 'active',
    permissions: {},
  } as WorkspaceCollabContext;
}

function gitReadiness(state: 'ready' | 'already-merged' | 'needs-commit') {
  return {
    projectId: 'project-1',
    branch: 'feature/hd_project-1',
    selectedBranch: 'main',
    targetCommit: 'abc123',
    state,
    hasUncommittedChanges: state === 'needs-commit',
    committedMessage: state === 'ready' ? 'Add task outputs' : null,
    aheadCommitCount: state === 'ready' ? 1 : 0,
  };
}

function renderComposer(onShowToast = vi.fn()) {
  return render(
    <I18nProvider initial="zh-CN">
      <ChatComposer
        projectId="project-1"
        projectFiles={[]}
        streaming={false}
        onEnsureProject={async () => 'project-1'}
        onSend={vi.fn()}
        onStop={vi.fn()}
        skills={[]}
        projectMetadata={{
          kind: 'prototype',
          defaultGitBranch: {
            repositoryUrl: 'https://example.com/team/repo.git',
            branch: 'main',
            worktreeState: 'active',
          },
        }}
        onShowToast={onShowToast}
      />
    </I18nProvider>,
  );
}

it('opens the merge request while checking, then keeps empty-output controls disabled', async () => {
  setWorkspace();
  const pull = deferred<Response>();
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/projects/project-1/git/pull') return pull.promise;
    if (url === '/api/projects/project-1/git/mr-check') {
      return Response.json(gitReadiness('already-merged'));
    }
    return Response.json({ skills: [], plugins: [], servers: [], templates: [] });
  });
  vi.stubGlobal('fetch', fetcher);

  renderComposer();
  await flushMounts();

  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  const mergeRequestButton = await screen.findByTestId('git-branch-merge-request');
  expect(mergeRequestButton.hasAttribute('disabled')).toBe(false);
  fireEvent.click(mergeRequestButton);

  expect(await screen.findByText('正在拉取远程更新')).toBeTruthy();
  expect(screen.getByLabelText('MR 描述').hasAttribute('disabled')).toBe(true);

  await act(async () => {
    pull.resolve(Response.json({
      projectId: 'project-1',
      branch: 'feature/hd_project-1',
      selectedBranch: 'main',
      upstreamCommit: 'abc123',
      fetchedAt: '2026-01-01T00:00:00.000Z',
    }));
  });

  expect(await screen.findByText('没有新的任务成果物变更。')).toBeTruthy();
  expect(screen.getByLabelText('MR 描述').hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('button', { name: 'AI 生成' }).hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('button', { name: '创建合并请求' }).hasAttribute('disabled')).toBe(true);
});

it('keeps the merge-request dialog open when task outputs are already merged', async () => {
  const onShowToast = vi.fn();
  setWorkspace();

  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/hdw/api/team/workspace-1/git-refs') {
      return Response.json({ code: 0, data: { git_refs: [] } });
    }
    if (url === '/api/projects/project-1/git/pull') {
      return Response.json({
        projectId: 'project-1',
        branch: 'feature/hd_project-1',
        selectedBranch: 'main',
        upstreamCommit: 'abc123',
        fetchedAt: '2026-01-01T00:00:00.000Z',
      });
    }
    if (url === '/api/projects/project-1/git/mr-check') {
      return Response.json(gitReadiness('already-merged'));
    }
    return Response.json({ skills: [], plugins: [], servers: [], templates: [] });
  });
  vi.stubGlobal('fetch', fetcher);

  renderComposer(onShowToast);
  await flushMounts();

  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  const mergeRequestButton = await screen.findByTestId('git-branch-merge-request');
  await waitFor(() => expect(mergeRequestButton.hasAttribute('disabled')).toBe(false));
  fireEvent.click(mergeRequestButton);

  expect(await screen.findByText('没有新的任务成果物变更。')).toBeTruthy();
  expect(screen.getByLabelText('MR 描述').hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('button', { name: 'AI 生成' }).hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('button', { name: '创建合并请求' }).hasAttribute('disabled')).toBe(true);
  expect(onShowToast).not.toHaveBeenCalled();
  expect(fetcher.mock.calls.some(([input]) => String(input).endsWith('/git/mr-check'))).toBe(true);
  expect(screen.getByLabelText('MR 描述')).toBeTruthy();
});

it('closes the commit dialog and reports no changes once', async () => {
  const onShowToast = vi.fn();
  setWorkspace();

  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/hdw/api/team/workspace-1/git-refs') {
      return Response.json({ code: 0, data: { git_refs: [] } });
    }
    if (url === '/api/projects/project-1/git/pull') {
      return Response.json({
        projectId: 'project-1',
        branch: 'feature/hd_project-1',
        selectedBranch: 'main',
        upstreamCommit: 'abc123',
        fetchedAt: '2026-01-01T00:00:00.000Z',
      });
    }
    if (url === '/api/projects/project-1/git/mr-check') {
      return Response.json(gitReadiness('already-merged'));
    }
    return Response.json({ skills: [], plugins: [], servers: [], templates: [] });
  });
  vi.stubGlobal('fetch', fetcher);

  renderComposer(onShowToast);
  await flushMounts();

  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  fireEvent.click(await screen.findByTestId('git-branch-commit'));

  await waitFor(() => expect(onShowToast).toHaveBeenCalledWith('暂无可提交更改'));
  expect(onShowToast).toHaveBeenCalledTimes(1);
  expect(screen.queryByLabelText('提交信息')).toBeNull();
});
