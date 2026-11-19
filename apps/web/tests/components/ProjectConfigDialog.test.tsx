// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceCollabContext } from '@open-design/contracts';

const openIrdmsProjectMock = vi.hoisted(() => vi.fn(async () => true));
vi.mock('../../src/components/irdmsLaunch', () => ({
  openIrdmsProject: openIrdmsProjectMock,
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

function renderProjectConfig(overrides: Partial<Parameters<typeof ProjectConfigDialog>[0]> = {}) {
  render(
    <I18nProvider initial="zh-CN">
      <ProjectConfigDialog
        onClose={vi.fn()}
        teamId="team-1"
        title="Loaded project"
        workspaceContext={workspaceContext}
        operator={{ memberId: 'member-1' }}
        {...overrides}
      />
    </I18nProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  openIrdmsProjectMock.mockClear();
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

    fireEvent.click(screen.getByRole('tab', { name: 'Git仓库' }));

    expect(screen.getByTestId('project-config-git-empty')).toBeTruthy();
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
    expect(await screen.findByRole('button', { name: '项目编号 IR-123' })).toBeTruthy();
    expect(screen.getByText('IRDMS项目').closest('[data-dialog-part="body"]')).toBeTruthy();
    expect(await screen.findByDisplayValue('IRDMS source description')).toBeTruthy();
    expect(screen.getByDisplayValue('Local fallback')).toBeTruthy();
    expect((screen.getByLabelText('项目名称') as HTMLInputElement).readOnly).toBe(false);
    const description = screen.getByLabelText('项目描述') as HTMLTextAreaElement;
    expect(description.value).toBe('IRDMS source description');
    expect(description.readOnly).toBe(true);
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '项目编号 IR-123' }));
    expect(openIrdmsProjectMock).toHaveBeenCalledWith('IR-123');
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
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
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
      expect((screen.getByLabelText('项目描述') as HTMLTextAreaElement).value).toBe('IRDMS source description');
    });
    expect((screen.getByLabelText('项目名称') as HTMLInputElement).value).toBe('Local fallback');

    fireEvent.change(screen.getByLabelText('项目名称'), {
      target: { value: 'Edited IRDMS name' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存' }));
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
      fireEvent.click(screen.getByRole('button', { name: '保存' }));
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
});
