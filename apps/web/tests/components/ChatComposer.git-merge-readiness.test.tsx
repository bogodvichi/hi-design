// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { WorkspaceCollabContext } from '@open-design/contracts';

import { ChatComposer } from '../../src/components/ChatComposer';
import { I18nProvider } from '../../src/i18n';
import { flushMounts } from '../helpers/lexical-composer';

const state = vi.hoisted(() => ({ workspace: null as WorkspaceCollabContext | null }));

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
  state.workspace = null;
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

function renderComposer(onSend = vi.fn(), options: {
  conversationStarted?: boolean;
  worktreeState?: 'pending' | 'active';
} = {}) {
  return render(
    <I18nProvider initial="zh-CN">
      <ChatComposer
        projectId="project-1"
        projectFiles={[]}
        streaming={false}
        onEnsureProject={async () => 'project-1'}
        onSend={onSend}
        onStop={vi.fn()}
        skills={[]}
        conversationStarted={options.conversationStarted}
        projectMetadata={{
          kind: 'prototype',
          defaultGitBranch: {
            repositoryUrl: 'https://example.com/team/repo.git',
            branch: 'main',
            worktreeState: options.worktreeState ?? 'active',
          },
        }}
      />
    </I18nProvider>,
  );
}

it('sends the initialization prompt before the Git workspace exists', async () => {
  setWorkspace();
  const fetcher = vi.fn(async (_input: RequestInfo | URL) => Response.json({}));
  vi.stubGlobal('fetch', fetcher);
  const onSend = vi.fn((prompt: string) => undefined);

  renderComposer(onSend, {
    conversationStarted: true,
    worktreeState: 'pending',
  });
  await flushMounts();

  fireEvent.click(screen.getByTestId('git-branch-more'));
  fireEvent.click(await screen.findByTestId('git-branch-pull-branch'));

  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  expect(onSend.mock.calls[0]?.[0]).toContain('请初始化 Git 工作区');
  expect(onSend.mock.calls[0]?.[0]).toContain('https://example.com/team/repo.git');
  expect(onSend.mock.calls[0]?.[0]).toContain('main');
});

it('sends prompt-only Git operations when the workspace is active', async () => {
  setWorkspace();
  const fetcher = vi.fn(async (_input: RequestInfo | URL) => Response.json({}));
  vi.stubGlobal('fetch', fetcher);
  const onSend = vi.fn((prompt: string) => undefined);

  renderComposer(onSend);
  await flushMounts();

  fireEvent.click(screen.getByTestId('git-branch-more'));
  fireEvent.click(await screen.findByTestId('git-branch-pull'));
  await waitFor(() => expect(onSend).toHaveBeenCalledWith(
    expect.stringContaining('请在当前任务仓库执行 Git 操作'),
    [],
    [],
    undefined,
  ));

  fireEvent.click(screen.getByTestId('git-branch-more'));
  fireEvent.click(screen.getByTestId('git-branch-commit'));
  const commitDescription = await screen.findByLabelText('提交描述');
  expect(commitDescription.getAttribute('placeholder')).toBe('不填则由 AI 自动生成');
  expect(screen.queryByRole('button', { name: 'AI 生成' })).toBeNull();
  fireEvent.change(commitDescription, {
    target: { value: '  Update the task outputs  ' },
  });
  fireEvent.click(screen.getByRole('button', { name: '提交更改' }));
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
  expect(onSend.mock.calls[1]?.[0]).toContain('使用以下提交描述');
  expect(onSend.mock.calls[1]?.[0]).toContain('Update the task outputs');

  fireEvent.click(screen.getByTestId('git-branch-more'));
  fireEvent.click(screen.getByTestId('git-branch-push'));
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(3));
  expect(onSend.mock.calls[2]?.[0]).toContain('请将当前任务分支 feature/hd_project-1 推送到远程');
});

it('sends a merge-request prompt from the retained dialog', async () => {
  setWorkspace();
  const fetcher = vi.fn(async (_input: RequestInfo | URL) => Response.json({}));
  vi.stubGlobal('fetch', fetcher);
  const onSend = vi.fn();

  renderComposer(onSend);
  await flushMounts();

  fireEvent.click(screen.getByTestId('git-branch-more'));
  fireEvent.click(await screen.findByTestId('git-branch-merge-request'));

  const description = await screen.findByLabelText('MR 描述');
  expect(description.getAttribute('placeholder')).toBe('不填则由 AI 自动生成');
  expect(screen.queryByRole('button', { name: 'AI 生成' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '创建合并请求' }));
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  expect(onSend.mock.calls[0]?.[0]).toContain('MR 描述由你根据变更内容生成');
  expect(onSend.mock.calls[0]?.[0]).toContain('feature/hd_project-1');
  expect(onSend.mock.calls[0]?.[0]).toContain('main');
});

it('includes an explicit MR description in the sent prompt', async () => {
  setWorkspace();
  const fetcher = vi.fn(async (_input: RequestInfo | URL) => Response.json({}));
  vi.stubGlobal('fetch', fetcher);
  const onSend = vi.fn();

  renderComposer(onSend);
  await flushMounts();

  fireEvent.click(screen.getByTestId('git-branch-more'));
  fireEvent.click(await screen.findByTestId('git-branch-merge-request'));
  fireEvent.change(await screen.findByLabelText('MR 描述'), {
    target: { value: '  Update the landing hero  ' },
  });
  fireEvent.click(screen.getByRole('button', { name: '创建合并请求' }));

  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  expect(onSend.mock.calls[0]?.[0]).toContain('Update the landing hero');
  expect(fetcher.mock.calls.some(([input]) => String(input).endsWith('/git/mr'))).toBe(false);
});
