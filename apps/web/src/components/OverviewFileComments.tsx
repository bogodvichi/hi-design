import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { PreviewComment, PreviewCommentStatus, PreviewCommentTarget, ProjectFile, WorkspaceCollabContext } from '@open-design/contracts';
import { projectKindFromMetadataToTracking, type TrackingProjectKind } from '@open-design/contracts/analytics';
import { CollabClient, fetchProjectCollabStatus } from '../collab/collab-client';
import { CollabProvider, useProjectCollabContext } from '../collab/collab-context';
import { workspaceIdentityCacheKey } from '../collab/workspace-identity';
import { countUnresolvedPreviewCommentThreads, targetFromSnapshot } from '../comments';
import { useT } from '../i18n';
import { useProjectFileEvents } from '../providers/project-events';
import { deletePreviewComment, fetchPreviewComments, fetchProjectFiles, patchPreviewCommentSortKey, patchPreviewCommentRecovery, patchPreviewCommentStatus, upsertPreviewComment } from '../providers/registry';
import { getProject, listConversations } from '../state/projects';
import { FileViewer } from './FileViewer';
import { FileViewerCommentButton } from './FileViewerCommentButton';
import { CenteredLoader } from './Loading';
import { sendOverviewComments } from './overview-comment-send';
import { notifyToast } from './toast-context';
import presentHeaderStyles from './FileViewerPresentHeader.module.css';
import styles from './WorkspaceOverviewPanel.module.css';

interface Props {
  taskId: string;
  path: string;
  version?: number;
  context: WorkspaceCollabContext;
  actionsTarget: HTMLElement | null;
  active: boolean;
  fullscreen?: boolean;
  onOpenTask?: () => void | boolean | Promise<void | boolean>;
  onRuntimeLoaded: (expiresAt: number) => void;
  children: ReactNode;
}

interface CommentSource {
  conversationId: string;
  file: ProjectFile;
  projectKind: TrackingProjectKind;
  isOwner: boolean;
}

export function OverviewFileComments({ taskId, path, version, context, actionsTarget, active, fullscreen = false, onOpenTask, onRuntimeLoaded, children }: Props) {
  const t = useT();
  const [requested, setRequested] = useState(false);
  const [source, setSource] = useState<CommentSource | null>();
  const [commentRoute, setCommentRoute] = useState<string>();
  const [writer, setWriter] = useState(false);
  const [comments, setComments] = useState<PreviewComment[]>([]);
  const readGeneration = useRef(0);
  const collab = useProjectCollabContext();
  const contextKey = workspaceIdentityCacheKey(context);

  // Prepare the task viewer before showing the preview so the comment button
  // can toggle the bridge on the same document.
  useEffect(() => {
    if (!active || source || (source === null && !requested)) return;
    const controller = new AbortController();
    const options = { workspaceContext: context, signal: controller.signal };
    const readSource = async (fresh = false) => {
      const [files, conversations, project] = await Promise.all([
        fetchProjectFiles(taskId, { ...options, fresh }),
        listConversations(taskId, options),
        getProject(taskId, context),
      ]);
      const file = files.find(candidate => candidate.name === path && candidate.type !== 'dir');
      const conversation = conversations[0];
      return file && conversation && project ? {
        file,
        conversationId: conversation.id,
        projectKind: projectKindFromMetadataToTracking(project.metadata) ?? 'prototype',
        isOwner: project.createdByWorkspaceMemberId === context.workspaceMemberId,
      } : null;
    };
    void (async () => {
      let result = await readSource();
      if (!result && requested && !controller.signal.aborted) {
        await new CollabClient({ projectId: taskId, member: null, workspaceContext: context }).pull();
        if (!controller.signal.aborted) result = await readSource(true);
      }
      if (controller.signal.aborted) return;
      if (!result && requested) throw new Error('Comment source unavailable');
      setSource(result);
    })().catch(() => {
      if (controller.signal.aborted) return;
      setSource(null);
      setRequested(false);
      if (requested) notifyToast({ message: t('fileViewer.previewUnavailable'), tone: 'error' });
    });
    return () => controller.abort();
    // Scope by the wire identity so an equivalent workspace object keeps the load alive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, requested, source, taskId, path, contextKey, t]);

  const conversationId = source?.conversationId ?? commentRoute;
  const refresh = useCallback(async () => {
    const generation = ++readGeneration.current;
    if (!conversationId) {
      // Keep the badge available even when the task files need materialization.
      const conversations = await listConversations(taskId, { workspaceContext: context });
      if (generation === readGeneration.current && conversations[0]) {
        setCommentRoute(conversations[0].id);
      }
      return;
    }
    const list = await fetchPreviewComments(taskId, conversationId, context, { throwOnError: true }).catch(() => null);
    if (list && generation === readGeneration.current) setComments(list);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId, conversationId, contextKey]);

  useProjectFileEvents(taskId, active && Boolean(conversationId), event => {
    if (event.type === 'comment-changed') void refresh();
  }, { onReady: refresh }, context);
  useEffect(() => {
    if (!active) return;
    void refresh();
    window.addEventListener('focus', refresh);
    const timer = window.setInterval(refresh, 15_000);
    return () => {
      readGeneration.current += 1;
      window.removeEventListener('focus', refresh);
      window.clearInterval(timer);
    };
  }, [active, refresh]);

  useEffect(() => {
    setWriter(false);
    if (!source || !fullscreen || !active || !context.permissions.canWriteSyncedFiles) return;
    let cancelled = false;
    const refreshWriter = async () => {
      const status = await fetchProjectCollabStatus(taskId, { workspaceContext: context }).catch(() => null);
      if (cancelled) return;
      const owner = status?.ownerMemberId;
      setWriter(Boolean(status && !status.awaitingFirstMaterialization && (
        status.syncState === 'local_only' && owner == null || owner === context.workspaceMemberId
      )));
    };
    void refreshWriter();
    window.addEventListener('focus', refreshWriter);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', refreshWriter);
    };
    // Context fields are part of its stable request identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, fullscreen, active, taskId, contextKey]);

  const save = async (target: PreviewCommentTarget, note: string, _attach: boolean, id?: string, parentId?: string) => {
    if (!conversationId || target.filePath !== path) return null;
    const saved = await upsertPreviewComment(taskId, conversationId, { target, note, id, parentId }, context);
    if (saved) {
      await refresh();
    } else {
      notifyToast({ message: t('project.previewCommentSaveFailed'), tone: 'error' });
    }
    return saved;
  };

  const count = countUnresolvedPreviewCommentThreads(comments, path);
  const preparing = source === undefined;
  if (!source || !conversationId) return <>
    {preparing ? <div className={styles.previewLoading} role="status" aria-busy="true" aria-label={t('fileViewer.loading')}><CenteredLoader label={t('fileViewer.loading')} /></div> : children}
    {active && actionsTarget && createPortal(<FileViewerCommentButton
      className={actionsTarget.closest('[data-preview-header]')
        ? `${presentHeaderStyles.icon} od-tooltip`
        : 'viewer-action viewer-comment-toggle od-tooltip'}
      count={count}
      aria-label={t('fileViewer.openComments')}
      aria-busy={requested || preparing || undefined} disabled={requested || preparing}
      onClick={() => setRequested(true)}
    />, actionsTarget)}
  </>;

  return <div className={styles.commentViewer}>
    <CollabProvider value={{
      ...collab,
      workspaceContext: context,
      workspaceContextLoading: false,
      projectResourceAuthority: 'workspace',
      enabled: true,
      isOwner: source.isOwner,
      publishedVersion: version ?? null,
    }}>
      <FileViewer projectId={taskId} projectKind={source.projectKind} file={source.file}
        isDeck={source.projectKind === 'slide_deck'} viewerOnly workspaceActive={active}
        overviewComments={{ actionsTarget, publishedVersion: version, fullscreen, openOnEntry: requested, onRuntimeLoaded }}
        onSendBoardCommentAttachments={fullscreen && writer && onOpenTask
          ? async attachments => {
              if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
              const result = await sendOverviewComments(taskId, conversationId, context, attachments, onOpenTask);
              if (result.status === 'rejected') notifyToast({ message: t('project.previewCommentSaveFailed'), tone: 'error' });
              return result;
            }
          : undefined}
        previewComments={comments} onSavePreviewComment={save}
        onRecoverPreviewComment={async (id, recovery) => {
          if (!conversationId) return false;
          const saved = await patchPreviewCommentRecovery(taskId, conversationId, id, recovery, context);
          if (saved) void refresh();
          return Boolean(saved);
        }}
        onReplyPreviewComment={(comment, note) => save({
          ...targetFromSnapshot(comment), anchoredVersion: comment.anchoredVersion,
        }, note, false, undefined, comment.id)}
        onRemovePreviewComment={async id => {
          const removed = await deletePreviewComment(taskId, conversationId, id, context);
          if (removed) {
            await refresh();
          } else {
            notifyToast({ message: t('project.previewCommentSaveFailed'), tone: 'error' });
          }
          return removed;
        }}
        onChangeCommentStatus={async (id: string, status: PreviewCommentStatus) => {
          if (!await patchPreviewCommentStatus(taskId, conversationId, id, status, context)) {
            notifyToast({ message: t('project.previewCommentSaveFailed'), tone: 'error' });
          }
          await refresh();
        }}
        onReorderPreviewComment={async (id, sortKey) => {
          if (!await patchPreviewCommentSortKey(taskId, conversationId, id, sortKey, context)) {
            notifyToast({ message: t('project.previewCommentReorderFailed'), tone: 'error' });
          }
          await refresh();
        }}
      />
    </CollabProvider>
  </div>;
}
