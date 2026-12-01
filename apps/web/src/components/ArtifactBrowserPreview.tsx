import { useEffect, useRef, useState } from 'react';
import { resolveBoundProjectWorkspaceContext } from '../collab/useWorkspaceContext';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { isPreviewCommentAuthor, previewCommentAuthorId, targetFromSnapshot } from '../comments';
import {
  buildNewTabCommentsPreviewDocument,
  createNewTabCommentSession,
  NEW_TAB_COMMENT_CHANNEL_PREFIX,
} from '../runtime/new-tab-comments';
import { useT } from '../i18n';
import { copyToClipboard } from '../lib/copy-to-clipboard';
import { listConversations } from '../state/projects';
import type { PreviewComment, ProjectFile } from '../types';
import {
  deletePreviewComment,
  fetchPreviewComments,
  fetchProjectFiles,
  fetchProjectPreviewDocument,
  liveArtifactPreviewUrl,
  patchPreviewCommentStatus,
  upsertPreviewComment,
} from '../providers/registry';
import { buildSrcdoc } from '../runtime/srcdoc';
import { useProjectFileEvents } from '../providers/project-events';
import {
  htmlHasRootRelativeProjectAssetRefs,
  normalizeRootRelativeProjectAssetRefs,
} from './file-viewer-preview-assets';
import styles from './ArtifactBrowserPreview.module.css';
import headerStyles from './FileViewerPresentHeader.module.css';
import { FileViewerCommentButton } from './FileViewerCommentButton';
import { PreviewFullscreenButton, PreviewHeader, PreviewHeaderButton } from './PreviewHeader';
import { PreviewPageSidebar } from './PreviewPageSidebar';

export default function ArtifactBrowserPreview() {
  const t = useT();
  const [srcDoc, setSrcDoc] = useState<string | null | undefined>(undefined);
  const [search, setSearch] = useState(() => window.location.search);
  const params = new URLSearchParams(search);
  const taskId = params.get('task');
  const file = params.get('file');
  const title = params.get('title')?.trim() || file || t('fileViewer.preview');
  const slide = params.get('slide');
  const liveArtifactId = params.get('live');
  const conversationId = params.get('conversation');
  const workspaceId = params.get('workspace');
  const [handoff] = useState(() => ({ file, token: new URLSearchParams(window.location.hash.slice(1)).get('comments') }));
  const commentToken = file === handoff.file ? handoff.token : null;
  const withComments = Boolean(taskId && file) && typeof BroadcastChannel === 'function';
  const [commentDocument, setCommentDocument] = useState<string | null>(null);
  const [liveUrl, setLiveUrl] = useState<string | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [comments, setComments] = useState({ open: false, count: 0 });
  const [navigationExpanded, setNavigationExpanded] = useState<boolean | null>(null);
  const [pageFiles, setPageFiles] = useState<ProjectFile[]>([]);
  const [pageMenuOpen, setPageMenuOpen] = useState(false);
  const [pageComments, setPageComments] = useState<PreviewComment[]>([]);
  const [commentContext, setCommentContext] = useState<WorkspaceCollabContext | null>(null);
  const [apiCommentsActive, setApiCommentsActive] = useState(false);
  const refreshCommentsRef = useRef<(() => void) | null>(null);
  const [shareFeedback, setShareFeedback] = useState<'copied' | 'failed' | null>(null);
  useProjectFileEvents(taskId, apiCommentsActive, event => {
    if (event.type === 'comment-changed') refreshCommentsRef.current?.();
  }, { onReady: () => refreshCommentsRef.current?.() }, commentContext);

  useEffect(() => {
    if (!shareFeedback) return;
    const timeout = window.setTimeout(() => setShareFeedback(null), 2500);
    return () => window.clearTimeout(timeout);
  }, [shareFeedback]);

  function resetPage(nextSearch: string) {
    setSrcDoc(undefined);
    setCommentDocument(null);
    setComments({ open: false, count: 0 });
    setNavigationExpanded(null);
    setApiCommentsActive(false);
    setSearch(nextSearch);
  }

  useEffect(() => {
    const restorePage = () => resetPage(window.location.search);
    window.addEventListener('popstate', restorePage);
    return () => window.removeEventListener('popstate', restorePage);
  }, []);

  function navigatePage(name: string) {
    if (name === file) return;
    const url = new URL(window.location.href);
    url.searchParams.set('file', name);
    url.searchParams.delete('slide');
    url.hash = '';
    window.history.pushState(null, '', url);
    resetPage(url.search);
  }

  useEffect(() => {
    if (!taskId || liveArtifactId) return;
    const controller = new AbortController();
    void (async () => {
      const context = workspaceId ? await resolveBoundProjectWorkspaceContext(workspaceId) : null;
      if (controller.signal.aborted || (workspaceId && !context)) return;
      const files = await fetchProjectFiles(taskId, {
        signal: controller.signal,
        ...(context ? { workspaceContext: context } : {}),
      });
      if (!controller.signal.aborted) {
        setPageFiles((files ?? []).filter(entry => entry.type !== 'dir' && /\.html?$/i.test(entry.name)
          && !entry.name.startsWith('.live-artifacts/')));
      }
    })().catch(() => {});
    return () => controller.abort();
  }, [taskId, workspaceId, liveArtifactId]);

  useEffect(() => {
    if (!taskId || !liveArtifactId) return;
    let disposed = false;
    document.title = title;
    void (async () => {
      const context = workspaceId ? await resolveBoundProjectWorkspaceContext(workspaceId) : null;
      if (disposed) return;
      if (workspaceId && !context) setSrcDoc(null);
      else setLiveUrl(liveArtifactPreviewUrl(taskId, liveArtifactId, 'rendered', context));
    })().catch(() => { if (!disposed) setSrcDoc(null); });
    return () => { disposed = true; };
  }, [taskId, liveArtifactId, title, workspaceId]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!frameRef.current?.contentWindow || event.source !== frameRef.current.contentWindow) return;
      const data = event.data;
      if (data?.type === 'od:preview-navigation-state' && typeof data.expanded === 'boolean') {
        setNavigationExpanded(data.available === false ? null : data.expanded);
      } else if (data?.type === 'od:preview-comments-state' && event.origin === window.origin
        && typeof data.open === 'boolean' && Number.isSafeInteger(data.count) && data.count >= 0) {
        setComments({ open: data.open, count: data.count });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    if (!commentToken) return;
    // A reloaded or copied URL uses the authenticated API after the one-time handoff.
    const url = new URL(window.location.href);
    url.hash = '';
    window.history.replaceState(window.history.state, '', url);
  }, [commentToken]);

  useEffect(() => {
    if (liveArtifactId && taskId) return;
    if (!taskId || !file || !/\.html?$/i.test(file)) {
      setSrcDoc(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    document.title = title;
    void (async () => {
      const context = workspaceId ? await resolveBoundProjectWorkspaceContext(workspaceId) : null;
      if (signal.aborted || (workspaceId && !context)) return null;
      const scope = context
        ? await fetchProjectPreviewDocument(taskId, file, signal, context)
        : await fetchProjectPreviewDocument(taskId, file, signal);
      if (!scope || signal.aborted) return null;
      const response = await fetch(scope.documentUrl, { cache: 'no-store', signal });
      if (!response.ok) return null;
      let source = await response.text();
      if (htmlHasRootRelativeProjectAssetRefs(source, null)) {
        const files = await fetchProjectFiles(taskId, {
          signal,
          ...(context ? { workspaceContext: context } : {}),
        });
        source = normalizeRootRelativeProjectAssetRefs(
          source, file, new Set((files ?? []).map((entry) => entry.name)),
        );
      }
      const page = Number(slide);
      const deck = slide !== null && Number.isSafeInteger(page) && page > 0;
      return buildSrcdoc(source, {
        baseHref: scope.href,
        deck,
        initialSlideIndex: deck ? page - 1 : 0,
        hideDeckChrome: deck,
        deckClickNavigation: deck,
        selectionBridge: withComments,
      });
    })().then((html) => {
      if (!signal.aborted) setSrcDoc(html);
    }).catch(() => {
      if (!signal.aborted) setSrcDoc(null);
    });
    return () => controller.abort();
  }, [taskId, file, slide, withComments, title, liveArtifactId, workspaceId]);

  useEffect(() => {
    if (!srcDoc || !file || !taskId || !withComments) return;
    let disposed = false;
    let session: ReturnType<typeof createNewTabCommentSession> | undefined;
    let stopRefreshing: (() => void) | undefined;
    void (async () => {
      const context = workspaceId ? await resolveBoundProjectWorkspaceContext(workspaceId) : null;
      if (disposed) return;
      let token = commentToken;
      const memberId = previewCommentAuthorId(context);
      const commentConversationId = conversationId ?? (!token && (!workspaceId || context)
        ? await listConversations(taskId, { workspaceContext: context }).then(items => items.length === 1 ? items[0]?.id : null)
        : null);
      if (disposed) return;
      if (!token && commentConversationId && (!workspaceId || context)) {
        const writable = context?.role !== 'guest';
        const isAuthor = (comment: Parameters<typeof isPreviewCommentAuthor>[0]) =>
          isPreviewCommentAuthor(comment, memberId, context?.workspaceType === 'team');
        let refreshing = false;
        const refresh = async () => {
          if (refreshing || disposed || document.hidden) return;
          refreshing = true;
          try {
            const comments = await fetchPreviewComments(taskId, commentConversationId, context, { throwOnError: true });
            if (!disposed) {
              setPageComments(comments);
              session?.updateSnapshot(comments);
            }
          } catch {
            // Keep the last good snapshot while the endpoint is unavailable.
          } finally {
            refreshing = false;
          }
        };
        session = createNewTabCommentSession({
          filePath: file,
          comments: [],
          ...(writable ? {
            onSave: (target, note) => upsertPreviewComment(taskId, commentConversationId, { target, note }, context),
            onReply: (comment, note) => upsertPreviewComment(taskId, commentConversationId, {
              target: targetFromSnapshot(comment), note, parentId: comment.id,
            }, context),
            onEdit: (comment, note) => upsertPreviewComment(taskId, commentConversationId, {
              target: targetFromSnapshot(comment), note, id: comment.id,
            }, context),
            canEditComment: isAuthor,
            onRemove: (id) => deletePreviewComment(taskId, commentConversationId, id, context),
            canDeleteComment: isAuthor,
            canChangeCommentStatus: isAuthor,
            onChangeStatus: async (id, status) => {
              if (!await patchPreviewCommentStatus(taskId, commentConversationId, id, status, context)) {
                throw new Error('Could not update comment status');
              }
            },
          } : {}),
        });
        token = session.token;
        refreshCommentsRef.current = refresh;
        setCommentContext(context);
        setApiCommentsActive(true);
        void refresh();
        window.addEventListener('focus', refresh);
        const interval = window.setInterval(refresh, 5000);
        stopRefreshing = () => {
          refreshCommentsRef.current = null;
          window.removeEventListener('focus', refresh);
          window.clearInterval(interval);
        };
      }
      if (!token) return;
      setCommentDocument(buildNewTabCommentsPreviewDocument(srcDoc, file, {
        token,
        channelName: NEW_TAB_COMMENT_CHANNEL_PREFIX + token,
        filePath: file,
        currentMemberId: memberId,
        allowDownloads: true,
        parentToolbar: true,
        labels: {
          comments: t('chat.tabComments'),
          openComments: t('fileViewer.openComments'),
          anchorUnavailable: t('chat.comments.anchorUnavailable'),
          altHint: t('chat.comments.altClickHint'),
          closeComments: t('fileViewer.closeComments'),
          comment: t('chat.comments.comment'),
          placeholder: t('chat.comments.placeholder'),
          empty: t('chat.comments.emptySaved'),
          showResolved: t('chat.comments.filterResolved'),
          unresolved: t('chat.comments.scopeSummary', {
            scope: t('chat.comments.currentPage'),
            unresolved: t('chat.comments.unresolved', { n: '{n}' }),
          }),
          searchPlaceholder: t('chat.comments.searchPlaceholder'),
          sortAndFilter: t('chat.comments.sortAndFilter'),
          sortNewest: t('chat.comments.sortNewest'),
          sortOldest: t('chat.comments.sortOldest'),
          showCurrentPage: t('chat.comments.showCurrentPage'),
          filterResolved: t('chat.comments.filterResolved'),
          filterMentioned: t('chat.comments.filterMentioned'),
          nComments: t('chat.comments.nComments', { n: '{n}' }),
          resolved: t('chat.comments.resolved'),
          markResolved: t('chat.comments.markResolved'),
          reopen: t('chat.comments.reopen'),
          deleteComment: t('chat.comments.deleteComment'),
          deleteReply: t('chat.comments.deleteReply'),
          edit: t('chat.comments.edit'),
          save: t('common.save'),
          reply: t('chat.comments.reply'),
          nReplies: t('chat.comments.nReplies', { n: '{n}' }),
          select: t('chat.comments.select'),
          sendToChat: t('chat.comments.sendToChat'),
          nSelected: t('chat.comments.nSelected', { n: '{n}' }),
          saved: t('chat.comments.savedToast'),
          sending: t('chat.comments.sending'),
          failed: t('project.previewCommentSaveFailed'),
          close: t('common.close'),
          cancel: t('common.cancel'),
          justNow: t('common.justNow'),
          minutesAgo: t('common.minutesAgo', { n: '{n}' }),
          hoursAgo: t('common.hoursAgo', { n: '{n}' }),
          daysAgo: t('common.daysAgo', { n: '{n}' }),
        },
      }));
    })().catch(() => {
      if (!disposed) setCommentDocument(null);
    });
    return () => {
      disposed = true;
      stopRefreshing?.();
      session?.close();
    };
  }, [srcDoc, taskId, file, withComments, conversationId, workspaceId, commentToken, t]);

  const hasPageList = file && pageFiles.length > 1 && pageFiles.some(page => page.name === file);
  const showPageMenu = navigationExpanded !== null || hasPageList;
  const expanded = navigationExpanded ?? pageMenuOpen;
  return (
    <main className={styles.preview}>
      <PreviewHeader title={title} navigation={showPageMenu && (
        <PreviewHeaderButton
          icon={expanded ? 'sidebar-fold' : 'panel-left'}
          label={t(expanded ? 'fileViewer.collapsePageMenu' : 'fileViewer.expandPageMenu')}
          aria-expanded={expanded}
          aria-controls={navigationExpanded === null ? 'browser-preview-page-list' : undefined}
          onClick={() => {
            if (navigationExpanded === null) setPageMenuOpen(open => !open);
            else frameRef.current?.contentWindow?.postMessage({ type: 'od:preview-navigation-toggle' }, '*');
          }}
        />
      )}>
        {commentDocument ? <FileViewerCommentButton
          className={headerStyles.icon}
          active={comments.open}
          count={comments.count}
          title={t(comments.open ? 'fileViewer.closeComments' : 'fileViewer.openComments')}
          onClick={() => frameRef.current?.contentWindow?.postMessage({ type: 'od:preview-comments-toggle' }, window.origin)}
        /> : null}
        {srcDoc || liveUrl ? <PreviewHeaderButton icon="share"
          label={t('fileViewer.copyShareLink')}
          onClick={async () => {
            const url = new URL(window.location.href);
            url.hash = '';
            const copied = await copyToClipboard(url.href);
            setShareFeedback(copied ? 'copied' : 'failed');
          }}
        /> : null}
        <PreviewFullscreenButton />
      </PreviewHeader>
      {shareFeedback ? <div className={styles.feedback} role="status">
        {t(shareFeedback === 'copied' ? 'preview.shareCopied' : 'useEverywhere.copyFailed')}
      </div> : null}
      <div className={styles.content}>
        {navigationExpanded === null && hasPageList ? <PreviewPageSidebar
          id="browser-preview-page-list" files={pageFiles} activeName={file} expanded={pageMenuOpen}
          comments={pageComments} onNavigate={navigatePage} /> : null}
        {srcDoc == null && !liveUrl ? (
          <div className={styles.status} role="status">
            {t(srcDoc === undefined ? 'common.loading' : 'fileViewer.previewUnavailable')}
          </div>
        ) : (
          <iframe
            ref={frameRef}
            data-testid="artifact-browser-frame"
            className={styles.frame}
            title={file || title}
            src={liveUrl ?? undefined}
            srcDoc={liveUrl ? undefined : commentDocument ?? srcDoc ?? undefined}
            // The trusted comments wrapper needs its host origin for BroadcastChannel.
            // The artifact remains in the wrapper's separately sandboxed iframe.
            sandbox={liveUrl ? 'allow-scripts allow-popups allow-downloads'
              : commentDocument ? 'allow-scripts allow-same-origin allow-downloads' : 'allow-scripts allow-downloads'}
            referrerPolicy="no-referrer"
            onLoad={() => {
              setNavigationExpanded(null);
              frameRef.current?.contentWindow?.postMessage({ type: 'od:preview-navigation-connect' }, '*');
            }}
          />
        )}
      </div>
    </main>
  );
}
