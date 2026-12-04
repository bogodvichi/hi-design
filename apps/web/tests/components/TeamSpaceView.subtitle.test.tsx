// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TeamSpaceView } from '../../src/components/TeamSpaceView';
import { I18nProvider } from '../../src/i18n';
import { ToastProvider } from '../../src/components/ToastProvider';
import { TooltipLayer } from '../../src/components/TooltipLayer';
import type { WorkspaceKind } from '@open-design/contracts';

vi.mock('../../src/components/CloudSkillList', () => ({ CloudSkillList: () => <div>Skill content</div> }));
vi.mock('../../src/components/CloudMcpList', () => ({ CloudMcpList: () => <div>MCP content</div> }));
vi.mock('../../src/components/AddSkillDialog', () => ({ AddSkillDialog: () => null }));
vi.mock('../../src/components/AddMcpDialog', () => ({ AddMcpDialog: () => null }));
vi.mock('../../src/auth/auth', async (original) => ({
  ...await original<typeof import('../../src/auth/auth')>(),
  getStoredUsername: () => 'teammate',
}));
vi.mock('../../src/utils/deterministicId', async (original) => ({
  ...await original<typeof import('../../src/utils/deterministicId')>(),
  getTeamMemberId: async () => 'member-1',
}));

function renderTeamSpace(workspaceKind?: WorkspaceKind) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/workspace/directory') {
      return Response.json({ items: [{
        workspaceId: 'team-1',
        workspaceName: 'Design Team',
        workspaceType: 'team',
        workspaceMemberId: 'member-1',
        role: 'member',
        memberStatus: 'active',
        lifecycleState: 'active',
        workspaceKind,
      }] });
    }
    if (url === '/api/hdw/api/team/team-1/member/member-1') {
      return Response.json({ code: 0, data: { workspace_member_id: 'member-1', role: 'member' } });
    }
    if (url === '/api/hdw/api/team/team-1') {
      return Response.json({ code: 0, data: { irdms_project_id: 'IRDMS-001' } });
    }
    return Response.json({ code: 0, data: { folders: [], projects: [] }, projects: [] });
  }));

  render(
    <I18nProvider initial="zh-CN">
      <ToastProvider>
        <TeamSpaceView teamId="team-1" />
      </ToastProvider>
      <TooltipLayer />
    </I18nProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TeamSpaceView workspace subtitle', () => {
  it('labels IRDMS workspaces from the directory context', async () => {
    renderTeamSpace('irdms');

    await screen.findByText('Design Team');
    expect(screen.getByText('IRDMS项目')).toBeInTheDocument();
  });

  it('shows the copy tooltip and copies the IRDMS project number', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', {
      ...window.navigator,
      clipboard: { writeText },
    });
    renderTeamSpace('irdms');

    await screen.findByText('Design Team');
    const copyButton = await screen.findByRole('button', { name: '复制编号' });
    fireEvent.pointerOver(copyButton);
    expect(screen.getByRole('tooltip')).toHaveTextContent('复制编号');

    fireEvent.click(copyButton);
    expect(screen.queryByRole('tooltip')).toBeNull();

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('IRDMS-001'));
    expect(await screen.findByText('项目编号已复制。')).toBeInTheDocument();
  });

  it('labels normal workspaces from the directory context', async () => {
    renderTeamSpace('normal');

    await screen.findByText('Design Team');
    expect(screen.getByText('普通项目')).toBeInTheDocument();
  });

  it('updates the subtitle when a workspace mutation only changes its kind', async () => {
    renderTeamSpace('normal');

    await screen.findByText('Design Team');
    expect(screen.getByText('普通项目')).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new CustomEvent('hdw:team-renamed', {
        detail: { teamId: 'team-1', workspaceKind: 'irdms' },
      }));
    });

    expect(screen.getByText('IRDMS项目')).toBeInTheDocument();
    expect(screen.queryByText('普通项目')).toBeNull();
  });

  it('keeps project settings open while the link-project dialog is active', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/workspace/directory') {
        return Response.json({ items: [{
          workspaceId: 'team-1',
          workspaceName: 'Design Team',
          workspaceType: 'team',
          workspaceMemberId: 'member-1',
          role: 'owner',
          memberStatus: 'active',
          lifecycleState: 'active',
          workspaceKind: 'normal',
        }] });
      }
      if (url === '/api/hdw/api/team/team-1/member/member-1') {
        return Response.json({ code: 0, data: { workspace_member_id: 'member-1', role: 'owner' } });
      }
      if (url === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: { workspace_name: 'Design Team', description: '' },
        });
      }
      return Response.json({ code: 0, data: { folders: [], projects: [] }, projects: [] });
    }));

    render(
      <I18nProvider initial="zh-CN">
        <TeamSpaceView teamId="team-1" />
      </I18nProvider>,
    );

    await screen.findByText('Design Team');
    fireEvent.click(screen.getByRole('button', { name: '项目配置' }));
    const configDialog = await screen.findByRole('dialog', { name: '项目配置' });
    fireEvent.click(await within(configDialog).findByRole('button', { name: '关联项目' }));

    const linkDialog = await screen.findByRole('dialog', { name: '关联项目' });
    expect(configDialog).toBeInTheDocument();
    expect((within(configDialog).getByRole('button', { name: '关闭' }) as HTMLButtonElement).disabled)
      .toBe(true);

    fireEvent.click(within(linkDialog).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '关联项目' })).toBeNull());
    expect(configDialog).toBeInTheDocument();
  });
});
