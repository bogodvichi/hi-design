import { readFile } from 'node:fs/promises';

import { sanitizeCustomModel } from './models.js';
import type { RuntimeModelOption } from './types.js';

export function asModelConfig(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export async function readModelConfig(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    const contents = await readFile(filePath, 'utf8');
    return asModelConfig(JSON.parse(contents.replace(/^\uFEFF/u, '')));
  } catch {
    return null;
  }
}

export function configuredModel(id: unknown, name?: unknown, agentId?: string): RuntimeModelOption | null {
  const modelId = typeof id === 'string' ? sanitizeCustomModel(id, agentId) : null;
  return modelId && modelId !== 'default'
    ? { id: modelId, label: typeof name === 'string' && name.trim() ? name.trim() : modelId }
    : null;
}
