import { execFile } from 'node:child_process';
import { copyFile, lstat, mkdtemp, mkdir, readFile, rename, rm, truncate, unlink, utimes, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import JSZip from 'jszip';
import { expect, it, vi } from 'vitest';
import {
  beginCompiledArtifact, completeCompiledArtifact, failCompiledArtifact,
  CompiledArtifactInputsChangedError, declareCompiledArtifactOutput, readCompiledArtifact,
  previousBuildRecipe, readCompiledArtifactStatus, readRunBuildOutput,
  resolveCompiledArtifactStatus, resolveCompiledDelivery, syncCompiledArtifactOutputs, verifyCompiledArtifact,
} from '../../src/artifacts/compiled-artifact.js';
import { createDeveloperToolsService } from '../../src/services/developer-tools.js';
import { createProjectArchiveStream } from '../../src/projects.js';
import { registerTaskTempFiles } from '../../src/task-temp-files.js';

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rename: vi.fn(fs.rename), copyFile: vi.fn(fs.copyFile) };
});

const execFileAsync = promisify(execFile);

it('captures build inputs at preparation, supports an existing custom HTML path and rejects changes during compilation', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-input-'));
  try {
    await writeFile(path.join(root, 'source.html'), '<script type="module" src="/main.ts"></script>');
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    await writeFile(path.join(root, 'preview-dist/review.html'), '<button onclick="this.textContent=1">0</button>');
    const pending = await beginCompiledArtifact(root, 'conversation');
    await expect(completeCompiledArtifact(root, 'conversation', pending.id, 'preview-dist/review.html', 'source.html')).rejects.toThrow('begin-build');
    const input = { file: 'preview-dist/review.html', sourceFile: 'source.html', buildId: pending.id };
    const captured = await beginCompiledArtifact(root, 'conversation', input);
    expect(captured.id).toBe(pending.id);
    expect(captured.inputCaptured).toBe(true);
    await writeFile(path.join(root, 'main.ts'), 'changed while compiling');
    await expect(completeCompiledArtifact(root, 'conversation', captured.id, 'preview-dist/review.html', 'source.html')).rejects.toThrow('inputs changed');
    const next = await beginCompiledArtifact(root, 'conversation', input);
    expect((await completeCompiledArtifact(root, 'conversation', next.id, 'preview-dist/review.html', 'source.html')).status).toBe('ready');
    expect((await resolveCompiledDelivery(root, 'source.html'))?.file).toBe('preview-dist/review.html');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('restarts a retired build attempt with the same id and rejects a different active attempt', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-retry-'));
  try {
    await writeFile(path.join(root, 'source.html'), '<script type="module" src="/main.ts"></script>');
    const pending = await beginCompiledArtifact(root, 'conversation');
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    const input = { file: 'preview-dist/review.html', sourceFile: 'source.html', buildId: pending.id };
    await failCompiledArtifact(root, 'conversation', pending.id, 'Compiler reported an error');
    const restarted = await beginCompiledArtifact(root, 'conversation', input);
    expect(restarted).toMatchObject({ id: pending.id, status: 'building', inputCaptured: true, error: null });
    await expect(beginCompiledArtifact(root, 'conversation', { ...input, buildId: 'different-build' }))
      .rejects.toThrow('Build attempt is no longer current');
    await writeFile(path.join(root, 'preview-dist/review.html'), '<!doctype html><button onclick="this.textContent=1">0</button>');
    expect((await completeCompiledArtifact(root, 'conversation', restarted.id, 'preview-dist/review.html', 'source.html')).status).toBe('ready');

    await writeFile(path.join(root, 'source.html'), '<script type="module" src="/main.ts"></script>\n<!-- changed -->');
    const editedAt = Date.now() + 2;
    await utimes(path.join(root, 'source.html'), new Date(editedAt), new Date(editedAt));
    expect((await readCompiledArtifact(root, 'conversation'))?.status).toBe('stale');
    const retry = await beginCompiledArtifact(root, 'conversation', input);
    expect(retry.id).toBe(pending.id);
    await writeFile(path.join(root, 'preview-dist/review.html'), '<!doctype html><button>Compiled again</button>');
    expect((await completeCompiledArtifact(root, 'conversation', retry.id, 'preview-dist/review.html', 'source.html')).status).toBe('ready');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('persists build status/path/version across daemon restarts and makes HTML reviews consume the compiled bytes', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'compiled-artifact-')), root = path.join(parent, 'task');
  await mkdir(path.join(root, 'preview-dist'), { recursive: true });
  try {
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ dependencies: { vue: '3.5.0' } }));
    await writeFile(path.join(root, 'index.html'), '<script type="module" src="/main.ts"></script>');
    await writeFile(path.join(root, 'main.ts'), 'export const sourceVersion = 1');
    await expect(resolveCompiledDelivery(root, 'index.html')).rejects.toThrow('Compile the Vue');
    const build = await beginCompiledArtifact(root, 'conversation', { file: 'preview-dist/index.html', sourceFile: 'index.html' });
    expect((await createDeveloperToolsService().status('conversation', root)).build?.status).toBe('building');
    const html = '<!doctype html><title>Compiled Vue</title><button onclick="this.textContent=1">0</button>';
    await writeFile(path.join(root, 'preview-dist/index.html'), html);
    const ready = await completeCompiledArtifact(root, 'conversation', build.id, 'preview-dist/index.html');
    expect(ready.status).toBe('ready');
    expect(ready.sourceDigest).toMatch(/^[a-f0-9]{64}$/);
    expect((await createDeveloperToolsService().status('conversation', root)).build?.outputFile).toBe('preview-dist/index.html');
    expect((await createDeveloperToolsService().status('conversation', root)).build?.status).toBe('ready');
    expect((await resolveCompiledDelivery(root, 'index.html'))?.buffer.toString()).toBe(html);
    expect((await resolveCompiledDelivery(root))?.file).toBe('preview-dist/index.html');
    // Overwriting compiled HTML does not make the registered build stale.
    await writeFile(path.join(root, 'preview-dist/index.html'), `${html}\n<!-- overwritten after compilation -->`);
    expect((await readCompiledArtifact(root, 'conversation'))?.status).toBe('ready');
    expect((await resolveCompiledDelivery(root, 'index.html'))?.buffer.toString())
      .toContain('overwritten after compilation');
    await writeFile(path.join(root, 'preview-dist/index.html'), html);
    const { stream } = await createProjectArchiveStream(parent, 'task', '', undefined, { format: 'html-review', entryFile: 'index.html' });
    const chunks: Buffer[] = []; for await (const chunk of new Readable().wrap(stream)) chunks.push(Buffer.from(chunk));
    const archive = await JSZip.loadAsync(Buffer.concat(chunks));
    expect(Object.keys(archive.files)).toEqual(['index.html']);
    expect(await archive.file('index.html')!.async('string')).toBe(html);
    await writeFile(path.join(root, 'main.ts'), 'export const sourceVersion = 2');
    expect((await readCompiledArtifact(root, 'conversation'))?.status).toBe('stale');
    expect((await createDeveloperToolsService().status('conversation', root)).build?.status).toBe('stale');
    // The previous output stays shareable; staleness only offers a recompilation.
    expect((await resolveCompiledDelivery(root, 'index.html'))?.buffer.toString()).toBe(html);
    const { stream: staleStream } = await createProjectArchiveStream(parent, 'task', '', undefined, { format: 'html-review', entryFile: 'index.html' });
    const staleChunks: Buffer[] = []; for await (const chunk of new Readable().wrap(staleStream)) staleChunks.push(Buffer.from(chunk));
    const staleArchive = await JSZip.loadAsync(Buffer.concat(staleChunks));
    expect(await staleArchive.file('index.html')!.async('string')).toBe(html);
    const retry = await beginCompiledArtifact(root, 'conversation');
    await expect(completeCompiledArtifact(root, 'conversation', build.id, 'preview-dist/index.html')).rejects.toThrow('no longer current');
    await failCompiledArtifact(root, 'conversation', retry.id, 'Compiler reported an error');
    expect((await readCompiledArtifact(root, 'conversation'))?.error).toBe('Compiler reported an error');
    expect(JSON.parse(await readFile(path.join(root, '.od-compiled-artifacts.json'), 'utf8')).builds.conversation.status).toBe('failed');
  } finally { await rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

it.each([false, true])('handles a deleted compiled output when packaging interaction reviews (Vue build required: %s)', async (requiresBuild) => {
  const parent = await mkdtemp(path.join(tmpdir(), 'compiled-review-'));
  const root = path.join(parent, 'task');
  const sourceFile = 'index.html';
  const outputFile = 'preview-dist/index.html';
  const source = '<!doctype html><script type="module" src="./app.js"></script><button>Preview</button>';
  await mkdir(path.join(root, 'preview-dist'), { recursive: true });
  try {
    await writeFile(path.join(root, sourceFile), source);
    await writeFile(path.join(root, 'app.js'), 'document.body.dataset.ready = "yes";');
    if (requiresBuild) await writeFile(path.join(root, 'package.json'), JSON.stringify({ dependencies: { vue: '3.5.0' } }));
    const build = await beginCompiledArtifact(root, 'conversation', { sourceFile, file: outputFile });
    await writeFile(path.join(root, outputFile), '<!doctype html><button>Compiled</button>');
    await completeCompiledArtifact(root, 'conversation', build.id, outputFile, sourceFile);
    await unlink(path.join(root, outputFile));
    expect((await readCompiledArtifact(root, 'conversation'))?.status).toBe('stale');

    const archive = createProjectArchiveStream(parent, 'task', '', undefined, { format: 'interaction-review', entryFile: sourceFile });
    if (requiresBuild) {
      await expect(archive).rejects.toThrow('Compile the Vue');
      return;
    }
    const { stream } = await archive;
    const chunks: Buffer[] = [];
    for await (const chunk of new Readable().wrap(stream)) chunks.push(Buffer.from(chunk));
    const zip = await JSZip.loadAsync(Buffer.concat(chunks));
    expect(await zip.file(sourceFile)?.async('string')).toBe(source);
    expect(await zip.file('app.js')?.async('string')).toContain('dataset.ready');
    expect(zip.file(outputFile)).toBeNull();
    await expect(resolveCompiledDelivery(root, sourceFile)).rejects.toThrow('stale');
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

it('invalidates delivery when an explicitly recorded hidden export config changes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-config-'));
  try {
    await writeFile(path.join(root, 'index.html'), '<main>entry</main>');
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    await writeFile(path.join(root, 'preview-dist/export.html'), '<main>compiled</main>');
    await writeFile(path.join(root, '.export-config'), 'one');
    const build = await beginCompiledArtifact(root, 'c', { file: 'preview-dist/export.html', sourceFile: 'index.html' });
    const recipe = { cwd: '.', buildCommand: 'pnpm export', verifyCommand: 'pnpm verify', configFiles: ['.export-config'] };
    await expect(completeCompiledArtifact(root, 'c', build.id, 'preview-dist/export.html', 'index.html', { ...recipe, cwd: '..' }))
      .rejects.toThrow('inside the task');
    await completeCompiledArtifact(root, 'c', build.id, 'preview-dist/export.html', 'index.html', recipe);
    expect((await readCompiledArtifact(root, 'c'))?.status).toBe('ready');
    await writeFile(path.join(root, '.export-config'), 'two');
    const staleDelivery = await resolveCompiledDelivery(root, 'preview-dist/export.html');
    expect(staleDelivery?.build.status).toBe('ready');
    expect(staleDelivery?.buffer.toString()).toBe('<main>compiled</main>');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('ignores registered generated configs when checking whether a build recipe changed', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-recipe-temp-files-'));
  try {
    await writeFile(path.join(root, 'index.html'), '<main>entry</main>');
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    await writeFile(path.join(root, 'preview-dist/export.html'), '<main>compiled</main>');
    await writeFile(path.join(root, 'export.config.js'), 'export default { mode: "preview" };');
    await writeFile(path.join(root, 'real.config.js'), 'export default { mode: "source" };');
    await registerTaskTempFiles(root, ['export.config.js']);
    const build = await beginCompiledArtifact(root, 'c', { file: 'preview-dist/export.html', sourceFile: 'index.html' });
    const recipe = {
      cwd: '.', buildCommand: 'pnpm export', verifyCommand: 'pnpm verify',
      configFiles: ['export.config.js', 'real.config.js'],
    };
    await completeCompiledArtifact(root, 'c', build.id, 'preview-dist/export.html', 'index.html', recipe);

    await writeFile(path.join(root, 'export.config.js'), 'export default { mode: "changed preview" };');
    expect((await previousBuildRecipe(root, 'c'))?.changed).toBe(false);
    await writeFile(path.join(root, 'real.config.js'), 'export default { mode: "changed source" };');
    expect((await previousBuildRecipe(root, 'c'))?.changed).toBe(true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('derives compiled status from the task root preview-dist and source freshness', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-inventory-'));
  const past = 1_700_000_000_000, built = 1_700_000_100_000, edited = 1_700_000_200_000;
  try {
    expect(await resolveCompiledArtifactStatus(root, 'conversation')).toBeNull();
    await writeFile(path.join(root, 'index.html'), '<script type="module" src="/main.ts"></script>');
    await writeFile(path.join(root, 'main.ts'), 'export const version = 1');
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    expect(await readCompiledArtifactStatus(root, 'conversation')).toMatchObject({
      build: null,
      artifactFile: null,
      artifactPresent: false,
    });
    const output = path.join(root, 'preview-dist/index.html');
    await writeFile(output, '<!doctype html><title>Compiled</title>');
    await utimes(path.join(root, 'index.html'), new Date(past), new Date(past));
    await utimes(path.join(root, 'main.ts'), new Date(past), new Date(past));
    await utimes(output, new Date(built), new Date(built));
    const versions = path.join(root, '.file-versions');
    await mkdir(versions);
    const snapshot = path.join(versions, 'manifest.json');
    await writeFile(snapshot, '{}');
    await utimes(snapshot, new Date(edited), new Date(edited));
    expect(await resolveCompiledArtifactStatus(root, 'conversation'))
      .toMatchObject({ status: 'ready', outputFile: 'preview-dist/index.html', completedAt: built });
    await writeFile(path.join(root, '.cover.png'), 'cover');
    await writeFile(path.join(root, '.cover.tmp.png'), 'temporary cover');
    await utimes(path.join(root, '.cover.png'), new Date(edited), new Date(edited));
    await utimes(path.join(root, '.cover.tmp.png'), new Date(edited), new Date(edited));
    expect(await resolveCompiledArtifactStatus(root, 'conversation'))
      .toMatchObject({ status: 'ready', outputFile: 'preview-dist/index.html' });
    await utimes(path.join(root, 'main.ts'), new Date(edited), new Date(edited));
    expect(await resolveCompiledArtifactStatus(root, 'conversation'))
      .toMatchObject({ status: 'stale', outputFile: 'preview-dist/index.html' });
    await rm(path.join(root, 'preview-dist'), { recursive: true });
    expect(await resolveCompiledArtifactStatus(root, 'conversation')).toBeNull();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('ignores preview.config.json when deciding whether a compiled build is stale', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-preview-config-'));
  try {
    await writeFile(path.join(root, 'index.html'), '<script type="module" src="/main.ts"></script>');
    await writeFile(path.join(root, 'main.ts'), 'export const version = 1');
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    await writeFile(path.join(root, 'preview-dist/index.html'), '<!doctype html><title>Compiled</title>');

    const build = await beginCompiledArtifact(root, 'conversation', {
      file: 'preview-dist/index.html', sourceFile: 'index.html',
    });
    expect((await completeCompiledArtifact(root, 'conversation', build.id, 'preview-dist/index.html')).status)
      .toBe('ready');

    const configUpdatedAt = Date.now() + 100;
    await writeFile(path.join(root, 'preview.config.json'), '{"static":true}\n', 'utf8');
    await utimes(path.join(root, 'preview.config.json'), new Date(configUpdatedAt), new Date(configUpdatedAt));
    expect((await readCompiledArtifact(root, 'conversation'))?.status).toBe('ready');

    const sourceUpdatedAt = configUpdatedAt + 100;
    await writeFile(path.join(root, 'main.ts'), 'export const version = 2', 'utf8');
    await utimes(path.join(root, 'main.ts'), new Date(sourceUpdatedAt), new Date(sourceUpdatedAt));
    expect((await readCompiledArtifact(root, 'conversation'))?.status).toBe('stale');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('delivers only a preview-dist output without a receipt and keeps it shareable once sources change', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-dynamic-delivery-'));
  const past = 1_700_000_000_000, built = 1_700_000_100_000, edited = 1_700_000_200_000;
  try {
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ dependencies: { vue: '3.5.0' } }));
    await writeFile(path.join(root, 'index.html'), '<script type="module" src="/main.ts"></script>');
    await writeFile(path.join(root, 'main.ts'), 'export const version = 1');
    // dist, build, and output are ordinary task files, never deliverables.
    await mkdir(path.join(root, 'dist'), { recursive: true });
    await writeFile(path.join(root, 'dist/index.html'), '<!doctype html><title>Ordinary file</title>');
    await expect(resolveCompiledDelivery(root, 'index.html')).rejects.toThrow('Compile the Vue artifact');
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    const html = '<!doctype html><title>Compiled</title>';
    await writeFile(path.join(root, 'preview-dist/index.html'), html);
    for (const file of ['package.json', 'index.html', 'main.ts', 'dist/index.html']) await utimes(path.join(root, file), new Date(past), new Date(past));
    await utimes(path.join(root, 'preview-dist/index.html'), new Date(built), new Date(built));
    await writeFile(path.join(root, 'preview.config.json'), '{"static":true}\n', 'utf8');
    await utimes(path.join(root, 'preview.config.json'), new Date(edited), new Date(edited));
    const delivery = await resolveCompiledDelivery(root, 'index.html');
    expect(delivery?.file).toBe('preview-dist/index.html');
    expect(delivery?.buffer.toString()).toBe(html);
    expect(delivery?.build.status).toBe('ready');
    await utimes(path.join(root, 'main.ts'), new Date(edited), new Date(edited));
    const stale = await resolveCompiledDelivery(root, 'index.html');
    expect(stale?.file).toBe('preview-dist/index.html');
    expect(stale?.buffer.toString()).toBe(html);
    expect(stale?.build.status).toBe('stale');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps a receipt lifecycle authoritative when other build outputs remain', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-receipt-'));
  try {
    await writeFile(path.join(root, 'index.html'), '<script type="module" src="/main.ts"></script>');
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    await writeFile(path.join(root, 'preview-dist/index.html'), '<!doctype html><button>Old</button>');
    const build = await beginCompiledArtifact(root, 'conversation', {
      file: 'preview-dist/index.html', sourceFile: 'index.html',
    });
    expect((await readCompiledArtifactStatus(root, 'conversation')).build?.status).toBe('building');
    await failCompiledArtifact(root, 'conversation', build.id, 'Compiler reported an error');
    expect((await readCompiledArtifactStatus(root, 'conversation')).build).toMatchObject({
      status: 'failed', id: build.id,
    });
    expect(await readCompiledArtifactStatus(root, 'conversation')).toMatchObject({
      artifactPresent: true, artifactFile: 'preview-dist/index.html',
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('syncs only the runner preview-dist and leaves other build outputs alone', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'compiled-sync-'));
  const runner = path.join(parent, 'runner'), root = path.join(parent, 'task');
  try {
    await mkdir(path.join(runner, 'preview-dist'), { recursive: true });
    await mkdir(path.join(runner, 'dist'), { recursive: true });
    await mkdir(root, { recursive: true });
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    await mkdir(path.join(root, 'dist'), { recursive: true });
    await writeFile(path.join(root, 'preview-dist/index.html'), '<!doctype html><button>Old</button>');
    await writeFile(path.join(root, 'preview-dist/stale.js'), 'console.log("stale")');
    await writeFile(path.join(root, 'dist/index.html'), '<!doctype html><button>Kept</button>');
    const html = '<!doctype html><button>Runner output</button>';
    await writeFile(path.join(runner, 'preview-dist/index.html'), html);
    await writeFile(path.join(runner, 'dist/index.html'), '<!doctype html><button>Ordinary</button>');
    expect(await syncCompiledArtifactOutputs(runner, root)).toEqual(['preview-dist']);
    expect(await readFile(path.join(root, 'preview-dist/index.html'), 'utf8')).toBe(html);
    await expect(readFile(path.join(root, 'preview-dist/stale.js'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    // dist is an ordinary task file: its task copy survives and the runner copy is not mirrored.
    expect(await readFile(path.join(root, 'dist/index.html'), 'utf8')).toBe('<!doctype html><button>Kept</button>');
    expect(await readFile(path.join(runner, 'preview-dist/index.html'), 'utf8')).toBe(html);

    // A runner without preview-dist must not wipe the task's deliverable.
    await rm(path.join(runner, 'preview-dist'), { recursive: true });
    expect(await syncCompiledArtifactOutputs(runner, root)).toEqual([]);
    expect(await readFile(path.join(root, 'preview-dist/index.html'), 'utf8')).toBe(html);
  } finally { await rm(parent, { recursive: true, force: true }); }
});

it.runIf(process.platform === 'win32').each([
  { previous: false, outcome: 'success' },
  { previous: true, outcome: 'success' },
  { previous: true, outcome: 'failure' },
] as const)('handles Windows rename denial with copy $outcome and previous output $previous', async ({ previous, outcome }) => {
  const parent = await mkdtemp(path.join(tmpdir(), 'compiled-locked-sync-'));
  const runner = path.join(parent, 'runner'), root = path.join(parent, 'task');
  const destination = path.join(root, 'preview-dist');
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const denied = Object.assign(new Error('Output directory is locked'), { code: 'EPERM' });
  try {
    await mkdir(path.join(runner, 'preview-dist', 'assets'), { recursive: true });
    await mkdir(root);
    if (previous) {
      await mkdir(destination);
      await writeFile(path.join(destination, 'index.html'), 'previous');
      await writeFile(path.join(destination, 'old.js'), 'old asset');
    }
    await writeFile(path.join(runner, 'preview-dist/index.html'), 'verified');
    await writeFile(path.join(runner, 'preview-dist/assets/new.js'), 'new asset');
    vi.mocked(rename).mockImplementation((from, to) => {
      if (String(to) === destination && /(?:[.]sync-|staged$)/.test(String(from))) return Promise.reject(denied);
      return fs.rename(from, to);
    });
    if (outcome === 'failure') {
      vi.mocked(copyFile).mockImplementation((from, to, mode) => {
        if (String(to) === path.join(destination, 'index.html')) return Promise.reject(denied);
        return fs.copyFile(from, to, mode);
      });
      await expect(syncCompiledArtifactOutputs(runner, root)).rejects.toMatchObject({ code: 'EPERM' });
      expect(await readFile(path.join(destination, 'index.html'), 'utf8')).toBe('previous');
      expect(await readFile(path.join(destination, 'old.js'), 'utf8')).toBe('old asset');
      await expect(lstat(path.join(destination, 'assets'))).rejects.toMatchObject({ code: 'ENOENT' });
    } else {
      expect(await syncCompiledArtifactOutputs(runner, root)).toEqual(['preview-dist']);
      expect(await readFile(path.join(destination, 'index.html'), 'utf8')).toBe('verified');
      expect(await readFile(path.join(destination, 'assets/new.js'), 'utf8')).toBe('new asset');
      await expect(lstat(path.join(destination, 'old.js'))).rejects.toMatchObject({ code: 'ENOENT' });
    }
  } finally {
    vi.mocked(rename).mockImplementation(fs.rename);
    vi.mocked(copyFile).mockImplementation(fs.copyFile);
    await rm(parent, { recursive: true, force: true });
  }
});

it.runIf(process.platform === 'win32').each([false, true])('updates a preview-dist that cannot be moved with a copy failure of %s', async failCopy => {
  const parent = await mkdtemp(path.join(tmpdir(), 'compiled-existing-lock-'));
  const runnerOutput = path.join(parent, 'runner', 'preview-dist');
  const root = path.join(parent, 'task');
  const destination = path.join(root, 'preview-dist');
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const denied = Object.assign(new Error('Output is locked'), { code: 'EPERM' });
  try {
    await mkdir(path.join(runnerOutput, 'assets'), { recursive: true });
    await mkdir(path.join(destination, 'assets'), { recursive: true });
    await writeFile(path.join(destination, 'index.html'), 'previous HTML');
    await writeFile(path.join(destination, 'assets/app.js'), 'previous asset');
    await writeFile(path.join(destination, 'assets/stale.js'), 'stale asset');
    await writeFile(path.join(runnerOutput, 'index.html'), 'new HTML');
    await writeFile(path.join(runnerOutput, 'assets/app.js'), 'new asset');
    vi.mocked(rename).mockImplementation((from, to) => {
      if (String(from) === destination) return Promise.reject(denied);
      return fs.rename(from, to);
    });
    if (failCopy) {
      vi.mocked(copyFile).mockImplementation(async (from, to, mode) => {
        if (String(to) === path.join(destination, 'index.html')) {
          expect(await fs.readFile(path.join(destination, 'assets/app.js'), 'utf8')).toBe('new asset');
          throw denied;
        }
        return fs.copyFile(from, to, mode);
      });
    }

    const publish = syncCompiledArtifactOutputs(path.dirname(runnerOutput), root);
    if (failCopy) {
      await expect(publish).rejects.toMatchObject({ code: 'EPERM' });
      expect(await readFile(path.join(destination, 'index.html'), 'utf8')).toBe('previous HTML');
      expect(await readFile(path.join(destination, 'assets/app.js'), 'utf8')).toBe('previous asset');
      expect(await readFile(path.join(destination, 'assets/stale.js'), 'utf8')).toBe('stale asset');
    } else {
      await expect(publish).resolves.toEqual(['preview-dist']);
      expect(await readFile(path.join(destination, 'index.html'), 'utf8')).toBe('new HTML');
      expect(await readFile(path.join(destination, 'assets/app.js'), 'utf8')).toBe('new asset');
      await expect(lstat(path.join(destination, 'assets/stale.js'))).rejects.toMatchObject({ code: 'ENOENT' });
    }
  } finally {
    vi.mocked(rename).mockImplementation(fs.rename);
    vi.mocked(copyFile).mockImplementation(fs.copyFile);
    await rm(parent, { recursive: true, force: true });
  }
});

it('retries a temporarily blocked build receipt rename', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-receipt-lock-'));
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  try {
    vi.mocked(rename).mockRejectedValueOnce(Object.assign(new Error('Receipt is locked'), { code: 'EPERM' }));
    const build = await beginCompiledArtifact(root, 'conversation');
    expect(await readCompiledArtifact(root, 'conversation')).toEqual(build);
  } finally {
    vi.mocked(rename).mockImplementation(fs.rename);
    await rm(root, { recursive: true, force: true });
  }
});

it('uses source mtime and ignores output-tree changes for ready builds', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'compiled-runner-'));
  const runner = path.join(parent, 'runner'), root = path.join(parent, 'task');
  try {
    await execFileAsync('git', ['init', '--initial-branch=main', runner]);
    await execFileAsync('git', ['-C', runner, 'config', 'user.email', 'test@example.com']);
    await execFileAsync('git', ['-C', runner, 'config', 'user.name', 'Test']);
    await writeFile(path.join(runner, 'index.html'), '<script type="module" src="/main.ts"></script>');
    await writeFile(path.join(runner, 'main.ts'), 'export const version = 1');
    await execFileAsync('git', ['-C', runner, 'add', 'index.html']);
    await execFileAsync('git', ['-C', runner, 'add', 'main.ts']);
    await execFileAsync('git', ['-C', runner, 'commit', '-m', 'base']);
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    await writeFile(path.join(root, 'preview-dist/index.html'), '<!doctype html><button>Compiled</button>');
    const environmentBuild = await beginCompiledArtifact(root, 'environment', {
      file: 'preview-dist/index.html', sourceFile: 'index.html',
    }, runner);
    expect(environmentBuild.environment?.kind).toBe('runner');
    expect(environmentBuild.environment?.revision).toMatch(/^[a-f0-9]{40}$/);
    expect((await completeCompiledArtifact(
      root, 'environment', environmentBuild.id, 'preview-dist/index.html', 'index.html', undefined, runner,
    )).status).toBe('ready');
    expect((await readCompiledArtifactStatus(root, 'environment', runner)).build?.status).toBe('ready');
    // Delivery paths do not always know the runner root; the receipt stores it
    // internally so runner-backed artifacts are not falsely invalidated there.
    expect((await resolveCompiledDelivery(root, 'preview-dist/index.html'))?.build.status).toBe('ready');

    await writeFile(path.join(runner, 'main.ts'), 'export const version = 2');
    expect((await readCompiledArtifactStatus(root, 'environment', runner)).build?.status).toBe('stale');
    expect((await resolveCompiledDelivery(root, 'preview-dist/index.html'))?.build.status).toBe('stale');

    const treeBuild = await beginCompiledArtifact(root, 'conversation', {
      file: 'preview-dist/index.html', sourceFile: 'index.html',
    }, runner);
    expect((await completeCompiledArtifact(
      root, 'conversation', treeBuild.id, 'preview-dist/index.html', 'index.html', undefined, runner,
    )).status).toBe('ready');
    expect((await readCompiledArtifactStatus(root, 'conversation', runner)).build?.status).toBe('ready');

    // The runner checkout owns source freshness; task-side output additions are not source changes.
    await writeFile(path.join(root, 'preview-dist/asset.js'), 'console.log("added")');
    expect((await readCompiledArtifactStatus(root, 'conversation', runner)).build?.status).toBe('ready');
    await rm(path.join(root, 'preview-dist/asset.js'));
  } finally { await rm(parent, { recursive: true, force: true }); }
});

it('ignores every registered process file, including tracked source changes in a Git runner', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'compiled-runner-process-'));
  const runner = path.join(parent, 'runner'), root = path.join(parent, 'task');
  const service = createDeveloperToolsService();
  try {
    await execFileAsync('git', ['init', '--initial-branch=main', runner]);
    await execFileAsync('git', ['-C', runner, 'config', 'user.email', 'test@example.com']);
    await execFileAsync('git', ['-C', runner, 'config', 'user.name', 'Test']);
    await writeFile(path.join(runner, 'index.html'), '<script type="module" src="/main.ts"></script>');
    await writeFile(path.join(runner, 'main.ts'), 'export const version = 1');
    await execFileAsync('git', ['-C', runner, 'add', 'index.html', 'main.ts']);
    await execFileAsync('git', ['-C', runner, 'commit', '-m', 'base']);
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    await writeFile(path.join(root, 'preview-dist/index.html'), '<!doctype html><button>Compiled</button>');

    const buildId = (await service.beginBuild('conversation', root, {
      file: 'preview-dist/index.html', sourceFile: 'index.html',
    }, runner)).build!.id;
    const logDirectory = '.od-process/run/command-000001';
    await mkdir(path.join(root, logDirectory), { recursive: true });
    const script = `
      const fs = require('node:fs');
      fs.writeFileSync('export.config.js', 'module.exports = { output: "preview-dist" };');
      fs.mkdirSync('scripts', { recursive: true });
      fs.writeFileSync('scripts/mock.cjs', 'module.exports = {};');
    `;
    await service.runLogged('conversation', root, {
      command: process.execPath,
      args: ['-e', script],
      cwd: runner,
      scope: { taskRoot: root, runtimeRoot: runner, logDirectory },
      buildId,
    }, runner);

    expect(JSON.parse(await readFile(path.join(root, '.temp.task.files.json'), 'utf8'))).toEqual({
      files: ['export.config.js', 'scripts/mock.cjs'],
    });
    expect((await service.completeBuild(
      'conversation', root, 'preview-dist/index.html', buildId, 'index.html', undefined, runner,
    )).build?.status).toBe('ready');

    await writeFile(path.join(runner, 'export.config.js'), 'module.exports = { output: "preview-dist", updated: true };');
    expect((await readCompiledArtifactStatus(root, 'conversation', runner)).build?.status).toBe('ready');

    await writeFile(path.join(runner, 'unregistered.config.js'), 'module.exports = {};');
    expect((await readCompiledArtifactStatus(root, 'conversation', runner)).build?.status).toBe('stale');
    await rm(path.join(runner, 'unregistered.config.js'));
    const rebuiltId = (await service.beginBuild('conversation', root, {
      file: 'preview-dist/index.html', sourceFile: 'index.html',
    }, runner)).build!.id;
    expect((await service.completeBuild(
      'conversation', root, 'preview-dist/index.html', rebuiltId, 'index.html', undefined, runner,
    )).build?.status).toBe('ready');

    const manifestPath = path.join(root, '.temp.task.files.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { files: string[] };
    manifest.files.push('main.ts');
    await writeFile(manifestPath, JSON.stringify(manifest));
    await writeFile(path.join(runner, 'main.ts'), 'export const version = 2');
    expect((await readCompiledArtifactStatus(root, 'conversation', runner)).build?.status).toBe('ready');
  } finally {
    await service.shutdown();
    await rm(parent, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}, 60_000);

it('offers a recompilation when a service branch changes after its offline page was captured', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'compiled-service-'));
  const runner = path.join(parent, 'runner'), root = path.join(parent, 'task');
  try {
    await execFileAsync('git', ['init', '--initial-branch=main', runner]);
    await execFileAsync('git', ['-C', runner, 'config', 'user.email', 'test@example.com']);
    await execFileAsync('git', ['-C', runner, 'config', 'user.name', 'Test']);
    await mkdir(path.join(runner, 'views'), { recursive: true });
    await writeFile(path.join(runner, 'server.js'), 'const app = require("express")();');
    await writeFile(path.join(runner, 'views/orders.ejs'), '<main><%= orders %></main>');
    await execFileAsync('git', ['-C', runner, 'add', 'server.js']);
    await execFileAsync('git', ['-C', runner, 'add', 'views/orders.ejs']);
    await execFileAsync('git', ['-C', runner, 'commit', '-m', 'base']);
    await mkdir(root, { recursive: true });

    // begin-build records the branch runtime as the source of truth.
    const build = await beginCompiledArtifact(root, 'conversation', {
      file: 'preview-dist/orders.html', sourceFile: 'server.js',
    }, runner);
    // capture-offline-page writes the offline page into the runtime preview-dist.
    await mkdir(path.join(runner, 'preview-dist'), { recursive: true });
    await writeFile(path.join(runner, 'preview-dist/orders.html'), '<!doctype html><main>orders</main>');
    // build-complete mirrors the runtime preview-dist into the task directory.
    await syncCompiledArtifactOutputs(runner, root);
    expect((await completeCompiledArtifact(
      root, 'conversation', build.id, 'preview-dist/orders.html', 'server.js', undefined, runner,
    )).status).toBe('ready');
    const recorded = (await readCompiledArtifactStatus(root, 'conversation', runner)).build!;
    expect(recorded).toMatchObject({ status: 'ready', outputFile: 'preview-dist/orders.html' });

    // Capturing again only writes output: the branch is still current.
    await writeFile(path.join(runner, 'preview-dist/orders.html'), '<!doctype html><main>orders v2</main>');
    expect((await readCompiledArtifactStatus(root, 'conversation', runner)).build?.status).toBe('ready');

    // Editing the branch offers a recompilation and keeps the artifact openable.
    await writeFile(path.join(runner, 'views/orders.ejs'), '<main><%= orders %> v2</main>');
    const edited = await readCompiledArtifactStatus(root, 'conversation', runner);
    expect(edited).toMatchObject({
      artifactPresent: true, artifactFile: 'preview-dist/orders.html', build: { status: 'stale' },
    });
    expect(await readRunBuildOutput(
      root, await verifyCompiledArtifact(root, recorded, undefined, runner), edited.build,
    )).toBe('stale');

    // Deleting a branch file is a source change too.
    await rm(path.join(runner, 'views/orders.ejs'));
    expect((await readCompiledArtifactStatus(root, 'conversation', runner)).build?.status).toBe('stale');
  } finally { await rm(parent, { recursive: true, force: true }); }
});

it('treats dist, build, output, and .output as ordinary files and always targets preview-dist', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-output-dir-'));
  const past = 1_700_000_000_000, built = 1_700_000_100_000;
  try {
    await writeFile(path.join(root, 'index.html'), '<script type="module" src="/main.ts"></script>');
    await writeFile(path.join(root, 'main.ts'), 'export const version = 1');
    // Build-tool defaults are ordinary task files, never deliverable locations.
    const ordinary = ['apps/web/dist', 'apps/web/build', 'output', '.output', 'node_modules/pkg/dist'];
    for (const dir of ordinary) {
      await mkdir(path.join(root, dir), { recursive: true });
      await writeFile(path.join(root, dir, 'index.html'), '<!doctype html><title>Ordinary</title>');
    }
    expect(await resolveCompiledArtifactStatus(root, 'other')).toBeNull();
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    const html = '<!doctype html><title>Compiled</title>';
    await writeFile(path.join(root, 'preview-dist/index.html'), html);
    await utimes(path.join(root, 'index.html'), new Date(past), new Date(past));
    await utimes(path.join(root, 'main.ts'), new Date(past), new Date(past));
    await utimes(path.join(root, 'preview-dist/index.html'), new Date(built), new Date(built));
    expect(await resolveCompiledArtifactStatus(root, 'other'))
      .toMatchObject({ status: 'ready', outputFile: 'preview-dist/index.html' });
    expect((await resolveCompiledDelivery(root, 'index.html'))?.file).toBe('preview-dist/index.html');
    // A new build attempt always targets preview-dist and leaves ordinary directories alone.
    const build = await beginCompiledArtifact(root, 'conversation');
    expect(build.outputFile).toBe('preview-dist/index.html');
    for (const dir of ordinary) await expect(lstat(path.join(root, dir))).resolves.toBeDefined();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('rejects compiled output outside the task root preview-dist', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-output-reject-'));
  try {
    await writeFile(path.join(root, 'index.html'), '<main>entry</main>');
    const build = await beginCompiledArtifact(root, 'conversation');
    for (const file of ['dist/index.html', 'apps/web/preview-dist/index.html']) {
      await expect(beginCompiledArtifact(root, 'conversation', { file, sourceFile: 'index.html', buildId: build.id }))
        .rejects.toThrow('Compiled output must be written inside preview-dist/');
      await expect(declareCompiledArtifactOutput(root, 'conversation', build.id, file))
        .rejects.toThrow('Compiled output must be written inside preview-dist/');
    }
    await expect(declareCompiledArtifactOutput(root, 'conversation', build.id, 'notes.txt'))
      .rejects.toThrow('Compiled output must be HTML');
    await expect(declareCompiledArtifactOutput(root, 'conversation', build.id, '../escape.html'))
      .rejects.toThrow('task-relative');
    await expect(declareCompiledArtifactOutput(root, 'conversation', 'missing-build', 'preview-dist/index.html'))
      .rejects.toThrow('no longer current');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('declares a preview-dist entry for an in-progress build and completes with it', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-output-declare-'));
  try {
    await writeFile(path.join(root, 'index.html'), '<main>entry</main>');
    const build = await beginCompiledArtifact(root, 'conversation');
    expect(build.outputFile).toBe('preview-dist/index.html');
    const declared = await declareCompiledArtifactOutput(root, 'conversation', build.id, 'preview-dist/review.html');
    expect(declared.outputFile).toBe('preview-dist/review.html');
    expect((await readCompiledArtifactStatus(root, 'conversation')).build?.outputFile).toBe('preview-dist/review.html');
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    await writeFile(path.join(root, 'preview-dist/review.html'), '<!doctype html><button onclick="this.textContent=1">0</button>');
    await beginCompiledArtifact(root, 'conversation', { file: 'preview-dist/review.html', sourceFile: 'index.html', buildId: build.id });
    expect((await completeCompiledArtifact(root, 'conversation', build.id, 'preview-dist/review.html')).status).toBe('ready');
    expect((await readCompiledArtifactStatus(root, 'conversation')).build)
      .toMatchObject({ status: 'ready', outputFile: 'preview-dist/review.html' });
    expect((await resolveCompiledDelivery(root, 'index.html'))?.file).toBe('preview-dist/review.html');

    // A failed build keeps its compile error and no longer accepts output declarations.
    const other = await beginCompiledArtifact(root, 'conversation');
    await failCompiledArtifact(root, 'conversation', other.id, 'Compiler reported an error');
    expect((await readCompiledArtifactStatus(root, 'conversation')).build)
      .toMatchObject({ id: other.id, status: 'failed', outputFile: 'preview-dist/index.html', error: 'Compiler reported an error' });
    await expect(declareCompiledArtifactOutput(root, 'conversation', other.id, 'preview-dist/index.html'))
      .rejects.toThrow('no longer current');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps a legacy dist receipt usable until the next build registers preview-dist', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-output-legacy-'));
  const past = 1_700_000_000_000, built = 1_700_000_100_000;
  try {
    await writeFile(path.join(root, 'index.html'), '<main>entry</main>');
    await mkdir(path.join(root, 'dist'), { recursive: true });
    await writeFile(path.join(root, 'dist/index.html'), '<!doctype html><title>Legacy</title>');
    await utimes(path.join(root, 'index.html'), new Date(past), new Date(past));
    await utimes(path.join(root, 'dist/index.html'), new Date(past), new Date(past));
    await writeFile(path.join(root, '.od-compiled-artifacts.json'), JSON.stringify({ version: 1, builds: { conversation: {
      id: 'legacy', status: 'ready', sourceFile: 'index.html', outputFile: 'dist/index.html',
      sourceDigest: null, outputDigest: null, startedAt: built, completedAt: built, error: null,
    } } }));
    expect(await readCompiledArtifactStatus(root, 'conversation')).toMatchObject({
      artifactPresent: true, build: { status: 'ready', outputFile: 'dist/index.html' },
    });
    expect((await resolveCompiledDelivery(root, 'index.html'))?.file).toBe('dist/index.html');
    // The next build attempt moves the deliverable to the fixed location.
    expect((await beginCompiledArtifact(root, 'conversation')).outputFile).toBe('preview-dist/index.html');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('registers a build whose source tree and output tree exceed the former inventory budgets', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-large-'));
  try {
    await writeFile(path.join(root, 'index.html'), '<script type="module" src="/main.ts"></script>');
    await writeFile(path.join(root, 'main.ts'), 'export const version = 1');
    // Sparse files: 300 MiB each, past the 256 MiB source and artifact budgets
    // that used to reject begin-build and build-complete outright.
    await writeFile(path.join(root, 'vendor.bin'), '');
    await truncate(path.join(root, 'vendor.bin'), 300 * 1024 * 1024);
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    await writeFile(path.join(root, 'preview-dist/index.html'), '<!doctype html><button>Compiled</button>');
    await writeFile(path.join(root, 'preview-dist/model.bin'), '');
    await truncate(path.join(root, 'preview-dist/model.bin'), 300 * 1024 * 1024);

    const build = await beginCompiledArtifact(root, 'conversation', { file: 'preview-dist/index.html', sourceFile: 'index.html' });
    expect((await completeCompiledArtifact(root, 'conversation', build.id, 'preview-dist/index.html', 'index.html')).status).toBe('ready');
    expect((await readCompiledArtifactStatus(root, 'conversation')).build?.status).toBe('ready');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('tracks source edits through file metadata instead of file contents', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-fingerprint-'));
  const past = 1_700_000_000_000, edited = past + 5_000;
  const main = path.join(root, 'main.ts');
  try {
    await writeFile(path.join(root, 'index.html'), '<script type="module" src="/main.ts"></script>');
    await utimes(path.join(root, 'index.html'), new Date(past), new Date(past));
    await writeFile(main, 'export const version = 1');
    await utimes(main, new Date(past), new Date(past));
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    await writeFile(path.join(root, 'preview-dist/index.html'), '<!doctype html><button>Compiled</button>');
    const input = { file: 'preview-dist/index.html', sourceFile: 'index.html' };
    const build = await beginCompiledArtifact(root, 'conversation', input);
    expect((await completeCompiledArtifact(root, 'conversation', build.id, input.file, input.sourceFile)).status).toBe('ready');

    // A same-size rewrite that still predates the build only shows up in the
    // metadata fingerprint, so the timestamp comparison alone would miss it.
    await writeFile(main, 'export const version = 2');
    await utimes(main, new Date(edited), new Date(edited));
    expect((await readCompiledArtifact(root, 'conversation'))?.status).toBe('stale');

    const retry = await beginCompiledArtifact(root, 'conversation', input);
    expect((await completeCompiledArtifact(root, 'conversation', retry.id, input.file, input.sourceFile)).status).toBe('ready');
    // Size and mtime unchanged: content-only rewrites stay invisible, as they do to Git's index.
    await writeFile(main, 'export const version = 3');
    await utimes(main, new Date(edited), new Date(edited));
    expect((await readCompiledArtifact(root, 'conversation'))?.status).toBe('ready');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps a registration valid when compilation only moves input timestamps', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-touch-'));
  const main = path.join(root, 'main.ts');
  try {
    await writeFile(path.join(root, 'index.html'), '<script type="module" src="/main.ts"></script>');
    await writeFile(main, 'export const version = 1');
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    await writeFile(path.join(root, 'preview-dist/index.html'), '<!doctype html><button>Compiled</button>');
    const input = { file: 'preview-dist/index.html', sourceFile: 'index.html' };
    const build = await beginCompiledArtifact(root, 'conversation', input);

    // A compiler rewrites an input with identical bytes: only its timestamp moves.
    const touchedAt = Date.now() + 5_000;
    await writeFile(main, 'export const version = 1');
    await utimes(main, new Date(touchedAt), new Date(touchedAt));
    expect((await completeCompiledArtifact(root, 'conversation', build.id, input.file, input.sourceFile)).status).toBe('ready');

    // Touching a registered input later must not make the artifact stale either.
    await utimes(main, new Date(touchedAt + 5_000), new Date(touchedAt + 5_000));
    expect((await readCompiledArtifact(root, 'conversation'))?.status).toBe('ready');

    // A real edit is still a real change.
    await writeFile(main, 'export const version = 2');
    expect((await readCompiledArtifact(root, 'conversation'))?.status).toBe('stale');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('names the input paths that changed during compilation', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-changed-'));
  try {
    await writeFile(path.join(root, 'index.html'), '<script type="module" src="/main.ts"></script>');
    await writeFile(path.join(root, 'main.ts'), 'export const version = 1');
    await writeFile(path.join(root, 'styles.css'), 'body { margin: 0 }');
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    await writeFile(path.join(root, 'preview-dist/index.html'), '<!doctype html><button>Compiled</button>');
    const input = { file: 'preview-dist/index.html', sourceFile: 'index.html' };
    const build = await beginCompiledArtifact(root, 'conversation', input);

    await writeFile(path.join(root, 'main.ts'), 'export const version = 2');
    await writeFile(path.join(root, 'generated.json'), '{}');
    await rm(path.join(root, 'styles.css'));
    const failure = await completeCompiledArtifact(root, 'conversation', build.id, input.file, input.sourceFile)
      .then(() => null, (error: unknown) => error);

    expect(failure).toBeInstanceOf(CompiledArtifactInputsChangedError);
    const changed = failure as CompiledArtifactInputsChangedError;
    expect(changed.message).toContain('inputs changed');
    expect(changed.message).toContain('main.ts');
    expect(changed.details).toEqual({
      changed: ['main.ts'], added: ['generated.json'], removed: ['styles.css'], total: 3, truncated: false,
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('falls back to the metadata comparison when no captured inventory is available', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-legacy-inputs-'));
  try {
    await writeFile(path.join(root, 'index.html'), '<script type="module" src="/main.ts"></script>');
    await writeFile(path.join(root, 'main.ts'), 'export const version = 1');
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    await writeFile(path.join(root, 'preview-dist/index.html'), '<!doctype html><button>Compiled</button>');
    const input = { file: 'preview-dist/index.html', sourceFile: 'index.html' };
    const build = await beginCompiledArtifact(root, 'conversation', input);
    await rm(path.join(root, '.od-compiled-artifacts.json.inputs.json'));

    // This is the historical rule: a timestamp alone invalidates the registration.
    const touchedAt = Date.now() + 5_000;
    await utimes(path.join(root, 'main.ts'), new Date(touchedAt), new Date(touchedAt));
    await expect(completeCompiledArtifact(root, 'conversation', build.id, input.file, input.sourceFile))
      .rejects.toThrow('inputs changed');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('accepts declared volatile paths only when the source repository does not track them', async () => {
  const parent = await mkdtemp(path.join(tmpdir(), 'compiled-volatile-'));
  const runner = path.join(parent, 'runner'), root = path.join(parent, 'task');
  try {
    await execFileAsync('git', ['init', '--initial-branch=main', runner]);
    await execFileAsync('git', ['-C', runner, 'config', 'user.email', 'test@example.com']);
    await execFileAsync('git', ['-C', runner, 'config', 'user.name', 'Test']);
    await writeFile(path.join(runner, 'index.html'), '<script type="module" src="/main.ts"></script>');
    await writeFile(path.join(runner, 'main.ts'), 'export const version = 1');
    await execFileAsync('git', ['-C', runner, 'add', 'index.html']);
    await execFileAsync('git', ['-C', runner, 'add', 'main.ts']);
    await execFileAsync('git', ['-C', runner, 'commit', '-m', 'base']);
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    await writeFile(path.join(root, 'preview-dist/index.html'), '<!doctype html><button>Compiled</button>');
    const input = { file: 'preview-dist/index.html', sourceFile: 'index.html' };

    await expect(beginCompiledArtifact(root, 'conversation', { ...input, volatile: ['main.ts'] }, runner))
      .rejects.toThrow('untracked');
    await expect(beginCompiledArtifact(root, 'conversation', { ...input, volatile: ['../escape'] }, runner))
      .rejects.toThrow('inside the source root');
    await expect(beginCompiledArtifact(root, 'conversation', { ...input, volatile: ['index.html'] }, runner))
      .rejects.toThrow('must not cover the source entry');

    const build = await beginCompiledArtifact(root, 'conversation', {
      ...input, volatile: ['export.config.json', 'tmp-export'],
    }, runner);
    // The compiler writes files it declared as volatile: registration must still pass.
    await writeFile(path.join(runner, 'export.config.json'), '{"out":"preview-dist"}');
    await mkdir(path.join(runner, 'tmp-export'), { recursive: true });
    await writeFile(path.join(runner, 'tmp-export/stamp'), 'x');
    expect((await completeCompiledArtifact(
      root, 'conversation', build.id, input.file, input.sourceFile, undefined, runner,
    )).status).toBe('ready');
    expect((await readCompiledArtifactStatus(root, 'conversation', runner)).build?.status).toBe('ready');
  } finally { await rm(parent, { recursive: true, force: true }); }
});

it('refuses volatile paths outside a Git source root', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'compiled-volatile-plain-'));
  try {
    await writeFile(path.join(root, 'index.html'), '<main>entry</main>');
    await expect(beginCompiledArtifact(root, 'conversation', {
      file: 'preview-dist/index.html', sourceFile: 'index.html', volatile: ['generated.json'],
    })).rejects.toThrow('Git source root');
  } finally { await rm(root, { recursive: true, force: true }); }
});
