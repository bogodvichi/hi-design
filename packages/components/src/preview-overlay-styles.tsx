/** Shared appearance and placement for controls floating over previews. */
export const PREVIEW_OVERLAY_BUTTON_CSS = `
:root {
  --od-preview-overlay-inset: 30px;
  --od-preview-overlay-gap: 8px;
}
:where([data-preview-overlay-toolbar]) {
  position: absolute;
  top: calc(env(safe-area-inset-top, 0px) + var(--od-preview-overlay-inset));
  right: calc(env(safe-area-inset-right, 0px) + var(--od-preview-overlay-inset));
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--od-preview-overlay-gap);
}

/* Preview controls are excluded from ordinary button defaults. */
:where(button[data-preview-overlay-button]) {
  font: inherit;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
}
button[data-preview-overlay-button]:not(:disabled) {
  border: 0;
  box-shadow: none;
  opacity: 1;
  background: rgba(53, 53, 53, 0.4);
  color: rgba(255, 255, 255, 0.8);
  transition: background-color 200ms cubic-bezier(0.23, 1, 0.32, 1), color 200ms cubic-bezier(0.23, 1, 0.32, 1);
}
button[data-preview-overlay-button]:not(:disabled):hover,
button[data-preview-overlay-button]:not(:disabled):active,
button[data-preview-overlay-button]:not(:disabled)[aria-pressed="true"] {
  background: rgba(53, 53, 53, 0.7);
  color: #ffffff;
}
button[data-preview-overlay-button]:not(:disabled):active,
button[data-preview-overlay-button]:not(:disabled)[aria-pressed="true"] {
  transform: none;
  transition-duration: 0ms;
}
`;

/** Mount once in each host document. Surfaces own button sizes and stacking order. */
export function PreviewOverlayStyles() {
  return <style data-od-preview-overlay-controls="">{PREVIEW_OVERLAY_BUTTON_CSS}</style>;
}
