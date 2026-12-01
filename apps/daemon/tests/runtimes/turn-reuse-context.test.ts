import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { buildTurnReuseContext, needsPreviousTurnReference } from '../../src/runtimes/turn-reuse-context.js';

const roots: string[] = [];
async function fixture() {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'od-turn-reuse-'));
  roots.push(cwd);
  return cwd;
}
afterEach(async () => Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))));

it('carries an attached Skill from clarification into implementation and invalidates a replaced archive', async () => {
  const cwd = await fixture();
  const source = 'meeting.zip';
  await writeFile(path.join(cwd, source), 'version1');
  const previous = { runId: 'first', prompt: '使用附件的Skill，设计一个会议管理系统', attachments: [source] };
  const first = await buildTurnReuseContext({ cwd, ...previous, previous: null });
  const reference = JSON.parse(first.match(/reference: (\{[^\n]*?\})\./)![1]!);
  const dir = path.join(cwd, reference.destination);
  await mkdir(dir, { recursive: true });
  const reply = { cwd, runId: 'second', prompt: '[Form answers — nav-decision]\n纯侧边导航', attachments: [], previous };
  // A file from inside the archive cannot mark a partial extraction as complete.
  await writeFile(path.join(dir, '.complete'), '');
  expect(await buildTurnReuseContext(reply)).not.toContain('previousExtraction');
  await writeFile(path.join(cwd, reference.readyFile), '');
  const next = await buildTurnReuseContext(reply);
  expect(next).toContain(`"previousExtraction":"${reference.destination}"`);
  await writeFile(path.join(cwd, source), 'version2');
  expect(await buildTurnReuseContext(reply)).not.toContain(reference.sha256);
  expect(await buildTurnReuseContext({ ...reply, attachments: ['other.txt'] })).not.toContain('archive reference');
});

it('limits reuse to scoped materials and routes timing questions to measured run data', async () => {
  const cwd = await fixture();
  const outside = await fixture();
  const previous = { runId: 'r1', prompt: '', attachments: [] };
  const input = { cwd, runId: 'r2', attachments: [], previous };
  expect(await buildTurnReuseContext({ ...input, prompt: '上一轮的耗时分布呢？' })).toContain('od run info r1');
  expect(needsPreviousTurnReference('优化上一版页面滚动慢的问题')).toBe(false);
  expect(await buildTurnReuseContext({ ...input, prompt: '继续' })).toBe('');
  await writeFile(path.join(outside, 'pkg.zip'), 'test');
  await symlink(outside, path.join(cwd, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  expect(await buildTurnReuseContext({ ...input, prompt: 'use this Skill', attachments: ['linked/pkg.zip'] })).toBe('');
});
