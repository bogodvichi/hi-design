// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TeamSpaceView } from '../../src/components/TeamSpaceView';
import { TooltipLayer } from '../../src/components/TooltipLayer';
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

const roster = [
  { workspace_member_id: 'a', displayname: '陆可欣', role: 'guest', email: 'lu@example.com', created_at: '2026-02-02' },
  { workspace_member_id: 'member-1', displayname: '张佳雯', role: 'admin', email: 'zhang@example.com', created_at: '2026-01-01' },
  { workspace_member_id: 'b', displayname: '施立强', role: 'member', email: 'shi@example.com', created_at: '2026-12-29' },
  { workspace_member_id: 'owner', displayname: '林知夏', role: 'owner', email: 'lin@example.com', created_at: '2026-01-02' },
];

function renderMembers(members: typeof roster | (() => Promise<Response>) = roster, role = 'admin', people: { name: string; email: string; userDeptPath: string }[] = []) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/workspace/directory') return Response.json({ items: [{
      workspaceId: 'team-1', workspaceName: 'Design Team', workspaceType: 'team',
      workspaceMemberId: 'member-1', role, memberStatus: 'active', lifecycleState: 'active', workspaceKind: 'normal',
    }] });
    if (url === '/api/hdw/api/team/team-1/member/member-1') {
      return Response.json({ code: 0, data: { workspace_member_id: 'member-1', role } });
    }
    if (url === '/api/hdw/api/team/team-1/members') {
      return typeof members === 'function' ? members() : Response.json({ code: 0, data: { members } });
    }
    if (url === '/api/hik/uedro/userList') return Response.json({ ok: true, data: { list: people } });
    return Response.json({ code: 0, members: [] });
  });
  render(<I18nProvider initial="zh-CN"><TeamSpaceView teamId="team-1" tab="members" /><TooltipLayer /></I18nProvider>);
}

describe('project members', () => {
  it('shows the added member’s photo with their name before the directory poll', async () => {
    const avatar = '/api/hdw/api/community/avatar/' + 'a'.repeat(64);
    const added = { ...roster[2]!, avatar_url: avatar };
    renderMembers(vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 0, data: { members: [roster[1]] } }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { members: [roster[1], added] } })));
    await screen.findByText('张佳雯');

    fireEvent(window, new CustomEvent('hdw:members-updated', { detail: { teamId: 'team-1' } }));

    const row = (await screen.findByText('施立强')).closest('tr')!;
    expect(row.querySelector('img')).toHaveAttribute('src', avatar);
    expect(screen.getByText('张佳雯').closest('tr')?.querySelector('img')).toBeNull();
  });

  it('shows the matching account’s last two organization levels, never an email or a namesake’s path', async () => {
    renderMembers(roster, 'admin', [
      { name: '施立强', email: 'shi@other.example.com', userDeptPath: '其他部门' },
      { name: '施立强', email: 'SHI@example.com', userDeptPath: '产品中心\\研发效能部\\设计体系管理组' },
    ]);
    const department = await screen.findByText('研发效能部 / 设计体系管理组');
    expect(department.closest('tr')).toHaveTextContent('施立强');
    expect(screen.getByRole('table')).not.toHaveTextContent(/@|其他部门/);
    expect(screen.getByText('陆可欣').closest('td')).not.toHaveTextContent('研发效能部');
  });

  it('keeps filtering available to a read-only member without exposing management controls', async () => {
    renderMembers(roster.map(m => m.workspace_member_id === 'member-1' ? { ...m, role: 'member' } : m), 'member');
    await screen.findByText('张佳雯');
    expect(screen.queryByRole('button', { name: '添加成员' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: '操作' })).toBeNull();
    expect(screen.queryByRole('button', { name: /的角色|移除/ })).toBeNull();
    const trigger = screen.getByRole('button', { name: '筛选角色，全部角色' });
    fireEvent.click(trigger);
    const all = screen.getByRole('menuitemradio', { name: '全部角色 (4)' });
    expect(all).toHaveFocus();
    fireEvent.keyDown(all, { key: 'End' });
    const guest = screen.getByRole('menuitemradio', { name: '访客 (1)' });
    expect(guest).toHaveFocus();
    fireEvent.keyDown(guest, { key: 'Escape' });
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitemradio', { name: '成员 (2)' }));
    expect(screen.getAllByRole('row')).toHaveLength(3);
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('张佳雯我');
  });

  it('shows the sole owner once and keeps the Add action in the header', async () => {
    renderMembers([{ ...roster[1]!, role: 'owner' }], 'owner');
    expect(await screen.findByText('项目里目前只有你')).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(2);
    expect(screen.getByText('我').closest('tr')).toHaveTextContent('所有者');
    expect(screen.getByRole('button', { name: '添加成员' }).closest('header')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /移除/ })).toBeNull();
  });

  it('offers role descriptions on editable rows only and confirms removals by name', async () => {
    renderMembers([...roster, { ...roster[1]!, workspace_member_id: 'other', displayname: '李一' }]);
    await screen.findByText('李一');
    expect(screen.getAllByRole('button', { name: /的角色/ })).toHaveLength(2);
    const role = screen.getByRole('button', { name: '施立强的角色，成员' });
    fireEvent.click(role);
    expect(screen.getByText('可查看项目会话、发表评论、使用资料库')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('menuitem', { current: true })).toHaveFocus());
    fireEvent.click(screen.getByRole('menuitem', { name: /访客/ }));
    expect(await screen.findByRole('button', { name: '施立强的角色，访客' })).toBeInTheDocument();
    const remove = screen.getByRole('button', { name: '移除施立强' });
    fireEvent.pointerOver(remove);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('移除成员');
    fireEvent.click(remove);
    const dialog = await screen.findByRole('alertdialog', { name: '移除「施立强」？' });
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.getByText('施立强')).toBeInTheDocument();
    fireEvent.click(remove);
    fireEvent.click(screen.getByRole('button', { name: '确认移除' }));
    await waitFor(() => expect(screen.queryByText('施立强')).toBeNull());
  });

  it('distinguishes a failed load from an empty project and retries without duplicating Add', async () => {
    let resolve!: (response: Response) => void;
    const request = new Promise<Response>(done => { resolve = done; });
    renderMembers(vi.fn().mockReturnValueOnce(request).mockResolvedValueOnce(Response.json({ code: 0, data: { members: [] } })));
    expect(await screen.findByRole('status', { name: '正在加载成员' })).toBeInTheDocument();
    resolve(Response.json({ code: 500 }));
    expect(await screen.findByText('成员列表加载失败')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect(await screen.findByText('暂无项目成员')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '添加成员' }).closest('header')).toBeTruthy();
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('combines name or email search with the role filter and clears a no-match state', async () => {
    renderMembers();
    const tools = within((await screen.findByRole('tablist')).parentElement!);
    const search = await tools.findByRole('searchbox', { name: '搜索成员姓名' });
    expect(search).toHaveAttribute('placeholder', '搜索成员姓名');
    fireEvent.change(search, { target: { value: ' SHI@' } });
    expect(screen.getByText('施立强')).toBeInTheDocument();
    expect(screen.getByRole('table')).not.toHaveTextContent('@');
    expect(screen.getAllByRole('row')).toHaveLength(2);
    expect(tools.queryByRole('button', { name: '全部角色' })).toBeNull();
    const header = within(screen.getByRole('row', { name: /加入时间/ }));
    fireEvent.click(header.getByRole('button', { name: '筛选角色，全部角色' }));
    expect(screen.getByRole('menuitemradio', { name: '全部角色 (1)', checked: true })).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: '成员 (1)' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitemradio', { name: '访客 (0)' }));
    expect(screen.getByText('未找到匹配的成员')).toBeInTheDocument();
    expect(screen.getByText('试试其他姓名，或调整角色筛选。')).toBeInTheDocument();
    const active = header.getByRole('button', { name: '筛选角色，访客' });
    expect(active).toHaveTextContent('角色 · 访客');
    fireEvent.click(active);
    fireEvent.click(screen.getByRole('menuitemradio', { name: '成员 (1)' }));
    expect(screen.getByText('施立强')).toBeInTheDocument();
    fireEvent.click(header.getByRole('button', { name: '筛选角色，成员' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: '访客 (0)' }));
    fireEvent.click(screen.getByRole('button', { name: '清空筛选条件' }));
    expect(screen.getAllByRole('row')).toHaveLength(5);
    fireEvent.change(search, { target: { value: '佳' } });
    expect(screen.getByText('张佳雯')).toBeInTheDocument();
    expect(screen.getByRole('table').querySelector('mark')).toBeNull();
    fireEvent.click(tools.getByRole('button', { name: '清空搜索' }));
    expect(search).toHaveFocus();
    expect(screen.getAllByRole('row')).toHaveLength(5);
  });

  it('keeps the owner and me first when sorting a continuous roster by join date', async () => {
    renderMembers([...roster, ...Array.from({ length: 32 }, (_, i) => ({
      ...roster[2]!, workspace_member_id: String(i), displayname: '同事' + i, created_at: '2026-03-01',
    }))]);
    await screen.findByText('张佳雯');
    const rows = () => screen.getAllByRole('row').slice(1);
    expect(rows()).toHaveLength(36);
    expect(rows()[0]).toHaveTextContent('林知夏');
    expect(rows()[1]).toHaveTextContent('张佳雯我');
    const sort = screen.getByRole('button', { name: '加入时间' });
    fireEvent.click(sort);
    expect(rows()[2]).toHaveTextContent('施立强');
    expect(rows()[2]).toHaveTextContent('2026-12-29');
    fireEvent.click(sort);
    expect(rows()[0]).toHaveTextContent('林知夏');
    expect(rows()[1]).toHaveTextContent('张佳雯我');
    expect(rows()[2]).toHaveTextContent('陆可欣');
  });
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
