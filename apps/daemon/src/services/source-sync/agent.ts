/**
 * Agent selection for a hidden source-sync run.
 *
 * The hidden run has no client to choose an agent, so it follows the
 * conversation the user is editing in: that conversation's agent is the one
 * the user already picked and is signed in to. Detection is a last resort —
 * "the first available agent" can be an agent the user never runs, and a run
 * that starts on it fails on sign-in before it can touch any source.
 */

export interface SourceSyncAgentSelection {
  /** Agent of the visible conversation's most recent turn, when it has one. */
  conversationAgentId: string | null;
  /** Agent configured in Settings, used when the conversation has no agent. */
  configuredAgentId: string | null;
  /** Detected agents in daemon order; only consulted when nothing else is known. */
  detectAvailableAgentIds: () => Promise<string[]>;
}

function normalizeAgentId(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export async function resolveSourceSyncAgentId(
  selection: SourceSyncAgentSelection,
): Promise<string | null> {
  const conversationAgentId = normalizeAgentId(selection.conversationAgentId);
  if (conversationAgentId) return conversationAgentId;
  const configuredAgentId = normalizeAgentId(selection.configuredAgentId);
  if (configuredAgentId) return configuredAgentId;
  const detected = await selection.detectAvailableAgentIds().catch(() => []);
  for (const candidate of detected) {
    const agentId = normalizeAgentId(candidate);
    if (agentId) return agentId;
  }
  return null;
}
