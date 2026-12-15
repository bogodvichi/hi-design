// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { FolderView } from '../../src/components/TeamSpaceView';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('waits for a team folder task to sync before requesting its cover files', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', undefined);
  let synced = false;
  const workspaceId = 'cover-sync-workspace';
  const projectId = 'cloud-cover-task';
  const fileListRequests: number[] = [];
  const coverImage = () => screen.getByRole('listitem').querySelector(
    `img[src^="/api/projects/${projectId}/raw/cover.png"]`,
  );
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/api/workspace/directory') {
      return Response.json({ items: [{
        workspaceId,
        workspaceName: 'Cover sync workspace',
        workspaceMemberId: 'cover-sync-member',
        workspaceType: 'team',
        role: 'member',
        memberStatus: 'active',
        lifecycleState: 'active',
      }] });
    }
    if (url.pathname === '/api/hdw/api/folder/detail') {
      return Response.json({ code: 0, data: { folder_id: 'folder', folder_name: 'Folder' } });
    }
    if (url.pathname === '/api/workspace/projects/team' && url.searchParams.get('folder_id') === 'folder') {
      return Response.json({ projects: [{
        projectId,
        name: 'Cloud cover task',
        ownerMemberId: 'cover-sync-owner',
        sharedAt: '2026-12-04T00:00:00Z',
        updatedAt: 2_000,
        metadata: synced ? { kind: 'prototype' } : {
          kind: 'prototype',
          sharedProjectPlaceholderAt: 2_000,
        },
      }] });
    }
    if (url.pathname === `/api/projects/${projectId}/files`) {
      const status = synced ? 200 : 404;
      fileListRequests.push(status);
      return synced
        ? Response.json({ files: [{ name: 'cover.png', kind: 'image', mime: 'image/png', mtime: 1, size: 1 }] })
        : Response.json({ error: { code: 'PROJECT_NOT_FOUND' } }, { status });
    }
    return Response.json({ code: 0, data: { folders: [], path: [] } });
  });

  await act(async () => {
    render(<FolderView teamId={workspaceId} folderId="folder" />);
  });
  expect(screen.getByText('Cloud cover task')).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(fileListRequests).toEqual([]);
  expect(coverImage()).toBeNull();

  synced = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });

  expect(fileListRequests).toEqual([200]);
  expect(coverImage()).not.toBeNull();
});
