// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ProjectDefaultGitBranch, WorkspaceCollabContext } from '@open-design/contracts';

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

function renderComposer(options: {
  conversationStarted?: boolean;
  defaultGitBranch?: ProjectDefaultGitBranch | null;
  projectMetadataLoading?: boolean;
  streaming?: boolean;
  gitWorktreeInitializing?: boolean;
} = {}) {
  return render(composerElement(options));
}

function composerElement(options: {
  conversationStarted?: boolean;
  defaultGitBranch?: ProjectDefaultGitBranch | null;
  projectMetadataLoading?: boolean;
  streaming?: boolean;
  gitWorktreeInitializing?: boolean;
} = {}) {
  return (
    <I18nProvider initial="zh-CN">
      <ChatComposer
        projectId="project-1"
        projectFiles={[]}
        streaming={options.streaming ?? false}
        gitWorktreeInitializing={options.gitWorktreeInitializing ?? false}
        onEnsureProject={async () => 'project-1'}
        onSend={vi.fn()}
        onStop={vi.fn()}
        skills={[]}
        conversationStarted={options.conversationStarted}
        projectMetadataLoading={options.projectMetadataLoading}
        projectMetadata={{
          kind: 'prototype',
          defaultGitBranch: options.defaultGitBranch ?? null,
        }}
      />
    </I18nProvider>
  );
}

it.each(['project', 'personal', 'shared'] as const)('isolates %s conversation branches and configuration', async scope => {
  state.workspace = {
    workspaceId: 'team-1',
    workspaceType: scope === 'personal' ? 'personal' : 'team',
    isSharedSpace: scope === 'shared',
    role: 'owner',
  } as WorkspaceCollabContext;
  const project = '/api/hdw/api/team/team-1/git-refs';
  const personal = '/api/git/repository-options';
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === personal) return Response.json({ ok: true, options: [
      { id: 'one', repositoryUrl: 'https://example.com/me/repo.git', branch: 'mine' },
    ] });
    if (String(input) === project) return Response.json({ code: 0, data: { git_refs: [
      { id: 'd2494142-5702-4a4f-9b78-c885bd03002c', git_url: 'https://example.com/team/repo.git', git_branch_name: 'team-main' },
      { id: '8a637433-a2a7-4bbe-9602-ab25cb838967', git_url: 'git@example.com:team/repo.git', git_branch_name: 'team-main' },
    ] } });
    throw new Error('Unexpected request');
  });
  vi.stubGlobal('fetch', fetchMock);
  renderComposer({ conversationStarted: false });
  await flushMounts();
  const expected = scope === 'project' ? 'team-main' : 'mine';
  fireEvent.click(screen.getByTestId('git-branch-trigger'));
  expect((await screen.findByTestId('git-branch-item')).textContent).toBe(expected);
  fireEvent.click(screen.getByTestId('git-branch-configure'));
  expect(await screen.findByLabelText('仓库地址')).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  expect(await screen.findByText(expected)).toBeTruthy();
  expect(screen.queryByRole('tablist')).toBeNull();
  expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain(scope === 'project' ? personal : project);
});

it('hides the branch picker after the conversation starts without a branch', async () => {
  renderComposer({ conversationStarted: true });
  await flushMounts();

  expect(screen.queryByTestId('git-branch-picker')).toBeNull();
});

it('keeps a read-only picker mounted until project metadata resolves', async () => {
  const view = render(composerElement({
    conversationStarted: true,
    projectMetadataLoading: true,
  }));
  await flushMounts();

  const pendingTrigger = screen.getByTestId('git-branch-trigger');
  expect(pendingTrigger.textContent).toContain('选择仓库分支');
  fireEvent.click(pendingTrigger);
  expect(screen.queryByTestId('git-branch-panel')).toBeNull();

  view.rerender(composerElement({
    conversationStarted: true,
    projectMetadataLoading: false,
    defaultGitBranch: {
      repositoryUrl: 'https://example.com/team/repo.git',
      branch: 'main',
      worktreeState: 'active',
    },
  }));
  await flushMounts();

  const trigger = screen.getByTestId('git-branch-trigger');
  expect(trigger.textContent).toContain('main');
  fireEvent.click(trigger);
  expect(screen.getByTestId('git-branch-actions-panel')).toBeTruthy();
});

it('keeps the branch picker available before the conversation starts', async () => {
  renderComposer({ conversationStarted: false });
  await flushMounts();

  expect(screen.getByTestId('git-branch-picker')).toBeTruthy();
  expect(screen.getByTestId('git-branch-trigger').textContent)
    .toContain('选择仓库分支');
});

it('keeps a bound branch picker visible and opens only the Git actions layer', async () => {
  renderComposer({
    conversationStarted: true,
    defaultGitBranch: {
      repositoryUrl: 'https://example.com/team/repo.git',
      branch: 'main',
      worktreeState: 'active',
    },
  });
  await flushMounts();

  const trigger = screen.getByTestId('git-branch-trigger');
  expect(trigger.textContent).toContain('main');
  fireEvent.click(trigger);
  expect(screen.queryByTestId('git-branch-panel')).toBeNull();
  expect(screen.getByTestId('git-branch-actions-panel')).toBeTruthy();
  expect(screen.getByTestId('git-branch-commit')).toBeTruthy();
  expect(screen.getByTestId('git-branch-pull')).toBeTruthy();
  expect(screen.getByTestId('git-branch-push')).toBeTruthy();
});

it('shows Git action loading only while a worktree is initializing', async () => {
  const branch = {
    repositoryUrl: 'https://example.com/team/repo.git',
    branch: 'main',
    worktreeState: 'active',
  } satisfies ProjectDefaultGitBranch;
  const renderWithOptions = (gitWorktreeInitializing: boolean) => (
    <I18nProvider initial="zh-CN">
      <ChatComposer
        projectId="project-1"
        projectFiles={[]}
        streaming
        gitWorktreeInitializing={gitWorktreeInitializing}
        onEnsureProject={async () => 'project-1'}
        onSend={vi.fn()}
        onStop={vi.fn()}
        skills={[]}
        conversationStarted
        projectMetadata={{
          kind: 'prototype',
          defaultGitBranch: branch,
        }}
      />
    </I18nProvider>
  );

  const { rerender } = render(renderWithOptions(false));
  await flushMounts();
  expect(screen.queryByTestId('git-branch-actions-loading')).toBeNull();

  rerender(renderWithOptions(true));
  expect(screen.getByTestId('git-branch-actions-loading')).toBeTruthy();

  rerender(renderWithOptions(false));
  expect(screen.queryByTestId('git-branch-actions-loading')).toBeNull();
});
