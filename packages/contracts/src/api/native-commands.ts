import type { ChatMessage } from './chat.js';

export interface CompactConversationRequest {
  instructions?: string;
  locale?: string;
}

export interface CompactConversationResponse {
  compacted: boolean;
  preTokens?: number;
  message: ChatMessage;
}

/** Only a command occupying the whole input is dispatched to the runtime. */
export function parseCompactCommand(text: string): CompactConversationRequest | null {
  const match = /^\/compact(?:[ \t]+([^\n]*))?$/.exec(text.trim());
  return match ? { instructions: match[1]?.trim() ?? '' } : null;
}

/** HTTP request-size limits apply to the serialized payload, including media. */
export function isRequestBodySizeError(text: string): boolean {
  return /\b(?:request body (?:so|too) large|payload too large|request entity too large|request body exceeds configured limit|(?:request|request_body|payload)_too_large|HTTP(?:\/\d(?:\.\d)?)?\s+413|status(?:[ _-]?code)?["']?(?:\s*[:=]\s*|\s+)413)\b/i.test(text);
}

/** Includes legacy persisted errors that predate structured failure details. */
export function isContextSizeError(text: string): boolean {
  return /\b(?:prompt (?:is )?too (?:long|large)|context (?:window|length|size).*exceed(?:ed|s)?|context_(?:length|window)_exceeded|maximum context length|context too large|too many tokens|prefill context too large)\b/i.test(text);
}

const OPEN_CODE_HANDOFF_HEADINGS = [
  '## Objective',
  '## Important Details',
  '## Work State',
  '### Completed',
  '### Active',
  '### Blocked',
  '## Next Move',
  '## Relevant Files',
];

/** Recognizes the runtime's legacy handoff text when the stream omits its structured event. */
export function isOpenCodeHandoffSummary(text: string): boolean {
  const summary = text.trim();
  if (!/^## Objective\r?\n/.test(summary)) return false;
  const headings = summary.match(/^#{2,3} [^\r\n]+/gm);
  return headings?.length === OPEN_CODE_HANDOFF_HEADINGS.length &&
    headings.every((heading, index) => heading.trimEnd() === OPEN_CODE_HANDOFF_HEADINGS[index]);
}
