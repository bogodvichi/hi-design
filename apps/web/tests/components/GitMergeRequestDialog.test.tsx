// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GitMergeRequestDialog } from '../../src/components/GitMergeRequestDialog';
import { I18nProvider } from '../../src/i18n';

function renderDialog(overrides: {
  description?: string;
  onSubmit?: (input: { description: string }) => boolean | void;
  onClose?: () => void;
} = {}) {
  return render(
    <I18nProvider initial="zh-CN">
      <GitMergeRequestDialog
        projectId="project-git"
        repositoryUrl="https://example.com/team/repo.git"
        sourceBranch="feature/hd_project-git"
        targetBranch="main"
        onClose={overrides.onClose ?? vi.fn()}
        onSubmit={overrides.onSubmit ?? vi.fn()}
      />
    </I18nProvider>,
  );
}

afterEach(() => {
  cleanup();
});

describe('GitMergeRequestDialog', () => {
  it('submits an empty description for AI-generated MR text', async () => {
    const onSubmit = vi.fn();
    const onClose = vi.fn();
    renderDialog({ onSubmit, onClose });

    const description = await screen.findByLabelText('MR 描述');
    expect(description.getAttribute('placeholder')).toBe('不填则由 AI 自动生成');
    expect(screen.queryByRole('button', { name: 'AI 生成' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '创建合并请求' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ description: '' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('trims the explicit MR description before submitting the prompt', async () => {
    const onSubmit = vi.fn();
    const onClose = vi.fn();
    renderDialog({ onSubmit, onClose });

    fireEvent.change(await screen.findByLabelText('MR 描述'), {
      target: { value: '  Update the task outputs  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: '创建合并请求' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({
      description: 'Update the task outputs',
    }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('stays open when the composer cannot start a new turn', async () => {
    const onSubmit = vi.fn(() => false);
    const onClose = vi.fn();
    renderDialog({ onSubmit, onClose });

    fireEvent.click(await screen.findByRole('button', { name: '创建合并请求' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '创建合并请求' }).hasAttribute('disabled')).toBe(false);
  });
});
