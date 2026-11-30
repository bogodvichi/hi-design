import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  LANZ_OPENAI_BASE_URL,
  type ModelConnection,
  type SaveModelConnectionRequest,
} from '@open-design/contracts';

type Stored = SaveModelConnectionRequest & {
  id: string;
  apiKey: string;
  requiresApiKey: boolean;
};
export class ModelConnectionStore {
  private readonly file: string;
  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'model-connections.json');
  }
  private read(): Stored[] {
    let values: Stored[] = [];
    try {
      values = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (!Array.isArray(values))
      throw new Error('Invalid model connection store');
    if (!values.some((c) => c.id === 'lanz'))
      values.unshift({
        id: 'lanz',
        name: 'Lanz',
        protocol: 'openai',
        baseUrl: LANZ_OPENAI_BASE_URL,
        model: '',
        apiKey: '',
        requiresApiKey: true,
      });
    return values;
  }
  list(): ModelConnection[] {
    return this.read().map(({ apiKey, ...c }) => ({
      ...c,
      apiKeyConfigured: Boolean(apiKey),
    }));
  }
  resolve(id: string): Stored {
    const found = this.read().find((c) => c.id === id);
    if (!found) throw new Error('Model connection not found');
    return found;
  }
  save(
    id: string,
    input: SaveModelConnectionRequest,
    automaticCredentialAvailable = false,
  ): ModelConnection {
    if (
      id === 'lanz' &&
      (input.protocol !== 'openai' || input.baseUrl !== LANZ_OPENAI_BASE_URL)
    ) {
      throw new Error(
        'The automatic Lanz credential is bound to its preset gateway',
      );
    }
    if (
      !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
      typeof input.name !== 'string' ||
      !input.name?.trim() ||
      typeof input.baseUrl !== 'string' ||
      (input.model !== undefined && typeof input.model !== 'string') ||
      (input.apiKey !== undefined && typeof input.apiKey !== 'string') ||
      (input.apiVersion !== undefined &&
        typeof input.apiVersion !== 'string') ||
      (input.requiresApiKey !== undefined &&
        typeof input.requiresApiKey !== 'boolean') ||
      ![
        'openai',
        'anthropic',
        'azure',
        'google',
        'ollama',
        'senseaudio',
        'aihubmix',
      ].includes(input.protocol)
    )
      throw new Error('Invalid model connection');
    if (
      input.maxTokens !== undefined &&
      (!Number.isInteger(input.maxTokens) ||
        input.maxTokens < 1024 ||
        input.maxTokens > 200000)
    )
      throw new Error('Invalid maximum output tokens');
    const mediaDefaults: Partial<SaveModelConnectionRequest> = {};
    for (const key of [
      'byokImageModel',
      'byokVideoModel',
      'byokSpeechModel',
      'byokSpeechVoice',
    ] as const) {
      if (
        input[key] !== undefined &&
        (typeof input[key] !== 'string' || input[key].length > 512)
      )
        throw new Error('Invalid media default');
      if (input[key]?.trim()) mediaDefaults[key] = input[key].trim();
    }
    const url = new URL(input.baseUrl);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password
    )
      throw new Error('Invalid provider URL');
    const all = this.read();
    const old = all.find((c) => c.id === id);
    if (
      old?.apiKey &&
      (old.baseUrl !== input.baseUrl || old.protocol !== input.protocol) &&
      input.apiKey === undefined
    )
      throw new Error('Enter a new API key when changing the destination');
    if (!input.model?.trim())
      throw new Error('Choose a model before saving the connection');
    if (
      input.requiresApiKey !== false &&
      !(input.apiKey ?? old?.apiKey)?.trim() &&
      !(id === 'lanz' && automaticCredentialAvailable)
    )
      throw new Error('An API key is required before saving the connection');
    const catalog = input.models === null ? undefined : input.models ?? old?.models;
    if (catalog !== undefined) {
      if (!Array.isArray(catalog) || catalog.length > 500) throw new Error('Invalid model catalogue');
      const ids = new Set<string>();
      for (const model of catalog) {
        if (!model || typeof model.id !== 'string' || !model.id.trim() || model.id.length > 512 || typeof model.label !== 'string' || model.label.length > 512 || ids.has(model.id.trim())) throw new Error('Invalid or duplicate model ID');
        ids.add(model.id.trim());
        for (const field of ['contextWindow', 'maxOutputTokens'] as const) {
          const value = model[field];
          if (value !== undefined && (!Number.isInteger(value) || value < 1 || value > 10000000)) throw new Error('Invalid model token limit');
        }
        for (const field of ['supportsImageInput', 'imageInput'] as const) {
          if (model[field] !== undefined && typeof model[field] !== 'boolean') throw new Error('Invalid model image input capability');
        }
        if (model.contextWindow && model.maxOutputTokens && model.maxOutputTokens > model.contextWindow) throw new Error('Output limit exceeds context window');
      }
    }
    const value: Stored = {
      id,
      ...mediaDefaults,
      ...(catalog === undefined ? {} : { models: catalog.map(m => ({ id: m.id.trim(), label: m.label.trim(),
        ...(m.contextWindow === undefined ? {} : { contextWindow: m.contextWindow }),
        ...(m.maxOutputTokens === undefined ? {} : { maxOutputTokens: m.maxOutputTokens }),
        ...(m.supportsImageInput === undefined ? {} : { supportsImageInput: m.supportsImageInput }),
        ...(m.imageInput === undefined ? {} : { imageInput: m.imageInput }) })) }),
      ...(input.maxTokens === undefined ? {} : { maxTokens: input.maxTokens }),
      name: input.name.trim(),
      protocol: input.protocol,
      baseUrl: input.baseUrl.trim(),
      model: input.model?.trim() ?? '',
      ...(input.apiVersion ? { apiVersion: input.apiVersion } : {}),
      requiresApiKey: input.requiresApiKey !== false,
      apiKey: input.apiKey ?? old?.apiKey ?? '',
    };
    this.write([...all.filter((c) => c.id !== id), value]);
    return this.list().find((c) => c.id === id)!;
  }
  remove(id: string): void {
    if (id === 'lanz')
      throw new Error('The preset Lanz connection cannot be removed');
    this.write(this.read().filter((c) => c.id !== id));
  }
  private write(values: Stored[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(values, null, 2), { mode: 0o600 });
      fs.renameSync(temp, this.file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
}
