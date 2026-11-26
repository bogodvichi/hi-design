// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectGitMergeRequestReadinessResponse } from '@open-design/contracts';

import { GitMergeRequestDialog } from '../../src/components/GitMergeRequestDialog';
import { ProjectGitOperationError } from '../../src/state/project-git';
import { I18nProvider } from '../../src/i18n';

const mergeRequestResult = {
  projectId: 'project-git',
  branch: 'feature/hd_project-git',
  selectedBranch: 'main',
  commit: 'abc123',
  changedFiles: 1,
  pushed: true,
  mergeRequestCreated: true,
  mergeRequestUrl: 'https://example.com/mrs/1',
};

const readyReadiness: ProjectGitMergeRequestReadinessResponse = {
  projectId: 'project-git',
  branch: 'feature/hd_project-git',
  selectedBranch: 'main',
  targetCommit: 'abc123',
  state: 'ready',
  hasUncommittedChanges: false,
  committedMessage: 'Add task outputs',
  aheadCommitCount: 1,
};

const alreadyMergedReadiness: ProjectGitMergeRequestReadinessResponse = {
  ...readyReadiness,
  state: 'already-merged',
  committedMessage: null,
  aheadCommitCount: 0,
};

function renderDialog(overrides: {
  readiness?: ProjectGitMergeRequestReadinessResponse;
  checking?: 'fetching' | 'checking';
  onGenerateDraft?: () => Promise<string>;
  onSubmit?: () => Promise<typeof mergeRequestResult>;
  onClose?: () => void;
  onSubmitted?: () => void;
} = {}) {
  return render(
    <I18nProvider initial="zh-CN">
      <GitMergeRequestDialog
        projectId="project-git"
        repositoryUrl="https://example.com/team/repo.git"
        sourceBranch="feature/hd_project-git"
        targetBranch="main"
        readiness={overrides.readiness ?? readyReadiness}
        checking={overrides.checking}
        onClose={overrides.onClose ?? vi.fn()}
        onSubmit={overrides.onSubmit ?? vi.fn(async () => mergeRequestResult)}
        onGenerateDraft={overrides.onGenerateDraft ?? vi.fn(async () => 'Add task outputs')}
        onSubmitted={overrides.onSubmitted ?? vi.fn()}
      />
    </I18nProvider>,
  );
}

afterEach(() => {
  cleanup();
});

describe('GitMergeRequestDialog', () => {
  it('maps an empty AI context to the no-output-changes message', async () => {
    renderDialog({
      onGenerateDraft: vi.fn(async () => {
        throw new ProjectGitOperationError('empty context', 400, 'EMPTY_CONTEXT');
      }),
    });

    fireEvent.click(await screen.findByRole('button', { name: 'AI 生成' }));
    expect(await screen.findByRole('alert'))
      .toHaveTextContent('没有新的任务成果物变更。');
  });

  it('disables submission while a task has no outputs', () => {
    renderDialog({ readiness: alreadyMergedReadiness });

    expect(screen.getByLabelText('MR 描述')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'AI 生成' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: '创建合并请求' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('没有新的任务成果物变更。')).toBeTruthy();
  });

  it('reports remote and local checking stages through a dialog overlay', () => {
    const view = renderDialog({ checking: 'fetching', readiness: alreadyMergedReadiness });
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('正在拉取远程更新');
    expect(screen.getByLabelText('MR 描述').hasAttribute('disabled')).toBe(true);

    view.rerender(
      <I18nProvider initial="zh-CN">
        <GitMergeRequestDialog
          projectId="project-git"
          repositoryUrl="https://example.com/team/repo.git"
          sourceBranch="feature/hd_project-git"
          targetBranch="main"
          readiness={readyReadiness}
          checking="checking"
          onClose={vi.fn()}
          onSubmit={vi.fn(async () => mergeRequestResult)}
          onGenerateDraft={vi.fn(async () => 'Add task outputs')}
          onSubmitted={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('正在检查本地可合并更新');
  });

  it('requires a commit message and submits trimmed output', async () => {
    const onSubmit = vi.fn(async () => mergeRequestResult);
    const onSubmitted = vi.fn();
    const onClose = vi.fn();
    renderDialog({ onSubmit, onSubmitted, onClose });

    const textarea = await screen.findByDisplayValue('Add task outputs') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '' } });
    expect(screen.getByRole('button', { name: '创建合并请求' }).hasAttribute('disabled')).toBe(true);

    fireEvent.change(textarea, { target: { value: '  Updated MR description  ' } });
    fireEvent.click(screen.getByRole('button', { name: '创建合并请求' }));

    await waitFor(() => expect(onSubmitted).toHaveBeenCalledWith(mergeRequestResult));
    expect(onSubmit).toHaveBeenCalledWith('Updated MR description');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
