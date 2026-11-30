import { userFacingError } from '../utils/userFacingError';
import { notifyToast } from './toast-context';
import { ModuleBreadcrumb } from './ModuleBreadcrumb';
import { useId, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import {
  Button,
  DialogHeader,
  DialogBody,
  Dialog,
  DialogFooter,
  DialogTitle,
} from '@open-design/components';
import type { CollabMemberRole, TeamProject, WorkspaceCollabContext, WorkspaceDirectoryItem } from '@open-design/contracts';
import { navigate } from '../router';
import { createPortal } from 'react-dom';
import { getStoredUsername } from '../auth/auth';
import { copyToClipboard } from '../lib/copy-to-clipboard';
import { getTeamMemberId } from '../utils/deterministicId';
import { Icon, type IconName } from './Icon';
import { RemixIcon } from './RemixIcon';
import { CenteredLoader } from './Loading';
import { useT } from '../i18n';
import type { Dict } from '../i18n/types';
import { currentUserDirectoryEntry, useTeamMembers } from '../collab/useTeamMembers';
import { avatarColorForDisplayName } from '../utils/avatarColor';
import { FolderCardMenu } from './FolderCardMenu';
import { ShareFolderDialog } from './ShareFolderDialog';
import { ProjectConfigDialog } from './ProjectConfigDialog';
import { openIrdmsProject } from './irdmsLaunch';
import { NewTeamModal, type NewTeamCreatedResult } from './NewTeamModal';
import { FolderSelectionCheck } from './FolderSelectionCheck';
import { MoveToTeamTreeDialog, type TeamTreeSelection } from './MoveToTeamTreeDialog';
import { RecentProjectsStrip } from './RecentProjectsStrip';
import { WorkspaceOverviewPanel } from './WorkspaceOverviewPanel';
import { WorkspaceOverviewShare } from './WorkspaceOverviewShare';
import { PreviewHeader, PreviewHeaderButton } from './PreviewHeader';
import { ReviewAddModal } from './ReviewAddModal';
import { WorkspaceLibraryPanel } from './WorkspaceLibraryPanel';
import { useProjectFolderDrop } from './useProjectFolderDrop';
import {
  invalidateWorkspaceDirectory,
  notifyTeamProjectsChanged,
  notifyWorkspaceContextRefresh,
  readWorkspaceDirectoryForCurrentGeneration,
  workspaceContextFromDirectoryItem,
} from '../collab/useWorkspaceContext';
import { moveWorkspaceProject } from '../state/projects';
import { projectCardCoverUrl, useProjectCoverRefresh } from '../lib/project-cover-refresh';
import type { DesignSystemSummary, Project } from '../types';
import type { ProjectMutationSource, ProjectTitleHint } from './EntryShell';
import { projectCollectionTitleHint } from './project-collection-context';
import styles from './TeamSpaceView.module.css';

type TeamTab = 'projects' | 'library' | 'deliverables' | 'members';

interface TabDef {
  id: TeamTab;
  icon: IconName;
  labelKey: keyof Dict;
}

const TABS: TabDef[] = [
  { id: 'projects', icon: 'quill-pen-ai', labelKey: 'teamSpace.tabTasks' },
  { id: 'library', icon: 'file', labelKey: 'teamSpace.tabLibrary' },
  { id: 'deliverables', icon: 'layers-filled', labelKey: 'teamSpace.tabDeliverables' },
  { id: 'members', icon: 'users', labelKey: 'teamSpace.tabMembers' },
];

type MemberRole = 'owner' | 'admin' | 'member' | 'guest';

interface TeamMember {
  workspaceMemberId: string;
  displayName: string;
  email: string;
  role: MemberRole;
  joinedAt: string;
  avatarUrl?: string | null;
}

interface OperatorInfo {
  memberId: string;
  role: MemberRole;
}

const ROLE_KEY: Record<MemberRole, keyof Dict> = {
  owner: 'teamSpace.roleOwner',
  admin: 'teamSpace.roleAdmin',
  member: 'teamSpace.roleMember',
  guest: 'teamSpace.roleGuest',
};

function formatJoinedDate(dateStr: string): string {
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString();
}

interface Props {
 active?: boolean;
 teamId?: string;
 tab?: string;
 onInvite?: () => void;
 onCreateTask?: (
   workspaceId: string,
   folderId: string | null,
   folderPath?: string,
   workspaceName?: string,
 ) => void;
 designSystems?: DesignSystemSummary[];
 onOpenProject?: (
   id: string,
   fileName?: string,
   projectTitleHint?: ProjectTitleHint,
 ) => Promise<boolean> | boolean | void;
 onDeleteProject?: (id: string, source?: ProjectMutationSource) => Promise<boolean | void> | boolean | void;
  onRenameProject?: (id: string, name: string, source?: ProjectMutationSource) => Promise<Project | null | void> | void;
  onDuplicateProject?: (id: string) => Promise<void> | void;
  onCopyProject?: (
    id: string,
    options?: { sourceWorkspaceId?: string; targetWorkspaceId?: string; targetFolderId?: string | null },
  ) => Promise<void> | void;
}

export function TeamSpaceView({ teamId, tab, active = true, onInvite, onCreateTask, designSystems = [], onOpenProject, onDeleteProject, onRenameProject, onDuplicateProject, onCopyProject }: Props) {
  const t = useT();
  const routeTab = tab === 'library' || tab === 'deliverables' || tab === 'members' ? tab : 'projects';
  const [activeTab, setActiveTab] = useState<TeamTab>(routeTab);

  useEffect(() => {
    if (tab === 'skill' || tab === 'mcp') navigate({ kind: 'home', view: 'square', tab }, { replace: true });
  }, [tab]);

  // Keep the local tab in sync with the URL when the browser back/forward
  // (or an external deep link) changes the route.
  useEffect(() => {
    setActiveTab(routeTab);
  }, [routeTab]);

  const [teamName, setTeamName] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(teamId));
  const [operator, setOperator] = useState<OperatorInfo | null>(null);
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [typeTabsEl, setTypeTabsEl] = useState<HTMLDivElement | null>(null);
  const [libraryActionsEl, setLibraryActionsEl] = useState<HTMLDivElement | null>(null);
  const [libraryControlsEl, setLibraryControlsEl] = useState<HTMLDivElement | null>(null);
  const [overviewCommentActionsEl, setOverviewCommentActionsEl] = useState<HTMLDivElement | null>(null);
  const [fullscreenCommentActionsEl, setFullscreenCommentActionsEl] = useState<HTMLDivElement | null>(null);
  const libraryHeaderRef = useRef<HTMLDivElement | null>(null);
  const [teamWorkspaceContext, setTeamWorkspaceContext] = useState<WorkspaceCollabContext | null>(null);
  const [reviewWorkspaceId, setReviewWorkspaceId] = useState<string | null>(null);
  const [overviewActor, setOverviewActor] = useState<{ teamId: string; role: CollabMemberRole } | null>(null);
  const [workspaceDirectoryItems, setWorkspaceDirectoryItems] = useState<WorkspaceDirectoryItem[]>([]);
  const [showProjectSettings, setShowProjectSettings] = useState(false);
  const [projectConfigRefreshKey, setProjectConfigRefreshKey] = useState(0);
  const [projectMutationMode, setProjectMutationMode] = useState<'change' | 'link' | null>(null);
  const [irdmsOpening, setIrdmsOpening] = useState(false);
  const deliverablesPanelRef = useRef<HTMLDivElement | null>(null);
  const [deliverablesFullscreen, setDeliverablesFullscreen] = useState(false);
  const [showDeliverablesEscHint, setShowDeliverablesEscHint] = useState(false);

  useEffect(() => {
    const header = libraryHeaderRef.current;
    const section = header?.parentElement;
    if (activeTab !== 'library' || loading || !header || !section) return;
    const measure = () => section.style.setProperty('--library-header-height', `${header.getBoundingClientRect().height}px`);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(header);
    return () => {
      observer?.disconnect();
      section.style.removeProperty('--library-header-height');
    };
  }, [activeTab, loading]);

  // Resolve the team name from the workspace directory by id. The directory
  // is the same source the left rail tree uses, so the title always matches
  // the selected node.
  useEffect(() => {
    if (!teamId) { setTeamName(null); setLoading(false); return; }
    setLoading(true);
    let cancelled = false;
    void (async () => {
      try {
        const body = await readWorkspaceDirectoryForCurrentGeneration();
        if (cancelled) return;
       setWorkspaceDirectoryItems(body.items ?? []);
       const match = body.items?.find((item) => item.workspaceId === teamId);
       setTeamName(match?.workspaceName ?? null);
       if (match) {
         setTeamWorkspaceContext(workspaceContextFromDirectoryItem(match));
       } else {
         setTeamWorkspaceContext(null);
       }
       if (!match) {
          navigate({ kind: 'home', view: 'home' }, { replace: true });
          return;
        }
      } catch {
        // Leave the fallback title in place.
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
   return () => { cancelled = true; };
 }, [teamId]);

 // Update the title without a refetch when a team is renamed from the
 // left nav rail. The `hdw:team-renamed` event carries the new name.
 useEffect(() => {
   if (!teamId) return;
   function onTeamRenamed(e: Event) {
     const detail = (e as CustomEvent<{
       teamId?: unknown;
       newName?: unknown;
       workspaceKind?: unknown;
     }>).detail;
     const newName = typeof detail?.newName === 'string' ? detail.newName.trim() : '';
     const workspaceKind =
       detail?.workspaceKind === 'irdms' || detail?.workspaceKind === 'normal'
         ? detail.workspaceKind
         : undefined;
     if (detail?.teamId === teamId && (newName || workspaceKind)) {
       if (newName) setTeamName(newName);
       if (workspaceKind) {
         setTeamWorkspaceContext((current) => (
           current ? { ...current, workspaceKind } : current
         ));
       }
       setWorkspaceDirectoryItems((items) => items.map((item) => (
         item.workspaceId === teamId
           ? {
               ...item,
               ...(newName ? { workspaceName: newName } : {}),
               ...(workspaceKind ? { workspaceKind } : {}),
             }
           : item
       )));
     }
   }
   window.addEventListener('hdw:team-renamed', onTeamRenamed);
   return () => window.removeEventListener('hdw:team-renamed', onTeamRenamed);
 }, [teamId]);

  // Browser-native fullscreen handles Esc itself. This listener keeps the
  // React class and action label in step when the user leaves fullscreen.
  useEffect(() => {
    const onFullscreenChange = () => {
      setDeliverablesFullscreen(document.fullscreenElement === deliverablesPanelRef.current);
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  useEffect(() => {
    if (!deliverablesFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (deliverablesPanelRef.current?.querySelector('[role="dialog"], [role="menu"]')) return;
      if (document.fullscreenElement === deliverablesPanelRef.current) {
        if (typeof document.exitFullscreen === 'function') {
          void document.exitFullscreen().catch(() => undefined);
        }
        return;
      }
      setDeliverablesFullscreen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [deliverablesFullscreen]);

  // Match FileViewer: the Esc affordance is a brief confirmation, not
  // persistent chrome that competes with the preview content.
  useEffect(() => {
    if (!deliverablesFullscreen) return;
    setShowDeliverablesEscHint(true);
    const id = window.setTimeout(() => setShowDeliverablesEscHint(false), 3600);
    return () => window.clearTimeout(id);
  }, [deliverablesFullscreen]);

 // Fetch the current user's operator info (member ID + role) via the
  // dedicated single-member endpoint instead of filtering the full member
  // list. The member ID is derived locally so no extra request is needed.
  useEffect(() => {
    if (!teamId) { setOperator(null); return; }
    let cancelled = false;
    void (async () => {
      const username = getStoredUsername();
      if (!username) { if (!cancelled) setOperator(null); return; }
      try {
        const memberId = await getTeamMemberId(teamId, username);
        const res = await fetch(
          `/api/hdw/api/team/${teamId}/member/${memberId}`,
          { cache: 'no-store' },
        );
        if (!res.ok) { if (!cancelled) setOperator(null); return; }
        const body = await res.json();
        if (cancelled) return;
        if (body?.code === 0 && body?.data) {
          setOperator({
            memberId: body.data.workspace_member_id,
            role: body.data.role as MemberRole,
          });
        } else {
          setOperator(null);
        }
      } catch {
        if (!cancelled) setOperator(null);
      }
    })();
    return () => { cancelled = true; };
  }, [teamId]);

  // The directory projection carries the IRDMS classification, but the bound
  // project number lives on the team detail payload. Fetch it only for IRDMS
  // workspaces so the subtitle can expose the copy affordance.
  useEffect(() => {
    if (!teamId || teamWorkspaceContext?.workspaceKind !== 'irdms') return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/hdw/api/team/${encodeURIComponent(teamId)}`, { cache: 'no-store' });
        const body = await res.json().catch(() => null) as {
          code?: unknown;
          data?: { irdms_project_id?: unknown };
        } | null;
        if (cancelled || !res.ok || body?.code !== 0) return;
        const irdmsProjectId = typeof body.data?.irdms_project_id === 'string'
          ? body.data.irdms_project_id.trim()
          : '';
        if (!irdmsProjectId || cancelled) return;
        setTeamWorkspaceContext((current) => (
          current && current.workspaceId === teamId
            ? { ...current, irdmsProjectId }
            : current
        ));
      } catch {
        // The number is an enhancement; keep the subtitle usable if it cannot load.
      }
    })();
    return () => { cancelled = true; };
  }, [teamId, teamWorkspaceContext?.workspaceKind]);

  async function refreshWorkspaceAfterProjectMutation(next: {
    workspaceName?: string;
    workspaceKind: 'irdms' | 'normal';
    irdmsProjectId?: string | null;
  }) {
    if (!teamId) return;
    invalidateWorkspaceDirectory();

    let nextName = next.workspaceName?.trim() || teamName?.trim() || titleFallback();
    let nextWorkspaceKind = next.workspaceKind;
    let nextIrdmsProjectId = next.irdmsProjectId !== undefined
      ? next.irdmsProjectId
      : teamWorkspaceContext?.irdmsProjectId;
    let nextContext: WorkspaceCollabContext | null = teamWorkspaceContext
      ? {
          ...teamWorkspaceContext,
          workspaceName: nextName,
          workspaceKind: nextWorkspaceKind,
          irdmsProjectId: nextIrdmsProjectId,
        }
      : null;

    try {
      const body = await readWorkspaceDirectoryForCurrentGeneration({ fresh: true });
      setWorkspaceDirectoryItems(body.items ?? []);
      const match = body.items?.find((item) => item.workspaceId === teamId);
      if (match) {
        nextName = match.workspaceName;
        nextWorkspaceKind = match.workspaceKind ?? nextWorkspaceKind;
        nextContext = workspaceContextFromDirectoryItem(match);
        if (nextIrdmsProjectId !== undefined) {
          nextContext.irdmsProjectId = nextIrdmsProjectId;
        }
        setTeamName(match.workspaceName);
        setTeamWorkspaceContext(nextContext);
      }
    } catch {
      if (nextContext) {
        setTeamName(nextName);
        setTeamWorkspaceContext(nextContext);
      }
    }

    if (nextContext) {
      notifyWorkspaceContextRefresh({ context: nextContext });
    } else {
      notifyWorkspaceContextRefresh();
    }
    notifyTeamProjectsChanged();
    window.dispatchEvent(new CustomEvent('hdw:team-renamed', {
      detail: {
        teamId,
        newName: nextName,
        workspaceKind: nextWorkspaceKind,
      },
    }));
  }

  async function handleProjectMutationCompleted(result: NewTeamCreatedResult) {
    await refreshWorkspaceAfterProjectMutation({
      workspaceName: result.workspace_name,
      workspaceKind: result.workspace_kind ?? 'irdms',
      irdmsProjectId: result.irdms_project_id ?? null,
    });
    setProjectConfigRefreshKey((current) => current + 1);
    if (teamId && activeTab === 'members') {
      window.dispatchEvent(new CustomEvent('hdw:members-updated', {
        detail: { teamId },
      }));
    }
  }

  async function handleProjectUnlinked() {
    await refreshWorkspaceAfterProjectMutation({
      workspaceKind: 'normal',
      irdmsProjectId: null,
    });
    setProjectConfigRefreshKey((current) => current + 1);
  }

  async function openProjectNumber() {
    if (!projectNumber || irdmsOpening) return;
    setIrdmsOpening(true);
    try {
      const opened = await openIrdmsProject(projectNumber);
      if (!opened) {
        notifyToast({ message: t('projectConfig.openProjectFailed'), tone: 'error' });
      }
    } catch {
      notifyToast({ message: t('projectConfig.openProjectFailed'), tone: 'error' });
    } finally {
      setIrdmsOpening(false);
    }
  }

  async function copyProjectNumber() {
    if (!projectNumber) return;
    const copied = await copyToClipboard(projectNumber);
    notifyToast({
      message: t(copied ? 'teamSpace.projectNumberCopied' : 'teamSpace.projectNumberCopyFailed'),
      tone: copied ? 'success' : 'default',
    });
  }

  function titleFallback() {
    return t('teamSpace.defaultTitle');
  }

 const title = teamName?.trim() || t('teamSpace.defaultTitle');
  const operatorRole = operator?.role ?? null;
  const canCreateWorkspaceContent =
    operatorRole === 'owner' || operatorRole === 'admin' || operatorRole === 'member';
  const canManageWorkspace = operatorRole === 'owner' || operatorRole === 'admin';
  const canViewProjectConfig = Boolean(operator);
  const overviewRole = overviewActor?.teamId === teamId ? overviewActor?.role
    : teamWorkspaceContext?.workspaceId === teamId ? teamWorkspaceContext?.role : undefined;
  const canReviewOverview = overviewRole === 'owner' || overviewRole === 'admin';
  const deliverablesFullscreenLabel = deliverablesFullscreen
    ? t('common.exitFullscreen')
    : t('common.fullscreen');

  function toggleDeliverablesFullscreen() {
    const target = deliverablesPanelRef.current;
    if (!target) return;
    if (deliverablesFullscreen) {
      if (document.fullscreenElement === target && document.exitFullscreen) {
        void document.exitFullscreen().catch(() => undefined);
        return;
      }
      setDeliverablesFullscreen(false);
      return;
    }
    if (typeof target.requestFullscreen !== 'function') {
      setDeliverablesFullscreen(true);
      return;
    }
    setDeliverablesFullscreen(true);
    void target.requestFullscreen().catch(() => setDeliverablesFullscreen(true));
  }
 const workspaceSubtitleKey =
   teamWorkspaceContext?.workspaceKind === 'irdms' ? 'newTeam.tabIrdms' : 'newTeam.tabOther';
 const projectNumber = teamWorkspaceContext?.workspaceKind === 'irdms'
   ? teamWorkspaceContext.irdmsProjectId?.trim() ?? ''
   : '';

 if (loading) {
    return (
      <section className={styles.view}>
        <CenteredLoader label={t('teamSpace.loading')} />
      </section>
    );
  }

  return (
    <section className={activeTab === 'deliverables' ? `${styles.view} ${styles.overviewView}` : styles.view} aria-labelledby="team-space-title">
     <div ref={libraryHeaderRef} className={activeTab === 'library' ? styles.libraryHeader : styles.headerGroup}>
     <header className={styles.header}>
       <div className={styles.titleBlock}>
          <h1 id="team-space-title" className={styles.title} title={title}>{title}</h1>
         <span className={styles.subtitle}>
           <span className={styles.dot} aria-hidden />
           {t(workspaceSubtitleKey)}
           {projectNumber ? (
             <span className={styles.projectNumberGroup}>
               <button
                 type="button"
                 className={styles.projectNumberLink}
                 onClick={() => void openProjectNumber()}
                 disabled={irdmsOpening}
                 aria-label={`${t('teamSpace.projectNumber')} ${projectNumber}`}
               >
                 {projectNumber}
               </button>
               <button
                 type="button"
                 className={styles.projectNumberCopyButton}
                 onClick={() => void copyProjectNumber()}
                 aria-label={t('teamSpace.copyProjectNumber')}
                 title={t('teamSpace.copyProjectNumber')}
               >
                 <Icon name="copy" size={14} aria-hidden />
               </button>
             </span>
           ) : null}
         </span>
       </div>
     <div className={styles.headerActions}>
        {activeTab === 'library' ? <div ref={setLibraryActionsEl} className={styles.headerActionSlot} /> : null}
        {canCreateWorkspaceContent && activeTab === 'projects' ? (
          <button
            type="button"
            className={styles.solidBtn}
            onClick={() => {
              if (teamId) {
                onCreateTask?.(teamId, null, undefined, teamName?.trim() || undefined);
              }
            }}
          >
            <Icon name="plus" size={16} aria-hidden />
            <span>{t('teamSpace.newTask')}</span>
          </button>
        ) : null}
        {canCreateWorkspaceContent && activeTab === 'projects' ? (
          <button
            type="button"
            className={styles.outlineBtn}
            onClick={() => setShowCreateGroup(true)}
          >
            <Icon name="folder" size={16} aria-hidden />
            <span>{t('teamSpace.newTaskGroup')}</span>
          </button>
        ) : null}
        {canManageWorkspace && activeTab === 'members' ? (
          <button
            type="button"
            className={styles.outlineBtn}
            onClick={onInvite}
          >
            <Icon name="users" size={16} aria-hidden />
            <span>{t('teamSpace.inviteMember')}</span>
          </button>
        ) : null}
        {canViewProjectConfig ? (
          <button
            type="button"
            className={styles.outlineBtn}
            onClick={() => setShowProjectSettings(true)}
          >
            <RemixIcon name="settings-line" size={16} />
            <span>{t('teamSpace.projectSettings')}</span>
          </button>
        ) : null}

       </div>
     </header>

      <div className={styles.typeTabsRow}>
        <div ref={setTypeTabsEl} className={styles.typeTabs} role="tablist">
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
                  { kind: 'home', view: 'team-space', teamId, tab: tab.id === 'projects' ? undefined : tab.id },
                  { replace: true },
                );
              }}
            >
              <Icon name={tab.icon} size={16} aria-hidden />
              <span>{t(tab.labelKey)}</span>
            </button>
          ))}
        </div>
        {activeTab === 'library' ? <div ref={setLibraryControlsEl} className={styles.typeTabsActions} /> : null}
        {activeTab === 'deliverables' ? (
          <div className={styles.typeTabsActions}>
            <div ref={setOverviewCommentActionsEl} />
            <Button variant="ghost" size="icon" className="od-tooltip" aria-label={t('fileViewer.startReview')} title={t('fileViewer.startReview')} data-tooltip={t('fileViewer.startReview')} data-tooltip-placement="bottom" aria-disabled={!canReviewOverview}
              onClick={() => {
                if (canReviewOverview && teamId) setReviewWorkspaceId(teamId);
                else notifyToast({ message: t('workspaceOverview.adminRequired'), tone: 'error' });
              }}><RemixIcon name="draft-line" size={16} /></Button>
            {teamId && active && reviewWorkspaceId === teamId && <ReviewAddModal
              key={`review-${teamId}`} open overviewWorkspaceId={teamId} workspaceContext={teamWorkspaceContext}
              onClose={() => setReviewWorkspaceId(null)} />}
            {teamId && active && <WorkspaceOverviewShare key={teamId} workspaceId={teamId} workspaceName={title} role={overviewRole} />}
            <span className={styles.overviewActionDivider} role="separator" aria-orientation="vertical" />
            <Button
              variant="ghost"
              size="icon"
              className="od-tooltip"
              aria-label={deliverablesFullscreenLabel}
              title={deliverablesFullscreenLabel}
              data-tooltip={deliverablesFullscreenLabel}
              data-tooltip-placement="bottom"
              aria-pressed={deliverablesFullscreen}
              onClick={toggleDeliverablesFullscreen}
            >
              <Icon name={deliverablesFullscreen ? 'minimize' : 'maximize'} size={16} aria-hidden />
            </Button>
          </div>
        ) : null}
      </div>

     </div>
      <div className={styles.content} role="tabpanel">
        {activeTab === 'projects' ? (
          <ProjectsPanel controlsPortalTarget={typeTabsEl} teamId={teamId} workspaceName={title} workspaceContext={teamWorkspaceContext} operator={operator} showCreateGroup={showCreateGroup} onShowCreateGroupChange={setShowCreateGroup} designSystems={designSystems} onOpenProject={onOpenProject} onDeleteProject={onDeleteProject} onRenameProject={onRenameProject} onDuplicateProject={onDuplicateProject} onCopyProject={onCopyProject} />
        ) : null}
        {activeTab === 'library' && teamId ? <WorkspaceLibraryPanel workspaceId={teamId} context={teamWorkspaceContext} headerActionsTarget={libraryActionsEl} controlsTarget={libraryControlsEl} /> : null}
        {activeTab === 'deliverables' ? (
          <div
            ref={deliverablesPanelRef}
            data-overview-surface=""
            className={deliverablesFullscreen
              ? `${styles.deliverablesSurface} ${styles.deliverablesSurfaceFullscreen}`
              : styles.deliverablesSurface}
          >
            {deliverablesFullscreen ? <PreviewHeader title={title}>
              <div ref={setFullscreenCommentActionsEl} />
              {teamId && active ? <WorkspaceOverviewShare workspaceId={teamId} workspaceName={title}
                role={overviewRole} portalHost={deliverablesPanelRef.current} /> : null}
              <PreviewHeaderButton icon="minimize" label={t('common.exitFullscreen')} onClick={toggleDeliverablesFullscreen} />
            </PreviewHeader> : null}
            {teamId ? <WorkspaceOverviewPanel workspaceId={teamId} workspaceName={title} workspaceKind={teamWorkspaceContext?.workspaceKind} workspaceContext={teamWorkspaceContext} active={active}
              fullscreen={deliverablesFullscreen}
              commentActionsTarget={deliverablesFullscreen ? fullscreenCommentActionsEl : overviewCommentActionsEl}
              onRole={role => setOverviewActor(current => current?.teamId === teamId && current.role === role ? current : { teamId, role })}
              onOpenSource={(taskId, name, file) => {
                if (!teamWorkspaceContext || teamWorkspaceContext.workspaceId !== teamId) return;
                return onOpenProject?.(taskId, file, {
                  name, workspaceId: teamId, workspaceMemberId: teamWorkspaceContext.workspaceMemberId,
                  authoritative: true, workspaceContext: teamWorkspaceContext,
                });
              }}
            /> : null}
            {deliverablesFullscreen ? (
              <>
                {showDeliverablesEscHint ? (
                  <div className={styles.fullscreenEscHint} role="status">
                    {t('teamSpace.fullscreenEscHint')}
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
        {activeTab === 'members' ? (
          <MembersTable
            teamId={teamId}
            operator={operator}
            workspaceContext={teamWorkspaceContext}
          />
        ) : null}
      </div>
      {showProjectSettings && teamId ? (
        <ProjectConfigDialog
          onClose={() => setShowProjectSettings(false)}
          teamId={teamId}
          title={title}
          workspaceContext={teamWorkspaceContext}
          operator={operator}
          nestedDialogOpen={projectMutationMode != null}
          refreshKey={projectConfigRefreshKey}
          onChangeProject={() => {
            setProjectMutationMode('change');
          }}
          onLinkProject={() => {
            setProjectMutationMode('link');
          }}
          onUnlinked={handleProjectUnlinked}
        />
      ) : null}
      {teamId ? (
        <NewTeamModal
          open={projectMutationMode != null}
          mode={projectMutationMode ?? 'change'}
          workspaceId={teamId}
          currentName={title}
          operatorMemberId={operator?.memberId}
          stacked
          onClose={() => setProjectMutationMode(null)}
          onCreated={handleProjectMutationCompleted}
        />
      ) : null}
    </section>
  );
}

interface BreadcrumbItem {
  folderId: string;
  folderName: string;
}

interface TeamFolderItem {
  folderId: string;
  folderName: string;
  projectCount: number;
  ownerMemberId: string | null;
  subfolderCount: number;
  subfolderPreview: Array<{ name: string; kind: 'folder' | 'project'; projectId?: string | null; coverDigest?: string | null }>;
  createdAt: string;
}

interface TeamFolderDeleteImpact { folderCount: number; projectCount: number }

async function readTeamFolderDeleteImpact(workspaceId: string, folderId: string): Promise<TeamFolderDeleteImpact> {
  const params = new URLSearchParams({ workspace_id: workspaceId, folder_id: folderId });
  const response = await fetch(`/api/hdw/api/folder/tree?${params}`, { cache: 'no-store' });
  if (!response.ok) throw new Error('Folder tree unavailable');
  const body = await response.json();
  if (body?.code !== 0 || !Array.isArray(body?.data?.folders) || !body.data.folders.length) {
    throw new Error('Folder tree unavailable');
  }
  const nodes = body.data.folders as Array<{ projectIds?: string[] }>;
  return {
    folderCount: Math.max(0, nodes.length - 1),
    projectCount: new Set(nodes.flatMap((node) => node.projectIds ?? [])).size,
  };
}

function teamFolderDeleteUrl(folderId: string, memberId: string, impact: TeamFolderDeleteImpact): string {
  const params = new URLSearchParams({ operator_member_id: memberId });
  if (impact.folderCount > 0 || impact.projectCount > 0) {
    params.set('recursive', '1');
    params.set('expected_folders', String(impact.folderCount));
    params.set('expected_projects', String(impact.projectCount));
  }
  return `/api/hdw/api/folder/${encodeURIComponent(folderId)}?${params}`;
}

function useTeamFolderDeleteImpact(teamId: string | undefined, folderId: string | null) {
  const [state, setState] = useState<{ folderId: string; impact: TeamFolderDeleteImpact | 'error' } | null>(null);
  useEffect(() => {
    if (!teamId || !folderId) { setState(null); return; }
    let active = true;
    setState(null);
    void readTeamFolderDeleteImpact(teamId, folderId).then(
      (impact) => { if (active) setState({ folderId, impact }); },
      () => { if (active) setState({ folderId, impact: 'error' }); },
    );
    return () => { active = false; };
  }, [teamId, folderId]);
  return state?.folderId === folderId ? state.impact : null;
}

interface TeamFolderBulkDeleteImpact {
  byId: Record<string, TeamFolderDeleteImpact>;
  folderCount: number;
  projectCount: number;
}

/** Snapshot impact before allowing confirmation; backend rechecks counts. */
function useTeamFolderBulkDeleteImpact(teamId: string | undefined, selectedIds: ReadonlySet<string>) {
  const idsKey = `${teamId ?? ''}:${[...selectedIds].sort().join('|')}`;
  const [state, setState] = useState<{ key: string; impact: TeamFolderBulkDeleteImpact | 'error' } | null>(null);
  useEffect(() => {
    if (!teamId || !selectedIds.size) { setState(null); return; }
    let active = true;
    const folderIds = [...selectedIds];
    setState(null);
    void Promise.all(folderIds.map(async (id) => [id, await readTeamFolderDeleteImpact(teamId, id)] as const)).then(
      (entries) => {
        if (!active) return;
        setState({ key: idsKey, impact: {
          byId: Object.fromEntries(entries),
          folderCount: entries.reduce((sum, [, impact]) => sum + impact.folderCount, 0),
          projectCount: entries.reduce((sum, [, impact]) => sum + impact.projectCount, 0),
        } });
      },
      () => { if (active) setState({ key: idsKey, impact: 'error' }); },
    );
    return () => { active = false; };
  }, [teamId, idsKey]);
  return state?.key === idsKey ? state.impact : null;
}

async function deleteSelectedTeamFolders(input: {
  memberId: string;
  folders: readonly TeamFolderItem[];
  selectedIds: ReadonlySet<string>;
  impact: TeamFolderBulkDeleteImpact;
}): Promise<Set<string>> {
  const selected = input.folders.filter((folder) => input.selectedIds.has(folder.folderId));
  const succeeded = await Promise.all(selected.map(async (folder) => {
    const impact = input.impact.byId[folder.folderId];
    if (!impact) return null;
    try {
      const response = await fetch(teamFolderDeleteUrl(folder.folderId, input.memberId, impact), { method: 'DELETE' });
      const body = await response.json().catch(() => null);
      return response.ok && body?.code === 0 ? folder.folderId : null;
    } catch {
      return null;
    }
  }));
  return new Set(succeeded.filter((id): id is string => id !== null));
}

function isTeamFolderEmpty(folder: TeamFolderItem): boolean {
  return folder.projectCount === 0 && folder.subfolderCount === 0;
}

/** Fetch all team projects for a workspace from the daemon's team-projects
 *  endpoint. When `folderId` is provided, the daemon filters server-side
 *  via the HDW api folder/project/list endpoint so the frontend never
 *  loads the entire workspace catalog. Pass `'root'` for root-level
 *  projects (folder_id IS NULL). Omit to fetch all projects. */
async function fetchTeamProjects(
  workspaceId: string,
  folderId?: string,
): Promise<TeamProject[]> {
  const qs = folderId ? `?folder_id=${encodeURIComponent(folderId)}` : '';
  const res = await fetch(`/api/workspace/projects/team${qs}`, {
    headers: { 'x-od-workspace-id': workspaceId },
    cache: 'no-store',
  });
  if (!res.ok) return [];
  const body = await res.json() as { projects?: TeamProject[] };
  return body.projects ?? [];
}

interface TeamFolderTreeNode {
  folderId: string;
  folderPid: string | null;
  folderName: string;
  projectIds: string[];
}

async function fetchTeamFolderTree(
  workspaceId: string,
  root: Pick<TeamFolderItem, 'folderId' | 'folderName'>,
): Promise<TeamFolderTreeNode[]> {
  const result: TeamFolderTreeNode[] = [];
  const pending: Array<{ folderId: string; folderPid: string | null; folderName: string }> = [
    { folderId: root.folderId, folderPid: null, folderName: root.folderName },
  ];
  while (pending.length > 0) {
    const current = pending.shift()!;
    const [projects, childResponse] = await Promise.all([
      fetchTeamProjects(workspaceId, current.folderId),
      fetch(
        `/api/hdw/api/folder/list?workspace_id=${encodeURIComponent(workspaceId)}&folder_pid=${encodeURIComponent(current.folderId)}`,
        { cache: 'no-store' },
      ),
    ]);
    if (!childResponse.ok) throw new Error('Could not read the selected folder tree');
    const childBody = await childResponse.json();
    const children: any[] = childBody?.data?.folders ?? [];
    result.push({
      ...current,
      projectIds: projects.map((project) => project.projectId),
    });
    for (const child of children) {
      pending.push({
        folderId: child.folder_id || child.id || '',
        folderPid: current.folderId,
        folderName: child.folder_name || child.name || '',
      });
    }
  }
  return result;
}

async function moveTeamFolderTreesWithinWorkspace(input: {
  workspaceId: string;
  workspaceContext: WorkspaceCollabContext;
  operatorMemberId: string;
  roots: TeamFolderItem[];
  targetFolderId: string | null;
}): Promise<number> {
  let succeeded = 0;
  for (const root of input.roots) {
    try {
      const tree = await fetchTeamFolderTree(input.workspaceId, root);
      const targetIds = new Map(tree.map((node) => [node.folderId, crypto.randomUUID()]));
      const createResponse = await fetch('/api/hdw/api/folder/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: input.workspaceId,
          folders: tree.map((node) => ({
            folder_id: targetIds.get(node.folderId),
            folder_pid: node.folderId === root.folderId
              ? input.targetFolderId
              : targetIds.get(node.folderPid ?? '') ?? null,
            folder_name: node.folderName,
          })),
        }),
      });
      const createBody = await createResponse.json().catch(() => null);
      if (!createResponse.ok || createBody?.code !== 0) {
        throw new Error('Could not create the destination folder tree');
      }

      for (const node of tree) {
        const targetId = targetIds.get(node.folderId) ?? null;
        for (const projectId of node.projectIds) {
          try {
            await moveWorkspaceProject({
              projectId,
              visibility: 'team',
              workspaceContext: input.workspaceContext,
              targetWorkspaceId: input.workspaceId,
              targetFolderId: targetId,
            });
          } catch {
            // Admins may move a team folder that contains projects they do not
            // own. The workspace project endpoint correctly rejects those
            // ownership changes, so fall back to the HDW folder-assignment API,
            // which authorizes owner/admin/member operators for this metadata
            // update without changing project ownership or visibility.
            const moveResponse = await fetch('/api/hdw/api/folder/project/move', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                folder_id: targetId,
                project_id: projectId,
                workspace_id: input.workspaceId,
                operator_member_id: input.operatorMemberId,
              }),
            });
            const moveBody = await moveResponse.json().catch(() => null);
            if (!moveResponse.ok || moveBody?.code !== 0) {
              throw new Error('Could not move a project in the selected folder tree');
            }
          }
        }
      }

      for (const node of [...tree].reverse()) {
        const deleteResponse = await fetch(
          `/api/hdw/api/folder/${encodeURIComponent(node.folderId)}?operator_member_id=${encodeURIComponent(input.operatorMemberId)}`,
          { method: 'DELETE' },
        );
        const deleteBody = await deleteResponse.json().catch(() => null);
        if (!deleteResponse.ok || deleteBody?.code !== 0) {
          throw new Error('Could not remove the original team folder tree');
        }
      }
      succeeded += 1;
    } catch (error) {
      console.warn('[TeamSpaceView] move folder tree inside team failed:', error);
    }
  }
  return succeeded;
}

/** Convert a TeamProject (from the team-projects catalog) to the local
 *  Project shape that RecentProjectsStrip expects. */
function teamProjectToProject(tp: TeamProject, teamId: string): Project {
  const sharedAtMs = Date.parse(tp.sharedAt);
  const fallback = Number.isFinite(sharedAtMs) ? sharedAtMs : 0;
  return {
    id: tp.projectId,
    name: tp.name?.trim() || '',
    skillId: tp.skillId ?? null,
    designSystemId: tp.designSystemId ?? null,
    createdAt: typeof tp.createdAt === 'number' ? tp.createdAt : fallback,
    updatedAt: typeof tp.updatedAt === 'number' ? tp.updatedAt : fallback,
  createdByWorkspaceMemberId: tp.ownerMemberId ?? null,
  ownerDisplayName: tp.ownerDisplayName ?? null,
  ...(tp.metadata ? { metadata: tp.metadata } : {}),
  coverDigest: tp.coverDigest ?? null,
  workspaceId: teamId,
  };
}

function ProjectsPanel({
  teamId,
  workspaceName,
  workspaceContext,
  operator,
  showCreateGroup,
  onShowCreateGroupChange,
  designSystems = [],
  onOpenProject,
  onDeleteProject,
 onRenameProject,
 onDuplicateProject,
 onCopyProject,
  controlsPortalTarget,
}: {
  teamId?: string;
  workspaceName: string;
  workspaceContext: WorkspaceCollabContext | null;
  operator: OperatorInfo | null;
  showCreateGroup: boolean;
  onShowCreateGroupChange: (v: boolean) => void;
  designSystems?: DesignSystemSummary[];
  onOpenProject?: (
    id: string,
    fileName?: string,
    projectTitleHint?: ProjectTitleHint,
  ) => Promise<boolean> | boolean | void;
  onDeleteProject?: (id: string, source?: ProjectMutationSource) => Promise<boolean | void> | boolean | void;
  onRenameProject?: (id: string, name: string, source?: ProjectMutationSource) => Promise<Project | null | void> | void;
  onDuplicateProject?: (id: string) => Promise<void> | void;
  onCopyProject?: (
    id: string,
    options?: { sourceWorkspaceId?: string; targetWorkspaceId?: string; targetFolderId?: string | null },
  ) => Promise<void> | void;
  controlsPortalTarget?: HTMLElement | null;
}) {
  const t = useT();
  // Folder preview thumbnails pick up the edited project's regenerated cover
  // without reloading the team folder/project lists.
  useProjectCoverRefresh();
  const [folders, setFolders] = useState<TeamFolderItem[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<TeamFolderItem | null>(null);
  const removeImpact = useTeamFolderDeleteImpact(teamId, removeTarget?.folderId ?? null);

  const [removing, setRemoving] = useState(false);
  const [folderSelectionMode, setFolderSelectionMode] = useState(false);
  const [selectedFolderIds, setSelectedFolderIds] = useState<Set<string>>(() => new Set());
  const bulkDeleteImpact = useTeamFolderBulkDeleteImpact(teamId, selectedFolderIds);
  const [bulkbarEl, setBulkbarEl] = useState<HTMLDivElement | null>(null);
  const {
    activeFolderId: projectDropFolderId,
    feedback: projectDropFeedback,
    getFolderDropProps,
  } = useProjectFolderDrop({ workspaceId: teamId, workspaceContext, visibility: 'team' });

  useEffect(() => {
    setSelectedFolderIds((current) => {
      const available = new Set(folders.map((folder) => folder.folderId));
      const next = new Set([...current].filter((id) => available.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [folders]);
  const operatorMemberId = operator?.memberId ?? null;
  const operatorRole = operator?.role ?? null;
 const canManage = operatorRole === 'owner' || operatorRole === 'admin';
 const canShare = operatorRole !== null && operatorRole !== 'guest';

  const [renameFolderTarget, setRenameFolderTarget] = useState<TeamFolderItem | null>(null);
  const [renameFolderInput, setRenameFolderInput] = useState('');
  const [renamingFolder, setRenamingFolder] = useState(false);
  const renameFolderTitleId = useId();
  const [shareFolderTarget, setShareFolderTarget] = useState<TeamFolderItem | null>(null);
  const [moveFolderTarget, setMoveFolderTarget] = useState<TeamFolderItem | null>(null);
  const [movingFolder, setMovingFolder] = useState(false);

// Fetch the team's project folders from the HDW folder API, and refresh
// when a create/delete dispatches the `hdw:folders-updated` event.
 useEffect(() => {
   if (!teamId) { setFolders([]); return; }
   let cancelled = false;
   const loadFolders = async () => {
     setLoading(true);
     try {
       const res = await fetch(
         `/api/hdw/api/folder/list?workspace_id=${encodeURIComponent(teamId)}`,
         { cache: 'no-store' },
       );
       if (!res.ok) { if (!cancelled) setFolders([]); return; }
       const body = await res.json();
       if (cancelled) return;
       const list: any[] = body?.data?.folders ?? [];
        // Compute project counts per folder from the team-projects list
        // (folder_id is now on team_projects, so one fetch covers all folders).
       const teamProjects = await fetchTeamProjects(teamId);
      if (cancelled) return;
       const counts: Record<string, number> = {};
       for (const tp of teamProjects) {
         const fid = tp.folderId ?? null;
         if (fid) counts[fid] = (counts[fid] ?? 0) + 1;
       }
      setFolders(list.map((f) => ({
        folderId: f.folder_id || f.id || '',
        folderName: f.folder_name || f.name || '',
        ownerMemberId: f.owner_member_id ?? null,
        projectCount: counts[f.folder_id || f.id || ''] ?? (Number(f.project_count) || 0),
         subfolderCount: Number(f.subfolder_count) || 0,
         subfolderPreview: Array.isArray(f.subfolder_preview)
           ? f.subfolder_preview.map((p: any) =>
               typeof p === 'string'
                 ? { name: p, kind: 'folder' as const }
                 : { name: p.name || '', kind: (p.kind === 'project' ? 'project' : 'folder') as 'folder' | 'project', projectId: p.projectId || null, coverDigest: p.coverDigest || null })
           : [],
         createdAt: f.created_at || '',
       })));
     } catch {
       if (!cancelled) setFolders([]);
     } finally {
       if (!cancelled) setLoading(false);
     }
   };
   void loadFolders();
    function onFoldersUpdated(e: Event) {
      const detail = (e as CustomEvent).detail;
      if (detail?.teamId !== teamId) return;
      void loadFolders();
    }
    window.addEventListener('hdw:folders-updated', onFoldersUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener('hdw:folders-updated', onFoldersUpdated);
    };
  }, [teamId]);

  // Fetch root-level team projects (folderId = null) from the
  // team-projects catalog. Refreshes alongside folders on the
  // `hdw:folders-updated` event so a move/create stays in sync.
  useEffect(() => {
    if (!teamId) { setProjects([]); return; }
    let cancelled = false;
    const loadProjects = async () => {
      setProjectsLoading(true);
      try {
        const rootProjects = await fetchTeamProjects(teamId, 'root');
        const projects = rootProjects.map((tp) => teamProjectToProject(tp, teamId));
        if (cancelled) return;
        setProjects(projects);
      } catch {
        if (!cancelled) setProjects([]);
      } finally {
        if (!cancelled) setProjectsLoading(false);
      }
    };
    void loadProjects();
    function onFoldersUpdated(e: Event) {
      const detail = (e as CustomEvent).detail;
      if (detail?.teamId !== teamId) return;
      void loadProjects();
    }
    window.addEventListener('hdw:folders-updated', onFoldersUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener('hdw:folders-updated', onFoldersUpdated);
    };
  }, [teamId]);

  async function handleCreateGroup() {
    const name = newGroupName.trim();
    if (!name) { setCreateError(t('teamSpace.groupNameRequired')); return; }
    if (!teamId || !operatorMemberId) return;
    if (creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch(`/api/hdw/api/folder/add`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: teamId,
          folder_name: name,
          operator_member_id: operatorMemberId,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.code !== 0) {
        notifyToast({ message: userFacingError(body?.error ?? body?.msg, t, 'feedback.saveFailed'), tone: 'error' });
        return;
      }
      // Success — close dialog, reset input, refresh list.
      notifyToast({ message: t('feedback.created'), tone: 'success' });
      setNewGroupName('');
      onShowCreateGroupChange(false);
      window.dispatchEvent(new CustomEvent('hdw:folders-updated', { detail: { teamId } }));
    } catch (err: any) {
      notifyToast({ message: userFacingError(err, t, 'feedback.saveFailed'), tone: 'error' });
    } finally {
      setCreating(false);
    }
  }

  async function confirmRemoveGroup() {
    const folder = removeTarget;
    if (!folder || !teamId || !operatorMemberId || !removeImpact || removeImpact === 'error') return;
    if (removing) return;
    setRemoving(true);

    try {
      const res = await fetch(teamFolderDeleteUrl(folder.folderId, operatorMemberId, removeImpact), { method: 'DELETE' });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.code !== 0) {
        notifyToast({ message: body?.error === 'FOLDER_CONTENT_CHANGED'
          ? '文件夹内容已变化，请重新打开删除确认。'
          : userFacingError(body?.error, t, 'feedback.deleteFailed'), tone: 'error' });
        return;
      }
      setFolders((prev) => prev.filter((f) => f.folderId !== folder.folderId));
      notifyToast({ message: t('feedback.deleted'), tone: 'success' });
      setRemoveTarget(null);
      window.dispatchEvent(new CustomEvent('hdw:folders-updated', { detail: { teamId } }));
    } catch {
      notifyToast({ message: t('feedback.deleteFailed'), tone: 'error' });
    } finally {
      setRemoving(false);
    }
  }

  async function deleteSelectedFolders(): Promise<number> {
    if (!teamId || !operatorMemberId || !selectedFolderIds.size || !bulkDeleteImpact || bulkDeleteImpact === 'error') return 0;
    const deletedIds = await deleteSelectedTeamFolders({
      memberId: operatorMemberId, folders, selectedIds: selectedFolderIds, impact: bulkDeleteImpact,
    });
    if (deletedIds.size > 0) {
      setFolders((current) => current.filter((folder) => !deletedIds.has(folder.folderId)));
      window.dispatchEvent(new CustomEvent('hdw:folders-updated', { detail: { teamId } }));
    }
    return deletedIds.size;
  }

 function handleFolderClick(folder: TeamFolderItem) {
   navigate({
     kind: 'home',
     view: 'team-folder',
     teamId: teamId!,
     folderId: folder.folderId,
   });
 }

  function toggleFolderSelection(folderId: string) {
    setSelectedFolderIds((current) => {
      const next = new Set(current);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  }

  async function moveSelectedFolders(
    action: 'to-team' | 'to-personal',
    options?: { targetWorkspaceId?: string; targetFolderId?: string | null },
  ): Promise<number> {
    const selected = folders.filter((folder) => selectedFolderIds.has(folder.folderId));
    if (!teamId || !operatorMemberId || selected.length === 0) return 0;
    if (action !== 'to-team') return 0;
    if (options?.targetWorkspaceId !== teamId) return 0;
    const response = await fetch('/api/hdw/api/folder/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspace_id: teamId,
        folder_ids: selected.map((folder) => folder.folderId),
        target_folder_id: options.targetFolderId ?? null,
        operator_member_id: operatorMemberId,
      }),
    });
    const body = await response.json().catch(() => null);
    const moved = response.ok && body?.code === 0
      ? selected.length
      : response.status === 404 && workspaceContext
        ? await moveTeamFolderTreesWithinWorkspace({
            workspaceId: teamId,
            workspaceContext,
            operatorMemberId,
            roots: selected,
            targetFolderId: options.targetFolderId ?? null,
          })
        : 0;
    if (moved > 0) {
      setFolders((current) => current.filter((folder) => !selectedFolderIds.has(folder.folderId)));
      window.dispatchEvent(new CustomEvent('hdw:folders-updated', { detail: { teamId } }));
    }
    return moved;
  }

  async function commitFolderMove(selection: TeamTreeSelection) {
    const target = moveFolderTarget;
    if (!target || !teamId || !operatorMemberId || movingFolder) return;
    if (selection.workspaceId !== teamId) return;
    setMovingFolder(true);
    try {
      const response = await fetch('/api/hdw/api/folder/move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: teamId,
          folder_ids: [target.folderId],
          target_folder_id: selection.folderId,
          operator_member_id: operatorMemberId,
        }),
      });
      const body = await response.json().catch(() => null);
      const moved = response.ok && body?.code === 0
        ? 1
        : response.status === 404 && workspaceContext
          ? await moveTeamFolderTreesWithinWorkspace({
              workspaceId: teamId,
              workspaceContext,
              operatorMemberId,
              roots: [target],
              targetFolderId: selection.folderId,
            })
          : 0;
      if (moved > 0) {
        notifyToast({ message: t('projectDrag.movedTo', { path: [selection.workspaceName, selection.folderName].filter(Boolean).join(' / ') }), tone: 'success' });
        setFolders((current) => current.filter((folder) => folder.folderId !== target.folderId));
        setMoveFolderTarget(null);
        window.dispatchEvent(new CustomEvent('hdw:folders-updated', { detail: { teamId } }));
      } else {
        notifyToast({ message: t('recentProjects.moveFailed'), tone: 'error' });
      }
    } catch (err) {
      notifyToast({ message: userFacingError(err, t, 'recentProjects.moveFailed'), tone: 'error' });
    } finally {
      setMovingFolder(false);
    }
  }

  function startFolderRename(folder: TeamFolderItem) {
    setRenameFolderInput(folder.folderName);
    setRenameFolderTarget(folder);
  }

  function cancelFolderRename() {
    setRenameFolderTarget(null);
    setRenameFolderInput('');
  }

  async function commitFolderRename() {
    if (!renameFolderTarget || !teamId || !operatorMemberId) return;
    const trimmed = renameFolderInput.trim();
    if (!trimmed || trimmed === renameFolderTarget.folderName) {
      cancelFolderRename();
      return;
    }
    if (renamingFolder) return;
    setRenamingFolder(true);
    try {
      const res = await fetch('/api/hdw/api/folder/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          folder_id: renameFolderTarget.folderId,
          folder_name: trimmed,
          workspace_id: teamId,
          operator_member_id: operatorMemberId,
        }),
      });
      const body = await res.json().catch(() => null);
      if (res.ok && body?.code === 0) {
        notifyToast({ message: t('feedback.renamed'), tone: 'success' });
        cancelFolderRename();
        setFolders((prev) => prev.map((f) => f.folderId === renameFolderTarget.folderId ? { ...f, folderName: trimmed } : f));
        window.dispatchEvent(new CustomEvent('hdw:folders-updated', { detail: { teamId } }));
      } else {
        notifyToast({ message: userFacingError(body?.error ?? body?.msg, t, 'feedback.renameFailed'), tone: 'error' });
      }
    } catch {
      notifyToast({ message: t('feedback.renameFailed'), tone: 'error' });
    } finally {
      setRenamingFolder(false);
    }
  }

  return (
    <div className={styles.projectsWrap}>
      {/* <h2 className={styles.projectsTitle}>{t('teamSpace.projectGroupsTitle')}</h2> */}
      <div ref={setBulkbarEl} className={styles.folderBulkbar} />
      <div className={styles.folderList}>
        {loading ? (
          <div className={styles.folderEmpty}>
            <CenteredLoader label={t('teamSpace.loading')} />
          </div>
        ) : folders.length === 0 ? (
          null
        ) : folders.map((folder) => {
          const selected = selectedFolderIds.has(folder.folderId);
          return (
           <article
              key={folder.folderId}
              className={`${styles.folderCard}${selected ? ` ${styles.folderCardSelected}` : ''}${projectDropFolderId === folder.folderId ? ` ${styles.folderCardDropActive}` : ''}`}
              {...getFolderDropProps(folder.folderId, `${workspaceName}/${folder.folderName}`)}
              role="button"
              tabIndex={0}
              aria-pressed={folderSelectionMode ? selected : undefined}
              onClick={() => folderSelectionMode ? toggleFolderSelection(folder.folderId) : handleFolderClick(folder)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                if (folderSelectionMode) toggleFolderSelection(folder.folderId);
                else handleFolderClick(folder);
              }}
              title={folder.folderName}
            >
           {folderSelectionMode ? (
             <FolderSelectionCheck selected={selected} />
           ) : canShare ? (
             <FolderCardMenu
                onRename={canManage || (operatorMemberId != null && operatorMemberId === folder.ownerMemberId) ? () => startFolderRename(folder) : undefined}
               renameLabel={t('common.rename')}
               onMove={canManage ? () => setMoveFolderTarget(folder) : undefined}
               moveLabel={t('designFiles.move')}
               onDelete={canManage || (isTeamFolderEmpty(folder) && operatorMemberId != null && operatorMemberId === folder.ownerMemberId) ? () => setRemoveTarget(folder) : undefined}
               deleteLabel={t('teamSpace.deleteGroup')}
               onShare={() => setShareFolderTarget(folder)}
               shareLabel={t('sharedSpace.shareFolderMenuLabel')}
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
                    <span className={styles.folderCountDot} aria-hidden />
                    <span className={styles.folderCount}>
                      {t('teamSpace.projectGroupCount', { n: folder.projectCount })}
                    </span>
                  </div>
                </div>
             </div>
          </article>
          );
         })}
     </div>
      {/* Projects at the workspace root (folder_id IS NULL). Rendered
          below the folder cards so the two areas stay visually separate,
          mirroring the personal-all layout. */}
      <div className={styles.projectsSection}>
        <RecentProjectsStrip
          loading={projectsLoading}
          emptyContent={folders.length > 0 || loading ? null : undefined}
          projects={projects}
          designSystems={designSystems}
          limit={1000}
          heading={t('entry.navDrafts')}
          space="team"
          homeWorkspaceId={teamId}
          workspaceContextOverride={workspaceContext}
          onOpen={(id) => {
            const sourceProject = projects.find((project) => project.id === id);
            onOpenProject?.(
              id,
              undefined,
              sourceProject && workspaceContext
                ? projectCollectionTitleHint(sourceProject, workspaceContext)
                : undefined,
            );
          }}
          onDelete={onDeleteProject ? (id) => {
            const sourceProject = projects.find((project) => project.id === id);
            return sourceProject ? onDeleteProject(id, { project: sourceProject, workspaceContext }) : false;
          } : undefined}
          onRename={async (id, name) => {
            const sourceProject = projects.find((project) => project.id === id);
            const persisted = await onRenameProject?.(
              id,
              name,
              sourceProject
                ? { project: sourceProject, workspaceContext }
                : undefined,
            );
            if (persisted) {
              setProjects((prev) => prev.map((project) => project.id === id && project.workspaceId === sourceProject?.workspaceId
                ? { ...project, name: persisted.name, metadata: persisted.metadata, updatedAt: persisted.updatedAt }
                : project));
            }
          }}
          onDuplicate={onCopyProject && teamId
            ? (id) => onCopyProject(id, { sourceWorkspaceId: teamId, targetWorkspaceId: teamId })
            : onDuplicateProject}
         hideTitle
         controlsPortalTarget={controlsPortalTarget}
         bulkbarPortalTarget={bulkbarEl}
         operator={operator}
        canManageProjectCollection={canShare}
        currentWorkspaceId={teamId}
        currentFolderId={null}
        selectionExtension={{
          selectedCount: selectedFolderIds.size,
          selectedLabels: folders.filter((folder) => selectedFolderIds.has(folder.folderId)).map((folder) => folder.folderName),
          blocksDelete: selectedFolderIds.size > 0 && (!bulkDeleteImpact || bulkDeleteImpact === 'error'),
          deleteConfirmDescription: bulkDeleteImpact && bulkDeleteImpact !== 'error' && selectedFolderIds.size > 0
            ? `确定删除所选 ${selectedFolderIds.size} 个文件夹吗？其下还有 ${bulkDeleteImpact.folderCount} 个子文件夹、${bulkDeleteImpact.projectCount} 个任务，全部将同步删除。`
            : undefined,
          hideDelete: folders.some((folder) => selectedFolderIds.has(folder.folderId) && !(canManage || (isTeamFolderEmpty(folder) && operatorMemberId === folder.ownerMemberId))),
          onMoveSelected: moveSelectedFolders,
          moveTreeMode: 'unified',
          restrictMoveToWorkspaceId: teamId,
          disabledMoveKeys: new Set([...selectedFolderIds].map((id) => `${teamId}:${id}`)),
          onDeleteSelected: deleteSelectedFolders,
          onModeChange: setFolderSelectionMode,
          onClear: () => setSelectedFolderIds(new Set()),
        }}
        />
     </div>
    {showCreateGroup ? (
        createPortal(
          <div className={styles.confirmOverlay}>
            <div className={styles.confirmDialog} onClick={(e) => e.stopPropagation()}>
              <button type="button" className={styles.confirmClose} onClick={() => onShowCreateGroupChange(false)} aria-label={t('common.close')}>
                <Icon name="close" size={14} />
              </button>
              <h3 className={styles.confirmTitle}>{t('teamSpace.newTaskGroup')}</h3>
              <label className={styles.createLabel}>
                {t('teamSpace.newGroupNameLabel')}
                <input
                  className={styles.createInput}
                  value={newGroupName}
                  disabled={creating}
                  placeholder={t('teamSpace.newGroupNamePlaceholder')}
                  onChange={(e) => { setNewGroupName(e.target.value); setCreateError(null); }}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void handleCreateGroup(); } }}
                  autoFocus
                />
              </label>
              {createError ? <p className={styles.roleError}>{createError}</p> : null}
              <div className={styles.confirmActions}>
                <button type="button" className={styles.confirmCancel} onClick={() => onShowCreateGroupChange(false)} disabled={creating}>
                  {t('teamSpace.removeCancelBtn')}
                </button>
                <button type="button" className={styles.confirmOk} onClick={handleCreateGroup} disabled={creating}>
                  {t('teamSpace.createGroupBtn')}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )
      ) : null}
      {projectDropFeedback}
      {removeTarget ? (
        createPortal(
          <div className={styles.confirmOverlay}>
            <div className={styles.confirmDialog} onClick={(e) => e.stopPropagation()}>
              <button type="button" className={styles.confirmClose} onClick={() => setRemoveTarget(null)} aria-label={t('common.close')}>
                <Icon name="close" size={14} />
              </button>
              <h3 className={styles.confirmTitle}>{t('teamSpace.deleteFolderConfirmTitle')}</h3>
              <p className={styles.confirmMsg}>{removeImpact === null
                ? '正在检查文件夹包含的内容…'
                : removeImpact === 'error'
                  ? '无法确认文件夹内容，请重试。'
                  : removeImpact.folderCount || removeImpact.projectCount
                    ? `删除「${removeTarget.folderName}」会同步删除 ${removeImpact.folderCount} 个子文件夹和 ${removeImpact.projectCount} 个任务，可能影响其他成员，请确认。`
                    : t('teamSpace.deleteFolderConfirmMsg', { name: removeTarget.folderName })}</p>
              <div className={styles.confirmActions}>
                <button type="button" className={styles.confirmCancel} onClick={() => setRemoveTarget(null)}>
                  {t('teamSpace.removeCancelBtn')}
                </button>
                <button type="button" className={`${styles.confirmOk} ${styles.confirmDanger}`} onClick={confirmRemoveGroup} disabled={removing || !removeImpact || removeImpact === 'error'}>
                  {t('teamSpace.deleteFolder')}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )
      ) : null}
      {renameFolderTarget ? (
        <Dialog
          as="form"
          className="modal-rename"
          onClose={cancelFolderRename}
          closeOnEscape
          ariaLabelledBy={renameFolderTitleId}
          onSubmit={(e) => {
            e.preventDefault();
            void commitFolderRename();
          }}
        >
          <DialogHeader>
            <DialogTitle id={renameFolderTitleId}>{t('designs.renameTitle')}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <label data-dialog-field="">
              {t('designs.renamePrompt', { name: renameFolderTarget.folderName })}
              <input
                type="text"
                value={renameFolderInput}
                autoFocus
                onChange={(e) => setRenameFolderInput(e.target.value)}
              />
            </label>
          </DialogBody>
          <DialogFooter className="row">
            <button type="button" onClick={cancelFolderRename}>
              {t('designs.renameCancel')}
            </button>
            <button
              type="submit"
              className="primary"
              disabled={
                !renameFolderInput.trim() ||
                renameFolderInput.trim() === renameFolderTarget.folderName ||
                renamingFolder
              }
            >
              {t('designs.renameSave')}
            </button>
          </DialogFooter>
        </Dialog>
      ) : null}
      {moveFolderTarget && teamId ? (
        <MoveToTeamTreeDialog
          onConfirm={(selection) => { void commitFolderMove(selection); }}
          onCancel={() => { if (!movingFolder) setMoveFolderTarget(null); }}
          busy={movingFolder}
          mode="unified"
          currentWorkspaceId={teamId}
          currentFolderId={null}
          restrictToWorkspaceId={teamId}
          disabledSubtreeKeys={new Set([`${teamId}:${moveFolderTarget.folderId}`])}
          disabledKeys={new Set([
            `${teamId}:root`,
            `${teamId}:${moveFolderTarget.folderId}`,
          ])}
          titleLabel={t('designFiles.move')}
          treeDescription={t('designFiles.moveLabel')}
          rootSelectedLabel={t('designFiles.moveLabel')}
        />
      ) : null}
      {shareFolderTarget && teamId ? (
        <ShareFolderDialog
          folderId={shareFolderTarget.folderId}
          workspaceId={teamId}
          homeWorkspaceId={teamId}
          folderName={shareFolderTarget.folderName}
          onClose={() => setShareFolderTarget(null)}
          onShared={() => window.dispatchEvent(new CustomEvent('hdw:folders-updated', { detail: { teamId } }))}
        />
      ) : null}
    </div>
  );
}
function MembersTable({
  teamId,
  operator,
  workspaceContext,
}: {
  teamId?: string;
  operator: OperatorInfo | null;
  workspaceContext: WorkspaceCollabContext | null;
}) {
  const t = useT();
  const { resolve: resolveMember } = useTeamMembers(
    currentUserDirectoryEntry(workspaceContext),
    workspaceContext,
  );
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(false);


  const [removeTarget, setRemoveTarget] = useState<TeamMember | null>(null);

  const operatorMemberId = operator?.memberId ?? null;
  const operatorRole = operator?.role ?? null;

  useEffect(() => {
    if (!teamId) { setMembers([]); return; }
    setLoading(true);
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/hdw/api/team/${teamId}/members`, { cache: 'no-store' });
        if (!res.ok) { if (!cancelled) setMembers([]); return; }
        const body = await res.json();
        if (cancelled) return;
        const list: any[] = body?.data?.members ?? [];
        setMembers(list.map((m) => ({
          workspaceMemberId: m.workspace_member_id || '',
          displayName: m.displayname || '',
          email: m.email || '',
          role: m.role as MemberRole,
          joinedAt: m.created_at || '',
          avatarUrl: typeof m.avatar_url === 'string' && m.avatar_url.trim() ? m.avatar_url : null,
        })));
      } catch {
        if (!cancelled) setMembers([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [teamId]);

  // Refresh member list when an invite completes for this team.
  useEffect(() => {
    function onMembersUpdated(e: Event) {
      const detail = (e as CustomEvent).detail;
      if (detail?.teamId !== teamId) return;
      setLoading(true);
      let cancelled = false;
      void (async () => {
        try {
          const res = await fetch(`/api/hdw/api/team/${teamId}/members`, { cache: 'no-store' });
          if (!res.ok) { if (!cancelled) return; }
         const body = await res.json();
         if (cancelled) return;
         const list: any[] = body?.data?.members ?? [];
          setMembers(list.map((m) => ({
            workspaceMemberId: m.workspace_member_id || '',
            displayName: m.displayname || '',
            email: m.email || '',
            role: m.role as MemberRole,
            joinedAt: m.created_at || '',
            avatarUrl: typeof m.avatar_url === 'string' && m.avatar_url.trim() ? m.avatar_url : null,
          })));
        } catch {
          // keep existing list on refresh error
        } finally {
          if (!cancelled) setLoading(false);
        }
      })();
      return () => { cancelled = true; };
    }
    window.addEventListener('hdw:members-updated', onMembersUpdated);
    return () => window.removeEventListener('hdw:members-updated', onMembersUpdated);
  }, [teamId]);

  // Permission logic mirrors HDW updateRole: owner/admin can change roles,
  // but owner role is never editable (needs transfer), and admin can only
  // change member-level roles (not other admins).
  function canChangeRole(member: TeamMember): boolean {
    if (member.role === 'owner') return false;
    if (!operatorRole || !operatorMemberId) return false;
    if (operatorRole === 'owner') return member.role === 'admin' || member.role === 'member' || member.role === 'guest';
    if (operatorRole === 'admin') return member.role === 'member' || member.role === 'guest';
    return false;
  }

  function canRemoveMember(member: TeamMember): boolean {
    if (!operatorRole || !operatorMemberId) return false;
    if (member.role === 'owner') return false;
    if (member.workspaceMemberId === operatorMemberId) return false;
    if (operatorRole === 'owner') return member.role === 'admin' || member.role === 'member' || member.role === 'guest';
    if (operatorRole === 'admin') return member.role === 'member' || member.role === 'guest';
    return false;
  }

  function requestRemove(member: TeamMember) {
    setRemoveTarget(member);
  }

  async function confirmRemove() {
    const member = removeTarget;
    if (!member || !operatorMemberId) return;
    setRemoveTarget(null);
    if (!operatorMemberId) return;
    // Optimistic removal.
    setMembers((prev) => prev.filter((m) => m.workspaceMemberId !== member.workspaceMemberId));

    try {
      const res = await fetch('/api/hdw/api/team/member/remove', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_member_id: member.workspaceMemberId,
          operator_member_id: operatorMemberId,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.code !== 0) {
        // Re-add on failure.
        setMembers((prev) => [...prev, member].sort((a, b) => a.displayName.localeCompare(b.displayName)));
        notifyToast({ message: userFacingError(body?.error ?? body?.msg, t, 'feedback.deleteFailed'), tone: 'error' });
      } else {
        notifyToast({ message: t('feedback.memberRemoved'), tone: 'success' });
      }
    } catch (err: any) {
      setMembers((prev) => [...prev, member].sort((a, b) => a.displayName.localeCompare(b.displayName)));
      notifyToast({ message: userFacingError(err, t, 'feedback.deleteFailed'), tone: 'error' });
    }
  }

  async function handleRoleChange(member: TeamMember, newRole: MemberRole) {
    if (!operatorMemberId || newRole === member.role) return;
    const prevRole = member.role;
    // Optimistic update.
    setMembers((prev) => prev.map((m) =>
      m.workspaceMemberId === member.workspaceMemberId ? { ...m, role: newRole } : m,
    ));

    try {
      const res = await fetch('/api/hdw/api/team/member/role', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_member_id: member.workspaceMemberId,
          role: newRole,
          operator_member_id: operatorMemberId,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.code !== 0) {
        // Revert on failure.
        setMembers((prev) => prev.map((m) =>
          m.workspaceMemberId === member.workspaceMemberId ? { ...m, role: prevRole } : m,
        ));
        notifyToast({ message: userFacingError(body?.error ?? body?.msg, t, 'feedback.saveFailed'), tone: 'error' });
      } else {
        notifyToast({ message: t('feedback.roleUpdated'), tone: 'success' });
      }
    } catch (err: any) {
      setMembers((prev) => prev.map((m) =>
        m.workspaceMemberId === member.workspaceMemberId ? { ...m, role: prevRole } : m,
      ));
      notifyToast({ message: userFacingError(err, t, 'feedback.saveFailed'), tone: 'error' });
    }
  }

  return (
    <div className={styles.membersWrap}>
      <div className={styles.tableScroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>{t('teamSpace.colMember')}</th>
              <th>{t('teamSpace.colJoined')}</th>
              <th>{t('teamSpace.colRole')}</th>
              {(operatorRole === 'owner' || operatorRole === 'admin') ? <th>{t('teamSpace.colActions')}</th> : null}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={4}>
                  <CenteredLoader label={t('teamSpace.loading')} />
                </td>
              </tr>
            ) : members.length === 0 ? (
              <tr><td colSpan={4}>{t('teamSpace.noMembers')}</td></tr>
            ) : members.map((m) => {
              const initial = m.displayName.charAt(0).toUpperCase();
              const avatarUrl = m.avatarUrl
                ?? resolveMember(m.workspaceMemberId)?.avatarUrl
                ?? null;
              const roleClass = styles[`role_${m.role}`] ?? '';
              const changeable = canChangeRole(m);
              const removable = canRemoveMember(m);
              return (
                <tr key={m.workspaceMemberId}>
                  <td>
                    <div className={styles.memberCell}>
                      <span
                        className={styles.avatar}
                        style={{ background: avatarColorForDisplayName(m.displayName) }}
                        aria-hidden
                      >
                        {initial}
                        {avatarUrl ? (
                          <img
                            src={avatarUrl}
                            alt=""
                            onError={(event) => {
                              event.currentTarget.hidden = true;
                            }}
                            onLoad={(event) => {
                              event.currentTarget.hidden = false;
                            }}
                          />
                        ) : null}
                      </span>
                      <div className={styles.memberInfo}>
                        <span className={styles.memberName}>{m.displayName}</span>
                        <span className={styles.memberEmail}>{m.email}</span>
                      </div>
                    </div>
                  </td>
                  <td className={styles.lastActiveCell}>
                    {formatJoinedDate(m.joinedAt)}
                  </td>
                  <td>
                    {changeable ? (
                      <select
                        className={`${styles.roleSelect} ${roleClass}`.trim()}
                        value={m.role}
                        onChange={(e) => handleRoleChange(m, e.target.value as MemberRole)}
                      >
                        <option value="admin">{t('teamSpace.roleAdmin')}</option>
                        <option value="member">{t('teamSpace.roleMember')}</option>
                        <option value="guest">{t('teamSpace.roleGuest')}</option>
                      </select>
                    ) : (
                      <span className={`${styles.roleTag} ${roleClass}`.trim()}>
                        {t(ROLE_KEY[m.role])}
                      </span>
                    )}
                  </td>
                  {(operatorRole === 'owner' || operatorRole === 'admin') ? (
                    <td className={styles.actionsCell}>
                     {removable ? (
                       <button
                         type="button"
                         className={styles.removeBtn}
                         onClick={() => requestRemove(m)}
                       >
                         {t('teamSpace.removeMember')}
                       </button>
                     ) : null}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {removeTarget ? (
        <div className={styles.confirmOverlay}>
          <div className={styles.confirmDialog} onClick={(e) => e.stopPropagation()}>
            <button type="button" className={styles.confirmClose} onClick={() => setRemoveTarget(null)} aria-label={t('common.close')}>
              <Icon name="close" size={14} />
            </button>
            <h3 className={styles.confirmTitle}>{t('teamSpace.removeConfirmTitle')}</h3>
            <p className={styles.confirmMsg}>{t('teamSpace.removeConfirmMsg')}</p>
            <div className={styles.confirmActions}>
              <button type="button" className={styles.confirmCancel} onClick={() => setRemoveTarget(null)}>
                {t('teamSpace.removeCancelBtn')}
              </button>
              <button type="button" className={`${styles.confirmOk} ${styles.confirmDanger}`} onClick={confirmRemove}>
                {t('teamSpace.removeConfirmBtn')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Folder view — /team/:teamId/folder/:folderId
// ---------------------------------------------------------------------------

interface FolderViewProps {
  onCreateTask?: (
    workspaceId: string,
    folderId: string | null,
    folderPath?: string,
    workspaceName?: string,
  ) => void;
  teamId?: string;
  folderId?: string;
  designSystems?: DesignSystemSummary[];
  onOpenProject?: (
    id: string,
    fileName?: string,
    projectTitleHint?: ProjectTitleHint,
  ) => Promise<boolean> | boolean | void;
  onDeleteProject?: (id: string, source?: ProjectMutationSource) => Promise<boolean | void> | boolean | void;
  onRenameProject?: (id: string, name: string, source?: ProjectMutationSource) => Promise<Project | null | void> | void;
  onDuplicateProject?: (id: string) => Promise<void> | void;
  onCopyProject?: (
    id: string,
    options?: { sourceWorkspaceId?: string; targetWorkspaceId?: string; targetFolderId?: string | null },
  ) => Promise<void> | void;
}

export function FolderView({ teamId, folderId, onCreateTask, designSystems = [], onOpenProject, onDeleteProject, onRenameProject, onDuplicateProject, onCopyProject }: FolderViewProps) {
  const t = useT();
  const [breadcrumb, setBreadcrumb] = useState<BreadcrumbItem[]>([]);
  const [teamName, setTeamName] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(folderId));
  const [operator, setOperator] = useState<OperatorInfo | null>(null);
  const [teamWorkspaceContext, setTeamWorkspaceContext] = useState<WorkspaceCollabContext | null>(null);
 const [showCreateFolder, setShowCreateFolder] = useState(false);

 // Bump when a folder rename event arrives so the breadcrumb refetches
 // without a route change.
 const [breadcrumbVersion, setBreadcrumbVersion] = useState(0);

 // Build breadcrumb path by walking up the folder_pid chain.
 useEffect(() => {
   if (!folderId || !teamId) { setBreadcrumb([]); setLoading(false); return; }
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
       // Leave empty breadcrumb.
     } finally {
       if (!cancelled) setLoading(false);
     }
   })();
   return () => { cancelled = true; };
 }, [folderId, teamId, breadcrumbVersion]);

 // Refresh breadcrumb when a folder is renamed from the left nav rail.
 useEffect(() => {
   if (!teamId) return;
   function onFoldersUpdated(e: Event) {
     const detail = (e as CustomEvent).detail;
     if (detail?.teamId === teamId) {
       setBreadcrumbVersion((v) => v + 1);
     }
   }
   window.addEventListener('hdw:folders-updated', onFoldersUpdated);
   return () => window.removeEventListener('hdw:folders-updated', onFoldersUpdated);
 }, [teamId]);

 // Resolve the team name from the workspace directory.
 useEffect(() => {
    if (!teamId) { setTeamName(null); return; }
    let cancelled = false;
    void (async () => {
      try {
        const body = await readWorkspaceDirectoryForCurrentGeneration();
        if (cancelled) return;
        const match = body.items?.find((item) => item.workspaceId === teamId);
        setTeamName(match?.workspaceName ?? null);
        setTeamWorkspaceContext(match ? workspaceContextFromDirectoryItem(match) : null);
      } catch {
        // ignore
     }
   })();
   return () => { cancelled = true; };
 }, [teamId]);

 // Update the team name in the breadcrumb without a refetch when a team
 // is renamed from the left nav rail.
 useEffect(() => {
   if (!teamId) return;
   function onTeamRenamed(e: Event) {
     const detail = (e as CustomEvent<{
       teamId?: unknown;
       newName?: unknown;
       workspaceKind?: unknown;
     }>).detail;
     const newName = typeof detail?.newName === 'string' ? detail.newName.trim() : '';
     const workspaceKind =
       detail?.workspaceKind === 'irdms' || detail?.workspaceKind === 'normal'
         ? detail.workspaceKind
         : undefined;
     if (detail?.teamId !== teamId || (!newName && !workspaceKind)) return;
     if (newName) setTeamName(newName);
     if (workspaceKind) {
       setTeamWorkspaceContext((current) => (
         current ? { ...current, workspaceKind } : current
       ));
     }
   }
   window.addEventListener('hdw:team-renamed', onTeamRenamed);
   return () => window.removeEventListener('hdw:team-renamed', onTeamRenamed);
 }, [teamId]);

 // Fetch the current user's operator info (same as TeamSpaceView).
 useEffect(() => {
   if (!teamId) { setOperator(null); return; }
    let cancelled = false;
    void (async () => {
      const username = getStoredUsername();
      if (!username) { if (!cancelled) setOperator(null); return; }
      try {
        const memberId = await getTeamMemberId(teamId, username);
        const res = await fetch(
          `/api/hdw/api/team/${teamId}/member/${memberId}`,
          { cache: 'no-store' },
        );
        if (!res.ok) { if (!cancelled) setOperator(null); return; }
        const body = await res.json();
        if (cancelled) return;
        if (body?.code === 0 && body?.data) {
          setOperator({
            memberId: body.data.workspace_member_id,
            role: body.data.role as MemberRole,
          });
        } else {
          setOperator(null);
        }
      } catch {
        if (!cancelled) setOperator(null);
      }
    })();
    return () => { cancelled = true; };
  }, [teamId]);

 const currentFolderName = breadcrumb.length > 0 ? (breadcrumb[breadcrumb.length - 1]?.folderName ?? '').trim() : '';
 const title = currentFolderName || t('teamSpace.folderSubtitle');
  const operatorRole = operator?.role ?? null;
  const canCreateProjects =
    operatorRole === 'owner' || operatorRole === 'admin' || operatorRole === 'member';

 if (loading) {
    return (
      <section className={styles.view}>
        <CenteredLoader label={t('teamSpace.loading')} />
      </section>
    );
  }

  return (
    <section className={styles.view} aria-labelledby="folder-view-title">
      <ModuleBreadcrumb items={[
        { key: 'root', label: teamName?.trim() || t('teamSpace.defaultTitle'), onNavigate: () => navigate({ kind: 'home', view: 'team-space', teamId: teamId! }) },
        ...breadcrumb.slice(0, -1).map((item) => ({
          key: item.folderId,
          label: item.folderName,
          onNavigate: () => navigate({ kind: 'home', view: 'team-folder', teamId: teamId!, folderId: item.folderId }),
        })),
      ]} />
      <header className={`${styles.header} ${styles.secondaryHeader}`}>
        <div className={styles.titleBlock}>
          <h1 id="folder-view-title" className={styles.title} title={title}>{title}</h1>
      </div>
    <div className={styles.headerActions}>
       {teamId ? <button type="button" className={styles.outlineBtn} onClick={() => navigate({ kind: 'home', view: 'team-space', teamId, tab: 'deliverables' })}>
         <Icon name="layers-filled" size={16} aria-hidden />
         <span>{t('workspaceOverview.title')}</span>
       </button> : null}
       {canCreateProjects ? (
          <button
            type="button"
            className={styles.solidBtn}
            onClick={() => {
              if (teamId && folderId) {
                onCreateTask?.(
                  teamId,
                  folderId,
                  breadcrumb
                    .map((item) => item.folderName.trim())
                    .filter(Boolean)
                    .join(' / '),
                  teamName?.trim() || undefined,
                );
              }
            }}
          >
            <Icon name="plus" size={16} aria-hidden />
            <span>{t('entry.navNewProject')}</span>
          </button>
        ) : null}
        {canCreateProjects ? (
          <button
            type="button"
            className={styles.outlineBtn}
            onClick={() => setShowCreateFolder(true)}
          >
            <Icon name="folder" size={16} aria-hidden />
            <span>{t('teamSpace.newSubFolder')}</span>
          </button>
        ) : null}

      </div>
     </header>


      <div className={styles.content} role="tabpanel">
        <FoldersPanel
          teamId={teamId}
          folderId={folderId}
          workspaceName={teamName?.trim() || t('teamSpace.defaultTitle')}
          ancestorFolderNames={breadcrumb.map((item) => item.folderName)}
          workspaceContext={teamWorkspaceContext}
          operator={operator}
          showCreateFolder={showCreateFolder}
          onShowCreateFolderChange={setShowCreateFolder}
          designSystems={designSystems}
          onOpenProject={onOpenProject}
          onDeleteProject={onDeleteProject}
         onRenameProject={onRenameProject}
         onDuplicateProject={onDuplicateProject}
         onCopyProject={onCopyProject}
       />
     </div>
   </section>
 );
}

function FoldersPanel({
  teamId,
  folderId,
  workspaceName,
  ancestorFolderNames,
  workspaceContext,
  operator,
  showCreateFolder,
  onShowCreateFolderChange,
  designSystems = [],
  onOpenProject,
  onDeleteProject,
 onRenameProject,
 onDuplicateProject,
 onCopyProject,
}: {
  teamId?: string;
  folderId?: string;
  workspaceName: string;
  ancestorFolderNames: string[];
  workspaceContext: WorkspaceCollabContext | null;
 operator: OperatorInfo | null;
 showCreateFolder: boolean;
 onShowCreateFolderChange: (v: boolean) => void;
 designSystems?: DesignSystemSummary[];
 onOpenProject?: (
   id: string,
   fileName?: string,
   projectTitleHint?: ProjectTitleHint,
 ) => Promise<boolean> | boolean | void;
 onDeleteProject?: (id: string, source?: ProjectMutationSource) => Promise<boolean | void> | boolean | void;
  onRenameProject?: (id: string, name: string, source?: ProjectMutationSource) => Promise<Project | null | void> | void;
  onDuplicateProject?: (id: string) => Promise<void> | void;
  onCopyProject?: (
    id: string,
    options?: { sourceWorkspaceId?: string; targetWorkspaceId?: string; targetFolderId?: string | null },
  ) => Promise<void> | void;
}) {
  const t = useT();
  // Folder preview thumbnails pick up the edited project's regenerated cover
  // without reloading the team folder/project lists.
  useProjectCoverRefresh();
  const [folders, setFolders] = useState<TeamFolderItem[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<TeamFolderItem | null>(null);
  const removeImpact = useTeamFolderDeleteImpact(teamId, removeTarget?.folderId ?? null);

  const [removing, setRemoving] = useState(false);
  const [folderSelectionMode, setFolderSelectionMode] = useState(false);
  const [selectedFolderIds, setSelectedFolderIds] = useState<Set<string>>(() => new Set());
  const bulkDeleteImpact = useTeamFolderBulkDeleteImpact(teamId, selectedFolderIds);
  const [bulkbarEl, setBulkbarEl] = useState<HTMLDivElement | null>(null);
  const {
    activeFolderId: projectDropFolderId,
    feedback: projectDropFeedback,
    getFolderDropProps,
  } = useProjectFolderDrop({ workspaceId: teamId, workspaceContext, visibility: 'team' });

  useEffect(() => {
    setSelectedFolderIds((current) => {
      const available = new Set(folders.map((folder) => folder.folderId));
      const next = new Set([...current].filter((id) => available.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [folders]);

  const [controlsEl, setControlsEl] = useState<HTMLDivElement | null>(null);

  const operatorMemberId = operator?.memberId ?? null;
  const operatorRole = operator?.role ?? null;
 const canManage = operatorRole === 'owner' || operatorRole === 'admin';
 const canShare = operatorRole !== null && operatorRole !== 'guest';

  const [renameFolderTarget, setRenameFolderTarget] = useState<TeamFolderItem | null>(null);
  const [renameFolderInput, setRenameFolderInput] = useState('');
  const [renamingFolder, setRenamingFolder] = useState(false);
  const renameFolderTitleId = useId();
  const [shareFolderTarget, setShareFolderTarget] = useState<TeamFolderItem | null>(null);
  const [moveFolderTarget, setMoveFolderTarget] = useState<TeamFolderItem | null>(null);
  const [movingFolder, setMovingFolder] = useState(false);

// Fetch subfolders whose folder_pid equals the current folderId.
 useEffect(() => {
   if (!teamId || !folderId) { setFolders([]); return; }
   let cancelled = false;
   const loadFolders = async () => {
     setLoading(true);
     try {
       const res = await fetch(
         `/api/hdw/api/folder/list?workspace_id=${encodeURIComponent(teamId)}&folder_pid=${encodeURIComponent(folderId)}`,
         { cache: 'no-store' },
       );
       if (!res.ok) { if (!cancelled) setFolders([]); return; }
       const body = await res.json();
       if (cancelled) return;
       const list: any[] = body?.data?.folders ?? [];
        // Compute project counts per folder from the team-projects list
        // (folder_id is now on team_projects, so one fetch covers all folders).
        const teamProjects = await fetchTeamProjects(teamId);
       if (cancelled) return;
        const counts: Record<string, number> = {};
        for (const tp of teamProjects) {
          const fid = tp.folderId ?? null;
          if (fid) counts[fid] = (counts[fid] ?? 0) + 1;
        }
       setFolders(list.map((f) => ({
         folderId: f.folder_id || f.id || '',
         folderName: f.folder_name || f.name || '',
         ownerMemberId: f.owner_member_id ?? null,
         projectCount: counts[f.folder_id || f.id || ''] ?? (Number(f.project_count) || 0),
          subfolderCount: Number(f.subfolder_count) || 0,
          subfolderPreview: Array.isArray(f.subfolder_preview)
            ? f.subfolder_preview.map((p: any) =>
                typeof p === 'string'
                  ? { name: p, kind: 'folder' as const }
                  : { name: p.name || '', kind: (p.kind === 'project' ? 'project' : 'folder') as 'folder' | 'project', projectId: p.projectId || null, coverDigest: p.coverDigest || null })
            : [],
          createdAt: f.created_at || '',
        })));
      } catch {
        if (!cancelled) setFolders([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void loadFolders();
   function onFoldersUpdated(e: Event) {
     const detail = (e as CustomEvent).detail;
     if (detail?.folderId != null && detail?.folderId !== folderId) return;
    void loadFolders();
   }
   window.addEventListener('hdw:subfolders-updated', onFoldersUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener('hdw:subfolders-updated', onFoldersUpdated);
    };
  }, [teamId, folderId]);

  // Fetch projects directly inside this folder (folderId matches) from
  // the team-projects catalog. Refreshes alongside subfolders on the
  // `hdw:subfolders-updated` event.
  useEffect(() => {
    if (!teamId || !folderId) { setProjects([]); return; }
    let cancelled = false;
    const loadProjects = async () => {
      setProjectsLoading(true);
      try {
        const folderProjects = await fetchTeamProjects(teamId, folderId);
        const projects = folderProjects.map((tp) => teamProjectToProject(tp, teamId));
        if (cancelled) return;
        setProjects(projects);
      } catch {
        if (!cancelled) setProjects([]);
      } finally {
        if (!cancelled) setProjectsLoading(false);
      }
    };
    void loadProjects();
    function onFoldersUpdated(e: Event) {
      const detail = (e as CustomEvent).detail;
      if (detail?.teamId && detail.teamId !== teamId) return;
      if (detail?.folderId != null && detail.folderId !== folderId) return;
      void loadProjects();
    }
    window.addEventListener('hdw:subfolders-updated', onFoldersUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener('hdw:subfolders-updated', onFoldersUpdated);
    };
  }, [teamId, folderId]);

  async function handleCreateFolder() {
    const name = newFolderName.trim();
    if (!name) { setCreateError(t('teamSpace.folderNameRequired')); return; }
    if (!teamId || !folderId || !operatorMemberId) return;
    if (creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch(`/api/hdw/api/folder/add`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: teamId,
          folder_pid: folderId,
          folder_name: name,
          operator_member_id: operatorMemberId,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.code !== 0) {
        notifyToast({ message: userFacingError(body?.error ?? body?.msg, t, 'feedback.saveFailed'), tone: 'error' });
        return;
      }
      notifyToast({ message: t('feedback.created'), tone: 'success' });
      setNewFolderName('');
      onShowCreateFolderChange(false);
      window.dispatchEvent(new CustomEvent('hdw:subfolders-updated', { detail: { teamId, folderId } }));
    } catch (err: any) {
      notifyToast({ message: userFacingError(err, t, 'feedback.saveFailed'), tone: 'error' });
    } finally {
      setCreating(false);
    }
  }

  async function confirmRemoveFolder() {
    const folder = removeTarget;
    if (!folder || !teamId || !operatorMemberId || !removeImpact || removeImpact === 'error') return;
    if (removing) return;
    setRemoving(true);

    try {
      const res = await fetch(teamFolderDeleteUrl(folder.folderId, operatorMemberId, removeImpact), { method: 'DELETE' });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.code !== 0) {
        notifyToast({ message: body?.error === 'FOLDER_CONTENT_CHANGED'
          ? '文件夹内容已变化，请重新打开删除确认。'
          : userFacingError(body?.error, t, 'feedback.deleteFailed'), tone: 'error' });
        return;
      }
      setFolders((prev) => prev.filter((f) => f.folderId !== folder.folderId));
      notifyToast({ message: t('feedback.deleted'), tone: 'success' });
      setRemoveTarget(null);
      window.dispatchEvent(new CustomEvent('hdw:subfolders-updated', { detail: { teamId, folderId } }));
    } catch {
      notifyToast({ message: t('feedback.deleteFailed'), tone: 'error' });
    } finally {
      setRemoving(false);
    }
  }

  async function deleteSelectedFolders(): Promise<number> {
    if (!teamId || !folderId || !operatorMemberId || !selectedFolderIds.size || !bulkDeleteImpact || bulkDeleteImpact === 'error') return 0;
    const deletedIds = await deleteSelectedTeamFolders({
      memberId: operatorMemberId, folders, selectedIds: selectedFolderIds, impact: bulkDeleteImpact,
    });
    if (deletedIds.size > 0) {
      setFolders((current) => current.filter((folder) => !deletedIds.has(folder.folderId)));
      window.dispatchEvent(new CustomEvent('hdw:subfolders-updated', { detail: { teamId, folderId } }));
    }
    return deletedIds.size;
  }

 function handleFolderClick(folder: TeamFolderItem) {
   navigate({
     kind: 'home',
     view: 'team-folder',
     teamId: teamId!,
     folderId: folder.folderId,
   });
 }

  function toggleFolderSelection(folderId: string) {
    setSelectedFolderIds((current) => {
      const next = new Set(current);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  }

  async function moveSelectedFolders(
    action: 'to-team' | 'to-personal',
    options?: { targetWorkspaceId?: string; targetFolderId?: string | null },
  ): Promise<number> {
    const selected = folders.filter((folder) => selectedFolderIds.has(folder.folderId));
    if (!teamId || !folderId || !operatorMemberId || selected.length === 0) return 0;
    if (action !== 'to-team') return 0;
    if (options?.targetWorkspaceId !== teamId) return 0;
    const response = await fetch('/api/hdw/api/folder/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspace_id: teamId,
        folder_ids: selected.map((folder) => folder.folderId),
        target_folder_id: options.targetFolderId ?? null,
        operator_member_id: operatorMemberId,
      }),
    });
    const body = await response.json().catch(() => null);
    const moved = response.ok && body?.code === 0
      ? selected.length
      : response.status === 404 && workspaceContext
        ? await moveTeamFolderTreesWithinWorkspace({
            workspaceId: teamId,
            workspaceContext,
            operatorMemberId,
            roots: selected,
            targetFolderId: options.targetFolderId ?? null,
          })
        : 0;
    if (moved > 0) {
      setFolders((current) => current.filter((folder) => !selectedFolderIds.has(folder.folderId)));
      window.dispatchEvent(new CustomEvent('hdw:subfolders-updated', { detail: { teamId, folderId } }));
    }
    return moved;
  }

  async function commitFolderMove(selection: TeamTreeSelection) {
    const target = moveFolderTarget;
    if (!target || !teamId || !folderId || !operatorMemberId || movingFolder) return;
    if (selection.workspaceId !== teamId) return;
    setMovingFolder(true);
    try {
      const response = await fetch('/api/hdw/api/folder/move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: teamId,
          folder_ids: [target.folderId],
          target_folder_id: selection.folderId,
          operator_member_id: operatorMemberId,
        }),
      });
      const body = await response.json().catch(() => null);
      const moved = response.ok && body?.code === 0
        ? 1
        : response.status === 404 && workspaceContext
          ? await moveTeamFolderTreesWithinWorkspace({
              workspaceId: teamId,
              workspaceContext,
              operatorMemberId,
              roots: [target],
              targetFolderId: selection.folderId,
            })
          : 0;
      if (moved > 0) {
        notifyToast({ message: t('projectDrag.movedTo', { path: [selection.workspaceName, selection.folderName].filter(Boolean).join(' / ') }), tone: 'success' });
        setFolders((current) => current.filter((folder) => folder.folderId !== target.folderId));
        setMoveFolderTarget(null);
        window.dispatchEvent(new CustomEvent('hdw:subfolders-updated', { detail: { teamId, folderId } }));
        window.dispatchEvent(new CustomEvent('hdw:folders-updated', { detail: { teamId } }));
      } else {
        notifyToast({ message: t('recentProjects.moveFailed'), tone: 'error' });
      }
    } catch (err) {
      notifyToast({ message: userFacingError(err, t, 'recentProjects.moveFailed'), tone: 'error' });
    } finally {
      setMovingFolder(false);
    }
  }

  function startFolderRename(folder: TeamFolderItem) {
    setRenameFolderInput(folder.folderName);
    setRenameFolderTarget(folder);
  }

  function cancelFolderRename() {
    setRenameFolderTarget(null);
    setRenameFolderInput('');
  }

  async function commitFolderRename() {
    if (!renameFolderTarget || !teamId || !folderId || !operatorMemberId) return;
    const trimmed = renameFolderInput.trim();
    if (!trimmed || trimmed === renameFolderTarget.folderName) {
      cancelFolderRename();
      return;
    }
    if (renamingFolder) return;
    setRenamingFolder(true);
    try {
      const res = await fetch('/api/hdw/api/folder/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          folder_id: renameFolderTarget.folderId,
          folder_name: trimmed,
          workspace_id: teamId,
          operator_member_id: operatorMemberId,
        }),
      });
      const body = await res.json().catch(() => null);
      if (res.ok && body?.code === 0) {
        notifyToast({ message: t('feedback.renamed'), tone: 'success' });
        cancelFolderRename();
        setFolders((prev) => prev.map((f) => f.folderId === renameFolderTarget.folderId ? { ...f, folderName: trimmed } : f));
        window.dispatchEvent(new CustomEvent('hdw:subfolders-updated', { detail: { teamId, folderId } }));
      } else {
        notifyToast({ message: userFacingError(body?.error ?? body?.msg, t, 'feedback.renameFailed'), tone: 'error' });
      }
    } catch {
      notifyToast({ message: t('feedback.renameFailed'), tone: 'error' });
    } finally {
      setRenamingFolder(false);
    }
  }

  return (
    <div className={styles.projectsWrap}>
      <div ref={setControlsEl} className={styles.folderControls} />
      <div ref={setBulkbarEl} className={styles.folderBulkbar} />
      {folders?.length?<div className={styles.folderList}>
        {loading ? (
          <div className={styles.folderEmpty}>
            <CenteredLoader label={t('teamSpace.loading')} />
          </div>
        ) : folders.length === 0 ? (
          null
        ) : folders.map((folder) => {
          const selected = selectedFolderIds.has(folder.folderId);
          return (
          <article
            key={folder.folderId}
            className={`${styles.folderCard}${selected ? ` ${styles.folderCardSelected}` : ''}${projectDropFolderId === folder.folderId ? ` ${styles.folderCardDropActive}` : ''}`}
            {...getFolderDropProps(
              folder.folderId,
              [workspaceName, ...ancestorFolderNames, folder.folderName].filter(Boolean).join('/'),
            )}
            role="button"
            tabIndex={0}
            aria-pressed={folderSelectionMode ? selected : undefined}
            onClick={() => folderSelectionMode ? toggleFolderSelection(folder.folderId) : handleFolderClick(folder)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return;
              e.preventDefault();
              if (folderSelectionMode) toggleFolderSelection(folder.folderId);
              else handleFolderClick(folder);
            }}
            title={folder.folderName}
          >
           {folderSelectionMode ? (
             <FolderSelectionCheck selected={selected} />
           ) : canShare ? (
             <FolderCardMenu
                onRename={canManage || (operatorMemberId != null && operatorMemberId === folder.ownerMemberId) ? () => startFolderRename(folder) : undefined}
               renameLabel={t('common.rename')}
               onMove={canManage ? () => setMoveFolderTarget(folder) : undefined}
               moveLabel={t('designFiles.move')}
               onDelete={canManage || (isTeamFolderEmpty(folder) && operatorMemberId != null && operatorMemberId === folder.ownerMemberId) ? () => setRemoveTarget(folder) : undefined}
               deleteLabel={t('teamSpace.deleteFolder')}
               onShare={() => setShareFolderTarget(folder)}
               shareLabel={t('sharedSpace.shareFolderMenuLabel')}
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
       })}
     </div>:null}
      {/* Projects directly inside this folder (folder_id = folderId).
          Rendered below the subfolder cards so the two areas stay
          visually separate, mirroring the personal-folder layout. */}
      <div className={styles.projectsSection}>
        <RecentProjectsStrip
          loading={projectsLoading}
          emptyContent={folders.length > 0 || loading ? null : undefined}
          projects={projects}
          designSystems={designSystems}
          limit={1000}
          heading={t('entry.navDrafts')}
          space="team"
          homeWorkspaceId={teamId}
          workspaceContextOverride={workspaceContext}
          onOpen={(id) => {
            const sourceProject = projects.find((project) => project.id === id);
            onOpenProject?.(
              id,
              undefined,
              sourceProject && workspaceContext
                ? projectCollectionTitleHint(sourceProject, workspaceContext)
                : undefined,
            );
          }}
          onDelete={onDeleteProject ? (id) => {
            const sourceProject = projects.find((project) => project.id === id);
            return sourceProject ? onDeleteProject(id, { project: sourceProject, workspaceContext }) : false;
          } : undefined}
          onRename={async (id, name) => {
            const sourceProject = projects.find((project) => project.id === id);
            const persisted = await onRenameProject?.(
              id,
              name,
              sourceProject
                ? { project: sourceProject, workspaceContext }
                : undefined,
            );
            if (persisted) {
              setProjects((prev) => prev.map((project) => project.id === id && project.workspaceId === sourceProject?.workspaceId
                ? { ...project, name: persisted.name, metadata: persisted.metadata, updatedAt: persisted.updatedAt }
                : project));
            }
          }}
          onDuplicate={onCopyProject && teamId
            ? (id) => onCopyProject(id, { sourceWorkspaceId: teamId, targetWorkspaceId: teamId, targetFolderId: folderId })
            : onDuplicateProject}
         hideTitle
         operator={operator}
         controlsPortalTarget={controlsEl}
         bulkbarPortalTarget={bulkbarEl}
         canManageProjectCollection={canShare}
         currentWorkspaceId={teamId}
         currentFolderId={folderId}
         selectionExtension={{
           selectedCount: selectedFolderIds.size,
            selectedLabels: folders.filter((folder) => selectedFolderIds.has(folder.folderId)).map((folder) => folder.folderName),
            blocksDelete: selectedFolderIds.size > 0 && (!bulkDeleteImpact || bulkDeleteImpact === 'error'),
            deleteConfirmDescription: bulkDeleteImpact && bulkDeleteImpact !== 'error' && selectedFolderIds.size > 0
              ? `确定删除所选 ${selectedFolderIds.size} 个文件夹吗？其下还有 ${bulkDeleteImpact.folderCount} 个子文件夹、${bulkDeleteImpact.projectCount} 个任务，全部将同步删除。`
              : undefined,
            hideDelete: folders.some((folder) => selectedFolderIds.has(folder.folderId) && !(canManage || (isTeamFolderEmpty(folder) && operatorMemberId === folder.ownerMemberId))),
            onMoveSelected: moveSelectedFolders,
           moveTreeMode: 'unified',
           restrictMoveToWorkspaceId: teamId,
           disabledMoveKeys: new Set([...selectedFolderIds].map((id) => `${teamId}:${id}`)),
           onDeleteSelected: deleteSelectedFolders,
           onModeChange: setFolderSelectionMode,
           onClear: () => setSelectedFolderIds(new Set()),
         }}
        />
     </div>
     {showCreateFolder ? (
        createPortal(
          <div className={styles.confirmOverlay}>
            <div className={styles.confirmDialog} onClick={(e) => e.stopPropagation()}>
              <button type="button" className={styles.confirmClose} onClick={() => onShowCreateFolderChange(false)} aria-label={t('common.close')}>
                <Icon name="close" size={14} />
              </button>
              <h3 className={styles.confirmTitle}>{t('teamSpace.newSubFolder')}</h3>
              <label className={styles.createLabel}>
                {t('teamSpace.newFolderNameLabel')}
                <input
                  className={styles.createInput}
                  value={newFolderName}
                  disabled={creating}
                  placeholder={t('teamSpace.newFolderNamePlaceholder')}
                  onChange={(e) => { setNewFolderName(e.target.value); setCreateError(null); }}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void handleCreateFolder(); } }}
                  autoFocus
                />
              </label>
              {createError ? <p className={styles.roleError}>{createError}</p> : null}
              <div className={styles.confirmActions}>
                <button type="button" className={styles.confirmCancel} onClick={() => onShowCreateFolderChange(false)} disabled={creating}>
                  {t('teamSpace.removeCancelBtn')}
                </button>
                <button type="button" className={styles.confirmOk} onClick={handleCreateFolder} disabled={creating}>
                  {t('teamSpace.createFolderBtn')}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )
      ) : null}
      {removeTarget ? (
        createPortal(
          <div className={styles.confirmOverlay}>
            <div className={styles.confirmDialog} onClick={(e) => e.stopPropagation()}>
              <button type="button" className={styles.confirmClose} onClick={() => setRemoveTarget(null)} aria-label={t('common.close')}>
                <Icon name="close" size={14} />
              </button>
              <h3 className={styles.confirmTitle}>{t('teamSpace.deleteFolderConfirmTitle')}</h3>
              <p className={styles.confirmMsg}>{removeImpact === null
                ? '正在检查文件夹包含的内容…'
                : removeImpact === 'error'
                  ? '无法确认文件夹内容，请重试。'
                  : removeImpact.folderCount || removeImpact.projectCount
                    ? `删除「${removeTarget.folderName}」会同步删除 ${removeImpact.folderCount} 个子文件夹和 ${removeImpact.projectCount} 个任务，可能影响其他成员，请确认。`
                    : t('teamSpace.deleteFolderConfirmMsg', { name: removeTarget.folderName })}</p>
              <div className={styles.confirmActions}>
                <button type="button" className={styles.confirmCancel} onClick={() => setRemoveTarget(null)} disabled={removing}>
                  {t('teamSpace.removeCancelBtn')}
                </button>
                <button type="button" className={`${styles.confirmOk} ${styles.confirmDanger}`} onClick={confirmRemoveFolder} disabled={removing || !removeImpact || removeImpact === 'error'}>
                  {t('teamSpace.deleteFolder')}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )
      ) : null}
      {renameFolderTarget ? (
        <Dialog
          as="form"
          className="modal-rename"
          onClose={cancelFolderRename}
          closeOnEscape
          ariaLabelledBy={renameFolderTitleId}
          onSubmit={(e) => {
            e.preventDefault();
            void commitFolderRename();
          }}
        >
          <DialogHeader>
            <DialogTitle id={renameFolderTitleId}>{t('designs.renameTitle')}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <label data-dialog-field="">
              {t('designs.renamePrompt', { name: renameFolderTarget.folderName })}
              <input
                type="text"
                value={renameFolderInput}
                autoFocus
                onChange={(e) => setRenameFolderInput(e.target.value)}
              />
            </label>
          </DialogBody>
          <DialogFooter className="row">
            <button type="button" onClick={cancelFolderRename}>
              {t('designs.renameCancel')}
            </button>
            <button
              type="submit"
              className="primary"
              disabled={
                !renameFolderInput.trim() ||
                renameFolderInput.trim() === renameFolderTarget.folderName ||
                renamingFolder
              }
            >
              {t('designs.renameSave')}
            </button>
          </DialogFooter>
        </Dialog>
      ) : null}
      {projectDropFeedback}
      {moveFolderTarget && teamId && folderId ? (
        <MoveToTeamTreeDialog
          onConfirm={(selection) => { void commitFolderMove(selection); }}
          onCancel={() => { if (!movingFolder) setMoveFolderTarget(null); }}
          busy={movingFolder}
          mode="unified"
          currentWorkspaceId={teamId}
          currentFolderId={folderId}
          restrictToWorkspaceId={teamId}
          disabledSubtreeKeys={new Set([`${teamId}:${moveFolderTarget.folderId}`])}
          disabledKeys={new Set([
            `${teamId}:${folderId}`,
            `${teamId}:${moveFolderTarget.folderId}`,
          ])}
          titleLabel={t('designFiles.move')}
          treeDescription={t('designFiles.moveLabel')}
          rootSelectedLabel={t('designFiles.moveLabel')}
        />
      ) : null}
      {shareFolderTarget && teamId ? (
        <ShareFolderDialog
          folderId={shareFolderTarget.folderId}
          workspaceId={teamId}
          homeWorkspaceId={teamId}
          folderName={shareFolderTarget.folderName}
          onClose={() => setShareFolderTarget(null)}
          onShared={() => window.dispatchEvent(new CustomEvent('hdw:folders-updated', { detail: { teamId } }))}
        />
      ) : null}
    </div>
  );
}
