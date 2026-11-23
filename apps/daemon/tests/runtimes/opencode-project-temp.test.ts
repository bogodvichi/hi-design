import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { configureOpenCodeProjectTemp } from '../../src/runtimes/opencode-project-temp.js';

it('lets a run write and execute a UTF-8 script in its OpenCode temp directory', async () => {
  const project = mkdtempSync(path.join(os.tmpdir(), 'od opencode project '));
  const env: NodeJS.ProcessEnv = { ...process.env, Temp: 'outside-project', TmpDir: 'outside-project' };
  const clean = configureOpenCodeProjectTemp(project, env);
  const concurrentEnv: NodeJS.ProcessEnv = { ...env };
  const cleanConcurrent = configureOpenCodeProjectTemp(project, concurrentEnv);
  try {
    const childTemp = execFileSync(process.execPath, ['-p', 'require("node:os").tmpdir()'], {
      cwd: project,
      env,
      encoding: 'utf8',
    }).trim();
    expect(path.dirname(childTemp)).toBe(realpathSync.native(project));
    expect(childTemp).toBe(env.TEMP);
    expect(env.Temp).toBeUndefined();
    expect(env.TmpDir).toBeUndefined();
    expect(concurrentEnv.TEMP).not.toBe(childTemp);

    const scratch = path.join(childTemp, 'opencode');
    mkdirSync(scratch);
    const file = path.join(project, 'index.html');
    writeFileSync(file, '\ufeff<title>待修复</title>', 'utf8');
    const script = path.join(scratch, 'fix.cjs');
    writeFileSync(script, `
      const fs = require('node:fs');
      const source = fs.readFileSync('index.html', 'utf8');
      fs.writeFileSync('index.html', source.replace('待修复', "已修复的标题 '示例'"), 'utf8');
    `, 'utf8');
    execFileSync(process.execPath, [script], { cwd: project, env });
    expect(readFileSync(file, 'utf8')).toBe("\ufeff<title>已修复的标题 '示例'</title>");

    await clean();
    expect(existsSync(childTemp)).toBe(false);
    expect(existsSync(concurrentEnv.TEMP!)).toBe(true);
    expect(existsSync(file)).toBe(true);
  } finally {
    await Promise.all([clean(), cleanConcurrent()]);
    await rm(project, { recursive: true, force: true });
  }
});
