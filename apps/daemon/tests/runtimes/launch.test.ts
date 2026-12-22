import { execFileSync } from 'node:child_process';
import { delimiter, join } from 'node:path';
import { existsSync, realpathSync, symlinkSync } from 'node:fs';
import { test } from 'vitest';
import {
  applyAgentLaunchEnv,
  assert,
  chmodSync,
  codex,
  mkdirSync,
  mkdtempSync,
  minimalAgentDef,
  resolveAgentLaunch,
  rmSync,
  tmpdir,
  withEnvSnapshot,
  writeFileSync,
} from './helpers/test-helpers.js';
import { withGitSparseCheckoutDisabled } from '../../src/runtimes/project-git-sparse-guard.js';

const fsTest = process.platform === 'win32' ? test.skip : test;
const winTest = process.platform === 'win32' ? test : test.skip;

test('applyAgentLaunchEnv prepends nodeBinDir and wrapper dir, deduping PATH', () => {
  const launch = {
    childPathPrepend: ['/opt/tools/bin', '/opt/tools/bin'],
  };

  const env = applyAgentLaunchEnv(
    { PATH: ['/usr/bin', '/opt/tools/bin', '/bin', '/usr/bin'].join(delimiter) },
    launch,
    '/node/bin',
    [],
  );

  assert.equal(
    env.PATH,
    ['/node/bin', '/opt/tools/bin', '/usr/bin', '/bin'].join(delimiter),
  );
});

test('managed Git task env disables sparse checkout without dropping existing Git config entries', () => {
  const env = withGitSparseCheckoutDisabled({
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.autocrlf',
    GIT_CONFIG_VALUE_0: 'false',
    PATH: '/usr/bin',
  });

  assert.equal(env.GIT_CONFIG_COUNT, '2');
  assert.equal(env.GIT_CONFIG_KEY_0, 'core.autocrlf');
  assert.equal(env.GIT_CONFIG_VALUE_0, 'false');
  assert.equal(env.GIT_CONFIG_KEY_1, 'core.sparseCheckout');
  assert.equal(env.GIT_CONFIG_VALUE_1, 'false');
  assert.equal(env.PATH, '/usr/bin');
  assert.deepEqual(withGitSparseCheckoutDisabled({ PATH: '/usr/bin' }), {
    PATH: '/usr/bin',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.sparseCheckout',
    GIT_CONFIG_VALUE_0: 'false',
  });
});

test('managed Git task env blocks sparse materialization while object reads stay available', () => {
  const root = mkdtempSync(join(tmpdir(), 'od-launch-git-sparse-'));
  const guardedEnv = withGitSparseCheckoutDisabled({ ...process.env });
  const runGit = (args: string[], env: NodeJS.ProcessEnv = process.env) =>
    execFileSync('git', args, {
      cwd: root,
      env,
      encoding: 'utf8',
      windowsHide: true,
    });
  const guardedGit = (args: string[]) => {
    try {
      return { code: 0, stdout: runGit(args, guardedEnv) };
    } catch (error) {
      const failure = error as { status?: number; stdout?: string };
      return { code: failure.status ?? 1, stdout: failure.stdout ?? '' };
    }
  };
  try {
    runGit(['init', '-b', 'main']);
    runGit(['config', 'user.name', 'Test User']);
    runGit(['config', 'user.email', 'test@example.com']);
    mkdirSync(join(root, 'source'), { recursive: true });
    writeFileSync(join(root, 'source', 'index.html'), '<html>base</html>\n');
    runGit(['add', 'source']);
    runGit(['commit', '-m', 'base']);
    runGit(['sparse-checkout', 'init', '--no-cone']);
    runGit(['sparse-checkout', 'set', '/.od-no-checkout']);

    for (const args of [
      ['sparse-checkout', 'add', '/source/'],
      ['sparse-checkout', 'set', '/source/'],
      ['sparse-checkout', 'reapply'],
    ]) {
      assert.notEqual(guardedGit(args).code, 0, `git ${args.join(' ')} must be blocked`);
      assert.equal(existsSync(join(root, 'source', 'index.html')), false);
    }

    assert.match(runGit(['ls-tree', '-r', '--name-only', 'HEAD'], guardedEnv), /source\/index\.html/u);
    assert.equal(runGit(['show', 'HEAD:source/index.html'], guardedEnv), '<html>base</html>\n');
    assert.equal(runGit(['cat-file', '-e', 'HEAD:source/index.html'], guardedEnv), '');
    assert.match(runGit(['grep', 'base', 'HEAD', '--', 'source/index.html'], guardedEnv), /base/u);
    assert.equal(runGit(['status', '--porcelain'], guardedEnv), '');
    assert.equal(runGit(['diff', '--name-only', 'HEAD'], guardedEnv), '');
    assert.equal(runGit(['log', '-1', '--format=%s'], guardedEnv).trim(), 'base');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('applyAgentLaunchEnv appends toolchain dirs so shebang interpreters (e.g. bun) resolve at spawn time', () => {
  // Regression for: Pi (`#!/usr/bin/env bun`) resolved on PATH but its version
  // probe / run spawn failed with exit 127 ("env: bun: No such file or
  // directory") because the spawn PATH didn't include ~/.bun/bin, so detection
  // wrongly marked it unavailable. The fix appends the user toolchain bin dirs
  // (where bun lives) to the spawn PATH.
  const env = applyAgentLaunchEnv(
    { PATH: ['/usr/bin', '/bin'].join(delimiter) },
    { childPathPrepend: ['/opt/homebrew/bin'] },
    '/node/bin',
    ['/home/me/.bun/bin', '/usr/bin'],
  );

  const parts = (env.PATH as string).split(delimiter);
  assert.equal(parts[0], '/node/bin', 'node dir stays first');
  assert.equal(parts[1], '/opt/homebrew/bin', 'wrapper dir stays second');
  assert.ok(
    parts.includes('/home/me/.bun/bin'),
    'toolchain bin dir (where the bun interpreter lives) must be on the spawn PATH',
  );
  assert.equal(
    parts.filter((p: string) => p === '/usr/bin').length,
    1,
    'a toolchain dir already on PATH must not be duplicated',
  );
});

test('applyAgentLaunchEnv updates the Path key in-place without creating a competing PATH key', () => {
  // On Windows, process.env spreads the search path under 'Path' (not 'PATH').
  // This test uses POSIX-compatible paths so it runs cross-platform and
  // exercises the key-casing fix across the full CI matrix.
  const base: NodeJS.ProcessEnv = {
    Path: ['/usr/local/bin', '/usr/bin'].join(delimiter),
  };
  const launch = { childPathPrepend: ['/opt/agent/bin'] };

  const env = applyAgentLaunchEnv(base, launch, '/opt/node/bin', []);

  // Original 'Path' key must be updated in-place.
  assert.ok('Path' in env, 'original Path key must be preserved');
  // No competing uppercase 'PATH' key may be created alongside it.
  assert.equal(env.PATH, undefined, 'no spurious uppercase PATH key must be created');

  const parts = (env.Path as string).split(delimiter);
  assert.equal(parts[0], '/opt/node/bin', 'Node dir must be first in Path');
  assert.equal(parts[1], '/opt/agent/bin', 'wrapper dir must follow Node dir');
  assert.ok(parts.includes('/usr/local/bin'), '/usr/local/bin must be retained');
  assert.ok(parts.includes('/usr/bin'), '/usr/bin must be retained');
});

winTest('applyAgentLaunchEnv injects Node binary dir and wrapper dir into a Windows env that has only Path and no nodejs entry', () => {
  // On Windows, GUI-launched daemons inherit process.env with 'Path' (not
  // 'PATH') and the nodejs install directory is often absent from the
  // search path (desktop shortcut / Electron launcher bypasses shell PATH).
  const windowsBase: NodeJS.ProcessEnv = {
    Path: 'C:\\Windows\\System32;C:\\Windows',
    TEMP: 'C:\\Users\\User\\AppData\\Local\\Temp',
  };
  const launch = { childPathPrepend: ['C:\\Users\\User\\AppData\\Roaming\\npm'] };

  const env = applyAgentLaunchEnv(windowsBase, launch, 'C:\\Program Files\\nodejs', []);

  // Original 'Path' key must be updated in-place — no competing 'PATH' key.
  assert.ok('Path' in env, 'original Path key must be preserved');
  assert.equal(env.PATH, undefined, 'no spurious uppercase PATH key must be created');

  // Windows PATH delimiter is ';'.
  const parts = (env.Path as string).split(';');

  // Node binary directory must come first.
  assert.equal(parts[0], 'C:\\Program Files\\nodejs', 'Node dir must be first in Path');
  // Agent wrapper directory must follow immediately after.
  assert.equal(parts[1], 'C:\\Users\\User\\AppData\\Roaming\\npm', 'wrapper dir must follow Node dir');
  // Original system entries must be fully preserved.
  assert.ok(parts.includes('C:\\Windows\\System32'), 'System32 must be retained');
  assert.ok(parts.includes('C:\\Windows'), 'Windows dir must be retained');
  // No empty entries from splitting.
  assert.ok(parts.every((p: string) => p.length > 0), 'no empty path entries allowed');
});

fsTest('resolveAgentLaunch selects nvm-installed codex under a minimal PATH and prepends its dirname', () => {
  const home = mkdtempSync(join(tmpdir(), 'od-launch-nvm-'));
  try {
    return withEnvSnapshot(['HOME', 'PATH', 'OD_AGENT_HOME'], () => {
      const binDir = join(home, '.nvm', 'versions', 'node', '24.11.0', 'bin');
      const codexBin = join(binDir, 'codex');
      const pathBin = join(home, 'path-bin');
      mkdirSync(binDir, { recursive: true });
      mkdirSync(pathBin, { recursive: true });
      writeFileSync(codexBin, '#!/bin/sh\nexit 0\n');
      chmodSync(codexBin, 0o755);
      process.env.HOME = home;
      process.env.PATH = pathBin;
      process.env.OD_AGENT_HOME = home;

      const launch = resolveAgentLaunch(codex);

      assert.equal(launch.selectedPath, codexBin);
      assert.equal(launch.launchPath, codexBin);
      assert.deepEqual(launch.childPathPrepend, [binDir]);
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

fsTest('resolveAgentLaunch uses packaged built-in Vela for AMR and prepends its dirname', () => {
  const root = mkdtempSync(join(tmpdir(), 'od-launch-amr-built-in-'));
  try {
    return withEnvSnapshot(['PATH', 'OD_AGENT_HOME', 'OD_RESOURCE_ROOT', 'VELA_OPENCODE_BIN'], () => {
      const resourceRoot = join(root, 'resources', 'open-design');
      const builtInDir = join(resourceRoot, 'bin');
      const builtInVela = join(builtInDir, 'vela');
      const companionTree = join(builtInDir, 'libexec', 'opencode');
      const companionExe = join(
        companionTree,
        process.platform === 'win32' ? 'opencode.exe' : 'opencode',
      );
      mkdirSync(builtInDir, { recursive: true });
      mkdirSync(companionTree, { recursive: true });
      writeFileSync(builtInVela, '#!/bin/sh\nexit 0\n');
      chmodSync(builtInVela, 0o755);
      // packagedVelaOpenCodeCompanionTree now verifies the inner opencode
      // executable, not just the directory — see #3148. Fixture must match.
      writeFileSync(companionExe, '#!/bin/sh\nexit 0\n');
      chmodSync(companionExe, 0o755);
      process.env.PATH = '';
      process.env.OD_AGENT_HOME = join(root, 'empty-home');
      process.env.OD_RESOURCE_ROOT = resourceRoot;
      delete process.env.VELA_OPENCODE_BIN;

      const launch = resolveAgentLaunch(minimalAgentDef({ id: 'amr', bin: 'vela' }));

      assert.equal(launch.selectedPath, builtInVela);
      assert.equal(launch.launchPath, builtInVela);
      assert.equal(launch.launchKind, 'selected');
      assert.deepEqual(launch.childPathPrepend, [builtInDir]);
      assert.equal(launch.diagnostic, null);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

fsTest('resolveAgentLaunch resolves a Codex npm wrapper to the native packaged binary', () => {
  const root = mkdtempSync(join(tmpdir(), 'od-launch-codex-wrapper-'));
  try {
    return withEnvSnapshot(['PATH', 'OD_AGENT_HOME'], () => {
      const wrapperPkgDir = join(root, 'node_modules', '@openai', 'codex');
      const wrapperRealPath = join(wrapperPkgDir, 'bin', 'codex.js');
      const wrapperLinkDir = join(root, 'node_modules', '.bin');
      const wrapperLinkPath = join(wrapperLinkDir, 'codex');
      const nativePkgDir = join(wrapperPkgDir, 'node_modules', '@openai', `codex-${process.platform}-${process.arch}`);
      const nativePathDir = join(nativePkgDir, 'vendor', codexNativeTargetTriple(), 'path');
      const nativeBin = join(nativePkgDir, 'vendor', codexNativeTargetTriple(), 'codex', 'codex');
      mkdirSync(join(wrapperPkgDir, 'bin'), { recursive: true });
      mkdirSync(wrapperLinkDir, { recursive: true });
      mkdirSync(join(nativePkgDir, 'vendor', codexNativeTargetTriple(), 'codex'), { recursive: true });
      mkdirSync(nativePathDir, { recursive: true });
      writeFileSync(wrapperRealPath, '#!/usr/bin/env node\nrequire("@openai/codex");\n');
      writeFileSync(nativeBin, '#!/bin/sh\nexit 0\n');
      chmodSync(wrapperRealPath, 0o755);
      chmodSync(nativeBin, 0o755);
      symlinkSync(wrapperRealPath, wrapperLinkPath);
      process.env.PATH = wrapperLinkDir;
      process.env.OD_AGENT_HOME = root;

      const launch = resolveAgentLaunch(codex);

      assert.equal(launch.selectedPath, wrapperLinkPath);
      assert.equal(launch.launchPath, realpathSync(nativeBin));
      assert.equal(launch.launchKind, 'codex-native');
      assert.deepEqual(launch.childPathPrepend, [wrapperLinkDir, realpathSync(nativePathDir)]);
      assert.equal(launch.diagnostic, null);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function codexNativeTargetTriple(): string {
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'aarch64-apple-darwin';
  if (process.platform === 'darwin' && process.arch === 'x64') return 'x86_64-apple-darwin';
  if (process.platform === 'linux' && process.arch === 'arm64') return 'aarch64-unknown-linux-musl';
  if (process.platform === 'linux' && process.arch === 'x64') return 'x86_64-unknown-linux-musl';
  if (process.platform === 'win32' && process.arch === 'arm64') return 'aarch64-pc-windows-msvc';
  if (process.platform === 'win32' && process.arch === 'x64') return 'x86_64-pc-windows-msvc';
  return `${process.platform}-${process.arch}`;
}

fsTest('resolveAgentLaunch preserves a direct native CODEX_BIN override as the selected launch path', () => {
  const root = mkdtempSync(join(tmpdir(), 'od-launch-codex-direct-native-'));
  try {
    return withEnvSnapshot(['PATH', 'OD_AGENT_HOME'], () => {
      const nativeBin = join(root, 'codex-native');
      const pathCodex = join(root, 'codex');
      writeFileSync(nativeBin, '#!/bin/sh\nexit 0\n');
      writeFileSync(pathCodex, '#!/bin/sh\nexit 0\n');
      chmodSync(nativeBin, 0o755);
      chmodSync(pathCodex, 0o755);
      process.env.PATH = root;
      process.env.OD_AGENT_HOME = root;

      const launch = resolveAgentLaunch(codex, { CODEX_BIN: nativeBin });

      assert.equal(launch.configuredOverridePath, nativeBin);
      assert.equal(launch.pathResolvedPath, pathCodex);
      assert.equal(launch.selectedPath, nativeBin);
      assert.equal(launch.launchPath, nativeBin);
      assert.equal(launch.launchKind, 'selected');
      assert.deepEqual(launch.childPathPrepend, [root]);
      assert.equal(launch.diagnostic, null);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

fsTest('resolveAgentLaunch falls back to the Codex wrapper when the native package is missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'od-launch-codex-fallback-'));
  try {
    return withEnvSnapshot(['PATH', 'OD_AGENT_HOME'], () => {
      const wrapperPkgDir = join(root, 'node_modules', '@openai', 'codex');
      const wrapperRealPath = join(wrapperPkgDir, 'bin', 'codex.js');
      const wrapperLinkDir = join(root, 'node_modules', '.bin');
      const wrapperLinkPath = join(wrapperLinkDir, 'codex');
      mkdirSync(join(wrapperPkgDir, 'bin'), { recursive: true });
      mkdirSync(wrapperLinkDir, { recursive: true });
      writeFileSync(wrapperRealPath, '#!/usr/bin/env node\nrequire("@openai/codex");\n');
      chmodSync(wrapperRealPath, 0o755);
      symlinkSync(wrapperRealPath, wrapperLinkPath);
      process.env.PATH = wrapperLinkDir;
      process.env.OD_AGENT_HOME = root;

      const launch = resolveAgentLaunch(codex);

      assert.equal(launch.selectedPath, wrapperLinkPath);
      assert.equal(launch.launchPath, wrapperLinkPath);
      assert.equal(launch.launchKind, 'selected');
      assert.deepEqual(launch.childPathPrepend, [wrapperLinkDir]);
      assert.match(launch.diagnostic ?? '', /native binary/i);
      assert.match(launch.diagnostic ?? '', /CODEX_BIN/);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
