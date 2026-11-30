import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { resolveAgentExecutable } from '../../src/runtimes/executables.js';
import { qoderAgentDef } from '../../src/runtimes/defs/qoder.js';

afterEach(() => vi.unstubAllEnvs());

test.each([
  { layout: 'nested executable', segments: ['.qoder', 'bin', 'qodercli'] },
  { layout: 'bin-level executable', segments: ['.qoder', 'bin'] },
])('discovers Qoder $layout without PATH or a saved binary override', ({ segments }) => {
  const fixtureHome = mkdtempSync(join(tmpdir(), 'od-qoder-discovery-'));
  try {
    const binDir = join(fixtureHome, ...segments);
    const binary = join(binDir, process.platform === 'win32' ? 'qodercli.EXE' : 'qodercli');
    mkdirSync(binDir, { recursive: true });
    writeFileSync(binary, '#!/bin/sh\nexit 0\n');
    chmodSync(binary, 0o755);
    vi.stubEnv('PATH', '');
    vi.stubEnv('PATHEXT', '.EXE;.CMD;.BAT');
    vi.stubEnv('QODER_BIN', '');
    vi.stubEnv('OD_AGENT_HOME', fixtureHome);
    vi.stubEnv('OD_SANDBOX_MODE', '0');

    expect(resolveAgentExecutable(qoderAgentDef)).toBe(binary);
  } finally {
    rmSync(fixtureHome, { recursive: true, force: true });
  }
});
