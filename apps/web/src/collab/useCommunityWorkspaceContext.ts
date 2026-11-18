import { useEffect, useState } from 'react';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import {
  currentWorkspaceAccountGeneration,
  readWorkspaceDirectoryForCurrentGeneration,
  useWorkspaceContext,
  workspaceContextFromDirectoryItem,
} from './useWorkspaceContext';

/** Community publishing uses the account's home, independently of the active project team. */
export function useCommunityWorkspaceContext() {
  const { accountGeneration = currentWorkspaceAccountGeneration() } = useWorkspaceContext();
  const [result, setResult] = useState<{ generation: number; context: WorkspaceCollabContext | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void readWorkspaceDirectoryForCurrentGeneration().then((directory) => {
      const home = directory.items.find((item) => item.isDefaultTeam
        && item.memberStatus === 'active' && item.lifecycleState === 'active');
      if (!cancelled) setResult({ generation: accountGeneration, context: home ? workspaceContextFromDirectoryItem(home) : null });
    }).catch(() => {
      if (!cancelled) setResult({ generation: accountGeneration, context: null });
    });
    return () => { cancelled = true; };
  }, [accountGeneration]);
  return {
    context: result?.generation === accountGeneration ? result.context : null,
    loading: result?.generation !== accountGeneration,
  };
}
