import { describe, expect, it } from 'vitest';
import { generateMedia } from '../../src/media/index.js';
import { modelsForSurface } from '../../src/media/models.js';

describe('video generation', () => {
  it('keeps online models and rejects legacy local requests before creating any files', async () => {
    const models = modelsForSurface('video').map((model) => model.id);
    expect(models).toContain('wan-2.1-t2v');
    expect(models).not.toContain('hyperframes-html');
    await expect(generateMedia({
      projectRoot: '/unused', projectsRoot: '/unused', projectId: 'demo',
      surface: 'video', model: 'hyperframes-html', prompt: 'demo',
    })).rejects.toThrow(/unknown model/);
  });
});
