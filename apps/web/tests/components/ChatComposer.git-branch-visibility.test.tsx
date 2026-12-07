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
  streaming?: boolean;
  gitWorktreeInitializing?: boolean;
} = {}) {
  return render(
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
        projectMetadata={{
          kind: 'prototype',
          defaultGitBranch: options.defaultGitBranch ?? null,
        }}
      />
    </I18nProvider>,
  );
}

it('hides the branch picker after the conversation starts without a branch', async () => {
  renderComposer({ conversationStarted: true });
  await flushMounts();

  expect(screen.queryByTestId('git-branch-picker')).toBeNull();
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
