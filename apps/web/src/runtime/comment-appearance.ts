export const COMMENT_POPOVER_DISMISS_EXCLUSIONS =
  '.comment-popover, .comment-saved-marker, [data-comment-card], button, a, input, textarea, select, label, [role="button"], [contenteditable="true"]';

// Embedded in both the React workspace and the standalone preview document.
export const COMMENT_APPEARANCE_CSS = `
.comment-saved-pin {
  width: 36px;
  height: 36px;
  transition: width 120ms ease, height 120ms ease;
}
.comment-saved-pin[data-comment-hovered] {
  width: 40px;
  height: 40px;
}
.comment-saved-pin[aria-expanded="true"] {
  /* Keep the avatar clickable when the popover overlaps its anchor. */
  z-index: 41;
  box-shadow: 0 0 0 2px #363636, 0 10px 22px rgb(33 24 18 / 22%);
}
[data-comment-card].comment-card {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 12px 12px 8px;
}
[data-comment-card] > .comment-card-copy {
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
[data-comment-card] > .comment-card-copy + footer {
  margin-block-start: -4px;
}
[data-comment-card] {
  background: var(--comment-panel-bg, #fff);
  transition: background-color 150ms ease;
}
[data-comment-card]:is(:hover, [data-comment-hovered]) {
  background-color: rgb(242 242 242 / 50%);
}
[data-comment-card][aria-current="true"] {
  border-color: var(--border-selected, #a3a3a3);
  background-color: #f2f2f2;
}
[data-comment-card]:is(:hover, [data-comment-hovered], [aria-current="true"]) {
  --text: #494949;
  --text-strong: #1f1f1f;
  --text-muted: #525252;
  --text-soft: #666;
  --bg-subtle: #ededed;
}
[data-comment-card]:focus-visible {
  outline: 2px solid var(--text-soft, #666);
  outline-offset: -2px;
}
[data-comment-hover-actions] > * {
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease;
}
[data-comment-card]:is(:hover, [data-comment-hovered], :focus-visible, :has(:focus-visible)) [data-comment-hover-actions] > *,
[data-comment-hover-actions] > input:checked {
  opacity: 1;
  pointer-events: auto;
}
@media (hover: none) {
  [data-comment-hover-actions] > * {
    opacity: 1;
    pointer-events: auto;
  }
}
@media (prefers-reduced-motion: reduce) {
  .comment-saved-pin { transition: none; }
}
button[data-comment-action] {
  box-sizing: border-box;
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 32px;
  min-width: 32px;
  height: 32px;
  min-height: 32px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--radius-md, 8px);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  line-height: 1;
  box-shadow: none;
  transform: none;
}
button[data-comment-action="label"] {
  width: auto;
  gap: 6px;
  padding-inline: 8px;
  font-size: 12px;
  white-space: nowrap;
}
button[data-comment-action] > svg {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}
button[data-comment-action]:is(:hover, :active):not(:disabled) {
  border-color: transparent;
  background: var(--bg-subtle);
  color: var(--text);
  box-shadow: none;
  transform: none;
}
button[data-comment-action][aria-expanded="true"] {
  background: var(--accent-tint, var(--bg-subtle));
  color: var(--text-strong, var(--text));
}
button[data-comment-action]:focus-visible {
  outline: 2px solid var(--text-soft, #666);
  outline-offset: 2px;
}
button[data-comment-action]:disabled {
  opacity: .42;
  cursor: not-allowed;
}
/* Saved threads size to note content, then wrap within the canvas. */
.comment-popover[data-comment-thread] {
  width: max-content;
  min-width: min(256px, calc(100% - 28px));
  max-width: min(420px, calc(100% - 28px));
}
[data-comment-thread] :is(.comment-popover-title, .comment-popover-meta-line, .comment-popover-reply-meta) {
  contain: inline-size;
}
.comment-popover :is(.comment-popover-existing-note, .comment-popover-reply-note) {
  padding: 6px 8px 6px 32px;
}
.comment-popover .comment-popover-content-action {
  display: flex;
  justify-content: flex-end;
  padding: 0 8px 0 32px;
}
`;
