import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { captureApplicationBuildSources, prepareApplicationBuild, verifyApplicationBuildBytes } from '../../src/artifacts/application-build.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function fixture() {
  const taskRoot = await mkdtemp(path.join(tmpdir(), 'od-build-')); roots.push(taskRoot);
  const app = path.join(taskRoot, 'app'); await mkdir(path.join(app, 'src'), { recursive: true });
  await writeFile(path.join(app, 'package.json'), '{"devDependencies":{"vite":"6.1.0"}}');
  await writeFile(path.join(app, 'index.html'), '<script type="module" src="/src/main.js"></script>');
  await writeFile(path.join(app, 'src/main.js'), 'version one');
  const build = vi.fn(async ({ outDir, signal }: { outDir: string; signal: AbortSignal }) => {
    signal.throwIfAborted(); await mkdir(outDir, { recursive: true });
    await writeFile(path.join(outDir, 'index.html'), await readFile(path.join(app, 'src/main.js')));
  });
  return { taskRoot, app, build, input: { taskRoot, appRoot: 'app', entry: 'index.html', dependencies: [], build } };
}

it('reuses valid input, rebuilds changed source, and keeps an older preview immutable', async () => {
  const f = await fixture(); const first = await prepareApplicationBuild(f.input);
  const again = await prepareApplicationBuild(f.input);
  expect(again.root).toBe(first.root); expect(f.build).toHaveBeenCalledTimes(1);
  await writeFile(path.join(f.app, 'src/main.js'), 'version two');
  const next = await prepareApplicationBuild(f.input);
  expect(next.root).not.toBe(first.root); expect(next.html).toBe('version two');
  expect(await readFile(path.join(f.taskRoot, first.entry), 'utf8')).toBe('version one');
  expect(f.build).toHaveBeenCalledTimes(2);
});

it('never runs application code for a read-only viewer, but can reuse an already verified build', async () => {
  const f = await fixture();
  await expect(prepareApplicationBuild({ ...f.input, allowCompile: false })).rejects.toMatchObject({ code: 'PREVIEW_BUILD_REQUIRED' });
  expect(f.build).not.toHaveBeenCalled();
  const built = await prepareApplicationBuild(f.input);
  expect((await prepareApplicationBuild({ ...f.input, allowCompile: false })).root).toBe(built.root);
  expect(f.build).toHaveBeenCalledTimes(1);
});

it('freezes matching source for delivery and refuses a later source with an older build', async () => {
  const f = await fixture(), build = await prepareApplicationBuild(f.input);
  const captured = await captureApplicationBuildSources(f.input, build.root);
  expect(captured.get('app/src/main.js')?.toString()).toBe('version one');
  await writeFile(path.join(f.app, 'src/main.js'), 'later source');
  await expect(captureApplicationBuildSources(f.input, build.root)).rejects.toMatchObject({ code: 'PREVIEW_SOURCE_CHANGED' });
  expect(captured.get('app/src/main.js')?.toString()).toBe('version one');
});

it('rechecks the served bytes rather than trusting a copied build marker', async () => {
  const f = await fixture(), build = await prepareApplicationBuild(f.input);
  await expect(verifyApplicationBuildBytes(f.taskRoot, build.entry, Buffer.from('version one'))).resolves.toBeUndefined();
  await expect(verifyApplicationBuildBytes(f.taskRoot, build.entry, Buffer.from('changed externally'))).rejects.toMatchObject({ code: 'DEPENDENCY_CHANGED' });
  await expect(verifyApplicationBuildBytes(f.taskRoot, 'app/.od-preview/pending-test/index.html', Buffer.from('partial'))).rejects.toMatchObject({ code: 'PREVIEW_BUILD_UNSAFE' });
});

it('coalesces concurrent viewers, and closing one viewer does not cancel another', async () => {
  const f = await fixture(); let started!: () => void, finish!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  const release = new Promise<void>(resolve => { finish = resolve; });
  const original = f.build.getMockImplementation()!;
  f.build.mockImplementation(async input => { started(); await release; return original(input); });
  const controller = new AbortController();
  const one = prepareApplicationBuild({ ...f.input, signal: controller.signal });
  const cancelled = expect(one).rejects.toMatchObject({ name: 'AbortError' });
  const two = prepareApplicationBuild(f.input); await running;
  controller.abort(); finish(); await cancelled;
  expect((await two).html).toBe('version one'); expect(f.build).toHaveBeenCalledTimes(1);
});

it('does not publish a build if source changes while the compiler is running', async () => {
  const f = await fixture(); const original = f.build.getMockImplementation()!;
  f.build.mockImplementationOnce(async input => { await original(input); await writeFile(path.join(f.app, 'src/main.js'), 'latest source'); });
  const result = await prepareApplicationBuild(f.input);
  expect(result.html).toBe('latest source'); expect(f.build).toHaveBeenCalledTimes(2);
});

it('preserves source on compiler failure, rejects corrupted output, and retries only invalid work', async () => {
  const f = await fixture(); f.build.mockRejectedValueOnce(new Error('compiler failed'));
  await expect(prepareApplicationBuild(f.input)).rejects.toThrow('compiler failed');
  expect(await readFile(path.join(f.app, 'src/main.js'), 'utf8')).toBe('version one');
  const built = await prepareApplicationBuild(f.input);
  await writeFile(path.join(f.taskRoot, built.entry), 'corrupted');
  const repaired = await prepareApplicationBuild(f.input);
  expect(repaired.html).toBe('version one'); expect(f.build).toHaveBeenCalledTimes(3);
  expect((await readdir(path.join(f.app, '.od-preview'))).some(name => name.startsWith('pending-'))).toBe(false);
});

it('cancels preparation when its last viewer closes and releases partial output', async () => {
  const f = await fixture(); let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  f.build.mockImplementation(async ({ outDir, signal }) => {
    await mkdir(outDir, { recursive: true }); started();
    await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  const controller = new AbortController();
  const work = prepareApplicationBuild({ ...f.input, signal: controller.signal });
  const cancelled = expect(work).rejects.toMatchObject({ name: 'AbortError' });
  await ready; controller.abort(); await cancelled;
  await vi.waitFor(async () => expect(await readdir(path.join(f.app, '.od-preview'))).toEqual([]));
});
