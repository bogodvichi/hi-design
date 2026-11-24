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
vi.mock('../../src/components/toast-context', () => ({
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
    expect(screen.getByText('其他项目')).toBeTruthy();
    expect(screen.getByRole('button', { name: '关联项目' })).toBeTruthy();
    expect(document.querySelector('[data-dialog-part="footer"]')).toBeNull();
    expect(screen.queryByRole('button', { name: '取消' })).toBeNull();
    expect(screen.queryByRole('button', { name: '保存' })).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Git仓库' }));

    expect(await screen.findByTestId('project-config-git-empty')).toBeTruthy();
    expect(screen.queryByText('其他项目')).toBeNull();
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
      '更换后，源项目信息和成员配置将被新项目对应内容替换；项目内容、Git 配置和已保存设置会保留。确定继续吗？',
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
    expect(await screen.findByTestId('project-config-git-empty')).toBeTruthy();
    expect((screen.getByRole('button', { name: '添加仓库' }) as HTMLButtonElement).disabled).toBe(true);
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
    await screen.findByTestId('project-config-git-empty');

    fireEvent.click(screen.getByRole('button', { name: '添加仓库' }));
    fireEvent.change(screen.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/team/server.git' },
    });
    expect(screen.getByText('team / server')).toBeTruthy();

    const branchInput = await waitFor(() => {
      const element = screen.getByLabelText('分支') as HTMLInputElement;
      return element;
    });
    fireEvent.change(branchInput, { target: { value: 'dev' } });
    await screen.findByText('该仓库分支可以保存。');

    const saveButton = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存' }));
    });
    expect(screen.getByText('已配置仓库（1个）')).toBeTruthy();
    expect(screen.getByText('team / server')).toBeTruthy();
    expect(screen.getByDisplayValue('dev')).toBeTruthy();
  });

  it('prevents saving a repository branch that already exists', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: { workspace_name: 'Loaded project', description: '' },
        });
      }
      if (url.endsWith('/git-refs')) {
        return Response.json({ code: 0, data: { repository_count: 0, git_refs: [] } });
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
    await screen.findByTestId('project-config-git-empty');
    fireEvent.click(screen.getByRole('button', { name: '添加仓库' }));
    fireEvent.change(screen.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/team/server.git' },
    });
    const branchInput = await waitFor(() => {
      const element = document.getElementById('project-config-git-branch') as HTMLInputElement;
      return element;
    });
    fireEvent.change(branchInput, { target: { value: 'main' } });
    await screen.findByText('该仓库分支已配置。');

    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
  });

  it('allows saving a manually entered branch when branch fetching fails', async () => {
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
        return Response.json({ ok: false, error: 'GIT_COMMAND_FAILED' }, { status: 502 });
      }
      if (url.endsWith('/git-refs/check?git_url=https%3A%2F%2Fgitlab.example.com%2Fteam%2Fserver.git&git_branch_name=custom-branch')) {
        return Response.json({ code: 0, data: { available: true } });
      }
      expect(init?.method).toBe('POST');
      expect(url).toBe('/api/hdw/api/team/team-1/git-refs');
      expect(JSON.parse(String(init?.body))).toEqual({
        workspace_id: 'team-1',
        operator_member_id: 'member-1',
        git_url: 'https://gitlab.example.com/team/server.git',
        git_branch_name: 'custom-branch',
      });
      return Response.json({
        code: 0,
        data: {
          git_ref: {
            id: 102,
            workspace_id: 'team-1',
            git_url: 'https://gitlab.example.com/team/server.git',
            git_branch_name: 'custom-branch',
          },
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderProjectConfig();
    await screen.findByDisplayValue('Loaded project');
    fireEvent.click(screen.getByRole('tab', { name: 'Git仓库' }));
    await screen.findByTestId('project-config-git-empty');
    fireEvent.click(screen.getByRole('button', { name: '添加仓库' }));
    fireEvent.change(screen.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/team/server.git' },
    });

    expect(await screen.findByText('获取分支失败，请检查仓库地址和访问权限。')).toBeTruthy();
    const branchInput = screen.getByLabelText('分支') as HTMLInputElement;
    expect(branchInput.disabled).toBe(false);
    fireEvent.change(branchInput, { target: { value: 'custom-branch' } });
    await screen.findByText('该仓库分支可以保存。');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存' }));
    });
    expect(screen.getByText('已配置仓库（1个）')).toBeTruthy();
    expect(screen.getByDisplayValue('custom-branch')).toBeTruthy();
  });

  it('updates and deletes repository rows by server id', async () => {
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
        expect(url).toBe('/api/hdw/api/team/team-1/git-refs/check?git_url=https%3A%2F%2Fgithub.example.com%2Fteam%2Fserver.git&git_branch_name=main&git_ref_id=f8bf7920-e2b5-49fa-8ef1-3d5ab87371f7');
        return Response.json({ code: 0, data: { available: true } });
      }
      if (method === 'POST' && url === '/api/hdw/api/team/team-1/git-refs/update') {
        expect(JSON.parse(String(init?.body))).toEqual({
          workspace_id: 'team-1',
          operator_member_id: 'member-1',
          id: 'f8bf7920-e2b5-49fa-8ef1-3d5ab87371f7',
          git_url: 'https://github.example.com/team/server.git',
          git_branch_name: 'main',
        });
        return Response.json({
          code: 0,
          data: {
            git_ref: {
              id: 'f8bf7920-e2b5-49fa-8ef1-3d5ab87371f7',
              workspace_id: 'team-1',
              git_url: 'https://github.example.com/team/server.git',
              git_branch_name: 'main',
            },
          },
        });
      }
      expect(method).toBe('DELETE');
      expect(url).toBe('/api/hdw/api/team/team-1/git-refs?git_ref_id=f8bf7920-e2b5-49fa-8ef1-3d5ab87371f7&operator_member_id=member-1');
      return Response.json({ code: 0, data: { deleted: true } });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderProjectConfig();
    await screen.findByDisplayValue('Loaded project');
    fireEvent.click(screen.getByRole('tab', { name: 'Git仓库' }));
    expect(await screen.findByText('已配置仓库（2个）')).toBeTruthy();
    expect(document.querySelector('[data-dialog-part="footer"]')).toBeNull();

    const editButtons = screen.getAllByRole('button', { name: '编辑仓库 team / server' });
    fireEvent.click(editButtons[0]!);
    const branchInput = await waitFor(() => {
          const element = document.getElementById('project-config-git-branch-f8bf7920-e2b5-49fa-8ef1-3d5ab87371f7') as HTMLInputElement;
      expect(element.value).toBe('main');
      return element;
    });
    await screen.findByText('该仓库分支可以保存。');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存' }));
    });
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true);
    expect((document.getElementById('project-config-git-branch-f8bf7920-e2b5-49fa-8ef1-3d5ab87371f7') as HTMLInputElement).value).toBe('main');

    const deleteButtons = screen.getAllByRole('button', { name: '删除仓库 team / server' });
    await act(async () => {
      fireEvent.click(deleteButtons[0]!);
    });
    expect(await screen.findByText('已配置仓库（1个）')).toBeTruthy();
  });

  it('counts git refs without deduplication', async () => {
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

    expect(await screen.findByText('已配置仓库（2个）')).toBeTruthy();
    expect(screen.getAllByText('team / server')).toHaveLength(2);
    expect(screen.getAllByDisplayValue('https://gitlab.example.com/team/server.git')).toHaveLength(2);
    expect(screen.getByDisplayValue('main')).toBeTruthy();
    expect(screen.getByDisplayValue('dev')).toBeTruthy();
  });

  it('keeps UUID-shaped git-ref ids distinct', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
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

    expect(await screen.findByText('已配置仓库（2个）')).toBeTruthy();
    expect(document.getElementById('project-config-git-branch-a2b42a1a-a356-4c22-8bd7-b6f19a8494ba')).toBeTruthy();
    expect(document.getElementById('project-config-git-branch-c46710cb-3a51-490f-847f-77b9a0e07855')).toBeTruthy();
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
    expect(confirmDialog.closest('[data-dialog-backdrop]')?.className).toContain('confirmBackdrop');
    expect(within(confirmDialog).getByText('取消关联 IRDMS 项目')).toBeTruthy();
    const confirmButton = within(confirmDialog).getByRole('button', { name: '取消关联' });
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
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '取消关联' }));

    expect(await within(confirmDialog).findByText('HDW 拒绝取消关联')).toBeTruthy();
    expect(within(confirmDialog).getByRole('button', { name: '取消关联' })).not.toBeDisabled();
    expect(onUnlinked).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
