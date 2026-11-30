import { buildNativeScrollbarsScript, PREVIEW_OVERLAY_BUTTON_CSS } from '@open-design/components';
import { buildPreviewCommentDocument, PREVIEW_COMMENT_ICONS, type NewTabCommentWrapperOptions } from '@open-design/preview-comments';

export function buildNewTabCommentsPreviewDocumentV2(
  doc: string,
  title: string,
  options: NewTabCommentWrapperOptions,
): string {
  return buildPreviewCommentDocument(doc, title, options, {
    overlayButtonCss: PREVIEW_OVERLAY_BUTTON_CSS,
    scrollbarsScript: buildNativeScrollbarsScript(),
    icons: PREVIEW_COMMENT_ICONS,
  });
}
