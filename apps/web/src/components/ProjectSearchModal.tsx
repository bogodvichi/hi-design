// Project search palette — opened from the nav rail's search box. A blurred
// full-screen backdrop over a centered card: start with recent tasks, restore
// recent queries, and type to search both selectable projects and task names.
// Portaled to <body> so the blur covers the whole app and the card isn't
// clipped by the rail.
//
// Ported from #5517; the project list and the open handler come from
// EntryShell's REAL merged catalog (own projects + team-shared cards), so a
// not-yet-pulled shared project opens through the same pull-first path as the
// All Projects grid.
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { Project } from '../types';
import { Icon } from './Icon';
import { useT } from '../i18n';
import { relativeTimeLong } from '../utils/chatTime';
import { projectCover } from './RecentProjectsStrip';
import { WorkspaceProjectIcon } from './WorkspaceProjectIcon';
import type {
  WorkspaceCollabContext,
  WorkspaceDirectoryItem,
} from '@open-design/contracts';

interface Props {
  projects: Project[];
  workspaceItems?: readonly WorkspaceDirectoryItem[];
  workspaceContext?: WorkspaceCollabContext | null;
  sharedSpaceTeamId?: string | null;
  onOpenProject: (id: string) => Promise<boolean> | Promise<void> | boolean | void;
  onOpenWorkspace: (workspace: WorkspaceDirectoryItem) => void;
  onClose: () => void;
}

type ProjectSearchResult =
  | { kind: 'workspace'; workspace: WorkspaceDirectoryItem }
  | { kind: 'task'; project: Project };

const EMPTY_WORKSPACE_ITEMS: readonly WorkspaceDirectoryItem[] = [];
const RECENT_SEARCH_LIMIT = 10;
const RECENT_SEARCH_DEBOUNCE_MS = 400;
const RECENT_TASK_LIMIT = 6;

/**
 * A daemon placeholder is not user-visible task content; it exists only while
 * a hub-shared project is being materialized. It must never seed the stable
 * search cache or appear as a "recent task".
 */
function isUnmaterializedSharedSearchPlaceholder(project: Project): boolean {
  return project.metadata?.sharedProjectPlaceholderAt != null;
}

export const PROJECT_SEARCH_RECENT_QUERIES_STORAGE_KEY =
  'od:project-search-recent-queries';

function readRecentSearches(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(PROJECT_SEARCH_RECENT_QUERIES_STORAGE_KEY) ?? '[]',
    ) as unknown;
    if (!Array.isArray(parsed)) return [];
    const searches: string[] = [];
    for (const value of parsed) {
      if (typeof value !== 'string') continue;
      const query = value.trim();
      if (
        !query
        || searches.some((entry) => entry.toLowerCase() === query.toLowerCase())
      ) {
        continue;
      }
      searches.push(query);
      if (searches.length === RECENT_SEARCH_LIMIT) break;
    }
    return searches;
  } catch {
    return [];
  }
}

function writeRecentSearches(searches: readonly string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      PROJECT_SEARCH_RECENT_QUERIES_STORAGE_KEY,
      JSON.stringify(searches),
    );
  } catch {
    // Search remains fully usable when storage is unavailable.
  }
}

function withRecentSearch(searches: readonly string[], value: string): string[] {
  const query = value.trim();
  if (!query) return [...searches];
  const normalized = query.toLowerCase();
  return [
    query,
    ...searches.filter((entry) => entry.trim().toLowerCase() !== normalized),
  ].slice(0, RECENT_SEARCH_LIMIT);
}

/**
 * Workspace search follows the same selectable-membership rule as the switcher,
 * and deliberately excludes the global Shared Space because it is not a
 * searchable project destination.
 */
export function buildWorkspaceSearchCatalog(
  items: readonly WorkspaceDirectoryItem[],
  sharedSpaceTeamId?: string | null,
): WorkspaceDirectoryItem[] {
  const byId = new Map<string, WorkspaceDirectoryItem>();
  for (const item of items) {
    if (
      item.isSharedSpace === true
      || (Boolean(sharedSpaceTeamId) && item.workspaceId === sharedSpaceTeamId)
      || item.memberStatus !== 'active'
      || item.lifecycleState === 'deleted'
      || !item.workspaceId.trim()
    ) {
      continue;
    }
    byId.set(item.workspaceId, item);
  }
  return [...byId.values()];
}

/**
 * Search spans both personal drafts and the shared workspace catalog. Shared
 * cards win if a project temporarily appears in both lists because they carry
 * the authoritative workspace-facing title and metadata.
 * Fallback project records keep the newest tasks visible when the scoped
 * workspace catalogs have no local rows yet.
 */
export function buildProjectSearchCatalog(
  draftProjects: readonly Project[],
  sharedProjects: readonly Project[],
  fallbackProjects: readonly Project[] = [],
): Project[] {
  const projectsById = new Map<string, Project>();
  for (const project of draftProjects) {
    if (!isUnmaterializedSharedSearchPlaceholder(project)) projectsById.set(project.id, project);
  }
  for (const project of sharedProjects) {
    if (!isUnmaterializedSharedSearchPlaceholder(project)) projectsById.set(project.id, project);
  }
  if (projectsById.size === 0) {
    for (const project of fallbackProjects) {
      if (!projectsById.has(project.id) && !isUnmaterializedSharedSearchPlaceholder(project)) {
        projectsById.set(project.id, project);
      }
    }
  }
  return [...projectsById.values()];
}

export function buildStableProjectSearchCatalog(
  projects: readonly Project[],
  cachedProjects: readonly Project[],
): Project[] {
  const projectsById = new Map<string, Project>();
  for (const project of cachedProjects) {
    if (!isUnmaterializedSharedSearchPlaceholder(project)) projectsById.set(project.id, project);
  }
  for (const project of projects) {
    if (!isUnmaterializedSharedSearchPlaceholder(project)) projectsById.set(project.id, project);
  }
  return [...projectsById.values()];
}

export function useStableProjectSearchCatalog(
  projects: readonly Project[],
  identityKey: string | number,
): Project[] {
  const cacheRef = useRef<{ identityKey: string | number; projects: Project[] }>({
    identityKey,
    projects: [],
  });
  const stableProjects = useMemo(() => {
    const cache = cacheRef.current;
    const cachedProjects = cache.identityKey === identityKey ? cache.projects : [];
    return buildStableProjectSearchCatalog(projects, cachedProjects);
  }, [identityKey, projects]);

  useEffect(() => {
    cacheRef.current = { identityKey, projects: stableProjects };
  });

  return stableProjects;
}

export function ProjectSearchModal({
  projects,
  workspaceItems = EMPTY_WORKSPACE_ITEMS,
  workspaceContext = null,
  sharedSpaceTeamId = null,
  onOpenProject,
  onOpenWorkspace,
  onClose,
}: Props) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [recentSearches, setRecentSearches] = useState<string[]>(readRecentSearches);
  // Keyboard-driven selection: the palette is opened by ⌘K and typed into, so
  // the hands are already on the keys — ↑/↓ move the highlight and Enter opens
  // it, without ever leaving the input (which keeps typing responsive).
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const resultsRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const id = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, []);

  const rememberQuery = useCallback((value: string) => {
    setRecentSearches((current) => {
      const next = withRecentSearch(current, value);
      if (
        next.length === current.length
        && next.every((entry, index) => entry === current[index])
      ) {
        return current;
      }
      writeRecentSearches(next);
      return next;
    });
  }, []);

  const trimmedQuery = query.trim();
  const isSearching = trimmedQuery.length > 0;

  useEffect(() => {
    if (!trimmedQuery) return;
    const id = window.setTimeout(
      () => rememberQuery(trimmedQuery),
      RECENT_SEARCH_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(id);
  }, [rememberQuery, trimmedQuery]);

  const close = useCallback(() => {
    rememberQuery(query);
    onClose();
    returnFocusRef.current?.focus();
  }, [onClose, query, rememberQuery]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [close]);

  const searchableWorkspaces = useMemo(
    () => buildWorkspaceSearchCatalog(workspaceItems, sharedSpaceTeamId),
    [sharedSpaceTeamId, workspaceItems],
  );

  const searchResults = useMemo<ProjectSearchResult[]>(() => {
    const sortedTasks = [...projects].sort((a, b) => b.updatedAt - a.updatedAt);
    if (!isSearching) {
      return sortedTasks
        .slice(0, RECENT_TASK_LIMIT)
        .map((project) => ({ kind: 'task', project }));
    }

    const normalizedQuery = trimmedQuery.toLowerCase();
    const workspaceResults = searchableWorkspaces
      .filter((workspace) =>
        workspace.workspaceName.toLowerCase().includes(normalizedQuery))
      .map<ProjectSearchResult>((workspace) => ({ kind: 'workspace', workspace }));
    const taskResults = sortedTasks
      .filter((project) => (project.name || '').toLowerCase().includes(normalizedQuery))
      .map<ProjectSearchResult>((project) => ({ kind: 'task', project }));
    return [...workspaceResults, ...taskResults];
  }, [isSearching, projects, searchableWorkspaces, trimmedQuery]);

  // A new query re-ranks the list, so the old index would point at an
  // unrelated row (or past the end) — always restart at the top match.
  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  // Follow the highlight when it walks past the visible window.
  useEffect(() => {
    const container = resultsRef.current;
    const active = container?.querySelector<HTMLElement>('[data-active="true"]');
    active?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, searchResults.length]);

  const openProject = (id: string) => {
    rememberQuery(query);
    void onOpenProject(id);
    onClose();
  };

  const openWorkspace = (workspace: WorkspaceDirectoryItem) => {
    rememberQuery(query);
    onOpenWorkspace(workspace);
    onClose();
  };

  const onInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (searchResults.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((index) => (index + 1) % searchResults.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((index) => (index - 1 + searchResults.length) % searchResults.length);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const target = searchResults[Math.min(activeIndex, searchResults.length - 1)];
      if (target?.kind === 'workspace') openWorkspace(target.workspace);
      if (target?.kind === 'task') openProject(target.project.id);
    }
  };

  return createPortal(
    <div data-dialog-backdrop=""
      className="project-search-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        // Close only when the press lands on the scrim itself. Mousedown (not
        // click) pairs with the card's stopPropagation below, so a drag that
        // starts inside the card and releases on the mask won't dismiss it.
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        data-dialog-surface="standard"
        className="project-search-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('common.search')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div data-dialog-part="header" className="project-search-input-row">
          <Icon name="search" size={16} />
          <input
            ref={inputRef}
            type="text"
            className="project-search-input"
            value={query}
            placeholder={t('common.search')}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onInputKeyDown}
            data-testid="project-search-input"
          />
          <button
            data-dialog-part="close"
            type="button"
            aria-label={t('common.close')}
            onClick={close}
          >
            <Icon name="close" size={16} aria-hidden />
          </button>
        </div>
        <div data-dialog-part="body" className="project-search-results" ref={resultsRef}>
          {!isSearching && recentSearches.length > 0 ? (
            <section
              className="project-search-history"
              aria-labelledby="project-search-recent-searches"
            >
              <div className="project-search-section-heading">
                <span
                  id="project-search-recent-searches"
                  className="project-search-section-title"
                >
                  {t('projectSearch.recentSearches')}
                </span>
              </div>
              <div className="project-search-history-chips">
                {recentSearches.map((recentQuery) => (
                  <button
                    key={recentQuery.toLowerCase()}
                    type="button"
                    className="project-search-history-chip"
                    onClick={() => {
                      rememberQuery(recentQuery);
                      setQuery(recentQuery);
                      inputRef.current?.focus();
                    }}
                    data-testid={`project-search-history-${recentQuery}`}
                  >
                    {recentQuery}
                  </button>
                ))}
              </div>
            </section>
          ) : null}
          <div className="project-search-section-heading">
            <span className="project-search-section-title">
              {isSearching
                ? t('projectSearch.searchResults')
                : t('projectSearch.recentTasks')}
            </span>
          </div>
          <div
            className="project-search-list"
            role="listbox"
            aria-label={
              isSearching
                ? t('projectSearch.searchResults')
                : t('projectSearch.recentTasks')
            }
          >
            {searchResults.length === 0 && isSearching ? (
              <div className="project-search-empty">
                {t('quickSwitcher.noMatches')}
              </div>
            ) : searchResults.length > 0 ? (
              searchResults.map((result, index) => {
                const active = index === activeIndex;
                if (result.kind === 'workspace') {
                  const workspace = result.workspace;
                  return (
                    <button
                      key={`workspace:${workspace.workspaceId}`}
                      type="button"
                      className={`project-search-item${active ? ' is-active' : ''}`}
                      role="option"
                      aria-selected={active}
                      data-active={active ? 'true' : undefined}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => openWorkspace(workspace)}
                      data-testid={`project-search-workspace-${workspace.workspaceId}`}
                    >
                      <span
                        className="project-search-item-thumb project-search-item-thumb--workspace"
                        aria-hidden
                      >
                        <WorkspaceProjectIcon workspaceId={workspace.workspaceId} workspaceKind={workspace.workspaceKind} />
                      </span>
                      <span className="project-search-item-main">
                        <span className="project-search-item-name">
                          {workspace.workspaceName}
                        </span>
                        <span className="project-search-item-badges">
                          <span className="project-search-tag project-search-tag--project">
                            {t('projectSearch.project')}
                          </span>
                          {workspace.workspaceKind === 'irdms' ? (
                            <span className="project-search-tag project-search-tag--irdms">
                              {t('projectSearch.irdms')}
                            </span>
                          ) : null}
                        </span>
                      </span>
                      {typeof workspace.updatedAt === 'number'
                        && Number.isFinite(workspace.updatedAt)
                        && workspace.updatedAt > 0 ? (
                          <span className="project-search-item-meta">
                            {relativeTimeLong(workspace.updatedAt, t)}
                          </span>
                        ) : null}
                    </button>
                  );
                }

                const project = result.project;
                const cover = projectCover(project, null, workspaceContext);
                const showImage =
                  (cover.kind === 'image' || cover.kind === 'logo')
                  && Boolean(cover.src);
                return (
                  <button
                    key={`task:${project.id}`}
                    type="button"
                    className={`project-search-item${active ? ' is-active' : ''}`}
                    role="option"
                    aria-selected={active}
                    data-active={active ? 'true' : undefined}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => openProject(project.id)}
                    data-testid={`project-search-item-${project.id}`}
                  >
                    <span className="project-search-item-thumb" style={cover.style} aria-hidden>
                      {showImage ? (
                        <img src={cover.src} alt="" loading="lazy" />
                      ) : (
                        <span className="project-search-item-glyph">{cover.initial}</span>
                      )}
                    </span>
                    <span className="project-search-item-main">
                      <span className="project-search-item-name">
                        {project.name || t('chat.untitledConversation')}
                      </span>
                      {isSearching ? (
                        <span className="project-search-item-badges">
                          <span className="project-search-tag project-search-tag--task">
                            {t('projectSearch.task')}
                          </span>
                        </span>
                      ) : null}
                    </span>
                    <span className="project-search-item-meta">
                      {relativeTimeLong(project.updatedAt, t)}
                    </span>
                  </button>
                );
              })
            ) : null}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
