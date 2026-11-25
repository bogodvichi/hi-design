import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openCodeVisionResultDraftName } from '../../src/runtimes/opencode-compaction.js';
import { publishOpenCodeVisionResult } from '../../src/runtimes/opencode-vision-result.js';

describe('publishOpenCodeVisionResult', () => {
  let root: string;
  let projectDir: string;
  const markdown = '# Image extraction\n\n1. Recognized title\n';
  const runId = '9db60644-example-run';

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'od-vision-result-'));
    projectDir = path.join(root, 'project');
    await mkdir(projectDir);
    await writeFile(path.join(projectDir, `.hidesign-vision-${runId}.md`), '# Working progress\n\n## Crop 1 completed\n');
  });

  afterEach(() => rm(root, { recursive: true, force: true }));

  it('publishes the finished draft without the checkpoint notes', async () => {
    await writeFile(path.join(projectDir, 'source.jpg'), 'attachment');
    await writeFile(path.join(projectDir, 'crop.png'), 'scratch');
    await writeFile(path.join(projectDir, openCodeVisionResultDraftName(runId)), markdown);
    const result = await publishOpenCodeVisionResult({
      projectsRoot: root, projectId: 'project', runId, startedAt: Date.now() - 10_000, inputPaths: ['source.jpg'],
    });
    expect(result?.name).toBe('image-extraction-9db60644.md');
    expect(await readFile(path.join(projectDir, result!.name), 'utf8')).toBe(markdown);
  });

  it('does not turn a working checkpoint into the delivered result', async () => {
    const result = await publishOpenCodeVisionResult({
      projectsRoot: root, projectId: 'project', runId, startedAt: Date.now() - 10_000, inputPaths: [],
    });
    expect(result).toBeNull();
  });

  it('preserves a visible report the agent already delivered', async () => {
    await writeFile(path.join(projectDir, openCodeVisionResultDraftName(runId)), markdown);
    await writeFile(path.join(projectDir, 'report.md'), '# Final report');
    const result = await publishOpenCodeVisionResult({
      projectsRoot: root, projectId: 'project', runId, startedAt: Date.now() - 10_000, inputPaths: [],
    });
    expect(result).toBeNull();
  });
});
