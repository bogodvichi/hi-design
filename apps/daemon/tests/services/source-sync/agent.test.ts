import { describe, expect, it, vi } from 'vitest';

import { resolveSourceSyncAgentId } from '../../../src/services/source-sync/agent.js';

describe('resolveSourceSyncAgentId', () => {
  it('follows the visible conversation agent without detecting agents', async () => {
    const detectAvailableAgentIds = vi.fn(async () => ['amr', 'codex']);

    const agentId = await resolveSourceSyncAgentId({
      conversationAgentId: 'codex',
      configuredAgentId: 'claude',
      detectAvailableAgentIds,
    });

    expect(agentId).toBe('codex');
    expect(detectAvailableAgentIds).not.toHaveBeenCalled();
  });

  it('falls back to the configured agent when the conversation has none', async () => {
    const detectAvailableAgentIds = vi.fn(async () => ['amr']);

    const agentId = await resolveSourceSyncAgentId({
      conversationAgentId: null,
      configuredAgentId: 'claude',
      detectAvailableAgentIds,
    });

    expect(agentId).toBe('claude');
    expect(detectAvailableAgentIds).not.toHaveBeenCalled();
  });

  it('detects an agent only when neither the conversation nor Settings names one', async () => {
    const agentId = await resolveSourceSyncAgentId({
      conversationAgentId: '  ',
      configuredAgentId: '',
      detectAvailableAgentIds: async () => ['', 'amr', 'codex'],
    });

    expect(agentId).toBe('amr');
  });

  it('returns null when detection fails', async () => {
    const agentId = await resolveSourceSyncAgentId({
      conversationAgentId: null,
      configuredAgentId: null,
      detectAvailableAgentIds: async () => {
        throw new Error('detection exploded');
      },
    });

    expect(agentId).toBeNull();
  });
});
