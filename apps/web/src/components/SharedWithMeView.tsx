import { notifyToast } from './toast-context';
import { PageEmptyState } from './PageEmptyState';
import { ModuleBreadcrumb } from './ModuleBreadcrumb';
// Scope view for the "/share-me" route. Fetches projects shared to
// the current user via the Shared Space and renders them with
// RecentProjectsStrip. Shared-space projects are read + comment only.
//
// Also exports SharedFolderView for the "/share-me/folder/:folderId"
// route — subfolder navigation within the shared space, with folder
// cards and project lists identical to the team folder view.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DialogHeader,
  DialogBody,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '@open-design/components';
import { navigate } from '../router';
import type { SharedWithMeProject, WorkspaceDirectoryItem } from '@open-design/contracts';
import type { ProjectTitleHint } from './EntryShell';
import { Icon, type IconName } from './Icon';
import { CenteredLoader } from './Loading';
import { RecentProjectsStrip } from './RecentProjectsStrip';
import { FolderCardMenu } from './FolderCardMenu';
import { CloudSkillList } from './CloudSkillList';
import { CloudMcpList } from './CloudMcpList';
import {
  readWorkspaceDirectoryForCurrentGeneration,
  useWorkspaceContext,
} from '../collab/useWorkspaceContext';
import { useT } from '../i18n';
import type { Dict } from '../i18n/types';
import type { Project } from '../types';
import { markRecentlyOpenedProjectSharedWithMe } from '../lib/recently-opened-projects';
import { projectCardCoverUrl, useProjectCoverRefresh } from '../lib/project-cover-refresh';
import {
  fetchSharedWithMeCatalog,
  unshareFolderFromSharedSpace,
  unshareFromSharedSpace,
} from '../collab/shared-space-catalog';
import styles from './TeamSpaceView.module.css';

type ScopeTab = 'projects' | 'skill' | 'mcp';

interface TabDef {
  id: ScopeTab;
  icon: IconName;
  labelKey: keyof Dict;
}

const TABS: TabDef[] = [
  { id: 'projects', icon: 'quill-pen-ai', labelKey: 'personalScope.tabProjects' },
  { id: 'skill', icon: 'sparkles', labelKey: 'personalScope.tabSkill' },
  { id: 'mcp', icon: 'link', labelKey: 'personalScope.tabMcp' },
];

function sharedRowToProject(row: SharedWithMeProject): Project {
  const sharedAtMs = Date.parse(row.sharedAt);
  const fallback = Number.isFinite(sharedAtMs) ? sharedAtMs : 0;
  return {
    id: row.projectId,
    name: row.displayName?.trim() || '',
    skillId: null,
    designSystemId: null,
    createdAt: fallback,
    updatedAt: fallback,
    workspaceId: row.homeWorkspaceId,
    createdByWorkspaceMemberId: row.ownerMemberId ?? null,
    ownerDisplayName: row.sharedByDisplayname ?? null,
    ...(row.metadata ? { metadata: row.metadata as unknown as Project['metadata'] } : {}),
    coverDigest: row.coverDigest ?? null,
  };
}

interface SharedFolderItem {
  folderId: string;
  workspaceId: string;
  folderName: string;
  projectCount: number;
  subfolderCount: number;
  subfolderPreview: Array<{ name: string; kind: 'folder' | 'project'; projectId?: string | null; coverDigest?: string | null }>;
  createdAt: string;
}

interface BreadcrumbItem {
  folderId: string;
  folderName: string;
}

type CopySharedProject = (
  projectId: string,
  homeWorkspaceId: string,
) => Promise<string | void> | string | void;

function RemoveSharedProjectDialog({
  target,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  target: SharedWithMeProject | SharedFolderItem | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  if (!target) return null;
  return (
    <Dialog
      onClose={onClose}
      closeOnEscape={!busy}
      ariaLabel={t('sharedSpace.removeFromSharedWithMeTitle')}
    >
      <DialogHeader>
        <DialogTitle>{t('sharedSpace.removeFromSharedWithMeTitle')}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <DialogDescription>
          {t('folderName' in target ? 'feedback.shareFolderImpact' : 'feedback.shareProjectImpact')}{' '}
          {t('feedback.shareQuestionBefore')}{' '}
          <strong>{'folderName' in target ? target.folderName : target.displayName}</strong>{' '}
          {t('feedback.shareQuestionAfter')}
        </DialogDescription>
        {error ? <p role="alert">{error}</p> : null}
      </DialogBody>
      <DialogFooter className="row">
        <button type="button" onClick={onClose} disabled={busy}>
          {t('sharedSpace.shareDialogCancel')}
        </button>
        <button type="button" className="primary" onClick={onConfirm} disabled={busy}>
          {t('sharedSpace.removeFromSharedWithMeConfirm')}
        </button>
      </DialogFooter>
    </Dialog>
  );
}

function parseFolderList(list: any[], counts: Record<string, number>): SharedFolderItem[] {
  return list.map((f) => ({
    folderId: f.folder_id || f.id || '',
    workspaceId: f.workspace_id || '',
    folderName: f.folder_name || f.name || '',
    projectCount: counts[f.folder_id || f.id || ''] ?? Number(f.project_count) ?? 0,
    subfolderCount: Number(f.subfolder_count) || 0,
    subfolderPreview: Array.isArray(f.subfolder_preview)
      ? f.subfolder_preview.map((p: any) =>
          typeof p === 'string'
            ? { name: p, kind: 'folder' as const }
            : { name: p.name || '', kind: (p.kind === 'project' ? 'project' : 'folder') as 'folder' | 'project', projectId: p.projectId || null, coverDigest: p.coverDigest || null })
      : [],
    createdAt: f.created_at || '',
  }));
}
function FolderCard({
  folder,
  onClick,
  onRemove,
}: {
  folder: SharedFolderItem;
  onClick: () => void;
  onRemove?: () => void;
}) {
  // Folder preview thumbnails pick up a regenerated cover for just the edited
  // project, without reloading the shared catalog.
  useProjectCoverRefresh();
  const t = useT();
  return (
    <article
      className={styles.folderCard}
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } }}
      title={folder.folderName}
    >
      {onRemove ? (
        <FolderCardMenu
          onDelete={onRemove}
          deleteLabel={t('sharedSpace.removeFromSharedWithMe')}
          deleteIcon="minus-circle"
        />
      ) : null}
      <div className={styles.folderCardGrid}>
        {Array.from({ length: 4 }, (_, i) => {
          const item = folder.subfolderPreview[i];
          if (!item) {
            return <div key={i} className={styles.gridCellEmpty} />;
          }
          if (item.kind === 'project') {
            const coverSrc = projectCardCoverUrl(item.projectId, item.coverDigest, false);
            if (coverSrc) {
              return (
                <div
                  key={i}
                  className={`${styles.gridCell} ${styles.gridCellCover}`}
                  style={{ backgroundImage: `url(${coverSrc})` }}
                  title={item.name}
                />
              );
            }
            return (
              <div key={i} className={`${styles.gridCell} ${styles.gridCellProject}`} title={item.name} />
            );
          }
          return (
            <div key={i} className={styles.gridCell} title={item.name}>
              <svg viewBox="0 0 16 16" width="24" height="24" fill="none" className={styles.gridCellIcon} aria-hidden="true">
                <path d="M1.5 1L7.11362 1C7.75952 1 8.36567 1.31193 8.74109 1.83752L11 5L0 5L0 2.5C0 1.67157 0.671573 1 1.5 1Z" fill="rgb(253,153,52)" fillRule="evenodd" />
                <path d="M0 3L14 3C15.1046 3 16 3.89543 16 5L16 13C16 14.1046 15.1046 15 14 15L2 15C0.89543 15 0 14.1046 0 13L0 3Z" fill="rgb(255,197,15)" fillRule="evenodd" />
              </svg>
            </div>
          );
        })}
      </div>
      <div className={styles.folderCardInfo}>
        <div className={styles.folderCardTitle}>
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" className={styles.folderIcon} aria-hidden="true">
            <path d="M1.5 1L7.11362 1C7.75952 1 8.36567 1.31193 8.74109 1.83752L11 5L0 5L0 2.5C0 1.67157 0.671573 1 1.5 1Z" fill="rgb(253,153,52)" fillRule="evenodd" />
            <path d="M0 3L14 3C15.1046 3 16 3.89543 16 5L16 13C16 14.1046 15.1046 15 14 15L2 15C0.89543 15 0 14.1046 0 13L0 3Z" fill="rgb(255,197,15)" fillRule="evenodd" />
          </svg>
          <span className={styles.folderName}>{folder.folderName}</span>
        </div>
        <div className={styles.folderCardMeta}>
          <div className={styles.folderCounts}>
            <span className={styles.folderCount}>
              {t('teamSpace.subFolderCount', { n: folder.subfolderCount })}
            </span>
            <span className={styles.folderCountDot} aria-hidden="true" />
            <span className={styles.folderCount}>
              {t('teamSpace.projectGroupCount', { n: folder.projectCount })}
            </span>
          </div>
        </div>
      </div>
    </article>
  );
}
export function SharedWithMeView({
  tab,
  onOpenProject,
  onCopySharedProject,
}: {
  tab?: string;
  onOpenProject: (
    id: string,
    fileName?: string,
    projectTitleHint?: ProjectTitleHint,
  ) => Promise<boolean> | boolean | void;
  onCopySharedProject?: CopySharedProject;
}) {
  const t = useT();
  const [controlsEl, setControlsEl] = useState<HTMLDivElement | null>(null);
  const { context: workspaceContext } = useWorkspaceContext();
  const operator = workspaceContext?.workspaceMemberId
    ? {
        memberId: workspaceContext.workspaceMemberId,
        role: (workspaceContext.role ?? 'member') as 'owner' | 'admin' | 'member' | 'guest',
      }
    : null;
  const routeTab = tab === 'skill' || tab === 'mcp' ? tab : 'projects';
  const [activeTab, setActiveTab] = useState<ScopeTab>(routeTab);

  useEffect(() => {
    setActiveTab(routeTab);
  }, [routeTab]);

  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [folders, setFolders] = useState<SharedFolderItem[]>([]);
  const [foldersLoading, setFoldersLoading] = useState(false);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [workspaceMemberId, setWorkspaceMemberId] = useState<string | null>(null);
  const [workspaceType, setWorkspaceType] = useState<string | null>(null);

  const sharedRowsRef = useRef<SharedWithMeProject[]>([]);
  const [removeTarget, setRemoveTarget] = useState<SharedWithMeProject | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);

  const [removeFolderTarget, setRemoveFolderTarget] = useState<SharedFolderItem | null>(null);
  const [removeFolderBusy, setRemoveFolderBusy] = useState(false);


  // Resolve the shared space workspace ID + member ID from the directory
  // (the item with isDefaultTeam === true is the shared space).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const body = await readWorkspaceDirectoryForCurrentGeneration();
        if (cancelled) return;
        const shared = body.items?.find((item) => item.isDefaultTeam === true);
        setWorkspaceId(shared?.workspaceId ?? null);
        setWorkspaceMemberId(shared?.workspaceMemberId ?? null);
        setWorkspaceType(shared?.workspaceType ?? null);
      } catch {
        // leave workspaceId null
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Fetch shared-with-me projects (all of them, to compute folder counts
  // and root-level project list).
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      try {
        const rows = await fetchSharedWithMeCatalog();
        if (cancelled) return;
        setProjects(rows.map((r) => sharedRowToProject(r)));
        if (!cancelled) sharedRowsRef.current = rows;
      } catch {
        if (!cancelled) setProjects([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    function onRefresh() {
      void load();
    }
    window.addEventListener('shared:projects-refresh', onRefresh);
    return () => {
      cancelled = true;
      window.removeEventListener('shared:projects-refresh', onRefresh);
    };
  }, []);

  // Fetch root folders from the shared space.
  // The daemon route filters by recipient_member_id internally.
  useEffect(() => {
    let cancelled = false;
    const loadFolders = async () => {
      setFoldersLoading(true);
      try {
        const res = await fetch(
          `/api/workspace/folders/shared-with-me`,
          { cache: 'no-store' },
        );
        if (!res.ok) { if (!cancelled) setFolders([]); return; }
        const body = await res.json();
        if (cancelled) return;
        const list: any[] = body?.folders ?? [];
        // Compute project counts per folder from the shared-with-me list.
        const counts: Record<string, number> = {};
        for (const r of sharedRowsRef.current) {
          const fid = r.folderId ?? null;
          if (fid) counts[fid] = (counts[fid] ?? 0) + 1;
        }
        setFolders(parseFolderList(list, counts));
      } catch {
        if (!cancelled) setFolders([]);
      } finally {
        if (!cancelled) setFoldersLoading(false);
      }
    };
    void loadFolders();
    function onFoldersUpdated() {
      void loadFolders();
    }
    window.addEventListener('shared:folders-updated', onFoldersUpdated);
    window.addEventListener('shared:projects-refresh', onFoldersUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener('shared:folders-updated', onFoldersUpdated);
      window.removeEventListener('shared:projects-refresh', onFoldersUpdated);
    };
  }, []);

  const title = t('sharedSpace.title');
  const subtitle = t('sharedSpace.subtitle');

  const handleOpen = useCallback(
    (id: string) => {
      const row = sharedRowsRef.current.find((r) => r.projectId === id);
      const hint: ProjectTitleHint | undefined = row
        ? {
            name: row.displayName?.trim() || '',
            workspaceId: workspaceContext?.workspaceId ?? null,
            workspaceMemberId: workspaceContext?.workspaceMemberId ?? null,
            authoritative: true,
            homeWorkspaceId: row.homeWorkspaceId,
            sharedWithMe: true,
          }
        : undefined;
      return onOpenProject(id, undefined, hint);
    },
    [onOpenProject, workspaceContext],
  );

  const sharedHomeWorkspaceId = useCallback(
    (projectId: string) =>
      sharedRowsRef.current.find((row) => row.projectId === projectId)?.homeWorkspaceId ?? null,
    [],
  );

  const handleCopySharedProject = useCallback(
    async (projectId: string) => {
      const row = sharedRowsRef.current.find((item) => item.projectId === projectId);
      if (!row || !onCopySharedProject) return;
      await onCopySharedProject(projectId, row.homeWorkspaceId);
    },
    [onCopySharedProject],
  );

  const requestRemoveSharedProject = useCallback((projectId: string) => {
    const row = sharedRowsRef.current.find((item) => item.projectId === projectId);
    if (!row) return;

    setRemoveTarget(row);
  }, []);

  const confirmRemoveSharedProject = useCallback(async () => {
    if (!removeTarget || removeBusy) return;
    setRemoveBusy(true);

    try {
      const ok = await unshareFromSharedSpace(removeTarget.shareId);
      if (!ok) {
        notifyToast({ message: t('sharedSpace.removeFromSharedWithMeFailed'), tone: 'error' });
        return;
      }
      sharedRowsRef.current = sharedRowsRef.current.filter(
        (row) => row.shareId !== removeTarget.shareId,
      );
      setProjects((current) => current.filter((project) => project.id !== removeTarget.projectId));
      // Removing from Shared-with-me revokes access only. Keep the recent card,
      // but stamp it so a later click revalidates the share and shows the
      // project-missing page instead of reopening a stale local mirror.
      markRecentlyOpenedProjectSharedWithMe(
        removeTarget.projectId,
        removeTarget.homeWorkspaceId,
      );
      notifyToast({ message: t('feedback.removed'), tone: 'success' });
      setRemoveTarget(null);
      window.dispatchEvent(new CustomEvent('shared:folders-updated'));
      window.dispatchEvent(new CustomEvent('shared:subfolders-updated'));
    } catch {
      notifyToast({ message: t('sharedSpace.removeFromSharedWithMeFailed'), tone: 'error' });
    } finally {
      setRemoveBusy(false);
    }
  }, [removeBusy, removeTarget, t]);

  const requestRemoveSharedFolder = useCallback((folder: SharedFolderItem) => {

    setRemoveFolderTarget(folder);
  }, []);

  const confirmRemoveSharedFolder = useCallback(async () => {
    if (!removeFolderTarget || removeFolderBusy) return;
    if (!workspaceMemberId || !removeFolderTarget.workspaceId) {
      notifyToast({ message: t('sharedSpace.removeFromSharedWithMeFailed'), tone: 'error' });
      return;
    }
    setRemoveFolderBusy(true);

    try {
      const ok = await unshareFolderFromSharedSpace({
        folderId: removeFolderTarget.folderId,
        workspaceId: removeFolderTarget.workspaceId,
        recipientMemberId: workspaceMemberId,
      });
      if (!ok) {
        notifyToast({ message: t('sharedSpace.removeFromSharedWithMeFailed'), tone: 'error' });
        return;
      }
      setFolders((current) => current.filter((folder) => folder.folderId !== removeFolderTarget.folderId));
      const previousRows = sharedRowsRef.current;
      const remainingRows = await fetchSharedWithMeCatalog({ force: true });
      sharedRowsRef.current = remainingRows;
      setProjects(remainingRows.map(sharedRowToProject));
      const remainingProjectIds = new Set(remainingRows.map((row) => row.projectId));
      for (const row of previousRows) {
        if (!remainingProjectIds.has(row.projectId)) {
          markRecentlyOpenedProjectSharedWithMe(row.projectId, row.homeWorkspaceId);
        }
      }
      notifyToast({ message: t('feedback.removed'), tone: 'success' });
      setRemoveFolderTarget(null);
      window.dispatchEvent(new CustomEvent('shared:projects-refresh'));
      window.dispatchEvent(new CustomEvent('shared:folders-updated'));
      window.dispatchEvent(new CustomEvent('shared:subfolders-updated'));
    } catch {
      notifyToast({ message: t('sharedSpace.removeFromSharedWithMeFailed'), tone: 'error' });
    } finally {
      setRemoveFolderBusy(false);
    }
  }, [removeFolderBusy, removeFolderTarget, t, workspaceMemberId]);

  function handleFolderClick(folder: SharedFolderItem) {
    navigate({ kind: 'home', view: 'shared-folder', sharedFolderId: folder.folderId });
  }

  // Root-level projects: folderId is null.
  const rootProjects = projects.filter((p) => {
    const row = sharedRowsRef.current.find((r) => r.projectId === p.id);
    return !row?.folderId;
  });

  return (
    <section className={styles.view} aria-labelledby="shared-with-me-title">
      <header className={styles.header}>
        <div className={styles.titleBlock}>
          <h1 id="shared-with-me-title" className={styles.title}>{title}</h1>
          <span className={styles.subtitle}>
            <span className={styles.dot} aria-hidden />
            {subtitle}
          </span>
        </div>
      </header>

      <div className={styles.typeTabsRow}>
      <div ref={setControlsEl} className={styles.typeTabs} role="tablist">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={activeTab === tab.id ? styles.tabActive : styles.tab}
            onClick={() => {
              setActiveTab(tab.id);
              navigate(
                { kind: 'home', view: 'shared-with-me', tab: tab.id === 'projects' ? undefined : tab.id },
                { replace: true },
              );
            }}
          >
            <Icon name={tab.icon} size={16} aria-hidden />
            <span>{t(tab.labelKey)}</span>
          </button>
        ))}
      </div>
      </div>

      <div className={styles.content} role="tabpanel">
        {activeTab === 'projects' ? (
          <div className={styles.projectsWrap}>
            {/* Folder cards (shared to current user) */}
            <div className={styles.folderList}>
              {foldersLoading ? (
                <div className={styles.folderEmpty}>{t('teamSpace.loading')}</div>
              ) : folders.length === 0 ? (
                null
              ) : folders.map((folder) => (
                <FolderCard
                  key={folder.folderId}
                  folder={folder}
                  onClick={() => handleFolderClick(folder)}
                  onRemove={workspaceMemberId && folder.workspaceId
                    ? () => requestRemoveSharedFolder(folder)
                    : undefined}
                />
              ))}
            </div>
            {/* Root-level shared projects */}
            <div className={styles.projectsSection}>
              <RecentProjectsStrip
                projects={rootProjects}
                loading={loading}
                emptyContent={folders.length === 0 && !foldersLoading ? (
                  <PageEmptyState />
                ) : null}
                heading=""
                space="team"
                badgeOverride="shared"
                minimalControls
                operator={operator}
                onOpen={handleOpen}
                onDuplicate={onCopySharedProject ? handleCopySharedProject : undefined}
                sharedWithMeHomeWorkspaceId={sharedHomeWorkspaceId}
                onRemoveSharedWithMe={requestRemoveSharedProject}
                hideTitle
                controlsPortalTarget={controlsEl}
              />
            </div>
          </div>
        ) : activeTab === 'skill' ? (
          <CloudSkillList
            workspaceId={workspaceId}
            workspaceMemberId={workspaceMemberId}
            workspaceType={workspaceType}
            mode="shared"
          />
        ) : (
          <CloudMcpList
            workspaceId={workspaceId}
            workspaceMemberId={workspaceMemberId}
            workspaceType={workspaceType}
            mode="shared"
          />
        )}
      </div>

      <RemoveSharedProjectDialog
        target={removeTarget}
        busy={removeBusy}
        error={null}
        onClose={() => {
          if (removeBusy) return;

          notifyToast({ message: t('feedback.removed'), tone: 'success' });
      setRemoveTarget(null);
        }}
        onConfirm={() => { void confirmRemoveSharedProject(); }}
      />
      <RemoveSharedProjectDialog
        target={removeFolderTarget}
        busy={removeFolderBusy}
        error={null}
        onClose={() => {
          if (removeFolderBusy) return;

          notifyToast({ message: t('feedback.removed'), tone: 'success' });
      setRemoveFolderTarget(null);
        }}
        onConfirm={() => { void confirmRemoveSharedFolder(); }}
      />
    </section>
  );
}
export function SharedFolderView({
  folderId,
  onOpenProject,
  onCopySharedProject,
}: {
  folderId?: string;
  onOpenProject: (
    id: string,
    fileName?: string,
    projectTitleHint?: ProjectTitleHint,
  ) => Promise<boolean> | boolean | void;
  onCopySharedProject?: CopySharedProject;
}) {
  const t = useT();
  const [controlsEl, setControlsEl] = useState<HTMLDivElement | null>(null);
  const { context: workspaceContext } = useWorkspaceContext();
  const operator = workspaceContext?.workspaceMemberId
    ? {
        memberId: workspaceContext.workspaceMemberId,
        role: (workspaceContext.role ?? 'member') as 'owner' | 'admin' | 'member' | 'guest',
      }
    : null;

  const [breadcrumb, setBreadcrumb] = useState<BreadcrumbItem[]>([]);
  const [loading, setLoading] = useState(Boolean(folderId));
  const [folders, setFolders] = useState<SharedFolderItem[]>([]);
  const [foldersLoading, setFoldersLoading] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);

  const sharedRowsRef = useRef<SharedWithMeProject[]>([]);
  const [removeTarget, setRemoveTarget] = useState<SharedWithMeProject | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);


  // Build breadcrumb path by walking up the folder_pid chain.
  useEffect(() => {
    if (!folderId) { setBreadcrumb([]); setLoading(false); return; }
    setLoading(true);
    let cancelled = false;
    void (async () => {
      try {
        const path: BreadcrumbItem[] = [];
        let currentId: string | null = folderId;
        for (let i = 0; i < 20 && currentId; i++) {
          const res = await fetch(
            `/api/hdw/api/folder/detail?folder_id=${encodeURIComponent(currentId)}`,
            { cache: 'no-store' },
          );
          if (!res.ok) break;
          const body: any = await res.json();
          if (cancelled) return;
          if (body?.code !== 0 || !body?.data) break;
          const folder: any = body.data;
          path.unshift({ folderId: folder.folder_id, folderName: folder.folder_name || '' });
          currentId = folder.folder_pid || null;
        }
        if (!cancelled) setBreadcrumb(path);
      } catch {
        // empty breadcrumb
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [folderId]);

  // Fetch subfolders whose folder_pid equals the current folderId,
  // The daemon route filters by recipient_member_id internally.
  useEffect(() => {
    if (!folderId) { setFolders([]); return; }
    let cancelled = false;
    const loadFolders = async () => {
      setFoldersLoading(true);
      try {
        const res = await fetch(
          `/api/workspace/folders/shared-with-me?folder_pid=${encodeURIComponent(folderId)}`,
          { cache: 'no-store' },
        );
        if (!res.ok) { if (!cancelled) setFolders([]); return; }
        const body = await res.json();
        if (cancelled) return;
        const list: any[] = body?.folders ?? [];
        // Project counts now come from the HDW folder list API's
        // project_count field — sharedRowsRef only has the current
        // folder's projects after server-side filtering, so it can't
        // compute subfolder counts.
        setFolders(parseFolderList(list, {}));
      } catch {
        if (!cancelled) setFolders([]);
      } finally {
        if (!cancelled) setFoldersLoading(false);
      }
    };
    void loadFolders();
    function onSubfoldersUpdated() {
      void loadFolders();
    }
    window.addEventListener('shared:subfolders-updated', onSubfoldersUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener('shared:subfolders-updated', onSubfoldersUpdated);
    };
  }, [folderId]);

  // Fetch shared-with-me projects (all, to compute folder counts and
  // filter this folder's projects).
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setProjectsLoading(true);
      try {
        const rows = await fetchSharedWithMeCatalog({ folderId });
        if (cancelled) return;
        sharedRowsRef.current = rows;
        setProjects(rows.map(sharedRowToProject));
      } catch {
        if (!cancelled) setProjects([]);
      } finally {
        if (!cancelled) setProjectsLoading(false);
      }
    };
    void load();
    function onRefresh() {
      void load();
    }
    window.addEventListener('shared:projects-refresh', onRefresh);
    return () => {
      cancelled = true;
      window.removeEventListener('shared:projects-refresh', onRefresh);
    };
  }, [folderId]);

  const handleOpen = useCallback(
    (id: string) => {
      const row = sharedRowsRef.current.find((r) => r.projectId === id);
      const hint: ProjectTitleHint | undefined = row
        ? {
            name: row.displayName?.trim() || '',
            workspaceId: workspaceContext?.workspaceId ?? null,
            workspaceMemberId: workspaceContext?.workspaceMemberId ?? null,
            authoritative: true,
            homeWorkspaceId: row.homeWorkspaceId,
            sharedWithMe: true,
          }
        : undefined;
      return onOpenProject(id, undefined, hint);
    },
    [onOpenProject, workspaceContext],
  );

  const sharedHomeWorkspaceId = useCallback(
    (projectId: string) =>
      sharedRowsRef.current.find((row) => row.projectId === projectId)?.homeWorkspaceId ?? null,
    [],
  );

  const handleCopySharedProject = useCallback(
    async (projectId: string) => {
      const row = sharedRowsRef.current.find((item) => item.projectId === projectId);
      if (!row || !onCopySharedProject) return;
      await onCopySharedProject(projectId, row.homeWorkspaceId);
    },
    [onCopySharedProject],
  );

  const requestRemoveSharedProject = useCallback((projectId: string) => {
    const row = sharedRowsRef.current.find((item) => item.projectId === projectId);
    if (!row) return;

    setRemoveTarget(row);
  }, []);

  const confirmRemoveSharedProject = useCallback(async () => {
    if (!removeTarget || removeBusy) return;
    setRemoveBusy(true);

    try {
      const ok = await unshareFromSharedSpace(removeTarget.shareId);
      if (!ok) {
        notifyToast({ message: t('sharedSpace.removeFromSharedWithMeFailed'), tone: 'error' });
        return;
      }
      sharedRowsRef.current = sharedRowsRef.current.filter(
        (row) => row.shareId !== removeTarget.shareId,
      );
      setProjects((current) => current.filter((project) => project.id !== removeTarget.projectId));
      markRecentlyOpenedProjectSharedWithMe(
        removeTarget.projectId,
        removeTarget.homeWorkspaceId,
      );
      notifyToast({ message: t('feedback.removed'), tone: 'success' });
      setRemoveTarget(null);
      window.dispatchEvent(new CustomEvent('shared:folders-updated'));
      window.dispatchEvent(new CustomEvent('shared:subfolders-updated'));
    } catch {
      notifyToast({ message: t('sharedSpace.removeFromSharedWithMeFailed'), tone: 'error' });
    } finally {
      setRemoveBusy(false);
    }
  }, [removeBusy, removeTarget, t]);

  function handleFolderClick(folder: SharedFolderItem) {
    navigate({ kind: 'home', view: 'shared-folder', sharedFolderId: folder.folderId });
  }

  const currentFolderName = breadcrumb.length > 0 ? (breadcrumb[breadcrumb.length - 1]?.folderName ?? '').trim() : '';

  if (loading) {
    return (
      <section className={styles.view}>
        <CenteredLoader label={t('teamSpace.loading')} />
      </section>
    );
  }

  return (
    <section className={styles.view} aria-labelledby="shared-folder-title">
      <ModuleBreadcrumb items={[
        { key: 'root', label: t('sharedSpace.title'), onNavigate: () => navigate({ kind: 'home', view: 'shared-with-me' }) },
        ...breadcrumb.slice(0, -1).map((item) => ({
          key: item.folderId,
          label: item.folderName,
          onNavigate: () => navigate({ kind: 'home', view: 'shared-folder', sharedFolderId: item.folderId }),
        })),
      ]} />
      <header className={`${styles.header} ${styles.secondaryHeader}`}>
        <div className={styles.titleBlock}>
          <h1 id="shared-folder-title" className={styles.title}>
            {currentFolderName || t('teamSpace.folderSubtitle')}
          </h1>
        </div>
      </header>

      <div className={styles.content} role="tabpanel">
        <div className={styles.projectsWrap}>
          <div ref={setControlsEl} className={styles.folderControls} />

          {/* Subfolder cards */}
          <div className={styles.folderList}>
            {foldersLoading ? (
              <div className={styles.folderEmpty}>{t('teamSpace.loading')}</div>
            ) : folders.length === 0 ? (
              null
            ) : folders.map((folder) => (
              <FolderCard
                key={folder.folderId}
                folder={folder}
                onClick={() => handleFolderClick(folder)}
              />
            ))}
          </div>

          {/* Projects directly inside this folder */}
          <div className={styles.projectsSection}>
            <RecentProjectsStrip
          loading={projectsLoading}
          emptyContent={folders.length > 0 || foldersLoading ? null : undefined}
                projects={projects}
                heading=""
                space="team"
                badgeOverride="shared"
                minimalControls
                operator={operator}
                onOpen={handleOpen}
                onDuplicate={onCopySharedProject ? handleCopySharedProject : undefined}
                sharedWithMeHomeWorkspaceId={sharedHomeWorkspaceId}
                onRemoveSharedWithMe={requestRemoveSharedProject}
                hideTitle
                controlsPortalTarget={controlsEl}
              />
          </div>
        </div>
      </div>
      <RemoveSharedProjectDialog
        target={removeTarget}
        busy={removeBusy}
        error={null}
        onClose={() => {
          if (removeBusy) return;

          notifyToast({ message: t('feedback.removed'), tone: 'success' });
      setRemoveTarget(null);
        }}
        onConfirm={() => { void confirmRemoveSharedProject(); }}
      />
    </section>
  );
}
