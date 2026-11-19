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
  maxChars = 600_000,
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
  if (message.length > maxChars)
    throw new Error(
      'Conversation context exceeds the handoff budget. Start a side conversation or compact the history before switching.',
    );
  return { priorTranscript, message, messageIds: prior.map((t) => t.id) };
}
