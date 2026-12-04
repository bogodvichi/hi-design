// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TeamSpaceView } from '../../src/components/TeamSpaceView';
import { I18nProvider } from '../../src/i18n';

vi.mock('../../src/components/ProjectConfigDialog', () => ({
  ProjectConfigDialog: ({ onLinkProject }: { onLinkProject: () => void }) => (
    <div role="dialog" aria-label="项目配置">
      <button type="button" onClick={onLinkProject}>关联项目</button>
    </div>
  ),
}));

vi.mock('../../src/components/NewTeamModal', () => ({
  NewTeamModal: ({
    open,
    mode,
    onCreated,
  }: {
    open: boolean;
    mode: 'create' | 'change' | 'link';
    onCreated?: (result: {
      workspace_id: string;
      workspace_name: string;
      member_count: number;
      irdms_project_id: string | null;
      workspace_kind: 'irdms' | 'normal';
    }) => void | Promise<void>;
  }) => open ? (
    <div role="dialog" aria-label={mode === 'link' ? '关联项目表单' : '更换项目表单'}>
      <button
        type="button"
        onClick={() => {
          void onCreated?.({
            workspace_id: 'team-1',
            workspace_name: 'Design Team',
            member_count: 2,
            irdms_project_id: 'irdms-2',
            workspace_kind: 'irdms',
          });
        }}
      >
        确认关联
      </button>
    </div>
  ) : null,
}));

vi.mock('../../src/auth/auth', async (original) => ({
  ...await original<typeof import('../../src/auth/auth')>(),
  getStoredUsername: () => 'owner',
}));

vi.mock('../../src/utils/deterministicId', async (original) => ({
  ...await original<typeof import('../../src/utils/deterministicId')>(),
  getTeamMemberId: async () => 'member-1',
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TeamSpaceView project mutations', () => {
  it('refreshes the member list after linking an IRDMS project', async () => {
    let memberRequestCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/workspace/directory') {
        return Response.json({
          items: [{
            workspaceId: 'team-1',
            workspaceName: 'Design Team',
            workspaceType: 'team',
            workspaceMemberId: 'member-1',
            role: 'owner',
            memberStatus: 'active',
            lifecycleState: 'active',
            workspaceKind: 'normal',
          }],
        });
      }
      if (url === '/api/hdw/api/team/team-1/member/member-1') {
        return Response.json({
          code: 0,
          data: { workspace_member_id: 'member-1', role: 'owner' },
        });
      }
      if (url === '/api/hdw/api/team/team-1/members') {
        memberRequestCount += 1;
        return Response.json({
          code: 0,
          data: {
            members: [
              {
                workspace_member_id: 'member-1',
                displayname: 'Original Member',
                email: 'original@example.com',
                role: 'owner',
                created_at: '2026-01-01T00:00:00.000Z',
              },
              ...memberRequestCount > 1
                ? [{
                    workspace_member_id: 'member-2',
                    displayname: 'Supplemented Member',
                    email: 'supplemented@example.com',
                    role: 'member',
                    created_at: '2026-01-02T00:00:00.000Z',
                  }]
                : [],
            ],
          },
        });
      }
      return Response.json({ code: 0, data: { folders: [], projects: [] }, projects: [] });
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = (active: boolean) => (
      <I18nProvider initial="zh-CN">
        <TeamSpaceView teamId="team-1" tab="members" active={active} />
      </I18nProvider>
    );
    const { rerender } = render(view(true));

    expect(await screen.findByText('Original Member')).toBeInTheDocument();
    expect(screen.queryByText('Supplemented Member')).toBeNull();

    fireEvent.click(await screen.findByRole('button', { name: '项目配置' }));
    const projectConfig = screen.getByRole('dialog', { name: '项目配置' });
    expect(projectConfig.parentElement).toBe(document.body);
    fireEvent.click(await screen.findByRole('button', { name: '关联项目' }));
    const linkProject = screen.getByRole('dialog', { name: '关联项目表单' });
    expect(linkProject.parentElement).toBe(document.body);

    rerender(view(false));
    expect(projectConfig).not.toBeInTheDocument();
    expect(linkProject).not.toBeInTheDocument();

    rerender(view(true));
    fireEvent.click(await screen.findByRole('button', { name: '确认关联' }));

    expect(await screen.findByText('Supplemented Member')).toBeInTheDocument();
    await waitFor(() => expect(memberRequestCount).toBeGreaterThanOrEqual(2));
  });
});
