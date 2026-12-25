import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChatCommentAttachment, ChatRequest, PreviewCommentStatus, PreviewCommentTarget, WorkspaceCollabContext } from '@open-design/contracts';
import { CollabProvider } from '../collab/collab-context';
import { useProjectCollab } from '../collab/useProjectCollab';
import { resolveBoundProjectWorkspaceContext } from '../collab/useWorkspaceContext';
import { targetFromSnapshot } from '../comments';
import { useT } from '../i18n';
import { copyToClipboard } from '../lib/copy-to-clipboard';
import { artifactPreviewNewTabMode, artifactPreviewOpenModeParam } from '../runtime/artifact-preview-link';
import { useProjectFileEvents } from '../providers/project-events';
import {
  deletePreviewComment,
  fetchPreviewComments,
  fetchProjectFiles,
  fetchProjectHtmlPreviewStatus,
  liveArtifactPreviewUrl,
  patchPreviewCommentSortKey,
  patchPreviewCommentStatus,
  upsertPreviewComment,
} from '../providers/registry';
import { listConversations, workspaceProjectHeaders } from '../state/projects';
import type { PreviewComment, ProjectFile } from '../types';
import { FileViewer, type PreviewCommentActivationRequest } from './FileViewer';
import { PreviewFullscreenButton, PreviewHeader, PreviewHeaderButton } from './PreviewHeader';
import { PreviewPageSidebar } from './PreviewPageSidebar';
import styles from './ArtifactBrowserPreview.module.css';
import { isProjectHtmlFile } from './project-file-html';

interface PreviewResources {
  context: WorkspaceCollabContext | null;
  conversationId: string | null;
  files: ProjectFile[];
}

export default function ArtifactBrowserPreview() {
  const t = useT();
  const [search, setSearch] = useState(() => window.location.search);
  const params = new URLSearchParams(search);
  const taskId = params.get('task');
  const fileName = params.get('file');
  const liveId = params.get('live');
  const workspaceId = params.get('workspace');
  const requestedConversation = params.get('conversation');
  const title = params.get('title')?.trim() || fileName || t('fileViewer.preview');
  const slide = Number(params.get('slide'));
  const initialSlide = Number.isSafeInteger(slide) && slide > 0 ? slide - 1 : null;
  const [resources, setResources] = useState<PreviewResources | null | undefined>(undefined);
  const [moduleHtml, setModuleHtml] = useState<Record<string, boolean>>({});
  const [activation, setActivation] = useState<PreviewCommentActivationRequest | null>(null);
  const [shareFeedback, setShareFeedback] = useState<'copied' | 'failed' | null>(null);
  const [commentActionsTarget, setCommentActionsTarget] = useState<HTMLSpanElement | null>(null);
  const [pageMenuOpen, setPageMenuOpen] = useState(false);
  const activationNonce = useRef(0);
  const liveFrameRef = useRef<HTMLIFrameElement>(null);
  const [liveNavigationExpanded, setLiveNavigationExpanded] = useState<boolean | null>(null);

  useEffect(() => {
    if (!liveId) return;
    setLiveNavigationExpanded(null);
    const onMessage = (event: MessageEvent) => {
      if (!liveFrameRef.current?.contentWindow || event.source !== liveFrameRef.current.contentWindow) return;
      const data = event.data;
      if (data?.type === 'od:preview-navigation-state' && typeof data.expanded === 'boolean') {
        setLiveNavigationExpanded(data.available === false ? null : data.expanded);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [liveId]);

  useEffect(() => {
    const pop = () => setSearch(window.location.search);
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);

  useEffect(() => {
    document.title = title;
  }, [title]);

  useEffect(() => {
    if (!shareFeedback) return;
    const timeout = window.setTimeout(() => setShareFeedback(null), 2500);
    return () => window.clearTimeout(timeout);
  }, [shareFeedback]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setResources(undefined);
    setModuleHtml({});
    void (async () => {
      if (!taskId) return null;
      const context = workspaceId ? await resolveBoundProjectWorkspaceContext(workspaceId) : null;
      if (signal.aborted || (workspaceId && !context)) return null;
      if (liveId) return { context, conversationId: null, files: [] };
      const [files, conversations] = await Promise.all([
        fetchProjectFiles(taskId, { signal, ...(context ? { workspaceContext: context } : {}) }),
        requestedConversation ? null : listConversations(taskId, { workspaceContext: context }),
      ]);
      if (!files) return null;
      void fetchProjectHtmlPreviewStatus(taskId, files.filter(isProjectHtmlFile).map(file => file.name), {
        signal,
        ...(context ? { workspaceContext: context } : {}),
      }).then(status => {
        if (!signal.aborted) setModuleHtml(status.moduleHtml);
      });
      return {
        context,
        conversationId: requestedConversation ?? (conversations?.length === 1 ? conversations[0]?.id ?? null : null),
        files,
      };
    })().then(result => {
      if (!signal.aborted) setResources(result);
    }).catch(() => {
      if (!signal.aborted) setResources(null);
    });
    return () => controller.abort();
  }, [taskId, workspaceId, requestedConversation, liveId]);

  const visibleFiles = resources?.files.filter(file => (
    !isProjectHtmlFile(file) || moduleHtml[file.name] !== true
  ));
  const file = visibleFiles?.find(candidate => candidate.name === fileName && candidate.type !== 'dir');
  const pageFiles = visibleFiles?.filter(entry => entry.type !== 'dir' && isProjectHtmlFile(entry)
    && !entry.name.startsWith('.live-artifacts/')) ?? [];
  const showPageMenu = Boolean(file && pageFiles.length > 1 && pageFiles.some(page => page.name === file.name));
  const navigationExpanded = liveId ? liveNavigationExpanded : pageMenuOpen;
  function openFile(name: string, commentId?: string) {
    if (commentId) setActivation({ commentId, nonce: ++activationNonce.current });
    if (name === fileName) return;
    const url = new URL(window.location.href);
    url.searchParams.set('file', name);
    url.searchParams.delete('slide');
    url.hash = '';
    window.history.pushState(null, '', url);
    setSearch(url.search);
  }

  const showShareDialog = Boolean(file && params.get(artifactPreviewOpenModeParam) === artifactPreviewNewTabMode);
  const canCopyShareLink = !showShareDialog && Boolean(taskId && resources && (file || liveId));

  return (
    <main className={styles.preview}>
      <PreviewHeader title={title} navigation={(showPageMenu || (liveId && liveNavigationExpanded !== null)) && (
        <PreviewHeaderButton icon={navigationExpanded ? 'sidebar-fold' : 'panel-left'}
          label={t(navigationExpanded ? 'fileViewer.collapsePageMenu' : 'fileViewer.expandPageMenu')}
          aria-expanded={navigationExpanded ?? false} aria-controls={liveId ? undefined : "browser-preview-page-list"}
          onClick={() => {
            if (liveId) liveFrameRef.current?.contentWindow?.postMessage({ type: 'od:preview-navigation-toggle' }, '*');
            else setPageMenuOpen(open => !open);
          }} />
      )}>
        {(file?.kind === 'html' || showShareDialog) && <span className={styles.headerActions} ref={setCommentActionsTarget} />}
        {canCopyShareLink && <PreviewHeaderButton icon="share"
          label={t('fileViewer.copyShareLink')}
          onClick={async () => {
            const url = new URL(window.location.href);
            url.hash = '';
            setShareFeedback(await copyToClipboard(url.href) ? 'copied' : 'failed');
          }}
        />}
        <PreviewFullscreenButton showDivider={canCopyShareLink || showShareDialog} />
      </PreviewHeader>
      {shareFeedback && <div className={styles.feedback} role="status">
        {t(shareFeedback === 'copied' ? 'preview.shareCopied' : 'useEverywhere.copyFailed')}
      </div>}
      {taskId && resources && file ? (
        <StandaloneFileViewer
          key={JSON.stringify([taskId, workspaceId, resources.conversationId, file.name])}
          taskId={taskId} file={file} resources={{ ...resources, files: visibleFiles ?? [] }} title={title}
          initialSlide={initialSlide} onOpenFile={openFile}
          activation={activation} onActivationConsumed={() => setActivation(null)}
          commentActionsTarget={commentActionsTarget} showShareDialog={showShareDialog}
          pageFiles={showPageMenu ? pageFiles : []} pageMenuOpen={pageMenuOpen}
        />
      ) : (
        <>
          {taskId && liveId && resources ? (
            <iframe key={liveId} ref={liveFrameRef} data-testid="artifact-browser-frame" className={styles.frame} title={title}
              src={liveArtifactPreviewUrl(taskId, liveId, 'rendered', resources.context)}
              sandbox="allow-scripts allow-popups allow-downloads" referrerPolicy="no-referrer"
              onLoad={() => {
                setLiveNavigationExpanded(null);
                liveFrameRef.current?.contentWindow?.postMessage({ type: 'od:preview-navigation-connect' }, '*');
              }} />
          ) : (
            <div className={styles.status} role="status">
              {t(resources === undefined ? 'common.loading' : 'fileViewer.previewUnavailable')}
            </div>
          )}
        </>
      )}
    </main>
  );
}

function StandaloneFileViewer({
  taskId, file, resources, title, initialSlide, onOpenFile, activation, onActivationConsumed,
  commentActionsTarget, showShareDialog, pageFiles, pageMenuOpen,
}: {
  taskId: string;
  file: ProjectFile;
  resources: PreviewResources;
  title: string;
  initialSlide: number | null;
  onOpenFile: (name: string, commentId?: string) => void;
  activation: PreviewCommentActivationRequest | null;
  onActivationConsumed: () => void;
  commentActionsTarget: HTMLElement | null;
  showShareDialog: boolean;
  pageFiles: ProjectFile[];
  pageMenuOpen: boolean;
}) {
  const { context, conversationId, files } = resources;
  const [comments, setComments] = useState<PreviewComment[]>([]);
  const refreshRef = useRef<(() => void) | null>(null);
  const requestIds = useRef(new Map<string, string>());
  const projectCollab = useProjectCollab(taskId, {
    workspaceContext: context,
    workspaceContextLoading: false,
    presenceFilePath: file.name,
  });
  const viewerOnly = projectCollab.viewerOnly || projectCollab.materializationPending === true;
  const collab = useMemo(() => ({
    ...projectCollab,
    workspaceContext: context,
    workspaceContextLoading: false,
    projectResourceAuthority: context ? 'workspace' as const : 'local' as const,
    viewerOnly,
  }), [projectCollab, context, viewerOnly]);
  const pagePaths = useMemo(() => new Set(files.filter(entry => entry.kind === 'html')
    .map(entry => entry.name)), [files]);

  useProjectFileEvents(taskId, Boolean(conversationId), event => {
    if (event.type === 'comment-changed') refreshRef.current?.();
  }, { onReady: () => refreshRef.current?.() }, context);

  useEffect(() => {
    if (!conversationId) return;
    let disposed = false;
    let running = false;
    let pending = false;
    async function refresh() {
      if (disposed || !conversationId) return;
      if (running) {
        pending = true;
        return;
      }
      running = true;
      try {
        const next = await fetchPreviewComments(taskId, conversationId, context, { throwOnError: true });
        if (!disposed) setComments(next);
      } catch {
        // Retain the last successful snapshot during reconnect.
      } finally {
        running = false;
        if (pending) {
          pending = false;
          void refresh();
        }
      }
    }
    refreshRef.current = refresh;
    void refresh();
    window.addEventListener('focus', refresh);
    const timer = window.setInterval(refresh, 5000);
    return () => {
      disposed = true;
      refreshRef.current = null;
      window.removeEventListener('focus', refresh);
      window.clearInterval(timer);
    };
  }, [taskId, conversationId, context]);

  async function save(target: PreviewCommentTarget, note: string, _attach: boolean, id?: string, parentId?: string) {
    if (!conversationId) return null;
    const saved = await upsertPreviewComment(taskId, conversationId, { target, note, id, parentId }, context);
    if (saved) refreshRef.current?.();
    return saved;
  }

  async function changeStatus(id: string, status: PreviewCommentStatus) {
    if (!conversationId || !await patchPreviewCommentStatus(taskId, conversationId, id, status, context)) {
      throw new Error('Could not update comment status');
    }
    refreshRef.current?.();
  }

  async function send(attachments: ChatCommentAttachment[]) {
    if (!conversationId || !attachments.length) return { status: 'rejected' as const, commentIds: [] };
    const prompt = attachments.map(attachment => attachment.comment.trim()).filter(Boolean).join('\n\n');
    const key = JSON.stringify(attachments);
    const clientRequestId = requestIds.current.get(key) ?? crypto.randomUUID();
    requestIds.current.set(key, clientRequestId);
    const request: Omit<ChatRequest, 'agentId'> = {
      projectId: taskId, conversationId, clientRequestId, message: prompt, currentPrompt: prompt,
      attachments: [...new Set(attachments.flatMap(attachment =>
        attachment.imageAttachments?.map(image => image.path) ?? [],
      ))],
      commentAttachments: attachments.map(attachment => ({ ...attachment, comment: '', commentContext: 'query' })),
      analyticsHints: { entryFrom: 'comment' },
    };
    try {
      const response = await fetch('/api/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(context ? workspaceProjectHeaders(context) : {}) },
        body: JSON.stringify(request),
      });
      if (response.ok) {
        requestIds.current.delete(key);
        return { status: 'queued' as const, commentIds: attachments.map(attachment => attachment.id) };
      }
    } catch {
      // Keep the request ID for a retry when the response was lost.
    }
    return { status: 'rejected' as const, commentIds: [] };
  }

  return (
    <CollabProvider value={collab}>
      <div className={styles.content}>
      {pageFiles.length > 1 && <PreviewPageSidebar
        id="browser-preview-page-list" files={pageFiles} activeName={file.name}
        expanded={pageMenuOpen} comments={comments} onNavigate={onOpenFile} />}
      <FileViewer
        projectId={taskId} projectKind="prototype" projectName={title} file={file}
        previewProjectFiles={files} previewConversationId={conversationId}
        previewComments={comments} commentPagePaths={pagePaths} viewerOnly={viewerOnly}
        isDeck={initialSlide !== null}
        slideNavRequest={initialSlide === null ? undefined : { slideIndex: initialSlide, nonce: 1 }}
        onOpenFile={onOpenFile} onOpenFileReplacing={onOpenFile}
        commentActivationRequest={activation} onCommentActivationConsumed={onActivationConsumed}
        externalCommentToolbar={{ actionsTarget: commentActionsTarget, showShare: showShareDialog }}
        onSavePreviewComment={conversationId ? save : undefined}
        onReplyPreviewComment={conversationId ? (comment, note) => save(targetFromSnapshot(comment), note, false, undefined, comment.id) : undefined}
        onRemovePreviewComment={conversationId ? async id => {
          const removed = await deletePreviewComment(taskId, conversationId, id, context);
          if (removed) refreshRef.current?.();
          return removed;
        } : undefined}
        onChangeCommentStatus={conversationId ? changeStatus : undefined}
        onReorderPreviewComment={conversationId ? async (id, sortKey) => {
          if (!await patchPreviewCommentSortKey(taskId, conversationId, id, sortKey, context)) {
            throw new Error('Could not reorder comments');
          }
          refreshRef.current?.();
        } : undefined}
        onSendBoardCommentAttachments={conversationId && !viewerOnly ? send : undefined}
      />
      </div>
    </CollabProvider>
  );
}
