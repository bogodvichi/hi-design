import { PREVIEW_OVERLAY_BUTTON_CSS } from './preview-overlay-css';

export { PREVIEW_OVERLAY_BUTTON_CSS };

/** Mount once in each host document. Surfaces own button sizes and stacking order. */
export function PreviewOverlayStyles() {
  return <style data-od-preview-overlay-controls="">{PREVIEW_OVERLAY_BUTTON_CSS}</style>;
}
