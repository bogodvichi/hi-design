import { randomUUID } from 'node:crypto';
import {
  buildPreviewCommentDocument, PREVIEW_COMMENT_ICONS,
} from '../../packages/preview-comments/src/document.ts';
import { buildNativeScrollbarsScript } from '../../packages/components/src/overlay-scrollbars-runtime.ts';
import { PREVIEW_OVERLAY_BUTTON_CSS } from '../../packages/components/src/preview-overlay-css.ts';
import { PREVIEW_COMMENT_PAGE_ID_PATTERN, previewCommentRevisionDigest, previewCommentSourceRevision } from '../../packages/contracts/src/api/comments.ts';
import { buildPreviewSandboxShim } from '../../packages/contracts/src/runtime/preview-sandbox-shim.ts';
import { srcdocUrlShim } from '../../packages/preview-comments/src/srcdoc-url.ts';
import { buildShareNestedPreview } from '../../packages/preview-comments/src/nested-preview.ts';
import { buildPreviewSelectionBridge, DEFAULT_COMMENT_ALT_HINT } from '../../packages/preview-comments/src/selection.ts';
export { COMMENT_ELEMENT_ANNOTATOR, COMMENT_POINTER_FACTORY } from '../../packages/preview-comments/src/selection.ts';

export const COMMENT_SOURCE_REVISION = `(function(previewCommentRevisionDigest) {
  return ${previewCommentSourceRevision.toString()};
})(${previewCommentRevisionDigest.toString()})`;

export function buildShareCommentSelection() {
  const { style, script } = buildPreviewSelectionBridge(PREVIEW_COMMENT_PAGE_ID_PATTERN, {
    shareReview: true, artifactSourceRevision: '__OD_SHARE_SOURCE_REVISION__', editedSourceRevision: '__OD_SHARE_EDITED_REVISION__',
  });
  return style + script;
}

export function makeShareCommentDocument() {
  const token = randomUUID();
  const html = buildPreviewCommentDocument('', '分享预览', {
    token, channelName: 'share-preview-comments', filePath: '', sharePreview: true, parentToolbar: true,
    labels: {
      comments: '评论',
      openComments: '打开评论',
      altHint: DEFAULT_COMMENT_ALT_HINT,
      closeComments: '关闭评论',
      comment: '评论',
      placeholder: '评论此元素…',
      empty: '没有已保存的评论。',
      showResolved: '已解决',
      unresolved: '当前页面 · {n} 条未解决',
      multiplePagesUnresolved: '多页面 · {n} 条未解决',
      searchPlaceholder: '搜索评论',
      sortAndFilter: '排序与筛选',
      sortNewest: '按时间倒序排列',
      sortOldest: '按时间正序排列',
      showCurrentPage: '显示当前页面的',
      filterResolved: '仅显示已解决的评论',
      filterMentioned: '仅显示与我有关的',
      nComments: '{n} 条评论',
      resolved: '已解决',
      markResolved: '解决',
      reopen: '重新打开',
      deleteComment: '删除评论',
      deleteConfirmMessage: '这条评论删除后无法恢复。',
      deleteReply: '删除回复',
      edit: '编辑',
      save: '保存',
      reply: '回复',
      nReplies: '{n} 条回复',
      saved: '评论已保存',
      sending: '发送中…',
      failed: '评论操作未完成',
      close: '关闭',
      cancel: '取消',
      justNow: '刚刚',
      minutesAgo: '{n} 分钟前',
      hoursAgo: '{n} 小时前',
      daysAgo: '{n} 天前',
      anchorUnavailable: '评论无法确认位置',
      anchorTargetRemoved: '原评论内容已删除',
      referenceArea: '评论无法确认位置',
    },
  }, {
    overlayButtonCss: PREVIEW_OVERLAY_BUTTON_CSS,
    icons: PREVIEW_COMMENT_ICONS,
    scrollbarsScript: buildNativeScrollbarsScript(),
  });
  return { token, html, srcdocUrlShim, nestedBridge: buildShareNestedPreview(), selectionBridge: buildShareCommentSelection(), sandboxShim: buildPreviewSandboxShim() };
}
