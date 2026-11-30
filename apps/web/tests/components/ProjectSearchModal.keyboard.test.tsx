// @vitest-environment jsdom

// The ⌘K palette is reached and driven from the keyboard, so ↑/↓ must move the
// highlight and Enter must open the highlighted project — all without moving
// focus off the search input, which would stall typing.

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  renderHook,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildProjectSearchCatalog,
  buildStableProjectSearchCatalog,
  PROJECT_SEARCH_RECENT_QUERIES_STORAGE_KEY,
  ProjectSearchModal,
  useStableProjectSearchCatalog,
} from '../../src/components/ProjectSearchModal';
import { I18nProvider } from '../../src/i18n';
import type { Project } from '../../src/types';
import type {
  WorkspaceCollabContext,
  WorkspaceDirectoryItem,
} from '@open-design/contracts';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.useRealTimers();
});

function project(id: string, name: string, updatedAt: number): Project {
  return {
    id,
    name,
    createdAt: updatedAt,
    updatedAt,
    metadata: {},
  } as unknown as Project;
}

// Deliberately unsorted: the palette ranks by recency, so the rendered order
// (and therefore what ↑/↓ walk through) is newest-first, not input order.
const PROJECTS = [
  project('older', 'Older deck', 1_000),
  project('newest', 'Newest deck', 3_000),
  project('middle', 'Middle deck', 2_000),
];

const WORKSPACE_CONTEXT = {
  workspaceId: 'workspace-team',
  workspaceType: 'team',
  workspaceMemberId: 'member-1',
  workspaceName: 'Design Team',
  role: 'member',
  memberStatus: 'active',
  lifecycleState: 'active',
  permissions: {
    canShareProjects: false,
    canWriteSyncedFiles: false,
  },
} as WorkspaceCollabContext;

function workspace(
  id: string,
  name: string,
  overrides: Partial<WorkspaceDirectoryItem> = {},
): WorkspaceDirectoryItem {
  return {
    workspaceId: id,
    workspaceName: name,
    workspaceType: 'team',
    workspaceMemberId: `member-${id}`,
    role: 'member',
    memberStatus: 'active',
    lifecycleState: 'active',
    ...overrides,
  };
}

function renderPalette(
  onOpenProject = vi.fn(),
  onClose = vi.fn(),
  projects = PROJECTS,
  workspaceContext: WorkspaceCollabContext | null = null,
  workspaceItems: WorkspaceDirectoryItem[] = [],
  onOpenWorkspace = vi.fn(),
  sharedSpaceTeamId: string | null = null,
) {
  render(
    <I18nProvider>
      <ProjectSearchModal
        projects={projects}
        workspaceItems={workspaceItems}
        workspaceContext={workspaceContext}
        sharedSpaceTeamId={sharedSpaceTeamId}
        onOpenProject={onOpenProject}
        onOpenWorkspace={onOpenWorkspace}
        onClose={onClose}
      />
    </I18nProvider>,
  );
  return { onOpenProject, onOpenWorkspace, onClose };
}

function activeName(): string | undefined {
  const active = document.querySelector('.project-search-results .project-search-item.is-active');
  return active?.querySelector('.project-search-item-name')?.textContent?.trim();
}

describe('ProjectSearchModal keyboard navigation', () => {
  it('keeps the last authoritative task catalog while a route reloads the list', () => {
    const cachedTask = project('cached-task', 'Cached task', 3_000);
    const freshTask = project('fresh-task', 'Fresh task', 4_000);
    const { rerender, result } = renderHook(
      (props: { projects: Project[]; identityKey: number }) =>
        useStableProjectSearchCatalog(props.projects, props.identityKey),
      { initialProps: { projects: [cachedTask], identityKey: 1 } },
    );

    expect(result.current.map((item) => item.id)).toEqual(['cached-task']);

    rerender({ projects: [], identityKey: 1 });
    expect(result.current.map((item) => item.id)).toEqual(['cached-task']);

    rerender({ projects: [freshTask], identityKey: 1 });
    expect(result.current.map((item) => item.id)).toEqual(
      expect.arrayContaining(['cached-task', 'fresh-task']),
    );

    rerender({ projects: [], identityKey: 2 });
    expect(result.current).toEqual([]);
  });

  it('merges cached task catalogs without relying on opened-project records', () => {
    const cachedTask = project('cached-task', 'Cached task', 3_000);
    const renamedTask = { ...cachedTask, name: 'Renamed task' };
    const freshTask = project('fresh-task', 'Fresh task', 4_000);

    expect(
      buildStableProjectSearchCatalog([freshTask], [cachedTask]).map(
        (item) => item.id,
      ),
    ).toEqual(['cached-task', 'fresh-task']);
    expect(
      buildStableProjectSearchCatalog([renamedTask], [cachedTask]),
    ).toEqual([renamedTask]);
  });

  it('omits unmaterialized shared-project placeholders from search caches', () => {
    const placeholder = {
      ...project('shared-placeholder', '共享项目', 5_000),
      metadata: { kind: 'other' as const, sharedProjectPlaceholderAt: 5_000 },
    };
    const realTask = project('real-task', 'Real task', 4_000);

    expect(buildProjectSearchCatalog([placeholder], [])).toEqual([]);
    expect(buildProjectSearchCatalog([], [], [placeholder])).toEqual([]);
    expect(
      buildStableProjectSearchCatalog([realTask], [placeholder]),
    ).toEqual([realTask]);
  });

  it('uses the same section title style for recent searches and recent tasks', () => {
    window.localStorage.setItem(
      PROJECT_SEARCH_RECENT_QUERIES_STORAGE_KEY,
      JSON.stringify(['Shoe']),
    );
    renderPalette(vi.fn(), vi.fn(), PROJECTS, WORKSPACE_CONTEXT);

    expect(screen.getByText('Recent tasks')).toBeTruthy();
    expect(screen.getByText('Recent searches')).toBeTruthy();
    expect(
      Array.from(document.querySelectorAll('.project-search-section-title'))
        .map((title) => title.textContent?.trim()),
    ).toEqual(['Recent searches', 'Recent tasks']);
    expect(document.querySelector('.project-search-section-subtitle')).toBeNull();
    expect(document.querySelector('.project-search-subheading')).toBeNull();
    expect(screen.getAllByRole('option')).toHaveLength(3);
    expect(document.querySelector('.project-search-tag--task')).toBeNull();
  });

  it('shows only the six most recent tasks before a search starts', () => {
    const manyProjects = Array.from({ length: 8 }, (_, index) =>
      project(`task-${index}`, `Task ${index}`, index));
    renderPalette(vi.fn(), vi.fn(), manyProjects, WORKSPACE_CONTEXT);

    const results = screen.getAllByRole('option');
    expect(results).toHaveLength(6);
    expect(
      results.map((result) =>
        result.querySelector('.project-search-item-name')?.textContent?.trim()),
    ).toEqual(['Task 7', 'Task 6', 'Task 5', 'Task 4', 'Task 3', 'Task 2']);
  });

  it('restores the six most recent tasks after clearing a search with recent history', () => {
    window.localStorage.setItem(
      PROJECT_SEARCH_RECENT_QUERIES_STORAGE_KEY,
      JSON.stringify(Array.from({ length: 10 }, (_, index) => `query-${index}`)),
    );
    const manyProjects = Array.from({ length: 8 }, (_, index) =>
      project(`task-${index}`, `Task ${index}`, index));
    renderPalette(vi.fn(), vi.fn(), manyProjects, WORKSPACE_CONTEXT);
    const input = screen.getByTestId('project-search-input');

    expect(screen.getAllByRole('option')).toHaveLength(6);

    fireEvent.change(input, { target: { value: 'Task 0' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);

    fireEvent.change(input, { target: { value: '' } });
    expect(
      screen.getAllByRole('option').map((result) =>
        result.querySelector('.project-search-item-name')?.textContent?.trim()),
    ).toEqual(['Task 7', 'Task 6', 'Task 5', 'Task 4', 'Task 3', 'Task 2']);
  });

  it('keeps searching the full task catalog beyond the initial recent six', () => {
    const manyProjects = Array.from({ length: 8 }, (_, index) =>
      project(`task-${index}`, `Task ${index}`, index));
    renderPalette(vi.fn(), vi.fn(), manyProjects, WORKSPACE_CONTEXT);

    fireEvent.change(screen.getByTestId('project-search-input'), {
      target: { value: 'Task 0' },
    });

    expect(screen.getAllByRole('option').map((result) =>
      result.getAttribute('data-testid'))).toEqual(['project-search-item-task-0']);
  });

  it.each(['close button', 'Escape'])('dismisses with %s and restores the opener focus', async (method) => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    try {
      const { onClose, onOpenProject } = renderPalette();
      const input = screen.getByTestId('project-search-input');
      await waitFor(() => expect(document.activeElement).toBe(input));
      if (method === 'close button') {
        fireEvent.click(screen.getByRole('button', { name: /close|关闭/i }));
      } else {
        fireEvent.keyDown(input, { key: 'Escape' });
      }
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onOpenProject).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(opener);
    } finally {
      opener.remove();
    }
  });

  it('searches personal drafts together with shared workspace projects', () => {
    const personalProject = project('personal-white-shoes', '白色慢跑鞋棚拍商品图', 4_000);
    const sharedProject = project('shared-blue-shoes', '共享蓝色跑鞋', 3_000);
    const projects = buildProjectSearchCatalog([personalProject], [sharedProject]);

    renderPalette(vi.fn(), vi.fn(), projects);
    fireEvent.change(screen.getByTestId('project-search-input'), {
      target: { value: '白色' },
    });

    expect(screen.getByTestId('project-search-item-personal-white-shoes')).toBeTruthy();
  });

  it('uses the shared catalog card when the same project appears twice', () => {
    const localCard = project('shared-project', 'Stale local title', 1_000);
    const sharedCard = project('shared-project', 'Current shared title', 2_000);

    expect(buildProjectSearchCatalog([localCard], [sharedCard])).toEqual([sharedCard]);
  });

  it('falls back to the project catalog, not opened-project records', () => {
    const scopedCard = project('scoped-task', 'Scoped task', 2_000);
    const fallbackCard = project('fallback-task', 'Fallback task', 1_000);

    expect(
      buildProjectSearchCatalog([], [], [fallbackCard]),
    ).toEqual([fallbackCard]);
    expect(buildProjectSearchCatalog([scopedCard], [], [fallbackCard])).toEqual([
      scopedCard,
    ]);
  });

  it('shows no-match feedback only after a query', () => {
    renderPalette(vi.fn(), vi.fn(), []);

    expect(screen.queryByText('No matches')).toBeNull();

    fireEvent.change(screen.getByTestId('project-search-input'), {
      target: { value: 'no-such-project' },
    });
    expect(screen.getByText('No matches')).toBeTruthy();
  });

  it('excludes Shared Space by its flag even when the directory omits the ID', () => {
    const workspaceItems = [
      workspace('workspace-normal', 'Design operations'),
      workspace('workspace-irdms', 'Design IRDMS project', {
        workspaceKind: 'irdms',
      }),
      workspace('workspace-shared', 'Design Shared Space', {
        isSharedSpace: true,
      }),
    ];
    const task = project('design-task', 'Design task', 5_000);
    renderPalette(
      vi.fn(),
      vi.fn(),
      [task],
      WORKSPACE_CONTEXT,
      workspaceItems,
    );

    fireEvent.change(screen.getByTestId('project-search-input'), {
      target: { value: 'Design' },
    });

    const results = screen.getAllByRole('option');
    expect(results.map((result) => result.getAttribute('data-testid'))).toEqual([
      'project-search-workspace-workspace-normal',
      'project-search-workspace-workspace-irdms',
      'project-search-item-design-task',
    ]);
    const [workspaceResult, irdmsResult, taskResult] = results;
    if (!workspaceResult || !irdmsResult || !taskResult) {
      throw new Error('Expected project and task search results');
    }
    const normalIcon = workspaceResult.querySelector('.project-search-item-thumb svg');
    const irdmsIcon = irdmsResult.querySelector('.project-search-item-thumb svg');
    expect(normalIcon?.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(normalIcon?.querySelector('path')?.getAttribute('d')).toMatch(/^M17 7C/);
    expect(irdmsIcon?.getAttribute('viewBox')).toBe('0 0 72 72');
    expect(irdmsIcon?.querySelector('circle')).not.toBeNull();
    expect(
      within(workspaceResult).getByText('Project').className,
    ).toContain('project-search-tag--project');
    expect(
      within(irdmsResult).getByText('IRDMS').className,
    ).toContain('project-search-tag--irdms');
    expect(
      within(taskResult).getByText('Task').className,
    ).toContain('project-search-tag--task');
    expect(
      screen.queryByTestId('project-search-workspace-workspace-shared'),
    ).toBeNull();
  });

  it('excludes Shared Space by its workspace ID even when the flag is missing', () => {
    const workspaceItems = [
      workspace('workspace-normal', 'Design operations'),
      workspace('workspace-shared-id', 'Design Shared Space'),
    ];
    renderPalette(
      vi.fn(),
      vi.fn(),
      PROJECTS,
      WORKSPACE_CONTEXT,
      workspaceItems,
      vi.fn(),
      'workspace-shared-id',
    );

    fireEvent.change(screen.getByTestId('project-search-input'), {
      target: { value: 'Design' },
    });

    expect(screen.getAllByRole('option').map((result) =>
      result.getAttribute('data-testid'))).toEqual([
      'project-search-workspace-workspace-normal',
    ]);
  });

  it('shows a relative updated time for projects when one is available', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-19T12:00:00.000Z'));
    const workspaceItems = [
      workspace('workspace-activity', 'Activity project', {
        updatedAt: Date.now() - 2 * 60 * 60 * 1_000,
      }),
      workspace('workspace-no-activity', 'Activity without timestamp'),
    ];
    renderPalette(
      vi.fn(),
      vi.fn(),
      PROJECTS,
      WORKSPACE_CONTEXT,
      workspaceItems,
    );

    fireEvent.change(screen.getByTestId('project-search-input'), {
      target: { value: 'Activity' },
    });

    const withActivity = screen.getByTestId(
      'project-search-workspace-workspace-activity',
    );
    const withoutActivity = screen.getByTestId(
      'project-search-workspace-workspace-no-activity',
    );
    expect(
      within(withActivity).getByText('2h ago').className,
    ).toContain('project-search-item-meta');
    expect(withoutActivity.querySelector('.project-search-item-meta')).toBeNull();
  });

  it('highlights the top match first and walks the list with the arrow keys', () => {
    renderPalette();
    const input = screen.getByTestId('project-search-input');

    expect(activeName()).toBe('Newest deck');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(activeName()).toBe('Middle deck');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(activeName()).toBe('Older deck');

    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(activeName()).toBe('Middle deck');
  });

  it('wraps around at both ends', () => {
    renderPalette();
    const input = screen.getByTestId('project-search-input');

    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(activeName()).toBe('Older deck');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(activeName()).toBe('Newest deck');
  });

  it('opens the highlighted project on Enter and closes the palette', () => {
    const onOpenProject = vi.fn();
    const onClose = vi.fn();
    renderPalette(onOpenProject, onClose);
    const input = screen.getByTestId('project-search-input');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onOpenProject).toHaveBeenCalledWith('middle');
    expect(onClose).toHaveBeenCalled();
  });

  it('walks from a matching project into tasks and opens the correct result type', () => {
    const onOpenProject = vi.fn();
    const onOpenWorkspace = vi.fn();
    const matchingWorkspace = workspace('workspace-shoes', 'Shoe workspace');
    const matchingTask = project('shoe-task', 'Shoe task', 2_000);
    renderPalette(
      onOpenProject,
      vi.fn(),
      [matchingTask],
      WORKSPACE_CONTEXT,
      [matchingWorkspace],
      onOpenWorkspace,
    );
    const input = screen.getByTestId('project-search-input');

    fireEvent.change(input, { target: { value: 'shoe' } });
    expect(activeName()).toBe('Shoe workspace');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(activeName()).toBe('Shoe task');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onOpenProject).toHaveBeenCalledWith('shoe-task');
    expect(onOpenWorkspace).not.toHaveBeenCalled();
  });

  it('restarts the highlight at the top match when the query re-ranks the list', () => {
    renderPalette();
    const input = screen.getByTestId('project-search-input');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(activeName()).toBe('Older deck');

    fireEvent.change(input, { target: { value: 'Middle' } });

    // The stale index would have pointed past the end of the filtered list.
    expect(activeName()).toBe('Middle deck');

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('project-search-item-middle')).toBeTruthy();
  });

  it('ignores the arrow keys when nothing matches', () => {
    renderPalette();
    const input = screen.getByTestId('project-search-input');

    fireEvent.change(input, { target: { value: 'no-such-project' } });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(activeName()).toBeUndefined();
  });

  it('remembers recent searches with case-insensitive dedupe and a ten-item limit', () => {
    vi.useFakeTimers();
    renderPalette();
    const input = screen.getByTestId('project-search-input') as HTMLInputElement;

    for (let index = 0; index < 11; index += 1) {
      fireEvent.change(input, { target: { value: `query-${index}` } });
      act(() => {
        vi.advanceTimersByTime(400);
      });
    }

    const stored = JSON.parse(
      window.localStorage.getItem(PROJECT_SEARCH_RECENT_QUERIES_STORAGE_KEY) ?? '[]',
    ) as string[];
    expect(stored).toHaveLength(10);
    expect(stored[0]).toBe('query-10');
    expect(stored).not.toContain('query-0');

    fireEvent.change(input, { target: { value: 'Repeated' } });
    act(() => vi.advanceTimersByTime(400));
    fireEvent.change(input, { target: { value: 'repeated' } });
    act(() => vi.advanceTimersByTime(400));
    const deduped = JSON.parse(
      window.localStorage.getItem(PROJECT_SEARCH_RECENT_QUERIES_STORAGE_KEY) ?? '[]',
    ) as string[];
    expect(deduped.filter((entry) => entry.toLowerCase() === 'repeated')).toEqual([
      'repeated',
    ]);

    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByText('Recent searches')).toBeTruthy();
    expect(screen.getAllByTestId(/^project-search-history-/)).toHaveLength(10);

    fireEvent.click(screen.getByTestId('project-search-history-repeated'));
    expect(input.value).toBe('repeated');
  });

  it('uses server-derived project authority for Team project cover URLs', () => {
    const teamProject = {
      ...project('team-project', 'Team project', 4_000),
      metadata: {
        entryFile: 'cover.png',
        kind: 'image',
      },
    } as Project;
    renderPalette(vi.fn(), vi.fn(), [teamProject], WORKSPACE_CONTEXT);

    const image = screen.getByTestId('project-search-item-team-project').querySelector('img');
    expect(image?.getAttribute('src')).toBe(
      '/api/projects/team-project/raw/cover.png?v=4000',
    );
  });
});
