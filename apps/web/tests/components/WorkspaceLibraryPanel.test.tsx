// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { WorkspaceLibraryPanel } from '../../src/components/WorkspaceLibraryPanel';
import { WorkspaceLibraryAttachmentPicker } from '../../src/components/WorkspaceLibraryAttachmentPicker';
import { WorkspaceLibraryDialog, downloadLibraryItem } from '../../src/components/WorkspaceLibraryDialogs';
import { tForLanguageTag } from '../../src/i18n';
import { I18nProvider } from '../../src/i18n';
import { workspaceContextFromDirectoryItem } from '../../src/collab/useWorkspaceContext';
import { readLibrarySession, writeLibrarySession, type WorkspaceLibraryItem } from '../../src/components/workspace-library-model';
import { loadWorkspaceLibrary, saveWorkspaceLibrary } from '../../src/components/workspace-library-api';
import * as libraryApi from '../../src/components/workspace-library-api';
import * as projects from '../../src/state/projects';
import * as router from '../../src/router';
import { takeLibraryAttachments } from '../../src/components/workspace-library-handoff';
import { OPERATION_TOAST_EVENT } from '../../src/components/toast-context';
import overviewStyles from '../../src/components/WorkspaceOverviewPanel.module.css';

vi.mock('../../src/components/workspace-library-api', async original => ({
  ...await original<typeof import('../../src/components/workspace-library-api')>(),
  loadWorkspaceLibrary: vi.fn(async () => readLibrarySession(JSON.stringify([identity.account, workspaceId]))),
  saveWorkspaceLibrary: vi.fn(async (_workspace: string, _before: WorkspaceLibraryItem[], next: WorkspaceLibraryItem[]) => ({
    items: next.filter(item => !item.deletedAt), results: next.map(item => ({ id: item.id, ok: true })),
  })),
}));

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
function row(name: string) { return within(screen.getByRole('button', { name }).closest('tr')!); }
function dialog() { return within(screen.getByRole('dialog')); }
function chooseType(name: RegExp) {
  fireEvent.click(screen.getByRole('button', { name: 'Filter by type' }));
  fireEvent.click(screen.getByRole('menuitemradio', { name }));
}
function openLocations() {
  const trigger = dialog().getByRole('combobox', { name: 'Save to' });
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
}
function expandLocation(path: string) {
  for (const name of path.split(' / ').slice(0, -1)) {
    const expand = dialog().queryByRole('button', { name: `Expand ${name}` });
    if (expand) fireEvent.click(expand);
  }
}
function startFolder(parent = 'Library (root)') {
  openLocations(); expandLocation(parent);
  fireEvent.click(dialog().getByRole('button', { name: `Create folder in ${parent}` }));
}
function selectLocation(path: string) {
  openLocations(); expandLocation(path);
  const node = dialog().getByRole('treeitem', { name: path.split(' / ').pop()! });
  fireEvent.click(node.querySelector('[data-tree-row]')!);
}
async function createFolder(name: string, parent = 'Library (root)') {
  fireEvent.click(screen.getByRole('button', { name: 'Upload materials' }));
  startFolder(parent);
  fireEvent.change(dialog().getByLabelText('Folder name'), { target: { value: name } });
  fireEvent.click(dialog().getByRole('button', { name: 'Create and select' }));
  if (dialog().queryByRole('alert')) return;
  fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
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
  it('loads a referenced HTML entry from its published preview scope', async () => {
    const scopedUrl = '/api/projects/task/preview/library-scope/prototype/index.html';
    seed([item('design', 'index (Prototype).html', { workspaceId, kind: 'website', text: undefined,
      taskFile: { taskId: 'task', path: 'prototype/index.html' },
    })]);
    vi.mocked(fetch).mockImplementation(async input => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname === '/api/projects/task/collab/status') {
        return Response.json({ publishedVersion: 3, materializedVersion: 3 });
      }
      if (url.pathname === '/api/projects/task/preview-url') {
        expect(url.searchParams.get('file')).toBe('prototype/index.html');
        expect(url.searchParams.get('publishedVersion')).toBe('3');
        return Response.json({ url: scopedUrl, file: 'prototype/index.html', iframeSandbox: 'allow-scripts', expiresAt: Date.now() + 60_000 });
      }
      return new Response('<div id="app"></div><script type="module" src="./src/app.js"></script>');
    });
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'index (Prototype).html' }));
    const frame = await waitFor(() => {
      const iframe = screen.getByRole('dialog').querySelector('iframe[title="index (Prototype).html"]');
      expect(iframe?.getAttribute('src')).toBe(scopedUrl);
      return iframe!;
    });
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  });

  it('refreshes a referenced file and displays the source update time in the overview badge style', async () => {
    const source = { taskId: 'task', path: 'screens/design.html' };
    seed([item('design', 'design.html', { kind: 'website', taskFile: source }), item('upload', 'upload.md')]);
    render(<I18nProvider initial="zh-CN"><WorkspaceLibraryPanel workspaceId={workspaceId} context={context()} /></I18nProvider>);
    const reference = row('design.html');
    expect(reference.getByRole('img', { name: '设计文件引用' })).toBeTruthy();
    expect(reference.queryByText('已更新')).toBeNull();
    await waitFor(() => expect(loadWorkspaceLibrary).toHaveBeenCalled());
    vi.mocked(loadWorkspaceLibrary).mockResolvedValueOnce([
      item('design', 'design.html', { kind: 'website', taskFile: { ...source, updatedAt: Date.parse('2026-12-01T07:34:30Z') } }),
      item('upload', 'upload.md'),
    ]);
    fireEvent.focus(window);
    const time = await reference.findByText('：2026/12/01 15:34:30');
    expect(time.parentElement?.textContent).toBe('已更新：2026/12/01 15:34:30');
    expect(time.parentElement?.className).toBe(overviewStyles.updated);
    expect(time.getAttribute('datetime')).toBe('2026-12-01T07:34:30.000Z');
    expect(row('upload.md').queryByText('已更新')).toBeNull();
  });

  it('hides file extensions in the list and rename input while preserving the stored file format', async () => {
    seed([item('one', 'Brief.md')]);
    render(panel());
    expect(screen.getByRole('button', { name: 'Brief.md' }).textContent).toBe('Brief');
    fireEvent.click(row('Brief.md').getByRole('button', { name: 'Actions for Brief.md' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    expect((dialog().getByRole('textbox') as HTMLInputElement).value).toBe('Brief');
    fireEvent.change(dialog().getByRole('textbox'), { target: { value: 'Updated brief' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
    const renamed = await screen.findByRole('button', { name: 'Updated brief.md' });
    expect(renamed.textContent).toBe('Updated brief');
    expect(readLibrarySession(JSON.stringify(['Ada', workspaceId]))[0]?.name).toBe('Updated brief.md');
  });

  it('keeps dots in folder and external-link names and does not append a file extension when renaming folders', async () => {
    seed([item('folder', 'Version 1.0', { kind: 'folder' }), item('link', 'design.example.com', { kind: 'website', url: 'https://design.example.com' })]);
    render(panel());
    expect(screen.getByRole('button', { name: 'Version 1.0' }).textContent).toBe('Version 1.0');
    expect(screen.getByRole('button', { name: 'design.example.com' }).textContent).toBe('design.example.com');
    const commit = vi.fn();
    cleanup();
    const folder = item('folder', 'Version 1.0', { kind: 'folder' });
    render(<I18nProvider initial="en"><WorkspaceLibraryDialog action={{ kind: 'rename', item: folder }} items={[folder]} ownerId="member-1" displayName="Ada" workspaceId={workspaceId} onCommit={commit} onClose={() => {}} /></I18nProvider>);
    expect((dialog().getByRole('textbox') as HTMLInputElement).value).toBe('Version 1.0');
    fireEvent.change(dialog().getByRole('textbox'), { target: { value: 'Version 2.0' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
    expect(commit.mock.calls[0]?.[0][0].name).toBe('Version 2.0');
  });
  it('waits for the local file to finish saving before reporting success', async () => {
    let finish!: () => void;
    const completed = new Promise<void>(resolve => { finish = resolve; });
    const close = vi.fn(() => completed);
    vi.stubGlobal('showSaveFilePicker', vi.fn(async () => ({ createWritable: async () => ({ write: async () => {}, close }) })));
    vi.mocked(fetch).mockResolvedValueOnce(new Response('original'));
    const toast = vi.fn(); window.addEventListener(OPERATION_TOAST_EVENT, toast);
    try {
      const download = downloadLibraryItem(item('one', 'Brief.md', { workspaceId }), tForLanguageTag('en')!);
      await waitFor(() => expect(close).toHaveBeenCalled());
      expect(toast).not.toHaveBeenCalled();
      finish(); await download;
      expect((toast.mock.calls[0]?.[0] as CustomEvent).detail.tone).toBe('success');
    } finally { window.removeEventListener(OPERATION_TOAST_EVENT, toast); }
  });

  it('reports local save failures and stays silent when the save dialog is cancelled', async () => {
    const toast = vi.fn(); window.addEventListener(OPERATION_TOAST_EVENT, toast);
    try {
      const picker = vi.fn().mockRejectedValueOnce(new DOMException('cancelled', 'AbortError')).mockResolvedValueOnce({ createWritable: async () => { throw new Error('disk full'); } });
      vi.stubGlobal('showSaveFilePicker', picker);
      await downloadLibraryItem(item('one', 'Brief.md', { workspaceId }), tForLanguageTag('en')!);
      expect(toast).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      vi.mocked(fetch).mockResolvedValueOnce(new Response('original'));
      await downloadLibraryItem(item('one', 'Brief.md', { workspaceId }), tForLanguageTag('en')!);
      expect((toast.mock.calls[0]?.[0] as CustomEvent).detail).toMatchObject({ tone: 'error', message: expect.stringContaining('Download failed') });
    } finally { window.removeEventListener(OPERATION_TOAST_EVENT, toast); }
  });

  it('reports a started download in browsers without a save picker', async () => {
    vi.stubGlobal('showSaveFilePicker', undefined);
    vi.mocked(fetch).mockResolvedValueOnce(new Response('original'));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const toast = vi.fn(); window.addEventListener(OPERATION_TOAST_EVENT, toast);
    try {
      await downloadLibraryItem(item('one', 'Brief.md', { workspaceId }), tForLanguageTag('en')!);
      expect((click.mock.instances[0] as HTMLAnchorElement).download).toBe('Brief.md');
      expect((toast.mock.calls[0]?.[0] as CustomEvent).detail.message).toContain('Download started');
    } finally { window.removeEventListener(OPERATION_TOAST_EVENT, toast); }
  });
  it.each([200, 403])('reports the actual download request result (%s) with the original filename', async status => {
    seed([item('one', 'Brief.md', { workspaceId })]);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(status === 200 ? 'original' : 'denied', { status }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const write = vi.fn(async () => {});
    const close = vi.fn(async () => {});
    const picker = vi.fn(async () => ({ createWritable: async () => ({ write, close }) }));
    vi.stubGlobal('showSaveFilePicker', picker);
    const toast = vi.fn();
    window.addEventListener(OPERATION_TOAST_EVENT, toast);
    try {
      render(panel());
      fireEvent.click(row('Brief.md').getByRole('button', { name: 'Actions for Brief.md' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Download' }));
      await waitFor(() => expect(toast).toHaveBeenCalled());
      const result = (toast.mock.calls[0]?.[0] as CustomEvent).detail;
      expect(result.tone).toBe(status === 200 ? 'success' : 'error');
      expect(result.message).toContain(status === 200 ? 'Download succeeded' : 'Download failed');
      expect(picker).toHaveBeenCalledWith({ suggestedName: 'Brief.md' });
      expect(click).not.toHaveBeenCalled();
      expect(write).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
      expect(close).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
    } finally { window.removeEventListener(OPERATION_TOAST_EVENT, toast); }
  });
  it('loads server materials after project context resolves', async () => {
    const log = item('log', '修改记录.md', { pinned: true });
    vi.mocked(loadWorkspaceLibrary).mockResolvedValueOnce([log]);
    const view = render(<I18nProvider initial="en"><WorkspaceLibraryPanel workspaceId={workspaceId} context={null} /></I18nProvider>);
    expect(screen.queryByRole('table')).toBeNull();
    view.rerender(panel());
    await screen.findByRole('button', { name: '修改记录.md' });
    expect(row('修改记录.md').getByText('Pinned', { exact: true })).toBeTruthy();
    expect(readLibrarySession(JSON.stringify(['Ada', workspaceId]))).toEqual([log]);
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
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Recycle bin' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'New folder' })).toBeNull();
  });

  it('uses the project library order in the attachment picker after changing the sort', async () => {
    const permissions = { reference: true, download: true, rename: true, delete: true, move: true };
    seed([
      item('alpha', 'Alpha.md', { updatedAt: 1000, permissions }),
      item('zulu', 'Zulu.md', { updatedAt: 2000, permissions }),
    ]);
    render(panel());
    const libraryOrder = () => screen.getAllByRole('checkbox', { name: /^Select .*\.md$/ })
      .map(input => input.getAttribute('aria-label')?.slice('Select '.length));
    async function pickerOrder() {
      const picker = render(
        <I18nProvider initial="en">
          <WorkspaceLibraryAttachmentPicker taskId="task" workspaceContext={context()} onAttach={vi.fn()} onClose={vi.fn()} />
        </I18nProvider>,
      );
      const checkboxes = await dialog().findAllByRole('checkbox');
      const names = checkboxes.map(input => input.getAttribute('aria-label'));
      picker.unmount();
      return names;
    }

    expect(await pickerOrder()).toEqual(libraryOrder());
    expect(libraryOrder()).toEqual(['Zulu.md', 'Alpha.md']);
    fireEvent.click(screen.getByRole('button', { name: 'Name' }));
    expect(await pickerOrder()).toEqual(libraryOrder());
    expect(libraryOrder()).toEqual(['Alpha.md', 'Zulu.md']);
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
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('button', { name: 'Brief.md' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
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

  it('creates nested folders and rejects same-directory duplicates without losing the form', async () => {
    render(panel());
    await createFolder('Research');
    expect(screen.queryByRole('dialog')).toBeNull();
    await createFolder('Research');
    expect(dialog().getByRole('alert').textContent).toContain('already contains');
    expect((dialog().getByLabelText('Folder name') as HTMLInputElement).value).toBe('Research');
    fireEvent.click(dialog().getByRole('button', { name: 'Cancel' }));
    await createFolder('Research', 'Research');
    expect(screen.getAllByRole('button', { name: 'Research' })).toHaveLength(2);
    expect(screen.queryByRole('navigation', { name: 'Current location' })).toBeNull();
    const rows = readLibrarySession(JSON.stringify(['Ada', workspaceId]));
    expect(rows[1]?.parentId).toBe(rows[0]?.id);
  });

  it('creates directly in a nested tree row and immediately uploads inside the new child folder', async () => {
    seed([item('research', 'Research', { kind: 'folder', text: undefined }), item('reviews', 'Reviews', { kind: 'folder', parentId: 'research', text: undefined })]);
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Upload materials' }));
    startFolder('Research / Reviews');
    expect(dialog().getByRole('combobox', { name: 'Save to' })).toBeTruthy();
    fireEvent.change(dialog().getByLabelText('Folder name'), { target: { value: 'Round 2' } });
    fireEvent.keyDown(dialog().getByLabelText('Folder name'), { key: 'Enter' });
    expect(dialog().queryByRole('tree')).toBeNull();
    expect(dialog().getByRole('combobox', { name: 'Save to' }).title).toBe('Research / Reviews / Round 2');
    fireEvent.change(dialog().getByLabelText('Choose files'), { target: { files: [new File(['image'], 'design.png')] } });
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    await screen.findByRole('button', { name: 'design.png' });
    const saved = readLibrarySession(JSON.stringify(['Ada', workspaceId]));
    const created = saved.find(item => item.name === 'Round 2')!;
    expect(created.parentId).toBe('reviews');
    expect(saved.find(item => item.name === 'design.png')).toMatchObject({ parentId: created.id });
    expect(screen.getByRole('button', { name: 'design.png' }).closest('tr')?.dataset.depth).toBe('3');
    fireEvent.click(screen.getByRole('button', { name: 'Upload materials' }));
    selectLocation('Research / Reviews / Round 2');
    openLocations();
    expect(dialog().getByRole('treeitem', { name: 'Round 2' }).getAttribute('aria-selected')).toBe('true');
  });

  it('creates a root sibling from the root action without changing the selected folder first', async () => {
    seed([item('research', 'Research', { kind: 'folder', text: undefined })]);
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Upload materials' }));
    selectLocation('Research');
    startFolder();
    fireEvent.change(dialog().getByLabelText('Folder name'), { target: { value: 'Delivery' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Create and select' }));
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    await screen.findByRole('button', { name: 'Delivery' });
    expect(readLibrarySession(JSON.stringify(['Ada', workspaceId])).find(item => item.name === 'Delivery')?.parentId).toBeNull();
  });

  it('cancels inline creation without changing the location or losing pending materials', async () => {
    seed([item('research', 'Research', { kind: 'folder', text: undefined }), item('delivery', 'Delivery', { kind: 'folder', text: undefined })]);
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Upload materials' }));
    selectLocation('Research');
    fireEvent.change(dialog().getByLabelText('Choose files'), { target: { files: [new File(['image'], 'design.png')] } });
    fireEvent.change(dialog().getByLabelText('Pixso URL', { exact: false }), { target: { value: 'https://pixso.cn/design/123' } });
    startFolder('Delivery');
    fireEvent.change(dialog().getByLabelText('Folder name'), { target: { value: 'Draft' } });
    fireEvent.keyDown(dialog().getByLabelText('Folder name'), { key: 'Escape' });
    expect(dialog().queryByLabelText('Folder name')).toBeNull();
    expect(dialog().getByRole('combobox', { name: 'Save to' }).title).toBe('Research');
    fireEvent.keyDown(dialog().getByRole('tree'), { key: 'Escape' });
    expect(dialog().queryByRole('tree')).toBeNull();
    expect(dialog().getByText('design.png')).toBeTruthy();
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(readLibrarySession(JSON.stringify(['Ada', workspaceId])).filter(item => item.parentId === 'research').map(item => item.name)).toEqual(['design.png', 'pixso.cn']);
  });

  it('dismisses only the location popup on outside clicks and discards an unfinished folder', async () => {
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Upload materials' }));
    fireEvent.change(dialog().getByLabelText('Choose files'), { target: { files: [new File(['image'], 'design.png')] } });
    startFolder();
    fireEvent.change(dialog().getByLabelText('Folder name'), { target: { value: 'Unfinished' } });
    fireEvent.pointerDown(dialog().getByLabelText('Pixso URL', { exact: false }));
    expect(dialog().queryByRole('tree')).toBeNull();
    expect(dialog().getByText('design.png')).toBeTruthy();
    expect(document.activeElement).not.toBe(dialog().getByRole('combobox', { name: 'Save to' }));
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(readLibrarySession(JSON.stringify(['Ada', workspaceId])).map(item => item.name)).toEqual(['design.png']);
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

  it('moves selected files and permanently deletes a folder with its contents', async () => {
    seed([item('folder', 'Research', { kind: 'folder', text: undefined }), item('file', 'Brief.md')]);
    render(panel());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Brief.md' }));
    fireEvent.click(within(screen.getByRole('toolbar', { name: '1 selected' })).getByRole('button', { name: 'Move to' }));
    expect(screen.getByRole('dialog').getAttribute('aria-describedby')).toBeNull();
    const destination = dialog().getByRole('combobox', { name: 'Save to: All materials' });
    fireEvent.click(destination);
    fireEvent.click(dialog().getByRole('option', { name: 'Research' }));
    expect(destination.getAttribute('aria-label')).toBe('Save to: Research');
    fireEvent.keyDown(destination, { key: 'ArrowUp' });
    fireEvent.keyDown(destination, { key: 'ArrowUp' });
    const root = dialog().getByRole('option', { name: 'All materials' });
    expect(destination.getAttribute('aria-activedescendant')).toBe(root.id);
    fireEvent.keyDown(destination, { key: 'Enter' });
    expect(destination.getAttribute('aria-label')).toBe('Save to: All materials');
    fireEvent.click(destination);
    fireEvent.click(dialog().getByRole('option', { name: 'Research' }));
    fireEvent.click(dialog().getByRole('button', { name: 'Move' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Brief.md' }).closest('tr')?.dataset.depth).toBe('1'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Research' }));
    fireEvent.click(within(screen.getByRole('toolbar', { name: '1 selected' })).getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('alertdialog').textContent).toContain('Permanently delete');
    expect(screen.getByRole('alertdialog').textContent).not.toContain('recycle bin');
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Research' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Brief.md' })).toBeNull();
    expect(readLibrarySession(JSON.stringify(['Ada', workspaceId]))).toEqual([]);
  });

  it('keeps rename/delete limited to creators and managers while guests may only preview', async () => {
    seed([item('one', 'Another author.md', { ownerId: 'member-2' })]);
    const view = render(panel());
    fireEvent.click(row('Another author.md').getByRole('button', { name: 'Actions for Another author.md' }));
    expect(screen.queryByRole('menuitem', { name: 'Rename' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Move to' })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    view.rerender(panel('guest'));
    expect(screen.queryByRole('button', { name: 'Upload materials' })).toBeNull();
    expect(row('Another author.md').queryByRole('button', { name: 'Actions for Another author.md' })).toBeNull();
    expect(row('Another author.md').queryByRole('button', { name: 'Add to task' })).toBeNull();
    expect(row('Another author.md').getByRole('button', { name: 'View' })).toBeTruthy();
    view.rerender(panel('admin'));
    fireEvent.click(row('Another author.md').getByRole('button', { name: 'Actions for Another author.md' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    fireEvent.change(dialog().getByRole('textbox'), { target: { value: 'Renamed.md' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
    await screen.findByRole('button', { name: 'Renamed.md' });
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

  it('defaults to no folder and allows a Pixso link without files', async () => {
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Upload materials' }));
    expect(dialog().getByRole('combobox', { name: 'Save to' }).title).toBe('Library (root)');
    fireEvent.change(dialog().getByLabelText('Pixso URL', { exact: false }), { target: { value: 'https://pixso.cn/design/123' } });
    fireEvent.change(dialog().getByLabelText('Link name (optional)'), { target: { value: 'Design link' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    await screen.findByRole('button', { name: 'Design link' });
    expect(readLibrarySession(JSON.stringify(['Ada', workspaceId]))).toEqual([
      expect.objectContaining({ name: 'Design link', kind: 'website', parentId: null, url: 'https://pixso.cn/design/123' }),
    ]);
  });

  it('adds files and a Pixso link together to an existing or newly created folder', async () => {
    seed([item('existing', 'Research', { kind: 'folder', text: undefined })]);
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Upload materials' }));
    startFolder('Research');
    fireEvent.change(dialog().getByLabelText('Folder name'), { target: { value: 'Reviews' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Create and select' }));
    expect(dialog().getByRole('combobox', { name: 'Save to' }).title).toBe('Research / Reviews');
    fireEvent.change(dialog().getByLabelText('Choose files'), { target: { files: [new File(['image'], 'design.png')] } });
    fireEvent.change(dialog().getByLabelText('Pixso URL', { exact: false }), { target: { value: 'https://pixso.cn/design/123' } });
    fireEvent.change(dialog().getByLabelText('Link name (optional)'), { target: { value: 'Pixso design' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    await screen.findByRole('button', { name: 'Pixso design' });
    const saved = readLibrarySession(JSON.stringify(['Ada', workspaceId]));
    const destination = saved.find(item => item.name === 'Reviews')!.id;
    expect(saved.find(item => item.id === destination)).toMatchObject({ kind: 'folder', parentId: 'existing' });
    expect(saved.filter(item => item.parentId === destination).map(item => item.name)).toEqual(['design.png', 'Pixso design']);
    expect(screen.getByRole('button', { name: 'design.png' }).closest('tr')?.dataset.depth).toBe('2');
  });

  it('cancels staged folders and uploads without saving partial materials', () => {
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Upload materials' }));
    startFolder();
    fireEvent.change(dialog().getByLabelText('Folder name'), { target: { value: 'Draft folder' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Create and select' }));
    fireEvent.change(dialog().getByLabelText('Choose files'), { target: { files: [new File(['image'], 'draft.png')] } });
    fireEvent.click(dialog().getByRole('button', { name: 'Cancel' }));
    expect(readLibrarySession(JSON.stringify(['Ada', workspaceId]))).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Upload materials' }));
    openLocations();
    expect(dialog().queryByRole('treeitem', { name: 'Draft folder' })).toBeNull();
    fireEvent.keyDown(dialog().getByRole('tree'), { key: 'Escape' });
    expect((dialog().getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('rejects an unsafe link before uploading the selected files', () => {
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Upload materials' }));
    fireEvent.change(dialog().getByLabelText('Choose files'), { target: { files: [new File(['image'], 'design.png')] } });
    fireEvent.change(dialog().getByLabelText('Pixso URL', { exact: false }), { target: { value: 'javascript:alert(1)' } });
    fireEvent.change(dialog().getByLabelText('Link name (optional)'), { target: { value: 'Pixso' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    expect(dialog().getByRole('alert').textContent).toContain('valid http:// or https://');
    expect(readLibrarySession(JSON.stringify(['Ada', workspaceId]))).toEqual([]);
    expect(dialog().getByText('design.png')).toBeTruthy();
  });

  it('keeps failed upload items available for retry and removes already successful files', async () => {
    vi.mocked(saveWorkspaceLibrary).mockImplementationOnce(async (_workspace, _before, next) => ({
      items: next.filter(item => Boolean(item.file)).map(item => ({ ...item, workspaceId, permissions: { download: true, reference: true, rename: true, move: true, delete: true } })),
      results: next.map(item => item.file ? ({ id: item.id, ok: true }) : ({ id: item.id, ok: false, error: 'DUPLICATE_NAME' as const })),
    }));
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Upload materials' }));
    fireEvent.change(dialog().getByLabelText('Choose files'), { target: { files: [new File(['image'], 'design.png')] } });
    fireEvent.change(dialog().getByLabelText('Pixso URL', { exact: false }), { target: { value: 'https://pixso.cn/design/123' } });
    fireEvent.change(dialog().getByLabelText('Link name (optional)'), { target: { value: 'design.png' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(dialog().getByRole('alert').textContent).toContain('1 succeeded, 1 failed'));
    expect(readLibrarySession(JSON.stringify(['Ada', workspaceId]))).toHaveLength(1);
    expect(dialog().queryByText('1 files ready')).toBeNull();
    fireEvent.change(dialog().getByLabelText('Link name (optional)'), { target: { value: 'Design link' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(readLibrarySession(JSON.stringify(['Ada', workspaceId]))).toHaveLength(2);
  });

  it('imports a dropped directory through the upload surface without flattening its path', async () => {
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Upload materials' }));
    const file = new File(['image'], 'design.png');
    let read = false;
    const entry = { name: 'Research', isDirectory: true, createReader: () => ({ readEntries: (resolve: (entries: unknown[]) => void) => {
      resolve(read ? [] : [{ name: file.name, isFile: true, file: (ready: (file: File) => void) => ready(file) }]);
      read = true;
    } }) };
    fireEvent.drop(dialog().getByRole('button', { name: /Drop files or folders/ }), { dataTransfer: { files: [], items: [{ webkitGetAsEntry: () => entry }] } });
    await waitFor(() => expect(dialog().getByText('Research/design.png')).toBeTruthy());
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    await screen.findByRole('button', { name: 'design.png' });
    expect(screen.getByRole('button', { name: 'design.png' }).closest('tr')?.dataset.depth).toBe('1');
  });

  it.each(['picker', 'drop'])('uploads more than ten files through the %s without a count limit', async source => {
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Upload materials' }));
    const files = Array.from({ length: 25 }, (_, index) => new File(['image'], `${index}.png`));
    if (source === 'picker') fireEvent.change(dialog().getByLabelText('Choose files'), { target: { files } });
    else fireEvent.drop(dialog().getByRole('button', { name: /Drop files or folders/ }), { dataTransfer: { files, items: [] } });
    await waitFor(() => expect(dialog().getByText('25 files ready')).toBeTruthy());
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(readLibrarySession(JSON.stringify(['Ada', workspaceId]))).toHaveLength(25);
  });

  it('keeps the upload surface compact and creates a named link from just a URL', async () => {
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Upload materials' }));
    expect(dialog().queryByText(/Up to 10 files per batch, 100 MB per file\. Supports/)).toBeNull();
    expect(dialog().queryByText(/The folder is optional/)).toBeNull();
    expect(dialog().queryByRole('button', { name: 'New folder' })).toBeNull();
    expect(dialog().queryByRole('button', { name: 'Choose folder' })).toBeNull();
    openLocations();
    expect(dialog().getByRole('button', { name: 'Create folder in Library (root)' })).toBeTruthy();
    fireEvent.keyDown(dialog().getByRole('tree'), { key: 'Escape' });
    expect(dialog().getByText(/up to 100 MB total per upload/)).toBeTruthy();
    expect(dialog().queryByText(/10 files/)).toBeNull();
    expect(dialog().queryByLabelText('Link name (optional)')).toBeNull();
    fireEvent.change(dialog().getByLabelText('Pixso URL', { exact: false }), { target: { value: 'https://pixso.cn/design/123' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    await screen.findByRole('button', { name: 'pixso.cn' });
    expect(readLibrarySession(JSON.stringify(['Ada', workspaceId]))[0]).toMatchObject({ name: 'pixso.cn', url: 'https://pixso.cn/design/123' });
  });

  it('clears an optional Pixso URL without blocking file upload or retaining a link', async () => {
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: 'Upload materials' }));
    fireEvent.change(dialog().getByLabelText('Pixso URL', { exact: false }), { target: { value: 'https://pixso.cn/design/123' } });
    fireEvent.change(dialog().getByLabelText('Link name (optional)'), { target: { value: 'Draft link' } });
    fireEvent.change(dialog().getByLabelText('Pixso URL', { exact: false }), { target: { value: '' } });
    expect(dialog().queryByLabelText('Link name (optional)')).toBeNull();
    fireEvent.change(dialog().getByLabelText('Choose files'), { target: { files: [new File(['image'], 'design.png')] } });
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    await screen.findByRole('button', { name: 'design.png' });
    expect(readLibrarySession(JSON.stringify(['Ada', workspaceId]))).toHaveLength(1);
  });

  it('scopes conversation selection to the project and offers an existing or new conversation', async () => {
    seed([item('one', 'Brief.md')]);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ projects: [{ projectId: 'task-1', name: 'Design task' }] }));
    render(panel());
    fireEvent.click(row('Brief.md').getByRole('button', { name: 'Add to task' }));
    const taskSelect = await dialog().findByRole('combobox', { name: /^Choose task:/ });
    await waitFor(() => expect((taskSelect as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByRole('dialog').getAttribute('aria-describedby')).toBeNull();
    fireEvent.click(taskSelect);
    expect(screen.getByRole('option', { name: 'Design task' })).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls[0]?.[1]?.headers).toEqual({ 'x-od-workspace-id': workspaceId });
    expect((dialog().getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('option', { name: 'New conversation with materials' })).toBeTruthy();
    fireEvent.keyDown(taskSelect, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(dialog().getByRole('combobox', { name: /^Choose task:/ })).toBeTruthy();
    expect(dialog().getByText('Brief.md')).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true);
  });

  it('brings references into the selected task without a second conversation selector', async () => {
    seed([item('one', 'Brief.md')]);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ projects: [{ projectId: 'task-1', name: 'Design task' }] }));
    vi.spyOn(projects, 'listConversations').mockResolvedValue([
      { id: 'first', projectId: 'task-1', title: 'First conversation', createdAt: 1, updatedAt: 1 },
      { id: 'chosen', projectId: 'task-1', title: 'Chosen conversation', createdAt: 2, updatedAt: 2 },
    ]);
    const attachment = { path: '资料库/source/hash/Brief.md', name: 'Brief.md', kind: 'file' as const, size: 12 };
    vi.spyOn(libraryApi, 'materializeLibraryReferences').mockResolvedValue({ attachments: [attachment], failed: [], succeeded: ['one'] });
    const navigate = vi.spyOn(router, 'navigate').mockImplementation(() => {});
    render(panel());
    fireEvent.click(row('Brief.md').getByRole('button', { name: 'Add to task' }));
    const taskSelect = dialog().getByRole('combobox', { name: /^Choose task:/ });
    await waitFor(() => expect((taskSelect as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(taskSelect);
    fireEvent.click(await screen.findByRole('option', { name: 'Design task' }));
    await waitFor(() => expect((dialog().getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(false));
    expect(dialog().getAllByRole('combobox')).toHaveLength(1);
    expect(dialog().queryByText('Choose conversation')).toBeNull();
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ kind: 'project', projectId: 'task-1', conversationId: 'first', fileName: attachment.path }));
    expect(takeLibraryAttachments('od:chat-composer:draft:task-1:first')).toEqual([attachment]);
    expect(takeLibraryAttachments('od:chat-composer:draft:task-1:chosen')).toEqual([]);
  });

  it('creates a conversation automatically when the selected task has none', async () => {
    seed([item('one', 'Brief.md')]);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ projects: [{ projectId: 'task-1', name: 'Design task' }] }));
    vi.spyOn(projects, 'listConversations').mockResolvedValue([]);
    const create = vi.spyOn(projects, 'createConversation').mockResolvedValue({ id: 'created', projectId: 'task-1', title: null, createdAt: 1, updatedAt: 1 });
    vi.spyOn(libraryApi, 'materializeLibraryReferences').mockResolvedValue({ attachments: [], failed: [], succeeded: ['one'] });
    const navigate = vi.spyOn(router, 'navigate').mockImplementation(() => {});
    render(panel());
    fireEvent.click(row('Brief.md').getByRole('button', { name: 'Add to task' }));
    const taskSelect = dialog().getByRole('combobox', { name: /^Choose task:/ });
    await waitFor(() => expect((taskSelect as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(taskSelect);
    fireEvent.click(await screen.findByRole('option', { name: 'Design task' }));
    await waitFor(() => expect((dialog().getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(false));
    expect(dialog().getAllByRole('combobox')).toHaveLength(1);
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ kind: 'project', projectId: 'task-1', conversationId: 'created', fileName: null }));
    expect(create).toHaveBeenCalledExactlyOnceWith('task-1', undefined, { workspaceContext: context() });
  });

  it('reuses a newly created conversation when failed reference items are retried', async () => {
    seed([item('one', 'Brief.md')]);
    const create = vi.spyOn(projects, 'createProject').mockResolvedValue({
      project: { id: 'new-task', name: 'New task', skillId: null, designSystemId: null, createdAt: 1, updatedAt: 1 }, conversationId: 'new-conversation',
    });
    vi.spyOn(libraryApi, 'materializeLibraryReferences')
      .mockResolvedValueOnce({ attachments: [], failed: ['Brief.md'], succeeded: [] })
      .mockResolvedValueOnce({ attachments: [{ path: 'copied.md', name: 'Brief.md', kind: 'file', size: 12 }], failed: [], succeeded: ['one'] });
    const navigate = vi.spyOn(router, 'navigate').mockImplementation(() => {});
    render(panel());
    fireEvent.click(row('Brief.md').getByRole('button', { name: 'Add to task' }));
    const taskSelect = dialog().getByRole('combobox', { name: /^Choose task:/ });
    await waitFor(() => expect((taskSelect as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(taskSelect);
    fireEvent.click(await screen.findByRole('option', { name: 'New conversation with materials' }));
    fireEvent.change(dialog().getByRole('textbox', { name: 'Conversation name' }), { target: { value: 'Review materials' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    await screen.findByRole('alert');
    await waitFor(() => expect((dialog().getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(dialog().getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Review materials', workspaceContext: context() }));
    expect(navigate).toHaveBeenCalledWith({ kind: 'project', projectId: 'new-task', conversationId: 'new-conversation', fileName: 'copied.md' });
    expect(takeLibraryAttachments('od:chat-composer:draft:new-task:new-conversation')).toHaveLength(1);
  });
});
