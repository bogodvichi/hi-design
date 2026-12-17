import { useEffect, useRef } from 'react';

import {
  refreshDeveloperToolsStatus,
  type DeveloperToolsStatusInput,
  type DeveloperToolsStatusSnapshot,
} from '../providers/developer-tools-status';

export interface UseDevelopmentPreviewTabAutoCloseOptions extends DeveloperToolsStatusInput {
  /** Latest daemon developer-tools snapshot for the active conversation. */
  snapshot: DeveloperToolsStatusSnapshot;
  /** Whether the local-preview browser tab is currently open in the workspace. */
  previewTabOpen: boolean;
  /** Asks the workspace to close the local-preview browser tab. */
  onClose: () => void;
}

/**
 * Closes the local-preview workspace tab once the daemon reports the preview
 * service is gone (`stopped` / `failed`).
 *
 * The verdict is confirmed twice on purpose: the first dead snapshot only
 * arms the hook and forces a fresh daemon read, and the tab is closed only when
 * a NEW snapshot object (a completed poll or an adopted action response)
 * still reports the preview dead. That keeps a stale cached snapshot — the
 * provider keeps the last status across mounts, so re-entering a task can
 * replay one — and a restart race from tearing down a healthy tab.
 */
export function useDevelopmentPreviewTabAutoClose({
  projectId,
  conversationId,
  workspaceContext,
  snapshot,
  previewTabOpen,
  onClose,
}: UseDevelopmentPreviewTabAutoCloseOptions): void {
  const latestRef = useRef({ projectId, conversationId, workspaceContext, onClose });
  latestRef.current = { projectId, conversationId, workspaceContext, onClose };
  const key = statusInputKey({ projectId, conversationId, workspaceContext });
  const armedRef = useRef<{ key: string; snapshot: DeveloperToolsStatusSnapshot } | null>(null);

  useEffect(() => {
    const armed = armedRef.current;
    if (!previewTabOpen || (armed && armed.key !== key)) {
      armedRef.current = null;
    }
    if (!previewTabOpen) return;
    if (!isDeadPreview(snapshot)) {
      armedRef.current = null;
      return;
    }
    const current = armedRef.current;
    if (!current) {
      armedRef.current = { key, snapshot };
      const input = latestRef.current;
      refreshDeveloperToolsStatus({
        projectId: input.projectId,
        conversationId: input.conversationId,
        workspaceContext: input.workspaceContext,
      });
      return;
    }
    // Same snapshot object: the forced read has not landed yet.
    if (current.snapshot === snapshot) return;
    armedRef.current = null;
    latestRef.current.onClose();
    // `latestRef` intentionally replaces the unstable input objects in the deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, previewTabOpen, snapshot]);
}

function isDeadPreview(snapshot: DeveloperToolsStatusSnapshot): boolean {
  // An unavailable status is a failed READ, not a dead preview.
  if (snapshot.unavailable) return false;
  const state = snapshot.status?.preview.state;
  return state === 'stopped' || state === 'failed';
}

function statusInputKey(input: DeveloperToolsStatusInput): string {
  return [
    input.projectId,
    input.conversationId,
    input.workspaceContext?.workspaceId,
    input.workspaceContext?.workspaceMemberId,
    input.workspaceContext?.workspaceType,
  ].map(value => String(value ?? '').trim()).join('\0');
}
