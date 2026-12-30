import { createHash } from 'node:crypto';
import { LANZ_DEFAULT_MODEL, LANZ_OPENAI_BASE_URL, type ConversationSuggestionsRequest, type ConversationSuggestionsResponse } from '@open-design/contracts';
import { LanzAccountService } from '../integrations/lanz-account.js';
import type { SqliteDb } from '../db.js';
import { conversationSuggestionsPrompt } from '../prompts/conversation-suggestions.js';
import { redactSecrets } from '../redact.js';
import { readLanzCompletion } from '../runtimes/lanz-vision-extraction.js';
import { ModelConnectionStore } from '../storage/model-connections.js';

interface Turn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: string | null;
  files: string | null;
}

function visibleContext({ role, content, files }: Turn) {
  const text = redactSecrets(content
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/<(artifact|question-form|think)\b[\s\S]*?(?:<\/\1>|$)/gi, ' ')
    .replace(/https?:\/\/\S+|data:\S+/gi, ' '))
    .replace(/\s+/g, ' ').trim().slice(0, 600);
  const formats = new Set<string>();
  if (files && role === 'assistant') {
    for (const file of JSON.parse(files)) {
      if (typeof file?.kind === 'string' && /^[a-z-]{1,20}$/.test(file.kind)) formats.add(file.kind);
      if (formats.size === 5) break;
    }
  }
  return { role, text, formats: [...formats] };
}

export function createConversationSuggester(
  db: SqliteDb, dataDir: string,
  lanz: Pick<LanzAccountService, 'load'> = new LanzAccountService(dataDir),
) {
  // Keep one turn per conversation, shared across panes, without storing transcripts.
  const cache = new Map<string, { key: string; result: Promise<ConversationSuggestionsResponse> }>();
  return async (conversationId: string, request: ConversationSuggestionsRequest): Promise<ConversationSuggestionsResponse> => {
    // Read just the last three exchanges, without deserializing agent events or attachments.
    const recent = db.prepare(`
      SELECT id, role, substr(content, 1, 4096) AS content, run_status AS status, produced_files_json AS files
      FROM messages WHERE conversation_id = ? AND role IN ('user', 'assistant')
      ORDER BY position DESC LIMIT 6
    `).all(conversationId) as Turn[];
    const last = recent[0];
    if (!last || last.role !== 'assistant' || (last.status && last.status !== 'succeeded')
      || (request.latestMessageId && request.latestMessageId !== last.id)) return { suggestions: [] };
    const turns = recent.reverse()
      .filter(turn => !turn.status || turn.status === 'succeeded' || turn.role === 'user')
      .map(visibleContext)
      .filter(turn => turn.text || turn.formats.length);
    if (turns.at(-1)?.role !== 'assistant' || !turns.some(turn => turn.role === 'user')) return { suggestions: [] };

    const connection = new ModelConnectionStore(dataDir).resolve('lanz');
    const model = connection.model.trim() || LANZ_DEFAULT_MODEL;
    const account = connection.apiKey ? null : await lanz.load();
    const apiKey = connection.apiKey || (account?.ok ? account.apiKey : '');
    if (!apiKey) return { suggestions: [], fallbackReason: 'unavailable' };
    const locale = request.locale ?? 'zh-CN';
    const transcript = JSON.stringify(turns);
    const key = createHash('sha256')
      .update(JSON.stringify([apiKey, model, locale, conversationId, last.id, transcript])).digest('hex');
    const cached = cache.get(conversationId);
    cache.delete(conversationId);
    if (cached?.key === key) {
      cache.set(conversationId, cached);
      return cached.result;
    }
    if (cache.size >= 64) cache.delete(cache.keys().next().value!);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    const result = generateSuggestions(apiKey, model, locale, transcript, controller.signal)
      .catch((error): ConversationSuggestionsResponse => ({
        suggestions: [],
        fallbackReason: controller.signal.aborted ? 'timeout' : error instanceof SyntaxError ? 'invalid_response' : 'unavailable',
      }))
      .finally(() => clearTimeout(timeout));
    cache.set(conversationId, { key, result });
    const response = await result;
    if (!response.suggestions.length && cache.get(conversationId)?.result === result) cache.delete(conversationId);
    return response;
  };
}

async function generateSuggestions(
  apiKey: string, model: string, locale: 'zh-CN' | 'en', transcript: string, signal: AbortSignal,
): Promise<ConversationSuggestionsResponse> {
  const response = await fetch(`${LANZ_OPENAI_BASE_URL}/chat/completions`, {
    method: 'POST', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model, stream: true, max_tokens: 1024, temperature: 0.3,
      messages: [
        { role: 'system', content: conversationSuggestionsPrompt(locale) },
        { role: 'user', content: transcript },
      ],
    }),
  });
  if (!response.ok) return { suggestions: [], fallbackReason: 'unavailable' };
  const result = await readLanzCompletion(response);
  if (result.finishReason === 'length' || result.issue === 'output_limit') {
    return { suggestions: [], fallbackReason: 'truncated' };
  }
  if (result.issue || result.finishReason !== 'stop') return { suggestions: [], fallbackReason: 'invalid_response' };
  const items: unknown = JSON.parse(result.text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1'));
  if (!Array.isArray(items)) return { suggestions: [], fallbackReason: 'invalid_response' };
  const suggestions = new Set<string>();
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (text.length < 4 || text.length > (locale === 'en' ? 80 : 40)
      || /[<>\r\n`]|https?:\/\/|\[REDACTED/i.test(text) || redactSecrets(text) !== text) continue;
    suggestions.add(text);
    if (suggestions.size === 5) break;
  }
  return suggestions.size >= 3
    ? { suggestions: [...suggestions] }
    : { suggestions: [], fallbackReason: 'invalid_response' };
}
