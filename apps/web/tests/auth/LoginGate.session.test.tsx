// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LoginGate } from '../../src/auth/LoginGate';
import { AUTH_STATUS_REFRESH_EVENT, checkAuthStatus } from '../../src/auth/auth';

vi.mock('../../src/auth/auth', async (original) => ({
  ...await original<typeof import('../../src/auth/auth')>(),
  checkAuthStatus: vi.fn(),
}));
vi.mock('../../src/auth/lanz-account', () => ({ loadLanzAccount: async () => null }));
vi.mock('../../src/analytics/provider', () => ({ useAppVersion: () => 'test' }));
vi.mock('../../src/components/UpdaterPopup', () => ({ UpdaterPopup: () => null }));

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.removeAttribute('data-od-app-mounted');
  vi.mocked(checkAuthStatus).mockReset().mockResolvedValue({ ok: true, username: 'synthetic-user' });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('data-od-app-mounted');
  vi.useRealTimers();
});

async function mount() {
  render(<LoginGate><div>Authenticated workbench</div></LoginGate>);
  await act(async () => {});
}

it('signals desktop readiness as soon as the first-launch login form mounts', async () => {
  vi.mocked(checkAuthStatus).mockResolvedValueOnce({ ok: false });
  await mount();
  expect(screen.getByRole('button', { name: '登录' })).toBeTruthy();
  expect(screen.queryByText('Authenticated workbench')).toBeNull();
  expect(document.documentElement.getAttribute('data-od-app-mounted')).toBe('1');
});

it.each([false, true])('prefills the last successful username after reopening with remember=%s', async (remember) => {
  vi.mocked(checkAuthStatus).mockResolvedValue({ ok: false });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ username: 'synthetic-user' })));
  await mount();
  fireEvent.change(screen.getByRole('textbox', { name: '用户名' }), { target: { value: ' synthetic-user ' } });
  fireEvent.change(screen.getByLabelText('密 码'), { target: { value: 'synthetic-password' } });
  if (remember) fireEvent.click(screen.getByRole('checkbox', { name: '记住登录状态' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '登录' })); });
  expect(fetch).toHaveBeenCalledWith('/api/auth/login', expect.objectContaining({
    body: JSON.stringify({ username: 'synthetic-user', password: 'synthetic-password' }),
  }));
  expect(localStorage.getItem('open-design:auth-session') !== null).toBe(remember);

  cleanup();
  sessionStorage.clear();
  localStorage.removeItem('open-design:auth-session');
  await mount();
  expect((screen.getByRole('textbox', { name: '用户名' }) as HTMLInputElement).value).toBe('synthetic-user');
  expect((screen.getByLabelText('密 码') as HTMLInputElement).value).toBe('');
  expect((screen.getByRole('checkbox', { name: '记住登录状态' }) as HTMLInputElement).checked).toBe(false);
  expect(Object.values(localStorage).join('')).not.toContain('synthetic-password');
});

it('keeps the last successful username when a different account fails to log in', async () => {
  localStorage.setItem('open-design:last-login-username', 'previous-user');
  vi.mocked(checkAuthStatus).mockResolvedValue({ ok: false });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
  await mount();
  fireEvent.change(screen.getByRole('textbox', { name: '用户名' }), { target: { value: 'other-user' } });
  fireEvent.change(screen.getByLabelText('密 码'), { target: { value: 'synthetic-password' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '登录' })); });
  expect(screen.getByText('用户名或密码错误')).toBeTruthy();
  cleanup();
  await mount();
  expect((screen.getByRole('textbox', { name: '用户名' }) as HTMLInputElement).value).toBe('previous-user');
});

it('does not signal desktop readiness while the initial session check is pending', async () => {
  let finishCheck!: (result: Awaited<ReturnType<typeof checkAuthStatus>>) => void;
  vi.mocked(checkAuthStatus).mockImplementationOnce(() => new Promise(resolve => { finishCheck = resolve; }));
  await mount();
  expect(screen.queryByRole('button', { name: '登录' })).toBeNull();
  expect(document.documentElement.hasAttribute('data-od-app-mounted')).toBe(false);
  await act(async () => { finishCheck({ ok: false }); });
  expect(screen.getByRole('button', { name: '登录' })).toBeTruthy();
  expect(document.documentElement.getAttribute('data-od-app-mounted')).toBe('1');
});

it('returns to the OA login form immediately when a workspace rejection confirms OA expiry', async () => {
  await mount();
  expect(screen.getByText('Authenticated workbench')).toBeTruthy();
  vi.mocked(checkAuthStatus).mockResolvedValue({ ok: false });
  await act(async () => { window.dispatchEvent(new Event(AUTH_STATUS_REFRESH_EVENT)); });
  expect(screen.queryByText('Authenticated workbench')).toBeNull();
  expect(screen.getByRole('button', { name: '登录' })).toBeTruthy();
});

it('retains the workbench on a temporary OA outage and retries verification', async () => {
  await mount();
  vi.mocked(checkAuthStatus).mockResolvedValueOnce({ ok: false, error: 'unavailable' });
  await act(async () => { window.dispatchEvent(new Event(AUTH_STATUS_REFRESH_EVENT)); });
  expect(screen.getByText('Authenticated workbench')).toBeTruthy();
  const reads = vi.mocked(checkAuthStatus).mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(checkAuthStatus).toHaveBeenCalledTimes(reads + 1);
});

it('retries a startup outage without falsely displaying the login form', async () => {
  vi.mocked(checkAuthStatus).mockResolvedValueOnce({ ok: false, error: 'unavailable' });
  await mount();
  expect(screen.queryByRole('button', { name: '登录' })).toBeNull();
  expect(document.documentElement.hasAttribute('data-od-app-mounted')).toBe(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(screen.getByText('Authenticated workbench')).toBeTruthy();
});

it('ignores an old successful verification after a newer check has rejected the session', async () => {
  await mount();
  let finishOld!: (result: Awaited<ReturnType<typeof checkAuthStatus>>) => void;
  vi.mocked(checkAuthStatus).mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
  await act(async () => { window.dispatchEvent(new Event(AUTH_STATUS_REFRESH_EVENT)); });
  vi.mocked(checkAuthStatus).mockResolvedValueOnce({ ok: false });
  await act(async () => { window.dispatchEvent(new Event(AUTH_STATUS_REFRESH_EVENT)); });
  await act(async () => { finishOld({ ok: true, username: 'synthetic-user' }); });
  expect(screen.queryByText('Authenticated workbench')).toBeNull();
  expect(screen.getByRole('button', { name: '登录' })).toBeTruthy();
});
