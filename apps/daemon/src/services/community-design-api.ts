import type { ConversationExecutionSelection } from '@open-design/contracts';
import { buildProviderCall, validateUserProviderBaseUrl } from '../connectionTest.js';
import { LanzAccountService } from '../integrations/lanz-account.js';
import { buildOpenCodeByokProviderConfig } from '../runtimes/byok-opencode.js';
import { readLanzCompletion } from '../runtimes/lanz-vision-extraction.js';
import { ModelConnectionStore } from '../storage/model-connections.js';

export async function designApi(dataDir: string, selection: Extract<ConversationExecutionSelection, { kind: 'api' }>) {
  const { model, connectionId } = selection;
  const connection = new ModelConnectionStore(dataDir).resolve(connectionId);
  const { protocol, baseUrl } = connection;
  const validated = await validateUserProviderBaseUrl(baseUrl);
  if (validated.error || !validated.parsed) throw new Error('Invalid provider');
  const account = connectionId === 'lanz' && !connection.apiKey
    ? await new LanzAccountService(dataDir).load() : null;
  const apiKey = connection.apiKey || (account?.ok ? account.apiKey : '');
  if (!apiKey && connection.requiresApiKey) throw new Error('Missing credential');
  const definition = connection.models?.find(item => item.id === model);
  const supportsImage = definition?.imageInput ?? definition?.supportsImageInput
    ?? buildOpenCodeByokProviderConfig({ ...connection, apiKey }, model)?.supportsImageInput;
  const limit = Math.min(8192, definition?.maxOutputTokens ?? connection.maxTokens ?? 8192);
  const call = buildProviderCall({ ...connection, apiKey, model });
  if (!apiKey) {
    delete call.headers.authorization;
    delete call.headers['x-api-key'];
  }
  return async (system: string, source: string, screenshot: Buffer | null, signal?: AbortSignal) => {
    const image = supportsImage && screenshot ? screenshot.toString('base64') : null;
    if (!image && !source) throw new Error('No usable evidence');
    const url = 'data:image/png;base64,' + image;
    const base = call.body as Record<string, unknown>;
    const responses = 'input' in base;
    const body = protocol === 'anthropic' ? {
      model, system, max_tokens: limit, messages: [{ role: 'user', content: [
        { type: 'text', text: source || 'Analyze the screenshot.' },
        ...(image ? [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: image } }] : []),
      ] }],
    } : protocol === 'google' ? {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: source || 'Analyze the screenshot.' },
        ...(image ? [{ inlineData: { mimeType: 'image/png', data: image } }] : [])] }],
      generationConfig: { maxOutputTokens: limit },
    } : protocol === 'ollama' ? {
      model, stream: false, options: { num_predict: limit },
      messages: [{ role: 'system', content: system }, { role: 'user', content: source, images: image ? [image] : [] }],
    } : responses ? {
      model, instructions: system, max_output_tokens: limit, store: false,
      input: [{ role: 'user', content: [
        { type: 'input_text', text: source || 'Analyze the screenshot.' },
        ...(image ? [{ type: 'input_image', image_url: url }] : []),
      ] }],
    } : {
      ...base, stream: true, ['max_completion_tokens' in base ? 'max_completion_tokens' : 'max_tokens']: limit,
      messages: [{ role: 'system', content: system }, { role: 'user', content: image
        ? [{ type: 'text', text: source || 'Analyze the screenshot.' }, { type: 'image_url', image_url: { url } }]
        : source }],
    };
    const response = await fetch(call.url, {
      method: 'POST', headers: call.headers, body: JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(90_000), ...(signal ? [signal] : [])]),
    });
    if (!response.ok) throw new Error('Design model unavailable');
    if ('stream' in body && body.stream) {
      const result = await readLanzCompletion(response);
      if (result.issue || !['stop', 'length'].includes(result.finishReason ?? '')) throw new Error('Invalid completion');
      return { text: result.text, truncated: result.finishReason === 'length' };
    }
    const data = await response.json() as {
      stop_reason?: string; candidates?: { finishReason?: string }[]; done_reason?: string;
      incomplete_details?: { reason?: string }; status?: string; error?: unknown;
    };
    const reason = data.stop_reason ?? data.candidates?.[0]?.finishReason ?? data.done_reason ?? data.incomplete_details?.reason ?? '';
    if (['max_tokens', 'MAX_TOKENS', 'length', 'max_output_tokens'].includes(reason)) return { text: '', truncated: true };
    if (data.error || (responses ? data.status !== 'completed' : !['end_turn', 'stop_sequence', 'STOP', 'stop'].includes(reason))) {
      throw new Error('Invalid completion');
    }
    return { text: call.extractText(data), truncated: false };
  };
}
