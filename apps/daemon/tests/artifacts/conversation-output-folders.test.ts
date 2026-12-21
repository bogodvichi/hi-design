import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { matchesConversationOutput, requestsLinkedFolderWrite, resolveConversationOutputTargets } from '../../src/artifacts/conversation-output-folders.js';

it('recognizes explicit external directories and file destinations without treating reference paths as output', async () => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'conversation-output-paths-'));
  try {
    const root = await realpath(scratch);
    const task = path.join(root, 'task');
    await mkdir(task);
    expect(await resolveConversationOutputTargets(`在${task}里生成页面`, task)).toEqual([{ root: task }]);
    const output = path.join(root, '交付 release.v1');
    const file = path.join(output, '页面 #1.html');

    expect(await resolveConversationOutputTargets(`输出目录：\`${output}\``, task)).toEqual([{ root: output }]);
    const [target] = await resolveConversationOutputTargets('生成页面并保存到 `../交付 release.v1/页面 #1.html`', task);
    expect(target).toEqual({ root: output, file });
    expect(await resolveConversationOutputTargets(`修改 \`${file}\``, task)).toEqual([{ root: output, file }]);
    expect(await resolveConversationOutputTargets(`在 \`${output}\` 里创建文件`, task)).toEqual([{ root: output }]);
    expect(await resolveConversationOutputTargets(`Read \`${file}\` and edit \`${task}\``, task)).toEqual([{ root: task }]);
    expect(await resolveConversationOutputTargets(`不用更新 \`${file}\`，只看下内容`, task)).toEqual([]);
    expect(matchesConversationOutput(target!, file)).toBe(true);
    expect(matchesConversationOutput(target!, path.join(output, 'unrelated.html'))).toBe(false);
    expect(await resolveConversationOutputTargets(`参考 \`${output}\`。不要写入 \`${file}\``, task)).toEqual([]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

it('distinguishes writes to the linked folder from references', () => {
  expect(requestsLinkedFolderWrite('请在关联文件夹里生成一个网页')).toBe(true);
  expect(requestsLinkedFolderWrite('Update the linked folder')).toBe(true);
  expect(requestsLinkedFolderWrite('参考关联文件夹里的页面，生成首页')).toBe(false);
  expect(requestsLinkedFolderWrite('不要在关联目录下创建文件')).toBe(false);
});
