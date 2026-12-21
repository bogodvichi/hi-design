// @vitest-environment jsdom

import type { ComponentProps } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/components/home-hero/PlaceholderCarousel', () => ({
  PlaceholderCarousel: () => null,
}));

import { HomeView } from '../../src/components/HomeView';
import { isOpenDesignHostAvailable, pickHostWorkingDir } from '@open-design/host';
import { openFolderDialog } from '../../src/providers/registry';

vi.mock('@open-design/host', async () => {
  const actual = await vi.importActual<typeof import('@open-design/host')>('@open-design/host');
  return {
    ...actual,
    isOpenDesignHostAvailable: vi.fn(),
    pickHostWorkingDir: vi.fn(),
  };
});

vi.mock('../../src/providers/registry', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/registry')>(
    '../../src/providers/registry',
  );
  return {
    ...actual,
    openFolderDialog: vi.fn(),
    fetchProjectFiles: vi.fn().mockResolvedValue([]),
  };
});

const mockedIsHostAvailable = vi.mocked(isOpenDesignHostAvailable);
const mockedPickHostWorkingDir = vi.mocked(pickHostWorkingDir);
const mockedOpenFolderDialog = vi.mocked(openFolderDialog);

function renderHome() {
  return render(
    <HomeView
      projects={[]}
      onSubmit={() => undefined}
      onOpenProject={() => undefined}
      onViewAllProjects={() => undefined}
    />,
  );
}

function renderHomeWith(overrides: Partial<ComponentProps<typeof HomeView>>) {
  return render(
    <HomeView
      projects={[]}
      onSubmit={() => undefined}
      onOpenProject={() => undefined}
      onViewAllProjects={() => undefined}
      {...overrides}
    />,
  );
}

describe('HomeView working-dir picker host fallback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedOpenFolderDialog.mockResolvedValue(null);
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('clears a stale team project selection for a personal task draft', () => {
    localStorage.setItem('od:home-folder-context', JSON.stringify({
      workspaceId: 'previous-team',
      workspaceName: 'Previous Team',
    }));

    renderHomeWith({ taskDraft: true, taskDraftWorkspaceId: null });

    expect(localStorage.getItem('od:home-folder-context')).toBeNull();
  });

  it('seeds an explicit team project for a team task draft', async () => {
    renderHomeWith({
      taskDraft: true,
      taskDraftWorkspaceId: 'target-team',
      taskDraftWorkspaceName: 'Target Team',
    });

    await waitFor(() => {
      expect(screen.getByTestId('project-location-trigger')).toHaveTextContent('Target Team');
    });
    expect(JSON.parse(localStorage.getItem('od:home-folder-context') ?? 'null')).toEqual({
      workspaceId: 'target-team',
      workspaceName: 'Target Team',
      folderId: null,
      suppressFolderTag: true,
    });
  });

  it('shows a closable path tag for a personal folder draft', async () => {
    renderHomeWith({
      taskDraft: true,
      taskDraftFolder: { folderId: 'folder-1', folderPath: 'Design / Components' },
    });

    const tag = await waitFor(() => document.querySelector('.home-hero__folder-tag'));
    expect(tag?.textContent).toContain('Design / Components');
    const divider = tag?.previousElementSibling;
    expect(divider).toHaveClass('home-hero__workdir-divider');
    expect(divider?.previousElementSibling).toBe(screen.getByTestId('working-dir-picker'));
    expect(JSON.parse(localStorage.getItem('od:home-folder-context') ?? 'null')).toEqual({
      folderId: 'folder-1',
      folderPath: 'Design / Components',
    });

    fireEvent.click(document.querySelector('.home-hero__folder-tag-close')!);
    expect(localStorage.getItem('od:home-folder-context')).toBeNull();
    expect(document.querySelector('.home-hero__folder-tag')).toBeNull();
    expect(divider).not.toBeInTheDocument();
  });

  it('keeps a folder tag and selected team project for a team folder draft', async () => {
    renderHomeWith({
      taskDraft: true,
      taskDraftWorkspaceId: 'target-team',
      taskDraftWorkspaceName: 'Target Team',
      taskDraftFolder: { folderId: 'team-folder-1', folderPath: 'Team Folder' },
    });

    await waitFor(() => {
      expect(screen.getByTestId('project-location-trigger')).toHaveTextContent('Target Team');
    });
    expect(document.querySelector('.home-hero__folder-tag')?.textContent).toContain('Team Folder');
    expect(JSON.parse(localStorage.getItem('od:home-folder-context') ?? 'null')).toEqual({
      workspaceId: 'target-team',
      workspaceName: 'Target Team',
      folderId: 'team-folder-1',
      folderPath: 'Team Folder',
    });
  });

  // Regression for the "host unavailable + desktop gate active" case. When the
  // desktop host is present but cannot mint a working-dir token (mixed-version
  // upgrade where the preload lacks project.pickWorkingDir, or a host error),
  // we must NOT fall back to the browser folder dialog: that path yields a raw
  // path with no host token, so the later working-dir POST would be rejected by
  // the desktop auth gate and surface as a confusing late create-time failure.
  it('surfaces the host error instead of falling back to the browser dialog when the host pick fails', async () => {
    mockedIsHostAvailable.mockReturnValue(true);
    mockedPickHostWorkingDir.mockResolvedValue({
      ok: false,
      reason: 'host build does not support pickWorkingDir',
    });

    renderHome();

    fireEvent.click(screen.getByTestId('working-dir-trigger'));
    fireEvent.click(screen.getByTestId('working-dir-pick'));

    await waitFor(() => {
      expect(screen.getByText(/Couldn't open the folder picker/i)).toBeTruthy();
    });
    expect(mockedOpenFolderDialog).not.toHaveBeenCalled();
  });

  // The pure web path (no desktop host) has no token gate, so the raw browser
  // folder path is the expected input and the dialog fallback is correct.
  it('links a folder through the browser dialog and clears it from the trigger', async () => {
    mockedIsHostAvailable.mockReturnValue(false);
    mockedOpenFolderDialog.mockResolvedValue('/Users/me/web-folder');

    renderHome();

    fireEvent.click(screen.getByTestId('working-dir-trigger'));
    fireEvent.click(screen.getByTestId('working-dir-pick'));

    fireEvent.click(await screen.findByText('web-folder'));
    expect(mockedOpenFolderDialog).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('menuitem', { name: 'Unlink folder' })).toBeEnabled();
    const unlinkButton = screen.getByRole('button', { name: 'Unlink folder' });
    expect(unlinkButton).toHaveAttribute('data-tooltip', 'Unlink folder');
    fireEvent.click(unlinkButton);

    expect(screen.queryByTestId('working-dir-panel')).toBeNull();
    expect(screen.queryByText('web-folder')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Unlink folder' })).toBeNull();
    expect(mockedPickHostWorkingDir).not.toHaveBeenCalled();
  });

  // An explicit cancel of the host picker must not pop a second dialog.
  it('does not fall back to the browser dialog when the user cancels the host picker', async () => {
    mockedIsHostAvailable.mockReturnValue(true);
    mockedPickHostWorkingDir.mockResolvedValue({ ok: false, canceled: true });

    renderHome();

    fireEvent.click(screen.getByTestId('working-dir-trigger'));
    fireEvent.click(screen.getByTestId('working-dir-pick'));

    await waitFor(() => {
      expect(mockedPickHostWorkingDir).toHaveBeenCalledTimes(1);
    });
    expect(mockedOpenFolderDialog).not.toHaveBeenCalled();
  });
});
