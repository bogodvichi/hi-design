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
  save(id: string, input: SaveModelConnectionRequest): ModelConnection {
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
    const value: Stored = {
      id,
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
