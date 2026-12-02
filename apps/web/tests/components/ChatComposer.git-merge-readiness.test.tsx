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
  expect(editorWrapper?.classList.contains('composer-input--readonly'))
    .toBe(true);
  expect(editorWrapper?.classList.contains('composer-input--busy'))
    .toBe(false);
  expect(document.querySelector('.composer-input-busy')).toBeNull();
  expect(document.querySelector('.composer-input-placeholder')?.textContent)
    .toBe('正在拉取分支…');
  await waitFor(() => expect(fetcher.mock.calls.some(([input, init]) => (
    String(input).endsWith('/api/projects/project-1/git/pull') && init?.method === 'POST'
  ))).toBe(true));
  expect(onSend).not.toHaveBeenCalled();

  resolvePull(Response.json({}));
  await waitFor(() => expect(screen.getByTestId('chat-composer-input').getAttribute('aria-placeholder'))
    .not.toBe('正在拉取分支…'));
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

  expect(screen.getByTestId('git-branch-more')).toBeTruthy();
  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  fireEvent.click(await screen.findByTestId('git-branch-pull'));
  await waitFor(() => expect(onSend).toHaveBeenCalledWith(
    '请在当前任务工作区执行，不要切换分支：\n'
      + 'od project git pull project-1 --workspace workspace-1 --workspace-member member-1 --json\n'
      + '失败尝试解决；可按需运行其他 Git 命令，但不得违反上述限制。',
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
  expect(onSend.mock.calls[1]?.[0]).toBe(
    '请在当前任务工作区执行，不要切换分支或推送：\n'
      + 'od project git commit project-1 --workspace workspace-1 --workspace-member member-1 --all --message "Update the task outputs" --refresh-context --json\n'
      + '失败尝试解决；可按需运行其他 Git 命令，但不得违反上述限制。',
  );

  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  fireEvent.click(screen.getByTestId('git-branch-push'));
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(3));
  expect(onSend.mock.calls[2]?.[0]).toBe(
    '请在当前任务工作区执行，禁止 force：\n'
      + 'od project git pull project-1 --workspace workspace-1 --workspace-member member-1 --json\n'
      + 'od project git push project-1 --workspace workspace-1 --workspace-member member-1 --json\n'
      + 'od project git pull project-1 --workspace workspace-1 --workspace-member member-1 --json\n'
      + '失败尝试解决；可按需运行其他 Git 命令，但不得违反上述限制。',
  );

  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  fireEvent.click(await screen.findByTestId('git-branch-start-service'));
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(4));
  expect(onSend.mock.calls[3]?.[0]).toContain('runners/project-1');
  expect(onSend.mock.calls[3]?.[0]).toContain('保持与 daemon/web 的端口和进程隔离');
});

it('opens Git actions from the branch trigger for legacy workspace metadata', async () => {
  setWorkspace();
  const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({}));
  vi.stubGlobal('fetch', fetcher);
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

  renderComposer(onSend);
  await flushMounts();

  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  fireEvent.click(await screen.findByTestId('git-branch-commit'));
  fireEvent.click(screen.getByRole('button', { name: '提交更改' }));

  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  const prompt = onSend.mock.calls[0]?.[0] as string;
  expect(prompt).toContain(
    'od project git commit project-1 --workspace workspace-1 --workspace-member member-1 --all --refresh-context --json',
  );
  expect(prompt).not.toContain('--message');
  expect(prompt).not.toContain('{projectId}');
});

it('omits workspace flags when no workspace context is available', async () => {
  const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({}));
  vi.stubGlobal('fetch', fetcher);
  const onSend = vi.fn((prompt: string) => undefined);

  renderComposer(onSend);
  await flushMounts();

  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  fireEvent.click(await screen.findByTestId('git-branch-pull'));

  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  expect(onSend.mock.calls[0]?.[0]).toBe(
    '请在当前任务工作区执行，不要切换分支：\n'
      + 'od project git pull project-1 --json\n'
      + '失败尝试解决；可按需运行其他 Git 命令，但不得违反上述限制。',
  );
});
