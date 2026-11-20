import { it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeMemoryConfig, readMemoryConfig, maskMemoryExtractionConfig } from '../src/memory.js';
it('round trips a fixed connection reference and clears it back to follow-chat', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'memory-selection-'));
  try {
    const executionSelection = { kind: 'api', connectionId: 'second', model: 'private-model' };
    await writeMemoryConfig(dir, { extraction: { provider: 'openai', executionSelection } });
    const config = await readMemoryConfig(dir);
    expect(maskMemoryExtractionConfig(config.extraction)).toMatchObject({ executionSelection, apiKeyConfigured: false });
    await writeMemoryConfig(dir, { extraction: null });
    expect((await readMemoryConfig(dir)).extraction).toBeNull();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
