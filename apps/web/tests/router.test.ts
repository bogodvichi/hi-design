/**
 * URL router round-trip tests (issue #1505).
 *
 * Pins the deep-link shape for the project route:
 *
*   /                                                 home
 *   /share-me                                          shared-with-me
*   /projects/:id                                     project root
 *   /projects/:id/files/:path                         file view
 *   /projects/:id/conversations/:cid                  specific conversation
 *   /projects/:id/conversations/:cid/files/:path      conversation + file
 *
 * The conversation segment was added to unblock the Routines history
 * row: clicking "Open project" on a parallel run's row needs to land
 * the user on that run's own conversation, not on whatever the
 * project happens to default to.
 */

import { describe, expect, it } from 'vitest';

import { buildPath, parseRoute, type Route } from '../src/router';

function roundTrip(route: Route): Route {
  return parseRoute(buildPath(route));
}

describe('parseRoute / buildPath (issue #1505)', () => {
 it('parses the home route', () => {
    expect(parseRoute('/')).toEqual({ kind: 'home', view: 'shared-with-me' });
    expect(parseRoute('')).toEqual({ kind: 'home', view: 'shared-with-me' });
  });

  it('parses the share-me route', () => {
    expect(parseRoute('/share-me')).toEqual({ kind: 'home', view: 'shared-with-me' });
    expect(buildPath({ kind: 'home', view: 'shared-with-me' })).toBe('/share-me');
  });

  it('still accepts the legacy /shared-with-me alias', () => {
    expect(parseRoute('/shared-with-me')).toEqual({ kind: 'home', view: 'shared-with-me' });
  });

  it('round-trips a bare project route', () => {
    const route: Route = {
      kind: 'project',
      projectId: 'p-1',
      conversationId: null,
      fileName: null,
    };
    expect(roundTrip(route)).toEqual(route);
    expect(buildPath(route)).toBe('/projects/p-1');
  });

  it('round-trips a project + file route (no conversation)', () => {
    const route: Route = {
      kind: 'project',
      projectId: 'p-1',
      conversationId: null,
      fileName: 'src/index.tsx',
    };
    expect(roundTrip(route)).toEqual(route);
    expect(buildPath(route)).toBe('/projects/p-1/files/src/index.tsx');
  });

  it('round-trips a project + conversation route', () => {
    const route: Route = {
      kind: 'project',
      projectId: 'p-1',
      conversationId: 'conv-abc',
      fileName: null,
    };
    expect(roundTrip(route)).toEqual(route);
    expect(buildPath(route)).toBe('/projects/p-1/conversations/conv-abc');
  });

  it('round-trips a project + conversation + file route', () => {
    const route: Route = {
      kind: 'project',
      projectId: 'p-1',
      conversationId: 'conv-abc',
      fileName: 'index.html',
    };
    expect(roundTrip(route)).toEqual(route);
    expect(buildPath(route)).toBe('/projects/p-1/conversations/conv-abc/files/index.html');
  });

  it('percent-encodes ids and file names with reserved characters', () => {
    const route: Route = {
      kind: 'project',
      projectId: 'p/1 with space',
      conversationId: 'conv/abc with space',
      fileName: 'dir/file name.tsx',
    };
    const built = buildPath(route);
    expect(built).toContain('p%2F1%20with%20space');
    expect(built).toContain('conv%2Fabc%20with%20space');
    // File path components are percent-encoded individually so the
    // slash between segments survives.
    expect(built.endsWith('/dir/file%20name.tsx')).toBe(true);
    expect(roundTrip(route)).toEqual(route);
  });

  it('parses a legacy project + file URL with no conversation segment', () => {
    expect(parseRoute('/projects/p-1/files/README.md')).toEqual({
      kind: 'project',
      projectId: 'p-1',
      conversationId: null,
      fileName: 'README.md',
    });
  });

  it('parses a project + conversation URL with no file segment', () => {
    expect(parseRoute('/projects/p-1/conversations/c-2')).toEqual({
      kind: 'project',
      projectId: 'p-1',
      conversationId: 'c-2',
      fileName: null,
    });
  });

 it('falls back to home when the URL is unrecognized', () => {
    expect(parseRoute('/something/else')).toEqual({ kind: 'home', view: 'shared-with-me' });
   expect(parseRoute('/projects')).toEqual({ kind: 'home', view: 'projects' });
  });

  it('parses the collab demo route with and without a project id', () => {
    expect(parseRoute('/collab-demo')).toEqual({ kind: 'collab-demo', projectId: null });
    expect(parseRoute('/collab-demo/p%201')).toEqual({ kind: 'collab-demo', projectId: 'p 1' });
  });

  it('round-trips the collab demo route', () => {
    expect(roundTrip({ kind: 'collab-demo', projectId: null })).toEqual({ kind: 'collab-demo', projectId: null });
    expect(roundTrip({ kind: 'collab-demo', projectId: 'p-9' })).toEqual({ kind: 'collab-demo', projectId: 'p-9' });
  });

  it('round-trips a keyed external tool without persisting its bootstrap URL', () => {
    const route: Route = {
      kind: 'external',
      url: 'http://himind.example/platform/creatChat',
      bootstrapUrl: 'http://himind.example/callback?ticket=secret',
      resourceKey: 'himind',
      title: 'HiMind',
    };
    const path = buildPath(route);
    expect(path).not.toContain('ticket');
    expect(parseRoute(path)).toEqual({
      kind: 'external',
      url: 'http://himind.example/platform/creatChat',
      resourceKey: 'himind',
      title: 'HiMind',
    });
  });

  it('repairs a schemeless external tool URL before it can resolve inside OpenDesign', () => {
    const route: Route = {
      kind: 'external',
      url: 'baidu.com',
      title: '百度',
    };

    expect(roundTrip(route)).toEqual({
      ...route,
      url: 'https://baidu.com',
    });
    expect(buildPath(route)).toContain(encodeURIComponent('https://baidu.com'));
  });

  it('repairs a legacy persisted HiMind ticket route without replaying it', () => {
    const legacy = `/external/${encodeURIComponent('http://himind.example/api/v1/auth/hidesign/callback?ticket=secret')}/HiMind`;
    expect(parseRoute(legacy)).toEqual({
      kind: 'external',
      url: 'http://himind.example/login',
      resourceKey: 'himind',
      title: 'HiMind',
    });
  });
});

// A draft route addresses only its source view, never a persisted task id.
describe('new task conversation route', () => {
  it.each(['/personal-all', '/personal/folder/f-1', '/team/ws-1', '/team/ws-1/folder/f-1'])(
    'round-trips the source view %s without a task id', (sourcePath) => {
      const route: Route = { kind: 'new-task', sourcePath };
      expect(roundTrip(route)).toEqual(route);
      expect(buildPath(route)).toBe(`/new-task/${encodeURIComponent(sourcePath)}`);
    },
  );
});
