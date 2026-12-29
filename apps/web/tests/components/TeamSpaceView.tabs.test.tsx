// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FolderView, TeamSpaceView } from '../../src/components/TeamSpaceView';
import { I18nProvider } from '../../src/i18n';
import { useRoute } from '../../src/router';
import type { CollabMemberRole, WorkspaceKind } from '@open-design/contracts';
import { copyToClipboard } from '../../src/lib/copy-to-clipboard';
import { notifyToast } from '../../src/components/toast-context';

vi.mock('../../src/auth/auth', async (original) => ({ ...await original<typeof import('../../src/auth/auth')>(), getStoredUsername: () => 'teammate' }));
vi.mock('../../src/utils/deterministicId', async (original) => ({ ...await original<typeof import('../../src/utils/deterministicId')>(), getTeamMemberId: async () => 'member-1' }));
vi.mock('../../src/lib/copy-to-clipboard', () => ({ copyToClipboard: vi.fn(async () => true) }));
vi.mock('../../src/components/toast-context', async (original) => ({
  ...await original<typeof import('../../src/components/toast-context')>(), notifyToast: vi.fn(),
}));

const shareLink = { token: 'overview-token', url: 'http://127.0.0.1:7002/hdw/share/overview-token' };
const sharePath = '/api/hdw/api/share-link';
let overviewRole: CollabMemberRole;
let workspaceKind: WorkspaceKind;
let currentLink: typeof shareLink | null;
let overviewReviewId: string | null;

function RoutedTeamSpace() {
  const route = useRoute();
  if (route.kind !== 'home') return null;
  if (route.view === 'team-folder') return <FolderView teamId={route.teamId} folderId={route.folderId} />;
  if (route.view !== 'team-space') return null;
  return <TeamSpaceView teamId={route.teamId} tab={route.tab} />;
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  overviewRole = 'owner';
  workspaceKind = 'normal';
  currentLink = null;
  overviewReviewId = null;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/hdw/api/workspaces/team-1/overview') {
      return Response.json({ items: [], sources: [], revision: 0, folderSequence: 0, role: overviewRole, canEdit: overviewRole === 'owner' });
    }
    if (url === '/api/hdw/runtime-config') return Response.json({ sharePublicBase: 'http://127.0.0.1:7002' });
    if (url === `${sharePath}/generate`) {
      currentLink = shareLink;
      return Response.json({ code: 0, data: currentLink });
    }
    if (url.startsWith(`${sharePath}?`)) {
      if (init?.method === 'DELETE') {
        currentLink = null;
        return Response.json({ code: 0, data: { deleted: true } });
      }
      return Response.json({ code: 0, data: currentLink });
    }
    if (url === '/api/hdw/api/workspaces/team-1/overview/sources') return Response.json({ nodes: [] });
    if (url === '/api/workspace/directory') {
      return Response.json({ items: [{
        workspaceId: 'team-1', workspaceName: 'Design Team', workspaceType: 'team',
        workspaceMemberId: 'member-1', role: 'owner', memberStatus: 'active',
        lifecycleState: 'active', isDefaultTeam: false, workspaceKind,
      }] });
    }
    if (url === '/api/hdw/api/team/team-1') {
      return Response.json({ code: 0, data: { irdms_project_id: 'IRDMS-001' } });
    }
    if (url === '/api/hdw/api/folder/detail?folder_id=folder-1') {
      return Response.json({ code: 0, data: { folder_id: 'folder-1', folder_name: 'Design folder' } });
    }
    if (url === '/api/hik/uedro/projectList') {
      return Response.json({ ok: true, data: { list: [
        { projNum: 'IRDMS-0012', projName: '相似项目' },
        { projNum: 'IRDMS-001', projName: '关联项目' },
      ] } });
    }
    if (url === '/api/hik/uedro/reviewName') {
      return Response.json({ ok: true, data: JSON.stringify([
        { reviewname_cn: '交互设计评审', reviewname: 'UX', reviewstyle: '2', resultsmatter: '034,267' },
      ]) });
    }
    if (url === '/api/hik/uedro/workspaces/team-1/overview-review') {
      return Response.json({ uedroReviewId: overviewReviewId });
    }
    if (url === '/api/hik/uedro/reviewOne?reviewId=original') {
      return Response.json({ ok: true, data: { reviewId: 'original', reviewName: 'Overview review', reviewType: 12, endStatus: 0 } });
    }
    if (url === '/api/hik/uedro/reviewRepeat?reviewId=original') {
      return Response.json({ ok: true, data: {
        manuscriptId: 'old-version', content: 'Existing note',
        reviewers: [{ id: 'lead', name: 'Lead' }],
        coreReviewers: [{ id: 'core', name: 'Core' }],
        author: [{ id: 'author', name: 'Author' }],
        copyPersons: [{ id: 'cc', name: 'Copy' }],
      } });
    }
    if (url === '/api/hik/uedro/subProcess') {
      return Response.json({ ok: true, data: { list: [{ manuscriptId: 'old-version', version: 1 }] } });
    }
    if (url === '/api/hik/uedro/reviewEdit') return Response.json({ ok: true });
    if (url === '/api/hik/uedro/reUploadConfirm' && init?.method === 'POST') {
      return Response.json({ ok: true, data: { reviewId: 'original', manuscriptId: 'new-version', latestVersionVerified: true } });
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
  it('opens deliverables from the project root after returning from a folder', async () => {
    window.history.replaceState(null, '', '/team/team-1/folder/folder-1');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);

    expect(await screen.findByRole('heading', { name: 'Design folder' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'New task' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New folder' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Project overview' })).not.toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: 'Design Team' }));
    const deliverables = await screen.findByRole('tab', { name: 'Deliverables preview' });
    await act(async () => { fireEvent.click(deliverables); });
    expect(await screen.findByRole('button', { name: 'New reference' })).toBeInTheDocument();
  });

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
    expect(await within(tabRow).findByRole('searchbox', { name: 'Search by name' })).toHaveAttribute('placeholder', 'Search by name');
    expect(await screen.findByRole('button', { name: 'Add member' })).toBeEnabled();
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
    expect(await screen.findByRole('button', { name: 'New reference' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Deliverables preview' }).getAttribute('aria-selected')).toBe('true');
  });

  it('opens deliverables in normal view after native fullscreen exits while on the library tab', async () => {
    window.history.replaceState(null, '', '/team/team-1/library');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);
    await screen.findByTestId('workspace-library-panel');

    // A browser fullscreen exit is reported to the document with no active element.
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
    try {
      fireEvent(document, new Event('fullscreenchange'));
      fireEvent.click(screen.getByRole('tab', { name: 'Deliverables preview' }));
      await screen.findByRole('button', { name: 'New reference' });

      expect(screen.queryByRole('button', { name: 'Exit fullscreen' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Fullscreen' })).toBeVisible();
    } finally {
      Reflect.deleteProperty(document, 'fullscreenElement');
    }
  });

  it('shows tab-specific header actions for managers', async () => {
    window.history.replaceState(null, '', '/team/team-1');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);

    const newTask = await screen.findByRole('button', { name: 'New task' });
    const actions = newTask.parentElement!;
    expect(within(actions).getByRole('button', { name: 'New group' })).toBeVisible();
    expect(within(actions).queryByRole('button', { name: 'Add member' })).toBeNull();
    const heading = screen.getByRole('heading', { name: 'Design Team' });
    const settings = within(heading.parentElement!).getByRole('button', { name: 'Project settings' });
    expect(settings).toHaveAttribute('data-tooltip', 'Project settings');

    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'Members' }));
    });

    expect(within(actions).getAllByRole('button')).toEqual([
      screen.getByRole('button', { name: 'Add member' }),
    ]);
    expect(within(heading.parentElement!).getByRole('button', { name: 'Project settings' })).toBe(settings);
  });

  it('orders comments, review and share before the fullscreen divider', async () => {
    const defaultFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input) !== '/api/hdw/api/workspaces/team-1/overview') return defaultFetch(input, init);
      return Response.json({
        items: [{ id: 'ref-1', kind: 'reference', parentId: null, name: 'Prototype', sourceId: 'source-1', linkedAt: 1 }],
        sources: [{
          id: 'source-1', taskId: 'task-1', conversation: 'Design task', name: 'index.html', path: 'index.html',
          updated: false, updatedAt: 1, fileKind: 'html', preview: 'html',
        }],
        revision: 1, folderSequence: 0, role: 'owner', canEdit: true,
      });
    });
    window.history.replaceState(null, '', '/team/team-1/deliverables');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);

    await screen.findByRole('button', { name: 'Open comments' });
    const controls = screen.getByRole('button', { name: 'Fullscreen' }).parentElement!;
    expect(Array.from(controls.querySelectorAll('button, [role="separator"]'), element =>
      element.getAttribute('aria-label') ?? element.getAttribute('role'),
    )).toEqual(['Open comments', 'Start review', 'Share', 'separator', 'Fullscreen']);

    fireEvent.click(screen.getByRole('button', { name: 'Fullscreen' }));
    const exit = screen.getByRole('button', { name: 'Exit fullscreen' });
    expect(Array.from(exit.parentElement!.querySelectorAll('button, [role="separator"]'), element =>
      element.getAttribute('aria-label') ?? element.getAttribute('role'),
    )).toEqual(['Open comments', 'Start review', 'Share', 'separator', 'Exit fullscreen']);
    for (const button of within(exit.parentElement!).getAllByRole('button')) {
      expect(button).toHaveClass('od-tooltip');
      expect(button).toHaveAttribute('data-tooltip', button.getAttribute('aria-label'));
      expect(button).toHaveAttribute('data-tooltip-placement', 'bottom');
    }

    const surface = screen.getByTestId('workspace-overview-panel').parentElement!;
    const reviewTrigger = within(surface).getByRole('button', { name: 'Start review' });
    fireEvent.click(reviewTrigger);
    expect(await within(surface).findByRole('dialog', { name: '发起评审' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '发起评审' })).toBeNull();
    expect(exit).toBeInTheDocument();
    await waitFor(() => expect(reviewTrigger).toHaveFocus());
  });

  it('keeps the guest share action disabled and explains the minimum role without making a request', async () => {
    overviewRole = 'guest';
    window.history.replaceState(null, '', '/team/team-1/deliverables');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);
    await screen.findByRole('button', { name: 'New reference' });
    const controls = screen.getByRole('button', { name: 'Fullscreen' }).parentElement!;
    expect(within(controls).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['Start review', 'Share', 'Fullscreen']);
    expect(within(controls).getAllByRole('button').every(button => button.textContent === '')).toBe(true);
    expect(within(controls).getByRole('separator').getAttribute('aria-orientation')).toBe('vertical');
    const calls = vi.mocked(fetch).mock.calls.length;
    const share = within(controls).getByRole('button', { name: 'Share' });
    expect(share.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(share);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(calls);
    expect(notifyToast).toHaveBeenCalledWith({ message: 'This action requires member permissions or higher.', tone: 'error' });
    expect(window.location.pathname).toBe('/team/team-1/deliverables');
    fireEvent.click(screen.getByRole('tab', { name: 'Members' }));
    expect(screen.queryByRole('button', { name: 'Start review' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
  });

  it('opens the overview review with the share action mounted and no duplicate keys', async () => {
    window.history.replaceState(null, '', '/team/team-1/deliverables');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);
    await screen.findByRole('button', { name: 'New reference' });
    const start = screen.getByRole('button', { name: 'Start review' });
    await waitFor(() => expect(start.getAttribute('aria-disabled')).toBe('false'));

    const errors = vi.spyOn(console, 'error');
    try {
      fireEvent.click(start);
      const review = await screen.findByRole('dialog', { name: '发起评审' });
      expect(within(review).getByLabelText('部门评审')).toBeChecked();
      expect(screen.getByRole('button', { name: 'Share' })).toBeTruthy();
      expect(errors.mock.calls.filter(([message]) => String(message).includes('Encountered two children with the same key'))).toEqual([]);
      fireEvent.click(within(review).getByRole('button', { name: '关闭' }));
      expect(screen.queryByRole('dialog', { name: '发起评审' })).toBeNull();
    } finally {
      errors.mockRestore();
    }
  });

  it('updates the bound review from the overview entry without creating a review', async () => {
    overviewReviewId = 'original';
    window.history.replaceState(null, '', '/team/team-1/deliverables');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);
    const start = await screen.findByRole('button', { name: 'Start review' });
    await waitFor(() => expect(start).toHaveAttribute('aria-disabled', 'false'));
    fireEvent.click(start);
    const updateMode = screen.getByRole('radio', { name: '更新评审稿' });
    await waitFor(() => expect(updateMode).toBeChecked());
    const dialog = within(screen.getByRole('dialog', { name: '发起评审' }));
    const submit = dialog.getByRole('button', { name: '确定' });
    expect(submit).toBeEnabled();
    expect(dialog.queryByRole('combobox', { name: 'Select the original review' })).toBeNull();
    const note = await dialog.findByDisplayValue('Existing note');
    fireEvent.change(note, { target: { value: 'Manuscript note' } });
    fireEvent.click(submit);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '发起评审' })).toBeNull());
    const updates = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/reUploadConfirm'));
    expect(updates).toHaveLength(1);
    expect(updates[0]?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(updates[0]?.[1]?.body))).toEqual({
      overviewWorkspaceId: 'team-1', reviewId: 'original', reviewType: '12', requestId: expect.any(String), description: 'Manuscript note',
    });
    expect(notifyToast).toHaveBeenCalledWith({ message: 'Review manuscript updated.', tone: 'success' });
  });

  it('edits the bound overview review with the shared review fields and edit endpoint', async () => {
    overviewReviewId = 'original';
    window.history.replaceState(null, '', '/team/team-1/deliverables');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);
    const start = await screen.findByRole('button', { name: 'Start review' });
    await waitFor(() => expect(start).toHaveAttribute('aria-disabled', 'false'));
    fireEvent.click(start);
    const updateMode = screen.getByRole('radio', { name: '更新评审信息' });
    await waitFor(() => expect(updateMode).toBeEnabled());
    fireEvent.click(updateMode);
    const dialog = within(screen.getByRole('dialog', { name: '发起评审' }));
    fireEvent.change(await dialog.findByDisplayValue('Existing note'), { target: { value: 'Edited review note' } });
    expect(dialog.queryByText('Generate manuscript from the overview')).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: '确定' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '发起评审' })).toBeNull());
    const writes = vi.mocked(fetch).mock.calls.filter(([url]) => /reviewEdit|reUploadConfirm|reviewAddition|[uU]ploadManuscript/.test(String(url)));
    expect(writes.map(([url]) => url)).toEqual(['/api/hik/uedro/reviewEdit']);
    expect(JSON.parse(String(writes[0]?.[1]?.body))).toMatchObject({
      reviewId: 'original', content: 'Edited review note',
      coreReviewers: [{ id: 'core', name: 'Core' }],
      copyPersons: [{ id: 'cc', name: 'Copy' }],
    });
  });

  it('selects the exact IRDMS project and leaves its review template for the user to select', async () => {
    workspaceKind = 'irdms';
    window.history.replaceState(null, '', '/team/team-1/deliverables');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);
    const start = await screen.findByRole('button', { name: 'Start review' });
    await waitFor(() => expect(start.getAttribute('aria-disabled')).toBe('false'));
    await screen.findByRole('button', { name: 'Copy number' });

    fireEvent.click(start);

    const review = within(await screen.findByRole('dialog', { name: '发起评审' }));
    expect(review.getByLabelText('项目评审')).toBeChecked();
    expect(await review.findByDisplayValue('（IRDMS-001）关联项目')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith('/api/hik/uedro/projectList', expect.objectContaining({
      body: JSON.stringify({ projNumOrName: 'IRDMS-001', processType: 1, pageNo: 1, pageSize: 10 }),
    }));
    expect(await review.findByRole('option', { name: '交互设计评审' })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith('/api/hik/uedro/reviewName', expect.objectContaining({
      body: JSON.stringify({ projectId: 'IRDMS-001' }),
    }));
    const reviewName = review.getByRole('combobox', { name: '评审名称' });
    expect(reviewName).toBeEnabled();
    expect(reviewName).toHaveValue('');
  });

  it('generates and copies the overview link as a member without showing revocation', async () => {
    overviewRole = 'member';
    window.history.replaceState(null, '', '/team/team-1/deliverables');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);
    await screen.findByRole('button', { name: 'New reference' });
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    const dialogTitle = 'Share “Design Team” deliverables overview';
    const dialog = within(await screen.findByRole('dialog', { name: dialogTitle }));
    expect(dialog.queryByRole('tablist')).toBeNull();
    expect(dialog.getByText('Share link')).toBeTruthy();
    const generate = dialog.getByRole('button', { name: /^Generate Link$/ });
    await waitFor(() => expect(generate).toBeEnabled());
    fireEvent.click(generate);
    expect(dialog.getByRole('status').textContent).toBe('Generating share link…');
    const input = await dialog.findByRole<HTMLInputElement>('textbox', { name: 'Share link' });
    expect(input.value).toBe(shareLink.url);
    expect(input.readOnly).toBe(true);
    expect(fetch).toHaveBeenCalledWith(`${sharePath}/generate`, expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ target_type: 'workspace_overview', workspace_id: 'team-1', public_base: 'http://127.0.0.1:7002' }),
    }));
    expect(dialog.queryByRole('button', { name: 'Revoke link' })).toBeNull();
    expect(dialog.getByRole('link', { name: 'Open preview' }).getAttribute('href')).toBe(shareLink.url);
    fireEvent.click(dialog.getByRole('button', { name: 'Regenerate Link' }));
    expect((await dialog.findByRole<HTMLInputElement>('textbox', { name: 'Share link' })).value).toBe(shareLink.url);
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === `${sharePath}/generate`)).toHaveLength(2);
    fireEvent.click(dialog.getByRole('button', { name: 'Copy link' }));
    expect(copyToClipboard).toHaveBeenCalledWith(shareLink.url);
    expect(await dialog.findByRole('button', { name: 'Copied' })).toBeTruthy();
    fireEvent.click(dialog.getAllByRole('button', { name: 'Close' })[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Share link' })).value).toBe(shareLink.url);
    fireEvent.click(screen.getByRole('tab', { name: 'Members' }));
    expect(screen.queryByRole('dialog', { name: dialogTitle })).toBeNull();
  });

  it.each(['owner', 'admin'] as const)('requires %s confirmation to revoke the existing overview share', async role => {
    overviewRole = role;
    currentLink = shareLink;
    window.history.replaceState(null, '', '/team/team-1/deliverables');
    render(<I18nProvider initial="en"><RoutedTeamSpace /></I18nProvider>);
    await screen.findByRole('button', { name: 'New reference' });
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke link' }));
    const confirmation = within(screen.getByRole('alertdialog', { name: 'Revoke link' }));
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
    fireEvent.click(confirmation.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('textbox', { name: 'Share link' })).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Revoke link' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Disable' }));
    await screen.findByRole('button', { name: /^Generate Link$/ });
    expect(fetch).toHaveBeenCalledWith(`${sharePath}?target_type=workspace_overview&workspace_id=team-1`, expect.objectContaining({ method: 'DELETE' }));
    expect(screen.queryByRole('textbox', { name: 'Share link' })).toBeNull();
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
    const share = within(surface).getByRole('button', { name: 'Share' });
    fireEvent.click(share);
    expect(await within(surface).findByRole('dialog', { name: 'Share “Design Team” deliverables overview' })).toBeInTheDocument();
    await waitFor(() => expect(within(surface).getByRole('button', { name: /^Generate Link$/ })).toBeEnabled());
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(share).toHaveFocus();
    expect(surface.className).toContain('deliverablesSurfaceFullscreen');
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
