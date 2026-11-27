export const COMMENT_POPOVER_DISMISS_EXCLUSIONS =
  '.comment-popover, .comment-saved-marker, [data-comment-card], button, a, input, textarea, select, label, [role="button"], [contenteditable="true"]';

export const COMMENT_POPOVER_MAX_HEIGHT_RATIO = 0.5;

// Embedded in both the React workspace and the standalone preview document.
export const COMMENT_APPEARANCE_CSS = `
.comment-saved-pin {
  width: 36px;
  height: 36px;
  transition: width 120ms ease, height 120ms ease;
}
.comment-saved-pin[data-comment-hovered] {
  width: 44px;
  height: 44px;
}
.comment-saved-pin[aria-expanded="true"] {
  /* Keep the avatar clickable when the popover overlaps its anchor. */
  z-index: 41;
  box-shadow: 0 0 0 2px #363636, 0 10px 22px rgb(33 24 18 / 22%);
}
[data-comment-panel] {
  container-type: inline-size;
}
[data-comment-list] > * {
  margin-inline: var(--comment-panel-inset);
  /* The list's available width already excludes the native scrollbar. */
  margin-inline-end: max(0px, calc(var(--comment-panel-inset) + 100% - 100cqi));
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
[data-comment-card-actions] {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: flex-end;
  margin-inline-start: auto;
}
[data-comment-checkbox] {
  appearance: none;
  display: inline-grid;
  place-items: center;
  flex: 0 0 auto;
  width: 14px;
  height: 14px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: var(--radius-md, 8px);
  background: transparent;
  color: var(--text);
  cursor: pointer;
}
[data-comment-card-actions] > [data-comment-checkbox] {
  width: 32px;
  height: 32px;
}
[data-comment-checkbox]::before,
[data-comment-checkbox]::after {
  grid-area: 1 / 1;
  box-sizing: border-box;
}
[data-comment-checkbox]::before {
  content: '';
  width: 14px;
  height: 14px;
  border: 1px solid var(--text-muted);
  border-radius: 50%;
}
[data-comment-checkbox]:checked::before {
  border-color: currentColor;
  background: currentColor;
}
[data-comment-checkbox]:checked::after {
  content: '';
  width: 4px;
  height: 7px;
  border: solid var(--bg-panel, #fff);
  border-width: 0 1.5px 1.5px 0;
  transform: translateY(-.5px) rotate(45deg);
}
[data-comment-checkbox]:focus-visible {
  outline: 2px solid var(--text-soft, #666);
  outline-offset: 2px;
}
[data-comment-checkbox]:disabled {
  opacity: .42;
  cursor: not-allowed;
}
@media (forced-colors: active) {
  [data-comment-checkbox]::before {
    border-color: ButtonText;
  }
  [data-comment-checkbox]:checked::before {
    forced-color-adjust: none;
    border-color: Highlight;
    background: Highlight;
  }
  [data-comment-checkbox]:checked::after {
    forced-color-adjust: none;
    border-color: HighlightText;
  }
}
[data-comment-action-divider] {
  flex: 0 0 1px;
  height: 16px;
  margin-inline: 2px 4px;
  background: var(--content-divider);
}
[data-comment-meta] {
  color: color-mix(in srgb, var(--text) 50%, transparent);
  font-size: 11px;
}
[data-comment-selection-count] {
  color: color-mix(in srgb, var(--text) 70%, transparent);
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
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
[data-comment-card-actions] > button[data-comment-resolved] {
  opacity: 1;
}
button[data-comment-resolved]:not(:disabled) {
  pointer-events: auto;
}
button[data-comment-resolved] > svg {
  color: var(--green);
}
.comment-popover {
  width: 320px;
  max-width: calc(100% - 28px);
}
.comment-popover-composer {
  max-height: ${COMMENT_POPOVER_MAX_HEIGHT_RATIO * 100}%;
}
[data-comment-thread] :is(.comment-popover-title, .comment-popover-meta-line, .comment-popover-reply-meta) {
  contain: inline-size;
}
.comment-popover :is(.comment-popover-existing-note, .comment-popover-reply-note) {
  padding: 6px 8px 6px 32px;
}
/* Keep the header and per-comment controls on the shared toolbar button contract. */
.comment-popover :is(.comment-popover-header-actions, .comment-popover-message-actions) {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  margin-inline-start: auto;
}
.comment-popover :is(.comment-popover-meta-time, .comment-popover-reply-time) {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
@media (hover: hover) {
  [data-comment-message]:not(:hover, :has(:focus-visible)) [data-comment-hover-actions] > button {
    opacity: 0;
    pointer-events: none;
  }
  [data-comment-message]:is(:hover, :has(:focus-visible)) [data-comment-hover-actions] > button {
    opacity: 1;
    pointer-events: auto;
  }
  [data-comment-message]:is(:hover, :has(:focus-visible)) [data-comment-hover-actions] > button:disabled {
    opacity: .42;
  }
}
.comment-popover .comment-popover-input-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.comment-popover textarea.comment-popover-input {
  box-sizing: border-box;
  flex: 1 1 0;
  field-sizing: content;
  width: 100%;
  min-width: 0;
  min-height: 36px;
  max-height: 120px;
  padding: 7px 8px;
  font-size: 13px;
  line-height: 20px;
  resize: none;
  overflow-y: auto;
}
.comment-popover .comment-popover-reply-bar {
  position: sticky;
  bottom: 0;
  z-index: 1;
  flex: 0 0 auto;
  background: var(--glass-regular, var(--bg-panel));
}
.comment-popover .comment-popover-reply-input-wrap {
  display: flex;
  flex: 1 1 0;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding-inline-end: 3px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  background: var(--bg-panel);
}
.comment-popover .comment-popover-reply-input-wrap:focus-within {
  border-color: var(--selected, var(--border-strong));
}
.comment-popover .comment-popover-reply-input-wrap textarea {
  min-height: 34px;
  border: 0;
  border-radius: inherit;
  background: transparent;
  box-shadow: none;
}
.comment-popover .comment-popover-reply-send {
  flex: 0 0 auto;
}
.comment-popover :is(.comment-popover-actions, .comment-popover-actions-end, .comment-popover-reply-actions) {
  gap: 8px;
}
.comment-popover :is(.comment-popover-actions, .comment-popover-reply-actions) button {
  box-sizing: border-box;
  height: 36px;
  min-height: 36px;
  padding-inline: 18px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 500;
  line-height: 1;
}
`;
