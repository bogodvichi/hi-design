// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CollabProvider, type CollabContextValue } from '../../src/collab/collab-context';
import { FileViewer } from '../../src/components/FileViewer';
import { __resetPreviewIsolationCache } from '../../src/runtime/powered-preview';
import type { ProjectFile } from '../../src/types';
import { workspaceContextFixture } from '../helpers/workspace-context';

const context: CollabContextValue = {
  workspaceContext: workspaceContextFixture({ workspaceId: 'module-team', workspaceMemberId: 'module-member' }),
  workspaceContextLoading: false,
  projectResourceAuthority: 'workspace',
  enabled: false,
  member: null,
  present: [],
  publishedVersion: null,
  syncState: null,
  viewerOnly: false,
  writerAuthority: 'pending',
  isOwner: false,
  isEffectiveOwner: false,
  isSharedNonOwner: false,
  ownerDisplayName: null,
  ownerRole: null,
  downloadPending: false,
  reportChange: () => {},
  requestPublish: () => {},
  refreshPresence: () => {},
  checkStatusNow: () => {},
};
const source = '<!doctype html><html><head><link rel="stylesheet" href="./app.css">'
  + '<script type="importmap">{"imports":{"hui":"./hui.js"}}</script></head>'
  + '<body><script type="module" src="./app.js"></script></body></html>';
const viteSource = '<!doctype html><html><head><link rel="stylesheet" href="./app.css"></head>'
  + '<body><script type="module" crossorigin src="./assets/index-7T2NDMzC.js"></script></body></html>';
const file: ProjectFile = {
  name: 'index.html', path: 'index.html', type: 'file', mime: 'text/html', kind: 'html', mtime: 100, size: source.length,
};

afterEach(() => {
  cleanup();
  __resetPreviewIsolationCache();
  vi.unstubAllGlobals();
});

it.each([false, true])('uses a scoped module preview for a local entry (Babel scripts=%s)', async withBabel => {
  const projectId = withBabel ? 'babel-module-preview' : 'vite-module-preview';
  const html = withBabel ? viteSource.replace('</head>',
    Array.from({ length: 43 }, (_, i) => `<script type="text/babel" src="./screen-${i}.jsx"></script>`).join('') + '</head>') : viteSource;
  const prefix = `/api/projects/${projectId}`;
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (url.pathname === '/api/preview/isolation') {
      return Response.json({ supported: true, baseOrigin: 'http://127.0.0.1:17456' });
    }
    if (url.pathname === `${prefix}/preview-url`) {
      const scope = `${prefix}/preview/module-scope`;
      return Response.json({
        url: `${scope}/index.html`, expiresAt: Date.now() + 60_000,
        modulePreloadDependencies: [{ module: `${scope}/assets/index-7T2NDMzC.js`, imports: [`${scope}/assets/entry-child.js`] }],
      });
    }
    if (url.pathname === `${prefix}/files`) return Response.json({ files: [file] });
    if (url.pathname === `${prefix}/raw/index.html`) return new Response(html);
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <CollabProvider value={context}>
      <FileViewer projectId={projectId} projectKind="prototype" file={file} />
    </CollabProvider>,
  );

  await waitFor(() => expect(screen.getByTestId('artifact-preview-frame').getAttribute('srcdoc'))
    .toContain(`${prefix}/preview/module-scope/assets/index-7T2NDMzC.js`));
  const srcDoc = screen.getByTestId('artifact-preview-frame').getAttribute('srcdoc') ?? '';
  if (withBabel) expect(srcDoc).toContain('screen-42.jsx');
  expect(srcDoc).toContain(`${prefix}/preview/module-scope/assets/entry-child.js`);
  const calls = fetchMock.mock.calls.map(([input]) => String(input));
  expect(calls.some(url => /\/raw\/assets\//.test(url))).toBe(false);
});

it.each([true, false])('uses scoped modules when available and otherwise falls back to inlining (scope=%s)', async scoped => {
  const projectId = scoped ? 'module-preview-scoped' : 'module-preview-fallback';
  const prefix = `/api/projects/${projectId}`;
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (url.pathname === '/api/preview/isolation') {
      return Response.json({ supported: true, baseOrigin: 'http://127.0.0.1:17456' });
    }
    if (url.pathname === `${prefix}/preview-url` && scoped && url.searchParams.has('runtime')) {
      const scope = `${prefix}/preview/module-scope`;
      return Response.json({
        url: `${scope}/index.html`, expiresAt: Date.now() + 60_000,
        modulePreloadDependencies: [{ module: `${scope}/hui.js`, imports: [`${scope}/locale-child.js`] }],
      });
    }
    if (url.pathname === `${prefix}/preview-url` && url.searchParams.has('runtime')) return Response.json({});
    if (url.pathname === `${prefix}/files`) return Response.json({ files: [file] });
    if (url.pathname === `${prefix}/raw/index.html`) return new Response(source);
    if (url.pathname === `${prefix}/raw/app.js`) return new Response('window.moduleFallback = true;');
    if (url.pathname === `${prefix}/raw/app.css`) return new Response('.module-fallback{}');
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <CollabProvider value={context}>
      <FileViewer projectId={projectId} projectKind="prototype" file={file} />
    </CollabProvider>,
  );

  if (scoped) {
    await waitFor(() => expect(screen.getByTestId('artifact-preview-frame').getAttribute('srcdoc'))
      .toContain(`${prefix}/preview/module-scope/locale-child.js`));
    const calls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(calls.filter(url => url.startsWith(`${prefix}/preview-url`))).toHaveLength(1);
    expect(calls.some(url => /\/raw\/app\.(js|css)/.test(url))).toBe(false);
  } else {
    await waitFor(() => expect(screen.getByTestId('artifact-preview-frame').getAttribute('srcdoc'))
      .toContain('window.moduleFallback = true'));
  }
});
