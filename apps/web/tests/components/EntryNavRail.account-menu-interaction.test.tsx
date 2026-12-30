// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { installMockOpenDesignHost } from '@open-design/host/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EntryNavRail, resetWorkspaceDirectoryCache } from '../../src/components/EntryNavRail';
import { I18nProvider } from '../../src/i18n';
import { registerNavigationGuard } from '../../src/router';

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
  } as unknown as WorkspaceCollabContext;
}

function renderRail() {
  return render(
    <I18nProvider initial="zh-CN">
      <EntryNavRail
        view="home"
        onViewChange={() => {}}
        onNewProject={() => {}}
        open
        context={teamContext()}
        billing={null}
      />
    </I18nProvider>,
  );
}

function stubFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/messages?')) {
        return Response.json({ messages: [], nextCursor: null, unreadCount: 0 });
      }
      if (url.includes('/status')) return Response.json({ loggedIn: false });
      return Response.json({ items: [] });
    }),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  resetWorkspaceDirectoryCache();
  stubFetch();
});

afterEach(() => {
  cleanup();
  resetWorkspaceDirectoryCache();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function advancePastHoverClose() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(220);
  });
}

describe('EntryNavRail account menu interaction state', () => {
  it('waits for edits before an F5 reload and coalesces F5 with tray requests', async () => {
    const forceReload = vi.fn(async () => ({ ok: true as const }));
    let fromTray: (() => void) | undefined;
    const restore = installMockOpenDesignHost({ host: {
      browser: { forceReload },
      tray: {
        setRecentProjects: vi.fn(), subscribeOpenProject: () => () => {},
        subscribeForceReload: listener => {
          fromTray = listener;
          return () => { fromTray = undefined; };
        },
      },
    } });
    let finishSave!: (ok: boolean) => void;
    const save = new Promise<boolean>(resolve => { finishSave = resolve; });
    const guard = vi.fn(() => save);
    const unregister = registerNavigationGuard(guard);
    try {
      const view = renderRail();
      await act(async () => {
        fireEvent.keyDown(window, { code: 'F5', key: 'F5' });
      });
      expect(fromTray).toBeDefined();
      act(() => { fromTray!(); });
      expect(guard).toHaveBeenCalledOnce();
      expect(forceReload).not.toHaveBeenCalled();
      await act(async () => finishSave(true));
      expect(forceReload).toHaveBeenCalledOnce();
      view.unmount();
      expect(fromTray).toBeUndefined();
    } finally { unregister(); restore(); }
  });

  it('keeps the current document when a tray reload cannot save edits and allows a retry', async () => {
    const forceReload = vi.fn(async () => ({ ok: true as const }));
    let fromTray!: () => void;
    const restore = installMockOpenDesignHost({ host: {
      browser: { forceReload },
      tray: {
        setRecentProjects: vi.fn(), subscribeOpenProject: () => () => {},
        subscribeForceReload: listener => { fromTray = listener; return () => {}; },
      },
    } });
    const unregister = registerNavigationGuard(() => false);
    try {
      renderRail();
      await act(async () => fromTray());
      expect(forceReload).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toHaveTextContent('修改未保存');
      unregister();
      await act(async () => fromTray());
      expect(forceReload).toHaveBeenCalledOnce();
    } finally { unregister(); restore(); }
  });

  it('force reloads directly through F5 and keeps both troubleshooting rows out of the avatar menu', async () => {
    const forceReload = vi.fn(async () => ({ ok: true as const }));
    const restore = installMockOpenDesignHost({ host: {
      browser: { forceReload },
    } });
    try {
      renderRail();
      const trigger = screen.getByTestId('entry-nav-account');
      fireEvent.click(trigger);
      expect(screen.queryByRole('menuitem', { name: '开发者工具' })).toBeNull();
      expect(screen.queryByRole('menuitem', { name: '强制刷新' })).toBeNull();
      await act(async () => {
        fireEvent.keyDown(window, { code: 'F5', key: 'F5' });
      });
      expect(forceReload).toHaveBeenCalledOnce();
    } finally { restore(); }
  });

  it('reports F5 reload failures', async () => {
    const restore = installMockOpenDesignHost({ host: {
      browser: { forceReload: async () => ({ ok: false, reason: 'Reload unavailable' }) },
    } });
    try {
      renderRail();
      await act(async () => {
        fireEvent.keyDown(window, { code: 'F5', key: 'F5' });
      });
      expect(screen.getByText('无法强制刷新')).toBeInTheDocument();
      expect(screen.queryByRole('menu')).toBeNull();
    } finally { restore(); }
  });

  it('toggles developer tools with F12 without opening the avatar menu', async () => {
    const toggle = vi.fn(async () => ({ ok: true as const }));
    const restore = installMockOpenDesignHost({ host: { developerTools: { open: async () => ({ ok: true }), toggle } } });
    try {
      renderRail();
      await act(async () => {
        fireEvent.keyDown(window, { code: 'F12', key: 'F12' });
      });
      expect(toggle).toHaveBeenCalledOnce();
      expect(screen.getByTestId('entry-nav-account')).toHaveAttribute('aria-expanded', 'false');
    } finally { restore(); }
  });

  it('does not intercept function keys on older desktop hosts', () => {
    const restore = installMockOpenDesignHost();
    try {
      renderRail();
      fireEvent.keyDown(window, { code: 'F5', key: 'F5' });
      fireEvent.keyDown(window, { code: 'F12', key: 'F12' });
      expect(screen.queryByText('无法强制刷新')).toBeNull();
      expect(screen.queryByText('无法切换开发者工具')).toBeNull();
    } finally { restore(); }
  });

  it('reports native developer tools failures', async () => {
    const restore = installMockOpenDesignHost({ host: {
      developerTools: {
        open: async () => ({ ok: false, reason: 'Open unavailable' }),
        toggle: async () => ({ ok: false, reason: 'Tools unavailable' }),
      },
    } });
    try {
      renderRail();
      await act(async () => {
        fireEvent.keyDown(window, { code: 'F12', key: 'F12' });
      });
      expect(screen.getByText('无法切换开发者工具')).toBeInTheDocument();
      expect(screen.queryByRole('menu')).toBeNull();
    } finally { restore(); }
  });
  it('pins a hover-open menu when the avatar is clicked', async () => {
    renderRail();
    const trigger = screen.getByTestId('entry-nav-account');

    fireEvent.mouseEnter(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    fireEvent.mouseLeave(trigger.closest('.entry-nav-rail__account') as HTMLElement);
    await advancePastHoverClose();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
  });

  it('still closes a hover-only menu after the pointer leaves', async () => {
    renderRail();
    const trigger = screen.getByTestId('entry-nav-account');

    fireEvent.mouseEnter(trigger);
    fireEvent.mouseLeave(trigger.closest('.entry-nav-rail__account') as HTMLElement);
    await advancePastHoverClose();

    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('treats a second avatar click as an explicit close', () => {
    renderRail();
    const trigger = screen.getByTestId('entry-nav-account');

    fireEvent.mouseEnter(trigger);
    fireEvent.click(trigger);
    fireEvent.click(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('does not treat focus loss as a close action after a click pins the menu', () => {
    renderRail();
    const trigger = screen.getByTestId('entry-nav-account');

    fireEvent.mouseEnter(trigger);
    fireEvent.click(trigger);
    fireEvent.blur(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
  });

  it.each([
    ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
    ['an outside press', () => fireEvent.pointerDown(document.body)],
  ])('keeps %s as an explicit close action', (_label, close) => {
    renderRail();
    const trigger = screen.getByTestId('entry-nav-account');

    fireEvent.mouseEnter(trigger);
    fireEvent.click(trigger);
    close();

    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps selecting a menu item as an explicit close action', () => {
    const onOpenSettings = vi.fn();
    render(
      <I18nProvider initial="zh-CN">
        <EntryNavRail
          view="home"
          onViewChange={() => {}}
          onNewProject={() => {}}
          onOpenSettings={onOpenSettings}
          open
          context={teamContext()}
          billing={null}
        />
      </I18nProvider>,
    );
    const trigger = screen.getByTestId('entry-nav-account');
    fireEvent.mouseEnter(trigger);
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole('menuitem', { name: '设置' }));

    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });
});
