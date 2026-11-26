// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitBranchPicker } from '../../src/components/GitBranchPicker';
import { I18nProvider } from '../../src/i18n';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('GitBranchPicker', () => {
  it('always shows the trigger and exposes shared options for a team project', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/git/repository-options') {
        return Response.json({
          ok: true,
          options: [
            {
              id: 'shared-1',
              repositoryUrl: 'https://example.com/me/shared-repo.git',
              branch: 'main',
            },
          ],
        });
      }
      if (url === '/api/hdw/api/team/team-1/git-refs') {
        return Response.json({ code: 0, data: { git_refs: [] } });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <GitBranchPicker
          value={null}
          teamId="team-1"
          isTeamProject
          onChange={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/git/repository-options',
      expect.anything(),
    ));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/hdw/api/team/team-1/git-refs',
      expect.anything(),
    ));
    fireEvent.click(await screen.findByTestId('git-branch-trigger'));
    expect(screen.getByTestId('git-branch-trigger')).toBeTruthy();
    expect(screen.getByTestId('git-branch-panel')).toBeTruthy();
    expect(await screen.findByText('main')).toBeTruthy();
    expect(screen.getByTestId('git-branch-configure')).toBeTruthy();
  });

  it('shows only managed actions for a locked active workspace', async () => {
    const onPull = vi.fn();
    const onOpenCommit = vi.fn();
    const onPush = vi.fn();
    const onOpenMergeRequest = vi.fn();
    const onChange = vi.fn();
    const fetchMock = vi.fn(async () => Response.json({
      code: 0,
      data: {
        git_refs: [],
      },
    }));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <GitBranchPicker
          value={{
            repositoryUrl: 'https://example.com/team/repo.git',
            branch: 'release',
            gitRefId: '11d8be5b-88b3-4b41-9077-e294ccf3f1b2',
          }}
          teamId="team-1"
          isTeamProject
          readOnly
          showGitActions
          onPull={onPull}
          onOpenCommit={onOpenCommit}
          onPush={onPush}
          onOpenMergeRequest={onOpenMergeRequest}
          onChange={onChange}
        />
      </I18nProvider>,
    );

    const trigger = await screen.findByTestId('git-branch-trigger');
    fireEvent.click(trigger);

    expect(screen.getByTestId('git-branch-panel')).toBeTruthy();
    expect(screen.queryByTestId('git-branch-item')).toBeNull();
    expect(screen.queryByTestId('git-branch-configure')).toBeNull();
    expect(screen.getByTestId('git-branch-pull')).toBeTruthy();
    expect(screen.getByTestId('git-branch-commit')).toBeTruthy();
    expect(screen.getByTestId('git-branch-push')).toBeTruthy();
    expect(screen.getByTestId('git-branch-merge-request')).toBeTruthy();
    expect(screen.getByText('拉取更新')).toBeTruthy();

    const hints = [
      ['git-branch-pull-hint', '仅拉取关联基线分支的最新代码作为上下文'],
      ['git-branch-commit-hint', '仅提交任务成果物，不推送也不创建 MR'],
      ['git-branch-push-hint', '仅推送已提交的任务分支，不创建 MR'],
      ['git-branch-merge-request-hint', '确保任务分支已推送后创建 MR'],
    ] as const;
    for (const [testId, hint] of hints) {
      const help = screen.getByTestId(testId);
      expect(help.classList.contains('od-tooltip')).toBe(true);
      expect(help.getAttribute('data-tooltip')).toBe(hint);
      expect(help.querySelector('svg')).toBeTruthy();
    }

    fireEvent.click(screen.getByTestId('git-branch-commit'));
    expect(onOpenCommit).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('git-branch-trigger'));
    fireEvent.click(screen.getByTestId('git-branch-push'));
    expect(onPush).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('git-branch-trigger'));
    fireEvent.click(screen.getByTestId('git-branch-merge-request'));
    expect(onOpenMergeRequest).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('git-branch-trigger'));
    fireEvent.click(screen.getByTestId('git-branch-pull'));
    expect(onPull).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows the pull spinner beside the selected branch while pulling', async () => {
    const onPull = vi.fn();
    const fetchMock = vi.fn(async () => Response.json({
      code: 0,
      data: { git_refs: [] },
    }));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <GitBranchPicker
          value={{
            repositoryUrl: 'https://example.com/team/repo.git',
            branch: 'main',
          }}
          teamId="team-1"
          isTeamProject
          readOnly
          showGitActions
          pullBusy
          onPull={onPull}
          onChange={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(await screen.findByTestId('git-branch-pull-loading')).toBeTruthy();
  });

  it('shows the push spinner beside the selected branch while pushing', async () => {
    const onPush = vi.fn();
    const fetchMock = vi.fn(async () => Response.json({
      code: 0,
      data: { git_refs: [] },
    }));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <GitBranchPicker
          value={{
            repositoryUrl: 'https://example.com/team/repo.git',
            branch: 'main',
          }}
          teamId="team-1"
          isTeamProject
          readOnly
          showGitActions
          pushBusy
          onPush={onPush}
          onChange={vi.fn()}
        />
      </I18nProvider>,
    );

    const spinner = await screen.findByTestId('git-branch-push-loading');
    expect(spinner.getAttribute('data-loading')).toBe('push');
  });

  it('disables every managed action while pull or push is running', async () => {
    const fetchMock = vi.fn(async () => Response.json({
      code: 0,
      data: { git_refs: [] },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const renderPicker = (busy: 'pull' | 'push') => (
      <I18nProvider initial="zh-CN">
        <GitBranchPicker
          value={{
            repositoryUrl: 'https://example.com/team/repo.git',
            branch: 'main',
          }}
          teamId="team-1"
          isTeamProject
          readOnly
          showGitActions
          pullBusy={busy === 'pull'}
          pushBusy={busy === 'push'}
          onChange={vi.fn()}
        />
      </I18nProvider>
    );

    const { rerender } = render(renderPicker('pull'));
    fireEvent.click(await screen.findByTestId('git-branch-trigger'));

    const actionIds = [
      'git-branch-pull',
      'git-branch-commit',
      'git-branch-push',
      'git-branch-merge-request',
    ] as const;
    for (const testId of actionIds) {
      expect((screen.getByTestId(testId) as HTMLButtonElement).disabled).toBe(true);
    }

    rerender(renderPicker('push'));
    for (const testId of actionIds) {
      expect((screen.getByTestId(testId) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it('groups branches from the same repository URL and reports the selected ref', async () => {
    const onChange = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [] });
      }
      if (url === '/api/hdw/api/team/team-1/git-refs') {
        return Response.json({
          code: 0,
          data: {
            git_refs: [
              {
                id: 'd2494142-5702-4a4f-9b78-c885bd03002c',
                git_url: 'https://example.com/team/repo.git',
                git_branch_name: 'main',
              },
              {
                id: '8a637433-a2a7-4bbe-9602-ab25cb838967',
                git_url: 'https://EXAMPLE.com/team/repo',
                git_branch_name: 'release',
              },
            ],
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <GitBranchPicker
          value={null}
          teamId="team-1"
          isTeamProject
          onChange={onChange}
        />
      </I18nProvider>,
    );

    const trigger = await screen.findByTestId('git-branch-trigger');
    fireEvent.click(trigger);

    expect(await screen.findByTestId('git-branch-panel')).toBeTruthy();
    await waitFor(() => expect(screen.getAllByTestId('git-branch-repo-group')).toHaveLength(1));
    expect(screen.getByText('main')).toBeTruthy();
    expect(screen.getByText('release')).toBeTruthy();

    fireEvent.click(screen.getByText('release'));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({
      repositoryUrl: 'https://example.com/team/repo.git',
      branch: 'release',
      gitRefId: '8a637433-a2a7-4bbe-9602-ab25cb838967',
    }));
  });

  it('allows reselecting the current branch and preserves its UUID ref id', async () => {
    const onChange = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [] });
      }
      if (url === '/api/hdw/api/team/team-1/git-refs') {
        return Response.json({
          code: 0,
          data: {
            git_refs: [
              {
                id: 'd2494142-5702-4a4f-9b78-c885bd03002c',
                git_url: 'https://example.com/team/repo.git',
                git_branch_name: 'dev',
              },
            ],
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <GitBranchPicker
          value={{
            repositoryUrl: 'https://example.com/team/repo.git',
            branch: 'dev',
            gitRefId: 'd2494142-5702-4a4f-9b78-c885bd03002c',
          }}
          teamId="team-1"
          isTeamProject
          onChange={onChange}
        />
      </I18nProvider>,
    );

    fireEvent.click(await screen.findByTestId('git-branch-trigger'));
    const selectedOption = (await screen.findAllByTestId('git-branch-item'))
      .find((item) => item.title === 'dev');
    expect(selectedOption).toBeTruthy();
    if (selectedOption) fireEvent.click(selectedOption);

    expect(onChange).toHaveBeenCalledWith({
      repositoryUrl: 'https://example.com/team/repo.git',
      branch: 'dev',
      gitRefId: 'd2494142-5702-4a4f-9b78-c885bd03002c',
    });
  });
});
