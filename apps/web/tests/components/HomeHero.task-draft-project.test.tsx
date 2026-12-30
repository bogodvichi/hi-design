// @vitest-environment jsdom

import type { WorkspaceDirectoryItem } from '@open-design/contracts';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { workspaceContextFromDirectoryItem } from '../../src/collab/useWorkspaceContext';
import { HomeHero } from '../../src/components/HomeHero';
import { I18nProvider } from '../../src/i18n';

const HOME_FOLDER_CONTEXT_KEY = 'od:home-folder-context';

const TEAM_WORKSPACES: WorkspaceDirectoryItem[] = [
  {
    workspaceId: 'team-a',
    workspaceName: 'Team A',
    workspaceType: 'team',
    workspaceMemberId: 'member-a',
    role: 'owner',
    memberStatus: 'active',
    lifecycleState: 'active',
  },
  {
    workspaceId: 'team-b',
    workspaceName: 'Team B',
    workspaceType: 'team',
    workspaceMemberId: 'member-b',
    role: 'owner',
    memberStatus: 'active',
    lifecycleState: 'active',
  },
];

const taskDraftProps = {
  taskDraft: true,
  prompt: '',
  onPromptChange: () => undefined,
  onSubmit: () => undefined,
  activePluginTitle: null,
  activeChipId: null,
  onClearActivePlugin: () => undefined,
  pluginOptions: [],
  pluginsLoading: false,
  pendingPluginId: null,
  pendingChipId: null,
  onPickPlugin: () => undefined,
  onPickChip: () => undefined,
  contextItemCount: 0,
  error: null,
  taskDraftWorkspaceId: 'team-a',
  defaultSelectedProject: { workspaceId: 'team-a', workspaceName: 'Team A' },
  teamWorkspaceItems: TEAM_WORKSPACES,
} satisfies React.ComponentProps<typeof HomeHero>;

function gitRefsResponse(id: string, repository: string, branch: string): Response {
  return Response.json({
    code: 0,
    data: {
      git_refs: [{
        id,
        git_url: repository,
        git_branch_name: branch,
      }],
    },
  });
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('rotates and submits the selected IRDMS project, clearing its name on project change', async () => {
  localStorage.setItem('open-design:visual-stability', '1');
  const onSubmitScenario = vi.fn();
  const team = { ...TEAM_WORKSPACES[0]!, workspaceName: 'huiV2.6.1', workspaceKind: 'irdms' as const };
  render(
    <I18nProvider initial="zh-CN">
      <HomeHero {...taskDraftProps} teamWorkspaceItems={[team, TEAM_WORKSPACES[1]!]} onSubmitScenario={onSubmitScenario} />
    </I18nProvider>,
  );
  const carousel = screen.getByTestId('home-hero-carousel');
  expect(carousel).toHaveTextContent('帮我分析【huiV2.6.1】的迭代需求');
  fireEvent.click(screen.getByTestId('home-hero-submit'));
  expect(onSubmitScenario).toHaveBeenCalledWith(expect.objectContaining({ text: carousel.textContent }));
  localStorage.setItem(HOME_FOLDER_CONTEXT_KEY, JSON.stringify({ workspaceId: 'team-b', workspaceName: 'Team B' }));
  fireEvent(window, new Event('od:folder-context-changed'));
  expect(carousel).toHaveTextContent('视频巡检');
  fireEvent.click(screen.getByTestId('home-hero-submit'));
  expect(onSubmitScenario).toHaveBeenLastCalledWith(expect.objectContaining({ text: carousel.textContent }));
});

describe('HomeHero Git repository scope', () => {
  it.each([true, false])('isolates home branches and configuration with project selected = %s', async (selected) => {
    const personal = '/api/git/repository-options';
    const project = '/api/hdw/api/team/team-a/git-refs';
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === personal) {
        return Response.json({ ok: true, options: [
          { id: 'personal', repositoryUrl: 'https://example.com/me/repo.git', branch: 'personal-main' },
        ] });
      }
      if (String(input) === project) {
        return gitRefsResponse('cc12433b-cbcf-4617-b4c0-fd11484eff7e', 'https://example.com/team/a.git', 'team-main');
      }
      throw new Error(`Unexpected request: ${input}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    if (selected) {
      localStorage.setItem(HOME_FOLDER_CONTEXT_KEY, JSON.stringify(taskDraftProps.defaultSelectedProject));
    }
    render(
      <I18nProvider initial="zh-CN">
        <HomeHero
          {...taskDraftProps}
          taskDraft={false}
          taskDraftWorkspaceId={null}
          defaultSelectedProject={null}
          workspaceContext={workspaceContextFromDirectoryItem(TEAM_WORKSPACES[0]!)}
          onChangeDefaultGitBranch={vi.fn()}
        />
      </I18nProvider>,
    );
    const expected = selected ? 'team-main' : 'personal-main';
    const excluded = selected ? 'personal-main' : 'team-main';
    fireEvent.click(screen.getByTestId('git-branch-trigger'));
    expect(await screen.findByText(expected)).toBeTruthy();
    expect(screen.queryByText(excluded)).toBeNull();
    fireEvent.click(screen.getByTestId('git-branch-configure'));
    expect(await screen.findByLabelText('仓库地址')).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Git 仓库配置' }));
    expect(dialog.queryByRole('tablist')).toBeNull();
    expect(await dialog.findByText(expected)).toBeTruthy();
    expect(dialog.queryByText(excluded)).toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain(selected ? personal : project);
  });

  it('loads Git repositories for the explicitly selected project and keeps a cleared selection cleared', async () => {
    let resolveTeamB!: (response: Response) => void;
    const teamBResponse = new Promise<Response>((resolve) => {
      resolveTeamB = resolve;
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [
          { id: 'personal', repositoryUrl: 'https://example.com/me/repo.git', branch: 'personal-main' },
        ] });
      }
      if (url === '/api/hdw/api/team/team-a/git-refs') {
        return gitRefsResponse(
          'cc12433b-cbcf-4617-b4c0-fd11484eff7e',
          'https://example.com/team/a.git',
          'team-a-main',
        );
      }
      if (url === '/api/hdw/api/team/team-b/git-refs') {
        return teamBResponse;
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const onChangeDefaultGitBranch = vi.fn();
    const props = { ...taskDraftProps, onChangeDefaultGitBranch };
    const { rerender } = render(
      <I18nProvider initial="zh-CN">
        <HomeHero {...props} />
      </I18nProvider>,
    );

    fireEvent.click(await screen.findByTestId('git-branch-trigger'));
    expect(await screen.findByText('team-a-main')).toBeTruthy();
    expect(screen.queryByText('personal-main')).toBeNull();

    await act(async () => {
      localStorage.setItem(HOME_FOLDER_CONTEXT_KEY, JSON.stringify({
        workspaceId: 'team-b',
        workspaceName: 'Team B',
      }));
      window.dispatchEvent(new Event('od:folder-context-changed'));
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/hdw/api/team/team-b/git-refs',
      expect.anything(),
    );
    expect(screen.queryByText('team-a-main')).toBeNull();
    expect(screen.getByText('仓库加载中')).toBeTruthy();
    expect(onChangeDefaultGitBranch).toHaveBeenCalledTimes(1);
    expect(onChangeDefaultGitBranch).toHaveBeenLastCalledWith(null);

    await act(async () => {
      resolveTeamB(gitRefsResponse(
        '81d1720d-4a76-466f-bb3a-19fa36b1eb21',
        'https://example.com/team/b.git',
        'team-b-main',
      ));
    });
    await waitFor(() => expect(screen.getByText('team-b-main')).toBeTruthy());

    await act(async () => {
      localStorage.setItem(HOME_FOLDER_CONTEXT_KEY, JSON.stringify({
        workspaceId: 'team-b',
        workspaceName: 'Team B',
        folderId: 'folder-b',
        folderPath: 'Team B / Folder B',
      }));
      window.dispatchEvent(new Event('od:folder-context-changed'));
    });

    expect(onChangeDefaultGitBranch).toHaveBeenCalledTimes(1);
    expect(screen.getByText('team-b-main')).toBeTruthy();

    await act(async () => {
      localStorage.removeItem(HOME_FOLDER_CONTEXT_KEY);
      window.dispatchEvent(new Event('od:folder-context-changed'));
    });

    expect(screen.queryByText('team-b-main')).toBeNull();
    expect(await screen.findByText('personal-main')).toBeTruthy();
    expect(onChangeDefaultGitBranch).toHaveBeenCalledTimes(2);
    expect(onChangeDefaultGitBranch).toHaveBeenLastCalledWith(null);

    rerender(
      <I18nProvider initial="zh-CN">
        <HomeHero
          {...props}
          defaultSelectedProject={{
            workspaceId: 'team-a',
            workspaceName: 'Team A refreshed',
          }}
        />
      </I18nProvider>,
    );

    expect(screen.queryByText('team-a-main')).toBeNull();
    expect(screen.queryByText('team-b-main')).toBeNull();
    expect(onChangeDefaultGitBranch).toHaveBeenCalledTimes(2);
  });

  it.each([
    'https://iris.hikvision.com.cn/huidesign/platform/private-hik-designs-skills.git',
    'git@iris.hikvision.com.cn:huidesign/platform/private-hik-designs-skills.git',
  ])('loads branches and saves %s only for the selected project', async (newRepository) => {
    const teamAGitRefs = '/api/hdw/api/team/team-a/git-refs';
    const teamBGitRefs = '/api/hdw/api/team/team-b/git-refs';
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/git/repository-options' && !init?.method) {
        return Response.json({ ok: true, options: [] });
      }
      if (url === teamAGitRefs && !init?.method) {
        return gitRefsResponse(
          'cc12433b-cbcf-4617-b4c0-fd11484eff7e',
          'https://example.com/team/a.git',
          'team-a-main',
        );
      }
      if (url === teamBGitRefs && !init?.method) {
        return Response.json({ code: 0, data: { git_refs: [] } });
      }
      if (url === `${teamBGitRefs}/check?git_url=${encodeURIComponent(newRepository)}&git_branch_name=dev`) {
        return Response.json({ code: 0, data: { available: true } });
      }
      if (url === `/api/git/remote-branches?url=${encodeURIComponent(newRepository)}`) {
        return Response.json({ ok: true, branches: ['dev'] });
      }
      if (url === teamBGitRefs && init?.method === 'POST') {
        return Response.json({ code: 0, data: { git_ref: {
          id: '81d1720d-4a76-466f-bb3a-19fa36b1eb21',
          git_url: newRepository,
          git_branch_name: 'dev',
        } } });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(
      <I18nProvider initial="zh-CN">
        <HomeHero {...taskDraftProps} onChangeDefaultGitBranch={vi.fn()} />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByTestId('git-branch-trigger'));
    fireEvent.click(await screen.findByTestId('git-branch-configure'));
    expect(await screen.findByLabelText('仓库地址')).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    let dialog = within(screen.getByRole('dialog', { name: 'Git 仓库配置' }));
    expect(dialog.queryByRole('tablist')).toBeNull();
    expect(dialog.getByText('Team A')).toBeTruthy();
    expect(await dialog.findByText('team-a-main')).toBeTruthy();

    await act(async () => {
      localStorage.setItem(HOME_FOLDER_CONTEXT_KEY, JSON.stringify({
        workspaceId: 'team-b',
        workspaceName: 'Team B',
      }));
      window.dispatchEvent(new Event('od:folder-context-changed'));
    });

    dialog = within(screen.getByRole('dialog', { name: '添加 Git 仓库' }));
    const address = await dialog.findByLabelText('仓库地址');
    expect(dialog.queryByText('team-a-main')).toBeNull();
    vi.useFakeTimers();
    expect(address.getAttribute('placeholder')).toContain('SSH 或 HTTPS');
    fireEvent.change(address, { target: { value: newRepository } });
    await act(() => vi.advanceTimersByTimeAsync(300));
    await act(async () => {
      fireEvent.click(dialog.getByRole('checkbox', { name: 'dev' }));
    });
    await act(async () => {
      fireEvent.click(dialog.getByRole('button', { name: '添加分支' }));
    });

    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toEqual([
      [teamBGitRefs, expect.objectContaining({ body: JSON.stringify({
        workspace_id: 'team-b',
        operator_member_id: 'member-b',
        git_url: newRepository,
        git_branch_name: 'dev',
      }) })],
    ]);
    expect(dialog.getByText('Team B')).toBeTruthy();
    expect(dialog.getByText('private-hik-designs-skills').getAttribute('data-tooltip')).toBe(newRepository);
  });
});
