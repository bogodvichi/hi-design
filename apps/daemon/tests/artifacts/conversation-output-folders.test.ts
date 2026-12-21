import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { matchesConversationOutput, resolveConversationOutputTargets } from '../../src/artifacts/conversation-output-folders.js';

it('recognizes explicit external directories and file destinations without treating reference paths as output', async () => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'conversation-output-paths-'));
  try {
    const root = await realpath(scratch);
    const task = path.join(root, 'task');
    await mkdir(task);
    const output = path.join(root, '交付 release.v1');
    const file = path.join(output, '页面 #1.html');

    expect(await resolveConversationOutputTargets(`输出目录：\`${output}\``, task)).toEqual([{ root: output }]);
    const [target] = await resolveConversationOutputTargets('生成页面并保存到 `../交付 release.v1/页面 #1.html`', task);
    expect(target).toEqual({ root: output, file });
    expect(matchesConversationOutput(target!, file)).toBe(true);
    expect(matchesConversationOutput(target!, path.join(output, 'unrelated.html'))).toBe(false);
    expect(await resolveConversationOutputTargets(`参考 \`${output}\`。不要写入 \`${file}\``, task)).toEqual([]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
