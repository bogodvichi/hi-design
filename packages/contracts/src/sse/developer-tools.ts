// Linked-branch preview refresh — thin project-scoped SSE signal.
//
// This is a SIGNAL, not a payload: it tells an open project view that files in
// the linked branch's runtime checkout changed while its preview service is
// running, so the preview tab must be reopened or reloaded. It rides the
// existing `/api/projects/:id/events` stream and carries only the ids and URL
// needed to act on it.
//
// The daemon emits it only for a project with a linked Git branch whose
// preview service is running; a project without a branch, or a branch whose
// service is not running, never produces it.

/** Files behind a running linked-branch preview changed; refresh the preview tab. */
export const DEVELOPMENT_PREVIEW_REFRESH_EVENT = 'development-preview-refresh' as const;

export interface DevelopmentPreviewRefreshSsePayload {
  type: typeof DEVELOPMENT_PREVIEW_REFRESH_EVENT;
  projectId: string;
  /** Conversation whose preview service is running. */
  conversationId: string;
  /** Currently running preview URL to reopen or reload. */
  url: string;
  /** Emit time (epoch ms); advisory only. */
  at?: number;
}
