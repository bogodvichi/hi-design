// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceCollabContext } from '@open-design/contracts';

import { CreateGitRepositoryDialog } from '../../src/components/CreateGitRepositoryDialog';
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

    await screen.findByDisplayValue('main');
    expect(screen.getByText('管理个人可用的 Git 仓库分支。')).toBeTruthy();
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

    await screen.findByDisplayValue('main');
    expect(screen.queryByRole('tab', { name: '项目' })).toBeNull();
    expect(screen.queryByText('所属项目')).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/git-refs')))
      .toBe(false);
  });

  it('treats a configured personal repository branch as a duplicate', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/git/repository-options') {
        return Response.json({ ok: true, options: [personalRepository] });
      }
      if (
        url === '/api/git/remote-branches?url=https%3A%2F%2Fgitlab.example.com%2Fuser%2Fserver.git'
      ) {
        return Response.json({ ok: true, branches: ['main', 'feature/one'] });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const onClose = vi.fn();
    const onChanged = vi.fn();

    renderDialog({ onClose, onChanged });

    fireEvent.click(await screen.findByRole('button', { name: '添加仓库' }));
    fireEvent.change(screen.getByLabelText('仓库地址', { selector: '#git-repository-url-new' }), {
      target: { value: 'https://gitlab.example.com/user/server.git' },
    });
    const branchSelect = await waitFor(() => {
      const element = screen.getByLabelText('分支', { selector: '#git-repository-branch-new' }) as HTMLSelectElement;
      expect(element.disabled).toBe(false);
      return element;
    });
    fireEvent.change(branchSelect, { target: { value: 'main' } });

    expect(await screen.findByText('该仓库和分支已存在')).toBeTruthy();
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled)
      .toBe(true);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST'))
      .toHaveLength(0);
    expect(onChanged).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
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
    fireEvent.click(await screen.findByRole('button', { name: '添加仓库' }));
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/user/server.git' },
    });

    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(screen.getByText(message)).toBeTruthy();
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true);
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
    fireEvent.click(await screen.findByRole('button', { name: '添加仓库' }));
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/user/server.git' },
    });
    await act(() => vi.advanceTimersByTimeAsync(300));

    const branchSelect = screen.getByLabelText('分支') as HTMLSelectElement;
    expect(branchSelect.disabled).toBe(false);
    expect(branchSelect.value).toBe('');
    expect(branchSelect.options).toHaveLength(2);
    expect(branchSelect.options[1]?.value).toBe('feature/signed-in');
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
    fireEvent.click(await screen.findByRole('button', { name: '添加仓库' }));
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/user/server.git' },
    });
    await act(() => vi.advanceTimersByTimeAsync(300));

    const branchSelect = screen.getByLabelText('分支') as HTMLSelectElement;
    expect(branchSelect.disabled).toBe(true);
    expect(branchRequestCount).toBe(1);

    await act(async () => {
      fireEvent(window, new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(branchRequestCount).toBe(2);
    expect(branchSelect.disabled).toBe(false);
    expect(branchSelect.value).toBe('');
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

    fireEvent.click(await screen.findByRole('button', { name: '添加仓库' }));
    fireEvent.change(screen.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/user/server.git' },
    });
    const branchSelect = await waitFor(() => {
      const element = screen.getByLabelText('分支') as HTMLSelectElement;
      expect(element.disabled).toBe(false);
      return element;
    });
    fireEvent.change(branchSelect, { target: { value: 'feature/remote' } });

    const saveButton = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement;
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
    fireEvent.click(await screen.findByRole('button', { name: '添加仓库' }));
    fireEvent.change(screen.getByLabelText('仓库地址'), {
      target: { value: 'https://gitlab.example.com/user/server.git' },
    });

    const branchSelect = await waitFor(() => {
      const element = screen.getByLabelText('分支') as HTMLSelectElement;
      expect(element.disabled).toBe(false);
      return element;
    });
    fireEvent.change(branchSelect, { target: { value: 'main' } });
    expect((screen.getByLabelText('分支') as HTMLSelectElement).value).toBe('main');

    fireEvent.click(screen.getByRole('button', { name: '重新获取分支' }));
    await waitFor(() => {
      expect((screen.getByLabelText('分支') as HTMLSelectElement).value).toBe('');
    });
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled)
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
    fireEvent.click(await screen.findByRole('button', { name: '添加仓库' }));
    const urlInput = screen.getByLabelText('仓库地址', {
      selector: '#git-repository-url-new',
    }) as HTMLInputElement;
    vi.useFakeTimers();
    fireEvent.change(urlInput, { target: { value: repositoryUrl } });

    await act(() => vi.advanceTimersByTimeAsync(299));
    expect(urlInput.value).toBe(repositoryUrl);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(urlInput.value).toBe(derivedUrl);

    const branchSelect = screen.getByLabelText('分支', {
      selector: '#git-repository-branch-new',
    }) as HTMLSelectElement;
    expect(branchSelect.disabled).toBe(false);
    fireEvent.change(branchSelect, { target: { value: 'main' } });

    const saveButton = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement;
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
    fireEvent.click(await screen.findByRole('button', { name: '添加仓库' }));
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
    fireEvent.click(await screen.findByRole('button', { name: '编辑仓库 platform / aibuilder' }));

    const urlInput = screen.getByLabelText('仓库地址', {
      selector: '#git-repository-url-gitrepo-1',
    }) as HTMLInputElement;
    expect(urlInput.value).toBe(derivedUrl);
    await waitFor(() => {
      expect(fetchMock.mock.calls
        .map(([url]) => String(url))
        .filter((url) => url.startsWith('/api/git/remote-branches')))
        .toEqual([`/api/git/remote-branches?url=${encodeURIComponent(derivedUrl)}`]);
    });
  });
});
