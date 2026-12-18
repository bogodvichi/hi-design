import {
  commentCapabilities, commentFocusLabel, commentTargetRecovery, createCommentPreviewLifecycle, formatCommentTime,
  installCommentCardTooltips, recoveredCommentDisplayKey, recoveredCommentEvidence, visibleCommentThreads,
} from './comment-runtime.ts';
export * from './comment-runtime.ts';

// Chromium can throttle animation frames in a fully transparent iframe. Mask
// its output while the next preview lays out and verifies the target instead.
export const pendingCommentPreviewMask = 'linear-gradient(transparent, transparent)';

export interface NewTabCommentLabels {
  comments: string;
  openComments: string;
  anchorUnavailable?: string;
  anchorTargetRemoved?: string;
  referenceArea?: string;
  altHint?: string;
  closeComments: string;
  comment: string;
  placeholder: string;
  empty: string;
  showResolved: string;
  unresolved: string;
  multiplePagesUnresolved?: string;
  searchPlaceholder: string;
  sortAndFilter: string;
  sortNewest: string;
  sortOldest: string;
  showCurrentPage: string;
  filterResolved: string;
  filterMentioned: string;
  nComments: string;
  resolved: string;
  markResolved: string;
  reopen: string;
  deleteComment: string;
  deleteConfirmMessage: string;
  deleteReply: string;
  edit?: string;
  save?: string;
  reply: string;
  nReplies: string;
  select?: string;
  sendToChat?: string;
  nSelected?: string;
  saved: string;
  sending: string;
  failed: string;
  close: string;
  cancel: string;
  justNow: string;
  minutesAgo: string;
  hoursAgo: string;
  daysAgo: string;
}

export interface NewTabCommentAuthor {
  displayName?: string | null;
  avatarUrl?: string | null;
}

export interface NewTabCommentWrapperOptions {
  token: string;
  channelName: string;
  filePath: string;
  labels: NewTabCommentLabels;
  currentMemberId?: string | null;
  currentAuthor?: NewTabCommentAuthor;
  sharePreview?: boolean;
  parentToolbar?: boolean;
  allowModals?: boolean;
  allowDownloads?: boolean;
}

export interface PreviewCommentDocumentAssets {
  overlayButtonCss: string;
  scrollbarsScript?: string;
  header?: (safeTitle: string, controls: string) => string;
  headerStyles?: string;
  fullscreenScript?: string;
  icons: { comment: string; resolved: string; chat: string };
}

export const PREVIEW_COMMENT_ICONS = {
  "comment": "M5.45455 15L1 18.5V3C1 2.44772 1.44772 2 2 2H17C17.5523 2 18 2.44772 18 3V15H5.45455ZM4.76282 13H16V4H3V14.3851L4.76282 13ZM8 17H18.2372L20 18.3851V8H21C21.5523 8 22 8.44772 22 9V22.5L17.5455 19H9C8.44772 19 8 18.5523 8 18V17Z",
  "resolved": "M4 12C4 7.58172 7.58172 4 12 4C16.4183 4 20 7.58172 20 12C20 16.4183 16.4183 20 12 20C7.58172 20 4 16.4183 4 12ZM12 2C6.47715 2 2 6.47715 2 12C2 17.5228 6.47715 22 12 22C17.5228 22 22 17.5228 22 12C22 6.47715 17.5228 2 12 2ZM17.4571 9.45711L16.0429 8.04289L11 13.0858L8.20711 10.2929L6.79289 11.7071L11 15.9142L17.4571 9.45711Z",
  "chat": "M20.7134 8.12811L20.4668 8.69379C20.2864 9.10792 19.7136 9.10792 19.5331 8.69379L19.2866 8.12811C18.8471 7.11947 18.0555 6.31641 17.0677 5.87708L16.308 5.53922C15.8973 5.35653 15.8973 4.75881 16.308 4.57612L17.0252 4.25714C18.0384 3.80651 18.8442 2.97373 19.2761 1.93083L19.5293 1.31953C19.7058 0.893489 20.2942 0.893489 20.4706 1.31953L20.7238 1.93083C21.1558 2.97373 21.9616 3.80651 22.9748 4.25714L23.6919 4.57612C24.1027 4.75881 24.1027 5.35653 23.6919 5.53922L22.9323 5.87708C21.9445 6.31641 21.1529 7.11947 20.7134 8.12811ZM10 3H14V5H10C6.68629 5 4 7.68629 4 11C4 14.61 6.46208 16.9656 12 19.4798V17H14C17.3137 17 20 14.3137 20 11H22C22 15.4183 18.4183 19 14 19V22.5C9 20.5 2 17.5 2 11C2 6.58172 5.58172 3 10 3Z"
};

export const COMMENT_POPOVER_DISMISS_EXCLUSIONS =
  'dialog[open], .comment-popover, .comment-saved-marker, [data-comment-card], button, a, input, textarea, select, label, [role="button"], [contenteditable="true"]';

export const COMMENT_POPOVER_MAX_HEIGHT_RATIO = 0.5;

export const COMMENT_CARD_TEXT_CSS = `
[data-comment-card] > .comment-card-copy {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.od-tooltip-layer.comment-full-text {
  position: fixed;
  z-index: 4000;
  width: max-content;
  max-height: calc(100vh - 16px);
  overflow: auto;
  overscroll-behavior: contain;
  pointer-events: auto;
  white-space: pre-wrap;
}
`;

// Embedded in both the React workspace and the standalone preview document.
export const COMMENT_APPEARANCE_CSS = `
.comment-saved-pin {
  width: 36px;
  height: 36px;
  cursor: pointer;
  transition: width 120ms ease, height 120ms ease;
}
.comment-saved-pin[data-comment-hovered]:not([aria-expanded="true"]) {
  width: 44px;
  height: 44px;
}
.comment-saved-pin[aria-expanded="true"] {
  /* Keep the avatar clickable when the popover overlaps its anchor. */
  z-index: 41;
  box-shadow: 0 0 0 2px #363636, 0 10px 22px rgb(33 24 18 / 22%);
  transition: none;
}
[data-comment-panel] {
  container-type: inline-size;
}
[data-comment-list] {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  padding-block: 4px 12px;
}
[data-comment-list] > * {
  margin-inline: var(--comment-panel-inset);
  /* The list's available width already excludes the native scrollbar. */
  margin-inline-end: max(0px, calc(var(--comment-panel-inset) + 100% - 100cqi));
}
.comment-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  flex-wrap: nowrap;
}
.comment-card-meta-stack {
  min-width: 0;
  flex: 1 1 auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.comment-card-meta-lines {
  min-width: 0;
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 1px;
}
.comment-card-avatar {
  position: relative;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  overflow: hidden;
}
.comment-card-header > .comment-card-meta-stack > .comment-card-meta-lines > .comment-card-author {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-strong);
  line-height: 1.2;
}
.comment-card-header > .comment-card-meta-stack > .comment-card-meta-lines > .comment-card-time {
  display: block;
  min-width: 0;
  max-width: 116px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  line-height: 1.25;
  color: var(--text-muted);
}
[data-comment-card].comment-card {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 12px 12px 8px;
}
${COMMENT_CARD_TEXT_CSS}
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
  gap: 0;
  margin-inline-start: auto;
}
[data-comment-card-actions] > input[type="checkbox"] {
  --comment-selection-color: #d1d1d1;
  position: absolute;
  inset: 0 0 auto auto;
  z-index: 1;
  appearance: none;
  width: 24px;
  height: 24px;
  margin: 0;
  border: 0;
  border-top-right-radius: var(--radius);
  clip-path: polygon(0 0, 100% 0, 100% 100%);
  background: var(--comment-selection-color) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='m12.25 9 2.7 2.7 4.4-4.4' fill='none' stroke='white' stroke-opacity='.9' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center / 24px 24px no-repeat;
  cursor: pointer;
}
[data-comment-card-actions] > input[type="checkbox"]:checked {
  --comment-selection-color: var(--selected, #353535);
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='m12.25 9 2.7 2.7 4.4-4.4' fill='none' stroke='white' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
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
[data-comment-card-actions] > input[type="checkbox"]:checked {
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

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function buildPreviewCommentDocument(
  doc: string,
  title: string,
  options: NewTabCommentWrapperOptions,
  assets: PreviewCommentDocumentAssets,
): string {
  const safeTitle = escapeHtmlAttribute(title || 'Preview');
  const sandbox = options.sharePreview ? 'allow-same-origin' : ['allow-scripts', options.allowModals && 'allow-modals', options.allowDownloads && 'allow-downloads']
    .filter(Boolean).join(' ');
  const avatarUrl = options.currentAuthor?.avatarUrl;
  const parsedAvatarUrl = avatarUrl && typeof window !== 'undefined'
    ? URL.parse(avatarUrl, window.location.href)
    : null;
  const config = safeJson({
    sharePreview: options.sharePreview === true,
    parentToolbar: options.parentToolbar === true,
    token: options.token,
    channelName: options.channelName,
    filePath: options.filePath,
    currentMemberId: options.currentMemberId ?? null,
    currentAuthor: {
      authorDisplayName: options.currentAuthor?.displayName,
      authorAvatarUrl: parsedAvatarUrl?.href ?? avatarUrl,
    },
    labels: options.labels,
  });
  const commentsToggle = `<button id="comments-toggle" type="button" aria-pressed="false" aria-expanded="false" aria-controls="panel">
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="${assets.icons.comment}" /></svg>
    <span id="comments-count" aria-hidden="true" hidden></span>
  </button>`;
  const header = options.parentToolbar
    ? `<div hidden>${commentsToggle}</div>`
    : assets.header?.(safeTitle, commentsToggle);
  return `<!doctype html>
<html lang="${options.sharePreview ? 'zh-CN' : 'en'}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #fff;
      --bg-panel: #fafafa;
      --bg-subtle: #ededed;
      --border: #dbdbdb;
      --border-soft: #ededed;
      /* Match the main workspace's content-pane divider token. */
      --content-divider: color-mix(in srgb, var(--border) 45%, transparent);
      --border-strong: #bdbdbd;
      --material-separator: rgba(73, 73, 73, 0.18);
      --text: #494949;
      --text-muted: #5c5c5c;
      --text-faint: #bdbdbd;
      --accent: #353535;
      --accent-contrast: #fafafa;
      --comment-accent: #d96a46;
      --green: #00aa54;
      --danger: #f04142;
      --danger-bg: #fff0f0;
      --radius-xs: 2px;
      --radius-sm: 4px;
      --radius: 8px;
      --glass-regular: rgba(250, 250, 250, 0.66);
      --glass-backdrop: blur(28px) saturate(1.8);
      --shadow-lg: 0 24px 60px rgba(28, 27, 26, 0.16), 0 8px 16px rgba(28, 27, 26, 0.07);
    }
    * { box-sizing:border-box; }
    html,body { margin:0; width:100%; height:100%; overflow:hidden; color:var(--text); font:13px/1.45 ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; background:#f5f4f2; }
    button,textarea { font:inherit; color:inherit; }
    body { display:flex; flex-direction:column; }
    .app { position:relative; display:flex; flex:1; width:100%; min-height:0; overflow:hidden; }
    .stage { position:relative; flex:1 1 auto; min-width:0; height:100%; overflow:hidden; }
    iframe { display:block; width:100%; height:100%; border:0; background:#fff; }
    iframe[data-replay-id][aria-hidden="true"] { position:absolute; inset:0; mask-image:${pendingCommentPreviewMask}; pointer-events:none; }
    .toolbar { z-index:45; }
    #comments-toggle { font-size:12px; line-height:1; }
    .toolbar #comments-toggle { display:inline-flex; min-width:40px; height:40px; align-items:center; justify-content:center; gap:6px; padding:0 8px; border-radius:20px; cursor:pointer; }
    #comments-toggle svg { display:block; width:16px; height:16px; flex-shrink:0; }
    .toolbar #comments-toggle svg { width:20px; height:20px; }
    #comments-count { font-variant-numeric:tabular-nums; }
    .panel { --comment-panel-inset:12px; position:relative; z-index:25; flex:0 0 320px; min-width:0; height:100%; overflow:hidden; border-left:1px solid var(--content-divider); border-radius:0; background:var(--bg); box-shadow:none; }
    .panel:not([hidden]) { display:flex; flex-direction:column; }
    .panel-head { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:10px var(--comment-panel-inset); border-bottom:1px solid var(--content-divider); }
    .panel-heading { display:flex; flex-direction:column; gap:2px; min-width:0; }
    .panel-title { display:inline-flex; min-width:0; align-items:center; gap:7px; color:var(--text); font-size:14px; font-weight:600; line-height:125%; }
    .panel-title svg { width:15px; height:15px; flex:0 0 auto; }
    .panel-title span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .panel-unresolved { padding-inline-start:22px; color:var(--text-muted); font-size:11px; line-height:16px; overflow-wrap:anywhere; }
    .panel-close { display:inline-flex; width:26px; height:26px; flex:0 0 auto; align-items:center; justify-content:center; padding:0; border:1px solid transparent; border-radius:var(--radius-sm); background:transparent; color:var(--text-muted); cursor:pointer; }
    .panel-close:hover { border-color:var(--border); background:var(--bg-subtle); color:var(--text); }
    .panel-close svg { width:14px; height:14px; }
    .panel-controls { display:flex; flex:0 0 auto; align-items:center; gap:6px; padding:8px var(--comment-panel-inset); }
    .panel-search { display:inline-flex; min-width:0; min-height:30px; flex:1 1 auto; align-items:center; gap:6px; padding:0 8px; border:1px solid var(--border); border-radius:var(--radius-sm); background:var(--bg); }
    .panel-search-icon { display:inline-flex; flex:0 0 auto; align-items:center; color:var(--text-muted); }
    .panel-search-icon svg { width:15px; height:15px; }
    .panel-search input { min-width:0; flex:1 1 auto; padding:4px 0; border:0; outline:0; background:transparent; color:var(--text); font:inherit; font-size:12px; }
    .panel-search input::placeholder { color:var(--text-faint); }
    .panel-menu-wrap { position:relative; display:inline-flex; flex:0 0 auto; }
    .panel-menu-toggle { display:inline-flex; width:30px; height:30px; align-items:center; justify-content:center; padding:0; border:1px solid transparent; border-radius:var(--radius-sm); background:transparent; color:var(--text-muted); cursor:pointer; }
    .panel-menu-toggle:hover, .panel-menu-toggle[aria-expanded="true"] { border-color:var(--border); background:var(--bg-subtle); color:var(--text); }
    .panel-menu-toggle svg { width:16px; height:16px; }
    .panel-menu {
      position: absolute;
      top: calc(100% + 4px);
      inset-inline-end: 0;
      z-index: 30;
      inline-size: max-content;
      min-inline-size: 180px;
      padding: 4px;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--bg-panel);
      box-shadow: var(--shadow-md, 0 8px 24px rgb(0 0 0 / 12%));
    }
    .panel-menu button {
      box-sizing: border-box;
      display: grid;
      grid-template-columns: 15px minmax(0, 1fr);
      align-items: center;
      column-gap: 10px;
      width: 100%;
      min-height: 34px;
      padding: 4px 10px;
      border: 0;
      border-radius: var(--radius-sm);
      background: transparent;
      color: var(--text);
      font-family: inherit;
      font-size: 13px;
      font-weight: 400;
      line-height: 20px;
      text-align: start;
      cursor: pointer;
    }
    .panel-menu button:hover:not(:disabled) {
      background: var(--bg-subtle);
    }
    .panel-menu button:focus-visible {
      outline: 2px solid var(--text-soft, var(--text-muted));
      outline-offset: -2px;
    }
    .panel-menu button:disabled {
      opacity: .45;
      cursor: default;
    }
    .panel-menu button > svg {
      width: 15px;
      height: 15px;
      color: var(--text-muted);
      visibility: hidden;
    }
    .panel-menu button[aria-checked="true"] > svg {
      visibility: visible;
    }
    .panel-menu[hidden] { display: none; }
    .panel-menu-sep { display:block; block-size:0.5px; margin:4px 10px; background:var(--border-soft); }
    .panel-summary { display:flex; flex:0 0 auto; align-items:center; justify-content:flex-end; padding:6px var(--comment-panel-inset); color:var(--text-muted); font-size:12px; }
    .panel-status { flex:0 0 auto; margin:8px var(--comment-panel-inset) 0; padding:6px 8px; border-radius:var(--radius-sm); background:var(--bg-subtle); font-size:12px; }
    .panel-status:empty { display:none; }
    .comment-save-toast { position:absolute; z-index:60; top:16px; left:50%; transform:translateX(-50%); max-width:min(480px,calc(100% - 32px)); padding:10px 14px; border-radius:999px; background:rgb(31 35 40 / 78%); color:#fff; font-size:13px; line-height:1.4; box-shadow:0 4px 12px rgb(0 0 0 / 18%); pointer-events:none; }
    .comment-save-toast:empty { display:none; }
    .empty { padding:28px 8px; text-align:center; color:var(--text-muted); font-size:13px; }
    .comment-card { position:relative; border:1px solid var(--border-soft); border-radius:var(--radius); color:var(--text); cursor:pointer; }
    .comment-card-copy { color:var(--text); font-size:13px; line-height:1.45; }
    .comment-card-footer { display:flex; min-width:0; min-height:24px; align-items:center; gap:8px; }
    .comment-card-anchor { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .comment-card-replies { display:inline-flex; flex-shrink:0; align-items:center; gap:4px; white-space:nowrap; }
    .comment-card-replies svg { width:12px; height:12px; }
    .comment-selection { display:flex; flex:0 0 auto; align-items:center; justify-content:space-between; padding:8px var(--comment-panel-inset); border-top:1px solid var(--content-divider); }
    .comment-selection[hidden] { display:none; }
    button:disabled { cursor:not-allowed; opacity:.45; }
    .pins { position:absolute; inset:0; pointer-events:none; }
    .pins[hidden] { display:none; }
    .comment-saved-pin {
      position:absolute;
      z-index:15;
      padding:0;
      border:3px solid #fff;
      border-radius:50%;
      background:transparent;
      color:#fff;
      font-size:13px;
      font-weight:650;
      line-height:1;
      overflow:hidden;
      box-shadow:0 10px 22px rgb(33 24 18 / 22%);
      pointer-events:auto;
      cursor:pointer;
      transform:translate(-50%,-50%);
    }
    .comment-saved-pin:active { transform:translate(-50%,-50%); }
    .comment-saved-pin[data-status="resolved"] { filter:saturate(.45); opacity:.78; }
    .comment-pin-avatar { position:relative; display:grid; place-items:center; width:100%; height:100%; }
    .comment-user-avatar-image { position:absolute; inset:0; width:100%; height:100%; display:block; object-fit:cover; }
    .comment-user-avatar-image[hidden] { display:none; }
    .hover-box { position:absolute; z-index:14; display:none; border:1px dashed #1677ff; background:transparent; pointer-events:none; }
    .hover-box.selected { border-width:2px; }
    .hover-label { position:absolute; left:0; bottom:100%; max-width:260px; padding:2px 6px; overflow:hidden; border-radius:4px 4px 0 0; background:#1677ff; color:#fff; white-space:nowrap; text-overflow:ellipsis; font-size:11px; }
    .comment-popover {
      position:absolute;
      z-index:40;
      display:flex;
      flex-direction:column;
      overflow:hidden;
      padding:10px;
      border:1px solid var(--material-separator);
      border-radius:var(--radius);
      background:var(--glass-regular);
      -webkit-backdrop-filter:var(--glass-backdrop);
      backdrop-filter:var(--glass-backdrop);
      box-shadow:var(--shadow-lg);
    }
    .comment-popover[hidden] { display:none; }
    .comment-saved-pin[data-comment-location="reference"] { border-style:dashed; opacity:.75; }
    .comment-delete-dialog {
      box-sizing:border-box; width:360px; max-width:calc(100% - 48px);
      max-height:calc(100% - 48px); margin:auto; padding:24px;
      border:0; border-radius:12px; background:var(--bg); color:var(--text);
      box-shadow:var(--shadow-lg);
    }
    .comment-delete-dialog::backdrop { background:rgb(32 32 32 / 42%); }
    .comment-delete-dialog h2 { margin:0 0 16px; font-size:16px; font-weight:600; }
    .comment-delete-dialog p { margin:0 0 16px; font-size:13px; color:var(--text-muted); }
    .comment-delete-actions {
      display:grid; grid-auto-flow:column; grid-auto-columns:minmax(80px, 1fr);
      width:fit-content; margin-left:auto; gap:8px;
    }
    .comment-delete-actions button {
      height:36px; padding:0 12px; border:1px solid var(--border);
      border-radius:999px; background:var(--bg); color:var(--text); cursor:pointer;
    }
    .comment-delete-actions button[type="submit"] {
      border-color:var(--accent); background:var(--accent); color:var(--accent-contrast);
    }
    .comment-popover-composer-wrap { display:flex; flex:1 1 auto; min-height:0; flex-direction:column; overflow-y:auto; }
    .comment-popover-body { flex:1 1 auto; min-height:0; overflow:auto; }
    .comment-popover-composer-wrap > .comment-popover-body { flex:0 0 auto; min-height:auto; overflow:visible; }
    .comment-popover-composer > .comment-popover-titlebar { flex:0 0 auto; }
    .comment-popover-titlebar { display:flex; flex:0 0 auto; align-items:center; gap:8px; min-height:24px; margin:-2px 0 8px; }
    .comment-popover-drag-handle { display:inline-flex; width:22px; height:24px; flex:0 0 auto; align-items:center; justify-content:center; padding:0; border:0; border-radius:var(--radius-sm); background:transparent; color:var(--text-muted); cursor:grab; touch-action:none; }
    .comment-popover-drag-handle:hover { background:var(--bg-subtle); color:var(--text); }
    .comment-popover-drag-handle:active { cursor:grabbing; }
    .comment-popover-drag-handle span { width:12px; height:16px; background-image:radial-gradient(currentColor 1.3px,transparent 1.4px); background-position:0 0; background-size:6px 5px; }
    .comment-popover-dragging .comment-popover-drag-handle { cursor:grabbing; }
    .comment-popover-title { min-width:0; flex:1 1 auto; overflow:hidden; color:var(--text); font-size:12px; font-weight:650; line-height:1.25; text-overflow:ellipsis; white-space:nowrap; }
    .comment-popover-section { min-width:0; }
    .comment-popover-section-params { display:grid; gap:8px; }
    .comment-popover-meta-line { display:flex; min-width:0; align-items:center; gap:8px; }
    .comment-popover-meta-avatar,.comment-popover-reply-avatar { position:relative; display:inline-flex; flex:0 0 auto; align-items:center; justify-content:center; border-radius:50%; color:#fff; font-weight:600; overflow:hidden; }
    .comment-popover-meta-avatar { width:24px; height:24px; font-size:13px; font-weight:650; line-height:1; }
    .comment-popover-reply-avatar { width:24px; height:24px; font-size:10px; }
    .comment-popover-meta-author,.comment-popover-reply-author { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--text); font-weight:600; }
    .comment-popover-meta-author { font-size:13px; line-height:1.25; }
    .comment-popover-reply-author { font-size:12px; line-height:1.25; }
    .comment-popover-meta-time,.comment-popover-reply-time { flex:0 0 auto; margin-left:2px; font-size:11px; line-height:1.25; white-space:nowrap; }
    .comment-popover-meta-time { color:var(--text-muted); }
    .comment-popover-reply-time { color:var(--text-faint); }
    .comment-popover-existing-note { min-width:0; color:var(--text); font-size:13px; line-height:1.5; overflow-wrap:anywhere; white-space:pre-wrap; }
    .comment-popover-replies { display:grid; gap:0; }
    .comment-popover-reply-item { position:relative; min-width:0; color:var(--text); font-size:12px; line-height:1.45; }
    .comment-popover-reply-meta { display:flex; min-width:0; align-items:center; gap:6px; }
    .comment-popover-reply-note { min-width:0; color:var(--text); overflow-wrap:anywhere; white-space:pre-wrap; }
    .comment-popover textarea { border:1px solid var(--border); border-radius:var(--radius-sm); outline:none; background:var(--bg); }
    .comment-popover textarea:focus { border-color:#a3a3a3; }
    .comment-popover-reply-send { display:inline-flex; width:28px; height:28px; align-items:center; justify-content:center; padding:0; border:0; border-radius:var(--radius-xs); background:var(--accent); color:var(--accent-contrast,#fff); cursor:pointer; }
    .comment-popover-reply-send:hover:not(:disabled) { opacity:.88; }
    .comment-popover-reply-send:disabled { opacity:.4; cursor:not-allowed; }
    .comment-popover-actions { display:flex; flex:0 0 auto; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:8px; margin-top:8px; padding:8px 0; }
    .comment-popover-actions button { min-height:30px; padding:4px 10px; border:1px solid var(--border); border-radius:var(--radius-sm); background:var(--bg); color:var(--text); box-shadow:0 1px 2px rgb(15 23 42 / 5%); cursor:pointer; }
    .comment-popover-actions button:hover:not(:disabled) { border-color:var(--border-strong); background:var(--bg-subtle); }
    .comment-popover-actions button.primary { border-color:var(--accent); background:var(--accent); color:var(--accent-contrast); }
    .comment-popover-actions button.primary:hover:not(:disabled) { background:#202020; }
    .comment-popover button > svg { display:block; flex:0 0 auto; }
    .comment-popover-reply-send > svg { width:14px; height:14px; }
    ${COMMENT_APPEARANCE_CSS}
    ${assets.overlayButtonCss}
    /* Standalone frames do not inherit the host's button tooltip stylesheet. */
    .od-tooltip-layer {
      max-width:min(260px, calc(100vw - 16px)); padding:5px 8px; border:1px solid var(--material-separator);
      border-radius:var(--radius-sm); background:rgba(250,250,250,.85); backdrop-filter:blur(40px) saturate(1.6);
      box-shadow:0 1px 2px rgb(28 27 26 / 5%), 0 1px 3px rgb(28 27 26 / 4%);
      color:rgba(32,32,32,.92); font-size:12px; font-weight:500; line-height:1.2; overflow-wrap:anywhere;
    }
    ${options.parentToolbar ? "" : assets.headerStyles ?? ""}
    .share-draft-pin {
      position:absolute; width:32px; height:32px; border:3px solid #fff;
      border-radius:50% 50% 50% 10px; background:var(--comment-accent);
      box-shadow:0 10px 22px rgb(33 24 18 / 22%);
      transform:translate(-50%,-50%);
    }
    .comment-preview-attachments { display:flex; flex-wrap:wrap; gap:8px; padding:6px 0; }
    .comment-preview-attachments img { display:block; width:64px; height:48px; object-fit:cover; border-radius:var(--radius-sm); }
    .comment-popover .comment-preview-attachments { padding-inline-start:32px; }
    /* Keep 800px for a shared artifact before docking comments to its right. */
    @media (max-width: ${options.sharePreview ? 'calc(800px + 320px)' : '720px'}) {
      .app { flex-direction:column; }
      .stage { height:auto; min-height:0; }
      .panel { flex:0 0 min(220px, 44vh); width:100%; height:auto; border-left:0; border-top:1px solid var(--content-divider); }
    }
  </style>
  <script data-od-preview-scrollbars>${assets.scrollbarsScript ?? ''}</script>
</head>
<body>
  ${header ?? ""}
  <main class="app" id="app" data-comments-open="false">
    <section class="stage" id="stage" aria-label="${safeTitle}">
      <iframe id="preview" title="${safeTitle}" sandbox="${sandbox}" srcdoc="${escapeHtmlAttribute(doc)}"></iframe>
      <div class="hover-box" id="hover-box"><div class="hover-label" id="hover-label"></div></div>
      <div class="pins" id="pins" hidden></div>
      ${header ? "" : `<div class="toolbar" data-preview-overlay-toolbar="">${commentsToggle.replace('<button ', '<button data-preview-overlay-button="" ')}</div>`}
      <section class="comment-popover comment-popover-composer" id="comment-popover" role="dialog" aria-modal="false" hidden>
        <div class="comment-popover-titlebar">
          <button class="comment-popover-drag-handle" id="comment-popover-drag" type="button"><span aria-hidden="true"></span></button>
          <span class="comment-popover-title" id="comment-popover-title"></span>
          <span class="comment-popover-header-actions">
            <span class="comment-popover-header-actions" id="comment-popover-actions"></span>
            <button data-comment-action="" id="comment-popover-close" type="button"></button>
          </span>
        </div>
        <div class="comment-popover-composer-wrap">
          <div class="comment-popover-body" id="comment-popover-body"></div>
        </div>
      </section>
      <div class="comment-save-toast" id="comment-save-toast" role="status"></div>
    </section>
      <aside class="panel" id="panel" data-comment-panel hidden>
      <header class="panel-head">
        <div class="panel-heading">
          <div class="panel-title">
            <span id="panel-title-icon" aria-hidden="true"></span>
            <span id="panel-title"></span>
          </div>
          <span class="panel-unresolved" id="panel-unresolved-count"></span>
        </div>
        <button class="panel-close" id="panel-close" type="button" data-comment-action=""></button>
      </header>
      <div class="panel-controls">
        <label class="panel-search">
          <span class="panel-search-icon" id="comment-search-icon" aria-hidden="true"></span>
          <input id="comment-search" type="search" autocomplete="off" />
        </label>
        <span class="panel-menu-wrap" id="sort-menu-wrap">
          <button class="panel-menu-toggle" id="sort-menu-toggle" type="button" data-comment-action="" aria-haspopup="menu" aria-expanded="false"></button>
          <div class="panel-menu" id="sort-menu" role="menu" hidden></div>
        </span>
      </div>
      <div class="panel-summary"><span id="visible-comment-count"></span></div>
      <div class="panel-status" id="status" role="status" aria-live="polite"></div>
        <div class="list" id="comment-list" data-comment-list></div>
      <div class="comment-selection" id="comment-selection" hidden></div>
    </aside>
  </main>
  ${options.parentToolbar ? "" : assets.fullscreenScript ?? ""}
  <script data-od-new-tab-comments>
  (function(){
    "use strict";
    var CONFIG = ${config};
    var permissionsFor = ${commentCapabilities.toString()};
    var filterThreads = ${visibleCommentThreads.toString()};
    var cardTime = ${formatCommentTime.toString()};
    var createPreview = ${createCommentPreviewLifecycle.toString()};
    var focusLabel = ${commentFocusLabel.toString()};
    var recoveryKey = ${recoveredCommentDisplayKey.toString()};
    var recoverEvidence = ${recoveredCommentEvidence.toString()};
    var targetRecovery = ${commentTargetRecovery.toString()};
    var recoveryScope = null;
    var sourceRevision = null;
    var recoveredMarkers = new Map();
    var hostOrigin = window.origin;
    var app = document.getElementById("app");
    var stage = document.getElementById("stage");
    var frame = document.getElementById("preview");
    var pinsEl = document.getElementById("pins");
    var hoverBox = document.getElementById("hover-box");
    var hoverLabel = document.getElementById("hover-label");
    var panel = document.getElementById("panel");
    var panelTitle = document.getElementById("panel-title");
    var panelTitleIcon = document.getElementById("panel-title-icon");
    var panelClose = document.getElementById("panel-close");
    var panelUnresolvedCount = document.getElementById("panel-unresolved-count");
    var searchIcon = document.getElementById("comment-search-icon");
    var searchInput = document.getElementById("comment-search");
    var sortMenuWrap = document.getElementById("sort-menu-wrap");
    var sortMenuToggle = document.getElementById("sort-menu-toggle");
    var sortMenu = document.getElementById("sort-menu");
    var visibleCommentCount = document.getElementById("visible-comment-count");
    var listEl = document.getElementById("comment-list");
    (${installCommentCardTooltips.toString()})(listEl);
    var selectionBar = document.getElementById("comment-selection");
    var statusEl = document.getElementById("status");
    var saveToast = document.getElementById("comment-save-toast");
    var saveToastTimer;
    var toggle = document.getElementById("comments-toggle");
    var countEl = document.getElementById("comments-count");
    var popover = document.getElementById("comment-popover");
    var popoverTitle = document.getElementById("comment-popover-title");
    var popoverActions = document.getElementById("comment-popover-actions");
    var popoverBody = document.getElementById("comment-popover-body");
    var popoverComposerWrap = popoverBody.parentElement;
    var popoverClose = document.getElementById("comment-popover-close");
    var popoverDrag = document.getElementById("comment-popover-drag");
    var comments = [];
    var liveTargets = Object.create(null);
    var verifiedCommentTargets = Object.create(null);
    var commentMode = false;
    var searchQuery = "";
    var sortMode = "newest";
    var resolvedOnly = false;
    var filterRelatedToMe = false;
    var onlyCurrentPage = true;
    var sortMenuOpen = false;
    var connected = false;
    var activeCommentId = null;
    var hoveredCommentId = null;
    var focusRequest = null;
    var originalFrame = frame;
    var visibleFrame = frame;
    var replayLoading = false;
    var preview = createPreview({
      requestId:requestId,
      canReplay:function(comment) {
        return Boolean(originalFrame.srcdoc && (!CONFIG.sharePreview || shareAnchorBridge) && comment.filePath === CONFIG.filePath);
      },
      render:renderPreview,
      abort:function(id) { sendFrame("od:comment-focus-cancel", { requestId:id }); },
      timedOut:function() {
        showLocationNotice("anchorUnavailable");
        render();
      }
    });
    var currentSlideIndex = null;
    var currentPageId = null;
    var hiddenCommentIds = new Set();
    var selectedCommentIds = new Set();
    var currentTarget = null;
    var sharePositions = new Map();
    var contentOrigins = new Map();
    var pinSession = null;
    var lastPinPayload = null;
    var shareAnchorBridge = false;
    var shareAnchorScroll = { x:0, y:0 };
    var fileDrafts = new Map();
    var newDraft = "";
    var drafts = Object.create(null);
    var editDraft = null;
    var busy = Object.create(null);
    var pending = Object.create(null);
    var capabilities = permissionsFor({});
    var channel = null;
    var composingNew = false;
    var composingReply = false;
    var popoverResizeObserver = null;
    var popoverPositionFrame = 0;
    var POPOVER_PAD = 14;
    var POPOVER_GAP = 6;
    var POPOVER_DEFAULT_WIDTH = 320;
    var POPOVER_EXPANDED_ESTIMATED_HEIGHT = 320;

    function el(tag, className, text) {
      var node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }
    function cleanString(value, max) {
      return typeof value === "string" && value.length <= max ? value : "";
    }
    function finite(value) {
      return typeof value === "number" && Number.isFinite(value);
    }
    function safePosition(value) {
      if (!value || !finite(value.x) || !finite(value.y) || !finite(value.width) || !finite(value.height)) return null;
      if (Math.abs(value.x) > 1000000 || Math.abs(value.y) > 1000000 || value.width < 0 || value.height < 0 || value.width > 1000000 || value.height > 1000000) return null;
      var position = { x:value.x, y:value.y, width:value.width, height:value.height };
      if (finite(value.mx) && finite(value.my) && Math.abs(value.mx) <= 1000000 && Math.abs(value.my) <= 1000000) {
        position.mx = value.mx;
        position.my = value.my;
      }
      var contentPoint = safePoint(value.contentPoint);
      if (contentPoint) {
        var containerSelector = cleanString(value.contentPoint.containerSelector, 1024);
        if (containerSelector) contentPoint.containerSelector = containerSelector;
        var documentPoint = safePoint(value.contentPoint.documentPoint);
        if (documentPoint) contentPoint.documentPoint = documentPoint;
        var viewportWidth = value.contentPoint.viewportWidth;
        if (finite(viewportWidth) && viewportWidth > 0 && viewportWidth <= 1000000) contentPoint.viewportWidth = viewportWidth;
        var viewportHeight = value.contentPoint.viewportHeight;
        if (finite(viewportHeight) && viewportHeight > 0 && viewportHeight <= 1000000) contentPoint.viewportHeight = viewportHeight;
        var flowAnchor = value.contentPoint.flowAnchor;
        var flowSelector = cleanString(flowAnchor?.selector, 1024);
        if (containerSelector && flowSelector && finite(flowAnchor.y) && Math.abs(flowAnchor.y) <= 1000000
          && finite(flowAnchor.height) && flowAnchor.height > 0 && flowAnchor.height <= 1000000) {
          contentPoint.flowAnchor = { selector:flowSelector, y:flowAnchor.y, height:flowAnchor.height };
        }
        var region = value.contentPoint.region;
        if (region && ["section","article","div"].includes(region.tag) && cleanString(region.heading, 160).trim()
          && [region.x, region.y].every(function(n){ return finite(n) && n >= 0 && n <= 1; })) {
          contentPoint.region = { tag:region.tag, heading:region.heading, x:region.x, y:region.y };
        }
        if (!contentPoint.region && (region || value.contentPoint.unverified === true)) contentPoint.unverified = true;
        position.contentPoint = contentPoint;
      }
      if (typeof value.anchorId === "string" && /^[a-zA-Z0-9_:.~-]{1,180}$/.test(value.anchorId)) {
        position.anchorId = value.anchorId;
      }
      if (typeof value.containerId === "string" && /^[a-zA-Z0-9_:.~-]{1,180}$/.test(value.containerId)) position.containerId = value.containerId;
      var path = value.containerPath;
      if (Array.isArray(path) && path.length > 1 && path.length <= 24 && path.at(-1) === position.containerId
        && new Set(path).size === path.length && path.every(function(key){ return typeof key === "string" && /^[a-zA-Z0-9_:.~-]{1,180}$/.test(key); })) {
        position.containerPath = path.slice();
      }
      ["semantics", "presentation", "reference", "homePoint"].forEach(function(key) {
        var field = value[key];
        if (field && typeof field === "object" && JSON.stringify(field).length <= 36000) position[key] = field;
      });
      var evidence = value.artifactAnchor;
      if (/^auto_[0-9a-f]{16}$/.test(position.anchorId) && evidence?.target && evidence.view
        && (!evidence.display || Array.isArray(evidence.display.steps))
        && JSON.stringify(evidence).length <= 256000) position.artifactAnchor = evidence;
      var notice = value.noticePresentation;
      if (cleanString(notice?.markup, 12000) && (notice.top === undefined || (finite(notice.top) && Math.abs(notice.top) <= 10000))) {
        position.noticePresentation = { markup:notice.markup, top:notice.top,
          anchorPath:cleanString(notice.anchorPath, 1024) || undefined,
          feedbackKind:notice.feedbackKind, placement:notice.placement, geometry:notice.geometry };
      }
      if (typeof value.pageId === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value.pageId)) {
        position.pageId = value.pageId;
        var point = value.pagePoint;
        if (point && finite(point.x) && finite(point.y)
          && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1) {
          position.pagePoint = { x:point.x, y:point.y };
        }
      }
      return position;
    }
    function safePoint(value) {
      if (!value || !finite(value.x) || !finite(value.y)) return null;
      if (Math.abs(value.x) > 1000000 || Math.abs(value.y) > 1000000) return null;
      return { x:value.x, y:value.y };
    }
    function safeStyle(value) {
      if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
      var keys = ["color","backgroundColor","fontSize","fontWeight","lineHeight","textAlign","fontFamily","paddingTop","paddingRight","paddingBottom","paddingLeft","borderRadius"];
      var style = {};
      var hasValue = false;
      keys.forEach(function(key) {
        var raw = value[key];
        if (raw === undefined || raw === null) return;
        if (typeof raw !== "string" || raw.length > 512) return;
        style[key] = raw;
        hasValue = true;
      });
      return hasValue ? style : undefined;
    }
    function safeTarget(value) {
      if (!value) return null;
      var position = safePosition(value.position);
      var hoverPoint = safePoint(value.hoverPoint);
      var elementId = cleanString(value.elementId, 512);
      var selector = cleanString(value.selector, 4096);
      if (!position || !elementId || (!selector && value.locationKind !== "reference")) return null;
      return {
        filePath:CONFIG.filePath,
        locationKind:value.locationKind,
        elementId:elementId,
        selector:selector,
        label:cleanString(value.label, 512),
        text:cleanString(value.text, 4000),
        position:position,
        hoverPoint:hoverPoint || undefined,
        ...(CONFIG.sharePreview ? { savedPosition:value.savedPosition, savedSelector:value.savedSelector } : {}),
        htmlHint:cleanString(value.htmlHint, 8000),
        style:safeStyle(value.style),
        selectionKind:value.selectionKind === "pod" ? "pod" : "element",
        slideIndex:typeof value.slideIndex === "number" && Number.isInteger(value.slideIndex) && value.slideIndex >= 0 ? value.slideIndex : undefined
      };
    }
    function safeStatus(value) {
      return value === "open"
        || value === "attached"
        || value === "applying"
        || value === "needs_review"
        || value === "resolved"
        || value === "failed"
        ? value
        : "open";
    }
    function safeComment(value) {
      if (!value || typeof value !== "object" || (value.filePath !== CONFIG.filePath && !CONFIG.sharePreview)) return null;
      var position = safePosition(value.position);
      var id = cleanString(value.id, 512);
      if (!id || !position) return null;
      var permissions = permissionsFor(capabilities, {
        canChangeStatus:!value.parentId && value.canChangeStatus !== false,
        canEdit:value.canEdit === true,
        canDelete:value.canDelete === true,
        canSend:value.canSend === true
      });
      return {
        id:id,
        filePath:value.filePath,
        elementId:cleanString(value.elementId, 512),
        selector:cleanString(value.selector, 4096),
        label:cleanString(value.label, 512),
        text:cleanString(value.text, 4000),
        position:position,
        htmlHint:cleanString(value.htmlHint, 8000),
        note:cleanString(value.note, 20000),
        status:safeStatus(value.status),
        createdAt:finite(value.createdAt) ? value.createdAt : 0,
        updatedAt:finite(value.updatedAt) ? value.updatedAt : 0,
        sortKey:finite(value.sortKey) ? value.sortKey : undefined,
        taskPinNumber:finite(value.taskPinNumber) ? value.taskPinNumber : undefined,
        targetType:cleanString(value.targetType, 128),
        canChangeStatus:permissions.canChangeStatus,
        canSend:permissions.canSend,
        canEdit:permissions.canEdit,
        slideIndex:typeof value.slideIndex === "number" && Number.isInteger(value.slideIndex) && value.slideIndex >= 0 ? value.slideIndex : undefined,
        parentId:cleanString(value.parentId, 512) || undefined,
        rootCommentId:cleanString(value.rootCommentId, 512) || undefined,
        authorMemberId:cleanString(value.authorMemberId, 512) || undefined,
        authorDisplayName:cleanString(value.authorDisplayName, 512) || undefined,
        authorAvatarUrl:cleanString(value.authorAvatarUrl, 65536) || undefined,
        pinAvatarDataUrl:!CONFIG.sharePreview && typeof value.pinAvatarDataUrl === "string"
          ? (/^data:image\\/png;base64,[A-Za-z0-9+/=]+$/.test(cleanString(value.pinAvatarDataUrl, 45000)) ? value.pinAvatarDataUrl : "")
          : undefined,
        pinAvatarPending:!CONFIG.sharePreview && value.pinAvatarPending === true,
        authorAvatarColor:cleanString(value.authorAvatarColor, 128) || undefined,
        previewAttachments:CONFIG.sharePreview && Array.isArray(value.previewAttachments)
          ? value.previewAttachments.filter(function(attachment) {
            if (typeof attachment?.url !== "string") return false;
            var url = URL.parse(attachment.url, document.baseURI);
            return url && url.origin === hostOrigin
              && new RegExp("/api/workspaces/[^/]+/blobs/[0-9a-f]{64}$").test(url.pathname);
          })
          : [],
        canDelete:permissions.canDelete
      };
    }
    function postHost(type, payload) {
      if (!channel && !CONFIG.sharePreview) return;
      var message = payload && typeof payload === "object" ? payload : {};
      message.type = type;
      message.token = CONFIG.token;
      message.channel = CONFIG.channelName;
      message.origin = hostOrigin;
      if (CONFIG.sharePreview) window.parent.postMessage(message, hostOrigin);
      else try { channel.postMessage(message); } catch (_) {}
    }
    function requestId() {
      try {
        if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
      } catch (_) {}
      return "ntc-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
    }
    function showLocationNotice(label) {
      if (!label && !saveToast.hasAttribute("data-location")) return;
      saveToast.toggleAttribute("data-location", Boolean(label));
      clearTimeout(saveToastTimer);
      saveToast.textContent = "";
      if (!label) return;
      var fallback = { anchorUnavailable:"Couldn’t find this comment’s location.",
        anchorTargetRemoved:"The content this comment referred to was deleted.", anchorReferenceArea:"Couldn’t confirm the exact location." };
      saveToast.textContent = CONFIG.labels[label === "anchorReferenceArea" ? "referenceArea" : label] || fallback[label];
      saveToastTimer = setTimeout(function(){ saveToast.textContent = ""; }, 4000);
    }
    function setStatus(message, isError) {
      if (!isError && message === CONFIG.labels.saved && message) {
        statusEl.textContent = "";
        delete saveToast.dataset.location;
        saveToast.textContent = message;
        clearTimeout(saveToastTimer);
        saveToastTimer = setTimeout(function() { saveToast.textContent = ""; }, 2200);
        return;
      }
      statusEl.textContent = message || "";
      statusEl.style.color = isError ? "#b42318" : "#067647";
    }
    function isUnresolved(comment) {
      return comment.status !== "resolved";
    }
    function rootId(comment) {
      return comment.rootCommentId || comment.parentId || comment.id;
    }
    function repliesFor(comment) {
      return comments.filter(function(item) {
        return !!item.parentId && rootId(item) === comment.id;
      });
    }
    function topLevel() {
      return comments.filter(function(comment) { return !comment.parentId; });
    }
    function normalizedMemberId(value) {
      return String(value || "").trim().toLowerCase();
    }
    function visibleComments() {
      return filterThreads(onlyCurrentPage ? comments.filter(function(comment) {
        return comment.filePath === CONFIG.filePath;
      }) : comments, comments, {
        searchQuery:searchQuery, sortMode:sortMode, resolvedOnly:resolvedOnly,
        relatedMemberId:filterRelatedToMe ? CONFIG.currentMemberId : null,
        number:function(comment) { return comment.taskPinNumber; },
        author:commentAuthorName,
        target:function(comment) { return comment.targetType; }
      });
    }
    function unresolvedCount() {
      return comments.filter(function(comment) {
        return !comment.parentId
          && isUnresolved(comment)
          && (!onlyCurrentPage || comment.filePath === CONFIG.filePath);
      }).length;
    }
    function clearFilteredComment() {
      if (activeCommentId && !visibleComments().some(function(comment) { return comment.id === activeCommentId; })) {
        closePopover();
      }
    }
    function findComment(id) {
      if (!id) return null;
      for (var index = 0; index < comments.length; index += 1) {
        if (comments[index].id === id) return comments[index];
      }
      return null;
    }
    function sendFrame(type, payload) {
      if (CONFIG.sharePreview) {
        if (type === "od:comment-focus" || type === "od:comment-focus-cancel") {
          postHost("share-frame", { command:type, payload:payload });
          return;
        }
        if (!shareAnchorBridge) {
          if (type === "od:comment-mode" || type === "od:comment-modifiers") {
            postHost("share-frame", { command:type, payload:payload });
          }
          return;
        }
      }
      if (!frame.contentWindow) return;
      try { frame.contentWindow.postMessage(Object.assign({ type:type }, payload || {}), "*"); } catch (_) {}
    }
    function sendCommentMode() {
      watchCommentAnchors();
      sendFrame("od:comment-mode", { enabled:commentMode, mode:"picker", altHint:CONFIG.labels.altHint });
    }
    function recoveredPosition(comment, recovery) {
      var position = comment.position;
      if (!sourceRevision || comment.filePath !== CONFIG.filePath || comment.parentId
        || (position.anchorId ? !position.artifactAnchor || position.artifactAnchor.display
          : !position.homePoint || !position.reference)) return position;
      var key = recoveryKey(recoveryScope, comment);
      var cached = recoveredMarkers.get(key);
      if (!recovery && cached) return Object.assign({}, position, cached);
      try {
        var evidence = recovery || JSON.parse(sessionStorage.getItem(key));
        if (evidence?.sourceRevision !== sourceRevision) return position;
        var marker = recoverEvidence(comment, evidence);
        if (!marker) return position;
        var restored = safePosition(Object.assign({}, position, marker));
        if (!restored?.artifactAnchor?.display) return position;
        recoveredMarkers.set(key, marker);
        if (recovery) sessionStorage.setItem(key, JSON.stringify(evidence));
        return restored;
      } catch {
        return Object.assign({}, position, recoveredMarkers.get(key));
      }
    }
    function watchCommentAnchors() {
      sendFrame("od:comment-watch-anchors", { targetScope:"watched", draftContentContainer:currentTarget?.position.contentPoint?.containerSelector, comments:comments.filter(function(comment) {
        return !comment.parentId && comment.filePath === CONFIG.filePath;
      }).map(function(comment) {
        var position = recoveredPosition(comment);
        var anchor = position.artifactAnchor;
        if (CONFIG.sharePreview && comment.canEdit && position !== comment.position && anchor?.display) {
          postHost("recover-comment", { commentId:comment.id, filePath:comment.filePath, recovery:{
            anchorId:position.anchorId, sourceRevision:anchor.sourceRevision,
            imageRevision:anchor.imageRevision, display:anchor.display
          } });
        }
        return { id:comment.id, elementId:comment.elementId, selector:comment.selector, label:comment.label, htmlHint:comment.htmlHint,
          text:comment.text, position:position, contentPoint:comment.position.contentPoint };
      }) });
    }
    var replayFrames = new Map();
    function renderPreview(next) {
      focusRequest = next.focus?.id || null;
      var previous = frame;
      for (var [id, replay] of replayFrames) {
        if (!next.frames?.includes(id)) {
          replay.remove();
          replayFrames.delete(id);
        }
      }
      visibleFrame = replayFrames.get(next.visible) || originalFrame;
      originalFrame.id = next.visible ? "original-preview" : "preview";
      originalFrame.style.display = next.visible ? "none" : "";
      replayLoading = Boolean(next.pending && !replayFrames.has(next.pending));
      if (replayLoading) {
        var pending = originalFrame.cloneNode(false);
        pending.dataset.replayId = next.pending;
        pending.addEventListener("load", onFrameLoad);
        replayFrames.set(next.pending, pending);
      }
      for (var [id, replay] of replayFrames) {
        var visible = id === next.visible;
        replay.id = visible ? "preview" : id === next.pending ? "pending-preview" : "";
        replay.style.display = "";
        replay.inert = !visible && id !== next.pending;
        if (visible) {
          replay.removeAttribute("tabindex");
          replay.removeAttribute("aria-hidden");
        } else {
          replay.tabIndex = -1;
          replay.setAttribute("aria-hidden", "true");
        }
      }
      frame = replayFrames.get(next.pending) || visibleFrame;
      if (frame !== previous) resetFrameTargets();
      if (replayLoading) visibleFrame.after(frame);
      else if (frame !== previous) {
        watchCommentAnchors();
        // A stale retained target falls back to the mounted view without a load event.
        if (next.focus && !next.pending) sendCommentFocus(next.focus.comment);
      }
    }
    function sendCommentFocus(comment) {
      if (replayLoading) return;
      sendFrame("od:comment-focus", {
        homeOnly:preview.focus.homeOnly, staged:frame !== visibleFrame, mountedOnly:preview.focus.mountedOnly, requestId:focusRequest, commentId:comment.id, elementId:comment.elementId, selector:comment.selector, label:comment.label, htmlHint:comment.htmlHint, text:comment.text,
        position:recoveredPosition(comment),
      });
    }
    function focusComment(comment) {
      preview.cancel();
      showLocationNotice(null);
      if (activeCommentId !== comment.id) editDraft = null;
      activeCommentId = comment.id;
      currentTarget = null;
      setStatus("", false);
      activateTarget(comment);
      if (comment.position.anchorId && finite(comment.slideIndex) && comment.slideIndex !== currentSlideIndex) {
        sendFrame("od:slide", { action:"go", index:comment.slideIndex });
      }
      if (!CONFIG.sharePreview || shareAnchorBridge || comment.position.anchorId || comment.position.reference || comment.position.homePoint) {
        var position = recoveredPosition(comment);
        preview.start(Object.assign({}, comment, { position:position }), { recovered:position !== comment.position });
        sendCommentFocus(comment);
      }
      hideHover();
      render();
    }
    function activateTarget(target) {
      watchCommentAnchors();
      target = verifiedCommentTargets[target?.id] || target;
      sendFrame("od:comment-active-target", {
        commentId:activeCommentId,
        elementId:target && target.elementId ? target.elementId : null,
        selector:target && target.selector ? target.selector : ""
      });
    }
    function setCommentsOpen(open) {
      commentMode = open;
      app.setAttribute("data-comments-open", open ? "true" : "false");
      toggle.setAttribute("aria-pressed", open ? "true" : "false");
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      panel.hidden = !open;
      pinsEl.hidden = !open;
      if (!open) {
        if (focusRequest) activeCommentId = null;
        preview.reset();
        setCommentHover(null);
        sortMenuOpen = false;
        hoverBox.style.display = "none";
      }
      activateTarget(open ? findComment(activeCommentId) || currentTarget : null);
      sendCommentMode();
      render();
    }
    function closePopover() {
      preview.cancel();
      showLocationNotice(null);
      activeCommentId = null;
      currentTarget = null;
      newDraft = "";
      editDraft = null;
      hoverBox.style.display = "none";
      activateTarget(null);
      render();
    }
    function dismissPopover() {
      var id = activeCommentId;
      closePopover();
      var control = id && Array.from(pinsEl.querySelectorAll("[data-comment-id]")).find(function(pin) {
        return pin.dataset.commentId === id;
      });
      if (control) control.focus({ preventScroll:true });
      else toggle.focus({ preventScroll:true });
    }
    function upsertComment(comment) {
      if (!comment) return;
      var index = -1;
      for (var i = 0; i < comments.length; i += 1) {
        if (comments[i].id === comment.id) { index = i; break; }
      }
      if (index >= 0) comments[index] = comment;
      else comments.push(comment);
    }
    function removeCommentLocally(id) {
      var removed = Object.create(null);
      removed[id] = true;
      var changed = true;
      while (changed) {
        changed = false;
        comments.forEach(function(comment) {
          if (removed[comment.id]) return;
          if ((comment.parentId && removed[comment.parentId]) || (comment.rootCommentId && removed[comment.rootCommentId])) {
            removed[comment.id] = true;
            changed = true;
          }
        });
      }
      comments = comments.filter(function(comment) { return !removed[comment.id]; });
    }
    function requestOperation(type, payload, onSuccess, onFailure) {
      if (!connected) {
        setStatus(CONFIG.labels.failed, true);
        return;
      }
      var id = requestId();
      busy[id] = true;
      pending[id] = { type:type, commentId:payload && payload.commentId, onSuccess:onSuccess, onFailure:onFailure };
      setStatus(CONFIG.labels.sending, false);
      postHost(type, Object.assign({ requestId:id }, payload || {}));
      render();
    }
    function finishBusy(id) {
      delete busy[id];
      delete pending[id];
      render();
    }
    function targetDisplayName(target) {
      if (!target) return CONFIG.labels.comments;
      return target.label || target.text || target.elementId || CONFIG.labels.comment;
    }
    function savingNewComment() {
      return Object.keys(pending).some(function(id) { return pending[id].type === "save-comment"; });
    }
    function submitNewComment() {
      if (!currentTarget || !capabilities.canCreate || savingNewComment()) return;
      var note = newDraft.trim();
      if (!note) return;
      var target = currentTarget;
      requestOperation("save-comment", { target:target, note:note }, function(comment) {
        if (currentTarget !== target) return;
        if (comment) {
          upsertComment(comment);
          activeCommentId = comment.id;
        } else {
          var newest = null;
          comments.forEach(function(candidate) {
            if (candidate.parentId || candidate.elementId !== target.elementId) return;
            if (!newest || (candidate.createdAt || 0) >= (newest.createdAt || 0)) newest = candidate;
          });
          activeCommentId = newest ? newest.id : null;
        }
        // The save response can beat the first projection for this new ID.
        // Carry the draft's viewport point forward until the bridge updates it.
        if (shareAnchorBridge && activeCommentId && !sharePositions.has(activeCommentId)) {
          var point = visibleShareMarkerPoint(anchorPoint(target));
          if (point) sharePositions.set(activeCommentId, point);
        }
        currentTarget = null;
        newDraft = "";
        setStatus(CONFIG.labels.saved, false);
        render();
      });
    }
    function submitReply(comment) {
      var area = document.getElementById("reply-input-" + comment.id);
      var note = area ? area.value.trim() : (drafts[comment.id] || "").trim();
      if (!note || !capabilities.canReply) return;
      requestOperation("reply-comment", { commentId:comment.id, note:note }, function(reply) {
        if (reply) upsertComment(reply);
        delete drafts[comment.id];
        setStatus(CONFIG.labels.saved, false);
        render();
      });
    }
    function changeStatus(comment, status) {
      if (!capabilities.canChangeStatus || !comment.canChangeStatus) return;
      requestOperation("change-comment-status", { commentId:comment.id, status:status }, function(updated) {
        if (updated) upsertComment(updated);
        else {
          comment.status = status;
          comment.updatedAt = Date.now();
        }
        clearFilteredComment();
        setStatus(CONFIG.labels.saved, false);
        render();
      });
    }
    function isRemovingComment(commentId) {
      return Object.keys(pending).some(function(id) {
        return pending[id].type === "remove-comment" && pending[id].commentId === commentId;
      });
    }
    function confirmRemoveComment(comment) {
      if (comment.parentId) {
        removeComment(comment);
        return;
      }
      if (isRemovingComment(comment.id) || document.querySelector(".comment-delete-dialog[open]")) return;

      var dialog = el("dialog", "comment-delete-dialog");
      dialog.setAttribute("role", "alertdialog");
      dialog.setAttribute("aria-labelledby", "comment-delete-title");
      dialog.setAttribute("aria-describedby", "comment-delete-message");
      var form = el("form");
      var title = el("h2");
      title.id = "comment-delete-title";
      title.textContent = CONFIG.labels.deleteComment;
      var description = el("p");
      description.id = "comment-delete-message";
      description.textContent = CONFIG.labels.deleteConfirmMessage;
      var actions = el("div", "comment-delete-actions");
      var cancel = el("button");
      cancel.type = "button";
      cancel.textContent = CONFIG.labels.cancel;
      var confirm = el("button");
      confirm.type = "submit";
      confirm.textContent = CONFIG.labels.deleteComment;
      actions.append(cancel, confirm);
      form.append(title, description, actions);
      dialog.appendChild(form);
      dialog.addEventListener("click", function(event) { event.stopPropagation(); });
      dialog.addEventListener("keydown", function(event) {
        if (event.key === "Escape") event.stopPropagation();
      });
      dialog.addEventListener("close", function() { dialog.remove(); });
      cancel.addEventListener("click", function() { dialog.close(); });
      form.addEventListener("submit", function(event) {
        event.preventDefault();
        if (!dialog.open) return;
        dialog.close();
        var latest = findComment(comment.id);
        if (latest) removeComment(latest);
      });
      document.body.appendChild(dialog);
      dialog.showModal();
      cancel.focus();
    }
    function removeComment(comment) {
      if (!capabilities.canDelete || !comment.canDelete || isRemovingComment(comment.id)) return;
      requestOperation("remove-comment", { commentId:comment.id }, function() {
        removeCommentLocally(comment.id);
        if (activeCommentId === comment.id) activeCommentId = null;
        setStatus(CONFIG.labels.saved, false);
        render();
      });
    }
    function commentAuthorName(comment) {
      return comment && comment.authorDisplayName
        ? comment.authorDisplayName.trim() || "?"
        : "?";
    }
    function commentAuthorInitial(name) {
      var trimmed = String(name || "").trim();
      if (!trimmed) return "?";
      var first = Array.from(trimmed)[0] || "?";
      return first.toUpperCase();
    }
    function avatarColor(name) {
      var normalized = String(name || "").normalize("NFKC").trim().replace(/\\s+/g, " ").toLowerCase();
      if (!normalized) return "hsl(210, 65%, 65%)";
      var hash = 0;
      for (var index = 0; index < normalized.length; index += 1) {
        hash = ((hash << 5) - hash + normalized.charCodeAt(index)) | 0;
      }
      var value = Math.abs(hash);
      var hue = value % 360;
      var saturation = 65 + ((value >> 8) % 25);
      var lightness = 45 + ((value >> 16) % 15);
      return "hsl(" + hue + ", " + saturation + "%, " + lightness + "%)";
    }
    function populateAvatar(avatar, comment) {
      var name = commentAuthorName(comment);
      function showFallback() {
        avatar.prepend(commentAuthorInitial(name));
        avatar.style.background = avatarColor(name);
      }
      if (!comment.authorAvatarUrl) {
        showFallback();
        return avatar;
      }
      var image = el("img", "comment-user-avatar-image");
      image.alt = "";
      image.hidden = true;
      image.addEventListener("error", function() {
        image.hidden = true;
        showFallback();
      }, { once: true });
      image.addEventListener("load", function() { image.hidden = false; });
      image.src = comment.authorAvatarUrl;
      avatar.appendChild(image);
      return avatar;
    }
    function createAvatar(comment, className) {
      var avatar = el("span", className);
      avatar.setAttribute("aria-hidden", "true");
      return populateAvatar(avatar, comment);
    }
    function formatRelativeTime(value) {
      if (!finite(value) || value <= 0) return "";
      var diff = Math.max(0, Date.now() - value);
      var minute = 60000;
      var hour = 60 * minute;
      var day = 24 * hour;
      if (diff < minute) return CONFIG.labels.justNow || "Just now";
      if (diff < hour) return String(CONFIG.labels.minutesAgo || "{n} minutes ago").replace("{n}", String(Math.floor(diff / minute)));
      if (diff < day) return String(CONFIG.labels.hoursAgo || "{n} hours ago").replace("{n}", String(Math.floor(diff / hour)));
      if (diff < 7 * day) return String(CONFIG.labels.daysAgo || "{n} days ago").replace("{n}", String(Math.floor(diff / day)));
      try { return new Date(value).toLocaleDateString(); } catch (_) { return ""; }
    }
    function appendTime(container, className, value) {
      var label = formatRelativeTime(value);
      if (!label) return;
      var time = el("time", className, label);
      try { time.dateTime = new Date(value).toISOString(); } catch (_) {}
      container.appendChild(time);
    }
    function iconSvg(name) {
      var remix = {
        resolved:${safeJson(assets.icons.resolved)},
        message:${safeJson(assets.icons.comment)},
        chat:${safeJson(assets.icons.chat)}
      };
      if (remix[name]) return "<svg viewBox='0 0 24 24' fill='currentColor' aria-hidden='true' focusable='false'><path d='" + remix[name] + "'/></svg>";
      var paths = {
        check:"<path d='M20 6 9 17l-5-5'/>",
        edit:"<path d='m16 3 5 5-12 12-6 1 1-6 12-12z'/><path d='m13 6 5 5'/>",
        close:"<path d='M18 6 6 18'/><path d='m6 6 12 12'/>",
        reopen:"<path d='M3 12a9 9 0 1 0 3-6.7L3 8'/><path d='M3 3v5h5'/>",
        trash:"<path d='M3 6h18'/><path d='M8 6V4h8v2'/><path d='M19 6l-1 14H6L5 6'/><path d='M10 11v6'/><path d='M14 11v6'/>",
        send:"<path d='m22 2-7 20-4-9-9-4z'/><path d='M22 2 11 13'/>",
        search:"<circle cx='11' cy='11' r='8'/><path d='m21 21-4.3-4.3'/>",
        "arrow-down-up":"<path d='m21 16-4 4-4-4'/><path d='M17 20V4'/><path d='m3 8 4-4 4 4'/><path d='M7 4v16'/>"
      };
      return "<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round' aria-hidden='true'>" + (paths[name] || "") + "</svg>";
    }
    function createHeaderAction(icon, label, onClick) {
      var button = el("button");
      button.setAttribute("data-comment-action", "");
      button.type = "button";
      button.innerHTML = iconSvg(icon);
      button.setAttribute("aria-label", label);
      button.title = label;
      if (onClick) button.addEventListener("click", onClick);
      return button;
    }
    function schedulePopoverPosition() {
      if (popover.hidden || popoverPositionFrame) return;
      popoverPositionFrame = requestAnimationFrame(function() {
        popoverPositionFrame = 0;
        positionPopover();
      });
    }
    function observePopoverResize() {
      if (typeof ResizeObserver !== "function") return;
      popoverResizeObserver = new ResizeObserver(schedulePopoverPosition);
      popoverResizeObserver.observe(popover);
      popoverResizeObserver.observe(popoverComposerWrap);
    }
    function renderPopoverActions(comment) {
      popoverActions.textContent = "";
      if (!comment) return;
      if (capabilities.canDelete && comment.canDelete) {
        popoverActions.appendChild(createHeaderAction("trash", CONFIG.labels.deleteComment, function() {
          confirmRemoveComment(comment);
        }));
      }
      if (capabilities.canChangeStatus && comment.canChangeStatus) {
        var resolved = comment.status === "resolved";
        popoverActions.appendChild(createHeaderAction(
          resolved ? "reopen" : "resolved",
          resolved ? CONFIG.labels.reopen : CONFIG.labels.markResolved,
          function() { changeStatus(comment, resolved ? "open" : "resolved"); }
        ));
      }
    }
    function appendMessageActions(meta, comment) {
      var actions = el("span", "comment-popover-message-actions");
      actions.setAttribute("data-comment-hover-actions", "");
      if (comment.parentId && capabilities.canDelete && comment.canDelete) {
        actions.appendChild(createHeaderAction("trash", CONFIG.labels.deleteReply, function() {
          removeComment(comment);
        }));
      }
      if (comment.canEdit && CONFIG.labels.edit && CONFIG.labels.save) {
        actions.appendChild(createHeaderAction("edit", CONFIG.labels.edit, function() {
          editDraft = { id:comment.id, note:comment.note };
          renderPopover();
          document.getElementById("edit-comment-input")?.focus();
        }));
      }
      if (capabilities.canSend && comment.canSend && CONFIG.labels.sendToChat) {
        var send = createHeaderAction("chat", CONFIG.labels.sendToChat, function() {
          sendComments([comment.id]);
        });
        send.disabled = Object.keys(busy).length > 0;
        actions.appendChild(send);
      }
      if (actions.childElementCount) meta.appendChild(actions);
    }
    function createComposerRow() {
      var row = el("div", "comment-popover-input-row");
      row.appendChild(createAvatar(CONFIG.currentAuthor, "comment-popover-meta-avatar"));
      return row;
    }
    function renderMessageEditor(message, comment, draft) {
      var row = createComposerRow();
      var area = el("textarea", "comment-popover-input");
      area.rows = 1;
      area.id = "edit-comment-input";
      area.value = draft.note;
      area.setAttribute("aria-label", CONFIG.labels.edit);
      row.appendChild(area);
      message.appendChild(row);

      var actions = el("div", "comment-popover-actions");
      var cancel = el("button", "", CONFIG.labels.cancel);
      var save = el("button", "primary", CONFIG.labels.save);
      cancel.type = save.type = "button";
      cancel.disabled = !!draft.saving;
      function updateSave() {
        save.disabled = !!draft.saving || !draft.note.trim() || draft.note.trim() === comment.note.trim();
      }
      updateSave();
      area.readOnly = !!draft.saving;
      area.addEventListener("input", function() {
        draft.note = area.value;
        updateSave();
      });
      function submit() {
        if (save.disabled || !connected) return;
        draft.saving = true;
        requestOperation("edit-comment", { commentId:comment.id, note:draft.note.trim() }, function(edited) {
          if (edited) upsertComment(edited);
          if (editDraft === draft) editDraft = null;
          setStatus(CONFIG.labels.saved, false);
        }, function() { draft.saving = false; });
      }
      area.addEventListener("keydown", function(event) {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          submit();
        }
      });
      cancel.addEventListener("click", function() {
        editDraft = null;
        renderPopover();
      });
      save.addEventListener("click", submit);
      actions.appendChild(cancel);
      actions.appendChild(save);
      message.appendChild(actions);
    }
    function appendAttachments(container, comment) {
      if (!comment.previewAttachments?.length) return;
      var images = el("div", "comment-preview-attachments");
      comment.previewAttachments.forEach(function(attachment) {
        var link = el("a");
        link.href = attachment.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.addEventListener("click", function(event) { event.stopPropagation(); });
        var image = el("img");
        image.src = attachment.url;
        image.alt = attachment.name;
        link.appendChild(image);
        images.appendChild(link);
      });
      container.appendChild(images);
    }
    function renderMessage(comment, isReply) {
      var message = el("div", isReply ? "comment-popover-reply-item" : "");
      message.setAttribute("data-comment-message", "");
      var meta = el("div", isReply ? "comment-popover-reply-meta" : "comment-popover-meta-line");
      var prefix = isReply ? "comment-popover-reply-" : "comment-popover-meta-";
      meta.appendChild(createAvatar(comment, prefix + "avatar"));
      meta.appendChild(el("strong", prefix + "author", commentAuthorName(comment)));
      appendTime(meta, prefix + "time", comment.createdAt || comment.updatedAt);
      message.appendChild(meta);
      if (editDraft && editDraft.id === comment.id && comment.canEdit) {
        renderMessageEditor(message, comment, editDraft);
      } else {
        appendMessageActions(meta, comment);
        var noteClass = isReply ? "comment-popover-reply-note" : "comment-popover-existing-note";
        message.appendChild(el("div", noteClass, comment.note));
        appendAttachments(message, comment);
      }
      return message;
    }
    function renderExistingComment(comment) {
      var section = el("section", "comment-popover-section comment-popover-section-params");
      section.appendChild(renderMessage(comment, false));
      var replies = repliesFor(comment).sort(function(a, b) {
        return (a.createdAt || 0) - (b.createdAt || 0);
      });
      if (replies.length) {
        var list = el("div", "comment-popover-replies");
        replies.forEach(function(reply) { list.appendChild(renderMessage(reply, true)); });
        section.appendChild(list);
      }
      popoverBody.appendChild(section);
      if (!capabilities.canReply) return;
      var bar = createComposerRow();
      bar.classList.add("comment-popover-reply-bar");
      var wrap = el("div", "comment-popover-reply-input-wrap");
      var area = el("textarea", "comment-popover-input");
      area.rows = 1;
      area.id = "reply-input-" + comment.id;
      area.placeholder = CONFIG.labels.reply;
      area.setAttribute("aria-label", CONFIG.labels.reply);
      area.value = drafts[comment.id] || "";
      var send = el("button", "comment-popover-reply-send");
      send.type = "button";
      send.innerHTML = iconSvg("send");
      send.title = CONFIG.labels.reply;
      send.setAttribute("aria-label", CONFIG.labels.reply);
      send.disabled = !area.value.trim();
      area.addEventListener("input", function() {
        drafts[comment.id] = area.value;
        send.disabled = !area.value.trim();
      });
      area.addEventListener("compositionstart", function() { composingReply = true; });
      area.addEventListener("compositionend", function() { composingReply = false; });
      area.addEventListener("keydown", function(event) {
        if (event.isComposing || composingReply || event.keyCode === 229) return;
        if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          submitReply(comment);
        }
      });
      send.addEventListener("click", function() { submitReply(comment); });
      wrap.appendChild(area);
      wrap.appendChild(send);
      bar.appendChild(wrap);
      return bar;
    }
    function renderComposer(target) {
      var section = el("section", "comment-popover-section");
      var row = createComposerRow();
      var area = el("textarea", "comment-popover-input");
      area.rows = 1;
      area.id = "new-comment-input";
      area.placeholder = CONFIG.labels.placeholder;
      area.value = newDraft;
      area.setAttribute("aria-label", CONFIG.labels.placeholder);
      row.appendChild(area);
      section.appendChild(row);
      if (capabilities.canCreate) {
        var actions = el("div", "comment-popover-actions");
        var cancel = el("button", "", CONFIG.labels.cancel);
        cancel.type = "button";
        cancel.addEventListener("click", closePopover);
        var submit = el("button", "primary", CONFIG.labels.comment);
        submit.type = "button";
        submit.disabled = savingNewComment() || !newDraft.trim();
        area.addEventListener("input", function() {
          newDraft = area.value;
          submit.disabled = savingNewComment() || !newDraft.trim();
        });
        area.addEventListener("compositionstart", function() { composingNew = true; });
        area.addEventListener("compositionend", function() { composingNew = false; });
        area.addEventListener("keydown", function(event) {
          if (event.isComposing || composingNew || event.keyCode === 229) return;
          if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
            event.preventDefault();
            submitNewComment();
          }
        });
        submit.addEventListener("click", submitNewComment);
        actions.appendChild(cancel);
        actions.appendChild(submit);
        section.appendChild(actions);
      }
      popoverBody.appendChild(section);
      requestAnimationFrame(function() { area.focus(); });
    }
    function renderPopover() {
      popoverBody.textContent = "";
      Array.prototype.slice.call(popoverComposerWrap.children).forEach(function(child) {
        if (child !== popoverBody) popoverComposerWrap.removeChild(child);
      });
      popoverActions.textContent = "";
      var comment = findComment(activeCommentId);
      popover.toggleAttribute("data-comment-thread", Boolean(comment));
      if (!comment && activeCommentId) activeCommentId = null;
      var target = comment || currentTarget;
      var missingAnchor = !comment && ((!CONFIG.sharePreview || shareAnchorBridge) && target?.position.pageId
        && target.position.pageId !== currentPageId);
      // A pending share focus has no final position yet. Reserve the corner
      // fallback for a completed lookup that really has no visible target.
      if (!commentMode || !target || missingAnchor || (CONFIG.sharePreview && comment && focusRequest)) {
        popover.hidden = true;
        return;
      }
      popover.hidden = false;
      popoverTitle.textContent = targetDisplayName(target);
      if (comment) {
        renderPopoverActions(comment);
        var replyBar = renderExistingComment(comment);
        if (replyBar) popoverComposerWrap.appendChild(replyBar);
      } else {
        renderComposer(target);
      }
      positionPopover();
    }
    function scrollCommentIntoView(id) {
      if (!id || panel.hidden) return;
      requestAnimationFrame(function() {
        if (activeCommentId !== id || panel.hidden) return;
        var cards = listEl.querySelectorAll("[data-comment-id]");
        for (var index = 0; index < cards.length; index += 1) {
          if (cards[index].getAttribute("data-comment-id") === id) {
            var reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
            cards[index].scrollIntoView?.({ block:"nearest", inline:"nearest", container:"nearest", behavior:reduceMotion ? "instant" : "smooth" });
            return;
          }
        }
      });
    }
    function setCommentHover(id) {
      if (hoveredCommentId === id) return;
      hoveredCommentId = id;
      [listEl, pinsEl].forEach(function(container) {
        container.querySelectorAll("[data-comment-id]").forEach(function(item) {
          item.toggleAttribute("data-comment-hovered", item.dataset.commentId === id);
        });
      });
      if (pinSession) renderPins();
    }
    function bindCommentHover(node, id) {
      node.toggleAttribute("data-comment-hovered", hoveredCommentId === id);
      node.addEventListener("pointerenter", function(event) {
        if (event.pointerType !== "touch") setCommentHover(id);
      });
      node.addEventListener("pointerleave", function() {
        if (hoveredCommentId === id) setCommentHover(null);
      });
    }
    function renderList() {
      listEl.textContent = "";
      var visible = visibleComments();
      renderSelection(visible);
      visibleCommentCount.textContent = String(CONFIG.labels.nComments || "{n}").replace("{n}", String(visible.length));
      if (!visible.length) {
        listEl.appendChild(el("div", "empty", CONFIG.labels.empty));
        return;
      }
      visible.forEach(function(comment) {
        var thread = el(
          "article",
          "comment-card" + (activeCommentId === comment.id ? " active" : "")
        );
        thread.setAttribute("role", "button");
        thread.setAttribute("tabIndex", "0");
        thread.setAttribute("data-comment-id", comment.id);
        thread.setAttribute("data-comment-card", "");
        bindCommentHover(thread, comment.id);
        thread.setAttribute("data-active", activeCommentId === comment.id ? "true" : "false");
        if (activeCommentId === comment.id) thread.setAttribute("aria-current", "true");
        thread.setAttribute("aria-label", commentAuthorName(comment) + ": " + (comment.note || ""));

        var header = el("header", "comment-card-header");
        var stack = el("span", "comment-card-meta-stack");
        stack.appendChild(createAvatar(comment, "comment-card-avatar"));
        var meta = el("span", "comment-card-meta-lines");
        meta.appendChild(el("strong", "comment-card-author", commentAuthorName(comment)));
        var time = el("span", "comment-card-time");
        var created = comment.createdAt || comment.updatedAt;
        var stamp = el("time", "", cardTime(created));
        if (stamp.textContent) stamp.dateTime = new Date(created).toISOString();
        time.appendChild(stamp);
        meta.appendChild(time);
        stack.appendChild(meta);
        header.appendChild(stack);
        var actions = el("span", "comment-card-actions");
        actions.setAttribute("data-comment-card-actions", "");
        actions.setAttribute("data-comment-hover-actions", "");
        if (capabilities.canDelete && comment.canDelete) {
          actions.appendChild(createHeaderAction("trash", CONFIG.labels.deleteComment,
            function() { confirmRemoveComment(comment); }));
        }
        var resolved = comment.status === "resolved";
        var canChangeStatus = capabilities.canChangeStatus && comment.canChangeStatus;
        if (canChangeStatus || resolved) {
          var statusLabel = canChangeStatus
            ? (resolved ? CONFIG.labels.reopen : CONFIG.labels.markResolved)
            : CONFIG.labels.resolved;
          var statusButton = createHeaderAction("resolved", statusLabel, canChangeStatus
            ? function() { changeStatus(comment, resolved ? "open" : "resolved"); }
            : null);
          if (resolved) statusButton.setAttribute("data-comment-resolved", "");
          statusButton.disabled = !canChangeStatus;
          actions.appendChild(statusButton);
        }
        if (capabilities.canSend && comment.canSend && CONFIG.labels.select) {
          var select = el("input");
          select.type = "checkbox";
          select.checked = selectedCommentIds.has(comment.id);
          select.setAttribute("aria-label", CONFIG.labels.select);
          select.addEventListener("change", function() {
            if (select.checked) selectedCommentIds.add(comment.id);
            else selectedCommentIds.delete(comment.id);
            renderSelection(visible);
          });
          actions.appendChild(select);
        }
        header.appendChild(actions);
        thread.appendChild(header);
        if (comment.note) thread.appendChild(el("div", "comment-card-copy", comment.note));
        appendAttachments(thread, comment);

        var footer = el("footer", "comment-card-footer");
        if (capabilities.multipleFiles && !onlyCurrentPage) {
          var anchor = el("span", "comment-card-anchor", comment.filePath);
          anchor.setAttribute("data-comment-meta", "");
          anchor.title = comment.filePath;
          footer.appendChild(anchor);
        }
        var replyCount = repliesFor(comment).length;
        if (replyCount) {
          var replies = el("span", "comment-card-replies");
          replies.setAttribute("data-comment-meta", "");
          replies.innerHTML = iconSvg("message");
          replies.appendChild(el("span", "", String(CONFIG.labels.nReplies || "{n}").replace("{n}", String(replyCount))));
          footer.appendChild(replies);
        }
        if (CONFIG.labels.sendToChat) {
          var send = createHeaderAction("chat", CONFIG.labels.sendToChat, function() {
            sendComments([comment.id]);
          });
          send.disabled = !capabilities.canSend || !comment.canSend || Object.keys(busy).length > 0;
          footer.appendChild(send);
        }
        if (footer.childElementCount) thread.appendChild(footer);
        thread.addEventListener("click", function(event) {
          if (event.target.closest?.("button,textarea,input,a")) return;
          focusComment(comment);
        });
        thread.addEventListener("keydown", function(event) {
          if (event.target !== thread || (event.key !== "Enter" && event.key !== " ")) return;
          event.preventDefault();
          focusComment(comment);
        });
        listEl.appendChild(thread);
      });
    }
    function sendComments(ids) {
      requestOperation("send-comments", { commentIds:ids }, function() {
        ids.forEach(function(id) { selectedCommentIds.delete(id); });
        setStatus("", false);
      });
    }
    function renderSelection(visible) {
      selectionBar.replaceChildren();
      var ids = visible.filter(function(comment) {
        return comment.canSend && selectedCommentIds.has(comment.id);
      }).map(function(comment) { return comment.id; });
      selectionBar.hidden = !ids.length;
      if (!ids.length) return;
      var count = String(CONFIG.labels.nSelected || "{n}").replace("{n}", String(ids.length));
      var label = el("span", "", count);
      label.setAttribute("data-comment-selection-count", "");
      selectionBar.appendChild(label);
      var send = createHeaderAction("chat", CONFIG.labels.sendToChat, function() { sendComments(ids); });
      send.disabled = Object.keys(busy).length > 0;
      selectionBar.appendChild(send);
    }
    function visibleShareMarkerPoint(point) {
      return point && point.x >= 0 && point.y >= 0 && point.x < frame.clientWidth && point.y < frame.clientHeight
        ? point : null;
    }
    function savedMarkerPoint(comment) {
      // Both bridges already verify the current view before projecting a coordinate pin.
      if (hiddenCommentIds.has(comment.id) || comment.filePath !== CONFIG.filePath) return null;
      if (CONFIG.sharePreview) return visibleShareMarkerPoint(sharePositions.get(comment.id));
      var target = verifiedCommentTargets[comment.id];
      return target ? anchorPoint(target) : null;
    }
    function visiblePinComments() {
      var groups = new Map();
      visibleComments().forEach(function(comment) {
        if (!savedMarkerPoint(comment) && !(pinSession && verifiedCommentTargets[comment.id])) return;
        var key = recoveredPosition(comment).anchorId || comment.id;
        if (!groups.has(key) || comment.id === activeCommentId) groups.set(key, comment);
      });
      return Array.from(groups.values());
    }
    function togglePinComment(comment) {
      if (activeCommentId === comment.id) {
        closePopover();
        return;
      }
      focusComment(comment);
      scrollCommentIntoView(comment.id);
    }
    function renderEmbeddedPins() {
      var markers = commentMode ? visiblePinComments().filter(function(comment) {
        return comment.filePath === CONFIG.filePath && !hiddenCommentIds.has(comment.id) && verifiedCommentTargets[comment.id];
      }).map(function(comment) {
        var author = commentAuthorName(comment);
        var label = CONFIG.labels.comment + ": " + author;
        return {
          id:comment.id, testId:"comment-saved-marker-" + comment.elementId,
          label:label, title:label,
          status:comment.status, initial:commentAuthorInitial(author),
          locationKind:verifiedCommentTargets[comment.id]?.locationKind,
          locationLabel:verifiedCommentTargets[comment.id]?.locationKind === "reference" ? CONFIG.labels.referenceArea : undefined,
          color:avatarColor(author), avatar:comment.pinAvatarDataUrl,
          avatarPending:comment.pinAvatarPending,
          expanded:activeCommentId === comment.id && !focusRequest, hovered:hoveredCommentId === comment.id
        };
      }) : [];
      var payload = JSON.stringify(markers);
      if (payload === lastPinPayload) return;
      lastPinPayload = payload;
      sendFrame("od:comment-pin-layer", { pinSession:pinSession, markers:markers, scale:1 });
    }
    function renderPins() {
      if (pinSession) renderEmbeddedPins();
      var focusedPinId = pinsEl.contains(document.activeElement)
        ? document.activeElement.dataset.commentId
        : null;
      pinsEl.textContent = "";
      if (!commentMode) {
        pinsEl.hidden = true;
        return;
      }
      pinsEl.hidden = false;
      if (CONFIG.sharePreview && currentTarget?.hoverPoint) {
        var draftPin = el("span", "share-draft-pin");
        draftPin.setAttribute("aria-hidden", "true");
        draftPin.style.left = currentTarget.hoverPoint.x + "px";
        draftPin.style.top = currentTarget.hoverPoint.y + "px";
        pinsEl.appendChild(draftPin);
      }
      var visible = visiblePinComments();
      visible.forEach(function(comment) {
        if (pinSession) return;
        var marker = savedMarkerPoint(comment);
        if (!marker) return;
        var pin = el("button", "comment-saved-pin");
        pin.type = "button";
        pin.style.left = marker.x + "px";
        pin.style.top = marker.y + "px";
        var authorName = commentAuthorName(comment);
        pin.setAttribute("data-status", comment.status === "resolved" ? "resolved" : "open");
        pin.dataset.commentId = comment.id;
        bindCommentHover(pin, comment.id);
        pin.setAttribute("aria-expanded", activeCommentId === comment.id && !focusRequest ? "true" : "false");
        pin.setAttribute("aria-controls", popover.id);
        pin.setAttribute("aria-label", CONFIG.labels.comment + ": " + authorName);
        var kind = marker.locationKind || verifiedCommentTargets[comment.id]?.locationKind;
        if (kind) pin.dataset.commentLocation = kind;
        pin.title = CONFIG.labels.comment + ": " + authorName
          + (kind === "reference" ? " · " + (CONFIG.labels.referenceArea || "Reference area") : "");
        pin.appendChild(createAvatar(comment, "comment-pin-avatar"));
        pin.addEventListener("click", function() { togglePinComment(comment); });
        pinsEl.appendChild(pin);
        if (comment.id === focusedPinId) pin.focus({ preventScroll:true });
      });
    }
    function addSortMenuItem(label, role, selected, onClick, disabled) {
      var button = el("button");
      button.type = "button";
      button.setAttribute("role", role);
      button.setAttribute("aria-checked", selected ? "true" : "false");
      if (disabled) {
        button.disabled = true;
        button.setAttribute("aria-disabled", "true");
      }
      button.innerHTML = iconSvg("check");
      button.appendChild(document.createTextNode(label));
      if (!disabled) button.addEventListener("click", onClick);
      sortMenu.appendChild(button);
    }
    function renderSortMenu() {
      sortMenu.textContent = "";
      sortMenu.hidden = !sortMenuOpen;
      sortMenuToggle.setAttribute("aria-expanded", sortMenuOpen ? "true" : "false");
      if (!sortMenuOpen) return;
      addSortMenuItem(CONFIG.labels.sortNewest, "menuitemradio", sortMode === "newest", function() {
        sortMode = "newest";
        sortMenuOpen = false;
        render();
      });
      addSortMenuItem(CONFIG.labels.sortOldest, "menuitemradio", sortMode === "oldest", function() {
        sortMode = "oldest";
        sortMenuOpen = false;
        render();
      });
      var separator = el("i", "panel-menu-sep");
      separator.setAttribute("role", "separator");
      sortMenu.appendChild(separator);
      addSortMenuItem(CONFIG.labels.showCurrentPage, "menuitemcheckbox", onlyCurrentPage, function() {
        onlyCurrentPage = !onlyCurrentPage;
        sortMenuOpen = false;
        clearFilteredComment();
        render();
      }, !capabilities.multipleFiles);
      addSortMenuItem(CONFIG.labels.filterResolved, "menuitemcheckbox", resolvedOnly, function() {
        resolvedOnly = !resolvedOnly;
        clearFilteredComment();
        sortMenuOpen = false;
        render();
      });
      addSortMenuItem(CONFIG.labels.filterMentioned, "menuitemcheckbox", filterRelatedToMe, function() {
        filterRelatedToMe = !filterRelatedToMe;
        clearFilteredComment();
        sortMenuOpen = false;
        render();
      }, !normalizedMemberId(CONFIG.currentMemberId));
    }
    function renderLabels() {
      var unresolved = unresolvedCount();
      var count = topLevel().filter(function(comment) { return comment.filePath === CONFIG.filePath && isUnresolved(comment); }).length;
      toggle.setAttribute("aria-label", CONFIG.labels.comments + (count > 0 ? " (" + count + ")" : ""));
      toggle.title = commentMode ? CONFIG.labels.closeComments : CONFIG.labels.openComments;
      countEl.textContent = count > 0 ? String(count) : "";
      countEl.hidden = count === 0;
      if (CONFIG.parentToolbar) {
        if (CONFIG.sharePreview) postHost("share-comments-state", { open:commentMode, count:count });
        else window.parent.postMessage({ type:"od:preview-comments-state", open:commentMode, count:count }, hostOrigin);
      }
      panelTitle.textContent = CONFIG.labels.comments;
      panelTitleIcon.innerHTML = iconSvg("message");
      panelClose.innerHTML = iconSvg("close");
      panelClose.setAttribute("aria-label", CONFIG.labels.closeComments);
      panelClose.title = CONFIG.labels.closeComments;
      panelUnresolvedCount.textContent = String(onlyCurrentPage ? CONFIG.labels.unresolved || "{n}" : CONFIG.labels.multiplePagesUnresolved || "{n}").replace("{n}", String(unresolved));
      searchIcon.innerHTML = iconSvg("search");
      searchInput.placeholder = CONFIG.labels.searchPlaceholder;
      searchInput.setAttribute("aria-label", CONFIG.labels.searchPlaceholder);
      sortMenuToggle.innerHTML = iconSvg("arrow-down-up");
      sortMenuToggle.setAttribute("aria-label", CONFIG.labels.sortAndFilter);
      sortMenuToggle.title = CONFIG.labels.sortAndFilter;
      panel.setAttribute("aria-label", CONFIG.labels.comments);
      popoverClose.innerHTML = iconSvg("close");
      popoverClose.setAttribute("aria-label", CONFIG.labels.close);
      popoverClose.title = CONFIG.labels.close;
      renderSortMenu();
    }
    function render() {
      renderLabels();
      renderList();
      renderPins();
      renderPopover();
    }
    function projectContentPoint(point) {
      var origin = contentOrigins.get(point.containerSelector || "");
      if (!origin && point.containerSelector && point.documentPoint) {
        point = point.documentPoint;
        origin = contentOrigins.get("");
      }
      if (!origin) return null;
      var clip = origin.clip;
      if (clip && (point.x < clip.x || point.x >= clip.x + clip.width
        || point.y < clip.y || point.y >= clip.y + clip.height)) return null;
      return { x:origin.x + point.x * origin.scaleX, y:origin.y + point.y * origin.scaleY };
    }
    function anchorPoint(target) {
      var position = target && target.position
        ? target.position
        : target
          && finite(target.x)
          && finite(target.y)
          && finite(target.width)
          && finite(target.height)
          ? target
          : null;
      if (!position) return null;
      if (position.contentPoint
        && contentOrigins.has(position.contentPoint.containerSelector || "")) {
        return projectContentPoint(position.contentPoint);
      }
      if (target.hoverPoint && finite(target.hoverPoint.x) && finite(target.hoverPoint.y)) {
        return { x:target.hoverPoint.x, y:target.hoverPoint.y };
      }
      return {
        x:position.x + Math.min(position.width, 24),
        y:position.y + Math.min(position.height, 24)
      };
    }
    function clampPopoverRange(value, min, max) {
      if (!finite(value)) return min;
      return Math.max(min, Math.min(max, Math.round(value)));
    }
    function clampPopoverPosition(left, top, size, width, height) {
      var minLeft = POPOVER_PAD;
      var minTop = POPOVER_PAD;
      var maxLeft = Math.max(minLeft, width - size.width - POPOVER_PAD);
      var maxTop = Math.max(minTop, height - size.height - POPOVER_PAD);
      return {
        left:clampPopoverRange(left, minLeft, maxLeft),
        top:clampPopoverRange(top, minTop, maxTop)
      };
    }
    function positionPopover() {
      if (popover.hidden) return;
      var comment = findComment(activeCommentId);
      var anchor = comment
        ? !focusRequest && savedMarkerPoint(comment)
        : anchorPoint(currentTarget);
      if (!anchor) {
        if (!comment) popover.hidden = true;
        else {
          popover.style.left = POPOVER_PAD + "px";
          popover.style.top = POPOVER_PAD + "px";
        }
        return;
      }
      var width = Math.max(1, stage.clientWidth || window.innerWidth);
      var height = Math.max(1, stage.clientHeight || window.innerHeight);
      var size = {
        width:popover.offsetWidth || Math.min(POPOVER_DEFAULT_WIDTH, width - POPOVER_PAD * 2),
        height:Math.min(popover.offsetHeight || POPOVER_EXPANDED_ESTIMATED_HEIGHT, height * ${COMMENT_POPOVER_MAX_HEIGHT_RATIO})
      };
      var viewportRight = width;
      var viewportBottom = height;
      var candidates = [
        {
          corner:"bottom-right",
          left:anchor.x + POPOVER_GAP,
          top:anchor.y,
          availableWidth:viewportRight - anchor.x - POPOVER_GAP - POPOVER_PAD,
          availableHeight:viewportBottom - anchor.y - POPOVER_PAD
        },
        {
          corner:"bottom-left",
          left:anchor.x - size.width - POPOVER_GAP,
          top:anchor.y,
          availableWidth:anchor.x - POPOVER_GAP - POPOVER_PAD,
          availableHeight:viewportBottom - anchor.y - POPOVER_PAD
        },
        {
          corner:"top-right",
          left:anchor.x + POPOVER_GAP,
          top:anchor.y - size.height,
          availableWidth:viewportRight - anchor.x - POPOVER_GAP - POPOVER_PAD,
          availableHeight:anchor.y - POPOVER_PAD
        },
        {
          corner:"top-left",
          left:anchor.x - size.width - POPOVER_GAP,
          top:anchor.y - size.height,
          availableWidth:anchor.x - POPOVER_GAP - POPOVER_PAD,
          availableHeight:anchor.y - POPOVER_PAD
        }
      ].filter(function(item) {
        return finite(item.availableWidth) && finite(item.availableHeight);
      });
      var ranked = candidates.map(function(item) {
        return {
          corner:item.corner,
          left:item.left,
          top:item.top,
          availableHeight:item.availableHeight,
          fits:item.availableWidth >= size.width && item.availableHeight >= size.height,
          visibleArea:Math.max(0, Math.min(size.width, item.availableWidth))
            * Math.max(0, Math.min(size.height, item.availableHeight)),
          preference:item.corner === "bottom-right" ? 4
            : item.corner === "bottom-left" ? 3
              : item.corner === "top-right" ? 2 : 1
        };
      }).sort(function(a, b) {
        return Number(b.fits) - Number(a.fits)
          || b.visibleArea - a.visibleArea
          || b.preference - a.preference;
      });
      var best = ranked[0];
      var style;
      if (best) {
        style = clampPopoverPosition(best.left, best.top, size, width, height);
      } else {
        var fallbackLeft = anchor.x + POPOVER_PAD + size.width <= viewportRight - POPOVER_PAD
          ? anchor.x + POPOVER_PAD
          : anchor.x - size.width - POPOVER_PAD;
        style = clampPopoverPosition(fallbackLeft, anchor.y + POPOVER_PAD, size, width, height);
      }
      popover.style.left = style.left + "px";
      popover.style.top = style.top + "px";
    }
    function showHover(target) {
      if (!target || !commentMode) return;
      if (target.locationKind === "historical") { hideHover(); return; }
      var position = target.position;
      hoverBox.style.display = "block";
      hoverBox.style.left = position.x + "px";
      hoverBox.style.top = position.y + "px";
      hoverBox.style.width = position.width + "px";
      hoverBox.style.height = position.height + "px";
      hoverLabel.textContent = target.label || target.text || target.elementId;
    }
    function hideHover() {
      hoverBox.style.display = "none";
      hoverLabel.textContent = "";
    }
    function refreshPopoverPosition() {
      if (!dragState) positionPopover();
    }
    function updateContentOrigins(origins) {
      contentOrigins = new Map(origins.filter(function(origin) {
        return origin && typeof origin.selector === "string"
          && [origin.x, origin.y, origin.scaleX, origin.scaleY].every(finite);
      }).map(function(origin) { return [origin.selector, origin]; }));
    }
    function handleFrameMessage(event) {
      if (event.source !== frame.contentWindow) return;
      if (CONFIG.sharePreview && (!shareAnchorBridge || event.origin !== "null")) return;
      var data = event.data;
      if (!data || typeof data.type !== "string") return;
      if (data.type === "od:comment-display-recovered" && sourceRevision) {
        var saved = comments.find(function(comment) {
          return comment.filePath === CONFIG.filePath && !comment.parentId && (data.commentId
            ? !comment.position.anchorId && comment.id === data.commentId : comment.position.anchorId === data.anchorId);
        });
        if (saved && recoveredPosition(saved, {
          anchorId:data.anchorId, sourceRevision:data.sourceRevision, imageRevision:data.imageRevision, display:data.display
        }) !== saved.position) watchCommentAnchors();
        return;
      }
      if (data.type === "od:comment-content-origins" && Array.isArray(data.origins)) {
        if (!CONFIG.sharePreview && typeof data.pinSession === "string" && data.pinSession !== pinSession) {
          pinSession = data.pinSession;
          lastPinPayload = null;
        }
        updateContentOrigins(data.origins);
        renderPins();
        refreshPopoverPosition();
        return;
      }
      if (shareAnchorBridge && data.type === "od:share-comment-points" && Array.isArray(data.points)) {
        var nextPositions = new Map(data.points.filter(function(entry) {
          return Array.isArray(entry) && typeof entry[0] === "string" && safePoint(entry[1]);
        }));
        var samePins = nextPositions.size === sharePositions.size && Array.from(nextPositions.keys()).every(function(id) {
          return sharePositions.has(id) && sharePositions.get(id).locationKind === nextPositions.get(id).locationKind;
        });
        sharePositions = nextPositions;
        if (!samePins) renderPins();
        else pinsEl.querySelectorAll("button[data-comment-id]").forEach(function(pin) {
          var point = sharePositions.get(pin.dataset.commentId);
          if (!point) return;
          pin.style.left = point.x + "px";
          pin.style.top = point.y + "px";
        });
        refreshPopoverPosition();
        return;
      }
      if (data.type === "od:comment-pin-action" && pinSession && data.pinSession === pinSession && commentMode) {
        var pinComment = visibleComments().find(function(comment) {
          return comment.id === data.id && comment.filePath === CONFIG.filePath && !hiddenCommentIds.has(comment.id)
            && verifiedCommentTargets[comment.id];
        });
        if (!pinComment) return;
        if (data.action === "click") togglePinComment(pinComment);
        else if (data.action === "enter") setCommentHover(pinComment.id);
        else if (data.action === "leave" && hoveredCommentId === pinComment.id) setCommentHover(null);
        return;
      }
      if (shareAnchorBridge && data.type === "od:preview-scroll" && finite(data.frameLeft) && finite(data.frameTop)) {
        var dx = data.frameLeft - shareAnchorScroll.x;
        var dy = data.frameTop - shareAnchorScroll.y;
        if (!dx && !dy) return;
        if (currentTarget?.savedPosition && !currentTarget.position.contentPoint) {
          currentTarget.position.x -= dx;
          currentTarget.position.y -= dy;
          if (currentTarget.hoverPoint) {
            currentTarget.hoverPoint.x -= dx;
            currentTarget.hoverPoint.y -= dy;
          }
        }
        shareAnchorScroll = { x:data.frameLeft, y:data.frameTop };
        renderPins();
        refreshPopoverPosition();
        return;
      }
      if (data.type === "od:slide-state" && finite(data.active)) {
        currentSlideIndex = data.active;
        return;
      }
      if (data.type === "od:comment-focus-result" && focusRequest && data.requestId === focusRequest) {
        var activeComment = findComment(activeCommentId);
        var focused = !data.hidden && safeTarget(data);
        if (!activeComment) return preview.cancel();
        if (!preview.result(data.requestId, activeComment.id, data, Boolean(focused))) return;
        if (!focused) hiddenCommentIds.add(activeComment.id);
        else hiddenCommentIds.delete(activeComment.id);
        showLocationNotice(focusLabel(focused ? data : Object.assign({}, data, {locationKind:"text"})));
        if (focused) {
          if (Array.isArray(data.origins)) updateContentOrigins(data.origins);
          if (CONFIG.sharePreview && sourceRevision && activeComment.canEdit && focused.locationKind === "exact"
            && activeComment.filePath === CONFIG.filePath) {
            var repair = targetRecovery(activeComment, focused.position);
            if (repair && (!repair.sourceRevision || repair.sourceRevision === sourceRevision)) {
              postHost("recover-comment", { commentId:activeComment.id, filePath:activeComment.filePath,
                recovery:Object.assign({ sourceRevision:sourceRevision }, repair) });
            }
          }
          liveTargets[focused.elementId] = focused;
          verifiedCommentTargets[activeComment.id] = focused;
          // The bridge may deliver its next pin projection after the focus result.
          if (shareAnchorBridge && !data.hidden && focused.hoverPoint) {
            sharePositions.set(activeComment.id, { ...focused.hoverPoint, locationKind:focused.locationKind });
          }
        }
        render();
        return;
      }
      if (data.type === "od:comment-targets" || data.type === "od:comment-visibility") {
        if (data.type === "od:comment-visibility" && data.closedDisplayCommentId
          && data.closedDisplayCommentId === activeCommentId && !focusRequest) closePopover();
        var pageChanged = currentPageId !== (data.pageId || null);
        currentPageId = data.pageId || null;
        if (Array.isArray(data.hiddenCommentIds)) hiddenCommentIds = new Set(data.hiddenCommentIds);
        else if (data.type === "od:comment-targets") watchCommentAnchors();
        if (data.type === "od:comment-targets") {
          liveTargets = Object.create(null);
          verifiedCommentTargets = Object.create(null);
          (Array.isArray(data.targets) ? data.targets : []).forEach(function(value) {
            var target = safeTarget(value);
            if (!target) return;
            if (typeof value.commentId === "string") {
              verifiedCommentTargets[value.commentId] = target;
            }
            else liveTargets[target.elementId] = target;
          });
        }
        renderPins();
        if (pageChanged) renderPopover();
        else refreshPopoverPosition();
        return;
      }
      if (data.type === "od:comment-active-target-update" && activeCommentId && !focusRequest) {
        var active = findComment(activeCommentId);
        var target = safeTarget(data);
        if (active && target && target.elementId === active.elementId) {
          verifiedCommentTargets[active.id] = target;
          refreshPopoverPosition();
        }
        return;
      }
      if (data.type === "od:comment-target") {
        if ((data.freePin === true || data.blankArea === true) && (!popover.hidden || focusRequest)) {
          closePopover();
          return;
        }
        var target = safeTarget(data);
        if (!target || !commentMode || !capabilities.canCreate) return;
        if (!currentTarget || target.elementId !== currentTarget.elementId) newDraft = "";
        if (shareAnchorBridge) {
          var pin = target.elementId.startsWith("pin-");
          var point = anchorPoint(target);
          var contentPoint = target.position.contentPoint;
          var anchored = !pin && (contentPoint || (target.position.x + shareAnchorScroll.x >= 0
            && target.position.y + shareAnchorScroll.y >= 0));
          var hit = target.hoverPoint || point;
          var documentPoint = contentPoint?.documentPoint;
          target.savedSelector = anchored ? target.selector : "";
          target.savedPosition = anchored ? Object.assign({}, target.position, {
            x:target.position.x + (contentPoint ? 0 : shareAnchorScroll.x),
            y:target.position.y + (contentPoint ? 0 : shareAnchorScroll.y),
            mx:Math.max(0, hit.x - target.position.x), my:Math.max(0, hit.y - target.position.y)
          }) : {
            x:Math.max(0, documentPoint?.x ?? point.x + shareAnchorScroll.x),
            y:Math.max(0, documentPoint?.y ?? point.y + shareAnchorScroll.y),
            pageId:target.position.pageId, pagePoint:target.position.pagePoint,
            contentPoint:contentPoint, homePoint:target.position.homePoint
          };
          target.elementId = (pin && (contentPoint || target.position.pagePoint) ? "pin-" : "share-") + crypto.randomUUID();
        }
        currentTarget = target;
        editDraft = null;
        activeCommentId = null;
        preview.cancel();
        activateTarget(target);
        hideHover();
        setStatus("", false);
        render();
        return;
      }
      if (data.type === "od:comment-hover") {
        showHover(safeTarget(data));
        return;
      }
      if (data.type === "od:comment-leave") hideHover();
    }
    function handleChannelMessage(event) {
      var data = event.data;
      if (CONFIG.sharePreview && (event.source !== window.parent || event.origin !== hostOrigin)) return;
      if (!data || data.token !== CONFIG.token || data.channel !== CONFIG.channelName || data.origin !== hostOrigin) return;
      if (CONFIG.sharePreview && data.type === "share-comments-toggle") {
        setCommentsOpen(data.open === true);
        return;
      }
      if (CONFIG.sharePreview && data.type === "share-preview") {
        if (CONFIG.filePath !== data.filePath || data.reset === true) {
          preview.reset(Boolean(data.keepFocus));
          fileDrafts.set(CONFIG.filePath, { target:currentTarget, text:newDraft });
          CONFIG.filePath = data.filePath;
          var savedDraft = fileDrafts.get(CONFIG.filePath);
          currentTarget = savedDraft?.target || null;
          newDraft = savedDraft?.text || "";
          if (!data.keepFocus) activeCommentId = null;
          sharePositions.clear();
          shareAnchorScroll = { x:0, y:0 };
          currentPageId = null;
          hiddenCommentIds.clear();
          liveTargets = Object.create(null);
          verifiedCommentTargets = Object.create(null);
        }
        sourceRevision = data.sourceRevision;
        recoveryScope = JSON.stringify([data.recoveryScope, CONFIG.filePath, sourceRevision]);
        var anchorBridgeChanged = shareAnchorBridge !== (data.anchorBridge === true);
        shareAnchorBridge = data.anchorBridge === true;
        var memberId = data.memberId || null;
        var memberChanged = CONFIG.currentMemberId !== memberId;
        CONFIG.currentMemberId = memberId;
        if (!normalizedMemberId(memberId)) filterRelatedToMe = false;
        CONFIG.currentAuthor = data.author || {};
        if (data.open && !commentMode) setCommentsOpen(true);
        else {
          if (anchorBridgeChanged && shareAnchorBridge) sendCommentMode();
          if (memberChanged) render();
        }
        return;
      }
      if (CONFIG.sharePreview && data.type === "share-anchor-focus") {
        if (shareAnchorBridge && focusRequest === data.payload.requestId) {
          var selected = findComment(data.payload.commentId);
          if (!selected || selected.filePath !== CONFIG.filePath) return;
          var position = recoveredPosition(selected);
          frame.contentWindow?.postMessage(Object.assign({ type:"od:comment-focus" }, data.payload, { position:position }), "*");
        }
        return;
      }
      if (CONFIG.sharePreview && data.type === "share-anchor-focus-cancel") {
        if (shareAnchorBridge) frame.contentWindow?.postMessage({ type:"od:comment-focus-cancel", requestId:data.requestId }, "*");
        return;
      }
      if (CONFIG.sharePreview && data.type === "share-positions") {
        sharePositions = new Map(data.positions);
        var original = currentTarget?.savedPosition;
        if (original && data.scroll) {
          currentTarget.position.x = original.x - data.scroll.x;
          currentTarget.position.y = original.y - data.scroll.y;
          currentTarget.hoverPoint = {
            x:currentTarget.position.x + (original.mx || 0),
            y:currentTarget.position.y + (original.my || 0)
          };
        }
        renderPins();
        refreshPopoverPosition();
        return;
      }
      if (CONFIG.sharePreview && data.type === "share-focus") {
        if (!preview.result(data.requestId, activeCommentId, {}, data.ok)) return;
        showLocationNotice(data.ok ? null : "anchorUnavailable");
        render();
        return;
      }
      if (CONFIG.sharePreview && data.type === "share-hover") {
        if (data.target) showHover(safeTarget(data.target));
        else hideHover();
        return;
      }
      if (CONFIG.sharePreview && data.type === "share-target") {
        if (!commentMode || !capabilities.canCreate) return;
        currentTarget = safeTarget(data.target);
        activeCommentId = null;
        hideHover();
        setStatus("", false);
        render();
        return;
      }
      if (data.type === "ready-ack") {
        connected = true;
        setStatus("", false);
        return;
      }
      if (data.type === "comments-snapshot") {
        connected = true;
        var host = data.capabilities || {};
        capabilities = permissionsFor(Object.assign({}, host, {
          canSend:!CONFIG.sharePreview && host.canSend,
          canEdit:CONFIG.sharePreview ? host.canEdit : true
        }));
        if (!capabilities.multipleFiles) onlyCurrentPage = true;
        comments = Array.isArray(data.comments)
          ? data.comments.map(safeComment).filter(Boolean)
          : [];
        if (activeCommentId && !findComment(activeCommentId)) activeCommentId = null;
        watchCommentAnchors();
        render();
        return;
      }
      if (data.type === "operation-result" && typeof data.requestId === "string") {
        var operation = pending[data.requestId];
        if (!operation) return;
        if (data.ok && typeof operation.onSuccess === "function") operation.onSuccess(safeComment(data.comment));
        else if (CONFIG.sharePreview && data.cancelled === true) setStatus("", false);
        else {
          if (typeof operation.onFailure === "function") operation.onFailure();
          setStatus(CONFIG.sharePreview && typeof data.message === "string" ? data.message : CONFIG.labels.failed, true);
        }
        finishBusy(data.requestId);
        return;
      }
      if (data.type === "closed") {
        connected = false;
        setStatus(CONFIG.labels.failed, true);
      }
    }
    var dragState = null;
    function startDrag(event) {
      if (event.button !== undefined && event.button !== 0) return;
      event.preventDefault();
      dragState = {
        pointerId:event.pointerId,
        startX:event.clientX,
        startY:event.clientY,
        left:parseFloat(popover.style.left) || popover.offsetLeft,
        top:parseFloat(popover.style.top) || popover.offsetTop
      };
      popover.classList.add("comment-popover-dragging");
      try { popoverDrag.setPointerCapture(event.pointerId); } catch (_) {}
      document.addEventListener("pointermove", moveDrag);
      document.addEventListener("pointerup", endDrag);
      document.addEventListener("pointercancel", endDrag);
    }
    function moveDrag(event) {
      if (!dragState) return;
      var width = popover.offsetWidth;
      var height = popover.offsetHeight;
      var maxLeft = Math.max(14, stage.clientWidth - width - 14);
      var maxTop = Math.max(14, stage.clientHeight - height - 14);
      var left = Math.max(14, Math.min(maxLeft, dragState.left + event.clientX - dragState.startX));
      var top = Math.max(14, Math.min(maxTop, dragState.top + event.clientY - dragState.startY));
      popover.style.left = Math.round(left) + "px";
      popover.style.top = Math.round(top) + "px";
    }
    function endDrag() {
      if (!dragState) return;
      dragState = null;
      popover.classList.remove("comment-popover-dragging");
      document.removeEventListener("pointermove", moveDrag);
      document.removeEventListener("pointerup", endDrag);
      document.removeEventListener("pointercancel", endDrag);
    }
    toggle.addEventListener("click", function(event) {
      event.stopPropagation();
      if (!connected) postHost("ready", {});
      setCommentsOpen(!commentMode);
    });
    searchInput.addEventListener("input", function() {
      searchQuery = searchInput.value;
      clearFilteredComment();
      renderList();
      renderPins();
    });
    sortMenuToggle.addEventListener("click", function() {
      sortMenuOpen = !sortMenuOpen;
      renderSortMenu();
    });
    document.addEventListener("click", function(event) {
      if (!popover.hidden && event.target instanceof Element
        && !event.target.closest(${JSON.stringify(COMMENT_POPOVER_DISMISS_EXCLUSIONS)})) closePopover();
    }, true);
    document.addEventListener("click", function(event) {
      if (!sortMenuOpen || sortMenuWrap.contains(event.target)) return;
      sortMenuOpen = false;
      renderSortMenu();
    });
    document.addEventListener("keydown", function(event) {
      if (event.key !== "Escape" || !sortMenuOpen) return;
      event.preventDefault();
      sortMenuOpen = false;
      renderSortMenu();
      sortMenuToggle.focus();
    });
    panel.addEventListener("keydown", function(event) {
      if (event.key !== "Escape" || event.defaultPrevented || sortMenuOpen) return;
      event.preventDefault();
      setCommentsOpen(false);
      toggle.focus();
    });
    panelClose.addEventListener("click", function() {
      setCommentsOpen(false);
      toggle.focus();
    });
    popoverClose.addEventListener("click", dismissPopover);
    popoverDrag.addEventListener("pointerdown", startDrag);
    popover.addEventListener("keydown", function(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        dismissPopover();
      }
    });
    function resetFrameTargets() {
      liveTargets = Object.create(null);
      hiddenCommentIds.clear();
      shareAnchorScroll = { x:0, y:0 };
      pinSession = null;
      lastPinPayload = null;
      contentOrigins.clear();
      verifiedCommentTargets = Object.create(null);
      if (CONFIG.sharePreview && shareAnchorBridge) sharePositions.clear();
    }
    function onFrameLoad(event) {
      if (event.target !== frame) return;
      replayLoading = false;
      resetFrameTargets();
      sendCommentMode();
      if (!commentMode) return;
      var selected = findComment(activeCommentId);
      activateTarget(selected || currentTarget);
      if (selected && focusRequest && (!CONFIG.sharePreview || frame !== originalFrame)) sendCommentFocus(selected);
    }
    frame.addEventListener("load", onFrameLoad);
    window.addEventListener("message", handleFrameMessage);
    if (CONFIG.sharePreview) {
      window.addEventListener("message", handleChannelMessage);
    }
    if (CONFIG.parentToolbar && !CONFIG.sharePreview) {
      window.addEventListener("message", function(event) {
        if (event.source !== window.parent || event.origin !== hostOrigin || !event.data) return;
        if (event.data.type === "od:preview-comments-toggle") toggle.click();
        if (event.data.type === "od:preview-navigation-connect" || event.data.type === "od:preview-navigation-toggle") {
          frame.contentWindow?.postMessage(event.data, "*");
        }
      });
      window.addEventListener("message", function(event) {
        if (event.source !== frame.contentWindow || event.data?.type !== "od:preview-navigation-state") return;
        window.parent.postMessage(event.data, hostOrigin);
      });
      frame.addEventListener("load", function() {
        frame.contentWindow?.postMessage({ type:"od:preview-navigation-connect" }, "*");
      });
    }
    function relayCommentAlt(event) {
      if (commentMode && event.key === "Alt") sendFrame("od:comment-modifiers", { altKey:event.altKey });
    }
    window.addEventListener("keydown", relayCommentAlt, true);
    window.addEventListener("keyup", relayCommentAlt, true);
    window.addEventListener("blur", function() {
      if (commentMode) sendFrame("od:comment-modifiers", { altKey:false });
    });
    window.addEventListener("resize", positionPopover);
    window.addEventListener("pagehide", function() {
      if (popoverPositionFrame) cancelAnimationFrame(popoverPositionFrame);
      popoverPositionFrame = 0;
      if (popoverResizeObserver) popoverResizeObserver.disconnect();
      postHost("closed", {});
    });
    try {
      if (CONFIG.sharePreview) {
        postHost("ready", {});
      } else if (typeof BroadcastChannel === "function") {
        channel = new BroadcastChannel(CONFIG.channelName);
        channel.addEventListener("message", handleChannelMessage);
        postHost("ready", {});
      } else {
        setStatus(CONFIG.labels.failed, true);
      }
    } catch (_) {
      setStatus(CONFIG.labels.failed, true);
    }
    observePopoverResize();
    render();
    setTimeout(sendCommentMode, 0);
  })();
  </script>
</body>
</html>`;
}
