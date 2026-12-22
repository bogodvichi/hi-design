import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  WorkspaceDirectoryItem,
  WorkspaceDirectoryResponse,
} from '@open-design/contracts';
import { useT } from '../i18n';
import {
  activateDefaultWorkspace,
  currentWorkspaceAccountGeneration,
  invalidateWorkspaceDirectory,
  notifyTeamProjectsChanged,
  notifyWorkspaceBillingRefresh,
  notifyWorkspaceContextRefresh,
  readWorkspaceDirectoryForCurrentGeneration,
  requestWorkspaceActivation,
  resolveBoundProjectWorkspaceContext,
  useSharedSpaceTeamId,
} from '../collab/useWorkspaceContext';
import { ComposerPickerTrigger } from './ComposerPickerTrigger';
import { useComposerPickerPanel } from './useComposerPickerPanel';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { NewTeamModal, type NewTeamCreatedResult } from './NewTeamModal';
import { WORKSPACE_DELETED_EVENT } from '../lib/project-events';
import { notifyToast } from './toast-context';
import styles from './WorkingDirPicker.module.css';

interface Props {
  previewOnly?: boolean;
  /**
   * Panel direction. `'down'` (default) suits the Home composer where there
   * is room below; `'up'` suits the in-project composer whose trigger sits at
   * the bottom of the viewport, so a downward panel would be clipped.
   */
  placement?: 'down' | 'up';
  /** Project that opened the draft, when switching projects needs confirmation. */
  taskDraftWorkspaceId?: string | null;
  taskDraft?: boolean;
  /** Reports that a selected project was cleared, so linked composer state can reset. */
  onClearProjectSelection?: () => void;
  /** Initial project for a task draft, before the user chooses a destination. */
  defaultSelectedProject?: {
    workspaceId: string;
    workspaceName?: string;
  } | null;
}

const HOME_FOLDER_CONTEXT_KEY = 'od:home-folder-context';

interface HomeFolderContext {
  workspaceId?: string;
  workspaceName?: string;
  folderId?: string | null;
  folderPath?: string;
  suppressFolderTag?: boolean;
  outsideProject?: boolean;
}

interface ProjectLocation extends HomeFolderContext {
  workspaceId: string;
  workspaceName: string;
}

export function ProjectLocationPicker(props: Props) {
  const t = useT();
  if (props.previewOnly) return (
    <div className={`project-location-picker ${styles.wrap}`} data-testid="project-location-picker">
      <LocationTrigger label={t('homeWorkingDir.selectProject')} />
    </div>
  );
  return <LiveLocationPicker {...props} />;
}

function LiveLocationPicker({
  placement = 'down',
  taskDraftWorkspaceId = null,
  taskDraft = Boolean(taskDraftWorkspaceId),
  defaultSelectedProject = null,
  onClearProjectSelection,
}: Props) {
  const t = useT();
  const sharedSpaceTeamId = useSharedSpaceTeamId();
  const [open, setOpen] = useState(false);
  const [spaces, setSpaces] = useState<WorkspaceDirectoryItem[] | null>(null);
  const [spacesLoading, setSpacesLoading] = useState(false);
  const [spacesError, setSpacesError] = useState(false);
  const [selectedSpace, setSelectedSpace] = useState<HomeFolderContext | null>(null);
  const [pendingLocation, setPendingLocation] = useState<ProjectLocation | null>(null);
  const [newProjectAccount, setNewProjectAccount] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useComposerPickerPanel(wrapRef, open, placement);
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
  }, [defaultSelectedProject?.workspaceId, defaultSelectedProject?.workspaceName]);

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
    onClearProjectSelection,
    selectedSpace?.workspaceId,
    defaultSelectedProject?.workspaceId,
  ]);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: MouseEvent) {
      if (wrapRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setOpen(false);
      triggerRef.current?.focus();
    }
    document.addEventListener('mousedown', onPointer, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer, true);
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
    const hadProjectSelection = Boolean(selectedSpace?.workspaceId);
    defaultSelectionActiveRef.current = false;
    if (taskDraftWorkspaceId) {
      // The draft route still names its original project.
      applyLocation({ outsideProject: true, suppressFolderTag: true });
    } else {
      setSelectedSpace(null);
      try {
        localStorage.removeItem(HOME_FOLDER_CONTEXT_KEY);
      } catch { /* ignore */ }
      window.dispatchEvent(new Event('od:folder-context-changed'));
      setOpen(false);
    }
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
    setSelectedSpace(context);
    writeFolderContext(context);
    setOpen(false);
  }

  const closeNewProject = useCallback(() => {
    setNewProjectAccount(null);
    triggerRef.current?.focus();
  }, []);

  async function selectCreatedProject(result: NewTeamCreatedResult) {
    const isCurrent = () => triggerRef.current !== null
      && newProjectAccount === currentWorkspaceAccountGeneration();
    if (!isCurrent()) return;

    const workspaceId = result.workspace_id;
    if (!workspaceId) throw new Error('Missing created workspace ID');
    invalidateWorkspaceDirectory();
    const workspaceMemberId = result.workspace_member_id
      || (await resolveBoundProjectWorkspaceContext(workspaceId, { fresh: true }))?.workspaceMemberId;
    if (!isCurrent()) return;
    if (!workspaceMemberId) throw new Error('Missing created workspace membership');

    const context = await requestWorkspaceActivation(workspaceId, workspaceMemberId);
    if (!isCurrent()) return;
    if (!context) throw new Error('Could not verify created workspace');

    const workspaceName = context.workspaceName?.trim() || result.workspace_name;
    notifyWorkspaceContextRefresh({
      context: {
        ...context,
        workspaceName,
        workspaceKind: context.workspaceKind ?? result.workspace_kind,
      },
      createdWorkspace: true,
    });
    notifyWorkspaceBillingRefresh();
    notifyTeamProjectsChanged();
    applyLocation(projectRootLocation(workspaceId, workspaceName));
    notifyToast({ message: t('newTeam.createSuccess'), tone: 'success' });
  }

  function selectProjectLocation(location: ProjectLocation) {
    const currentWorkspaceId = selectedSpace ? selectedSpace.workspaceId : taskDraftWorkspaceId;
    if (taskDraft && currentWorkspaceId && location.workspaceId !== currentWorkspaceId) {
      // Return focus to the picker when the native modal closes.
      triggerRef.current?.focus();
      setPendingLocation(location);
      setOpen(false);
      return;
    }
    applyLocation(location);
  }

  function selectSpace(item: WorkspaceDirectoryItem) {
    if (selectedSpace?.workspaceId === item.workspaceId && !selectedSpace.folderId) return;
    selectProjectLocation(projectRootLocation(item.workspaceId, item.workspaceName));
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
  const triggerLabel = selectedWorkspaceName || t('homeWorkingDir.selectProject');
  const normalizedQuery = query.trim().toLowerCase();
  const matchingSpaces = visibleSpaces.filter((item) => item.workspaceName.toLowerCase().includes(normalizedQuery));

  return (
    <div
      ref={wrapRef}
      className={`project-location-picker ${styles.wrap}`}
      data-testid="project-location-picker"
    >
      <LocationTrigger
        label={triggerLabel}
        triggerRef={triggerRef}
        aria-expanded={open}
        data-tooltip={selectedSpace?.workspaceId ? t('homeWorkingDir.changeProject') : undefined}
        clearAction={selectedSpace?.workspaceId ? {
          label: t('homeWorkingDir.stopProject'),
          onClear: clearSelectedSpace,
        } : undefined}
        onClick={() => setOpen((value) => !value)}
      />

      {open ? (
        <div
          className={`${styles.panel} ${styles.projectPanel}${placement === 'up' ? ` ${styles.panelUp}` : ''}`}
          ref={panelRef}
          role="menu"
          data-testid="project-location-panel"
          data-placement={placement}
        >
          <div className={styles.searchWrap}>
            <Icon name="search" size={16} className={styles.searchIcon} />
            <input
              type="search"
              className={styles.searchInput}
              aria-label={t('homeWorkingDir.searchProjects')}
              placeholder={t('homeWorkingDir.searchProjects')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              data-testid="project-location-space-search"
            />
          </div>
          <div className={styles.divider} role="separator" />
          <div className={styles.spaceList} data-testid="project-location-space-list">
            {spacesError ? (
              <div className={styles.empty}>{t('homeWorkingDir.spacesError')}</div>
            ) : spacesLoading || spaces === null ? (
              <div className={styles.empty}>{t('homeWorkingDir.spacesLoading')}</div>
            ) : matchingSpaces.length === 0 ? (
              <div className={styles.empty}>{t('homeWorkingDir.spacesEmpty')}</div>
            ) : (
              matchingSpaces.map((item) => {
                const rootSelected = item.workspaceId === selectedSpace?.workspaceId
                  && !selectedSpace.folderId;
                const personal = item.workspaceType === 'personal';
                return (
                  <button
                    key={`${item.workspaceId}:${item.workspaceMemberId}`}
                    type="button"
                    role="menuitem"
                    className={`${styles.item}${rootSelected ? ` ${styles.itemActive}` : ''}`}
                    aria-current={rootSelected ? 'true' : undefined}
                    disabled={rootSelected}
                    data-testid="project-location-space-item"
                    title={item.workspaceName}
                    onClick={() => (personal ? clearSelectedSpace() : selectSpace(item))}
                  >
                    <Icon name={personal ? 'users' : 'archive-2'} size={16} className={styles.itemIcon} />
                    <span>{item.workspaceName}</span>
                  </button>
                );
              })
            )}
          </div>

          <div className={styles.divider} role="separator" />
          <button
            type="button"
            role="menuitem"
            className={styles.item}
            data-testid="project-location-new-project"
            onClick={() => {
              setOpen(false);
              setNewProjectAccount(currentWorkspaceAccountGeneration());
            }}
          >
            <Icon name="plus" size={16} className={styles.itemIcon} />
            <span>{t('homeWorkingDir.newProject')}</span>
          </button>

          {selectedSpace?.workspaceId ? (
            <button
              type="button"
              role="menuitem"
              className={styles.item}
              data-testid="project-location-stop-project"
              onClick={clearSelectedSpace}
            >
              <Icon name="close" size={16} className={styles.itemIcon} />
              <span>{t('homeWorkingDir.stopProject')}</span>
            </button>
          ) : null}
        </div>
      ) : null}
      {pendingLocation ? (
        <Modal
          alert
          title={t('homeWorkingDir.switchProjectTitle')}
          description={t('homeWorkingDir.switchProjectDescription', { name: pendingLocation.workspaceName })}
          cancelLabel={t('common.cancel')}
          confirmLabel={t('homeWorkingDir.switchProjectConfirm')}
          onCancel={() => setPendingLocation(null)}
          onConfirm={() => {
            applyLocation(pendingLocation);
            setPendingLocation(null);
          }}
        />
      ) : null}
      {typeof document !== 'undefined' ? createPortal(
        <NewTeamModal
          open={newProjectAccount !== null}
          onClose={closeNewProject}
          onCreated={selectCreatedProject}
          createAndSelect
          stacked
        />,
        document.body,
      ) : null}
    </div>
  );
}

function projectRootLocation(workspaceId: string, workspaceName: string): ProjectLocation {
  return { workspaceId, workspaceName, folderId: null, folderPath: workspaceName, suppressFolderTag: true };
}

function LocationTrigger({ label, ...props }: {
  label: string;
} & Omit<import('react').ComponentProps<typeof ComposerPickerTrigger>, 'icon'>) {
  return (
    <ComposerPickerTrigger {...props}
      icon="archive-2"
      iconClassName={styles.triggerIcon}
      className={`project-location-picker-trigger ${styles.trigger} od-tooltip`}
      data-testid="project-location-trigger"
      title={label}
    >
      <span className={`project-location-picker-label ${styles.triggerLabel}`}>{label}</span>
      <Icon name="chevron-down" size={14} className={styles.triggerChevron} />
    </ComposerPickerTrigger>
  );
}
