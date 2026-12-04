// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../src/i18n';
import { NewTeamModal } from '../../src/components/NewTeamModal';

vi.mock('../../src/components/PersonPicker', () => ({
  PersonPicker: ({
    selected,
    onChange,
    onDuplicate,
  }: {
    selected: { name: string }[];
    onChange: (members: { name: string }[]) => void;
    onDuplicate?: () => void;
  }) => (
    <div data-testid="member-picker">
      <div>{selected.map((person) => person.name).join(',')}</div>
      <button type="button" onClick={() => onChange([{ name: 'Alice' }])}>
        Add member
      </button>
      <button type="button" onClick={() => onDuplicate?.()}>
        Duplicate member
      </button>
    </div>
  ),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const rows = Array.from({ length: 7 }, (_, index) => ({
  projId: index === 0 ? 'IR-ID-1' : undefined,
  projNum: `IR-${index + 1}`,
  projName: index === 6 ? '核心平台项目' : `项目${index + 1}`,
}));

function storeAuthenticatedSession(username = 'alice') {
  sessionStorage.setItem('open-design:auth-session', JSON.stringify({
    version: 1,
    username,
    userInfo: {},
    loginAt: 1,
  }));
}

function selectIrdmsTab() {
  fireEvent.click(screen.getByRole('tab', { name: 'IRDMS项目' }));
}

function renderModal() {
  const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) === '/api/hik/irdms/teamGroupTree') {
      return Response.json({ ok: true, data: { members: [] } });
    }
    expect(String(url)).toBe('/api/hik/irdms/projectList');
    const body = JSON.parse(String(init?.body)) as { searchText: string };
    return Response.json({
      ok: true,
      data: {
        rows: body.searchText === '核心' ? [rows[6]!] : body.searchText ? [] : rows,
      },
    });
  });
  vi.stubGlobal('fetch', fetchMock);

  render(
    <I18nProvider initial="zh-CN">
      <NewTeamModal open onClose={() => {}} />
    </I18nProvider>,
  );
  return fetchMock;
}

describe('NewTeamModal IRDMS picker', () => {
  it('shows at most six projects on focus with the number-name format', async () => {
    renderModal();

    selectIrdmsTab();
    fireEvent.focus(screen.getByPlaceholderText('搜索IRDMS项目'));
    const dropdown = await screen.findByRole('listbox', { name: '项目名称' });
    expect(await within(dropdown).findByText('（IR-1）项目1')).toBeTruthy();
    expect(within(dropdown).getByText('（IR-6）项目6')).toBeTruthy();
    expect(within(dropdown).queryByText('（IR-7）核心平台项目')).toBeNull();
    expect(within(dropdown).getAllByRole('option')).toHaveLength(6);
  });

  it('debounces search, ignores older responses and renders the selected project as a chip', async () => {
    vi.useFakeTimers();
    const fetchMock = renderModal();
    selectIrdmsTab();
    const input = screen.getByPlaceholderText('搜索IRDMS项目');

    fireEvent.focus(input);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText('（IR-1）项目1')).toBeVisible();

    let resolveOldSearch!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => { resolveOldSearch = resolve; }));
    fireEvent.change(input, { target: { value: '旧查询' } });
    await act(() => vi.advanceTimersByTimeAsync(299));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    const oldRequest = fetchMock.mock.calls.at(-1)?.[1];
    expect(JSON.parse(String(oldRequest?.body)).searchText).toBe('旧查询');

    fireEvent.change(input, { target: { value: '核心' } });
    expect(oldRequest?.signal?.aborted).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(300));
    const [, init] = fetchMock.mock.calls.at(-1)!;
    expect(JSON.parse(String(init?.body))).toEqual({ searchText: '核心', page: 1, rows: 6 });
    await act(async () => {
      resolveOldSearch(Response.json({ ok: true, data: { rows: [rows[0]] } }));
    });
    expect(screen.queryByText('（IR-1）项目1')).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: '（IR-7）核心平台项目' }));
    expect(screen.getByText('（IR-7）核心平台项目')).toBeTruthy();
    expect(screen.queryByRole('listbox')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '清除已选项目' }));
    expect(screen.getByPlaceholderText('搜索IRDMS项目')).toHaveFocus();
  });

  it('loads the first page alongside association metadata and shows linked projects as unavailable', async () => {
    storeAuthenticatedSession();
    let resolveTeams!: (response: Response) => void;
    const teams = new Promise<Response>((resolve) => { resolveTeams = resolve; });
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const requestUrl = String(url);
      if (requestUrl === '/api/hdw/api/team/my?username=alice') return teams;
      if (requestUrl === '/api/hik/irdms/projectList') {
        return Response.json({ ok: true, data: { rows: rows.slice(0, 6) } });
      }
      throw new Error(`Unexpected request: ${requestUrl}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <NewTeamModal open onClose={() => {}} />
      </I18nProvider>,
    );

    selectIrdmsTab();
    const input = screen.getByPlaceholderText('搜索IRDMS项目');
    const projectListCalls = () => fetchMock.mock.calls.filter(([url]) => (
      String(url) === '/api/hik/irdms/projectList'
    ));
    await waitFor(() => expect(projectListCalls()).toHaveLength(1));

    fireEvent.focus(input);
    resolveTeams(Response.json({
      code: 0,
      data: { teams: [{ irdms_project_id: 'IR-ID-1' }, { irdms_project_id: 'IR-3' }] },
    }));
    const dropdown = screen.getByRole('listbox', { name: '项目名称' });
    const linkedOption = await within(dropdown).findByRole('option', { name: /IR-1/ });
    expect(linkedOption).toHaveTextContent('已关联');
    expect(linkedOption).toBeDisabled();
    fireEvent.click(linkedOption);
    expect(input).toBeVisible();
    expect(within(dropdown).getAllByRole('option')).toHaveLength(6);

    expect(within(dropdown).queryByRole('option', { selected: true })).toBeNull();
    const pointerOption = within(dropdown).getByRole('option', { name: /IR-5/ });
    fireEvent.pointerMove(pointerOption);
    expect(within(dropdown).queryByRole('option', { selected: true })).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input).toBeVisible();

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(within(dropdown).getByRole('option', { name: /IR-2/, selected: true })).toBeVisible();

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(within(dropdown).getByRole('option', { name: /IR-4/, selected: true })).toBeVisible();
    fireEvent.pointerMove(pointerOption);
    expect(within(dropdown).queryByRole('option', { selected: true })).toBeNull();

    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(within(dropdown).getByRole('option', { name: /IR-6/, selected: true })).toBeVisible();
    fireEvent.blur(input);
    fireEvent.focus(input);
    expect(screen.queryByRole('option', { selected: true })).toBeNull();
    expect(projectListCalls()).toHaveLength(1);
  });

  it('keeps the picker unavailable until association metadata can be loaded on retry', async () => {
    storeAuthenticatedSession();
    let associationRequests = 0;
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url) === '/api/hik/irdms/projectList') {
        return Response.json({ ok: true, data: { rows } });
      }
      expect(String(url)).toBe('/api/hdw/api/team/my?username=alice');
      associationRequests += 1;
      if (associationRequests > 1) return Response.json({ code: 0, data: { teams: [] } });
      return Response.json(
        { code: -1, msg: 'FAIL', error: 'temporary failure' },
        { status: 500 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <NewTeamModal open onClose={() => {}} />
      </I18nProvider>,
    );

    selectIrdmsTab();
    fireEvent.focus(screen.getByPlaceholderText('搜索IRDMS项目'));
    const retry = await screen.findByRole('button', { name: 'IRDMS项目加载失败，请重试。' });
    expect(screen.queryByRole('option')).toBeNull();
    fireEvent.click(retry);
    expect(await screen.findByRole('option', { name: /IR-1/ })).toBeEnabled();
    expect(associationRequests).toBe(2);
  });

  it('defaults to the first tab for normal projects and allows duplicate names', () => {
    const fetchMock = renderModal();

    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['普通项目', 'IRDMS项目']);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(fetchMock).not.toHaveBeenCalled();
    const input = screen.getByPlaceholderText('请输入项目名称');
    fireEvent.change(input, { target: { value: '重复项目名称' } });

    expect(screen.queryByText('项目名称已存在，请更换。')).toBeNull();
    expect(screen.getByRole('button', { name: '创建' })).not.toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '清除输入' }));
    expect(input).toHaveValue('');
    expect(screen.getByRole('button', { name: '创建' })).toBeDisabled();
  });

  it('links empty IRDMS results to the normal-project tab', async () => {
    renderModal();
    selectIrdmsTab();
    const input = screen.getByPlaceholderText('搜索IRDMS项目');

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'missing' } });
    const createOtherLink = await screen.findByText('创建为普通项目');
    fireEvent.click(createOtherLink);

    expect(screen.getByRole('tab', { name: '普通项目' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByPlaceholderText('请输入项目名称')).toBeTruthy();
  });

  it('sends the selected IRDMS project number with the create payload', async () => {
    sessionStorage.setItem('open-design:auth-session', JSON.stringify({
      version: 1,
      username: 'alice',
      userInfo: {
        displayName: 'Alice',
        email: 'alice@example.com',
        empid: 'HZ200001',
      },
      loginAt: 1,
    }));
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === '/api/hdw/api/team/my?username=alice') {
        return Response.json({ code: 0, data: { teams: [] } });
      }
      if (String(url) === '/api/hik/irdms/projectList') {
        return Response.json({ ok: true, data: { rows: rows.slice(0, 1) } });
      }
      if (String(url) === '/api/hik/irdms/projectInfo') {
        return Response.json({ ok: true, data: { introDuction: '项目描述' } });
      }
      if (String(url) === '/api/hik/irdms/teamGroupTree') {
        return Response.json({
          ok: true,
          data: {
            members: [{
              id: 'HZ200001',
              name: 'Alice',
              englishName: 'alice',
              chineseName: 'Alice',
              email: 'alice@example.com',
              groupName: '前端组',
              locked: true,
              source: 'irdms',
            }, {
              id: 'HZ20071508',
              name: '王诗源',
              englishName: 'wangshiyuan',
              chineseName: '王诗源',
              email: 'wangshiyuan@example.com',
              groupName: '前端组',
              locked: true,
              source: 'irdms',
            }],
          },
        });
      }
      return Response.json({
        code: 0,
        msg: 'SUCCESS',
        data: {
          workspace_id: 'new-workspace',
          workspace_name: '项目1',
          workspace_member_id: 'member-1',
          member_count: 1,
          irdms_project_id: 'IR-1',
          workspace_kind: 'irdms',
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <NewTeamModal open onClose={() => {}} />
      </I18nProvider>,
    );

    selectIrdmsTab();
    const input = screen.getByPlaceholderText('搜索IRDMS项目');
    fireEvent.focus(input);
    fireEvent.click((await screen.findByRole('listbox')).querySelector('button[role="option"]')!);

    await waitFor(() => {
      expect((screen.getByLabelText('项目描述') as HTMLTextAreaElement).value).toBe('项目描述');
    });
    await waitFor(() => {
      expect(screen.getByTestId('member-picker').textContent).toContain('王诗源');
    });
    expect(screen.queryByText('Alice')).toBeNull();
    expect(screen.getByText('项目成员 (1)')).toBeTruthy();
    const createButton = screen.getByRole('button', { name: '创建' });
    await waitFor(() => {
      expect(createButton).not.toBeDisabled();
    });
    fireEvent.click(createButton);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(5);
    });
    const createCall = fetchMock.mock.calls.find(([url]) => String(url) === '/api/hdw/api/team/add');
    expect(createCall).toBeTruthy();
    const [, createInit] = createCall!;
    expect(JSON.parse(String(createInit?.body))).toEqual(expect.objectContaining({
      workspace_name: '项目1',
      irdms_project_id: 'IR-1',
      irdms_project_num: 'IR-1',
      description: '项目描述',
      owner_username: 'alice',
      owner_displayname: 'Alice',
      owner_email: 'alice@example.com',
      members: [{
        username: 'wangshiyuan',
        displayname: '王诗源',
        email: 'wangshiyuan@example.com',
      }],
    }));
  });

  it('waits for the caller to activate the created workspace before resetting', async () => {
    sessionStorage.setItem('open-design:auth-session', JSON.stringify({
      version: 1,
      username: 'alice',
      loginAt: 1,
    }));
    let releaseActivation: (() => void) | null = null;
    const activation = new Promise<void>((resolve) => {
      releaseActivation = resolve;
    });
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url) === '/api/hdw/api/team/my?username=alice') {
        return Response.json({ code: 0, data: { teams: [] } });
      }
      if (String(url) === '/api/hik/irdms/projectList') {
        return Response.json({ ok: true, data: { rows: rows.slice(0, 1) } });
      }
      if (String(url) === '/api/hik/irdms/projectInfo') {
        return Response.json({ ok: true, data: { introDuction: '项目描述' } });
      }
      return Response.json({
        code: 0,
        data: {
          workspace_id: 'new-workspace',
          workspace_name: '项目1',
          workspace_member_id: 'member-1',
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const onClose = vi.fn();
    const onCreated = vi.fn(() => activation);

    render(
      <I18nProvider initial="zh-CN">
        <NewTeamModal open onClose={onClose} onCreated={onCreated} />
      </I18nProvider>,
    );

    selectIrdmsTab();
    const input = screen.getByPlaceholderText('搜索IRDMS项目');
    fireEvent.focus(input);
    fireEvent.click((await screen.findByRole('listbox')).querySelector('button[role="option"]')!);
    const createButton = screen.getByRole('button', { name: '创建' });
    await waitFor(() => {
      expect(createButton).not.toBeDisabled();
    });
    fireEvent.click(createButton);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(5);
    });
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText('项目描述')).toBeTruthy();

    releaseActivation!();
    await waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('fills and locks the description from the selected IRDMS project', async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === '/api/hik/irdms/projectList') {
        return Response.json({ ok: true, data: { rows: rows.slice(0, 1) } });
      }
      expect(String(url)).toBe('/api/hik/irdms/projectInfo');
      expect(JSON.parse(String(init?.body))).toEqual({ irdmsProjectId: 'IR-1' });
      return Response.json({ ok: true, data: { introDuction: '  IRDMS intro  ' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <NewTeamModal open onClose={() => {}} />
      </I18nProvider>,
    );

    selectIrdmsTab();
    const input = screen.getByPlaceholderText('搜索IRDMS项目');
    fireEvent.focus(input);
    fireEvent.click((await screen.findByRole('listbox')).querySelector('button[role="option"]')!);

    const textarea = screen.getByLabelText('项目描述') as HTMLTextAreaElement;
    await waitFor(() => {
      expect(textarea.value).toBe('IRDMS intro');
    });
    expect(textarea.readOnly).toBe(true);

    fireEvent.change(textarea, { target: { value: 'manual text' } });
    expect(textarea.value).toBe('IRDMS intro');

    fireEvent.click(screen.getByRole('button', { name: '清除已选项目' }));
    expect(textarea.value).toBe('');
    expect(textarea.readOnly).toBe(false);
  });

  it('caches description and members separately for each tab', () => {
    renderModal();
    selectIrdmsTab();

    fireEvent.change(screen.getByLabelText('项目描述'), {
      target: { value: 'IRDMS description' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add member' }));
    expect(screen.getByText('Alice')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: '普通项目' }));
    expect((screen.getByLabelText('项目描述') as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByText('Alice')).toBeNull();
    fireEvent.change(screen.getByLabelText('项目描述'), {
      target: { value: 'Other description' },
    });

    selectIrdmsTab();
    expect((screen.getByLabelText('项目描述') as HTMLTextAreaElement).value).toBe('IRDMS description');
    expect(screen.getByText('Alice')).toBeTruthy();
  });

  it('allows the description to be edited when the IRDMS description is empty', async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url) === '/api/hik/irdms/projectList') {
        return Response.json({ ok: true, data: { rows: rows.slice(0, 1) } });
      }
      expect(String(url)).toBe('/api/hik/irdms/projectInfo');
      return Response.json({ ok: true, data: { introDuction: '  ' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <NewTeamModal open onClose={() => {}} />
      </I18nProvider>,
    );

    selectIrdmsTab();
    const input = screen.getByPlaceholderText('搜索IRDMS项目');
    fireEvent.focus(input);
    fireEvent.click((await screen.findByRole('listbox')).querySelector('button[role="option"]')!);

    const textarea = screen.getByLabelText('项目描述') as HTMLTextAreaElement;
    await waitFor(() => {
      expect(textarea.readOnly).toBe(false);
    });

    fireEvent.change(textarea, { target: { value: 'Manual description' } });
    expect(textarea.value).toBe('Manual description');
  });

  it('loads editable IRDMS members from the team group tree', async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === '/api/hik/irdms/projectList') {
        return Response.json({ ok: true, data: { rows: rows.slice(0, 1) } });
      }
      if (String(url) === '/api/hik/irdms/projectInfo') {
        return Response.json({ ok: true, data: { introDuction: '' } });
      }
      if (String(url) === '/api/hik/irdms/teamGroupTree') {
        expect(JSON.parse(String(init?.body))).toEqual({ irdmsProjectId: 'IR-1', field: '' });
        return Response.json({
          ok: true,
          data: {
            members: [
              {
                id: 'HZ20071508',
                name: '王诗源',
                englishName: 'wangshiyuan',
                chineseName: '王诗源',
                groupName: '前端组',
                locked: true,
                source: 'irdms',
              },
              {
                id: 'HZ20071509',
                name: '李工程',
                englishName: 'ligongcheng',
                chineseName: '李工程',
                groupName: '前端组',
                locked: true,
                source: 'irdms',
              },
            ],
          },
        });
      }
      return Response.json({
        code: 0,
        data: { workspace_id: 'new-workspace', workspace_name: '项目1' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <NewTeamModal open onClose={() => {}} />
      </I18nProvider>,
    );

    selectIrdmsTab();
    const input = screen.getByPlaceholderText('搜索IRDMS项目');
    fireEvent.focus(input);
    fireEvent.click((await screen.findByRole('listbox')).querySelector('button[role="option"]')!);

    await waitFor(() => {
      const memberText = screen.getByTestId('member-picker').textContent ?? '';
      expect(memberText).toContain('王诗源');
      expect(memberText).toContain('李工程');
    });
    expect(screen.getByText('项目成员 (2)')).toBeTruthy();
    expect(screen.getByText('可继续添加成员，所有成员都可移除。')).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/api/hik/irdms/teamGroupTree')).toHaveLength(1);
  });

  it('shows a hint when a duplicate member is rejected', () => {
    renderModal();

    fireEvent.click(screen.getByRole('button', { name: 'Add member' }));
    expect(screen.getByText('项目成员 (1)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate member' }));

    expect(screen.getByText('该成员已添加。')).toBeTruthy();
  });

  it('changes IRDMS projects without carrying over the previous description or members', async () => {
    let resolveChangedDescription!: (response: Response) => void;
    const changedDescription = new Promise<Response>((resolve) => {
      resolveChangedDescription = resolve;
    });
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const requestUrl = String(url);
      if (requestUrl === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: { workspace_name: '项目1', irdms_project_id: 'IR-1' },
        });
      }
      if (requestUrl === '/api/hik/irdms/projectList') {
        return Response.json({ ok: true, data: { rows: rows.slice(0, 2) } });
      }
      if (requestUrl === '/api/hik/irdms/projectInfo') {
        const body = JSON.parse(String(init?.body)) as { irdmsProjectId: string };
        if (body.irdmsProjectId === 'IR-2') return changedDescription;
        return Response.json({
          ok: true,
          data: {
            projName: body.irdmsProjectId === 'IR-1' ? '项目1' : '项目2',
            introDuction: body.irdmsProjectId === 'IR-1' ? '旧项目描述' : '',
          },
        });
      }
      if (requestUrl === '/api/hik/irdms/teamGroupTree') {
        const body = JSON.parse(String(init?.body)) as { irdmsProjectId: string };
        return Response.json({
          ok: true,
          data: {
            members: [{
              id: body.irdmsProjectId === 'IR-1' ? 'member-old' : 'member-new',
              name: body.irdmsProjectId === 'IR-1' ? 'Alice' : 'Bob',
              englishName: body.irdmsProjectId === 'IR-1' ? 'alice' : 'bob',
              email: body.irdmsProjectId === 'IR-1'
                ? 'alice@example.com'
                : 'bob@example.com',
            }],
          },
        });
      }
      if (requestUrl === '/api/hdw/api/team/change-irdms') {
        return Response.json({
          code: 0,
          data: {
            changed: true,
            member_count: 1,
            irdms_project_id: 'IR-2',
            workspace_kind: 'irdms',
          },
        });
      }
      throw new Error(`Unexpected request: ${requestUrl}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <NewTeamModal
          open
          mode="change"
          workspaceId="team-1"
          operatorMemberId="member-1"
          onClose={() => {}}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole('heading', { name: '更换项目' })).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();

    const input = screen.getByPlaceholderText('搜索IRDMS项目');
    await waitFor(() => expect(input).not.toBeDisabled());
    expect(fetchMock.mock.calls.some(([, init]) => (
      String(init?.body) === JSON.stringify({ irdmsProjectId: 'IR-1' })
    ))).toBe(false);
    fireEvent.focus(input);
    const listbox = await screen.findByRole('listbox');
    expect(await within(listbox).findByRole('option', { name: /IR-1.*已关联/ })).toBeDisabled();
    expect(within(listbox).getAllByRole('option')).toHaveLength(2);

    fireEvent.click(within(listbox).getByText('（IR-2）项目2'));
    const description = screen.getByLabelText('项目描述') as HTMLTextAreaElement;
    const changeButton = screen.getByRole('button', { name: '更换' });
    await waitFor(() => {
      expect(description.value).toBe('');
      expect(screen.getByTestId('member-picker').textContent).toContain('Bob');
    });
    expect(screen.getByText('本次导入名单 (1)')).toBeVisible();
    expect(screen.getByText('保留现有成员及其角色，只添加尚未加入的人。')).toBeVisible();
    expect(changeButton).toBeDisabled();

    resolveChangedDescription(Response.json({ ok: true, data: { introDuction: '' } }));
    await waitFor(() => expect(changeButton).not.toBeDisabled());
    fireEvent.click(changeButton);

    const changeCall = await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => String(url) === '/api/hdw/api/team/change-irdms');
      expect(call).toBeTruthy();
      return call!;
    });
    expect(JSON.parse(String(changeCall[1]?.body))).toEqual({
      workspace_id: 'team-1',
      operator_member_id: 'member-1',
      workspace_name: '项目1',
      irdms_project_id: 'IR-2',
      irdms_project_num: 'IR-2',
      description: '',
      members: [{
        username: 'bob',
        displayname: 'Bob',
        email: 'bob@example.com',
      }],
    });
  });

  it('keeps a custom project name when changing IRDMS projects', async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const requestUrl = String(url);
      if (requestUrl === '/api/hdw/api/team/team-1') {
        return Response.json({
          code: 0,
          data: { workspace_name: '自定义名称', irdms_project_id: 'IR-1' },
        });
      }
      if (requestUrl === '/api/hik/irdms/projectList') {
        return Response.json({ ok: true, data: { rows: rows.slice(0, 2) } });
      }
      if (requestUrl === '/api/hik/irdms/projectInfo') {
        const body = JSON.parse(String(init?.body)) as { irdmsProjectId: string };
        return Response.json({
          ok: true,
          data: {
            projName: body.irdmsProjectId === 'IR-1' ? '项目1' : '项目2',
            introDuction: body.irdmsProjectId === 'IR-1' ? '旧项目描述' : '新项目描述',
          },
        });
      }
      if (requestUrl === '/api/hik/irdms/teamGroupTree') {
        return Response.json({ ok: true, data: { members: [] } });
      }
      if (requestUrl === '/api/hdw/api/team/change-irdms') {
        return Response.json({
          code: 0,
          data: {
            changed: true,
            member_count: 0,
            irdms_project_id: 'IR-2',
            workspace_kind: 'irdms',
          },
        });
      }
      throw new Error(`Unexpected request: ${requestUrl}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <NewTeamModal
          open
          mode="change"
          workspaceId="team-1"
          currentName="自定义名称"
          operatorMemberId="member-1"
          onClose={() => {}}
        />
      </I18nProvider>,
    );

    const input = screen.getByPlaceholderText('搜索IRDMS项目');
    await waitFor(() => expect(input).not.toBeDisabled());
    fireEvent.focus(input);
    const listbox = await screen.findByRole('listbox');
    fireEvent.click(within(listbox).getByText('（IR-2）项目2').closest('button[role="option"]')!);

    const changeButton = screen.getByRole('button', { name: '更换' });
    await waitFor(() => expect(changeButton).not.toBeDisabled());
    fireEvent.click(changeButton);

    const changeCall = await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => String(url) === '/api/hdw/api/team/change-irdms');
      expect(call).toBeTruthy();
      return call!;
    });
    expect(JSON.parse(String(changeCall[1]?.body))).toEqual(expect.objectContaining({
      workspace_name: '自定义名称',
      irdms_project_id: 'IR-2',
      irdms_project_num: 'IR-2',
      description: '新项目描述',
    }));
    expect(fetchMock.mock.calls.some(([, init]) => (
      String(init?.body) === JSON.stringify({ irdmsProjectId: 'IR-1' })
    ))).toBe(false);
  });

  it('links a normal project using its saved name without showing type tabs', async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const requestUrl = String(url);
      if (requestUrl === '/api/hdw/api/team/team-1') {
        return Response.json({ code: 0, data: { workspace_name: '自定义名称' } });
      }
      if (requestUrl === '/api/hik/irdms/projectList') {
        return Response.json({ ok: true, data: { rows: rows.slice(0, 1) } });
      }
      if (requestUrl === '/api/hik/irdms/projectInfo') {
        return Response.json({ ok: true, data: { introDuction: '' } });
      }
      if (requestUrl === '/api/hik/irdms/teamGroupTree') {
        return Response.json({ ok: true, data: { members: [] } });
      }
      if (requestUrl === '/api/hdw/api/team/link-irdms') {
        return Response.json({
          code: 0,
          data: {
            linked: true,
            member_count: 0,
            irdms_project_id: 'IR-1',
            workspace_kind: 'irdms',
          },
        });
      }
      throw new Error(`Unexpected request: ${requestUrl}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nProvider initial="zh-CN">
        <NewTeamModal
          open
          mode="link"
          workspaceId="team-1"
          currentName="目录里的旧名称"
          operatorMemberId="member-1"
          onClose={() => {}}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole('heading', { name: '关联项目' })).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();

    const input = screen.getByPlaceholderText('搜索IRDMS项目');
    await waitFor(() => expect(input).toBeEnabled());
    fireEvent.focus(input);
    fireEvent.click((await screen.findByRole('listbox')).querySelector('button[role="option"]')!);

    const linkButton = screen.getByRole('button', { name: '关联' });
    await waitFor(() => expect(linkButton).not.toBeDisabled());
    expect(screen.getByText('本次导入名单 (0)')).toBeVisible();
    fireEvent.click(linkButton);

    const linkCall = await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => String(url) === '/api/hdw/api/team/link-irdms');
      expect(call).toBeTruthy();
      return call!;
    });
    expect(JSON.parse(String(linkCall[1]?.body))).toEqual(expect.objectContaining({
      workspace_id: 'team-1',
      operator_member_id: 'member-1',
      workspace_name: '自定义名称',
      irdms_project_id: 'IR-1',
      irdms_project_num: 'IR-1',
      description: '',
      members: [],
    }));
  });
});
