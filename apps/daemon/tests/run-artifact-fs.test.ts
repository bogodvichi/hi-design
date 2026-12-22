import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { test } from 'vitest';
import {
  createRunArtifactBaselines,
  diffRunArtifacts,
  primaryArtifactChangeForRun,
  snapshotProjectArtifacts,
  snapshotProjectArtifactsAsync,
  unchangedGitHeadInputs,
  unchangedGitInputs,
} from '../src/run-artifact-fs.js';

const execFileAsync = promisify(execFile);

function tmpProject(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'od-artifact-fs-'));
}

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, windowsHide: true });
  return stdout.trim();
}

async function gitRepositoryWithBase(): Promise<string> {
  const root = tmpProject();
  await git(['init', '-b', 'main'], root);
  await git(['config', 'user.name', 'Test User'], root);
  await git(['config', 'user.email', 'test@example.com'], root);
  fs.mkdirSync(path.join(root, 'source'), { recursive: true });
  fs.writeFileSync(path.join(root, 'source', 'clean.html'), '<html>base</html>\n');
  fs.writeFileSync(path.join(root, 'source', 'clean.png'), 'base image\n');
  fs.writeFileSync(path.join(root, 'source', 'edited.html'), '<html>base</html>\n');
  await git(['add', 'source'], root);
  await git(['commit', '-m', 'base'], root);
  await git(['update-ref', 'refs/od/context-base/main', 'HEAD'], root);
  return root;
}

async function hideTrackedFiles(root: string, paths: string[]): Promise<void> {
  await git(['update-index', '--skip-worktree', '--', ...paths], root);
  for (const relative of paths) fs.rmSync(path.join(root, relative));
}

async function materializeTrackedFiles(root: string, paths: string[]): Promise<void> {
  await git(['update-index', '--no-skip-worktree', '--', ...paths], root);
  await git(['checkout-index', '--', ...paths], root);
}

function removeRepository(root: string): void {
  fs.rmSync(root, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}

test('Git materialization excludes identical inputs and keeps edited or newly produced files', () => {
  const root = tmpProject();
  const checkout = tmpProject();
  try {
    const before = snapshotProjectArtifacts(root);
    const files = {
      'source/index.html': '<html>input</html>',
      'source/App.vue': '<template>input</template>',
      'source/style.css': 'body { color: red }',
      'source/large.svg': 'x'.repeat(1_048_577),
    };
    for (const directory of [root, checkout]) {
      fs.mkdirSync(path.join(directory, 'source'));
      for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(directory, file), content);
    }
    fs.writeFileSync(path.join(root, 'source/style.css'), 'body { color: tan }');
    const artifact = path.join(root, 'preview.html');
    fs.writeFileSync(artifact, '<html>output</html>');
    const after = snapshotProjectArtifacts(root);
    const inputs = unchangedGitInputs(root, checkout, new Set(Object.keys(files)), before, after);
    assert.deepEqual([...inputs.values()].sort(), ['source/App.vue', 'source/index.html', 'source/large.svg']);
    assert.deepEqual(diffRunArtifacts(before, after, inputs).touchedPaths, [artifact]);
    assert.deepEqual(diffRunArtifacts(before, after, inputs).renderDependencyTouchedPaths, [path.join(root, 'source/style.css')]);
    assert.equal(diffRunArtifacts(before, after, inputs).filesWritten, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(checkout, { recursive: true, force: true });
  }
});

test('Git object baseline excludes clean tracked files without a runner', async () => {
  const root = await gitRepositoryWithBase();
  const trackedPaths = ['source/clean.html', 'source/clean.png', 'source/edited.html'];
  try {
    await hideTrackedFiles(root, trackedPaths);
    const before = snapshotProjectArtifacts(root);
    await materializeTrackedFiles(root, trackedPaths);
    fs.writeFileSync(path.join(root, 'source', 'edited.html'), '<html>task edit</html>\n');
    fs.mkdirSync(path.join(root, 'preview-dist'), { recursive: true });
    fs.writeFileSync(path.join(root, 'preview-dist', 'index.html'), '<html>built</html>\n');
    const after = snapshotProjectArtifacts(root);

    const inputs = await unchangedGitHeadInputs(
      root,
      root,
      'refs/od/context-base/main',
      before,
      after,
    );

    assert.deepEqual([...inputs.values()].sort(), ['source/clean.html', 'source/clean.png']);
    const diff = diffRunArtifacts(before, after, inputs);
    assert.deepEqual(diff.touchedPaths.sort(), [
      path.join(root, 'preview-dist', 'index.html'),
      path.join(root, 'source', 'edited.html'),
    ].sort());
    assert.equal(diff.touched, 2);
  } finally {
    removeRepository(root);
  }
});

test('Git object baseline keeps a task change committed after the repository baseline', async () => {
  const root = await gitRepositoryWithBase();
  const trackedPaths = ['source/clean.html', 'source/clean.png', 'source/edited.html'];
  try {
    await hideTrackedFiles(root, trackedPaths);
    const before = snapshotProjectArtifacts(root);
    await materializeTrackedFiles(root, trackedPaths);
    fs.writeFileSync(path.join(root, 'source', 'edited.html'), '<html>committed task edit</html>\n');
    await git(['add', 'source/edited.html'], root);
    await git(['commit', '-m', 'task change'], root);
    const after = snapshotProjectArtifacts(root);

    const inputs = await unchangedGitHeadInputs(
      root,
      root,
      'refs/od/context-base/main',
      before,
      after,
    );

    assert.deepEqual([...inputs.values()].sort(), ['source/clean.html', 'source/clean.png']);
    assert.deepEqual(diffRunArtifacts(before, after, inputs).touchedPaths, [
      path.join(root, 'source', 'edited.html'),
    ]);
  } finally {
    removeRepository(root);
  }
});

test('Git object baseline filtering fails closed when the baseline ref is unavailable', async () => {
  const root = await gitRepositoryWithBase();
  try {
    const before = snapshotProjectArtifacts(root);
    const after = snapshotProjectArtifacts(root);
    assert.deepEqual(
      await unchangedGitHeadInputs(root, root, 'refs/od/context-base/missing', before, after),
      new Map(),
    );
  } finally {
    removeRepository(root);
  }
});

test('the async snapshot preserves the synchronous snapshot contract', async () => {
  const root = tmpProject();
  fs.mkdirSync(path.join(root, 'nested'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(root, 'index.html'), '<html>page</html>');
  fs.writeFileSync(path.join(root, 'nested', 'styles.css'), 'body {}');
  fs.writeFileSync(path.join(root, 'nested', 'notes.txt'), 'not tracked');
  fs.writeFileSync(path.join(root, 'node_modules', 'ignored.html'), '<html>ignored</html>');

  assert.deepEqual(
    await snapshotProjectArtifactsAsync(root),
    snapshotProjectArtifacts(root),
  );
});

test('a second-round edit of an existing artifact counts as touched, not zero', () => {
  const root = tmpProject();
  const page = path.join(root, 'index.html');
  fs.writeFileSync(page, '<html>v1</html>');

  // Snapshot as it stood at the start of round 2.
  const before = snapshotProjectArtifacts(root);
  assert.equal(before.size, 1);

  // Round 2 EDITS the same file — directory still holds exactly one file.
  fs.writeFileSync(page, '<html>v2 — substantially edited content</html>');
  const after = snapshotProjectArtifacts(root);
  assert.equal(after.size, 1, 'file count is unchanged by an edit');

  assert.deepEqual(diffRunArtifacts(before, after), {
    created: 0,
    modified: 1,
    touched: 1,
    designSystemCreated: false,
    previewModuleCount: 0,
    touchedPaths: [page],
    contentCreated: 0,
    contentModified: 1,
    contentTouched: 1,
    contentTouchedPaths: [page],
    renderDependencyTouched: 0,
    renderDependencyTouchedPaths: [],
    supportingMediaTouched: 0,
    filesWritten: 1,
  });
});

test('created vs modified are reported separately and sum into touched', () => {
  const root = tmpProject();
  fs.writeFileSync(path.join(root, 'a.html'), '<html>a</html>');
  const before = snapshotProjectArtifacts(root);

  fs.writeFileSync(path.join(root, 'a.html'), '<html>a edited longer</html>'); // modify
  fs.writeFileSync(path.join(root, 'b.png'), 'PNGDATA'); // create
  const after = snapshotProjectArtifacts(root);

  assert.deepEqual(diffRunArtifacts(before, after), {
    created: 1,
    modified: 1,
    touched: 2,
    designSystemCreated: false,
    previewModuleCount: 0,
    touchedPaths: [path.join(root, 'a.html'), path.join(root, 'b.png')],
    contentCreated: 1,
    contentModified: 1,
    contentTouched: 2,
    contentTouchedPaths: [path.join(root, 'a.html'), path.join(root, 'b.png')],
    renderDependencyTouched: 0,
    renderDependencyTouchedPaths: [],
    supportingMediaTouched: 1,
    filesWritten: 2,
  });
});

test('a touched DESIGN.md sets designSystemCreated but not artifact_count', () => {
  const root = tmpProject();
  const before = snapshotProjectArtifacts(root);

  fs.writeFileSync(path.join(root, 'DESIGN.md'), '# brand v1');
  const afterCreate = snapshotProjectArtifacts(root);
  assert.deepEqual(diffRunArtifacts(before, afterCreate), {
    created: 0, // DESIGN.md is not an artifact extension
    modified: 0,
    touched: 0,
    designSystemCreated: true,
    previewModuleCount: 0,
    touchedPaths: [],
    contentCreated: 0,
    contentModified: 0,
    contentTouched: 0,
    contentTouchedPaths: [],
    renderDependencyTouched: 0,
    renderDependencyTouchedPaths: [],
    supportingMediaTouched: 0,
    filesWritten: 1, // …but it IS a written file
  });

  // Editing it on a later round still flags the design-system signal.
  fs.writeFileSync(path.join(root, 'DESIGN.md'), '# brand v2 — refined tokens');
  const afterEdit = snapshotProjectArtifacts(root);
  assert.equal(diffRunArtifacts(afterCreate, afterEdit).designSystemCreated, true);
});

test('preview modules are counted and also count as artifacts', () => {
  const root = tmpProject();
  fs.mkdirSync(path.join(root, 'preview'), { recursive: true });
  const before = snapshotProjectArtifacts(root);

  fs.writeFileSync(path.join(root, 'preview', 'colors.html'), '<html>colors</html>');
  fs.writeFileSync(path.join(root, 'preview', 'typography.html'), '<html>type</html>');
  const after = snapshotProjectArtifacts(root);

  const diff = diffRunArtifacts(before, after);
  assert.equal(diff.previewModuleCount, 2);
  // Preview modules are .html artifacts too, so they also land in touched.
  assert.equal(diff.touched, 2);
  assert.equal(diff.created, 2);
});

test('non-artifact files and ignored dirs do not count as artifacts', () => {
  const root = tmpProject();
  const before = snapshotProjectArtifacts(root);

  fs.writeFileSync(path.join(root, 'notes.txt'), 'just text'); // not an artifact ext
  fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'dep.html'), '<html>dep</html>');
  const after = snapshotProjectArtifacts(root);

  assert.deepEqual(diffRunArtifacts(before, after), {
    created: 0,
    modified: 0,
    touched: 0,
    designSystemCreated: false,
    previewModuleCount: 0,
    touchedPaths: [],
    contentCreated: 0,
    contentModified: 0,
    contentTouched: 0,
    contentTouchedPaths: [],
    renderDependencyTouched: 0,
    renderDependencyTouchedPaths: [],
    supportingMediaTouched: 0,
    // notes.txt IS a written file; node_modules stays ignored entirely.
    filesWritten: 1,
  });
});

test('an md-only delivery reports files_written while artifact_count stays 0', () => {
  // The blind spot that motivated files_written_count: a run whose deliverable
  // is a markdown brief (e.g. `PROMPTS.md`) looked identical to a pure chat
  // turn because markdown is not an artifact extension.
  const root = tmpProject();
  const before = snapshotProjectArtifacts(root);

  fs.writeFileSync(path.join(root, 'PROMPTS.md'), '# nine premium backgrounds');
  const afterCreate = snapshotProjectArtifacts(root);
  const createDiff = diffRunArtifacts(before, afterCreate);
  assert.equal(createDiff.touched, 0, 'md never counts as an artifact');
  assert.equal(createDiff.filesWritten, 1);

  // A later run that only EDITS the md still reports its write.
  fs.writeFileSync(path.join(root, 'PROMPTS.md'), '# nine premium backgrounds — revised');
  const editDiff = diffRunArtifacts(afterCreate, snapshotProjectArtifacts(root));
  assert.equal(editDiff.touched, 0);
  assert.equal(editDiff.filesWritten, 1);
});

test('a same-size rewrite with a preserved mtime is still detected (content hash)', () => {
  // The pathological edit: equal byte length AND the timestamp reset to its
  // original value. size + mtime alone cannot tell this apart, so the content
  // hash must catch it — otherwise an edit-only turn would silently report 0.
  const root = tmpProject();
  const page = path.join(root, 'index.html');
  fs.writeFileSync(page, '<html>AAAA</html>');
  const { atimeMs, mtimeMs } = fs.statSync(page);
  const before = snapshotProjectArtifacts(root);

  fs.writeFileSync(page, '<html>BBBB</html>'); // same byte length, different content
  fs.utimesSync(page, atimeMs / 1000, mtimeMs / 1000); // pin timestamp back to original
  const after = snapshotProjectArtifacts(root);

  const diff = diffRunArtifacts(before, after);
  assert.equal(diff.modified, 1, 'same-size, same-mtime rewrite must be caught by the content hash');
  assert.equal(diff.touched, 1);
});

test('v4 ignores a timestamp-only rewrite while the legacy counter remains compatible', () => {
  const root = tmpProject();
  const page = path.join(root, 'index.html');
  fs.writeFileSync(page, '<html>stable</html>');
  const before = snapshotProjectArtifacts(root);
  const stat = fs.statSync(page);
  fs.utimesSync(page, stat.atimeMs / 1000, (stat.mtimeMs + 2_000) / 1000);
  const after = snapshotProjectArtifacts(root);

  const diff = diffRunArtifacts(before, after);
  assert.equal(diff.touched, 1, 'legacy artifact_count retains timestamp semantics');
  assert.equal(diff.contentTouched, 0, 'v4 changed_file_count requires content change');
});

test('a CSS-only visible edit modifies the primary HTML artifact without inflating artifact_count', () => {
  const root = tmpProject();
  fs.writeFileSync(path.join(root, 'index.html'), '<link rel="stylesheet" href="styles.css">');
  const css = path.join(root, 'styles.css');
  fs.writeFileSync(css, 'body { color: red; }');
  const before = snapshotProjectArtifacts(root);
  fs.writeFileSync(css, 'body { color: blue; }');
  const after = snapshotProjectArtifacts(root);
  const diff = diffRunArtifacts(before, after);

  assert.equal(diff.touched, 0, 'CSS remains outside the legacy artifact_count file set');
  assert.equal(diff.renderDependencyTouched, 1);
  assert.equal(primaryArtifactChangeForRun({
    diff,
    projectKind: 'prototype',
    hadExistingArtifacts: true,
    interactionMode: 'design',
    clarificationRequested: false,
  }), 'modified');
});

test('first generation is created even when the run edits a pre-seeded HTML file', () => {
  const root = tmpProject();
  const page = path.join(root, 'index.html');
  fs.writeFileSync(page, '<html>seed</html>');
  const before = snapshotProjectArtifacts(root);
  fs.writeFileSync(page, '<html>generated result</html>');
  const diff = diffRunArtifacts(before, snapshotProjectArtifacts(root));

  assert.equal(primaryArtifactChangeForRun({
    diff,
    projectKind: 'prototype',
    hadExistingArtifacts: false,
    interactionMode: 'design',
    clarificationRequested: false,
  }), 'created');
});

test('Windows-style backslash paths still classify preview modules and DESIGN.md', () => {
  // On Windows, snapshot keys come back with backslashes (path.join). The diff
  // must normalize separators before the slash-only preview / design-system
  // helpers, or those signals silently report false on Windows project runs.
  // (Built by hand because the test host is POSIX and can't produce \\ keys.)
  const fp = { size: 10, mtimeMs: 1, hash: 'h' };
  const before = new Map();
  const after = new Map([
    ['C:\\proj\\DESIGN.md', { ...fp }],
    ['C:\\proj\\preview\\colors.html', { ...fp }],
    ['C:\\proj\\index.html', { ...fp }],
  ]);

  const diff = diffRunArtifacts(before, after);
  assert.equal(diff.designSystemCreated, true, 'DESIGN.md must be detected on Windows paths');
  assert.equal(diff.previewModuleCount, 1, 'preview/*.html must be detected on Windows paths');
  // index.html + preview/colors.html are artifacts; DESIGN.md is not.
  assert.equal(diff.created, 2);
});

test('contended same-cwd runs are flagged so the caller skips the whole-tree diff', () => {
  // The daemon allows overlapping runs; a whole-tree snapshot diff cannot tell
  // which concurrent run wrote a file. The registry must mark BOTH overlapping
  // runs in a shared cwd as contended, while leaving distinct-cwd runs clean.
  const reg = createRunArtifactBaselines();
  const empty = new Map();

  reg.remember('A', '/proj-1', empty);
  reg.remember('B', '/proj-1', empty); // overlaps A in the same cwd
  reg.remember('C', '/proj-2', empty); // different cwd, no overlap

  const a = reg.take('A');
  const b = reg.take('B');
  const c = reg.take('C');
  assert.equal(a?.contended, true, 'the earlier run is retroactively marked contended');
  assert.equal(b?.contended, true, 'the later overlapping run is marked contended');
  assert.equal(c?.contended, false, 'a distinct-cwd run stays uncontended');
  // take() removes the entry — a second take is empty.
  assert.equal(reg.take('A'), undefined);
});

test('a no-op turn (no file writes) reports zero', () => {
  const root = tmpProject();
  fs.writeFileSync(path.join(root, 'page.html'), '<html>stable</html>');
  const before = snapshotProjectArtifacts(root);
  const after = snapshotProjectArtifacts(root);

  assert.deepEqual(diffRunArtifacts(before, after), {
    created: 0,
    modified: 0,
    touched: 0,
    designSystemCreated: false,
    previewModuleCount: 0,
    touchedPaths: [],
    contentCreated: 0,
    contentModified: 0,
    contentTouched: 0,
    contentTouchedPaths: [],
    renderDependencyTouched: 0,
    renderDependencyTouchedPaths: [],
    supportingMediaTouched: 0,
    filesWritten: 0,
  });
});
