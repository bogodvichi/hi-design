import { useEffect, useState } from 'react';
import { resolveBoundProjectWorkspaceContext } from '../collab/useWorkspaceContext';
import { isPreviewCommentAuthor, previewCommentAuthorId, targetFromSnapshot } from '../comments';
import {
  buildNewTabCommentsPreviewDocument,
  createNewTabCommentSession,
  NEW_TAB_COMMENT_CHANNEL_PREFIX,
} from '../runtime/new-tab-comments';
import { useT } from '../i18n';
import {
  deletePreviewComment,
  fetchPreviewComments,
  fetchProjectFiles,
  fetchProjectPreviewDocument,
  patchPreviewCommentStatus,
  upsertPreviewComment,
} from '../providers/registry';
import { buildSrcdoc } from '../runtime/srcdoc';
import {
  htmlHasRootRelativeProjectAssetRefs,
  normalizeRootRelativeProjectAssetRefs,
} from './file-viewer-preview-assets';
import styles from './ArtifactBrowserPreview.module.css';

export default function ArtifactBrowserPreview() {
  const t = useT();
  const [srcDoc, setSrcDoc] = useState<string | null | undefined>(undefined);
  const params = new URLSearchParams(window.location.search);
  const taskId = params.get('task');
  const file = params.get('file');
  const slide = params.get('slide');
  const conversationId = params.get('conversation');
  const workspaceId = params.get('workspace');
  const [commentToken] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('comments'));
  const withComments = Boolean(commentToken || conversationId) && typeof BroadcastChannel === 'function';
  const [commentDocument, setCommentDocument] = useState<string | null>(null);

  useEffect(() => {
    if (!commentToken) return;
    // A reloaded or copied URL uses the authenticated API after the one-time handoff.
    const url = new URL(window.location.href);
    url.hash = '';
    window.history.replaceState(window.history.state, '', url);
  }, [commentToken]);

  useEffect(() => {
    if (!taskId || !file || !/\.html?$/i.test(file)) {
      setSrcDoc(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    document.title = file;
    void (async () => {
      const scope = await fetchProjectPreviewDocument(taskId, file, signal);
      if (!scope || signal.aborted) return null;
      const response = await fetch(scope.documentUrl, { cache: 'no-store', signal });
      if (!response.ok) return null;
      let source = await response.text();
      if (htmlHasRootRelativeProjectAssetRefs(source, null)) {
        const files = await fetchProjectFiles(taskId, { signal });
        source = normalizeRootRelativeProjectAssetRefs(
          source, file, new Set(files.map((entry) => entry.name)),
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
  }, [taskId, file, slide, withComments]);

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
      if (!token && conversationId && (!workspaceId || context)) {
        const writable = context?.role !== 'guest';
        const isAuthor = (comment: Parameters<typeof isPreviewCommentAuthor>[0]) =>
          isPreviewCommentAuthor(comment, memberId, context?.workspaceType === 'team');
        const refresh = async () => {
          const comments = await fetchPreviewComments(taskId, conversationId, context);
          if (!disposed) session?.updateSnapshot(comments);
        };
        const comments = await fetchPreviewComments(taskId, conversationId, context);
        if (disposed) return;
        session = createNewTabCommentSession({
          filePath: file,
          comments,
          ...(writable ? {
            onSave: (target, note) => upsertPreviewComment(taskId, conversationId, { target, note }, context),
            onReply: (comment, note) => upsertPreviewComment(taskId, conversationId, {
              target: targetFromSnapshot(comment), note, parentId: comment.id,
            }, context),
            onEdit: (comment, note) => upsertPreviewComment(taskId, conversationId, {
              target: targetFromSnapshot(comment), note, id: comment.id,
            }, context),
            canEditComment: isAuthor,
            onRemove: (id) => deletePreviewComment(taskId, conversationId, id, context),
            canDeleteComment: isAuthor,
            canChangeCommentStatus: isAuthor,
            onChangeStatus: async (id, status) => {
              if (!await patchPreviewCommentStatus(taskId, conversationId, id, status, context)) {
                throw new Error('Could not update comment status');
              }
            },
          } : {}),
        });
        token = session.token;
        window.addEventListener('focus', refresh);
        stopRefreshing = () => window.removeEventListener('focus', refresh);
      }
      if (!token) return;
      setCommentDocument(buildNewTabCommentsPreviewDocument(srcDoc, file, {
        token,
        channelName: NEW_TAB_COMMENT_CHANNEL_PREFIX + token,
        filePath: file,
        currentMemberId: memberId,
        allowDownloads: true,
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

  if (srcDoc == null) {
    return (
      <main className={styles.status} role="status">
        {t(srcDoc === undefined ? 'common.loading' : 'fileViewer.previewUnavailable')}
      </main>
    );
  }
  return (
    <iframe
      className={styles.frame}
      title={file ?? t('fileViewer.preview')}
      srcDoc={commentDocument ?? srcDoc}
      // The trusted comments wrapper needs its host origin for BroadcastChannel.
      // The artifact itself remains in the wrapper's separately sandboxed iframe.
      sandbox={commentDocument ? 'allow-scripts allow-same-origin allow-downloads' : 'allow-scripts allow-downloads'}
      referrerPolicy="no-referrer"
    />
  );
}
