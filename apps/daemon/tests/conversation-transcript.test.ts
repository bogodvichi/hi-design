import { describe, expect, it } from 'vitest';
import { buildConversationHandoff, conversationHandoffBudgetError } from '../src/prompts/conversation-transcript.js';

describe('cross-runtime conversation history', () => {
  it('carries corrections across Codex, API and Claude without replaying tool calls or the current turn twice', () => {
    const result = buildConversationHandoff(
      [
        { id: '1', role: 'user', content: 'Use a blue background.' },
        {
          id: '2',
          role: 'assistant',
          agentId: 'codex',
          content: 'Blue selected.',
          runStatus: 'succeeded',
        },
        { id: '3', role: 'user', content: 'Correction: use green.' },
        {
          id: '4',
          role: 'assistant',
          agentId: 'openai-api',
          content: 'Green confirmed.',
          runStatus: 'succeeded',
          events: [
            { kind: 'thinking', text: 'private thoughts' },
            { kind: 'tool_use', name: 'Write', input: { secret: 'hidden' } },
          ],
        },
        { id: '5', role: 'user', content: 'Continue.' },
        {
          id: '6',
          role: 'assistant',
          content: 'in-flight',
          runStatus: 'running',
        },
        { id: '7', role: 'user', content: 'future concurrent turn' },
      ],
      '5',
      'Continue.',
    );
    expect(result.priorTranscript).toContain('blue background');
    expect(result.priorTranscript).toContain('Correction: use green');
    expect(result.message.match(/Continue\./g)).toHaveLength(1);
    expect(result.message).not.toMatch(
      /private thoughts|hidden|in-flight|future concurrent/,
    );
    expect(result.messageIds).toEqual(['1', '2', '3', '4']);
  });
  it('retains corrections verbatim and uses the target window minus reserved output tokens', () => {
    const correction = 'A'.repeat(13_000) + ' FINAL REQUIREMENT';
    const { message, priorTranscript } = buildConversationHandoff(
      [{ id: '1', role: 'user', content: correction }],
      null,
      'Next',
    );
    expect(priorTranscript).toContain(correction);
    expect(conversationHandoffBudgetError(message, { context: 8_192, output: 1_024 })).toBeNull();
    expect(conversationHandoffBudgetError(message, { context: 8_192, output: 4_096 })).toMatch(/context window/);
    expect(conversationHandoffBudgetError(message, { context: 4_096, output: 1_024 })).toMatch(/context window/);
  });
});
