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
  worktreeState?: 'pending' | 'active' | null;
  inputDisabled?: boolean;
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
        inputDisabled={options.inputDisabled}
        projectMetadata={{
          kind: 'prototype',
          defaultGitBranch: {
            repositoryUrl: 'https://example.com/team/repo.git',
            branch: 'main',
            ...(options.worktreeState === null
              ? {}
              : { worktreeState: options.worktreeState ?? 'active' }),
          },
        }}
      />
    </I18nProvider>,
  );
}

it('locks the editor and send path while input is disabled', async () => {
  setWorkspace();
  const onSend = vi.fn();

  renderComposer(onSend, { inputDisabled: true });
  await flushMounts();

  const composer = screen.getByTestId('chat-composer');
  expect(composer.classList.contains('composer-readonly')).toBe(true);
  const editor = document.querySelector('.composer-input-editor');
  expect(editor?.classList.contains('composer-input--readonly')).toBe(true);
  expect(editor?.getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('button', { name: '发送' }).hasAttribute('disabled'))
    .toBe(true);
  expect(onSend).not.toHaveBeenCalled();
});

it('sends prompt-only Git operations when the workspace is active', async () => {
  setWorkspace();
  const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({}));
  vi.stubGlobal('fetch', fetcher);
  const onSend = vi.fn();

  renderComposer(onSend, { conversationStarted: true });
  await flushMounts();

  expect(screen.queryByTestId('git-branch-more')).toBeNull();
  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  fireEvent.click(await screen.findByTestId('git-branch-pull'));
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  const pullPrompt = onSend.mock.calls[0]?.[0] as string;
  expect(pullPrompt).toContain(
    'od project git pull project-1 --workspace workspace-1 --workspace-member member-1 --json',
  );
  expect(pullPrompt).toContain('error.details.runnerRefresh.runner.conflictedPaths');
  expect(pullPrompt).toContain('GIT_RUNNER_CONFLICT');
  expect(pullPrompt).toContain('GIT_RUNNER_REFRESH_FAILED');
  expect(pullPrompt).toContain('GIT_RUNNER_WRITEBACK_INCOMPLETE');
  expect(pullPrompt).toContain('GIT_RUNNER_NOT_READY');
  expect(pullPrompt).toContain('error.details.activation.worktreeReady');
  expect(pullPrompt).toContain('不要把选择题交给用户');
  expect(pullPrompt).toContain('拉取不会向稀疏任务目录写入新的基础仓库文件');
  expect(onSend).toHaveBeenCalledWith(
    pullPrompt,
    [],
    [],
    expect.objectContaining({ actionCard: 'git-pull' }),
  );

  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  fireEvent.click(screen.getByTestId('git-branch-commit'));
  const commitDescription = await screen.findByLabelText('提交描述');
  expect(commitDescription.getAttribute('placeholder')).toBe('可留空，由代理根据变更生成');
  expect(screen.queryByRole('button', { name: 'AI 生成' })).toBeNull();
  fireEvent.change(commitDescription, {
    target: { value: '  Update the task outputs  ' },
  });
  fireEvent.click(screen.getByRole('button', { name: '提交更改' }));
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
  const commitPrompt = onSend.mock.calls[1]?.[0] as string;
  expect(commitPrompt).not.toContain('od project git pull');
  expect(commitPrompt).toContain(
    'od project git commit project-1 --workspace workspace-1 --workspace-member member-1 --all --message "Update the task outputs" --refresh-context --json',
  );
  expect(commitPrompt).toContain('GIT_COMMIT_CONFLICT');
  expect(commitPrompt).toContain('GIT_RUNNER_CONFLICT');
  expect(commitPrompt).toContain('error.details.runnerRefresh.runner.conflictedPaths');
  expect(commitPrompt).toContain('GIT_RUNNER_WRITEBACK_INCOMPLETE');
  expect(commitPrompt).toContain('GIT_RUNNER_NOT_READY');
  expect(commitPrompt).toContain('GIT_RUNNER_REFRESH_FAILED');
  expect(onSend.mock.calls[1]?.[3]).toEqual(
    expect.objectContaining({ actionCard: 'git-commit' }),
  );

  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  fireEvent.click(screen.getByTestId('git-branch-push'));
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(3));
  const pushPrompt = onSend.mock.calls[2]?.[0] as string;
  expect(pushPrompt).toContain(
    'od project git push project-1 --workspace workspace-1 --workspace-member member-1 --json',
  );
  expect(pushPrompt).not.toContain('od project git pull');
  expect(pushPrompt).toContain('error.details.runnerRefresh.runner.conflictedPaths');
  expect(pushPrompt).toContain('GIT_RUNNER_CONFLICT');
  expect(pushPrompt).toContain('GIT_RUNNER_WRITEBACK_INCOMPLETE');
  expect(pushPrompt).toContain('GIT_RUNNER_NOT_READY');
  expect(pushPrompt).toContain('GIT_RUNNER_REFRESH_FAILED');
  expect(pushPrompt).toContain('GIT_PUSH_REJECTED');
  expect(pushPrompt).toContain('禁止 force');
  expect(pushPrompt).not.toMatch(/--force(?:-with-lease)?\b/u);
  expect(onSend.mock.calls[2]?.[3]).toEqual(
    expect.objectContaining({ actionCard: 'git-push' }),
  );

  for (const prompt of [pullPrompt, commitPrompt, pushPrompt]) {
    expect(prompt).toContain('git-object-cache');
    expect(prompt).toContain('任务目录（任务工作树）是本任务代码状态的唯一权威');
    expect(prompt).toContain('运行目录（runner）是平台管理的运行时 worktree');
    expect(prompt).toContain('不能通过运行目录提交代码');
    expect(prompt).toContain('Git 运算以 git-object-cache 和任务工作树为准');
    expect(prompt).toContain('不要检查、比较');
    expect(prompt).toContain('编辑运行目录内部');
    expect(prompt).toContain('平台会及时把最新任务代码同步到运行目录');
    expect(prompt).not.toContain('不承担 Git 运算');
    expect(prompt).not.toContain('确保任务副本与 runner 一致');
    expect(prompt).not.toContain('提交命令本身会准备本任务 runner');
    expect(prompt).not.toContain('严格把 runner 改动写回任务目录');
    expect(prompt).not.toContain('推送命令本身会准备本任务 runner');
    expect(prompt).not.toContain('把本任务的 runner 追平');
    expect(prompt).not.toContain('刷新本任务 runner');
  }
});

it('opens Git actions from the branch trigger for legacy workspace metadata', async () => {
  setWorkspace();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  const onSend = vi.fn();

  renderComposer(onSend, {
    conversationStarted: true,
    worktreeState: null,
  });
  await flushMounts();

  fireEvent.click(screen.getByTestId('git-branch-trigger'));

  expect(await screen.findByTestId('git-branch-actions-panel')).toBeTruthy();
  expect(screen.getByTestId('git-branch-pull')).toBeTruthy();
  expect(screen.getByTestId('git-branch-commit')).toBeTruthy();
  expect(screen.getByTestId('git-branch-push')).toBeTruthy();
});

it('uses the automatic commit-message command when no description is provided', async () => {
  setWorkspace();
  const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({}));
  vi.stubGlobal('fetch', fetcher);
  const onSend = vi.fn((prompt: string) => undefined);

  renderComposer(onSend, { conversationStarted: true });
  await flushMounts();

  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  fireEvent.click(await screen.findByTestId('git-branch-commit'));
  fireEvent.click(screen.getByRole('button', { name: '提交更改' }));

  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  const prompt = onSend.mock.calls[0]?.[0] as string;
  expect(prompt).not.toContain('od project git pull');
  expect(prompt).toContain(
    'od project git commit project-1 --workspace workspace-1 --workspace-member member-1 --all --refresh-context --json',
  );
  expect(prompt).toContain('GIT_COMMIT_CONFLICT');
  expect(prompt).toContain('GIT_RUNNER_CONFLICT');
  expect(prompt).toContain('error.details.runnerRefresh.runner.conflictedPaths');
  expect(prompt).toContain('GIT_RUNNER_WRITEBACK_INCOMPLETE');
  expect(prompt).toContain('GIT_RUNNER_NOT_READY');
  expect(prompt).toContain('GIT_RUNNER_REFRESH_FAILED');
  expect(prompt).not.toContain('--message');
  expect(prompt).not.toContain('{projectId}');
  expect(prompt).toContain('任务目录（任务工作树）是本任务代码状态的唯一权威');
  expect(prompt).toContain('运行目录（runner）是平台管理的运行时 worktree');
  expect(prompt).toContain('不能通过运行目录提交代码');
  expect(prompt).toContain('平台会及时把最新任务代码同步到运行目录');
});

it('omits workspace flags when no workspace context is available', async () => {
  const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({}));
  vi.stubGlobal('fetch', fetcher);
  const onSend = vi.fn((prompt: string) => undefined);

  renderComposer(onSend, { conversationStarted: true });
  await flushMounts();

  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  fireEvent.click(await screen.findByTestId('git-branch-pull'));

  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  const prompt = onSend.mock.calls[0]?.[0] as string;
  expect(prompt).toContain('od project git pull project-1 --json');
  expect(prompt).not.toContain('--workspace');
  expect(prompt).toContain('error.details.runnerRefresh.runner.conflictedPaths');
  expect(prompt).toContain('GIT_RUNNER_CONFLICT');
  expect(prompt).toContain('GIT_RUNNER_REFRESH_FAILED');
  expect(prompt).toContain('GIT_RUNNER_WRITEBACK_INCOMPLETE');
  expect(prompt).toContain('GIT_RUNNER_NOT_READY');
  expect(prompt).toContain('error.details.activation.worktreeReady');
  expect(prompt).toContain('不要把选择题交给用户');
  expect(prompt).toContain('拉取不会向稀疏任务目录写入新的基础仓库文件');
});
