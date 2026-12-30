import { useEffect, useState } from 'react';
import type {
  ConversationSuggestionsRequest, ConversationSuggestionsResponse, WorkspaceCollabContext,
} from '@open-design/contracts';
import { workspaceIdentityCacheKey, workspaceProjectHeaders } from '../collab/workspace-identity';
import type { Locale } from '../i18n/types';
import type { PlaceholderScenario } from './home-hero/placeholderScenarios';

export interface SuggestionTurn {
  conversationId: string;
  latestMessageId: string;
}

export function useConversationSuggestions(
  turn: SuggestionTurn | undefined,
  projectId: string | null,
  locale: Locale,
  workspace: WorkspaceCollabContext | null,
  accountGeneration: number,
) {
  const conversationId = turn?.conversationId;
  const latestMessageId = turn?.latestMessageId;
  const key = JSON.stringify([
    accountGeneration, workspaceIdentityCacheKey(workspace), projectId, conversationId, latestMessageId, locale,
  ]);
  const [result, setResult] = useState<{ key: string; scenarios: PlaceholderScenario[] }>();
  useEffect(() => {
    if (!projectId || !conversationId || !latestMessageId || result?.key === key) return;
    const controller = new AbortController();
    let timeout: number | undefined;
    const timer = window.setTimeout(async () => {
      timeout = window.setTimeout(() => controller.abort(), 12_000);
      const body: ConversationSuggestionsRequest = { locale, latestMessageId };
      const url = `/api/projects/${encodeURIComponent(projectId)}/conversations/${encodeURIComponent(conversationId)}/suggestions`;
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(workspace ? workspaceProjectHeaders(workspace) : {}) },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (!response.ok) return;
        const { suggestions }: ConversationSuggestionsResponse = await response.json();
        if (controller.signal.aborted || !Array.isArray(suggestions) || suggestions.length < 3
          || suggestions.some(text => typeof text !== 'string' || !text.trim())) return;
        setResult({ key, scenarios: suggestions.map((text, i) => ({ id: 'ai-' + i, chipId: 'project', text })) });
      } catch {
        // Suggestions are optional. Keep the local rotation on cancellation or failure.
      } finally {
        window.clearTimeout(timeout);
      }
    }, 350);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [projectId, conversationId, latestMessageId, locale, workspace, key, result?.key]);
  return result?.key === key ? result.scenarios : undefined;
}
