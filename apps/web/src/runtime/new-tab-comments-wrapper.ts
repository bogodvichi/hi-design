import { buildNativeScrollbarsScript, PREVIEW_OVERLAY_BUTTON_CSS } from '@open-design/components';
import { buildPreviewCommentDocument, PREVIEW_COMMENT_ICONS, type NewTabCommentWrapperOptions } from '@open-design/preview-comments';

import { PREVIEW_DOCUMENT_FULLSCREEN_SCRIPT, previewDocumentHeader, previewDocumentHeaderStyles } from './preview-document-header';

export function buildNewTabCommentsPreviewDocumentV2(
  doc: string,
  title: string,
  options: NewTabCommentWrapperOptions,
): string {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  return buildPreviewCommentDocument(doc, title, options, {
    header: previewDocumentHeader,
    headerStyles: previewDocumentHeaderStyles(`${origin}/`),
    fullscreenScript: PREVIEW_DOCUMENT_FULLSCREEN_SCRIPT,
    overlayButtonCss: PREVIEW_OVERLAY_BUTTON_CSS,
    scrollbarsScript: buildNativeScrollbarsScript(),
    icons: PREVIEW_COMMENT_ICONS,
  });
}
