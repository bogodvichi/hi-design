// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { GitBranchPicker } from '../../src/components/GitBranchPicker';
import { TooltipLayer } from '../../src/components/TooltipLayer';
import { I18nProvider } from '../../src/i18n';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('GitBranchPicker', () => {
  it('closes the branch panel when focus moves into the preview iframe', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, options: [] })));
    render(
      <I18nProvider initial="zh-CN">
        <GitBranchPicker
          teamId={null}
          value={{ repositoryUrl: 'https://example.com/des/hui-assets.git', branch: 'main' }}
          onChange={vi.fn()}
        />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByTestId('git-branch-trigger'));
    expect(screen.getByTestId('git-branch-panel')).toBeVisible();
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    Object.defineProperty(document, 'activeElement', {
      configurable: true,
      get: () => iframe,
    });
    try {
      act(() => {
        window.dispatchEvent(new Event('blur'));
      });
    } finally {
      delete (document as unknown as { activeElement?: Element }).activeElement;
      iframe.remove();
    }
    expect(screen.queryByTestId('git-branch-panel')).toBeNull();
  });

  it.each([false, true])('shows both full names when either label overflows (readOnly=%s)', async readOnly => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, options: [] })));
    const value = { repositoryUrl: 'https://example.com/des/hui-assets.git', branch: 'feature/showcase' };
    render(
      <I18nProvider initial="zh-CN">
        <TooltipLayer />
        <GitBranchPicker teamId={null} value={value} readOnly={readOnly} onChange={vi.fn()} />
      </I18nProvider>,
    );
    const trigger = await screen.findByTestId('git-branch-trigger');
    for (const label of [screen.getByText('hui-assets'), screen.getByText(value.branch)]) {
      Object.defineProperty(label, 'scrollWidth', { configurable: true, value: 180 });
      fireEvent.pointerOver(label);
      expect(screen.getByRole('tooltip').textContent).toBe('hui-assets / feature/showcase');
      fireEvent.pointerOut(label);
      Object.defineProperty(label, 'scrollWidth', { configurable: true, value: 0 });
    }
    fireEvent.pointerOver(trigger);
    expect(trigger.getAttribute('data-tooltip')).toBe(readOnly ? null : '更改仓库分支');
  });

  it('shortens service names and filters by namespace, repository or branch', async () => {
    const repositoryUrl = 'git@iris.hikvision.com.cn:des/ui/assets.git';
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      ok: true,
      options: [
        { repositoryUrl, branch: 'main' },
        { repositoryUrl, branch: 'feature/demo' },
        { repositoryUrl: 'https://github.com/other/docs.git', branch: 'stable' },
      ],
    })));
    render(
      <I18nProvider initial="zh-CN">
        <TooltipLayer />
        <GitBranchPicker teamId={null} placement="up" value={{ repositoryUrl, branch: 'main' }} onChange={vi.fn()} />
      </I18nProvider>,
    );
    const trigger = screen.getByTestId('git-branch-trigger');
    expect(trigger.textContent).toContain('assets / main');
    fireEvent.click(trigger);
    expect(await screen.findByText('GitHub')).toBeTruthy();
    expect(screen.getByTestId('git-branch-panel').getAttribute('data-placement')).toBe('up');
    const namespace = screen.getByText('Iris').parentElement!;
    expect(namespace.closest('[title]')).toBeNull();
    fireEvent.pointerOver(namespace);
    expect(screen.queryByRole('tooltip')).toBeNull();
    Object.defineProperty(namespace, 'scrollWidth', { value: 210 });
    fireEvent.pointerOver(namespace);
    expect(screen.getByRole('tooltip').textContent).toBe(repositoryUrl);
    fireEvent.pointerOut(namespace);
    const branch = screen.getByText('feature/demo');
    expect(branch.closest('[title]')).toBeNull();
    fireEvent.pointerOver(branch);
    expect(screen.queryByRole('tooltip')).toBeNull();
    Object.defineProperty(branch, 'scrollWidth', { value: 210 });
    fireEvent.pointerOver(branch);
    expect(screen.getByRole('tooltip').textContent).toBe('feature/demo');
    fireEvent.pointerOut(branch);
    expect(screen.getByRole('button', { name: /docs/ })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getAllByTestId('git-branch-item')).toHaveLength(2);
    const search = screen.getByRole('searchbox');
    for (const value of ['DES', 'assets']) {
      fireEvent.change(search, { target: { value } });
      expect(screen.getAllByTestId('git-branch-item')).toHaveLength(2);
      expect(screen.queryByText('stable')).toBeNull();
    }
    fireEvent.change(search, { target: { value: 'demo' } });
    expect(screen.getByTestId('git-branch-item').textContent).toBe('feature/demo');
    fireEvent.change(search, { target: { value: 'missing' } });
    expect(screen.getByText('未找到匹配的仓库或分支')).toBeTruthy();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(search).toHaveValue('missing');
    fireEvent.click(screen.getByText('清空搜索'));
    expect(search).toHaveFocus();
    expect(screen.getAllByTestId('git-branch-item')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: /docs/ }));
    expect(screen.getByText('stable')).toBeTruthy();
    fireEvent.keyDown(search, { key: 'Escape' });
    fireEvent.click(trigger);
    expect(screen.getAllByTestId('git-branch-item')).toHaveLength(2);
  });

  it('starts collapsed without a selection and restores manual expansion after search', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, options: [
      { repositoryUrl: 'https://example.com/team/docs.git', branch: 'stable' },
      { repositoryUrl: 'https://example.com/team/app.git', branch: 'feature/search' },
    ] })));
    const onChange = vi.fn();
    render(
      <I18nProvider initial="zh-CN">
        <GitBranchPicker teamId={null} value={null} onChange={onChange} />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByTestId('git-branch-trigger'));
    const docs = await screen.findByRole('button', { name: /docs/ });
    expect(screen.queryByTestId('git-branch-item')).toBeNull();
    fireEvent.click(docs);
    expect(screen.getByTestId('git-branch-item').textContent).toBe('stable');
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'Search' } });
    expect(screen.getByText('feature/search')).toBeInTheDocument();
    expect(screen.getByTestId('git-branch-item').querySelector('mark')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '清空搜索' }));
    expect(screen.getByTestId('git-branch-item').textContent).toBe('stable');
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /docs/ }));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByTestId('git-branch-item'));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('can reload a failed repository list without showing an empty project', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ ok: true, options: [
        { repositoryUrl: 'https://example.com/team/app.git', branch: 'main' },
      ] })));
    render(
      <I18nProvider initial="zh-CN">
        <GitBranchPicker teamId={null} value={null} onChange={vi.fn()} />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByTestId('git-branch-trigger'));
    expect(await screen.findByRole('alert')).toHaveTextContent('仓库列表加载失败');
    expect(screen.queryByTestId('git-branch-configure')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect(await screen.findByText('main')).toBeTruthy();
  });

  it.each(['owner', 'member'] as const)('shows the empty project state for role %s without personal options', async role => {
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
          workspaceContext={{ role, workspaceId: 'team-1' } as WorkspaceCollabContext}
          onChange={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/api/hdw/api/team/team-1/git-refs',
      expect.anything(),
    ));
    fireEvent.click(await screen.findByTestId('git-branch-trigger'));
    expect(screen.getByTestId('git-branch-trigger')).toBeTruthy();
    expect(screen.getByTestId('git-branch-panel').getAttribute('data-placement')).toBe('down');
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.queryByRole('button', { name: '清除默认分支' })).toBeNull();
    expect(screen.queryByText('取消关联仓库')).toBeNull();
    expect(await screen.findByText(role === 'owner' ? '还没有可选仓库' : '项目还没有配置仓库')).toBeTruthy();
    expect(screen.queryByText('main')).toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain('/api/git/repository-options');
    if (role === 'owner') {
      expect(screen.getByTestId('git-branch-configure')).toHaveClass('primary');
      fireEvent.click(screen.getByRole('button', { name: '添加 Git 仓库' }));
      expect(screen.getByRole('dialog', { name: '添加 Git 仓库' })).toBeTruthy();
      expect(await screen.findByLabelText('仓库地址')).toHaveFocus();
      expect(screen.queryByTestId('git-repository-empty')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: '返回' }));
      expect(await screen.findByTestId('git-repository-empty')).toBeTruthy();
    } else {
      expect(screen.queryByTestId('git-branch-configure')).toBeNull();
      expect(screen.getByText('请联系项目所有者或管理员添加仓库。')).toBeTruthy();
    }
  });

  it.each(['清除默认分支', '取消关联仓库'])('clears the bound branch via %s without persisting it', async action => {
    const onChange = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [] });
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
          value={{
            repositoryUrl: 'https://example.com/team/repo.git',
            branch: 'release',
            gitRefId: '11d8be5b-88b3-4b41-9077-e294ccf3f1b2',
          }}
          teamId="team-1"
          isTeamProject
          onChange={onChange}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByText('release'));
    expect(await screen.findByText('项目还没有配置仓库')).toBeTruthy();
    expect(screen.queryByTestId('git-branch-item')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalledWith('/api/git/repository-options', expect.anything());
    expect(screen.getByRole('button', { name: '清除默认分支' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: action }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(null);
    expect(screen.queryByTestId('git-branch-panel')).toBeNull();
  });

  it('shows prompt actions for a locked active workspace without the more button', async () => {
    const repositoryUrl = 'git@example.com:team/isc/nevms/NEVMS.git';
    const onPull = vi.fn();
    const onOpenCommit = vi.fn();
    const onPush = vi.fn();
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
            repositoryUrl,
            branch: 'main',
            gitRefId: '11d8be5b-88b3-4b41-9077-e294ccf3f1b2',
          }}
          teamId="team-1"
          isTeamProject
          readOnly
          showGitActions
          onPull={onPull}
          onOpenCommit={onOpenCommit}
          onPush={onPush}
          onChange={onChange}
        />
      </I18nProvider>,
    );

    expect(screen.queryByTestId('git-branch-more')).toBeNull();
    expect(screen.queryByRole('button', { name: '清除默认分支' })).toBeNull();
    fireEvent.click(screen.getByTestId('git-branch-trigger'));

    const actionsPanel = screen.getByTestId('git-branch-actions-panel');
    expect(actionsPanel.firstElementChild?.textContent).toBe('NEVMS / main');
    expect(actionsPanel.firstElementChild?.hasAttribute('title')).toBe(false);
    expect(Array.from(actionsPanel.querySelectorAll('[role="menuitem"]')).map((item) => (
      item.getAttribute('data-testid')
    ))).toEqual([
      'git-branch-commit',
      'git-branch-pull',
      'git-branch-push',
    ]);
    expect(screen.getByTestId('git-branch-commit')).toBeTruthy();
    expect(screen.getByTestId('git-branch-pull')).toBeTruthy();
    expect(screen.getByTestId('git-branch-push')).toBeTruthy();
    expect(screen.queryByTestId('git-branch-start-service')).toBeNull();
    expect(screen.getByText('拉取更新 (pull)')).toBeTruthy();

    const hints = [
      ['git-branch-commit-hint', '基于 git-object-cache 和任务工作树刷新上下文并提交，不通过 runner 提交代码；最终状态确定后平台会及时把仓库和任务目录的最新状态同步到运行目录'],
      ['git-branch-pull-hint', '基于 git-object-cache 和任务工作树拉取并整合；冲突在任务目录解决，不通过 runner 提交代码，最终状态确定后平台会及时把仓库和任务目录的最新状态同步到运行目录'],
      ['git-branch-push-hint', '推送任务工作树中已提交的最终状态，不通过 runner 提交或推送代码；禁止 force，最终状态确定后平台会及时把仓库和任务目录的最新状态同步到运行目录'],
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
    fireEvent.click(screen.getByTestId('git-branch-pull'));
    expect(onPull).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('disables managed actions while a Git prompt is in flight', async () => {
    const branch = 'feature/long-branch-name-for-user-login';
    const fetchMock = vi.fn(async () => Response.json({
      code: 0,
      data: { git_refs: [] },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const renderPicker = (busy: boolean) => (
      <I18nProvider initial="zh-CN">
        <GitBranchPicker
          value={{
            repositoryUrl: 'https://example.com/team/repo.git',
            branch,
          }}
          teamId="team-1"
          isTeamProject
          readOnly
          showGitActions
          actionsBusy={busy}
          onChange={vi.fn()}
        />
      </I18nProvider>
    );

    const { rerender } = render(renderPicker(false));
    fireEvent.click(screen.getByTestId('git-branch-trigger'));
    rerender(renderPicker(true));
    const header = screen.getByTestId('git-branch-actions-panel').firstElementChild;
    expect(header?.textContent).toBe(`repo / ${branch}`);
    expect(header?.hasAttribute('title')).toBe(false);
    const prefix = header!.querySelector('strong > span')!;
    render(<TooltipLayer />);
    fireEvent.pointerOver(prefix);
    expect(screen.queryByRole('tooltip')).toBeNull();
    Object.defineProperty(prefix, 'scrollWidth', { value: 210 });
    fireEvent.pointerOver(prefix);
    expect(screen.getByRole('tooltip').textContent).toBe(branch);
    fireEvent.pointerOut(prefix);

    const actionIds = [
      'git-branch-commit',
      'git-branch-pull',
      'git-branch-push',
    ] as const;
    for (const testId of actionIds) {
      expect((screen.getByTestId(testId) as HTMLButtonElement).disabled).toBe(true);
    }

    rerender(renderPicker(false));
    for (const testId of actionIds) {
      expect((screen.getByTestId(testId) as HTMLButtonElement).disabled).toBe(false);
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
                git_url: 'git@EXAMPLE.com:team/repo.git',
                git_branch_name: 'release',
              },
              {
                id: 'ac6a51a4-c647-4736-b668-4f77625e2709',
                git_url: 'ssh://git@example.com:22/team/repo.git',
                git_branch_name: 'main',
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
      repositoryUrl: 'git@EXAMPLE.com:team/repo.git',
      branch: 'release',
      gitRefId: '8a637433-a2a7-4bbe-9602-ab25cb838967',
    }));
  });

  it("hides the previous project's repositories while the new project loads", async () => {
    let resolveTeamB!: (response: Response) => void;
    const teamBResponse = new Promise<Response>((resolve) => {
      resolveTeamB = resolve;
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [] });
      }
      if (url === '/api/hdw/api/team/team-a/git-refs') {
        return Response.json({
          code: 0,
          data: {
            git_refs: [{
              id: '17a848a4-025d-4399-a902-49149f6a9fa9',
              git_url: 'https://example.com/team/a.git',
              git_branch_name: 'team-a-main',
            }],
          },
        });
      }
      if (url === '/api/hdw/api/team/team-b/git-refs') {
        return teamBResponse;
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const renderPicker = (teamId: string) => (
      <I18nProvider initial="zh-CN">
        <GitBranchPicker
          value={null}
          teamId={teamId}
          isTeamProject
          onChange={vi.fn()}
        />
      </I18nProvider>
    );
    const { rerender } = render(renderPicker('team-a'));

    fireEvent.click(await screen.findByTestId('git-branch-trigger'));
    expect(await screen.findByText('team-a-main')).toBeTruthy();

    rerender(renderPicker('team-b'));

    expect(screen.queryByText('team-a-main')).toBeNull();
    expect(screen.getByText('仓库加载中')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/hdw/api/team/team-b/git-refs',
      expect.anything(),
    );

    await act(async () => {
      resolveTeamB(Response.json({
        code: 0,
        data: {
          git_refs: [{
            id: '03294b2d-a41e-4904-a213-86dfae533f20',
            git_url: 'https://example.com/team/b.git',
            git_branch_name: 'team-b-main',
          }],
        },
      }));
    });

    await waitFor(() => expect(screen.getByText('team-b-main')).toBeTruthy());
    expect(screen.queryByText('team-a-main')).toBeNull();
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
      .find((item) => item.textContent === 'dev');
    expect(selectedOption).toBeTruthy();
    if (selectedOption) fireEvent.click(selectedOption);

    expect(onChange).toHaveBeenCalledWith({
      repositoryUrl: 'https://example.com/team/repo.git',
      branch: 'dev',
      gitRefId: 'd2494142-5702-4a4f-9b78-c885bd03002c',
    });
  });
});
