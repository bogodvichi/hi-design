// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { notifyTeamProjectsChanged } from '../../src/collab/useWorkspaceContext';
import { FolderView } from '../../src/components/TeamSpaceView';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('shows a newly moved task when returning to the already-open destination folder', async () => {
  const teamId = 'design-team';
  const folderId = 'destination-folder';
  const existingTask = {
    projectId: 'original-task',
    name: 'Original task',
    ownerMemberId: 'team-member',
    sharedAt: '2026-12-01T00:00:00Z',
    metadata: { kind: 'prototype' },
  };
  const movedTask = { ...existingTask, projectId: 'moved-task', name: 'Newly moved task' };
  let folderTasks = [existingTask];

  vi.stubGlobal('IntersectionObserver', undefined);
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/api/workspace/directory') {
      return Response.json({ items: [{
        workspaceId: teamId, workspaceName: 'Design team', workspaceType: 'team',
        workspaceMemberId: 'team-member', role: 'member', memberStatus: 'active', lifecycleState: 'active',
      }] });
    }
    if (url.pathname === '/api/hdw/api/folder/detail') {
      return Response.json({ code: 0, data: { folder_id: folderId, folder_name: 'Destination folder' } });
    }
    if (url.pathname === '/api/workspace/projects/team' && url.searchParams.get('folder_id') === folderId) {
      return Response.json({ projects: folderTasks });
    }
    return Response.json({ code: 0, data: { folders: [] } });
  });

  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(<FolderView active teamId={teamId} folderId={folderId} />); });
  expect(screen.getByText(existingTask.name)).toBeInTheDocument();
  expect(screen.queryByText(movedTask.name)).not.toBeInTheDocument();

  view.rerender(<FolderView active={false} teamId={teamId} folderId={folderId} />);
  folderTasks = [existingTask, movedTask];
  await act(async () => { notifyTeamProjectsChanged(); });

  await act(async () => { view.rerender(<FolderView active teamId={teamId} folderId={folderId} />); });
  expect(screen.getByText(movedTask.name)).toBeInTheDocument();
  expect(screen.getByText(existingTask.name)).toBeInTheDocument();
});
