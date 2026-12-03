// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EntryNavRail, resetWorkspaceDirectoryCache } from '../../src/components/EntryNavRail';
import { LoginGate } from '../../src/auth/LoginGate';
import { AUTH_STATUS_REFRESH_EVENT } from '../../src/auth/auth';
import { I18nProvider } from '../../src/i18n';

const originalFetch = globalThis.fetch;
const sessionKey = 'open-design:auth-session';
const usernameKey = 'open-design:last-login-username';

function teamContext(): WorkspaceCollabContext {
  return {
    workspaceId: 'ws-team',
    workspaceType: 'team',
    workspaceMemberId: 'wm-1',
    role: 'owner',
    memberStatus: 'active',
    lifecycleState: 'active',
    billingState: 'active',
    planId: 'team_plus',
    displayName: 'Leaf',
    seatSummary: { seatLimit: 5, usedSeats: 1, availableSeats: 4, isSeatFull: false },
    permissions: { canInviteMembers: true, canViewWorkspaceSettings: true },
    workspaceSettingsUrl: 'https://web.example.com/console/settings?workspaceId=ws-team',
  } as unknown as WorkspaceCollabContext;
}

async function renderRail() {
  render(
    <I18nProvider initial="zh-CN">
      <LoginGate>
        <EntryNavRail
          view="home"
          onViewChange={() => {}}
          onNewProject={() => {}}
          open
          context={teamContext()}
          billing={null}
        />
      </LoginGate>
    </I18nProvider>,
  );
  await screen.findByTestId('entry-nav-account');
}

function stubFetch(onLogout: () => Promise<Response>) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url === '/api/auth/valid') {
      return Response.json({ ok: true, username: 'synthetic-user', userInfo: {} });
    }
    if (url === '/api/auth/logout' && init?.method === 'POST') {
      return onLogout();
    }
    if (url.endsWith('/api/integrations/vela/status')) {
      return new Response(
        JSON.stringify({ loggedIn: true, profile: 'prod', configPath: '/x', user: { id: 'u', email: 'leaf@example.com' } }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ items: [] }), { status: 200 });
  });
}

function openAccountMenuAndClickSignOut() {
  fireEvent.click(screen.getByTestId('entry-nav-account'));
  fireEvent.click(screen.getByRole('menuitem', { name: /退出登录/ }));
}

beforeEach(() => {
  resetWorkspaceDirectoryCache();
  const session = JSON.stringify({ version: 1, username: 'synthetic-user', loginAt: 1 });
  sessionStorage.setItem(sessionKey, session);
  localStorage.setItem(sessionKey, session);
  localStorage.setItem(usernameKey, 'synthetic-user');
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  sessionStorage.removeItem(sessionKey);
  localStorage.removeItem(sessionKey);
  localStorage.removeItem(usernameKey);
  resetWorkspaceDirectoryCache();
  vi.restoreAllMocks();
});

describe('EntryNavRail account menu sign-out confirm (recvqgMWpJZqhL)', () => {
  it('clicking 退出登录 opens the confirm dialog without logging out; cancel closes it untouched', async () => {
    const logout = vi.fn(async () => Response.json({ ok: true }));
    globalThis.fetch = stubFetch(logout);

    await renderRail();
    openAccountMenuAndClickSignOut();

    expect(screen.getByTestId('sign-out-confirm-dialog')).toBeTruthy();
    expect(logout).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('sign-out-confirm-cancel'));
    expect(screen.queryByTestId('sign-out-confirm-dialog')).toBeNull();
    expect(logout).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(sessionKey)).not.toBeNull();
  });

  it('opens the login form during logout and enables submission after the server responds', async () => {
    let finishLogout!: (response: Response) => void;
    const logout = vi.fn(() => new Promise<Response>(resolve => { finishLogout = resolve; }));
    const fetchStub = stubFetch(logout);
    globalThis.fetch = fetchStub;

    await renderRail();
    let finishOldCheck!: (response: Response) => void;
    fetchStub.mockImplementationOnce(() => new Promise(resolve => { finishOldCheck = resolve; }));
    window.dispatchEvent(new Event(AUTH_STATUS_REFRESH_EVENT));

    openAccountMenuAndClickSignOut();
    fireEvent.click(screen.getByTestId('sign-out-confirm-accept'));

    expect(logout).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('sign-out-confirm-dialog')).toBeNull();
    expect(screen.queryByTestId('entry-nav-account')).toBeNull();
    expect(sessionStorage.getItem(sessionKey)).toBeNull();
    expect(localStorage.getItem(sessionKey)).toBeNull();
    expect((screen.getByRole('textbox', { name: '用户名' }) as HTMLInputElement).value).toBe('synthetic-user');
    const password = screen.getByLabelText('密 码') as HTMLInputElement;
    expect(password.value).toBe('');
    fireEvent.change(password, { target: { value: 'new-password' } });
    expect((screen.getByRole('button', { name: '正在退出…' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(password.form!);
    expect(fetch).not.toHaveBeenCalledWith('/api/auth/login', expect.anything());

    await act(async () => {
      finishOldCheck(Response.json({ ok: true, username: 'synthetic-user', userInfo: {} }));
    });
    expect(sessionStorage.getItem(sessionKey)).toBeNull();
    expect(screen.queryByTestId('entry-nav-account')).toBeNull();

    await act(async () => { finishLogout(Response.json({ ok: true })); });
    expect((screen.getByRole('button', { name: '登录' }) as HTMLButtonElement).disabled).toBe(false);
    expect(password.value).toBe('new-password');
  });

  it('keeps the workbench closed and allows retry when the daemon rejects logout', async () => {
    const logout = vi.fn(async () => Response.json({ ok: true }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }));
    globalThis.fetch = stubFetch(logout);
    await renderRail();
    openAccountMenuAndClickSignOut();
    fireEvent.click(screen.getByTestId('sign-out-confirm-accept'));

    expect((await screen.findByRole('alert')).textContent).toContain('退出登录失败');
    expect(screen.queryByTestId('entry-nav-account')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重试退出' }));
    expect(await screen.findByRole('button', { name: '登录' })).toBeTruthy();
    expect(logout).toHaveBeenCalledTimes(2);
  });
});
