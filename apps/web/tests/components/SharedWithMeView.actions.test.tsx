// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SharedFolderView, SharedWithMeView } from '../../src/components/SharedWithMeView';
import { I18nProvider } from '../../src/i18n';
import {
  readRecentlyOpenedProjectEntries,
  recordRecentlyOpenedProject,
} from '../../src/lib/recently-opened-projects';

function createStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => { store.set(key, value); },
    removeItem: (key) => { store.delete(key); },
    clear: () => { store.clear(); },
    key: (index) => Array.from(store.keys())[index] ?? null,
    get length() { return store.size; },
  } satisfies Storage;
}

const state = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  folders: [] as Array<Record<string, unknown>>,
  directoryItems: [] as Array<Record<string, unknown>>,
  unshare: vi.fn(async (_shareId: string) => {
    state.rows = [];
    return true;
  }),
  unshareFolder: vi.fn(async (_input: {
    folderId: string;
    workspaceId: string;
    recipientMemberId: string;
  }) => true),
}));

vi.mock('../../src/collab/shared-space-catalog', () => ({
  fetchSharedWithMeCatalog: vi.fn(async () => state.rows),
  unshareFromSharedSpace: state.unshare,
  unshareFolderFromSharedSpace: state.unshareFolder,
}));

vi.mock('../../src/collab/useWorkspaceContext', () => ({
  useWorkspaceContext: () => ({ context: null, loading: false, failure: null }),
}));

vi.mock('../../src/components/RecentProjectsStrip', () => ({
  RecentProjectsStrip: (props: {
    projects: Array<{ id: string }>;
    onDuplicate?: (id: string) => void;
    onRemoveSharedWithMe?: (id: string) => void;
  }) => props.projects.length > 0 ? (
    <div>
      <button type="button" onClick={() => props.onDuplicate?.(props.projects[0]!.id)}>
        trigger copy
      </button>
      <button type="button" onClick={() => props.onRemoveSharedWithMe?.(props.projects[0]!.id)}>
        trigger remove
      </button>
    </div>
  ) : null,
}));

beforeEach(() => {
  vi.stubGlobal('localStorage', createStorageStub());
  state.rows = [{
    shareId: 'share-1',
    projectId: 'project-1',
    homeWorkspaceId: 'owner-workspace',
    recipientMemberId: 'viewer-member',
    ownerMemberId: 'owner-member',
    sharedByDisplayname: 'Owner',
    displayName: 'Shared project',
    sharedAt: '2026-09-23T00:00:00.000Z',
    folderId: null,
  }];
  state.folders = [];
  state.directoryItems = [];
  state.unshare.mockClear();
  state.unshareFolder.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/workspace/directory')) {
      return new Response(JSON.stringify({ items: state.directoryItems }), { status: 200 });
    }
    if (url.includes('/api/workspace/folders/shared-with-me')) {
      return new Response(JSON.stringify({ folders: state.folders }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each([false, true])('shared project actions (folder=%s)', (nested) => {
  const View = (props: { onOpenProject: () => void; onCopySharedProject: (id: string, workspaceId: string) => Promise<void> }) => nested
    ? <SharedFolderView folderId="shared-folder" {...props} />
    : <SharedWithMeView {...props} />;
  it('copies using the source workspace recorded on the share', async () => {
    const onCopySharedProject = vi.fn(async () => {});
    await act(async () => {
      render(
        <I18nProvider initial="zh-CN">
          <View onOpenProject={vi.fn()} onCopySharedProject={onCopySharedProject} />
        </I18nProvider>,
      );
    });

    fireEvent.click(await screen.findByRole('button', { name: 'trigger copy' }));
    await waitFor(() => {
      expect(onCopySharedProject).toHaveBeenCalledExactlyOnceWith('project-1', 'owner-workspace');
    });
  });

  it('confirms removal and deletes only the share record by shareId', async () => {
    recordRecentlyOpenedProject({
      id: 'project-1',
      name: 'Shared project',
      skillId: null,
      designSystemId: null,
      createdAt: 1,
      updatedAt: 2,
      workspaceId: 'shared-space',
    });
    await act(async () => {
      render(
        <I18nProvider initial="zh-CN">
          <View onOpenProject={vi.fn()} onCopySharedProject={vi.fn()} />
        </I18nProvider>,
      );
    });

    fireEvent.click(await screen.findByRole('button', { name: 'trigger remove' }));

    expect(screen.getByRole('alertdialog').textContent).toContain('移除后，你将无法访问');
    expect(screen.getByRole('alertdialog').querySelector('strong')?.textContent).toBeTruthy();
    expect(state.unshare).not.toHaveBeenCalled();

    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '移除' }));

    await waitFor(() => {
      expect(state.unshare).toHaveBeenCalledExactlyOnceWith('share-1');
    });
    const recent = readRecentlyOpenedProjectEntries();
    expect(recent).toHaveLength(1);
    expect(recent[0]).toMatchObject({
      id: 'project-1',
      workspaceId: 'owner-workspace',
      sharedWithMe: true,
    });
  });

});

describe('SharedWithMeView folder actions', () => {
  it('removes a shared folder through the recipient-only unshare path', async () => {
    state.rows = [];
    state.directoryItems = [{
      isDefaultTeam: true,
      workspaceId: 'shared-space',
      workspaceMemberId: 'viewer-member',
      workspaceType: 'team',
    }];
    state.folders = [{
      folder_id: 'folder-1',
      workspace_id: 'owner-workspace',
      folder_name: 'Shared folder',
      project_count: 1,
      subfolder_count: 0,
      subfolder_preview: [],
      created_at: '2026-09-23T00:00:00.000Z',
    }];

    await act(async () => {
      render(
        <I18nProvider initial="zh-CN">
          <SharedWithMeView onOpenProject={vi.fn()} onCopySharedProject={vi.fn()} />
        </I18nProvider>,
      );
    });

    fireEvent.click(await screen.findByRole('button', { name: '更多操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '移除分享' }));

    expect(screen.getByRole('alertdialog').textContent).toContain('移除后，你将无法访问');
    expect(screen.getByRole('alertdialog').querySelector('strong')?.textContent).toBeTruthy();
    expect(state.unshareFolder).not.toHaveBeenCalled();

    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '移除' }));

    await waitFor(() => {
      expect(state.unshareFolder).toHaveBeenCalledExactlyOnceWith({
        folderId: 'folder-1',
        workspaceId: 'owner-workspace',
        recipientMemberId: 'viewer-member',
      });
    });
  });
});
