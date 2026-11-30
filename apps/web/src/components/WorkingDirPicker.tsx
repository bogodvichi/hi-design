import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Dialog, DialogBody, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@open-design/components';
import type {
  WorkspaceDirectoryItem,
  WorkspaceDirectoryResponse,
} from '@open-design/contracts';
import { useT } from '../i18n';
import {
  activateDefaultWorkspace,
  readWorkspaceDirectoryForCurrentGeneration,
  TEAM_PROJECTS_CHANGED_EVENT,
  useSharedSpaceTeamId,
  WORKSPACE_CONTEXT_REFRESH_EVENT,
} from '../collab/useWorkspaceContext';
import { Icon } from './Icon';
import {
  fetchProjectFolderIndex,
  type ProjectFolderNode,
} from './project-picker-data';
import { WORKSPACE_DELETED_EVENT } from '../lib/project-events';
import styles from './WorkingDirPicker.module.css';

interface Props {
  /**
   * Currently selected local working directory shown inline with a clear
   * button, or null to show only the "select" label (e.g. when the selection
   * is surfaced elsewhere, like the project composer's linked-dir chips).
   */
  workingDir: string | null;
  /** Most-recently-used directories, most-recent-first. */
  recentDirs: string[];
  /** Open the native folder picker. */
  onPickDirectory: () => void;
  /** Re-select a previously used directory. */
  onSelectRecent: (dir: string) => void;
  /** Clear the current selection. Only reachable when `workingDir` is set. */
  onClear?: () => void;
  /** Extra class applied to the outer wrapper, for layout by the host. */
  className?: string;
  /** Optional empty-state label for hosts that need a shorter trigger. */
  emptyLabel?: string;
  /** The selected directory no longer exists on disk — flag it in red. */
  invalid?: boolean;
  /**
   * Panel direction. `'down'` (default) suits the Home composer where there
   * is room below; `'up'` suits the in-project composer whose trigger sits at
   * the bottom of the viewport, so a downward panel would be clipped.
   */
  placement?: 'down' | 'up';
  /** Fired when the panel opens, so the host can re-validate freshness. */
  onOpen?: () => void;
  /** Opens the existing create-team / new-project dialog; omit to hide the entry. */
  onOpenNewTeam?: () => void;
  /** Treat a workspace item as the target for the next Home-created project. */
  enableProjectSelection?: boolean;
  /** Project that opened the draft, when switching projects needs confirmation. */
  taskDraftWorkspaceId?: string | null;
  /** Reports that a selected project was cleared, so linked composer state can reset. */
  onClearProjectSelection?: () => void;
  /**
   * The host-provided default for a task draft. Used only until the user makes
   * or clears an explicit selection, so "Choose folder" and "Stop project"
   * keep their existing behavior.
   */
  defaultSelectedProject?: {
    workspaceId: string;
    workspaceName?: string;
  } | null;
}

function basename(dir: string): string {
  return dir.split(/[/\\]/).filter(Boolean).pop() ?? dir;
}

const HOME_FOLDER_CONTEXT_KEY = 'od:home-folder-context';

interface HomeFolderContext {
  workspaceId?: string;
  workspaceName?: string;
  folderId?: string | null;
  folderPath?: string;
  suppressFolderTag?: boolean;
}

interface ProjectLocation extends HomeFolderContext {
  workspaceId: string;
  workspaceName: string;
}

interface FolderTreeState {
  status: 'loading' | 'ready' | 'error';
  folders: ProjectFolderNode[];
}

interface FolderCacheEntry {
  folders: ProjectFolderNode[];
  fetchedAt: number;
}

// Folder/group trees are several requests per workspace. Keep the resolved
// index hot across mounts and revalidate it when the relevant spaces change.
const FOLDER_INDEX_TTL_MS = 30_000;
const folderIndexCache = new Map<string, FolderCacheEntry>();
const folderIndexInflight = new Map<string, Promise<ProjectFolderNode[]>>();

function isPersonalWorkspace(item: WorkspaceDirectoryItem): boolean {
  return item.workspaceType === 'personal';
}

function clearFolderIndexCache(): void {
  folderIndexCache.clear();
  folderIndexInflight.clear();
}

async function readFolderIndex(item: WorkspaceDirectoryItem): Promise<ProjectFolderNode[]> {
  const key = item.workspaceId;
  const cache = folderIndexCache.get(key);
  if (cache && Date.now() - cache.fetchedAt < FOLDER_INDEX_TTL_MS) return cache.folders;
  let request = folderIndexInflight.get(key);
  if (!request) {
    request = fetchProjectFolderIndex(item)
      .then((folders) => {
        folderIndexCache.set(key, { folders, fetchedAt: Date.now() });
        return folders;
      })
      .finally(() => {
        folderIndexInflight.delete(key);
      });
    folderIndexInflight.set(key, request);
  }
  return request;
}

function folderPathFor(folders: ProjectFolderNode[], folderId: string): string {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const names: string[] = [];
  let current = byId.get(folderId);
  while (current) {
    names.unshift(current.name);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return names.join(' / ') || folderId;
}

function descendantsOf(folders: ProjectFolderNode[], parentId: string): ProjectFolderNode[] {
  return folders.filter((folder) => folder.parentId === parentId);
}

/**
 * Working-directory picker: a borderless trigger that opens a panel with
 * "Choose folder" and a "Recent folders" submenu. Picking a directory grants
 * the agent read-only awareness of those local files (via the project's
 * `linkedDirs` → `--add-dir`); it does NOT import the folder into Design
 * Files. Shared by the Home composer and the in-project composer; layout is
 * left to the host via `className`.
 */
export function WorkingDirPicker({
  workingDir,
  recentDirs,
  onPickDirectory,
  onSelectRecent,
  onClear,
  className,
  emptyLabel,
  placement = 'down',
  invalid = false,
  onOpen,
  onOpenNewTeam,
  enableProjectSelection = false,
  taskDraftWorkspaceId = null,
  defaultSelectedProject = null,
  onClearProjectSelection,
}: Props) {
  const t = useT();
  const sharedSpaceTeamId = useSharedSpaceTeamId();
  const [open, setOpen] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const [spaces, setSpaces] = useState<WorkspaceDirectoryItem[] | null>(null);
  const [spacesLoading, setSpacesLoading] = useState(false);
  const [spacesError, setSpacesError] = useState(false);
  const [selectedSpace, setSelectedSpace] = useState<HomeFolderContext | null>(null);
  const [pendingLocation, setPendingLocation] = useState<ProjectLocation | null>(null);
  const [expandedWorkspaces, setExpandedWorkspaces] = useState<Set<string>>(() => new Set());
  const [folderStates, setFolderStates] = useState<Record<string, FolderTreeState>>({});
  const [query, setQuery] = useState('');
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const switchTitleId = useId();
  const switchDescriptionId = useId();
  const defaultSelectionRef = useRef<HomeFolderContext | null>(null);
  const defaultSelectionActiveRef = useRef(false);

  useEffect(() => {
    const defaultWorkspaceId = defaultSelectedProject?.workspaceId.trim();
    defaultSelectionRef.current = defaultWorkspaceId
      ? {
          workspaceId: defaultWorkspaceId,
          workspaceName: defaultSelectedProject?.workspaceName,
        }
      : null;
    if (!enableProjectSelection) {
      defaultSelectionActiveRef.current = false;
      setSelectedSpace(null);
      return;
    }
    if (defaultWorkspaceId) {
      setSelectedSpace((current) => {
        if (current) return current;
        defaultSelectionActiveRef.current = true;
        return defaultSelectionRef.current;
      });
    }
    function syncSelectedSpace() {
      try {
        const raw = localStorage.getItem(HOME_FOLDER_CONTEXT_KEY);
        if (raw) {
          defaultSelectionActiveRef.current = false;
          setSelectedSpace(JSON.parse(raw));
          return;
        }
        setSelectedSpace(defaultSelectionActiveRef.current ? defaultSelectionRef.current : null);
      } catch {
        setSelectedSpace(null);
      }
    }
    syncSelectedSpace();
    window.addEventListener('storage', syncSelectedSpace);
    window.addEventListener('od:folder-context-changed', syncSelectedSpace);
    return () => {
      window.removeEventListener('storage', syncSelectedSpace);
      window.removeEventListener('od:folder-context-changed', syncSelectedSpace);
    };
  }, [enableProjectSelection, defaultSelectedProject?.workspaceId, defaultSelectedProject?.workspaceName]);

  useEffect(() => {
    function onWorkspaceDeleted(event: Event) {
      const deletedId = (event as CustomEvent<{ workspaceId?: string }>).detail?.workspaceId;
      if (
        !deletedId
        || (selectedSpace?.workspaceId !== deletedId
          && defaultSelectionRef.current?.workspaceId !== deletedId)
      ) return;
      defaultSelectionActiveRef.current = false;
      defaultSelectionRef.current = null;
      setSelectedSpace(null);
      void activateDefaultWorkspace().catch(() => {
        // The stale selection is already cleared; ambient fallback happens next
        // time the directory revalidates.
      });
    }
    window.addEventListener(WORKSPACE_DELETED_EVENT, onWorkspaceDeleted);
    return () => window.removeEventListener(WORKSPACE_DELETED_EVENT, onWorkspaceDeleted);
  }, [selectedSpace?.workspaceId, defaultSelectedProject?.workspaceId]);

  // A persisted/default selection can outlive a project deleted in another
  // surface. Wait for a positive directory answer before clearing it: a load
  // failure is "unknown", not proof that the project is gone.
  useEffect(() => {
    if (!enableProjectSelection) return;
    let cancelled = false;
    void readWorkspaceDirectoryForCurrentGeneration()
      .then((directory: WorkspaceDirectoryResponse) => {
        if (cancelled) return;
        const activeWorkspaceIds = new Set(
          (directory.items ?? [])
            .filter((item) => (
              item.workspaceMemberId.trim().length > 0
              && !item.isSharedSpace
              && item.memberStatus === 'active'
              && item.lifecycleState !== 'deleted'
            ))
            .map((item) => item.workspaceId),
        );
        const selectedWorkspaceId = selectedSpace?.workspaceId?.trim();
        const defaultWorkspaceId = defaultSelectionRef.current?.workspaceId?.trim();
        const selectedIsMissing = Boolean(
          selectedWorkspaceId && !activeWorkspaceIds.has(selectedWorkspaceId),
        );
        const defaultIsMissing = Boolean(
          defaultWorkspaceId && !activeWorkspaceIds.has(defaultWorkspaceId),
        );
        if (!selectedIsMissing && !defaultIsMissing) return;

        if (defaultIsMissing) {
          defaultSelectionActiveRef.current = false;
          defaultSelectionRef.current = null;
        }
        if (selectedIsMissing) {
          setSelectedSpace(null);
          try {
            localStorage.removeItem(HOME_FOLDER_CONTEXT_KEY);
          } catch { /* ignore */ }
          window.dispatchEvent(new Event('od:folder-context-changed'));
          onClearProjectSelection?.();
        }
      })
      .catch(() => {
        // Keep the current selection while the directory is unavailable.
      });
    return () => {
      cancelled = true;
    };
  }, [
    enableProjectSelection,
    onClearProjectSelection,
    selectedSpace?.workspaceId,
    defaultSelectedProject?.workspaceId,
  ]);

  useEffect(() => {
    function invalidateFolderTrees() {
      clearFolderIndexCache();
      if (!enableProjectSelection) return;
      setFolderStates((states) => Object.fromEntries(Object.keys(states).map((key) => (
        [key, { status: 'loading', folders: [] } satisfies FolderTreeState]
      ))));
      expandedWorkspaces.forEach((workspaceId) => {
        const item = spaces?.find((candidate) => candidate.workspaceId === workspaceId);
        if (!item) return;
        void readFolderIndex(item)
          .then((folders) => {
            setFolderStates((states) => ({
              ...states,
              [workspaceId]: { status: 'ready', folders },
            }));
          })
          .catch(() => {
            setFolderStates((states) => ({
              ...states,
              [workspaceId]: { status: 'error', folders: [] },
            }));
          });
      });
    }
    window.addEventListener(TEAM_PROJECTS_CHANGED_EVENT, invalidateFolderTrees);
    window.addEventListener(WORKSPACE_CONTEXT_REFRESH_EVENT, invalidateFolderTrees);
    return () => {
      window.removeEventListener(TEAM_PROJECTS_CHANGED_EVENT, invalidateFolderTrees);
      window.removeEventListener(WORKSPACE_CONTEXT_REFRESH_EVENT, invalidateFolderTrees);
    };
  }, [enableProjectSelection, expandedWorkspaces, spaces]);

  useEffect(() => {
    if (!open) {
      setRecentOpen(false);
      return;
    }
    function onPointer(event: MouseEvent) {
      if (wrapRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let mounted = true;
    const hasCachedSpaces = spaces !== null;
    setSpacesError(false);
    setQuery('');
    setSpacesLoading(!hasCachedSpaces);
    readWorkspaceDirectoryForCurrentGeneration()
      .then((directory: WorkspaceDirectoryResponse) => {
        if (!mounted) return;
        setSpaces((directory.items ?? []).filter((item) => (
          item.workspaceMemberId.trim().length > 0
          && !item.isSharedSpace
          && item.memberStatus === 'active'
          && item.lifecycleState !== 'deleted'
        )));
        setSpacesError(false);
      })
      .catch(() => {
        if (!mounted) return;
        setSpaces([]);
        setSpacesError(true);
      })
      .finally(() => {
        if (mounted) setSpacesLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [open]);

  function clearSelectedSpace() {
    if (!enableProjectSelection) return;
    const hadProjectSelection = Boolean(selectedSpace?.workspaceId);
    defaultSelectionActiveRef.current = false;
    setSelectedSpace(null);
    try {
      localStorage.removeItem(HOME_FOLDER_CONTEXT_KEY);
    } catch { /* ignore */ }
    window.dispatchEvent(new Event('od:folder-context-changed'));
    if (hadProjectSelection) {
      onClearProjectSelection?.();
      void activateDefaultWorkspace().catch(() => {
        // The App-level route effect remains the fallback if the explicit
        // revert is unavailable.
      });
    }
  }

  function writeFolderContext(context: HomeFolderContext) {
    try {
      localStorage.setItem(HOME_FOLDER_CONTEXT_KEY, JSON.stringify(context));
    } catch { /* ignore */ }
    window.dispatchEvent(new Event('od:folder-context-changed'));
  }

  function applyLocation(context: HomeFolderContext) {
    if (workingDir && onClear) onClear();
    setSelectedSpace(context);
    writeFolderContext(context);
    setOpen(false);
  }

  function selectProjectLocation(location: ProjectLocation) {
    const currentWorkspaceId = selectedSpace?.workspaceId ?? taskDraftWorkspaceId;
    if (taskDraftWorkspaceId && location.workspaceId !== currentWorkspaceId) {
      setPendingLocation(location);
      setOpen(false);
      return;
    }
    applyLocation(location);
  }

  function closeProjectSwitch() {
    setPendingLocation(null);
    triggerRef.current?.focus();
  }

  function selectSpace(item: WorkspaceDirectoryItem) {
    if (!enableProjectSelection) return;
    if (selectedSpace?.workspaceId === item.workspaceId && !selectedSpace.folderId) return;
    selectProjectLocation({
      workspaceId: item.workspaceId,
      workspaceName: item.workspaceName,
      folderId: null,
      folderPath: item.workspaceName,
      suppressFolderTag: true,
    });
  }

  function selectPersonalRoot() {
    if (!enableProjectSelection) return;
    if (workingDir && onClear) onClear();
    defaultSelectionActiveRef.current = false;
    setSelectedSpace(null);
    try {
      localStorage.removeItem(HOME_FOLDER_CONTEXT_KEY);
    } catch { /* ignore */ }
    window.dispatchEvent(new Event('od:folder-context-changed'));
    setOpen(false);
  }

  function selectFolder(item: WorkspaceDirectoryItem, folder: ProjectFolderNode) {
    if (!enableProjectSelection) return;
    const personal = isPersonalWorkspace(item);
    const folders = folderStates[item.workspaceId]?.folders ?? [];
    const folderPath = folderPathFor(folders, folder.id);
    if (personal && !selectedSpace?.workspaceId && selectedSpace?.folderId === folder.id) return;
    if (!personal
      && selectedSpace?.workspaceId === item.workspaceId
      && selectedSpace?.folderId === folder.id) return;
    if (personal) {
      applyLocation({ folderId: folder.id, folderPath });
    } else {
      selectProjectLocation({
        workspaceId: item.workspaceId,
        workspaceName: item.workspaceName,
        folderId: folder.id,
        folderPath,
      });
    }
  }

  function toggleWorkspaceFolders(item: WorkspaceDirectoryItem) {
    if (!enableProjectSelection) return;
    setExpandedWorkspaces((current) => {
      const next = new Set(current);
      if (next.has(item.workspaceId)) {
        next.delete(item.workspaceId);
        return next;
      }
      next.add(item.workspaceId);
      const cached = folderIndexCache.get(item.workspaceId);
      setFolderStates((states) => ({
        ...states,
        [item.workspaceId]: cached
          ? { status: 'ready', folders: cached.folders }
          : { status: 'loading', folders: [] },
      }));
      void readFolderIndex(item)
        .then((folders) => {
          setFolderStates((states) => ({
            ...states,
            [item.workspaceId]: { status: 'ready', folders },
          }));
        })
        .catch(() => {
          setFolderStates((states) => ({
            ...states,
            [item.workspaceId]: { status: 'error', folders: [] },
          }));
        });
      return next;
    });
  }

  const visibleSpaces = useMemo(() => (spaces ?? []).filter((item) => (
    item.workspaceMemberId.trim().length > 0
    && item.memberStatus === 'active'
    && item.lifecycleState !== 'deleted'
    && item.isSharedSpace !== true
    && (!sharedSpaceTeamId || item.workspaceId !== sharedSpaceTeamId)
  )), [spaces, sharedSpaceTeamId]);

  const selectedWorkspaceName = selectedSpace?.workspaceName
    || visibleSpaces.find((item) => item.workspaceId === selectedSpace?.workspaceId)?.workspaceName
    || (selectedSpace?.workspaceId === defaultSelectedProject?.workspaceId ? defaultSelectedProject?.workspaceName : null);
  const triggerLabel = (enableProjectSelection ? selectedWorkspaceName : null)
    ?? (enableProjectSelection && !selectedSpace?.workspaceId ? selectedSpace?.folderPath : null)
    ?? (workingDir ? basename(workingDir) : null);

  return (
    <div
      ref={wrapRef}
      className={`working-dir-picker ${styles.wrap}${className ? ` ${className}` : ''}`}
      data-testid="working-dir-picker"
    >
      <div className={styles.triggerRow}>
        <button
          ref={triggerRef}
          type="button"
          className={`working-dir-picker-trigger ${styles.trigger}${invalid ? ` ${styles.triggerInvalid}` : ''}`}
          data-testid="working-dir-trigger"
          data-composer-directory-trigger
          aria-expanded={open}
          title={
            invalid
              ? t('homeWorkingDir.missing')
              : (triggerLabel ?? t('homeWorkingDir.hint'))
          }
          onClick={() =>
            setOpen((v) => {
              if (!v) onOpen?.();
              return !v;
            })
          }
        >
          <Icon name="folder" size={14} className={styles.triggerIcon} />
          <span className={`working-dir-picker-label ${styles.triggerLabel}`}>
            {triggerLabel ?? (emptyLabel ?? t('homeWorkingDir.trigger'))}
          </span>
          <Icon name="chevron-down" size={14} className={styles.triggerChevron} />
        </button>
      </div>

      {open ? (
        <div
          className={`${styles.panel}${placement === 'up' ? ` ${styles.panelUp}` : ''}`}
          role="menu"
          data-testid="working-dir-panel"
          data-placement={placement}
        >
          {enableProjectSelection ? (
            <>
              <div className={styles.searchWrap}>
                <Icon name="search" size={14} className={styles.searchIcon} />
                <input
                  type="search"
                  className={styles.searchInput}
                  placeholder={t('homeWorkingDir.searchProjects')}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  data-testid="working-dir-space-search"
                />
              </div>
              <div className={styles.spaceList} data-testid="working-dir-space-list">
                {spacesError ? (
                  <div className={styles.empty}>{t('homeWorkingDir.spacesError')}</div>
                ) : spacesLoading || spaces === null ? (
                  <div className={styles.empty}>{t('homeWorkingDir.spacesLoading')}</div>
                ) : visibleSpaces.filter((item) => item.workspaceName.toLowerCase().includes(query.trim().toLowerCase())).length === 0 ? (
                  <div className={styles.empty}>{t('homeWorkingDir.spacesEmpty')}</div>
                ) : (
                  visibleSpaces
                    .filter((item) => item.workspaceName.toLowerCase().includes(query.trim().toLowerCase()))
                    .map((item) => {
                      const isSelected = item.workspaceId === selectedSpace?.workspaceId;
                      const expanded = expandedWorkspaces.has(item.workspaceId);
                      const folderState = folderStates[item.workspaceId];
                      const rootSelected = isSelected && !selectedSpace?.folderId;
                      const personal = isPersonalWorkspace(item);
                      const children = folderState?.status === 'ready'
                        ? descendantsOf(folderState.folders, '')
                        : [];

                      function renderFolder(folder: ProjectFolderNode, depth: number) {
                        const folderSelected = personal
                          ? !selectedSpace?.workspaceId && selectedSpace?.folderId === folder.id
                          : selectedSpace?.workspaceId === item.workspaceId
                            && selectedSpace?.folderId === folder.id;
                        return (
                          <div key={`${item.workspaceId}:folder:${folder.id}`}>
                            <button
                              type="button"
                              role="menuitem"
                              className={`${styles.folderItem}${folderSelected ? ` ${styles.itemActive}` : ''}`}
                              aria-current={folderSelected ? 'true' : undefined}
                              disabled={folderSelected}
                              data-testid="working-dir-folder-item"
                              title={folder.name}
                              style={{ paddingLeft: 22 + depth * 14 }}
                              onClick={() => selectFolder(item, folder)}
                            >
                              <Icon name="folder" size={14} className={styles.itemIcon} />
                              <span>{folder.name}</span>
                              {folderSelected ? (
                                <Icon name="check" size={14} className={styles.itemActiveIcon} />
                              ) : null}
                            </button>
                            {descendantsOf(folderState?.folders ?? [], folder.id).map(
                              (child) => renderFolder(child, depth + 1),
                            )}
                          </div>
                        );
                      }

                      return (
                        <div
                          key={`${item.workspaceId}:${item.workspaceMemberId}`}
                          data-testid="working-dir-space-row"
                        >
                          <div className={styles.spaceRow}>
                            <button
                              type="button"
                              role="menuitem"
                              className={`${styles.item}${rootSelected ? ` ${styles.itemActive}` : ''}${personal ? ` ${styles.personalItem}` : ''}`}
                              aria-current={rootSelected ? 'true' : undefined}
                              disabled={rootSelected}
                              data-testid="working-dir-space-item"
                              title={item.workspaceName}
                              onClick={() => (personal ? selectPersonalRoot() : selectSpace(item))}
                            >
                              <Icon name={personal ? 'users' : 'layers-filled'} size={14} className={styles.itemIcon} />
                              <span>{item.workspaceName}</span>
                              {rootSelected ? (
                                <Icon name="check" size={14} className={styles.itemActiveIcon} />
                              ) : null}
                            </button>
                            <button
                              type="button"
                              className={styles.expandToggle}
                              aria-label={expanded ? t('homeWorkingDir.collapseFolders') : t('homeWorkingDir.expandFolders')}
                              aria-expanded={expanded}
                              data-testid="working-dir-folder-toggle"
                              onClick={(event) => {
                                event.stopPropagation();
                                toggleWorkspaceFolders(item);
                              }}
                            >
                              <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={12} />
                            </button>
                          </div>
                          {expanded ? (
                            <div data-testid="working-dir-folder-tree">
                              {folderState?.status === 'loading' ? (
                                <div className={styles.empty}>{t('homeWorkingDir.foldersLoading')}</div>
                              ) : folderState?.status === 'error' ? (
                                <div className={styles.empty}>{t('homeWorkingDir.foldersError')}</div>
                              ) : children.length === 0 ? (
                                <div className={styles.empty}>{t('homeWorkingDir.foldersEmpty')}</div>
                              ) : (
                                children.map((folder) => renderFolder(folder, 0))
                              )}
                            </div>
                          ) : null}
                        </div>
                      );
                    })
                )}
              </div>

              <div className={styles.divider} aria-hidden />
            </>
          ) : null}

          {onOpenNewTeam ? (
            <button
              type="button"
              role="menuitem"
              className={styles.item}
              data-testid="working-dir-new-project"
              onClick={() => {
                setOpen(false);
                onOpenNewTeam();
              }}
            >
              <Icon name="plus" size={14} className={styles.itemIcon} />
              <span>{t('homeWorkingDir.newProject')}</span>
            </button>
          ) : null}

          <button
            type="button"
            role="menuitem"
            className={styles.item}
            data-testid="working-dir-pick"
            onClick={() => {
              clearSelectedSpace();
              setOpen(false);
              onPickDirectory();
            }}
          >
            <Icon name="folder" size={14} className={styles.itemIcon} />
            <span>{workingDir ? t('homeWorkingDir.replace') : t('homeWorkingDir.pick')}</span>
          </button>

          <div
            className={styles.submenuRow}
            onMouseEnter={() => setRecentOpen(true)}
            onMouseLeave={() => setRecentOpen(false)}
          >
            <button
              type="button"
              role="menuitem"
              className={styles.item}
              aria-haspopup="menu"
              aria-expanded={recentOpen}
              data-testid="working-dir-recent"
              onClick={() => setRecentOpen((v) => !v)}
            >
              <Icon name="history" size={14} className={styles.itemIcon} />
              <span>{t('homeWorkingDir.recent')}</span>
              <Icon name="chevron-right" size={14} className={styles.itemChevron} />
            </button>
            {recentOpen ? (
              <div
                className={`${styles.flyout}${placement === 'up' ? ` ${styles.flyoutUp}` : ''}`}
                role="menu"
                data-testid="working-dir-recent-list"
              >
                {recentDirs.length === 0 ? (
                  <div className={styles.empty}>{t('homeWorkingDir.recentEmpty')}</div>
                ) : (
                  recentDirs.map((dir) => (
                    <button
                      key={dir}
                      type="button"
                      role="menuitem"
                      className={styles.recentItem}
                      title={dir}
                      onClick={() => {
                        clearSelectedSpace();
                        onSelectRecent(dir);
                        setOpen(false);
                      }}
                    >
                      <Icon name="folder" size={14} className={styles.itemIcon} />
                      <span className={styles.recentName}>{basename(dir)}</span>
                      <span className={styles.recentPath}>{dir}</span>
                    </button>
                  ))
                )}
              </div>
            ) : null}
          </div>

          {workingDir && onClear ? (
            <button
              type="button"
              role="menuitem"
              className={styles.item}
              data-testid="working-dir-clear"
              onClick={() => {
                clearSelectedSpace();
                onClear();
                setOpen(false);
              }}
            >
              <Icon name="close" size={14} className={styles.itemIcon} />
              <span>{t('homeWorkingDir.clear')}</span>
            </button>
          ) : null}

          {enableProjectSelection && selectedSpace?.workspaceId ? (
            <button
              type="button"
              role="menuitem"
              className={styles.item}
              data-testid="working-dir-stop-project"
              onClick={() => {
                clearSelectedSpace();
                setOpen(false);
              }}
            >
              <Icon name="close" size={14} className={styles.itemIcon} />
              <span>{t('homeWorkingDir.stopProject')}</span>
            </button>
          ) : null}
        </div>
      ) : null}
      {pendingLocation ? createPortal(
        <Dialog
          className="modal-confirm"
          role="alertdialog"
          ariaLabelledBy={switchTitleId}
          ariaDescribedBy={switchDescriptionId}
          onClose={closeProjectSwitch}
          closeOnEscape
        >
          <DialogHeader>
            <DialogTitle id={switchTitleId}>{t('homeWorkingDir.switchProjectTitle')}</DialogTitle>
            <Button size="icon" variant="ghost" data-dialog-part="close" aria-label={t('common.close')} onClick={closeProjectSwitch}>
              <Icon name="close" size={16} />
            </Button>
          </DialogHeader>
          <DialogBody>
            <DialogDescription id={switchDescriptionId}>
              {t('homeWorkingDir.switchProjectDescription', { name: pendingLocation.workspaceName })}
            </DialogDescription>
          </DialogBody>
          <DialogFooter>
            <Button autoFocus onClick={closeProjectSwitch}>{t('common.cancel')}</Button>
            <Button variant="primary" onClick={() => {
              applyLocation(pendingLocation);
              closeProjectSwitch();
            }}>
              {t('homeWorkingDir.switchProjectConfirm')}
            </Button>
          </DialogFooter>
        </Dialog>,
        document.body,
      ) : null}
    </div>
  );
}
