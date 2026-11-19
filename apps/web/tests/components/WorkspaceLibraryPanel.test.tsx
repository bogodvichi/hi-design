// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { WorkspaceLibraryPanel } from '../../src/components/WorkspaceLibraryPanel';
import { I18nProvider } from '../../src/i18n';
import { workspaceContextFromDirectoryItem } from '../../src/collab/useWorkspaceContext';
import { readLibrarySession, writeLibrarySession, type WorkspaceLibraryItem } from '../../src/components/workspace-library-model';

const identity = vi.hoisted(() => ({ account: 'Ada' }));
vi.mock('../../src/auth/auth', async original => ({ ...await original<typeof import('../../src/auth/auth')>(), getStoredUsername: () => identity.account }));
let sequence = 0;
let workspaceId: string;
function context(role: WorkspaceCollabContext['role'] = 'member', id = workspaceId): WorkspaceCollabContext {
  return workspaceContextFromDirectoryItem({ workspaceId: id, workspaceName: 'Design', workspaceType: 'team', workspaceMemberId: 'member-1', role, memberStatus: 'active', lifecycleState: 'active', isDefaultTeam: false });
}
function item(id: string, name: string, overrides: Partial<WorkspaceLibraryItem> = {}): WorkspaceLibraryItem {
  return { id, name, kind: 'document', parentId: null, ownerId: 'member-1', updatedBy: 'Ada', updatedAt: 1000, size: 12, text: 'A design decision', ...overrides };
}
function seed(items: WorkspaceLibraryItem[]) { writeLibrarySession(JSON.stringify([identity.account, workspaceId]), items); }
function panel(role: WorkspaceCollabContext['role'] = 'member') {
  return <I18nProvider initial="en"><WorkspaceLibraryPanel workspaceId={workspaceId} context={context(role)} /></I18nProvider>;
}
function chooseMore(name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name }));
}
function row(name: string) { return within(screen.getByRole('button', { name }).closest('tr')!); }
function dialog() { return within(screen.getByRole('dialog')); }
function chooseType(name: RegExp) {
  fireEvent.click(screen.getByRole('button', { name: 'Filter by type' }));
  fireEvent.click(screen.getByRole('menuitemradio', { name }));
}
function createFolder(name: string, destination?: string) {
  fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
  fireEvent.change(dialog().getByLabelText('Folder name'), { target: { value: name } });
  if (destination) fireEvent.change(dialog().getByRole('combobox'), { target: { value: destination } });
  fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
}
beforeEach(() => {
  workspaceId = `library-ui-${++sequence}`;
  identity.account = 'Ada';
  seed([]);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ projects: [] })));
  vi.stubGlobal('URL', class extends URL { static createObjectURL = vi.fn(() => 'blob:preview'); static revokeObjectURL = vi.fn(); });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('project library frontend', () => {
  it('seeds preview materials after project context loads and preserves edits across remounts', () => {
    workspaceId += '-demo';
    const view = render(<I18nProvider initial="en"><WorkspaceLibraryPanel workspaceId={workspaceId} context={null} /></I18nProvider>);
    expect(screen.queryByRole('table')).toBeNull();
    view.rerender(panel());
    expect(screen.getByRole('button', { name: '项目协作流程.svg' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Revision log.md' })).toBeTruthy();
    const rows = readLibrarySession(JSON.stringify(['Ada', workspaceId]));
    expect(rows.some(row => row.deletedAt)).toBe(false);
    expect(rows.some(row => row.parentId && rows.some(folder => folder.id === row.parentId && folder.parentId))).toBe(true);
    seed([]);
    view.unmount();
    render(panel());
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('keeps the root empty state free of duplicate navigation, table headers and upload actions', () => {
    render(panel());
    expect(screen.queryByRole('navigation', { name: 'Current location' })).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText('0 items')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Upload materials' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Filter by type' })).toBeNull();
    expect(screen.queryByText(/Frontend preview/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.queryByRole('menuitem', { name: 'Recycle bin' })).toBeNull();
  });

  it('renders expandable nested rows and retains folder ancestry in search and category results', () => {
    seed([
      item('root', 'Research', { kind: 'folder', text: undefined }),
      item('nested', 'Reviews', { kind: 'folder', parentId: 'root', text: undefined }),
      item('child', 'Decision.md', { parentId: 'nested', text: 'Approved direction' }),
      item('loose', 'Brief.md'),
    ]);
    render(panel());
    const child = () => screen.getByRole('button', { name: 'Decision.md' });
    expect(child().closest('tr')?.dataset.depth).toBe('2');
    expect(child().parentElement?.style.paddingInlineStart).toBe('40px');
    expect(screen.getByRole('button', { name: 'Brief.md' }).closest('tr')?.dataset.depth).toBe('0');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Decision.md' }));
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Research' }));
    expect(screen.queryByRole('button', { name: 'Decision.md' })).toBeNull();
    expect(screen.queryByRole('toolbar')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Approved direction' } });
    expect(child().closest('tr')?.dataset.depth).toBe('2');
    expect(screen.getByRole('button', { name: 'Research' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reviews' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Brief.md' })).toBeNull();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
    chooseType(/^Documents/);
    expect(child().closest('tr')?.dataset.depth).toBe('2');
  });

  it('keeps folders interactive after filtering by content or type', () => {
    seed([item('folder', 'Research', { kind: 'folder', text: undefined }), item('child', 'Decision.md', { parentId: 'folder', text: 'Approved direction' })]);
    render(panel());
    chooseType(/^Documents/);
    const folder = screen.getByRole('button', { name: 'Research' }) as HTMLButtonElement;
    expect(folder.disabled).toBe(false);
    fireEvent.click(folder);
    expect(screen.queryByRole('button', { name: 'Decision.md' })).toBeNull();
    fireEvent.click(folder);
    expect(screen.getByRole('button', { name: 'Decision.md' })).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Approved direction' } });
    const toggle = screen.getByRole('button', { name: 'Collapse Research' }) as HTMLButtonElement;
    expect(toggle.disabled).toBe(false);
    fireEvent.click(toggle);
    expect(screen.queryByRole('button', { name: 'Decision.md' })).toBeNull();
  });

  it('keeps the type filter in its column available when a type has no results', () => {
    seed([item('one', 'Brief.md')]);
    render(panel());
    const filter = screen.getByRole('button', { name: 'Filter by type' });
    expect(filter.closest('th')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Documents/ })).toBeNull();
    chooseType(/^Images/);
    expect(screen.queryByRole('menu', { name: 'Filter by type' })).toBeNull();
    expect(screen.getByText('No matching materials')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Filter by type' })).toBe(filter);
    chooseType(/^All/);
    expect(screen.getByRole('button', { name: 'Brief.md' })).toBeTruthy();
  });

  it('groups secondary actions under More and reuses the community preview workspace with info and fullscreen', () => {
    seed([item('one', 'Brief.md')]);
    render(panel());
    expect(screen.getByRole('columnheader', { name: 'Actions' })).toBeTruthy();
    for (const name of ['Add to task', 'View', 'Actions for Brief.md']) {
      expect(row('Brief.md').getByRole('button', { name })).toBeTruthy();
    }
    expect(row('Brief.md').queryByRole('button', { name: 'Rename' })).toBeNull();
    fireEvent.click(row('Brief.md').getByRole('button', { name: 'Actions for Brief.md' }));
    for (const name of ['Rename', 'Delete', 'Download', 'Move to']) {
      expect(screen.getByRole('menuitem', { name })).toBeTruthy();
    }
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    const viewButton = row('Brief.md').getByRole('button', { name: 'View' });
    viewButton.focus();
    fireEvent.click(viewButton);
    expect(screen.getByRole('dialog').classList.contains('ds-modal-backdrop--compact')).toBe(true);
    expect(screen.getByRole('dialog').querySelector('.ds-modal--compact')).toBeTruthy();
    expect(dialog().getByText('A design decision')).toBeTruthy();
    fireEvent.click(dialog().getByRole('button', { name: 'Show Material info' }));
    expect(dialog().getByRole('complementary', { name: 'Material info' }).textContent).toContain('Ada');
    fireEvent.click(dialog().getByRole('button', { name: /^Fullscreen$/ }));
    expect(dialog().getByRole('button', { name: 'Exit fullscreen' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(viewButton);
  });

  it('only expands folders in place and offers no folder view or more actions', () => {
    seed([item('folder', 'Research', { kind: 'folder', text: undefined }), item('child', 'Decision.md', { parentId: 'folder' }), item('loose', 'Brief.md')]);
    render(panel());
    expect(row('Research').queryByRole('button', { name: 'View' })).toBeNull();
    expect(row('Research').queryByRole('button', { name: 'Actions for Research' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Research' }));
    expect(screen.queryByRole('button', { name: 'Decision.md' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Brief.md' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Current location' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Research' }));
    expect(screen.getByRole('button', { name: 'Decision.md' }).closest('tr')?.dataset.depth).toBe('1');
  });

  it('creates nested folders and rejects same-directory duplicates without losing the form', () => {
    render(panel());
    createFolder('Research');
    expect(screen.queryByRole('dialog')).toBeNull();
    createFolder('Research');
    expect(dialog().getByRole('alert').textContent).toContain('already contains');
    fireEvent.click(dialog().getByRole('button', { name: 'Cancel' }));
    const folderId = readLibrarySession(JSON.stringify(['Ada', workspaceId]))[0]!.id;
    createFolder('Research', folderId);
    expect(screen.getAllByRole('button', { name: 'Research' })).toHaveLength(2);
    expect(screen.queryByRole('navigation', { name: 'Current location' })).toBeNull();
    const rows = readLibrarySession(JSON.stringify(['Ada', workspaceId]));
    expect(rows[1]?.parentId).toBe(rows[0]?.id);
  });

  it('searches document content, filters by type and previews text safely', () => {
    seed([item('one', 'Decision.md', { text: '<script>alert(1)</script> validation' }), item('two', 'Screenshot.png', { kind: 'image' })]);
    render(panel());
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'validation' } });
    expect(screen.getByRole('button', { name: 'Decision.md' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Screenshot.png' })).toBeNull();
    chooseType(/^Images/);
    expect(screen.getByText('No matching materials')).toBeTruthy();
    chooseType(/^All/);
    fireEvent.click(screen.getByRole('button', { name: 'Decision.md' }));
    expect(dialog().getByText('<script>alert(1)</script> validation')).toBeTruthy();
    expect(screen.getByRole('dialog').querySelector('script')).toBeNull();
  });

  it('moves selected files and confirms deletion of a folder with its contents', () => {
    seed([item('folder', 'Research', { kind: 'folder', text: undefined }), item('file', 'Brief.md')]);
    render(panel());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Brief.md' }));
    fireEvent.click(within(screen.getByRole('toolbar', { name: '1 selected' })).getByRole('button', { name: 'Move to' }));
    fireEvent.change(dialog().getByRole('combobox'), { target: { value: 'folder' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('button', { name: 'Brief.md' }).closest('tr')?.dataset.depth).toBe('1');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Research' }));
    fireEvent.click(within(screen.getByRole('toolbar', { name: '1 selected' })).getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('dialog').textContent).toContain('Delete the selected materials and their contents? (1 selected)');
    expect(screen.getByRole('dialog').textContent).not.toContain('recycle bin');
    fireEvent.click(dialog().getByRole('button', { name: 'Delete' }));
    expect(screen.queryByRole('button', { name: 'Research' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Brief.md' })).toBeNull();
    expect(readLibrarySession(JSON.stringify(['Ada', workspaceId])).every(row => row.deletedAt)).toBe(true);
  });

  it('keeps rename/delete limited to creators and managers while guests remain read-only', () => {
    seed([item('one', 'Another author.md', { ownerId: 'member-2' })]);
    const view = render(panel());
    fireEvent.click(row('Another author.md').getByRole('button', { name: 'Actions for Another author.md' }));
    expect(screen.queryByRole('menuitem', { name: 'Rename' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Move to' })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    view.rerender(panel('guest'));
    expect(screen.queryByRole('button', { name: 'New folder' })).toBeNull();
    fireEvent.click(row('Another author.md').getByRole('button', { name: 'Actions for Another author.md' }));
    expect(screen.queryByRole('menuitem', { name: 'Move to' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Download' })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    view.rerender(panel('admin'));
    fireEvent.click(row('Another author.md').getByRole('button', { name: 'Actions for Another author.md' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    fireEvent.change(dialog().getByRole('textbox'), { target: { value: 'Renamed.md' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('button', { name: 'Renamed.md' })).toBeTruthy();
  });

  it('isolates materials by workspace and account while retaining them across tab remounts', () => {
    seed([item('one', 'Private.md')]);
    const view = render(panel());
    expect(screen.getByRole('button', { name: 'Private.md' })).toBeTruthy();
    view.rerender(<I18nProvider initial="en"><WorkspaceLibraryPanel workspaceId="other" context={context('member', 'other')} /></I18nProvider>);
    expect(screen.queryByRole('button', { name: 'Private.md' })).toBeNull();
    view.rerender(panel());
    expect(screen.getByRole('button', { name: 'Private.md' })).toBeTruthy();
    identity.account = 'Grace';
    view.rerender(panel());
    expect(screen.queryByRole('button', { name: 'Private.md' })).toBeNull();
  });

  it('indexes uploaded text attachments and blocks unsafe external URLs', async () => {
    render(panel());
    fireEvent.click(screen.getAllByRole('button', { name: 'Upload materials' })[0]!);
    const file = new File(['Design rationale'], 'rationale.md');
    Object.defineProperty(file, 'text', { value: async () => 'Design rationale' });
    fireEvent.change(dialog().getByLabelText('Choose files'), { target: { files: [file] } });
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('button', { name: 'rationale.md' })).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'rationale' } });
    expect(screen.getByRole('button', { name: 'rationale.md' })).toBeTruthy();
    chooseMore('Add link');
    fireEvent.change(dialog().getByLabelText('Material name'), { target: { value: 'Pixso' } });
    fireEvent.change(dialog().getByLabelText('Link URL', { exact: false }), { target: { value: 'javascript:alert(1)' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
    expect(dialog().getByRole('alert').textContent).toContain('valid http:// or https://');
  });

  it('appends dated revision entries to a single pinned document', () => {
    render(panel());
    for (const content of ['First decision', 'Second decision']) {
      chooseMore('Create revision record');
      fireEvent.change(dialog().getByLabelText('Changes and decisions'), { target: { value: content } });
      fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
    }
    expect(screen.getAllByRole('button', { name: 'Revision log.md' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Revision log.md' }));
    expect(dialog().getByText(/First decision/).textContent).toContain('Second decision');
    expect(dialog().getByText(/First decision/).textContent).toContain('Ada');
  });

  it('scopes task selection to the project and clearly leaves reference submission pending', async () => {
    seed([item('one', 'Brief.md')]);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ projects: [{ projectId: 'task-1', name: 'Design task' }] }));
    render(panel());
    fireEvent.click(row('Brief.md').getByRole('button', { name: 'Add to task' }));
    await waitFor(() => expect(dialog().getByRole('option', { name: 'Design task' })).toBeTruthy());
    expect(vi.mocked(fetch).mock.calls[0]?.[1]?.headers).toEqual({ 'x-od-workspace-id': workspaceId });
    expect((dialog().getByRole('button', { name: 'Chat integration pending' }) as HTMLButtonElement).disabled).toBe(true);
    expect(dialog().getByText('Brief.md')).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true);
  });
});
