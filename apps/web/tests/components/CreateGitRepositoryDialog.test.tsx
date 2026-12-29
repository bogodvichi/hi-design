// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceCollabContext } from '@open-design/contracts';

import { CreateGitRepositoryDialog } from '../../src/components/CreateGitRepositoryDialog';
import { TooltipLayer } from '../../src/components/TooltipLayer';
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

const personalRepository = {
  id: 'gitrepo-1',
  workspaceId: 'shared-space-user',
  repositoryUrl: 'https://gitlab.example.com/user/server.git',
  branch: 'main',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function renderDialog(props: Partial<Parameters<typeof CreateGitRepositoryDialog>[0]> = {}) {
  return render(
    <I18nProvider initial="zh-CN">
      <CreateGitRepositoryDialog
        teamId={null}
        isTeamProject={false}
        workspaceContext={workspaceContext}
        onClose={vi.fn()}
        onChanged={vi.fn()}
        {...props}
      />
    </I18nProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('CreateGitRepositoryDialog', () => {
  it('groups SSH and HTTPS aliases, counts unique branches and keeps the full names accessible', async () => {
    const name = 'private-hik-designs-skills-enterprise-cross-platform-component-library';
    const branch = 'feature/cross-platform-component-library-accessibility-and-theme-synchronization';
    const repositoryUrl = `https://gitlab.example.com/user/${name}.git`;
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, options: [
      { ...personalRepository, repositoryUrl },
      { ...personalRepository, id: 'second', repositoryUrl: `git@gitlab.example.com:user/${name}.git`, branch },
    ] })));

    renderDialog();
    expect(await screen.findByText('已配置（仓库 · 1 分支 · 2）')).toBeTruthy();
    expect(screen.getByText(name).getAttribute('data-tooltip')).toBe(repositoryUrl);
    expect(screen.getByText(branch).getAttribute('data-tooltip')).toBe(branch);
    const manage = screen.getByRole('button', { name: '管理分支 ' + name });
    render(<TooltipLayer />);
    fireEvent.pointerOver(manage);
    expect(screen.getByRole('tooltip').textContent).toBe('管理分支');
    fireEvent.pointerOut(manage);
    for (const text of [name, 'gitlab.example.com/user', branch, 'main']) {
      const label = screen.getByText(text);
      Object.defineProperty(label, 'scrollWidth', { value: 180 });
      Object.defineProperty(label, 'clientWidth', { configurable: true, value: 180 });
      fireEvent.pointerOver(label);
      expect(screen.queryByRole('tooltip')).toBeNull();
      fireEvent.pointerOut(label);
      Object.defineProperty(label, 'clientWidth', { value: 100 });
      fireEvent.pointerOver(label);
      expect(screen.getByRole('tooltip').textContent).toBe(text === name ? repositoryUrl : text);
      fireEvent.pointerOut(label);
    }
    expect(screen.getAllByRole('button', { name: '关闭' })).toHaveLength(1);
  });

  it('shows repository actions and address hints above the app dialog', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).includes('remote-branches')
      ? Response.json({ ok: true, branches: ['main'] })
      : Response.json({ ok: true, options: [personalRepository] })));
    render(<TooltipLayer />);
    renderDialog();
    const modal = within(screen.getByRole('dialog').parentElement!);
    const expectHint = (name: string, text = name) => {
      const button = screen.getByRole('button', { name });
      fireEvent.pointerOver(button);
      expect(modal.getByRole('tooltip').textContent).toBe(text);
      fireEvent.pointerOut(button);
    };
    await screen.findByText('server');
    expectHint('管理分支 server', '管理分支');
    expectHint('移除仓库 server', '移除仓库');
    fireEvent.click(screen.getByRole('button', { name: '管理分支 server' }));
    await screen.findByRole('checkbox', { name: 'main' });
    expectHint('复制地址');
    expectHint('刷新分支');
  });

  it('disables refresh and its action hint until a repository address is ready', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).includes('remote-branches')
      ? Response.json({ ok: true, branches: ['main'] })
      : Response.json({ ok: true, options: [] })));
    render(<TooltipLayer />);
    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '添加 Git 仓库' }));
    const refresh = screen.getByRole('button', { name: '刷新分支' });
    expect(refresh).toBeDisabled();
    fireEvent.pointerOver(refresh);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerOut(refresh);
    vi.useFakeTimers();
    const address = screen.getByLabelText('仓库地址');
    fireEvent.change(address, { target: { value: personalRepository.repositoryUrl } });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(refresh).toBeEnabled();
    fireEvent.pointerOver(refresh);
    expect(screen.getByRole('tooltip').textContent).toBe('刷新分支');
    fireEvent.pointerOut(refresh);
    fireEvent.change(address, { target: { value: '' } });
    expect(refresh).toBeDisabled();
  });

  it('excludes the project scope when the current workspace is the shared space', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [personalRepository] });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderDialog({
      teamId: 'team-1',
      isTeamProject: true,
      workspaceName: 'Shared Space',
      workspaceContext: {
        ...workspaceContext,
        isSharedSpace: true,
      } as WorkspaceCollabContext,
    });

    await screen.findByText('main');
    expect(screen.queryByText('管理个人可用的 Git 仓库分支。')).toBeNull();
    expect(screen.queryByRole('tab', { name: '项目' })).toBeNull();
    expect(screen.queryByText('所属项目')).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/git-refs')))
      .toBe(false);
  });

  it('excludes the project scope for the default shared workspace', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [personalRepository] });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderDialog({
      teamId: 'team-1',
      isTeamProject: true,
      workspaceName: 'Shared Space',
      workspaceContext: {
        ...workspaceContext,
        isDefaultTeam: true,
      } as WorkspaceCollabContext,
    });

    await screen.findByText('main');
    expect(screen.queryByRole('tab', { name: '项目' })).toBeNull();
    expect(screen.queryByText('所属项目')).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/git-refs')))
      .toBe(false);
  });

  it('manages an existing SSH alias inline and only adds checked search matches', async () => {
    const saved: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith('/api/git/remote-branches?')) {
        return Response.json({ ok: true, branches: ['main', 'dev', 'feature/one', 'feature/two'] });
      }
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        saved.push(body);
        return Response.json({ ok: true, repository: { ...personalRepository, ...body, id: body.branch } });
      }
      return Response.json({ ok: true, options: [personalRepository] });
    }));
    const onChanged = vi.fn();
    renderDialog({ onChanged });
    fireEvent.click(await screen.findByRole('button', { name: '添加 Git 仓库' }));
    vi.useFakeTimers();
    const repositoryUrl = 'git@gitlab.example.com:user/server.git';
    fireEvent.change(screen.getByLabelText('仓库地址'), { target: { value: repositoryUrl } });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(screen.getByText('该仓库已添加')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'main', checked: true })).toBeTruthy();
    const save = screen.getByRole('button', { name: '保存更改' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'feature' } });
    expect(screen.getByText('feature/one')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'dev' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '全选' }));
    expect(screen.getByText('（3 / 4）')).toBeTruthy();
    await act(async () => { fireEvent.click(save); });
    expect(saved).toEqual([{ repositoryUrl, branch: 'feature/one' }, { repositoryUrl, branch: 'feature/two' }]);
    expect(screen.getByText('已配置（仓库 · 1 分支 · 3）')).toBeTruthy();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('keeps successful additions and retries only the failed branches', async () => {
    const writes: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith('/api/git/remote-branches?')) {
        return Response.json({ ok: true, branches: ['main', 'dev', 'release'] });
      }
      if (init?.method === 'POST') {
        const { branch } = JSON.parse(String(init.body));
        writes.push(branch);
        if (writes.length === 2) return Response.json({ ok: false }, { status: 500 });
        return Response.json({ ok: true, repository: { ...personalRepository, id: branch, branch } });
      }
      return Response.json({ ok: true, options: [] });
    }));
    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '添加 Git 仓库' }));
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText('仓库地址'), { target: { value: personalRepository.repositoryUrl } });
    await act(() => vi.advanceTimersByTimeAsync(300));
    fireEvent.click(screen.getByRole('button', { name: '全选' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '添加分支' })); });
    expect(screen.getAllByText('已添加')).toHaveLength(2);
    expect(screen.getByText('添加失败').closest('label')?.textContent).toContain('dev');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试失败分支' })); });
    expect(writes).toEqual(['main', 'dev', 'release', 'dev']);
    expect(screen.getByText('已配置（仓库 · 1 分支 · 3）')).toBeTruthy();
  });

  it('keeps the old branch until a replacement was added successfully', async () => {
    const methods: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('remote-branches')) {
        return Response.json({ ok: true, branches: ['main', 'dev'] });
      }
      if (!init?.method) return Response.json({ ok: true, options: [personalRepository] });
      methods.push(init.method);
      if (methods.length === 1) return Response.json({ ok: false }, { status: 500 });
      if (init.method === 'DELETE') return Response.json({ ok: true, deleted: true });
      return Response.json({ ok: true, repository: { ...personalRepository, id: 'new-id', branch: 'dev' } });
    }));
    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '管理分支 server' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'dev' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'main' }));
    const confirm = async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存更改' }));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '确认移除' })); });
    };
    await confirm();
    expect(methods).toEqual(['POST']);
    expect(screen.getByText('待移除')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('添加失败');
    await confirm();
    expect(methods).toEqual(['POST', 'POST', 'DELETE']);
    expect(screen.getByText('dev')).toBeTruthy();
    expect(screen.queryByText('main')).toBeNull();
  });

  it('lets users undo individual pending changes without clearing the branch search', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).includes('remote-branches')
      ? Response.json({ ok: true, branches: ['main', 'dev', 'release'] })
      : Response.json({ ok: true, options: [personalRepository] })));
    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '管理分支 server' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'dev' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'main' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'release' } });
    fireEvent.click(screen.getByRole('button', { name: '撤销移除 main' }));
    fireEvent.click(screen.getByRole('button', { name: '取消选择 dev' }));
    expect(screen.getByText('（1 / 3）')).toBeTruthy();
    expect(screen.getByDisplayValue('release')).toBeTruthy();
    expect((screen.getByRole('button', { name: '保存更改' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([
    ['GIT_HTTP_CREDENTIALS_REQUIRED', '本机 Git 缺少此仓库的 HTTPS 凭据。请配置凭据后重试。'],
    ['GIT_HTTP_AUTH_FAILED', 'Git 服务器拒绝了 HTTPS 凭据。请检查凭据是否有效、是否有仓库读取权限。'],
  ])('shows the HTTPS authentication error %s', async (error, message) => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [] });
      }
      return Response.json({ ok: false, error }, { status: 502 });
    }));

    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '添加 Git 仓库' }));
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/user/server.git' },
    });

    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(screen.getByText(message)).toBeTruthy();
    expect((screen.getByRole('button', { name: '添加分支' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('prompts for HTTPS credentials and loads branches without a manual refresh', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [] });
      }
      if (
        url === '/api/git/remote-branches?url=https%3A%2F%2Fgitlab.example.com%2Fuser%2Fserver.git'
      ) {
        return Response.json(
          { ok: false, error: 'GIT_HTTP_CREDENTIALS_REQUIRED' },
          { status: 502 },
        );
      }
      if (
        url === '/api/git/remote-branches?url=https%3A%2F%2Fgitlab.example.com%2Fuser%2Fserver.git&credentialPrompt=1'
      ) {
        return Response.json({ ok: true, branches: ['feature/signed-in'] });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '添加 Git 仓库' }));
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/user/server.git' },
    });
    await act(() => vi.advanceTimersByTimeAsync(300));

    expect(screen.getByRole('checkbox', { name: 'feature/signed-in', checked: false })).toBeTruthy();
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/git/remote-branches')))
      .toHaveLength(2);
  });

  it('refetches branches when the window regains focus after a credential error', async () => {
    let branchRequestCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [] });
      }
      if (
        url === '/api/git/remote-branches?url=https%3A%2F%2Fgitlab.example.com%2Fuser%2Fserver.git'
      ) {
        branchRequestCount += 1;
        return branchRequestCount === 1
          ? Response.json(
            { ok: false, error: 'GIT_HTTP_AUTH_FAILED' },
            { status: 502 },
          )
          : Response.json({ ok: true, branches: ['feature/recovered'] });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '添加 Git 仓库' }));
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/user/server.git' },
    });
    await act(() => vi.advanceTimersByTimeAsync(300));

    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(branchRequestCount).toBe(1);

    await act(async () => {
      fireEvent(window, new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(branchRequestCount).toBe(2);
    expect(screen.getByRole('checkbox', { name: 'feature/recovered', checked: false })).toBeTruthy();
  });

  it('creates a personal repository without closing the picker dialog', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!init?.method && url === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [] });
      }
      if (
        !init?.method
        && url === '/api/git/remote-branches?url=https%3A%2F%2Fgitlab.example.com%2Fuser%2Fserver.git'
      ) {
        return Response.json({ ok: true, branches: ['feature/remote'] });
      }
      if (init?.method === 'POST' && url === '/api/git/repository-options') {
        expect(JSON.parse(String(init?.body))).toEqual({
          repositoryUrl: 'https://gitlab.example.com/user/server.git',
          branch: 'feature/remote',
        });
        return Response.json({
          ok: true,
          repository: {
            ...personalRepository,
            id: 'gitrepo-2',
            branch: 'feature/remote',
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const onClose = vi.fn();
    const onChanged = vi.fn();

    renderDialog({ onClose, onChanged });

    fireEvent.click(await screen.findByRole('button', { name: '添加 Git 仓库' }));
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/user/server.git' },
    });
    await act(() => vi.advanceTimersByTimeAsync(300));
    fireEvent.click(screen.getByRole('checkbox', { name: 'feature/remote' }));

    const saveButton = screen.getByRole('button', { name: '添加分支' }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(saveButton);
    });

    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('clears a stale branch after refreshing remote branches', async () => {
    let branchRequestCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!init?.method && url === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [] });
      }
      if (
        !init?.method
        && url === '/api/git/remote-branches?url=https%3A%2F%2Fgitlab.example.com%2Fuser%2Fserver.git'
      ) {
        branchRequestCount += 1;
        return Response.json({
          ok: true,
          branches: branchRequestCount === 1 ? ['main'] : ['feature/next'],
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '添加 Git 仓库' }));
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/user/server.git' },
    });

    await act(() => vi.advanceTimersByTimeAsync(300));
    fireEvent.click(screen.getByRole('checkbox', { name: 'main' }));
    expect(screen.getByRole('checkbox', { name: 'main', checked: true })).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '刷新分支' })); });
    expect(screen.queryByRole('checkbox', { name: 'main' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'feature/next', checked: false })).toBeTruthy();
    expect((screen.getByRole('button', { name: '添加分支' }) as HTMLButtonElement).disabled)
      .toBe(true);
  });

  it('derives the .git suffix into the URL field before fetching branches', async () => {
    const repositoryUrl = 'https://iris.hikvision.com.cn/huidesign/platform/aibuilder';
    const derivedUrl = `${repositoryUrl}.git`;
    const savedBodies: unknown[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!init?.method && url === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [] });
      }
      if (url === `/api/git/remote-branches?url=${encodeURIComponent(derivedUrl)}`) {
        return Response.json({ ok: true, branches: ['main'] });
      }
      if (init?.method === 'POST' && url === '/api/git/repository-options') {
        savedBodies.push(JSON.parse(String(init.body)));
        return Response.json({
          ok: true,
          repository: {
            ...personalRepository,
            id: 'gitrepo-2',
            repositoryUrl: derivedUrl,
            branch: 'main',
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '添加 Git 仓库' }));
    const urlInput = screen.getByLabelText('仓库地址', {
      selector: '#git-repository-url-new',
    }) as HTMLInputElement;
    vi.useFakeTimers();
    fireEvent.change(urlInput, { target: { value: repositoryUrl } });

    await act(() => vi.advanceTimersByTimeAsync(299));
    expect(urlInput.value).toBe(repositoryUrl);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(urlInput.value).toBe(derivedUrl);

    fireEvent.click(screen.getByRole('checkbox', { name: 'main' }));

    const saveButton = screen.getByRole('button', { name: '添加分支' }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(saveButton);
    });

    expect(savedBodies).toEqual([{ repositoryUrl: derivedUrl, branch: 'main' }]);
  });

  it('drops the auto-derived suffix when typing continues behind it', async () => {
    const baseUrl = 'https://iris.hikvision.com.cn/huidesign/platform/aibuilder';
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [] });
      }
      if (url.startsWith('/api/git/remote-branches')) {
        return Response.json({ ok: true, branches: [] });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '添加 Git 仓库' }));
    const urlInput = screen.getByLabelText('仓库地址', {
      selector: '#git-repository-url-new',
    }) as HTMLInputElement;
    vi.useFakeTimers();
    fireEvent.change(urlInput, { target: { value: baseUrl } });
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(urlInput.value).toBe(`${baseUrl}.git`);

    fireEvent.change(urlInput, { target: { value: `${baseUrl}.git-web` } });
    expect(urlInput.value).toBe(`${baseUrl}-web`);
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(urlInput.value).toBe(`${baseUrl}-web.git`);

    const branchRequests = fetchMock.mock.calls
      .map(([url]) => String(url))
      .filter((url) => url.startsWith('/api/git/remote-branches'));
    expect(branchRequests).toEqual([
      `/api/git/remote-branches?url=${encodeURIComponent(`${baseUrl}.git`)}`,
      `/api/git/remote-branches?url=${encodeURIComponent(`${baseUrl}-web.git`)}`,
    ]);
  });

  it('derives the .git suffix when editing a stored repository URL', async () => {
    const repositoryUrl = 'https://iris.hikvision.com.cn/huidesign/platform/aibuilder';
    const derivedUrl = `${repositoryUrl}.git`;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [{ ...personalRepository, repositoryUrl }] });
      }
      if (url === `/api/git/remote-branches?url=${encodeURIComponent(derivedUrl)}`) {
        return Response.json({ ok: true, branches: ['main'] });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '管理分支 aibuilder' }));

    const urlInput = screen.getByLabelText('仓库地址') as HTMLInputElement;
    expect(urlInput.value).toBe(derivedUrl);
    await waitFor(() => {
      expect(fetchMock.mock.calls
        .map(([url]) => String(url))
        .filter((url) => url.startsWith('/api/git/remote-branches')))
        .toEqual([`/api/git/remote-branches?url=${encodeURIComponent(derivedUrl)}`]);
    });
  });
});
