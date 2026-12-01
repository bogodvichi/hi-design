// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/collab/useWorkspaceContext', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/collab/useWorkspaceContext')>(),
  activateDefaultWorkspace: vi.fn(),
  notifyTeamProjectsChanged: vi.fn(),
  notifyWorkspaceBillingRefresh: vi.fn(),
  notifyWorkspaceContextRefresh: vi.fn(),
  readWorkspaceDirectoryForCurrentGeneration: vi.fn(),
  useSharedSpaceTeamId: vi.fn(() => null),
}));

import { WorkingDirPicker } from '../../src/components/WorkingDirPicker';
import {
  activateDefaultWorkspace,
  readWorkspaceDirectoryForCurrentGeneration,
  useSharedSpaceTeamId,
} from '../../src/collab/useWorkspaceContext';

const mockedActivateDefaultWorkspace = vi.mocked(activateDefaultWorkspace);
const mockedReadDirectory = vi.mocked(readWorkspaceDirectoryForCurrentGeneration);
const mockedSharedSpaceTeamId = vi.mocked(useSharedSpaceTeamId);

function renderPicker() {
  return render(
    <WorkingDirPicker
      workingDir={null}
      recentDirs={[]}
      enableProjectSelection
      onPickDirectory={() => undefined}
      onSelectRecent={() => undefined}
    />,
  );
}

describe('WorkingDirPicker spaces', () => {
  beforeEach(() => {
    localStorage.clear();
    mockedActivateDefaultWorkspace.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('marks the selected project, shows it on the trigger label, and stores the Home folder context', async () => {
    mockedSharedSpaceTeamId.mockReturnValue(null);
    mockedReadDirectory.mockResolvedValue({
      activeWorkspaceId: 'project-b',
      items: [
        {
          workspaceId: 'project-a',
          workspaceName: 'Project A',
          workspaceType: 'team',
          workspaceMemberId: 'member-a',
          memberStatus: 'active',
          lifecycleState: 'active',
        },
        {
          workspaceId: 'project-b',
          workspaceName: 'Project B',
          workspaceType: 'team',
          workspaceMemberId: 'member-b',
          memberStatus: 'active',
          lifecycleState: 'active',
        },
      ],
    } as never);

    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    renderPicker();
    const trigger = screen.getByTestId('working-dir-trigger');
    fireEvent.click(trigger);
    const spaceList = await screen.findByTestId('working-dir-space-list');
    const selectedButton = within(spaceList)
      .getByText('Project B')
      .closest('[data-testid="working-dir-space-item"]') as HTMLButtonElement;
    fireEvent.click(selectedButton);

    expect(JSON.parse(localStorage.getItem('od:home-folder-context') ?? 'null')).toMatchObject({
      workspaceId: 'project-b',
      workspaceName: 'Project B',
      folderId: null,
      folderPath: 'Project B',
      suppressFolderTag: true,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByTestId('working-dir-panel')).toBeNull();
    });
    expect(trigger).toHaveTextContent('Project B');

    fireEvent.click(trigger);
    const reopenedSpaceList = await screen.findByTestId('working-dir-space-list');
    const selectedButtonAfterReopen = within(reopenedSpaceList)
      .getByText('Project B')
      .closest('[data-testid="working-dir-space-item"]') as HTMLButtonElement;
    expect(selectedButtonAfterReopen).toHaveAttribute('aria-current', 'true');
    expect(selectedButtonAfterReopen).toBeDisabled();
    expect(selectedButtonAfterReopen.querySelectorAll('svg')).toHaveLength(2);

    fireEvent.click(screen.getByTestId('working-dir-stop-project'));
    await waitFor(() => {
      expect(screen.queryByTestId('working-dir-panel')).toBeNull();
    });
    expect(mockedActivateDefaultWorkspace).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('od:home-folder-context')).toBeNull();
    expect(screen.queryByText('Project B')).toBeNull();
  });

  it('reuses the cached project list while reopening updates in the background', async () => {
    mockedReadDirectory.mockResolvedValueOnce({
      activeWorkspaceId: null,
      items: [
        {
          workspaceId: 'project-a',
          workspaceName: 'Project A',
          workspaceType: 'team',
          workspaceMemberId: 'member-a',
          memberStatus: 'active',
          lifecycleState: 'active',
        },
        {
          workspaceId: 'project-b',
          workspaceName: 'Project B',
          workspaceType: 'team',
          workspaceMemberId: 'member-b',
          memberStatus: 'active',
          lifecycleState: 'active',
        },
      ],
    } as never);

    renderPicker();
    fireEvent.click(screen.getByTestId('working-dir-trigger'));
    fireEvent.click(await screen.findByText('Project A'));
    await waitFor(() => {
      expect(screen.queryByTestId('working-dir-panel')).toBeNull();
    });

    mockedReadDirectory.mockReturnValueOnce(new Promise(() => undefined));
    fireEvent.click(screen.getByTestId('working-dir-trigger'));

    const spaceList = screen.getByTestId('working-dir-space-list');
    expect(within(spaceList).getByText('Project A')).toBeTruthy();
    expect(mockedReadDirectory).toHaveBeenNthCalledWith(1);
    expect(mockedReadDirectory).toHaveBeenNthCalledWith(2);
  });

  it('hides shared-space entries from the project list', async () => {
    mockedSharedSpaceTeamId.mockReturnValue('shared-space');
    mockedReadDirectory.mockResolvedValue({
      activeWorkspaceId: 'project-a',
      items: [
        {
          workspaceId: 'shared-space',
          workspaceName: 'Shared Space',
          workspaceType: 'team',
          workspaceMemberId: 'shared-member',
          memberStatus: 'active',
          lifecycleState: 'active',
        },
        {
          workspaceId: 'project-a',
          workspaceName: 'Project A',
          workspaceType: 'team',
          workspaceMemberId: 'member-a',
          memberStatus: 'active',
          lifecycleState: 'active',
        },
      ],
    } as never);

    renderPicker();
    fireEvent.click(screen.getByTestId('working-dir-trigger'));
    await waitFor(() => {
      expect(screen.getByText('Project A')).toBeTruthy();
    });
    expect(screen.queryByText('Shared Space')).toBeNull();
  });

  it('defaults a team task draft to the current project', async () => {
    const onClearProjectSelection = vi.fn();
    mockedReadDirectory.mockResolvedValue({
      activeWorkspaceId: 'default-project',
      items: [
        {
          workspaceId: 'default-project',
          workspaceName: 'Default Team',
          workspaceType: 'team',
          workspaceMemberId: 'default-member',
          memberStatus: 'active',
          lifecycleState: 'active',
        },
        {
          workspaceId: 'other-project',
          workspaceName: 'Other Team',
          workspaceType: 'team',
          workspaceMemberId: 'other-member',
          memberStatus: 'active',
          lifecycleState: 'active',
        },
      ],
    } as never);

    render(
      <WorkingDirPicker
        workingDir={null}
        recentDirs={[]}
        enableProjectSelection
        defaultSelectedProject={{
          workspaceId: 'default-project',
          workspaceName: 'Default Team',
        }}
        onClearProjectSelection={onClearProjectSelection}
        onPickDirectory={() => undefined}
        onSelectRecent={() => undefined}
      />,
    );

    expect(screen.getByTestId('working-dir-trigger')).toHaveTextContent('Default Team');
    fireEvent.click(screen.getByTestId('working-dir-trigger'));
    const spaceList = await screen.findByTestId('working-dir-space-list');
    const defaultButton = within(spaceList)
      .getByText('Default Team')
      .closest('[data-testid="working-dir-space-item"]') as HTMLButtonElement;
    expect(defaultButton).toHaveAttribute('aria-current', 'true');
    expect(defaultButton).toBeDisabled();

    fireEvent.click(within(spaceList).getByText('Other Team'));
    await waitFor(() => {
      expect(screen.queryByTestId('working-dir-panel')).toBeNull();
    });
    expect(JSON.parse(localStorage.getItem('od:home-folder-context') ?? 'null')).toMatchObject({
      workspaceId: 'other-project',
      workspaceName: 'Other Team',
    });
    expect(screen.getByTestId('working-dir-trigger')).toHaveTextContent('Other Team');

    fireEvent.click(screen.getByTestId('working-dir-trigger'));
    fireEvent.click(await screen.findByTestId('working-dir-stop-project'));
    expect(onClearProjectSelection).toHaveBeenCalledTimes(1);
  });

  it('keeps an explicit project selection ahead of the task-draft default', () => {
    localStorage.setItem('od:home-folder-context', JSON.stringify({
      workspaceId: 'explicit-project',
      workspaceName: 'Explicit Team',
    }));

    render(
      <WorkingDirPicker
        workingDir={null}
        recentDirs={[]}
        enableProjectSelection
        defaultSelectedProject={{
          workspaceId: 'default-project',
          workspaceName: 'Default Team',
        }}
        onPickDirectory={() => undefined}
        onSelectRecent={() => undefined}
      />,
    );

    expect(screen.getByTestId('working-dir-trigger')).toHaveTextContent('Explicit Team');
  });

  it('clears a selected local directory when a project is selected', async () => {
    mockedReadDirectory.mockResolvedValue({
      activeWorkspaceId: null,
      items: [
        {
          workspaceId: 'project-a',
          workspaceName: 'Project A',
          workspaceType: 'team',
          workspaceMemberId: 'member-a',
          memberStatus: 'active',
          lifecycleState: 'active',
        },
      ],
    } as never);
    const onClear = vi.fn();
    render(
      <WorkingDirPicker
        workingDir="C:/code/project"
        recentDirs={[]}
        enableProjectSelection
        onPickDirectory={() => undefined}
        onSelectRecent={() => undefined}
        onClear={onClear}
      />,
    );

    fireEvent.click(screen.getByTestId('working-dir-trigger'));
    fireEvent.click(await screen.findByText('Project A'));

    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('clears a selected project when a recent directory is selected', async () => {
    localStorage.setItem('od:home-folder-context', JSON.stringify({
      workspaceId: 'project-a',
      workspaceName: 'Project A',
    }));
    mockedReadDirectory.mockResolvedValue({ activeWorkspaceId: null, items: [] } as never);
    render(
      <WorkingDirPicker
        workingDir={null}
        recentDirs={['C:/code/recent']}
        enableProjectSelection
        onPickDirectory={() => undefined}
        onSelectRecent={() => undefined}
      />,
    );

    fireEvent.click(screen.getByTestId('working-dir-trigger'));
    fireEvent.click(screen.getByTestId('working-dir-recent'));
    fireEvent.click(screen.getByText('C:/code/recent'));

    expect(localStorage.getItem('od:home-folder-context')).toBeNull();
    await waitFor(() => expect(mockedActivateDefaultWorkspace).toHaveBeenCalledTimes(1));
  });
});
