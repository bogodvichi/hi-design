import { useCallback, useMemo } from 'react';

import type {
  DevelopmentAction,
  WorkspaceCollabContext,
} from '@open-design/contracts';

import {
  adoptDeveloperToolsStatus,
  markDeveloperToolsStatusUnavailable,
  refreshDeveloperToolsStatus,
  useDeveloperToolsStatus,
} from '../providers/developer-tools-status';
import { requestDeveloperTools } from '../providers/developer-tools';

export type VueShareCompileState =
  | 'checking'
  | 'uncompiled'
  | 'building'
  | 'ready'
  | 'stale'
  | 'failed';

export function vueShareCompileStateFromBuild(
  status: { build: { status: string } | null; artifactPresent?: boolean },
): VueShareCompileState {
  if (status.build?.status === 'ready') return 'ready';
  if (status.build?.status === 'building') return 'building';
  // A deleted output makes recorded stale state meaningless for sharing.
  if (status.artifactPresent === false && status.build?.status !== 'failed') {
    return 'uncompiled';
  }
  if (status.build?.status === 'stale') return 'stale';
  if (status.build?.status === 'failed') return 'failed';
  return 'uncompiled';
}

/** Older daemons do not report artifactPresent; ready/stale still imply an output. */
export function vueArtifactPresentFromBuild(
  status: { build: { status: string } | null; artifactPresent?: boolean },
): boolean {
  if (typeof status.artifactPresent === 'boolean') return status.artifactPresent;
  return status.build?.status === 'ready' || status.build?.status === 'stale';
}

interface UseVueShareCompileGateOptions {
  open: boolean;
  enabled: boolean;
  projectId: string;
  conversationId?: string | null;
  workspaceContext?: WorkspaceCollabContext | null;
  compileDisabled?: boolean;
  onDevelopmentPrompt?: (
    prompt: string,
    action: DevelopmentAction,
  ) => Promise<unknown> | unknown;
  onDevelopmentError?: (message: string) => void;
}

export function useVueShareCompileGate({
  open,
  enabled,
  projectId,
  conversationId,
  workspaceContext,
  compileDisabled = false,
  onDevelopmentPrompt,
  onDevelopmentError,
}: UseVueShareCompileGateOptions) {
  const snapshot = useDeveloperToolsStatus({
    projectId,
    conversationId: conversationId ?? '',
    workspaceContext,
    active: open && enabled && Boolean(conversationId),
    interval: () => snapshot.status?.build?.status === 'building' ? 2500 : 5000,
  });

  const state = useMemo(() => {
    if (!conversationId) return 'uncompiled' as const;
    if (!snapshot.status) return 'checking' as const;
    return vueShareCompileStateFromBuild(snapshot.status);
  }, [conversationId, snapshot.status]);
  const artifactPresent = useMemo(
    () => Boolean(conversationId && snapshot.status && vueArtifactPresentFromBuild(snapshot.status)),
    [conversationId, snapshot.status],
  );

  const compileArtifact = useCallback(async () => {
    if (
      !enabled
      || !conversationId
      || !onDevelopmentPrompt
      || compileDisabled
    ) {
      return;
    }

    try {
      const result = await requestDeveloperTools(
        projectId,
        conversationId,
        workspaceContext,
        { action: 'prompt-build' },
      );
      const outcome = result.prompt
        ? await onDevelopmentPrompt(result.prompt, 'build')
        : undefined;
      const statusInput = { projectId, conversationId, workspaceContext };
      adoptDeveloperToolsStatus(statusInput, result.status);
      if (outcome === 'restore-draft') {
        refreshDeveloperToolsStatus(statusInput);
        return;
      }
      refreshDeveloperToolsStatus(statusInput);
    } catch (error) {
      markDeveloperToolsStatusUnavailable({ projectId, conversationId, workspaceContext });
      refreshDeveloperToolsStatus({ projectId, conversationId, workspaceContext });
      onDevelopmentError?.(error instanceof Error ? error.message : String(error));
    }
  }, [
    compileDisabled,
    conversationId,
    enabled,
    onDevelopmentError,
    onDevelopmentPrompt,
    projectId,
    workspaceContext,
  ]);

  return {
    state,
    artifactPresent,
    compileArtifact,
  };
}
