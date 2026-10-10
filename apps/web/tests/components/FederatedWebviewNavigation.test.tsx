// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiResearchWorkspaceFrame } from '../../src/components/AiResearchWorkspaceFrame';
import type { Route } from '../../src/router';

vi.mock('@open-design/host', () => ({ isOpenDesignHostAvailable: () => true }));
vi.mock('../../src/i18n', () => ({ useT: () => (key: string) => key }));
const route: Route = { kind: 'external', resourceKey: 'ai-research-workbench', title: 'AI research', url: 'https://drw.hikvision.com/' };
const ticket = 'https://drw.hikvision.com/api/auth/platform?ticket=opaque';
const fakeResponse = () => new Response(JSON.stringify({ launchUrl: ticket, expiresIn: 60 }), { status: 200 });
function navigation(element: HTMLElement, type: string, url: string, isMainFrame = true) {
  fireEvent(element, Object.assign(new Event(type), { url, isMainFrame }));
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('AI research webview SSO navigation', () => {
  it('silently reopens the ordinary login page after sso_invalid and never retries SSO', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => fakeResponse());
    const { getByTestId, queryByRole } = render(<AiResearchWorkspaceFrame route={route} />);
    const guest = getByTestId('ai-research-workspace-frame');
    await waitFor(() => expect(guest.getAttribute('src')).toBe(ticket));
    navigation(guest, 'did-start-navigation', ticket);
    navigation(guest, 'did-redirect-navigation', 'https://drw.hikvision.com/login?err=sso_invalid');
    expect(guest.getAttribute('src')).toBe(route.url);
    fireEvent(guest, new Event('did-finish-load'));
    expect(guest.style.visibility).toBe('visible');
    expect(getByTestId('ai-research-workspace-frame-shell').getAttribute('data-auth-state')).toBe('failed');
    expect(queryByRole('status')).toBeNull();
    expect(queryByRole('button')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('ignores unrelated subframe and cross-origin login navigations', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => fakeResponse());
    const { getByTestId } = render(<AiResearchWorkspaceFrame route={route} />);
    const guest = getByTestId('ai-research-workspace-frame');
    await waitFor(() => expect(guest.getAttribute('src')).toBe(ticket));
    navigation(guest, 'did-start-navigation', ticket);
    navigation(guest, 'did-navigate', 'https://drw.hikvision.com/login?err=sso_invalid', false);
    navigation(guest, 'did-navigate', 'https://other.example/login?err=sso_invalid');
    expect(getByTestId('ai-research-workspace-frame-shell').getAttribute('data-auth-state')).toBe('callback');
  });

  it('focus inside the native login page silently cancels a pending SSO request', () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise(() => {}));
    const { getByTestId, queryByRole } = render(<AiResearchWorkspaceFrame route={route} />);
    const guest = getByTestId('ai-research-workspace-frame');
    const signal = fetch.mock.calls[0]![1]!.signal as AbortSignal;
    fireEvent(guest, new Event('did-finish-load'));
    fireEvent.focus(guest);
    expect(signal.aborted).toBe(true);
    expect(guest.getAttribute('src')).toBe(route.url);
    expect(getByTestId('ai-research-workspace-frame-shell').getAttribute('data-auth-state')).toBe('manual');
    expect(queryByRole('status')).toBeNull();
  });

  it('does not reload a login form after focus when a callback already loaded', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => fakeResponse());
    const { getByTestId } = render(<AiResearchWorkspaceFrame route={route} />);
    const guest = getByTestId('ai-research-workspace-frame');
    Object.assign(guest, { getURL: () => 'https://drw.hikvision.com/login' });
    await waitFor(() => expect(guest.getAttribute('src')).toBe(ticket));
    fireEvent(guest, new Event('did-finish-load'));
    const assigned = guest.getAttribute('src');
    fireEvent.focus(guest);
    expect(guest.getAttribute('src')).toBe(assigned);
    expect(getByTestId('ai-research-workspace-frame-shell').getAttribute('data-auth-state')).toBe('manual');
  });

  it('a stalled SSO callback silently falls back to the native login page', async () => {
    vi.useFakeTimers();
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => fakeResponse());
    const { getByTestId, queryByRole } = render(<AiResearchWorkspaceFrame route={route} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const guest = getByTestId('ai-research-workspace-frame');
    expect(guest.getAttribute('src')).toBe(ticket);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(getByTestId('ai-research-workspace-frame-shell').getAttribute('data-auth-state')).toBe('failed');
    expect(guest.getAttribute('src')).toBe(route.url);
    expect(queryByRole('status')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(guest.style.visibility).toBe('visible');
  });
});
