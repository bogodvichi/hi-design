import type { ModelTokenLimits } from '../runtimes/model-token-limits.js';

interface Turn {
  id: string;
  role: string;
  content?: string;
  agentId?: string;
  runStatus?: string;
  attachments?: unknown[];
  producedFiles?: unknown[];
  [key: string]: unknown;
}
/** Provider-neutral visible history. Never replay private thinking or native tool envelopes. */
export function buildConversationHandoff(
  turns: Turn[],
  currentUserId: string | null,
  currentPrompt: string,
) {
  const boundary = currentUserId
    ? turns.findIndex((t) => t.id === currentUserId)
    : -1;
  const prior = (boundary < 0 ? turns : turns.slice(0, boundary)).filter(
    (t) =>
      t.role === 'user' ||
      (t.role === 'assistant' &&
        !['running', 'queued'].includes(t.runStatus ?? '')),
  );
  const frame = (role: string, text: string) =>
    `## ${role}\n${text.replace(/^## (user|assistant)\s*$/gm, '\\## $1')}`;
  const priorTranscript = prior
    .map((t) =>
      frame(
        t.role,
        [
          t.content ?? '',
          t.attachments?.length
            ? `Historical attachment references (not inlined): ${JSON.stringify(t.attachments)}`
            : '',
          t.producedFiles?.length
            ? `Historical outputs (verify current contents): ${JSON.stringify(t.producedFiles)}`
            : '',
        ]
          .filter(Boolean)
          .join('\n'),
      ),
    )
    .join('\n\n');
  const message = [priorTranscript, frame('user', currentPrompt)]
    .filter(Boolean)
    .join('\n\n');
  return { priorTranscript, message, messageIds: prior.map((t) => t.id) };
}

/** Estimate the complete text payload for heterogeneous model tokenizers. */
export function conversationHandoffBudgetError(prompt: string, limits: ModelTokenLimits): string | null {
  // UTF-8 length gives multilingual text more weight than UTF-16 character count.
  const estimatedInput = Math.ceil(Buffer.byteLength(prompt, 'utf8') / 3);
  const availableInput = Math.max(0, limits.context - limits.output);
  if (estimatedInput <= availableInput) return null;
  return `Conversation history exceeds the target model's context window. The prompt uses an estimated ${estimatedInput} tokens, with ${availableInput} tokens available after reserving ${limits.output} for output. Choose a model with a larger window, compact the history, or start a side conversation.`;
}
