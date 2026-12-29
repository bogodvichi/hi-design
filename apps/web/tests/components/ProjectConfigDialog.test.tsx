// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceCollabContext } from '@open-design/contracts';

const openIrdmsProjectMock = vi.hoisted(() => vi.fn(async () => true));
const copyToClipboardMock = vi.hoisted(() => vi.fn(async (_text: string) => true));
const notifyToastMock = vi.hoisted(() => vi.fn());
vi.mock('../../src/components/irdmsLaunch', () => ({
  openIrdmsProject: openIrdmsProjectMock,
}));
vi.mock('../../src/lib/copy-to-clipboard', () => ({
  copyToClipboard: copyToClipboardMock,
}));
vi.mock('../../src/components/toast-context', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/components/toast-context')>(),
  notifyToast: notifyToastMock,
}));

import { ProjectConfigDialog } from '../../src/components/ProjectConfigDialog';
import { I18nProvider } from '../../src/i18n';

const workspaceContext = {
  workspaceId: 'team-1',
  workspaceType: 'team',
  workspaceMemberId: 'member-1',
  role: 'owner',
  memberStatus: 'active',
  lifecycleState: 'active',
  workspaceKind: 'normal',
} as WorkspaceCollabContext;

function projectConfigElement(overrides: Partial<Parameters<typeof ProjectConfigDialog>[0]> = {}) {
  return (
    <I18nProvider initial="zh-CN">
      <ProjectConfigDialog
        onClose={vi.fn()}
        teamId="team-1"
        title="Loaded project"
        workspaceContext={workspaceContext}
        operator={{ memberId: 'member-1', role: 'owner' }}
        {...overrides}
      />
    </I18nProvider>
  );
}

function renderProjectConfig(overrides: Partial<Parameters<typeof ProjectConfigDialog>[0]> = {}) {
  return render(projectConfigElement(overrides));
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  openIrdmsProjectMock.mockClear();
  copyToClipboardMock.mockClear();
  notifyToastMock.mockClear();
});

describe('ProjectConfigDialog', () => {
  it('shows the project type actions and the empty Git tab', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      code: 0,
      data: { workspace_name: 'Loaded project', description: '' },
    })));

    renderProjectConfig();

    expect(await screen.findByDisplayValue('Loaded project')).toBeTruthy();
    expect(screen.getByText('普通项目')).toBeTruthy();
    expect(screen.getByRole('button', { name: '关联项目' })).toBeTruthy();
    expect(document.querySelector('[data-dialog-part="footer"]')).toBeNull();
    expect(screen.queryByRole('button', { name: '取消' })).toBeNull();
    expect(screen.queryByRole('button', { name: '保存' })).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Git仓库' }));

    expect(await screen.findByTestId('git-repository-empty')).toBeTruthy();
    expect(screen.queryByText('普通项目')).toBeNull();
    expect(screen.queryByRole('button', { name: '关联项目' })).toBeNull();
  });

  it('shows IRDMS actions and loads the source description without changing the workspace name', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: {
            workspace_name: 'Local fallback',
            description: 'Stored description',
            irdms_project_id: 'IR-123',
          },
        });
      }
      expect(url).toBe('/api/hik/irdms/projectInfo');
      expect(JSON.parse(String(init?.body))).toEqual({ irdmsProjectId: 'IR-123' });
      return Response.json({
        ok: true,
        data: {
          projName: 'IRDMS source name',
          introDuction: 'IRDMS source description',
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderProjectConfig({
      workspaceContext: { ...workspaceContext, workspaceKind: 'irdms' },
    });

    expect(await screen.findByText('IRDMS项目')).toBeTruthy();
    expect(screen.getByRole('button', { name: '更换项目' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '取消关联' })).toBeTruthy();
    expect(screen.getByText('源项目名称')).toBeTruthy();
    expect(screen.getByText('源项目编号')).toBeTruthy();
    expect(await screen.findByRole('button', { name: '源项目编号 IR-123' })).toBeTruthy();
    expect(screen.getByText('IRDMS项目').closest('[data-dialog-part="body"]')).toBeTruthy();
    expect((screen.getByLabelText('源项目名称') as HTMLInputElement).disabled).toBe(true);
    expect(await screen.findByDisplayValue('IRDMS source description')).toBeTruthy();
    expect(screen.getByDisplayValue('Local fallback')).toBeTruthy();
    expect((screen.getByLabelText('项目名称') as HTMLInputElement).readOnly).toBe(false);
    const description = screen.getByLabelText('源项目描述') as HTMLTextAreaElement;
    expect(description.value).toBe('IRDMS source description');
    expect(description.disabled).toBe(true);
    expect(screen.queryByRole('button', { name: '保存' })).toBeNull();

    const copyButton = screen.getByRole('button', { name: '复制源项目编号' });
    fireEvent.click(copyButton);
    await waitFor(() => expect(copyToClipboardMock).toHaveBeenCalledWith('IR-123'));
    expect(openIrdmsProjectMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '源项目编号 IR-123' }));
    expect(openIrdmsProjectMock).toHaveBeenCalledWith('IR-123');
  });

  it('requires confirmation before changing the linked IRDMS project', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: {
            workspace_name: 'Local fallback',
            description: '',
            irdms_project_id: 'IR-123',
          },
        });
      }
      expect(url).toBe('/api/hik/irdms/projectInfo');
      expect(JSON.parse(String(init?.body))).toEqual({ irdmsProjectId: 'IR-123' });
      return Response.json({
        ok: true,
        data: {
          projName: 'IRDMS source name',
          introDuction: 'IRDMS source description',
        },
      });
    }));
    const onChangeProject = vi.fn();

    renderProjectConfig({
      workspaceContext: { ...workspaceContext, workspaceKind: 'irdms' },
      onChangeProject,
    });

    await screen.findByText('IRDMS项目');
    fireEvent.click(screen.getByRole('button', { name: '更换项目' }));

    const confirmDialog = await screen.findByTestId('change-irdms-confirm-dialog');
    expect(within(confirmDialog).getByText('更换 IRDMS 项目')).toBeTruthy();
    expect(within(confirmDialog).getByText(
      '更换后，项目的 IRDMS 编号和描述将更新。',
    )).toBeTruthy();
    expect((screen.getByRole('button', { name: '关闭' }) as HTMLButtonElement).disabled).toBe(true);
    expect(onChangeProject).not.toHaveBeenCalled();

    fireEvent.click(within(confirmDialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByTestId('change-irdms-confirm-dialog')).toBeNull();
    expect(onChangeProject).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '更换项目' }));
    const openedConfirmDialog = await screen.findByTestId('change-irdms-confirm-dialog');
    fireEvent.click(within(openedConfirmDialog).getByRole('button', { name: '更换' }));
    expect(onChangeProject).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('change-irdms-confirm-dialog')).toBeNull();
  });

  it('requires a non-empty project name before saving', async () => {
    const fetchMock = vi.fn(async () => Response.json({
      code: 0,
      data: { workspace_name: 'Loaded project', description: '' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    renderProjectConfig();
    const nameInput = await screen.findByLabelText('项目名称');
    fireEvent.change(nameInput, { target: { value: '   ' } });
    fireEvent.blur(nameInput);

    expect(await screen.findByText('项目名称不能为空。')).toBeTruthy();
    expect(nameInput.getAttribute('aria-invalid')).toBe('true');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('locks editing for non-admin members', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      code: 0,
      data: { workspace_name: 'Loaded project', description: '' },
    })));

    renderProjectConfig({
      operator: { memberId: 'member-1', role: 'member' },
    });

    const nameInput = await screen.findByLabelText('项目名称');
    const descriptionInput = screen.getByLabelText('项目描述');
    const linkButton = screen.getByRole('button', { name: '关联项目' });
    expect((nameInput as HTMLInputElement).disabled).toBe(true);
    expect((descriptionInput as HTMLTextAreaElement).disabled).toBe(true);
    expect((linkButton as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: '保存' })).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Git仓库' }));
    expect(await screen.findByTestId('git-repository-empty')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '添加 Git 仓库' })).toBeNull();
    expect(screen.getByText('仅查看')).toBeTruthy();
  });

  it('fetches remote branches after URL change and saves a validated repository', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: { workspace_name: 'Loaded project', description: '' },
        });
      }
      if (!init?.method && url === '/api/hdw/api/team/team-1/git-refs') {
        return Response.json({ code: 0, data: { repository_count: 0, git_refs: [] } });
      }
      if (init?.method === 'POST' && url === '/api/hdw/api/team/team-1/git-refs') {
        expect(JSON.parse(String(init?.body))).toEqual({
          workspace_id: 'team-1',
          operator_member_id: 'member-1',
          git_url: 'https://gitlab.example.com/team/server.git',
          git_branch_name: 'dev',
        });
        return Response.json({
          code: 0,
          data: {
            git_ref: {
              id: 101,
              workspace_id: 'team-1',
              git_url: 'https://gitlab.example.com/team/server.git',
              git_branch_name: 'dev',
            },
          },
        });
      }
      if (url === '/api/git/remote-branches?url=https%3A%2F%2Fgitlab.example.com%2Fteam%2Fserver.git') {
        return Response.json({
          ok: true,
          url: 'https://gitlab.example.com/team/server.git',
          branches: ['main', 'dev'],
        });
      }
      if (url.endsWith('/git-refs/check?git_url=https%3A%2F%2Fgitlab.example.com%2Fteam%2Fserver.git&git_branch_name=dev')) {
        return Response.json({ code: 0, data: { available: true } });
      }
      expect(url).toBe('/api/hdw/api/team/team-1/git-refs');
      expect(JSON.parse(String(init?.body))).toEqual({
        workspace_id: 'team-1',
        operator_member_id: 'member-1',
        git_url: 'https://gitlab.example.com/team/server.git',
        git_branch_name: 'dev',
      });
      return Response.json({
        code: 0,
        data: {
          git_ref: {
            id: 101,
            workspace_id: 'team-1',
            git_url: 'https://gitlab.example.com/team/server.git',
            git_branch_name: 'dev',
          },
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderProjectConfig();
    await screen.findByDisplayValue('Loaded project');
    fireEvent.click(screen.getByRole('tab', { name: 'Git仓库' }));
    await screen.findByTestId('git-repository-empty');

    fireEvent.click(screen.getByRole('button', { name: '添加 Git 仓库' }));
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/team/server.git' },
    });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(screen.getByText('连接成功')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'dev' }));
    const saveButton = screen.getByRole('button', { name: '添加分支' }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(false);
    await act(async () => { fireEvent.click(saveButton); });
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/git-refs/check?'))).toBe(true);
    expect(screen.getByText('已配置（仓库 · 1 分支 · 1）')).toBeTruthy();
    expect(screen.getByText('server')).toBeTruthy();
    expect(screen.getByText('dev')).toBeTruthy();
  });

  it.each([false, true])('prevents saving an existing branch (SSH alias loaded: %s)', async (aliasLoaded) => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: { workspace_name: 'Loaded project', description: '' },
        });
      }
      if (url.endsWith('/git-refs')) {
        const refs = aliasLoaded ? [{
          id: 'd2494142-5702-4a4f-9b78-c885bd03002c',
          git_url: 'git@gitlab.example.com:team/server.git',
          git_branch_name: 'main',
        }] : [];
        return Response.json({ code: 0, data: { repository_count: refs.length, git_refs: refs } });
      }
      if (url === '/api/git/remote-branches?url=https%3A%2F%2Fgitlab.example.com%2Fteam%2Fserver.git') {
        return Response.json({
          ok: true,
          url: 'https://gitlab.example.com/team/server.git',
          branches: ['main', 'dev'],
        });
      }
      expect(url).toBe('/api/hdw/api/team/team-1/git-refs/check?git_url=https%3A%2F%2Fgitlab.example.com%2Fteam%2Fserver.git&git_branch_name=main');
      return Response.json({ code: 0, data: { available: false } });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderProjectConfig();
    await screen.findByDisplayValue('Loaded project');
    fireEvent.click(screen.getByRole('tab', { name: 'Git仓库' }));
    if (aliasLoaded) await screen.findByText('main');
    else await screen.findByTestId('git-repository-empty');
    fireEvent.click(screen.getByRole('button', { name: '添加 Git 仓库' }));
    const draft = within(screen.getByTestId('git-repository-draft-card'));
    vi.useFakeTimers();
    fireEvent.change(draft.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/team/server.git' },
    });
    await act(() => vi.advanceTimersByTimeAsync(300));
    if (aliasLoaded) {
      expect(draft.getByRole('checkbox', { name: 'main', checked: true })).toBeTruthy();
      expect(draft.getByText('该仓库已添加')).toBeTruthy();
      expect(screen.getByRole('button', { name: '保存更改' })).toBeDisabled();
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/git-refs/check'))).toBe(false);
    } else {
      fireEvent.click(draft.getByRole('checkbox', { name: 'main' }));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '添加分支' })); });
      expect(draft.getByText('该仓库分支已配置。')).toBeTruthy();
    }
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
  });

  it('shows a timeout and requires an existing branch before saving', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: { workspace_name: 'Loaded project', description: '' },
        });
      }
      if (!init?.method && url.endsWith('/git-refs')) {
        return Response.json({ code: 0, data: { repository_count: 0, git_refs: [] } });
      }
      if (url === '/api/git/remote-branches?url=https%3A%2F%2Fgitlab.example.com%2Fteam%2Fserver.git') {
        return Response.json({ ok: false, error: 'GIT_REMOTE_TIMEOUT' }, { status: 504 });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderProjectConfig();
    await screen.findByDisplayValue('Loaded project');
    fireEvent.click(screen.getByRole('tab', { name: 'Git仓库' }));
    await screen.findByTestId('git-repository-empty');
    fireEvent.click(screen.getByRole('button', { name: '添加 Git 仓库' }));
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/team/server.git' },
    });

    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(screen.getByText('查询 Git 分支超时，请检查网络后重试。')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('button', { name: '添加分支' })).toBeDisabled();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
  });

  it('confirms branch changes and removes only the requested server ids', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method;
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: { workspace_name: 'Loaded project', description: '' },
        });
      }
      if (!method && url.endsWith('/git-refs')) {
        return Response.json({
          code: 0,
          data: {
            repository_count: 2,
            git_refs: [
              {
                id: 'f8bf7920-e2b5-49fa-8ef1-3d5ab87371f7',
                workspace_id: 'team-1',
                git_url: 'https://github.example.com/team/server.git',
                git_branch_name: 'main',
              },
              {
                id: 'db4532b6-9fa3-468d-b0e9-1ab1c6df4e95',
                workspace_id: 'team-1',
                git_url: 'https://gitlab.example.com/team/other.git',
                git_branch_name: 'develop',
              },
            ],
          },
        });
      }
      if (!method && url === '/api/git/remote-branches?url=https%3A%2F%2Fgithub.example.com%2Fteam%2Fserver.git') {
        return Response.json({
          ok: true,
          url: 'https://github.example.com/team/server.git',
          branches: ['main', 'dev'],
        });
      }
      if (!method && url.includes('/git-refs/check?')) {
        expect(url).toBe('/api/hdw/api/team/team-1/git-refs/check?git_url=https%3A%2F%2Fgithub.example.com%2Fteam%2Fserver.git&git_branch_name=dev');
        return Response.json({ code: 0, data: { available: true } });
      }
      if (method === 'POST' && url.endsWith('/git-refs')) {
        const payload = JSON.parse(String(init?.body));
        expect(payload.git_branch_name).toBe('dev');
        return Response.json({ code: 0, data: { git_ref: { ...payload, id: '88105138-0552-456a-96e9-83ba2233e792' } } });
      }
      expect(method).toBe('DELETE');
      return Response.json({ code: 0, data: { deleted: true } });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderProjectConfig();
    await screen.findByDisplayValue('Loaded project');
    fireEvent.click(screen.getByRole('tab', { name: 'Git仓库' }));
    fireEvent.click(await screen.findByRole('button', { name: '管理分支 server' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'main', checked: true }));
    expect((screen.getByRole('button', { name: '保存更改' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'dev' }));
    fireEvent.click(screen.getByRole('button', { name: '保存更改' }));
    expect(screen.getByText('移除 1 个分支？')).toBeTruthy();
    const mutations = () => fetchMock.mock.calls.filter(([, init]) => init?.method);
    expect(mutations()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.getByRole('checkbox', { name: 'dev', checked: true })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '保存更改' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '确认移除' })); });
    expect(mutations().map(([url]) => url)).toEqual([
      '/api/hdw/api/team/team-1/git-refs',
      '/api/hdw/api/team/team-1/git-refs?git_ref_id=f8bf7920-e2b5-49fa-8ef1-3d5ab87371f7&operator_member_id=member-1',
    ]);
    expect(screen.getByText('dev')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '移除仓库 server' }));
    expect(mutations()).toHaveLength(2);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '确认移除' })); });
    expect(mutations()[2]?.[0]).toBe('/api/hdw/api/team/team-1/git-refs?git_ref_id=88105138-0552-456a-96e9-83ba2233e792&operator_member_id=member-1');
    expect(await screen.findByText('已配置（仓库 · 1 分支 · 1）')).toBeTruthy();
  });

  it('counts branches separately within one repository', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: { workspace_name: 'Loaded project', description: '' },
        });
      }
      expect(url).toBe('/api/hdw/api/team/team-1/git-refs');
      return Response.json({
        code: 0,
        data: {
          repository_count: 2,
          git_refs: [
            {
              id: 'd093734c-3998-4b1a-9b39-f3ddcb193b76',
              workspace_id: 'team-1',
              git_url: 'https://gitlab.example.com/team/server.git',
              git_branch_name: 'main',
            },
            {
              id: 'a25d595b-a610-4e4e-90ac-b3f5e94d71f6',
              workspace_id: 'team-1',
              git_url: 'https://gitlab.example.com/team/server.git',
              git_branch_name: 'dev',
            },
          ],
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderProjectConfig();
    await screen.findByDisplayValue('Loaded project');
    fireEvent.click(screen.getByRole('tab', { name: 'Git仓库' }));

    expect(await screen.findByText('已配置（仓库 · 1 分支 · 2）')).toBeTruthy();
    expect(screen.getAllByText('server')).toHaveLength(1);
    expect(screen.getByText('server').getAttribute('data-tooltip')).toBe('https://gitlab.example.com/team/server.git');
    expect(screen.getByText('main')).toBeTruthy();
    expect(screen.getByText('dev')).toBeTruthy();
  });

  it('keeps UUID-shaped git-ref ids distinct', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') return Response.json({ code: 0, data: { deleted: true } });
      const url = String(input);
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: { workspace_name: 'Loaded project', description: '' },
        });
      }
      return Response.json({
        code: 0,
        data: {
          repository_count: 2,
          git_refs: [
            {
              id: 'a2b42a1a-a356-4c22-8bd7-b6f19a8494ba',
              workspace_id: 'team-1',
              git_url: 'https://gitlab.example.com/team/server.git',
              git_branch_name: 'main',
            },
            {
              id: 'c46710cb-3a51-490f-847f-77b9a0e07855',
              workspace_id: 'team-1',
              git_url: 'https://gitlab.example.com/team/server.git',
              git_branch_name: 'dev',
            },
          ],
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderProjectConfig();
    await screen.findByDisplayValue('Loaded project');
    fireEvent.click(screen.getByRole('tab', { name: 'Git仓库' }));

    fireEvent.click(await screen.findByRole('button', { name: '移除仓库 server' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '确认移除' })); });
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')
      .map(([url]) => new URL(String(url), 'https://example.com').searchParams.get('git_ref_id')))
      .toEqual(['a2b42a1a-a356-4c22-8bd7-b6f19a8494ba', 'c46710cb-3a51-490f-847f-77b9a0e07855']);
    expect(screen.getByTestId('git-repository-empty')).toBeTruthy();
  });

  it('auto-saves a non-empty project name without duplicate-name validation and keeps the dialog open', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: { workspace_name: 'Loaded project', description: '' },
        });
      }
      return Response.json({ code: 0, data: { renamed: true } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const onClose = vi.fn();

    renderProjectConfig({ onClose });
    const nameInput = await screen.findByLabelText('项目名称');

    fireEvent.change(nameInput, { target: { value: 'Reserved project' } });

    expect(screen.queryByText('项目名称已存在。')).toBeNull();
    expect(nameInput.getAttribute('aria-invalid')).toBeNull();

    await act(async () => {
      fireEvent.blur(nameInput);
    });

    expect(fetchMock).toHaveBeenLastCalledWith('/api/hdw/api/team/rename', expect.objectContaining({
      method: 'POST',
    }));
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toEqual({
      workspace_id: 'team-1',
      workspace_name: 'Reserved project',
      operator_member_id: 'member-1',
      description: '',
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(notifyToastMock).not.toHaveBeenCalled();
    expect(screen.getByLabelText('项目名称')).toBeTruthy();
  });

  it('auto-saves after the user stops editing without a save button', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: { workspace_name: 'Loaded project', description: '' },
        });
      }
      return Response.json({ code: 0, data: { renamed: true } });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderProjectConfig();
    const nameInput = await screen.findByLabelText('项目名称');

    fireEvent.change(nameInput, { target: { value: 'Debounced project name' } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
    });

    expect(fetchMock).toHaveBeenLastCalledWith('/api/hdw/api/team/rename', expect.objectContaining({
      method: 'POST',
    }));
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toEqual({
      workspace_id: 'team-1',
      workspace_name: 'Debounced project name',
      operator_member_id: 'member-1',
      description: '',
    });
  });

  it('closes after an in-flight autosave completes', async () => {
    let resolveRename!: (response: Response) => void;
    const pendingRename = new Promise<Response>((resolve) => {
      resolveRename = resolve;
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: { workspace_name: 'Loaded project', description: '' },
        });
      }
      return pendingRename;
    });
    vi.stubGlobal('fetch', fetchMock);
    const onClose = vi.fn();

    renderProjectConfig({ onClose });
    const nameInput = await screen.findByLabelText('项目名称');
    fireEvent.change(nameInput, { target: { value: 'Saved before closing' } });
    await act(async () => {
      fireEvent.blur(nameInput);
    });

    const closeButton = screen.getByRole('button', { name: '关闭' }) as HTMLButtonElement;
    expect(closeButton.disabled).toBe(false);
    fireEvent.click(closeButton);
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      resolveRename(Response.json({ code: 0, data: { renamed: true } }));
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('saves an edited IRDMS workspace name', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: {
            workspace_name: 'Local fallback',
            description: '',
            irdms_project_id: 'IR-123',
          },
        });
      }
      if (url === '/api/hik/irdms/projectInfo') {
        return Response.json({
          ok: true,
          data: {
            projName: 'IRDMS source name',
            introDuction: 'IRDMS source description',
          },
        });
      }
      expect(url).toBe('/api/hdw/api/team/rename');
      return Response.json({ code: 0, data: { renamed: true } });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderProjectConfig({
      workspaceContext: { ...workspaceContext, workspaceKind: 'irdms' },
    });

    await waitFor(() => {
      expect((screen.getByLabelText('源项目描述') as HTMLTextAreaElement).value).toBe('IRDMS source description');
    });
    expect((screen.getByLabelText('项目名称') as HTMLInputElement).value).toBe('Local fallback');

    fireEvent.change(screen.getByLabelText('项目名称'), {
      target: { value: 'Edited IRDMS name' },
    });
    await act(async () => {
      fireEvent.blur(screen.getByLabelText('项目名称'));
    });

    expect(fetchMock).toHaveBeenLastCalledWith('/api/hdw/api/team/rename', expect.objectContaining({
      method: 'POST',
    }));
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toEqual({
      workspace_id: 'team-1',
      workspace_name: 'Edited IRDMS name',
      operator_member_id: 'member-1',
      description: 'IRDMS source description',
    });
  });

  it('loads details and saves a description with the unchanged name', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: { workspace_name: 'Loaded project', description: 'Loaded description' },
        });
      }
      return Response.json({ code: 0, data: { renamed: true } });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderProjectConfig();

    await waitFor(() => {
      expect((screen.getByLabelText('项目描述') as HTMLTextAreaElement).value).toBe('Loaded description');
    });

    fireEvent.change(screen.getByLabelText('项目描述'), {
      target: { value: 'New description' },
    });
    await act(async () => {
      fireEvent.blur(screen.getByLabelText('项目描述'));
    });

    expect(fetchMock).toHaveBeenLastCalledWith('/api/hdw/api/team/rename', expect.objectContaining({
      method: 'POST',
    }));
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toEqual({
      workspace_id: 'team-1',
      workspace_name: 'Loaded project',
      operator_member_id: 'member-1',
      description: 'New description',
    });
  });

  it('falls back to the stored description when the IRDMS source description is empty', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: {
            workspace_name: 'Linked project',
            description: 'Original other-project description',
            irdms_project_id: 'IR-123',
          },
        });
      }
      expect(url).toBe('/api/hik/irdms/projectInfo');
      return Response.json({
        ok: true,
        data: { projName: 'IRDMS project', introDuction: '   ' },
      });
    }));

    renderProjectConfig({
      workspaceContext: { ...workspaceContext, workspaceKind: 'irdms' },
    });

    expect(await screen.findByDisplayValue('Original other-project description')).toBeTruthy();
  });

  it('reloads project details when the refresh key changes', async () => {
    let description = 'Before refresh';
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => Response.json({
      code: 0,
      data: { workspace_name: 'Loaded project', description },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const view = renderProjectConfig();
    expect(await screen.findByDisplayValue('Before refresh')).toBeTruthy();

    description = 'After refresh';
    view.rerender(projectConfigElement({ refreshKey: 1 }));

    expect(await screen.findByDisplayValue('After refresh')).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/api/hdw/api/team/team-1'))
      .toHaveLength(2);
  });

  it('stays open while a nested project mutation dialog is active', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      code: 0,
      data: { workspace_name: 'Loaded project', description: '' },
    })));
    const onClose = vi.fn();

    renderProjectConfig({ nestedDialogOpen: true, onClose });

    await screen.findByDisplayValue('Loaded project');
    const closeButton = screen.getByRole('button', { name: '关闭' }) as HTMLButtonElement;
    expect(closeButton.disabled).toBe(true);
    expect(screen.queryByRole('button', { name: '取消' })).toBeNull();
    fireEvent.click(closeButton);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('confirms unlinking, prevents duplicate submissions, and notifies the caller without closing', async () => {
    let resolveUnlink!: (response: Response) => void;
    const pendingUnlink = new Promise<Response>((resolve) => {
      resolveUnlink = resolve;
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: {
            workspace_name: 'Loaded project',
            description: '',
            irdms_project_id: 'IR-123',
          },
        });
      }
      if (url === '/api/hik/irdms/projectInfo') {
        return Response.json({
          ok: true,
          data: { projName: 'IRDMS project', introDuction: 'IRDMS description' },
        });
      }
      if (url === '/api/hdw/api/team/unlink-irdms') {
        expect(JSON.parse(String(init?.body))).toEqual({
          workspace_id: 'team-1',
          operator_member_id: 'member-1',
        });
        return pendingUnlink;
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const onClose = vi.fn();
    const onUnlinked = vi.fn(async () => {});

    renderProjectConfig({
      workspaceContext: { ...workspaceContext, workspaceKind: 'irdms' },
      onClose,
      onUnlinked,
    });

    await screen.findByText('IRDMS项目');
    fireEvent.click(screen.getByRole('button', { name: '取消关联' }));

    const confirmDialog = await screen.findByTestId('unlink-irdms-confirm-dialog');
    expect(confirmDialog).toHaveAttribute('open');
    expect(within(confirmDialog).getByText('取消关联 IRDMS 项目')).toBeTruthy();
    const confirmButton = within(confirmDialog).getByRole('button', { name: '解除' });
    fireEvent.click(confirmButton);

    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/api/hdw/api/team/unlink-irdms'))
        .toHaveLength(1);
    });
    expect(confirmButton).toBeDisabled();
    expect(within(confirmDialog).getByRole('button', { name: '正在取消关联…' })).toBeDisabled();
    fireEvent.click(confirmButton);
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/api/hdw/api/team/unlink-irdms'))
      .toHaveLength(1);

    await act(async () => {
      resolveUnlink(Response.json({ code: 0, data: { unlinked: true } }));
      await pendingUnlink;
    });
    await waitFor(() => {
      expect(onUnlinked).toHaveBeenCalledTimes(1);
      expect(onClose).not.toHaveBeenCalled();
    });
  });

  it('keeps the unlink confirmation open and shows the server error when unlinking fails', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: {
            workspace_name: 'Loaded project',
            description: '',
            irdms_project_id: 'IR-123',
          },
        });
      }
      if (url === '/api/hik/irdms/projectInfo') {
        return Response.json({
          ok: true,
          data: { projName: 'IRDMS project', introDuction: 'IRDMS description' },
        });
      }
      if (url === '/api/hdw/api/team/unlink-irdms') {
        return Response.json(
          { code: -1, msg: 'FAIL', error: 'HDW 拒绝取消关联' },
          { status: 500 },
        );
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const onClose = vi.fn();
    const onUnlinked = vi.fn(async () => {});

    renderProjectConfig({
      workspaceContext: { ...workspaceContext, workspaceKind: 'irdms' },
      onClose,
      onUnlinked,
    });

    await screen.findByText('IRDMS项目');
    fireEvent.click(screen.getByRole('button', { name: '取消关联' }));
    const confirmDialog = await screen.findByTestId('unlink-irdms-confirm-dialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '解除' }));

    expect(await within(confirmDialog).findByText('HDW 拒绝取消关联')).toBeTruthy();
    expect(within(confirmDialog).getByRole('button', { name: '解除' })).not.toBeDisabled();
    expect(onUnlinked).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
