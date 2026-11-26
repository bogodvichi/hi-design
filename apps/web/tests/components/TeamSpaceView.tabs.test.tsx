// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamSpaceView } from '../../src/components/TeamSpaceView';
import { I18nProvider } from '../../src/i18n';
import { useRoute } from '../../src/router';

vi.mock('../../src/auth/auth', async (original) => ({ ...await original<typeof import('../../src/auth/auth')>(), getStoredUsername: () => 'teammate' }));
vi.mock('../../src/utils/deterministicId', async (original) => ({ ...await original<typeof import('../../src/utils/deterministicId')>(), getTeamMemberId: async () => 'member-1' }));

function RoutedTeamSpace() {
  const route = useRoute();
  if (route.kind !== 'home' || route.view !== 'team-space') return null;
  return <TeamSpaceView teamId={route.teamId} tab={route.tab} />;
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/hdw/api/workspaces/team-1/overview') {
      return Response.json({ items: [], sources: [], revision: 0, folderSequence: 0, role: 'owner', canEdit: true });
    }
    if (url === '/api/hdw/api/workspaces/team-1/overview/sources') return Response.json({ nodes: [] });
    if (url === '/api/workspace/directory') {
      return Response.json({ items: [{
        workspaceId: 'team-1', workspaceName: 'Design Team', workspaceType: 'team',
        workspaceMemberId: 'member-1', role: 'owner', memberStatus: 'active',
        lifecycleState: 'active', isDefaultTeam: false,
      }] });
    }
    if (url === '/api/hdw/api/team/team-1/member/member-1') return Response.json({ code: 0, data: { workspace_member_id: 'member-1', role: 'owner' } });
    if (url === '/api/workspace/members') {
      return Response.json({ members: [{
        memberId: 'member-1', displayName: 'Design teammate', role: 'member',
        avatarUrl: 'https://cdn.example.test/avatar.png',
      }] });
    }
    if (url === '/api/hdw/api/team/team-1/members') {
      return Response.json({ code: 0, data: { members: [{
        workspace_member_id: 'member-1', displayname: 'Design teammate',
        email: 'teammate@example.test', role: 'member', created_at: '2026-01-01',
      }] } });
    }
    return Response.json({ code: 0, data: { folders: [], projects: [] }, projects: [] });
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
  localStorage.clear();
});

describe('team space tab navigation', () => {
  it('keeps library upload in the header, opens folder creation from its dialog and clears actions when switching tabs', async () => {
    window.history.replaceState(null, '', '/team/team-1/library');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);
    const upload = await screen.findByRole('button', { name: 'Upload materials' });
    const header = upload.closest('header');
    expect(header).not.toBeNull();
    expect(within(header!).queryByRole('button', { name: 'New folder' })).toBeNull();
    expect(within(screen.getByTestId('workspace-library-panel')).queryByRole('button', { name: 'Upload materials' })).toBeNull();
    const tabRow = screen.getByRole('tablist').parentElement!;
    expect(within(tabRow).getByRole('searchbox')).toBeTruthy();
    expect(within(screen.getByTestId('workspace-library-panel')).queryByRole('searchbox')).toBeNull();
    fireEvent.click(upload);
    const uploadDialog = within(await screen.findByRole('dialog', { name: 'Upload materials' }));
    fireEvent.click(uploadDialog.getByRole('combobox', { name: 'Save to' }));
    expect(uploadDialog.getByRole('tree', { name: 'Save to' })).toBeTruthy();
    fireEvent.click(uploadDialog.getByRole('button', { name: 'Create folder in Library (root)' }));
    expect(uploadDialog.getByRole('textbox', { name: 'Folder name' })).toBeTruthy();
    fireEvent.click(uploadDialog.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Members' }));
    expect(screen.queryByRole('button', { name: 'Upload materials' })).toBeNull();
    expect(within(tabRow).queryByRole('searchbox')).toBeNull();
    expect(await screen.findByRole('button', { name: 'Invite member' })).toBeTruthy();
  });

  it.each(['skill', 'mcp'])('redirects the retired %s team tab to Community', async (tab) => {
    window.history.replaceState(null, '', `/team/team-1/${tab}`);
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);
    await waitFor(() => expect(window.location.pathname).toBe(`/square/${tab}`));
    expect(screen.queryByRole('tab', { name: /Skill|MCP/i })).toBeNull();
  });

  it.each(['library', 'deliverables'])('keeps Members selected after switching from %s', async (tab) => {
    window.history.replaceState(null, '', `/team/team-1/${tab}`);
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);

    const tabLabel = tab === 'library' ? 'Library' : 'Deliverables preview';
    const resourceTab = await screen.findByRole('tab', { name: tabLabel });
    expect(resourceTab.getAttribute('aria-selected')).toBe('true');
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'Members' }));
    });

    expect(window.location.pathname).toBe('/team/team-1/members');
    expect(screen.getByRole('tab', { name: 'Members' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Tasks' }).getAttribute('aria-selected')).toBe('false');
    expect(await screen.findByText('Design teammate')).toBeTruthy();
  });

  it('opens the library and deliverables directly from their routes', async () => {
    window.history.replaceState(null, '', '/team/team-1/library');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);

    expect(await screen.findByTestId('workspace-library-panel')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Library' }).getAttribute('aria-selected')).toBe('true');

    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'Deliverables preview' }));
    });

    expect(window.location.pathname).toBe('/team/team-1/deliverables');
    expect(screen.getByTestId('workspace-overview-panel')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Deliverables preview' }).getAttribute('aria-selected')).toBe('true');
  });

  it('shows tab-specific header actions for managers', async () => {
    window.history.replaceState(null, '', '/team/team-1');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);

    await screen.findByRole('button', { name: 'New task' });
    expect(screen.getByRole('button', { name: 'New group' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Project settings' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Invite member' })).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'Members' }));
    });

    expect(screen.getByRole('button', { name: 'Invite member' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Project settings' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New task' })).toBeNull();
  });

  it('shows overview-wide sharing and review buttons without dialogs or requests', async () => {
    window.history.replaceState(null, '', '/team/team-1/deliverables');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);
    await screen.findByRole('button', { name: 'New reference' });
    const controls = screen.getByRole('button', { name: 'Fullscreen' }).parentElement!;
    expect(within(controls).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['Start review', 'Share', 'Fullscreen']);
    expect(within(controls).getAllByRole('button').every(button => button.textContent === '')).toBe(true);
    expect(within(controls).getByRole('separator').getAttribute('aria-orientation')).toBe('vertical');
    const calls = vi.mocked(fetch).mock.calls.length;
    fireEvent.click(within(controls).getByRole('button', { name: 'Share' }));
    fireEvent.click(within(controls).getByRole('button', { name: 'Start review' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(calls);
    expect(window.location.pathname).toBe('/team/team-1/deliverables');
    fireEvent.click(screen.getByRole('tab', { name: 'Members' }));
    expect(screen.queryByRole('button', { name: 'Start review' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
  });

  it('shows a fullscreen action for deliverables and exits on Escape', async () => {
    window.history.replaceState(null, '', '/team/team-1/deliverables');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);

    await screen.findByRole('button', { name: 'New reference' });
    const panel = screen.getByTestId('workspace-overview-panel');
    const surface = panel.parentElement as HTMLDivElement;
    Object.defineProperty(surface, 'requestFullscreen', {
      configurable: true,
      value: vi.fn(() => Promise.resolve()),
    });
    const fullscreenButton = screen.getByRole('button', { name: 'Fullscreen' });
    fireEvent.click(fullscreenButton);
    expect(surface.className).toContain('deliverablesSurfaceFullscreen');
    expect(within(surface).getByRole('button', { name: 'Exit fullscreen' })).toBeTruthy();
    expect(screen.getByText('Press Esc to exit fullscreen')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(surface.className).not.toContain('deliverablesSurfaceFullscreen');
    expect(screen.getByRole('button', { name: 'Fullscreen' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Exit fullscreen' })).toBeNull();
    expect(screen.queryByText('Press Esc to exit fullscreen')).toBeNull();
  });

  it('keeps overview dialogs inside fullscreen without a type filter and closes the dialog before exiting', async () => {
    window.history.replaceState(null, '', '/team/team-1/deliverables');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);
    await screen.findByRole('button', { name: 'New reference' });
    const panel = screen.getByTestId('workspace-overview-panel');
    const surface = panel.parentElement as HTMLDivElement;
    fireEvent.click(screen.getByRole('button', { name: 'Fullscreen' }));
    expect(screen.queryByRole('combobox', { name: 'Filter by source' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New reference' }));
    expect(surface.contains(screen.getByRole('dialog'))).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(surface.className).toContain('deliverablesSurfaceFullscreen');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(surface.className).not.toContain('deliverablesSurfaceFullscreen');
  });

  it('lets a member enter and exit project multiselect without management permissions', async () => {
    window.history.replaceState(null, '', '/team/team-1');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);
    const select = await screen.findByRole('button', { name: 'Multi-select' });
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Tasks', 'Library', 'Deliverables preview', 'Members']);
    fireEvent.click(select);
    expect(select.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(select);
    expect(select.getAttribute('aria-pressed')).toBe('false');
  });

  it('opens the member list directly from its URL', async () => {
    window.history.replaceState(null, '', '/team/team-1/members');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);

    expect(await screen.findByText('Design teammate')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Members' }).getAttribute('aria-selected')).toBe('true');
  });

  it('uses the team directory avatar for roster members', async () => {
    window.history.replaceState(null, '', '/team/team-1/members');
    const { container } = render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);

    await screen.findByText('Design teammate');
    await waitFor(() => {
      const avatar = container.querySelector<HTMLImageElement>('img');
      expect(avatar?.getAttribute('src')).toBe('https://cdn.example.test/avatar.png');
    });
  });
});
