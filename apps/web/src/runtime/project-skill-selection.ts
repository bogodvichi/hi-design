import type { ChatRequest, ChatSessionMode } from '@open-design/contracts';

export function projectSkillForTurn(input: {
  skillId: string | null | undefined;
  mode: ChatSessionMode;
  isRetry: boolean;
  history: ReadonlyArray<{ role: string; agentId?: string | undefined; agentName?: string | undefined }>;
  agentId: string | undefined;
  agentName: string | undefined;
}): Pick<ChatRequest, 'skillId' | 'skillIdSource'> {
  const skillId = input.skillId ?? null;
  if (!skillId) return { skillId };
  const inline = { skillId, skillIdSource: 'project-inline' as const };
  if (input.isRetry || (input.mode !== 'chat' && input.mode !== 'plan')) return inline;
  for (let i = input.history.length - 1; i >= 0; i--) {
    const prior = input.history[i];
    if (prior?.role !== 'assistant') continue;
    if (!input.agentId || !input.agentName || prior.agentId !== input.agentId || prior.agentName !== input.agentName) {
      return inline;
    }
    break;
  }
  return { skillId, skillIdSource: 'project' };
}
