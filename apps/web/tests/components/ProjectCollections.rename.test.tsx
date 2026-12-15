// @vitest-environment jsdom
import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalAllView } from '../../src/components/PersonalAllView';
import { PersonalFolderView } from '../../src/components/PersonalFolderView';
import { FolderView, TeamSpaceView } from '../../src/components/TeamSpaceView';
import type { RecentProjectsStrip } from '../../src/components/RecentProjectsStrip';
import type { ProjectTitleHint } from '../../src/components/EntryShell';
import { patchProject } from '../../src/state/projects';
import { resetProjectDisplaySnapshots } from '../../src/state/project-display-cache';
import type { Project } from '../../src/types';

vi.mock('../../src/i18n', () => ({ useT: () => (key: string) => key }));
vi.mock('../../src/router', () => ({ navigate: vi.fn() }));
vi.mock('../../src/components/AddSkillDialog', () => ({ AddSkillDialog: () => null }));
vi.mock('../../src/components/AddMcpDialog', () => ({ AddMcpDialog: () => null }));
vi.mock('../../src/components/CloudSkillList', () => ({ CloudSkillList: () => null }));
vi.mock('../../src/components/CloudMcpList', () => ({ CloudMcpList: () => null }));
vi.mock('../../src/components/RecentProjectsStrip', () => ({
  RecentProjectsStrip: ({ projects, onRename, onOpen }: ComponentProps<typeof RecentProjectsStrip>) => <div>
    {projects.map((project) => <button key={project.id} onClick={() => onOpen(project.id)}>{project.name}</button>)}
    <button onClick={() => onRename?.('p1', 'Requested name')}>rename</button>
  </div>,
}));

const project: Project = {
  id: 'p1', name: '你好 Copy', skillId: null, designSystemId: null,
  createdAt: 1, updatedAt: 1, workspaceId: 'ws',
};
type OpenProject = ComponentProps<typeof PersonalAllView>['onOpenProject'];
let collectionProject: Project;

beforeEach(() => {
  collectionProject = project;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/workspace/directory') return Response.json({ items: [{
      workspaceId: 'ws', workspaceMemberId: 'me', workspaceName: 'Workspace',
      workspaceType: 'team', isDefaultTeam: true, role: 'owner',
      memberStatus: 'active', lifecycleState: 'active',
    }] });
    if (url.includes('/projects')) return Response.json({ code: 0, data: { projects: [collectionProject] }, projects: [{
      projectId: collectionProject.id, name: collectionProject.name, ownerMemberId: 'me',
      sharedAt: '2026-01-01', updatedAt: collectionProject.updatedAt,
    }] });
    return Response.json({ code: 0, data: { folders: [], path: [], folder_id: 'folder', folder_name: 'Folder' } });
  }));
});
afterEach(() => { cleanup(); resetProjectDisplaySnapshots(); vi.unstubAllGlobals(); });

describe.each(['personal', 'personal-folder', 'team', 'team-folder'] as const)('%s project rename', (view) => {
  function renderCollection(open: OpenProject, rename = vi.fn()) {
    if (view === 'personal') return render(<PersonalAllView onOpenProject={open} onDeleteProject={vi.fn()} onRenameProject={rename} />);
    if (view === 'personal-folder') return render(<PersonalFolderView folderId="folder" onOpenProject={open} onRenameProject={rename} />);
    if (view === 'team') return render(<TeamSpaceView teamId="ws" onOpenProject={open} onRenameProject={rename} />);
    return render(<FolderView teamId="ws" folderId="folder" onOpenProject={open} onRenameProject={rename} />);
  }

  it.each([false, true])('uses the persisted name after the request settles (success=%s)', async (success) => {
    let settle!: (value: Project | null) => void;
    const pending = new Promise<Project | null>((resolve) => { settle = resolve; });
    const rename = vi.fn(() => pending);
    const open = vi.fn<OpenProject>();
    renderCollection(open, rename);
    await screen.findByRole('button', { name: project.name });
    fireEvent.click(screen.getByRole('button', { name: 'rename' }));
    await waitFor(() => expect(rename).toHaveBeenCalledWith('p1', 'Requested name', expect.objectContaining({
      workspaceContext: expect.objectContaining({ workspaceId: 'ws', workspaceMemberId: 'me' }),
    })));
    // The collection must never advertise a name the daemon has not saved.
    expect(screen.queryByRole('button', { name: 'Requested name' })).toBeNull();
    await act(async () => { settle(success ? { ...project, name: 'Saved name' } : null); await pending; });
    const expected = success ? 'Saved name' : project.name;
    fireEvent.click(await screen.findByRole('button', { name: expected }));
    expect(open).toHaveBeenCalledWith('p1', undefined, expect.objectContaining({ name: expected }));
  });

  it('shows a name saved from the task view while the collection still returns the old name', async () => {
    const open = vi.fn<OpenProject>();
    const collection = renderCollection(open);
    fireEvent.click(await screen.findByRole('button', { name: project.name }));
    const { workspaceContext } = open.mock.lastCall?.[2] as ProjectTitleHint;
    // The task scope can resolve the same team member with a different role
    // from the directory context used by the collection.
    const taskContext = workspaceContext && (view === 'team' || view === 'team-folder')
      ? { ...workspaceContext, role: 'member' as const }
      : workspaceContext;
    const saved = { ...project, name: 'Saved in task view', updatedAt: 2 };
    let finishSave!: (response: Response) => void;
    vi.mocked(fetch).mockReturnValueOnce(new Promise<Response>((resolve) => { finishSave = resolve; }));
    const saving = patchProject(project.id, { name: saved.name }, taskContext);
    expect(screen.queryByRole('button', { name: saved.name })).toBeNull();

    await act(async () => {
      finishSave(Response.json({ project: saved }));
      await expect(saving).resolves.toEqual(saved);
    });
    fireEvent.click(screen.getByRole('button', { name: saved.name }));
    expect(open).toHaveBeenLastCalledWith('p1', undefined, expect.objectContaining({ name: saved.name }));

    collection.unmount();
    const reopened = renderCollection(open);
    await screen.findByRole('button', { name: saved.name });

    reopened.unmount();
    collectionProject = { ...saved, name: 'Renamed later', updatedAt: 3 };
    renderCollection(open);
    await screen.findByRole('button', { name: collectionProject.name });
  });
});
