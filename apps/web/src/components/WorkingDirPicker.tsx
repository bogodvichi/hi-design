import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  WorkspaceDirectoryItem,
  WorkspaceDirectoryResponse,
} from '@open-design/contracts';
import { useT } from '../i18n';
import {
  activateDefaultWorkspace,
  readWorkspaceDirectoryForCurrentGeneration,
  useSharedSpaceTeamId,
} from '../collab/useWorkspaceContext';
import { Icon } from './Icon';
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
  const [query, setQuery] = useState('');
  const wrapRef = useRef<HTMLDivElement | null>(null);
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

  function selectSpace(item: WorkspaceDirectoryItem) {
    if (!enableProjectSelection) return;
    if (selectedSpace?.workspaceId === item.workspaceId) return;
    if (workingDir && onClear) onClear();
    setSelectedSpace({
      workspaceId: item.workspaceId,
      workspaceName: item.workspaceName,
    });
    try {
      localStorage.setItem(HOME_FOLDER_CONTEXT_KEY, JSON.stringify({
        workspaceId: item.workspaceId,
        workspaceName: item.workspaceName,
        folderId: null,
        folderPath: item.workspaceName,
        suppressFolderTag: true,
      }));
    } catch { /* ignore */ }
    window.dispatchEvent(new Event('od:folder-context-changed'));
    setOpen(false);
  }

  const visibleSpaces = useMemo(() => (spaces ?? []).filter((item) => (
    item.workspaceMemberId.trim().length > 0
    && item.memberStatus === 'active'
    && item.lifecycleState !== 'deleted'
    && item.isSharedSpace !== true
    && (!sharedSpaceTeamId || item.workspaceId !== sharedSpaceTeamId)
  )), [spaces, sharedSpaceTeamId]);

  const triggerLabel = (enableProjectSelection ? selectedSpace?.workspaceName : null)
    ?? (workingDir ? basename(workingDir) : null);

  return (
    <div
      ref={wrapRef}
      className={`working-dir-picker ${styles.wrap}${className ? ` ${className}` : ''}`}
      data-testid="working-dir-picker"
    >
      <div className={styles.triggerRow}>
        <button
          type="button"
          className={`working-dir-picker-trigger ${styles.trigger}${invalid ? ` ${styles.triggerInvalid}` : ''}`}
          data-testid="working-dir-trigger"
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
                <Icon name="search" size={13} className={styles.searchIcon} />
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
                      return (
                        <button
                          key={`${item.workspaceId}:${item.workspaceMemberId}`}
                          type="button"
                          role="menuitem"
                          className={`${styles.item}${isSelected ? ` ${styles.itemActive}` : ''}`}
                          aria-current={isSelected ? 'true' : undefined}
                          disabled={isSelected}
                          data-testid="working-dir-space-item"
                          title={item.workspaceName}
                          onClick={() => selectSpace(item)}
                        >
                          <Icon name="layers-filled" size={14} className={styles.itemIcon} />
                          <span>{item.workspaceName}</span>
                          {isSelected ? (
                            <Icon name="check" size={13} className={styles.itemActiveIcon} />
                          ) : null}
                        </button>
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
    </div>
  );
}
