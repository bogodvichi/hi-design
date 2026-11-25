import { isOpenCodeHandoffSummary } from '@open-design/contracts';
import type { AgentEvent } from '../types';

const OPENCODE_AGENT_IDS = new Set(['opencode', 'byok-opencode', 'openai-api']);

/** Some OpenCode streams persist handoffs as prose without the compaction event. */
export function restoreOpenCodeCompactionEvents(
  events: AgentEvent[],
  agentId: string | undefined,
  messageId: string,
): AgentEvent[] {
  if (!agentId || !OPENCODE_AGENT_IDS.has(agentId)) return events;
  if (events.some((event) => event.kind === 'context_compaction')) return events;
  const firstTool = events.findIndex((event) => event.kind === 'tool_use');
  if (firstTool < 0) return events;
  let lastTool = events.length - 1;
  while (lastTool > firstTool && events[lastTool]?.kind !== 'tool_use') lastTool--;
  if (lastTool === firstTool) return events;

  // Only recover a complete handoff between two tool phases. A final reply
  // can use the same headings, especially when it summarizes the work done.
  return events.map((event, index) => (
    index > firstTool && index < lastTool && event.kind === 'text' && isOpenCodeHandoffSummary(event.text)
      ? { kind: 'context_compaction', id: `${messageId}:handoff:${index}`, phase: 'completed', summary: event.text }
      : event
  ));
}
