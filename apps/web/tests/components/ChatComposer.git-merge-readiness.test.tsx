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
            worktreeState: options.worktreeState ?? 'active',
          },
        }}
      />
    </I18nProvider>,
  );
}

it('initializes the Git workspace before it exists', async () => {
  setWorkspace();
  let resolvePull: (response: Response) => void = () => undefined;
  const pullResponse = new Promise<Response>((resolve) => {
    resolvePull = resolve;
  });
  const fetcher = vi.fn((
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => (
    String(input).endsWith('/api/projects/project-1/git/pull') && init?.method === 'POST'
      ? pullResponse
      : Promise.resolve(Response.json({}))
  ));
  vi.stubGlobal('fetch', fetcher);
  const onSend = vi.fn((prompt: string) => undefined);

  renderComposer(onSend, {
    conversationStarted: true,
    worktreeState: 'pending',
  });
  await flushMounts();

  fireEvent.click(screen.getByTestId('git-branch-more'));
  fireEvent.click(await screen.findByTestId('git-branch-pull-branch'));

  await waitFor(() => expect(screen.getByTestId('chat-composer-input').getAttribute('aria-placeholder'))
    .toBe('正在拉取分支…'));
  const editorWrapper = screen.getByTestId('chat-composer-input').closest('.composer-input-editor');
  expect(editorWrapper?.classList.contains('composer-input--busy'))
    .toBe(true);
  expect(document.querySelector('.composer-input-placeholder.composer-input-busy')?.textContent)
    .toBe('正在拉取分支…');
  await waitFor(() => expect(fetcher.mock.calls.some(([input, init]) => (
    String(input).endsWith('/api/projects/project-1/git/pull') && init?.method === 'POST'
  ))).toBe(true));
  expect(onSend).not.toHaveBeenCalled();

  resolvePull(Response.json({}));
  await waitFor(() => expect(editorWrapper?.classList.contains('composer-input--busy'))
    .toBe(false));
});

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
  const onSend = vi.fn((prompt: string) => undefined);

  renderComposer(onSend);
  await flushMounts();

  expect(screen.queryByTestId('git-branch-more')).toBeNull();
  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  fireEvent.click(await screen.findByTestId('git-branch-pull'));
  await waitFor(() => expect(onSend).toHaveBeenCalledWith(
    expect.stringContaining('git fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main'),
    [],
    [],
    undefined,
  ));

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
  expect(onSend.mock.calls[1]?.[0]).toContain('使用以下提交描述');
  expect(onSend.mock.calls[1]?.[0]).toContain('Update the task outputs');

  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  fireEvent.click(screen.getByTestId('git-branch-push'));
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(3));
  expect(onSend.mock.calls[2]?.[0]).toContain('git push origin HEAD:refs/heads/main');

  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  fireEvent.click(await screen.findByTestId('git-branch-start-service'));
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(4));
  expect(onSend.mock.calls[3]?.[0]).toContain('runners/project-1');
  expect(onSend.mock.calls[3]?.[0]).toContain('保持与 daemon/web 的端口和进程隔离');
});

it('asks the agent to derive an empty commit description from the linked-branch changes', async () => {
  setWorkspace();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  const onSend = vi.fn();

  renderComposer(onSend);
  await flushMounts();

  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  expect(screen.queryByTestId('git-branch-merge-request')).toBeNull();
  fireEvent.click(await screen.findByTestId('git-branch-commit'));
  fireEvent.click(await screen.findByRole('button', { name: '提交更改' }));

  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  expect(onSend.mock.calls[0]?.[0]).toContain('提交描述由你根据变更内容生成');
  expect(onSend.mock.calls[0]?.[0]).toContain('refs/remotes/origin/main');
});
