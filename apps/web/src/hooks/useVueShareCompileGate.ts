import { useCallback, useEffect, useState } from 'react';

import type {
  DevelopmentAction,
  WorkspaceCollabContext,
} from '@open-design/contracts';

import { requestDeveloperTools } from '../providers/developer-tools';

export type VueShareCompileState = 'checking' | 'uncompiled' | 'building' | 'ready' | 'stale';

export function vueShareCompileStateFromBuild(
  status: { build: { status: string } | null },
): VueShareCompileState {
  if (status.build?.status === 'ready') return 'ready';
  if (status.build?.status === 'building') return 'building';
  if (status.build?.status === 'stale') return 'stale';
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
  const [state, setState] = useState<VueShareCompileState>('checking');
  const [artifactPresent, setArtifactPresent] = useState(false);
  const [pollKey, setPollKey] = useState(0);

  useEffect(() => {
    if (!open || !enabled) return;
    setState('checking');
    setArtifactPresent(false);
  }, [conversationId, enabled, open, projectId]);

  useEffect(() => {
    if (!open || !enabled) return;
    if (!conversationId) {
      setState('uncompiled');
      setArtifactPresent(false);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const result = await requestDeveloperTools(
          projectId,
          conversationId,
          workspaceContext,
          undefined,
          controller.signal,
        );
        if (cancelled) return;
        const next = vueShareCompileStateFromBuild(result.status);
        setState(next);
        setArtifactPresent(vueArtifactPresentFromBuild(result.status));
        // The share dialog must keep reflecting the live artifact state: a
        // finished build or a source edit changes what sharing is allowed to do.
        if (!cancelled) timer = setTimeout(() => void poll(), next === 'building' ? 2500 : 5000);
        return;
      } catch {
        if (cancelled) return;
        setState('uncompiled');
        setArtifactPresent(false);
        return;
      }
    };

    void poll();
    return () => {
      cancelled = true;
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [
    conversationId,
    enabled,
    open,
    pollKey,
    projectId,
    workspaceContext,
  ]);

  const compileArtifact = useCallback(async () => {
    if (
      !enabled
      || !conversationId
      || !onDevelopmentPrompt
      || compileDisabled
    ) {
      return;
    }

    setState('building');
    setPollKey(value => value + 1);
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
      if (outcome === 'restore-draft') {
        setState('uncompiled');
        setArtifactPresent(false);
        return;
      }
      const next = vueShareCompileStateFromBuild(result.status);
      setState(next === 'uncompiled' && result.prompt ? 'building' : next);
      setArtifactPresent(vueArtifactPresentFromBuild(result.status));
      setPollKey(value => value + 1);
    } catch (error) {
      setState('uncompiled');
      setArtifactPresent(false);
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
