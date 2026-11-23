import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

type OpenCodeEvent = { type: string; properties: Record<string, unknown> };

// Loaded inside OpenCode, where the event bus still has the owner message of
// each text part. The CLI's JSONL stream can flatten this into ordinary text
// or omit it entirely, depending on the OpenCode release.
export function openCodeCompactionPlugin() {
  const pending = new Map<string, Map<string, string>>();
  return {
    event: ({ event }: { event: OpenCodeEvent }) => {
      if (event.type === 'message.part.updated') {
        const part = event.properties.part as {
          id: string; messageID: string; type: string; text?: string;
        };
        if (part?.type === 'text' && typeof part.text === 'string') {
          pending.get(part.messageID)?.set(part.id, part.text);
        }
        return;
      }
      if (event.type !== 'message.updated') return;
      const info = event.properties.info as {
        id: string; sessionID: string; role: string; summary?: boolean;
        error?: unknown; time?: { completed?: number };
      };
      if (info?.role !== 'assistant' || info.summary !== true) return;
      const identity = { type: 'od_context_compaction', sessionID: info.sessionID, id: info.id };
      if (!info.time?.completed && !info.error) {
        if (!pending.has(info.id)) {
          pending.set(info.id, new Map());
          process.stdout.write(`${JSON.stringify({ ...identity, phase: 'started' })}\n`);
        }
        return;
      }
      const parts = pending.get(info.id);
      if (!parts) return;
      pending.delete(info.id);
      const summary = [...parts.values()].join('\n\n');
      const update = info.error ? { phase: 'failed' } : { phase: 'completed', summary };
      process.stdout.write(`${JSON.stringify({ ...identity, ...update })}\n`);
    },
  };
}

export function configureOpenCodeCompactionPlugin(dataDir: string, env: NodeJS.ProcessEnv): () => void {
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}');
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
    (config.plugin !== undefined && !Array.isArray(config.plugin))) return () => {};
  const directory = mkdtempSync(path.join(dataDir, 'opencode-activity-'));
  const dispose = () => rmSync(directory, { recursive: true, force: true });
  try {
    const file = path.join(directory, 'compaction.ts');
    // The function is self-contained. Materializing it only for this launch
    // keeps the observer out of the user's OpenCode and project configuration.
    writeFileSync(file, `export const compaction = ${openCodeCompactionPlugin.toString()};\n`);
    env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
      ...config,
      plugin: [...(config.plugin ?? []), pathToFileURL(file).href],
    });
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}
