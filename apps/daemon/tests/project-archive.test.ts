import { mkdtempSync, rmSync } from 'node:fs';
import { cp, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TASK_RUNTIME_ARCHIVE_PATH, workspaceOverviewPreparedHtmlPath } from '@open-design/contracts';
import { bindTaskDependency } from '../src/artifacts/task-dependencies.js';

import {
  buildProjectArchive,
  createBatchArchiveStream,
  createProjectArchiveStream,
  copyPreparedApplicationBuilds,
  prepareProjectPublicationFiles,
} from '../src/projects.js';

async function collectStream(stream: NodeJS.ReadableStream): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    stream.once('error', reject);
    stream.once('end', () => resolve(Buffer.concat(chunks)));
  });
}

vi.mock('../src/artifacts/application-build.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/artifacts/application-build.js')>();
  const { cp } = await import('node:fs/promises');
  const { TaskDependencyError } = await import('../src/artifacts/task-dependencies.js');
  return { ...actual, prepareApplicationBuild: (input: Parameters<typeof actual.prepareApplicationBuild>[0]) =>
    actual.prepareApplicationBuild({ ...input, build: async ({ cwd, outDir }) => {
      try { await cp(path.join(cwd, 'dist'), outDir, { recursive: true }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new TaskDependencyError('PREVIEW_BUILD_REQUIRED', 'Fixture compiler has no output'); throw error; }
    } }) };
});

describe('buildProjectArchive', () => {
  let projectsRoot = '';
  const projectId = 'proj-archive-test';

  beforeEach(async () => {
    projectsRoot = mkdtempSync(path.join(tmpdir(), 'od-archive-'));
    const dir = path.join(projectsRoot, projectId);
    await mkdir(path.join(dir, 'ui-design', 'src'), { recursive: true });
    await mkdir(path.join(dir, 'ui-design', 'frames'), { recursive: true });
    await writeFile(path.join(dir, 'ui-design', 'index.html'), '<!doctype html>hi');
    await writeFile(path.join(dir, 'ui-design', 'src', 'app.css'), 'body{}');
    await writeFile(path.join(dir, 'ui-design', 'frames', 'phone.html'), '<frame/>');
    await writeFile(path.join(dir, 'ui-design', 'index.html.artifact.json'), '{}');
    await writeFile(path.join(dir, 'ui-design', '.hidden'), 'secret');
    await writeFile(path.join(dir, 'README.md'), '# top-level readme');
  });

  afterEach(() => {
    if (projectsRoot) rmSync(projectsRoot, { recursive: true, force: true });
  });

  it('includes existing Vite output in ordinary archives and records the runtime for prepared builds', async () => {
    const dir = path.join(projectsRoot, projectId);
    const apps = ['vue-app', 'react-app'];
    const sourceHtml = '<script type="module" src="/src/main.js"></script>';
    const builtHtml = '<script type="module" src="./assets/app.js"></script>';
    for (const app of apps) {
      await mkdir(path.join(dir, app, 'dist', 'assets'), { recursive: true });
      await writeFile(path.join(dir, app, 'index.html'), sourceHtml);
      await writeFile(path.join(dir, app, 'package.json'), '{"devDependencies":{"vite":"6.1.0"}}');
      await writeFile(path.join(dir, app, 'dist', 'index.html'), builtHtml);
      await writeFile(path.join(dir, app, 'dist', 'assets', 'app.js'), `window.app=${JSON.stringify(app)}`);
      await mkdir(path.join(dir, app, 'dist', 'assets', 'build'), { recursive: true });
      await writeFile(path.join(dir, app, 'dist', 'assets', 'build', 'theme.css'), 'body{}');
    }
    const ordinaryZip = await JSZip.loadAsync((await buildProjectArchive(projectsRoot, projectId, '')).buffer);
    expect(ordinaryZip.file(TASK_RUNTIME_ARCHIVE_PATH)).toBeNull();
    for (const app of apps) {
      expect(await ordinaryZip.file(`${app}/index.html`)?.async('string')).toBe(sourceHtml);
      expect(await ordinaryZip.file(`${app}/dist/index.html`)?.async('string')).toBe(builtHtml);
    }
    const zip = await JSZip.loadAsync((await buildProjectArchive(projectsRoot, projectId, '', { applicationPreviewVersion: 1 })).buffer);
    const runtimeManifest = await zip.file(TASK_RUNTIME_ARCHIVE_PATH)?.async('string');
    expect(JSON.parse(runtimeManifest ?? 'null')).toMatchObject({ applicationPreviewVersion: 1 });
    for (const app of apps) {
      expect(await zip.file(`${app}/dist/assets/app.js`)?.async('string')).toBe(`window.app=${JSON.stringify(app)}`);
      expect(zip.file(`${app}/dist/index.html`)).not.toBeNull();
      expect(zip.file(`${app}/dist/assets/build/theme.css`)).not.toBeNull();
    }
    const metadata = { applicationPreviewVersion: 1 };
    await writeFile(path.join(dir, 'vue-app', 'dist', 'assets', 'app.js'), 'stale build');
    await writeFile(path.join(dir, 'vue-app', 'dist', 'assets', 'stale.js'), 'stale asset');
    const archive = await buildProjectArchive(projectsRoot, projectId, 'vue-app', metadata);
    const folderZip = await JSZip.loadAsync(archive.buffer);
    expect(await folderZip.file('vue-app/dist/assets/app.js')?.async('string')).toBe('window.app="vue-app"');
    expect(folderZip.file('vue-app/dist/assets/stale.js')).toBeNull();

    const target = path.join(projectsRoot, 'copy');
    await cp(path.join(dir, 'vue-app', 'dist'), path.join(target, 'vue-app', 'dist'), { recursive: true });
    await copyPreparedApplicationBuilds(dir, target, apps.map(app => ({ name: `${app}/index.html` })), metadata);
    const copied = await JSZip.loadAsync((await buildProjectArchive(projectsRoot, 'copy', 'vue-app/dist')).buffer);
    expect(await copied.file('assets/app.js')?.async('string')).toBe('window.app="vue-app"');
    expect(copied.file('assets/stale.js')).toBeNull();

    const publication = await prepareProjectPublicationFiles(projectsRoot, projectId, metadata, path.join(projectsRoot, 'publications'));
    expect(publication).not.toBeNull();
    const publishedAssets = path.join(publication!.dir, 'vue-app', 'dist', 'assets');
    expect(await readFile(path.join(publishedAssets, 'app.js'), 'utf8')).toBe('window.app="vue-app"');
    await expect(readFile(path.join(publishedAssets, 'stale.js'))).rejects.toMatchObject({ code: 'ENOENT' });
  });


  it('omits source module HTML from publication files while keeping static-failing and compiled deliverables', async () => {
    const dir = path.join(projectsRoot, projectId);
    await mkdir(path.join(dir, 'vue-app', 'dist'), { recursive: true });
    await writeFile(path.join(dir, 'vue-app', 'package.json'), '{"devDependencies":{"vite":"6.1.0"}}');
    await writeFile(
      path.join(dir, 'vue-app', 'index.html'),
      '<script type="module" src="/src/main.js"></script>',
    );
    await writeFile(
      path.join(dir, 'vue-app', 'dist', 'index.html'),
      '<script type="module" src="./assets/app.js"></script>',
    );
    await writeFile(path.join(dir, 'unresolvable.html'), '<img src="/app.png">');
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await writeFile(path.join(dir, 'src', 'secret.html'), '<h1>source</h1>');

    const publication = await prepareProjectPublicationFiles(
      projectsRoot,
      projectId,
      { applicationPreviewVersion: 1 },
      path.join(projectsRoot, 'publications'),
    );
    expect(publication).not.toBeNull();
    await expect(
      readFile(path.join(publication!.dir, 'ui-design', 'index.html'), 'utf8'),
    ).resolves.toContain('hi');
    await expect(
      readFile(path.join(publication!.dir, 'vue-app', 'dist', 'index.html'), 'utf8'),
    ).resolves.toContain('assets/app.js');
    await expect(
      readFile(path.join(publication!.dir, 'unresolvable.html'), 'utf8'),
    ).resolves.toContain('/app.png');
    await expect(
      readFile(path.join(publication!.dir, 'src', 'secret.html'), 'utf8'),
    ).resolves.toContain('source');
    await expect(
      readFile(path.join(publication!.dir, 'vue-app', 'index.html'), 'utf8'),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('builds a UEDRO html-review ZIP with a root entry and matching assets, not project notes', async () => {
    const { stream } = await createProjectArchiveStream(
      projectsRoot, projectId, '', undefined, { format: 'html-review', entryFile: 'ui-design/index.html' },
    );
    const zip = await JSZip.loadAsync(await collectStream(stream));
    const names = Object.values(zip.files).filter((file) => !file.dir).map((file) => file.name);
    expect(names).toContain('index.html');
    expect(names).toContain('ui-design/index.html');
    expect(names).toContain('ui-design/src/app.css');
    expect(names).toContain('ui-design/frames/phone.html');
    expect(names).not.toContain('README.md');
    expect(names).not.toContain('DESIGN-HANDOFF.md');
    expect(await zip.file('index.html')?.async('string')).toContain('ui-design/index.html');
  });

  it('keeps the real root index.html unchanged in a UEDRO html-review ZIP', async () => {
    const dir = path.join(projectsRoot, projectId);
    await writeFile(path.join(dir, 'index.html'), '<!doctype html><title>Root Website</title>');
    const { stream } = await createProjectArchiveStream(
      projectsRoot, projectId, '', undefined, { format: 'html-review' },
    );
    const zip = await JSZip.loadAsync(await collectStream(stream));
    expect(await zip.file('index.html')?.async('string')).toContain('Root Website');
  });

  it('exports interaction source pages with their bound runtime, ready for the player to wrap', async () => {
    const dir = path.join(projectsRoot, projectId);
    const runtime = '.od-resources/hui';
    await mkdir(path.join(dir, runtime), { recursive: true });
    await writeFile(path.join(dir, runtime, 'vue.js'), 'window.Vue = {};');
    await writeFile(path.join(dir, 'ui-design', 'index.html'), `<script src="../${runtime}/vue.js"></script>`);
    const binding = await bindTaskDependency(dir, runtime, ['vue.js']);

    const { stream } = await createProjectArchiveStream(projectsRoot, projectId, '',
      { runtimeDependencies: [binding] }, { format: 'interaction-review', entryFile: 'ui-design/index.html' });
    const zip = await JSZip.loadAsync(await collectStream(stream));

    expect(await zip.file(`${runtime}/vue.js`)?.async('string')).toBe('window.Vue = {};');
    expect(await zip.file('ui-design/index.html')?.async('string')).toContain(`../${runtime}/vue.js`);
    expect(zip.file('index.html')).toBeNull();
    expect(zip.file(TASK_RUNTIME_ARCHIVE_PATH)).toBeNull();
  });

  it('omits an HTML page removed from the task when generating the next manuscript', async () => {
    const root = path.join(projectsRoot, projectId);
    await writeFile(path.join(root, 'index.html'), '<p>Home</p>');
    const removed = path.join(root, 'ui-design', 'frames', 'phone.html');
    const first = await createProjectArchiveStream(projectsRoot, projectId, '', undefined, { format: 'html-review' });
    expect((await JSZip.loadAsync(await collectStream(first.stream))).file('ui-design/frames/phone.html')).not.toBeNull();
    await unlink(removed);

    const revised = await createProjectArchiveStream(projectsRoot, projectId, '', undefined, { format: 'html-review' });
    const zip = await JSZip.loadAsync(await collectStream(revised.stream));
    expect(zip.file('ui-design/frames/phone.html')).toBeNull();
    expect(zip.file('index.html')).not.toBeNull();
  });

  it('rejects missing or invalid HTML review entry files', async () => {
    await expect(createProjectArchiveStream(
      projectsRoot, projectId, '', undefined, { format: 'html-review', entryFile: '../secret.html' },
    )).rejects.toThrow();
    await expect(createProjectArchiveStream(
      projectsRoot, projectId, '', undefined, { format: 'html-review', entryFile: 'README.md' },
    )).rejects.toThrow();
  });

  it('refuses HTML review archives without HTML pages', async () => {
    const emptyProjectId = 'project-only-notes';
    const dir = path.join(projectsRoot, emptyProjectId);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'README.md'), '# Not an HTML page');
    await expect(createProjectArchiveStream(
      projectsRoot, emptyProjectId, '', undefined, { format: 'html-review' },
    )).rejects.toThrow(/没有 HTML 页面/);
  });

  it('zips the requested subdirectory tree', async () => {
    const { buffer, baseName } = await buildProjectArchive(projectsRoot, projectId, 'ui-design');
    expect(baseName).toBe('ui-design');
    const zip = await JSZip.loadAsync(buffer);
    const fileEntries = Object.values(zip.files)
      .filter((entry) => !entry.dir)
      .map((entry) => entry.name)
      .sort();
    expect(fileEntries).toEqual(['DESIGN-HANDOFF.md', 'DESIGN-MANIFEST.json', 'frames/phone.html', 'index.html', 'src/app.css']);
  });

  it('exposes a consumable stream with the same archive contents', async () => {
    const { stream, baseName } = await createProjectArchiveStream(
      projectsRoot,
      projectId,
      'ui-design',
    );
    expect(baseName).toBe('ui-design');
    const zip = await JSZip.loadAsync(await collectStream(stream));
    const fileEntries = Object.values(zip.files)
      .filter((entry) => !entry.dir)
      .map((entry) => entry.name)
      .sort();
    expect(fileEntries).toEqual([
      'DESIGN-HANDOFF.md',
      'DESIGN-MANIFEST.json',
      'frames/phone.html',
      'index.html',
      'src/app.css',
    ]);
  });

  it('streams a validated batch without changing its entry names', async () => {
    const { stream } = await createBatchArchiveStream(
      projectsRoot,
      projectId,
      ['ui-design/index.html', 'ui-design/src/app.css'],
    );
    const zip = await JSZip.loadAsync(await collectStream(stream));
    expect(
      Object.values(zip.files)
        .filter((entry) => !entry.dir)
        .map((entry) => entry.name)
        .sort(),
    ).toEqual(['ui-design/index.html', 'ui-design/src/app.css']);
  });

  it('rejects an invalid batch before returning a download stream', async () => {
    await expect(
      createBatchArchiveStream(
        projectsRoot,
        projectId,
        ['ui-design/index.html', 'missing.html'],
      ),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('zips the whole project when no root is given', async () => {
    const { buffer, baseName } = await buildProjectArchive(projectsRoot, projectId, '');
    expect(baseName).toBe('');
    const zip = await JSZip.loadAsync(buffer);
    const fileEntries = Object.values(zip.files)
      .filter((entry) => !entry.dir)
      .map((entry) => entry.name);
    expect(fileEntries).toContain('DESIGN-HANDOFF.md');
    expect(fileEntries).toContain('DESIGN-MANIFEST.json');
    expect(fileEntries).toContain('README.md');
    expect(fileEntries).toContain('ui-design/index.html');
    expect(fileEntries).toContain('ui-design/src/app.css');
    // dotfiles and .artifact.json sidecars are filtered, matching listFiles
    expect(fileEntries.find((n) => n.includes('.hidden'))).toBeUndefined();
    expect(fileEntries.find((n) => n.endsWith('.artifact.json'))).toBeUndefined();
  });

  it('omits source/check module HTML, but keeps static-failing and output pages, when a community archive omits module pages', async () => {
    const dir = path.join(projectsRoot, projectId);
    await writeFile(path.join(dir, 'broken.html'), '<script type="module" src="/app.js"></script>');
    await writeFile(path.join(dir, 'unresolvable.html'), '<img src="/app.png">');
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await writeFile(path.join(dir, 'src', 'secret.html'), '<h1>source</h1>');
    await mkdir(path.join(dir, 'preview-dist'), { recursive: true });
    await writeFile(path.join(dir, 'preview-dist', 'index.html'), '<script src="/assets/app.js"></script>');
    await writeFile(path.join(dir, 'preview-dist', 'module.html'), '<script type="module" src="./app.js"></script>');

    const ordinary = await JSZip.loadAsync((await buildProjectArchive(projectsRoot, projectId, '')).buffer);
    expect(await ordinary.file('broken.html')?.async('string')).toContain('module');
    expect(await ordinary.file('unresolvable.html')?.async('string')).toContain('/app.png');
    expect(ordinary.file('src/secret.html')).not.toBeNull();

    const shareSafe = await JSZip.loadAsync(
      await collectStream((await createProjectArchiveStream(projectsRoot, projectId, '', undefined, {
        omitModuleHtml: true,
      })).stream),
    );
    expect(await shareSafe.file('broken.html')?.async('string')).toBeUndefined();
    expect(await shareSafe.file('unresolvable.html')?.async('string')).toContain('/app.png');
    expect(await shareSafe.file('src/secret.html')?.async('string')).toContain('source');
    expect(await shareSafe.file('preview-dist/index.html')?.async('string')).toContain('/assets/app.js');
    expect(await shareSafe.file('preview-dist/module.html')?.async('string')).toContain('module');
    expect(await shareSafe.file('ui-design/index.html')?.async('string')).toContain('hi');
  });

  it('blocks runnable export and sharing when a recognized application has no build, while retaining source files', async () => {
    const dir = path.join(projectsRoot, projectId, 'unbuilt');
    await mkdir(dir);
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ devDependencies: { vite: '1' } }));
    const source = '<script type="module" src="/src/main.js"></script>';
    await writeFile(path.join(dir, 'index.html'), source);
    const metadata = { applicationPreviewVersion: 1 };
    await expect(createProjectArchiveStream(projectsRoot, projectId, '', metadata)).rejects.toMatchObject({ code: 'PREVIEW_BUILD_REQUIRED' });
    await expect(prepareProjectPublicationFiles(projectsRoot, projectId, metadata, path.join(projectsRoot, 'publications'))).rejects.toMatchObject({ code: 'PREVIEW_BUILD_REQUIRED' });
    expect(await readFile(path.join(dir, 'index.html'), 'utf8')).toBe(source);
    const selected = await createBatchArchiveStream(projectsRoot, projectId, ['unbuilt/index.html', 'unbuilt/package.json'], metadata);
    const sourceZip = await JSZip.loadAsync(await collectStream(selected.stream));
    expect(await sourceZip.file('unbuilt/index.html')?.async('string')).toBe(source);
    expect(sourceZip.file('unbuilt/package.json')).not.toBeNull();
  });

  it.each(['HTML', 'JavaScript', 'CSS'])('publishes a standalone overview preview for a runtime dependency reached through %s', async (entryType) => {
    const dir = path.join(projectsRoot, projectId);
    const runtime = '.od-resources/fixture';
    await mkdir(path.join(dir, runtime), { recursive: true });
    await writeFile(path.join(dir, runtime, 'app.js'), 'export const label = "fixture runtime";');
    await writeFile(path.join(dir, runtime, 'theme.css'), 'body { color: rebeccapurple; }');
    await writeFile(path.join(dir, 'entry.js'), 'import { label } from "./helper.js"; document.body.textContent = label;');
    await writeFile(path.join(dir, 'helper.js'), `export { label } from "./${runtime}/app.js";`);
    await writeFile(path.join(dir, 'entry.css'), '@import "./helper.css";');
    await writeFile(path.join(dir, 'helper.css'), `@import "./${runtime}/theme.css";`);
    const source = entryType === 'HTML' ? `<script type="module" src="./${runtime}/app.js"></script>`
      : entryType === 'JavaScript' ? '<script type="module" src="./entry.js"></script>'
        : '<link rel="stylesheet" href="./entry.css">';
    await writeFile(path.join(dir, 'index.html'), source);
    const unrelated = `<!-- ${runtime}/app.js --> <p>Unrelated page</p>`;
    await writeFile(path.join(dir, 'unrelated.html'), unrelated);
    const binding = await bindTaskDependency(dir, runtime, ['app.js', 'theme.css']);
    const metadata = { runtimeDependencies: [{ ...binding, source: {
      provider: 'static-web', baseUrl: 'https://fixture.invalid/', revision: binding.digest, manifest: binding.files,
    } }] };
    const publication = await prepareProjectPublicationFiles(projectsRoot, projectId, metadata, path.join(projectsRoot, 'publications'), {
      dependencyAccess: { identity: () => 'fixture', authorize: async () => true },
    });
    if (!publication) throw new Error('Expected a prepared preview publication');
    try {
      expect(await readFile(path.join(publication.dir, 'index.html'), 'utf8')).toBe(source);
      const prepared = await readFile(path.join(publication.dir, workspaceOverviewPreparedHtmlPath('index.html')), 'utf8');
      expect(prepared).toContain(entryType === 'CSS' ? 'rebeccapurple' : 'data:text/javascript');
      expect(prepared).not.toContain(`src="./${runtime}/app.js"`);
      await expect(readFile(path.join(publication.dir, runtime, 'app.js'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(path.join(publication.dir, 'unrelated.html'), 'utf8')).toBe(unrelated);
      await expect(readFile(path.join(publication.dir, workspaceOverviewPreparedHtmlPath('unrelated.html')))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await publication.dispose();
    }
  });

  it('rejects path traversal in root', async () => {
    await expect(buildProjectArchive(projectsRoot, projectId, '../foo')).rejects.toThrow();
  });

  it('throws when the root directory has no archivable files', async () => {
    const dir = path.join(projectsRoot, projectId, 'empty');
    await mkdir(dir, { recursive: true });
    await expect(buildProjectArchive(projectsRoot, projectId, 'empty')).rejects.toThrow(/empty/);
  });

  it('throws ENOENT with "does not exist" when the archive root is missing', async () => {
    // Distinct from the "empty directory" case so callers — and on-call
    // engineers reading logs — can tell a deleted project from a project
    // that simply has no archivable files.
    await expect(buildProjectArchive(projectsRoot, projectId, 'no-such-dir')).rejects.toMatchObject(
      { code: 'ENOENT', message: expect.stringMatching(/does not exist/) },
    );
  });

  it('preserves non-ASCII characters in baseName', async () => {
    // Mirrors the server's Content-Disposition encoding: the daemon hands
    // baseName straight into RFC 5987 filename* via encodeURIComponent, so
    // multi-byte UTF-8 characters must survive untouched here.
    const dirName = 'café-design';
    const dir = path.join(projectsRoot, projectId, dirName);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'index.html'), '<!doctype html>hi');
    const { baseName, buffer } = await buildProjectArchive(projectsRoot, projectId, dirName);
    expect(baseName).toBe(dirName);
    const zip = await JSZip.loadAsync(buffer);
    expect(Object.keys(zip.files)).toContain('index.html');
  });

  it('adds an AI-coding handoff guide to project archives', async () => {
    const { buffer } = await buildProjectArchive(projectsRoot, projectId, 'ui-design');
    const zip = await JSZip.loadAsync(buffer);
    const handoff = await zip.file('DESIGN-HANDOFF.md')?.async('string');
    expect(handoff).toContain('implementation handoff');
    expect(handoff).toContain('Mobile compact: 360×800');
    expect(handoff).toContain('Tablet portrait: 820×1180');
    expect(handoff).toContain('Wide desktop: 1920×1080');
    expect(handoff).toContain('Design fidelity contract');
    expect(handoff).toContain('CJX-ready UX contract');
    expect(handoff).toContain('DESIGN-MANIFEST.json');
    expect(handoff).toContain('in-app modules/components');
    expect(handoff).toContain('OS widgets are home-screen/lock-screen/quick-access surfaces');
    expect(handoff).toContain('Color and brand contract');
    expect(handoff).toContain('Do not introduce warm beige / cream / peach / pink / orange-brown background washes');
    expect(handoff).toContain('Build product screens and domain-specific in-app modules');
  });

  it('adds a machine-readable design manifest to project archives', async () => {
    const { buffer } = await buildProjectArchive(projectsRoot, projectId, 'ui-design');
    const zip = await JSZip.loadAsync(buffer);
    const manifestRaw = await zip.file('DESIGN-MANIFEST.json')?.async('string');
    const manifest = JSON.parse(manifestRaw || '{}');
    expect(manifest.schema).toBe('open-design.design-manifest.v1');
    expect(manifest.entryFile).toBe('index.html');
    expect(manifest.sourceFiles.css).toEqual(['src/app.css']);
    expect(manifest.sourceFiles.html).toEqual(['frames/phone.html', 'index.html']);
    expect(manifest.screens.map((screen: { file: string }) => screen.file)).toEqual(['index.html']);
    expect(manifest.appModules.join(' ')).toContain('domain-specific in-app modules');
    expect(manifest.osWidgets.join(' ')).toContain('home-screen');
    expect(manifest.responsiveViewports).toContainEqual({
      name: 'tablet-portrait',
      width: 820,
      height: 1180,
      category: 'tablet',
      mustAvoidHorizontalScroll: true,
    });
  });

  it('does not classify plain home.html as a landing page in daemon archive manifests', async () => {
    const dir = path.join(projectsRoot, projectId, 'product-app');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'home.html'), '<!doctype html>home');
    await writeFile(path.join(dir, 'dashboard.html'), '<!doctype html>dashboard');
    await writeFile(path.join(dir, 'marketing.html'), '<!doctype html>marketing');

    const { buffer } = await buildProjectArchive(projectsRoot, projectId, 'product-app');
    const zip = await JSZip.loadAsync(buffer);
    const manifestRaw = await zip.file('DESIGN-MANIFEST.json')?.async('string');
    const manifest = JSON.parse(manifestRaw || '{}');
    const screens = new Map(manifest.screens.map((screen: { file: string; role: string }) => [screen.file, screen.role]));

    expect(screens.get('home.html')).not.toBe('landing-page');
    expect(screens.get('marketing.html')).toBe('landing-page');
    expect(screens.get('dashboard.html')).toBe('product-screen');
  });

  it('keeps frame wrapper HTML out of daemon archive manifest screens', async () => {
    const dir = path.join(projectsRoot, projectId, 'framed-app');
    await mkdir(path.join(dir, 'frames'), { recursive: true });
    await writeFile(path.join(dir, 'index.html'), '<!doctype html>app');
    await writeFile(path.join(dir, 'frames', 'iphone-15-pro.html'), '<!doctype html>frame');
    await writeFile(path.join(dir, 'browser-chrome.html'), '<!doctype html>browser frame');

    const { buffer } = await buildProjectArchive(projectsRoot, projectId, 'framed-app');
    const zip = await JSZip.loadAsync(buffer);
    const manifestRaw = await zip.file('DESIGN-MANIFEST.json')?.async('string');
    const manifest = JSON.parse(manifestRaw || '{}');

    expect(manifest.sourceFiles.html).toEqual(['browser-chrome.html', 'frames/iphone-15-pro.html', 'index.html']);
    expect(manifest.screens.map((screen: { file: string }) => screen.file)).toEqual(['index.html']);
  });

  it('does not overwrite an existing design handoff file', async () => {
    const dir = path.join(projectsRoot, projectId, 'custom-handoff');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'index.html'), '<!doctype html>hi');
    await writeFile(path.join(dir, 'DESIGN-HANDOFF.md'), '# custom handoff');
    const { buffer } = await buildProjectArchive(projectsRoot, projectId, 'custom-handoff');
    const zip = await JSZip.loadAsync(buffer);
    const handoff = await zip.file('DESIGN-HANDOFF.md')?.async('string');
    expect(handoff).toBe('# custom handoff');
  });

  it('keeps phone.html and iphone-upgrade.html as real screens when outside frames/ directory', async () => {
    // phone.html as a carrier storefront, iphone-upgrade.html as a product
    // surface — they must not be silently dropped from manifest screens.
    const dir = path.join(projectsRoot, projectId, 'carrier-app');
    await mkdir(path.join(dir, 'frames'), { recursive: true });
    await writeFile(path.join(dir, 'phone.html'), '<!doctype html>phone storefront');
    await writeFile(path.join(dir, 'iphone-upgrade.html'), '<!doctype html>upgrade screen');
    await writeFile(path.join(dir, 'frames', 'device-shell.html'), '<!doctype html>frame');

    const { buffer } = await buildProjectArchive(projectsRoot, projectId, 'carrier-app');
    const zip = await JSZip.loadAsync(buffer);
    const manifestRaw = await zip.file('DESIGN-MANIFEST.json')?.async('string');
    const manifest = JSON.parse(manifestRaw || '{}');

    const screenFiles = manifest.screens.map((screen: { file: string }) => screen.file);
    expect(screenFiles).toContain('phone.html');
    expect(screenFiles).toContain('iphone-upgrade.html');
    // frame wrapper inside frames/ is still excluded from screens
    expect(screenFiles).not.toContain('frames/device-shell.html');
    // but still present in sourceFiles.html
    expect(manifest.sourceFiles.html).toContain('frames/device-shell.html');
  });
});
