import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createHdwHttpResourceAdapter } from '../../src/collab/hdw-http-resource-adapter.js';
import type { HdwCloudClient, HdwManifest } from '../../src/integrations/hdw-cloud.js';

describe('HDW resource blob uploads', () => {
  it.each([false, true])('bounds concurrent transfers and finishes reads before returning (failure=%s)', async (fail) => {
    const dir = await mkdtemp(join(tmpdir(), 'hdw-publish-'));
    let active = 0;
    let peak = 0;
    let completed = 0;
    const publishResource = vi.fn(async (_workspace: string, _resource: string, input: { manifest: HdwManifest }) => ({
      version: 1,
      missingBlobs: completed === 0 ? input.manifest.entries.map(entry => entry.digest) : [],
    }));
    const uploadBlob = vi.fn(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>(resolve => setTimeout(resolve, 5));
      active--;
      completed++;
      if (fail && completed === 1) throw new Error('upload failed');
    });
    try {
      await Promise.all(Array.from({ length: 24 }, (_, i) => writeFile(join(dir, `${i}.md`), `Reference ${i}`)));
      const adapter = createHdwHttpResourceAdapter({
        kind: 'skill', resolveProjectDir: () => dir, hasTeamIdentity: () => true,
        client: { publishResource, uploadBlob } as unknown as HdwCloudClient,
      });
      const publish = adapter.publish({ projectId: 'skill', reason: 'share', principal: {
        teamId: 'team', memberId: 'member', role: 'owner', lifecycleState: 'active',
      } });
      if (fail) await expect(publish).rejects.toThrow('upload failed');
      else await expect(publish).resolves.toMatchObject({ version: 1 });
      expect(active).toBe(0);
      expect(completed).toBe(24);
      expect(peak).toBeGreaterThan(1);
      expect(peak).toBeLessThanOrEqual(8);
      expect(publishResource).toHaveBeenCalledTimes(fail ? 1 : 2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
