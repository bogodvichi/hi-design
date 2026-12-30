import { createHash } from 'node:crypto';
import { LANZ_DEFAULT_MODEL, LANZ_OPENAI_BASE_URL, type ConversationSuggestionsRequest } from '@open-design/contracts';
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
  // Share in-flight work and completed results between panes without retaining transcripts.
  const cache = new Map<string, { until: number; result: Promise<string[]> }>();
  return async (conversationId: string, request: ConversationSuggestionsRequest): Promise<string[]> => {
    // Read just the last three exchanges, without deserializing agent events or attachments.
    const recent = db.prepare(`
      SELECT id, role, substr(content, 1, 4096) AS content, run_status AS status, produced_files_json AS files
      FROM messages WHERE conversation_id = ? AND role IN ('user', 'assistant')
      ORDER BY position DESC LIMIT 6
    `).all(conversationId) as Turn[];
    const last = recent[0];
    if (!last || last.role !== 'assistant' || (last.status && last.status !== 'succeeded')
      || (request.latestMessageId && request.latestMessageId !== last.id)) return [];
    const turns = recent.reverse()
      .filter(turn => !turn.status || turn.status === 'succeeded' || turn.role === 'user')
      .map(visibleContext)
      .filter(turn => turn.text || turn.formats.length);
    if (turns.at(-1)?.role !== 'assistant' || !turns.some(turn => turn.role === 'user')) return [];

    const connection = new ModelConnectionStore(dataDir).resolve('lanz');
    const model = connection.model.trim() || LANZ_DEFAULT_MODEL;
    const account = connection.apiKey ? null : await lanz.load();
    const apiKey = connection.apiKey || (account?.ok ? account.apiKey : '');
    if (!apiKey) return [];
    const locale = request.locale ?? 'zh-CN';
    const transcript = JSON.stringify(turns);
    const key = createHash('sha256')
      .update(JSON.stringify([apiKey, model, locale, conversationId, last.id, transcript])).digest('hex');
    const now = Date.now();
    const cached = cache.get(key);
    if (cached && cached.until > now) return cached.result;
    for (const [id, entry] of cache) {
      if (entry.until <= now || cache.size >= 64) cache.delete(id);
    }
    const result = generateSuggestions(apiKey, model, locale, transcript).catch(() => []);
    cache.set(key, { until: now + 5 * 60_000, result });
    const suggestions = await result;
    if (!suggestions.length && cache.get(key)?.result === result) cache.delete(key);
    return suggestions;
  };
}

async function generateSuggestions(apiKey: string, model: string, locale: 'zh-CN' | 'en', transcript: string) {
  const response = await fetch(`${LANZ_OPENAI_BASE_URL}/chat/completions`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model, stream: true, max_tokens: 512, temperature: 0.3,
      messages: [
        { role: 'system', content: conversationSuggestionsPrompt(locale) },
        { role: 'user', content: transcript },
      ],
    }),
  });
  if (!response.ok) return [];
  const result = await readLanzCompletion(response);
  if (result.issue || result.finishReason !== 'stop') return [];
  const items: unknown = JSON.parse(result.text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1'));
  if (!Array.isArray(items)) return [];
  const suggestions = new Set<string>();
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (text.length < 4 || text.length > (locale === 'en' ? 80 : 40)
      || /[<>\r\n`]|https?:\/\/|\[REDACTED/i.test(text) || redactSecrets(text) !== text) continue;
    suggestions.add(text);
    if (suggestions.size === 5) break;
  }
  return suggestions.size >= 3 ? [...suggestions] : [];
}
