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

import { ProjectLocationPicker } from '../../src/components/ProjectLocationPicker';
import {
  activateDefaultWorkspace,
  readWorkspaceDirectoryForCurrentGeneration,
  useSharedSpaceTeamId,
} from '../../src/collab/useWorkspaceContext';

const mockedActivateDefaultWorkspace = vi.mocked(activateDefaultWorkspace);
const mockedReadDirectory = vi.mocked(readWorkspaceDirectoryForCurrentGeneration);
const mockedSharedSpaceTeamId = vi.mocked(useSharedSpaceTeamId);

function renderPicker() {
  return render(<ProjectLocationPicker />);
}

describe('ProjectLocationPicker spaces', () => {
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
    const trigger = screen.getByTestId('project-location-trigger');
    expect(trigger).toHaveTextContent('Choose project');
    expect(screen.queryByRole('button', { name: 'Work outside a project' })).toBeNull();
    fireEvent.click(trigger);
    const panel = screen.getByTestId('project-location-panel');
    const search = within(panel).getByRole('searchbox', { name: 'Search projects' });
    expect(within(panel).getAllByRole('separator')).toHaveLength(2);
    expect(within(panel).getByRole('menuitem', { name: 'New project' })).toBeEnabled();
    expect(within(panel).queryByRole('menuitem', { name: 'Work outside a project' })).toBeNull();
    expect(within(panel).queryByTestId('working-dir-pick')).toBeNull();
    const spaceList = await screen.findByTestId('project-location-space-list');
    fireEvent.change(search, { target: { value: 'Project B' } });
    expect(within(spaceList).queryByText('Project A')).toBeNull();
    const selectedButton = within(spaceList)
      .getByText('Project B')
      .closest('[data-testid="project-location-space-item"]') as HTMLButtonElement;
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
      expect(screen.queryByTestId('project-location-panel')).toBeNull();
    });
    expect(trigger).toHaveTextContent('Project B');

    fireEvent.click(within(trigger).getByText('Project B'));
    const reopenedSpaceList = await screen.findByTestId('project-location-space-list');
    const selectedButtonAfterReopen = within(reopenedSpaceList)
      .getByText('Project B')
      .closest('[data-testid="project-location-space-item"]') as HTMLButtonElement;
    expect(selectedButtonAfterReopen).toHaveAttribute('aria-current', 'true');
    expect(selectedButtonAfterReopen).toBeDisabled();
    expect(selectedButtonAfterReopen.querySelectorAll('svg')).toHaveLength(1);
    expect(selectedButtonAfterReopen.firstElementChild?.tagName).toBe('svg');
    expect(selectedButtonAfterReopen.lastElementChild).toHaveTextContent('Project B');
    expect(within(reopenedSpaceList).queryByRole('button')).toBeNull();

    expect(screen.getByRole('menuitem', { name: 'Work outside a project' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Work outside a project' }));
    await waitFor(() => {
      expect(screen.queryByTestId('project-location-panel')).toBeNull();
    });
    expect(mockedActivateDefaultWorkspace).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('od:home-folder-context')).toBeNull();
    expect(screen.queryByText('Project B')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Work outside a project' })).toBeNull();
    fireEvent.click(trigger);
    expect(screen.queryByRole('menuitem', { name: 'Work outside a project' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'New project' }));
    const dialog = await screen.findByRole('dialog', { name: 'Create project' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveTextContent('Choose project');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('hides the action to leave a project when only a personal folder is selected', async () => {
    localStorage.setItem('od:home-folder-context', JSON.stringify({ folderId: 'personal-folder' }));
    mockedReadDirectory.mockResolvedValue({ activeWorkspaceId: null, items: [] });

    renderPicker();
    fireEvent.click(screen.getByRole('button', { name: 'Choose project' }));

    expect(await screen.findByText('No available projects')).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: 'Work outside a project' })).toBeNull();
  });

  it('reuses the cached project list while reopening updates in the background', async () => {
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
    fireEvent.click(screen.getByTestId('project-location-trigger'));
    fireEvent.click(await screen.findByText('Project A'));
    await waitFor(() => {
      expect(screen.queryByTestId('project-location-panel')).toBeNull();
    });

    mockedReadDirectory.mockReturnValueOnce(new Promise(() => undefined));
    fireEvent.click(screen.getByTestId('project-location-trigger'));

    const spaceList = screen.getByTestId('project-location-space-list');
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
    fireEvent.click(screen.getByTestId('project-location-trigger'));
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
      <ProjectLocationPicker
        defaultSelectedProject={{
          workspaceId: 'default-project',
          workspaceName: 'Default Team',
        }}
        onClearProjectSelection={onClearProjectSelection}
      />,
    );

    expect(screen.getByTestId('project-location-trigger')).toHaveTextContent('Default Team');
    fireEvent.click(screen.getByTestId('project-location-trigger'));
    const spaceList = await screen.findByTestId('project-location-space-list');
    const defaultButton = within(spaceList)
      .getByText('Default Team')
      .closest('[data-testid="project-location-space-item"]') as HTMLButtonElement;
    expect(defaultButton).toHaveAttribute('aria-current', 'true');
    expect(defaultButton).toBeDisabled();

    fireEvent.click(within(spaceList).getByText('Other Team'));
    await waitFor(() => {
      expect(screen.queryByTestId('project-location-panel')).toBeNull();
    });
    expect(JSON.parse(localStorage.getItem('od:home-folder-context') ?? 'null')).toMatchObject({
      workspaceId: 'other-project',
      workspaceName: 'Other Team',
    });
    expect(screen.getByTestId('project-location-trigger')).toHaveTextContent('Other Team');

    fireEvent.click(screen.getByTestId('project-location-trigger'));
    const stop = await screen.findByTestId('project-location-stop-project');
    expect(stop).toHaveTextContent('Work outside a project');
    fireEvent.click(stop);
    expect(onClearProjectSelection).toHaveBeenCalledTimes(1);
  });

  it('keeps an explicit project selection ahead of the task-draft default', () => {
    localStorage.setItem('od:home-folder-context', JSON.stringify({
      workspaceId: 'explicit-project',
      workspaceName: 'Explicit Team',
    }));

    render(
      <ProjectLocationPicker
        defaultSelectedProject={{
          workspaceId: 'default-project',
          workspaceName: 'Default Team',
        }}
      />,
    );

    expect(screen.getByTestId('project-location-trigger')).toHaveTextContent('Explicit Team');
  });
});
