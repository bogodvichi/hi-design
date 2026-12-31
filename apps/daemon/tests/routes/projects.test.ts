/**
 * Coverage for `GET /api/projects/:id`. The route was extended (#451) to
 * include a derived `resolvedDir` field so the web client can address the
 * on-disk working directory directly without reconstructing it from the
 * daemon's internal projects root. Two cases:
 *   1. Folder-imported project — `resolvedDir === metadata.baseDir`.
 *   2. Native project — `resolvedDir === path.join(<projects root>, id)`.
 *
 * Pre-existing daemon test files cover specific subdomains
 * (folder-import-projects, project-status, project-watchers, ...);
 * none own this route, so a dedicated `projects-routes` file is cleaner
 * than expanding any of them.
 */
import type http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ConversationResponse, ConversationsResponse } from '@open-design/contracts';

import { startServer } from '../../src/server.js';
import { resetLinkedDirAccessRequestsForTests } from '../../src/services/linked-dir-access-requests.js';

describe('GET /api/projects/:id resolvedDir', () => {
  let server: http.Server;
  let baseUrl: string;
  const tempDirs: string[] = [];

  beforeAll(async () => {
    const started = (await startServer({ port: 0, returnServer: true })) as {
      url: string;
      server: http.Server;
    };
    baseUrl = started.url;
    server = started.server;
  });

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  afterAll(() => {
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function makeFolder(): string {
    const d = mkdtempSync(path.join(tmpdir(), 'od-projects-routes-'));
    tempDirs.push(d);
    return d;
  }

  it('returns resolvedDir === metadata.baseDir for an imported-folder project', async () => {
    const folder = makeFolder();
    await writeFile(path.join(folder, 'index.html'), '<!doctype html>');

    const importResp = await fetch(`${baseUrl}/api/import/folder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseDir: folder }),
    });
    expect(importResp.status).toBe(200);
    const importBody = (await importResp.json()) as {
      project: { id: string; metadata?: { baseDir?: string } };
    };
    const projectId = importBody.project.id;
    const baseDir = importBody.project.metadata?.baseDir;
    expect(baseDir).toBeTruthy();

    const detailResp = await fetch(`${baseUrl}/api/projects/${projectId}`);
    expect(detailResp.status).toBe(200);
    const detail = (await detailResp.json()) as {
      project: { id: string };
      resolvedDir: string;
      folderId: string | null;
    };
    expect(detail.project.id).toBe(projectId);
    expect(detail.resolvedDir).toBe(baseDir);
    expect(detail.folderId).toBeNull();
  });

  it('keeps imported-folder resolvedDir stable in sandbox mode', async () => {
    const folder = makeFolder();
    await writeFile(path.join(folder, 'index.html'), '<!doctype html>');

    const importResp = await fetch(`${baseUrl}/api/import/folder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseDir: folder }),
    });
    expect(importResp.status).toBe(200);
    const importBody = (await importResp.json()) as {
      project: { id: string; metadata?: { baseDir?: string } };
    };
    const projectId = importBody.project.id;
    const baseDir = importBody.project.metadata?.baseDir;
    expect(baseDir).toBeTruthy();

    await withSandboxMode(async () => {
      const detailResp = await fetch(`${baseUrl}/api/projects/${projectId}`);
      expect(detailResp.status).toBe(200);
      const detail = (await detailResp.json()) as {
        project: { id: string };
        resolvedDir: string;
      };
      expect(detail.project.id).toBe(projectId);
      expect(detail.resolvedDir).toBe(baseDir);
    });
  });

  it('returns resolvedDir under <projects root>/<id> for a native project', async () => {
    const projectId = `proj-routes-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Native fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createResp.status).toBe(200);

    const detailResp = await fetch(`${baseUrl}/api/projects/${projectId}`);
    expect(detailResp.status).toBe(200);
    const detail = (await detailResp.json()) as {
      project: { id: string; metadata?: { baseDir?: string } };
      resolvedDir: string;
    };
    expect(detail.project.metadata?.baseDir).toBeUndefined();

    const dataDir = process.env.OD_DATA_DIR;
    if (!dataDir) throw new Error('OD_DATA_DIR is required for daemon route tests');
    const expected = path.join(dataDir, 'projects', projectId);
    expect(detail.resolvedDir).toBe(expected);
    expect(path.isAbsolute(detail.resolvedDir)).toBe(true);
  });

  it('returns the persisted business folder id for a workspace project', async () => {
    const workspaceId = `workspace-folder-${Date.now()}`;
    const memberId = `member-folder-${Date.now()}`;
    // Local/dev has no signed membership directory: explicit request headers
    // are the static authority for Workspace mutations.
    const previousContextSource = process.env.OD_WORKSPACE_CONTEXT_SOURCE;
    process.env.OD_WORKSPACE_CONTEXT_SOURCE = 'local';
    let folderResp: Awaited<ReturnType<typeof fetch>>;
    try {
      folderResp = await fetch(`${baseUrl}/api/folders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-od-workspace-id': workspaceId,
          'x-od-workspace-member-id': memberId,
        },
        body: JSON.stringify({
          workspace_id: workspaceId,
          folder_name: 'Business folder',
        }),
      });
    } finally {
      if (previousContextSource === undefined) delete process.env.OD_WORKSPACE_CONTEXT_SOURCE;
      else process.env.OD_WORKSPACE_CONTEXT_SOURCE = previousContextSource;
    }
    expect(folderResp.status).toBe(200);
    const folderBody = (await folderResp.json()) as {
      data: { folder_id: string };
    };

    const projectId = `proj-folder-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-od-workspace-id': workspaceId,
        'x-od-workspace-member-id': memberId,
        'x-od-workspace-type': 'team',
        'x-od-workspace-is-default-team': 'true',
      },
      body: JSON.stringify({
        id: projectId,
        name: 'Folder fixture',
        skillId: null,
        designSystemId: null,
        folderId: folderBody.data.folder_id,
      }),
    });
    expect(createResp.status).toBe(200);

    const detailResp = await fetch(`${baseUrl}/api/projects/${projectId}`);
    expect(detailResp.status).toBe(200);
    const detail = (await detailResp.json()) as { folderId: string | null };
    expect(detail.folderId).toBe(folderBody.data.folder_id);
  });

  it('keeps a design-mode project unbound when no plugin is selected', async () => {
    const projectId = `proj-unbound-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Native CLI fixture',
        skillId: null,
        designSystemId: null,
        conversationMode: 'design',
        metadata: { kind: 'prototype' },
      }),
    });
    expect(createResp.status).toBe(200);
    const createBody = await createResp.json() as {
      project: { appliedPluginSnapshotId?: string | null };
      appliedPluginSnapshotId?: string;
    };
    expect(createBody.appliedPluginSnapshotId).toBeUndefined();
    expect(createBody.project.appliedPluginSnapshotId ?? null).toBeNull();
  });

  it('fails GET /api/projects/:id?ensureDir=1 when a managed folder cannot be materialized', async () => {
    const projectId = `proj-ensure-fails-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Native fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createResp.status).toBe(200);

    const detailResp = await fetch(`${baseUrl}/api/projects/${projectId}`);
    expect(detailResp.status).toBe(200);
    const detail = (await detailResp.json()) as { resolvedDir: string };
    tempDirs.push(detail.resolvedDir);
    await writeFile(detail.resolvedDir, 'not a directory');

    const ensureResp = await fetch(`${baseUrl}/api/projects/${projectId}?ensureDir=1`);
    expect(ensureResp.status).toBe(500);
    const body = (await ensureResp.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('PROJECT_DIR_MATERIALIZATION_FAILED');
    expect(body.error?.message).toMatch(/EEXIST|not a directory|file already exists/i);
  });

  it('persists skipDiscoveryBrief for batch-created projects', async () => {
    const projectId = `proj-skip-discovery-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Batch fixture',
        skillId: null,
        designSystemId: null,
        metadata: { kind: 'prototype', platform: 'responsive' },
        skipDiscoveryBrief: true,
      }),
    });
    expect(createResp.status).toBe(200);
    const body = (await createResp.json()) as {
      project: { designSystemId?: string | null; metadata?: { skipDiscoveryBrief?: boolean } };
    };
    expect(body.project.designSystemId).toBeNull();
    expect(body.project.metadata?.skipDiscoveryBrief).toBe(true);
  });

  it('forks a seeded conversation through a selected message', async () => {
    const projectId = `proj-conv-fork-${Date.now()}`;
    const createProjectResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Conversation fork fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createProjectResp.status).toBe(200);

    const sourceResp = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Source', sessionMode: 'chat' }),
    });
    expect(sourceResp.status).toBe(200);
    const sourceBody = (await sourceResp.json()) as { conversation: { id: string } };
    const sourceId = sourceBody.conversation.id;
    const seedMessages = [
      { id: 'fork-user-1', role: 'user', content: 'first ask' },
      {
        id: 'fork-assistant-1',
        role: 'assistant',
        content: 'first answer',
        runId: 'source-run-1',
        runStatus: 'succeeded',
        lastRunEventId: 'evt-1',
      },
      { id: 'fork-user-2', role: 'user', content: 'second ask' },
      { id: 'fork-assistant-2', role: 'assistant', content: 'second answer' },
    ];
    for (const message of seedMessages) {
      const saveResp = await fetch(
        `${baseUrl}/api/projects/${projectId}/conversations/${sourceId}/messages/${message.id}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(message),
        },
      );
      expect(saveResp.status).toBe(200);
    }

    const forkResp = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Fork',
        seedFromConversationId: sourceId,
        forkAfterMessageId: 'fork-assistant-1',
      }),
    });
    expect(forkResp.status).toBe(200);
    const forkBody = (await forkResp.json()) as ConversationResponse;
    expect(forkBody.conversation).toMatchObject({
      title: 'Fork',
      sessionMode: 'chat',
      userMessageCount: 1,
    });

    const forkMessagesResp = await fetch(
      `${baseUrl}/api/projects/${projectId}/conversations/${forkBody.conversation.id}/messages`,
    );
    expect(forkMessagesResp.status).toBe(200);
    const forkMessagesBody = (await forkMessagesResp.json()) as {
      messages: Array<{
        id: string;
        role: string;
        content: string;
        runId?: string;
        runStatus?: string;
        lastRunEventId?: string;
      }>;
    };
    expect(forkMessagesBody.messages.map((message) => message.content)).toEqual([
      'first ask',
      'first answer',
    ]);
    expect(forkMessagesBody.messages.map((message) => message.id)).not.toContain(
      'fork-assistant-1',
    );
    expect(forkMessagesBody.messages[1]).toMatchObject({
      role: 'assistant',
      content: 'first answer',
    });
    expect(forkMessagesBody.messages[1]?.runId).toBeUndefined();
    expect(forkMessagesBody.messages[1]?.runStatus).toBeUndefined();
    expect(forkMessagesBody.messages[1]?.lastRunEventId).toBeUndefined();

    const forkOrigin = {
      sourceConversationId: sourceId,
      lastCopiedMessageId: forkMessagesBody.messages[1]?.id,
    };
    expect(forkBody.conversation.forkOrigin).toEqual(forkOrigin);
    const listResp = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`);
    expect(listResp.status).toBe(200);
    const listed = (await listResp.json()) as ConversationsResponse;
    expect(listed.conversations.find((conversation) => conversation.id === forkBody.conversation.id)?.forkOrigin)
      .toEqual(forkOrigin);
    expect(listed.conversations.find((conversation) => conversation.id === sourceId)?.forkOrigin).toBeUndefined();
  });

  it('forks from a client-supplied snapshot when the fork point was never persisted', async () => {
    // Regression: forking an assistant turn whose run errored / had its
    // connection reset before the message reached the database used to 404 on
    // `forkAfterMessageId` (the message is only in the browser), so the fork
    // silently failed and the user never switched into the new conversation.
    // The "Fork" action now sends the in-memory snapshot, which the daemon
    // copies even though the fork point is absent from the source DB.
    const projectId = `proj-conv-fork-snapshot-${Date.now()}`;
    const createProjectResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Fork snapshot fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createProjectResp.status).toBe(200);

    const sourceResp = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Source', sessionMode: 'chat' }),
    });
    expect(sourceResp.status).toBe(200);
    const sourceId = (
      (await sourceResp.json()) as { conversation: { id: string } }
    ).conversation.id;

    // Persist only the user turn. The assistant turn errored before it was
    // ever written, so it exists solely in the client's snapshot below.
    const saveUserResp = await fetch(
      `${baseUrl}/api/projects/${projectId}/conversations/${sourceId}/messages/ghost-user-1`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'ghost-user-1', role: 'user', content: 'enrich it' }),
      },
    );
    expect(saveUserResp.status).toBe(200);

    const forkResp = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Fork',
        sessionMode: 'chat',
        seedFromConversationId: sourceId,
        forkAfterMessageId: 'ghost-assistant-1',
        seedMessages: [
          { id: 'ghost-user-1', role: 'user', content: 'enrich it' },
          {
            id: 'ghost-assistant-1',
            role: 'assistant',
            content: 'partial answer before reset',
            runId: 'dead-run-1',
            runStatus: 'failed',
            lastRunEventId: 'evt-dead',
            events: [{ kind: 'status', label: 'error', detail: 'Connection reset by server' }],
          },
          // Anything after the fork point must be dropped.
          { id: 'ghost-user-2', role: 'user', content: 'should not be copied' },
        ],
      }),
    });
    expect(forkResp.status).toBe(200);
    const forkId = (
      (await forkResp.json()) as { conversation: { id: string } }
    ).conversation.id;

    const forkMessagesResp = await fetch(
      `${baseUrl}/api/projects/${projectId}/conversations/${forkId}/messages`,
    );
    expect(forkMessagesResp.status).toBe(200);
    const forkMessages = (
      (await forkMessagesResp.json()) as {
        messages: Array<{
          id: string;
          role: string;
          content: string;
          runId?: string;
          runStatus?: string;
          lastRunEventId?: string;
        }>;
      }
    ).messages;

    // Cut at the (unpersisted) fork point — the trailing user turn is dropped.
    expect(forkMessages.map((m) => m.content)).toEqual([
      'enrich it',
      'partial answer before reset',
    ]);
    // Fresh ids, and the dead run pointers are not inherited.
    expect(forkMessages.map((m) => m.id)).not.toContain('ghost-assistant-1');
    expect(forkMessages[1]).toMatchObject({ role: 'assistant', content: 'partial answer before reset' });
    expect(forkMessages[1]?.runId).toBeUndefined();
    expect(forkMessages[1]?.runStatus).toBeUndefined();
    expect(forkMessages[1]?.lastRunEventId).toBeUndefined();
  });

  it('cuts persisted history at the fallback predecessor before appending the missing fork point', async () => {
    const projectId = `proj-conv-fork-fallback-${Date.now()}`;
    const createProjectResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Conversation fork fallback fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createProjectResp.status).toBe(200);

    const sourceResp = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Source', sessionMode: 'chat' }),
    });
    expect(sourceResp.status).toBe(200);
    const sourceId = (
      (await sourceResp.json()) as { conversation: { id: string } }
    ).conversation.id;

    const saveUserResp = await fetch(
      `${baseUrl}/api/projects/${projectId}/conversations/${sourceId}/messages/fallback-user-1`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'fallback-user-1',
          role: 'user',
          content: 'Continue from this request',
        }),
      },
    );
    expect(saveUserResp.status).toBe(200);

    for (const message of [
      {
        id: 'fallback-user-2',
        role: 'user',
        content: 'Later persisted request that must be excluded',
      },
      {
        id: 'fallback-assistant-2',
        role: 'assistant',
        content: 'Later persisted answer that must be excluded',
      },
    ]) {
      const saveLaterResp = await fetch(
        `${baseUrl}/api/projects/${projectId}/conversations/${sourceId}/messages/${message.id}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(message),
        },
      );
      expect(saveLaterResp.status).toBe(200);
    }

    const forkResp = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Recovered fork',
        sessionMode: 'chat',
        seedFromConversationId: sourceId,
        forkAfterMessageId: 'fallback-assistant-1',
        forkFallbackPredecessorMessageId: 'fallback-user-1',
        forkFallbackMessage: {
          id: 'fallback-assistant-1',
          role: 'assistant',
          content: 'Unpersisted answer',
        },
      }),
    });
    expect(forkResp.status).toBe(200);
    const forkId = (
      (await forkResp.json()) as { conversation: { id: string } }
    ).conversation.id;

    const forkMessagesResp = await fetch(
      `${baseUrl}/api/projects/${projectId}/conversations/${forkId}/messages`,
    );
    expect(forkMessagesResp.status).toBe(200);
    const forkMessages = (
      (await forkMessagesResp.json()) as {
        messages: Array<{ id: string; role: string; content: string }>;
      }
    ).messages;
    expect(forkMessages.map((message) => message.content)).toEqual([
      'Continue from this request',
      'Unpersisted answer',
    ]);
    expect(forkMessages.map((message) => message.id)).not.toContain('fallback-assistant-1');
  });

  it('serves project files through raw and files path routes', async () => {
    const projectId = `proj-raw-route-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Raw route fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createResp.status).toBe(200);

    const writeResp = await fetch(`${baseUrl}/api/projects/${projectId}/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'index.html', content: '<!doctype html><h1>ok</h1>' }),
    });
    expect(writeResp.status).toBe(200);

    const listResp = await fetch(`${baseUrl}/api/projects/${projectId}/files`);
    expect(listResp.status).toBe(200);
    expect(listResp.headers.get('cache-control')).toBe('no-store');
    await expect(listResp.json()).resolves.toMatchObject({
      files: [expect.objectContaining({ name: 'index.html' })],
    });

    const rawResp = await fetch(`${baseUrl}/api/projects/${projectId}/raw/index.html`);
    expect(rawResp.status).toBe(200);
    expect(rawResp.headers.get('content-type')).toContain('text/html');
    expect(await rawResp.text()).toContain('<h1>ok</h1>');

    const fileResp = await fetch(`${baseUrl}/api/projects/${projectId}/files/index.html`);
    expect(fileResp.status).toBe(200);
    expect(await fileResp.text()).toContain('<h1>ok</h1>');
  });



  it('classifies HTML preview status on demand for only the requested paths', async () => {
    const projectId = `proj-html-status-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'HTML status fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createResp.status).toBe(200);

    const write = (name: string, content: string) => fetch(
      `${baseUrl}/api/projects/${projectId}/files`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, content }),
      },
    );
    expect((await write('index.html', '<!doctype html><h1>ok</h1>')).status).toBe(200);
    expect((await write('broken.html', '<script type="module" src="app.js"></script>')).status).toBe(200);
    expect((await write('src/source.html', '<h1>source</h1>')).status).toBe(200);
    expect((await write('src/module.html', '<script type="module" src="./app.js"></script>')).status).toBe(200);
    expect((await write('src/static-failure.html', '<img src="/app.png">')).status).toBe(200);
    expect((await write('preview-dist/index.html', '<script src="/assets/app.js"></script>')).status).toBe(200);
    expect((await write('notes.txt', 'hello')).status).toBe(200);

    const statusResp = await fetch(
      `${baseUrl}/api/projects/${projectId}/files/html-preview-status`
      + '?files=index.html,broken.html,src/source.html,src/module.html,src/static-failure.html,preview-dist/index.html,notes.txt',
    );
    expect(statusResp.status).toBe(200);
    expect(statusResp.headers.get('cache-control')).toBe('no-store');
    // Create the literal file on disk as an agent would. Uploads sanitize commas.
    const { resolvedDir } = await fetch(`${baseUrl}/api/projects/${projectId}`).then(response => response.json()) as { resolvedDir: string };
    await mkdir(path.join(resolvedDir, 'pages'), { recursive: true });
    await writeFile(path.join(resolvedDir, 'pages/missing,page.html'), '<script src="../main.js?v=1"></script>');
    const detailedStatus = () => fetch(
      `${baseUrl}/api/projects/${projectId}/files/html-preview-status?files=pages/missing%2Cpage.html&checkAssets=1`,
    ).then(response => response.json());
    expect(await detailedStatus()).toMatchObject({
      status: { 'pages/missing,page.html': false }, missingAsset: { 'pages/missing,page.html': 'main.js' },
    });
    expect((await write('main.js', 'console.log("ready")')).status).toBe(200);
    expect(await detailedStatus()).toMatchObject({ status: { 'pages/missing,page.html': true } });
    await expect(statusResp.json()).resolves.toEqual({
      status: {
        'index.html': true,
        'broken.html': true,
        'src/source.html': true,
        'src/module.html': true,
        'src/static-failure.html': false,
        'preview-dist/index.html': true,
      },
        moduleHtml: {
          'index.html': false,
          'broken.html': false,
          'src/source.html': false,
          'src/module.html': false,
          'src/static-failure.html': false,
          'preview-dist/index.html': false,
        },
        multiViewHtml: {
          'index.html': false,
          'broken.html': false,
          'src/source.html': false,
          'src/module.html': false,
          'src/static-failure.html': false,
          'preview-dist/index.html': false,
        },
    });
  });

  it('serves nested project html files through the raw route and allows Origin: null', async () => {
    const projectId = `proj-raw-nested-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Nested raw route fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createResp.status).toBe(200);

    const writeResp = await fetch(`${baseUrl}/api/projects/${projectId}/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'nested/demo/index.html',
        content: '<!doctype html><style>@font-face{src:url("../../fonts/inter.woff2")}</style><h1>nested ok</h1>',
      }),
    });
    expect(writeResp.status).toBe(200);

    const rawResp = await fetch(
      `${baseUrl}/api/projects/${projectId}/raw/nested/demo/index.html?workspaceId=ws-cover&workspaceMemberId=wm-cover`,
      {
      headers: { Origin: 'null' },
      },
    );
    expect(rawResp.status).toBe(200);
    expect(rawResp.headers.get('content-type')).toContain('text/html');
    expect(rawResp.headers.get('access-control-allow-origin')).toBe('*');
    const html = await rawResp.text();
    expect(html).toContain('<h1>nested ok</h1>');
    expect(html).toContain(
      `/api/projects/${projectId}/raw/fonts/inter.woff2?workspaceId=ws-cover&workspaceMemberId=wm-cover`,
    );
    expect(html).not.toContain('../../fonts/inter.woff2');
  });
  it('rejects non-boolean skipDiscoveryBrief on POST /api/projects', async () => {
    const projectId = `proj-skip-discovery-bad-${Date.now()}`;
    const resp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Bad batch fixture',
        skipDiscoveryBrief: 'yes',
      }),
    });
    expect(resp.status).toBe(400);
    const body = (await resp.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('BAD_REQUEST');
    expect(body.error?.message).toMatch(/skipDiscoveryBrief/i);
  });

  it('rejects invalid metadata.linkedDirs on POST /api/projects', async () => {
    const projectId = `proj-bad-linked-${Date.now()}`;
    const resp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Bad linked dir',
        metadata: { kind: 'prototype', linkedDirs: ['/no/such/folder/here'] },
      }),
    });
    expect(resp.status).toBe(400);
    const body = (await resp.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe('INVALID_LINKED_DIR');
    // The project must not have been created.
    const detail = await fetch(`${baseUrl}/api/projects/${projectId}`);
    expect(detail.status).toBe(404);
  });

  it('accepts an existing metadata.linkedDirs on POST /api/projects', async () => {
    const dir = makeFolder();
    const projectId = `proj-good-linked-${Date.now()}`;
    const resp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Good linked dir',
        metadata: { kind: 'prototype', linkedDirs: [dir] },
      }),
    });
    expect(resp.status).toBe(200);
    const detail = await fetch(`${baseUrl}/api/projects/${projectId}`);
    expect(detail.status).toBe(200);
    const body = (await detail.json()) as { project?: { metadata?: { linkedDirs?: string[] } } };
    expect(body.project?.metadata?.linkedDirs?.length).toBe(1);
  });

  it('replaces, clears, and preserves metadata.linkedDirs on PATCH /api/projects/:id', async () => {
    const firstDir = makeFolder();
    const secondDir = makeFolder();
    const projectId = `proj-patch-linked-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Patch linked dir',
        metadata: { kind: 'prototype', linkedDirs: [firstDir] },
      }),
    });
    expect(createResp.status).toBe(200);

    const replaceResp = await fetch(`${baseUrl}/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        metadata: { kind: 'prototype', linkedDirs: [secondDir] },
      }),
    });
    expect(replaceResp.status).toBe(200);
    const replaced = (await replaceResp.json()) as { project?: { metadata?: { linkedDirs?: string[] } } };
    expect(replaced.project?.metadata?.linkedDirs).toEqual([await realpath(secondDir)]);

    const invalidResp = await fetch(`${baseUrl}/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        metadata: { kind: 'prototype', linkedDirs: ['/no/such/folder/here'] },
      }),
    });
    expect(invalidResp.status).toBe(400);
    const invalid = (await invalidResp.json()) as { error?: { code?: string } };
    expect(invalid.error?.code).toBe('INVALID_LINKED_DIR');

    const afterInvalidResp = await fetch(`${baseUrl}/api/projects/${projectId}`);
    expect(afterInvalidResp.status).toBe(200);
    const afterInvalid = (await afterInvalidResp.json()) as {
      project?: { metadata?: { linkedDirs?: string[] } };
    };
    expect(afterInvalid.project?.metadata?.linkedDirs).toEqual([await realpath(secondDir)]);

    const clearResp = await fetch(`${baseUrl}/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        metadata: { kind: 'prototype', linkedDirs: [] },
      }),
    });
    expect(clearResp.status).toBe(200);
    const cleared = (await clearResp.json()) as { project?: { metadata?: { linkedDirs?: string[] } } };
    expect(cleared.project?.metadata?.linkedDirs).toEqual([]);
  });

  it('keeps unrelated metadata keys while validating metadata.linkedDirs on PATCH /api/projects/:id', async () => {
    const firstDir = makeFolder();
    const secondDir = makeFolder();
    const projectId = `proj-patch-linked-meta-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Patch linked metadata',
        metadata: {
          kind: 'prototype',
          entryFile: 'index.html',
          customFlag: 'keep-me',
          linkedDirs: [firstDir],
        },
      }),
    });
    expect(createResp.status).toBe(200);

    const replaceResp = await fetch(`${baseUrl}/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        metadata: {
          kind: 'prototype',
          entryFile: 'app.html',
          customFlag: 'still-here',
          linkedDirs: [secondDir],
        },
      }),
    });
    expect(replaceResp.status).toBe(200);
    const replaced = (await replaceResp.json()) as {
      project?: { metadata?: { entryFile?: string; customFlag?: string; linkedDirs?: string[] } };
    };
    expect(replaced.project?.metadata).toMatchObject({
      entryFile: 'app.html',
      customFlag: 'still-here',
    });
    expect(replaced.project?.metadata?.linkedDirs).toEqual([await realpath(secondDir)]);

    const invalidResp = await fetch(`${baseUrl}/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        metadata: {
          kind: 'prototype',
          entryFile: 'bad.html',
          customFlag: 'bad',
          linkedDirs: ['/no/such/folder/here'],
        },
      }),
    });
    expect(invalidResp.status).toBe(400);

    const detailResp = await fetch(`${baseUrl}/api/projects/${projectId}`);
    expect(detailResp.status).toBe(200);
    const detail = (await detailResp.json()) as {
      project?: { metadata?: { entryFile?: string; customFlag?: string; linkedDirs?: string[] } };
    };
    expect(detail.project?.metadata).toMatchObject({
      entryFile: 'app.html',
      customFlag: 'still-here',
    });
    expect(detail.project?.metadata?.linkedDirs).toEqual([await realpath(secondDir)]);
  });

  it('persists project and conversation session modes through create and patch routes', async () => {
    const projectId = `proj-session-mode-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Session mode fixture',
        sessionMode: 'plan',
      }),
    });
    expect(createResp.status).toBe(200);
    const createBody = (await createResp.json()) as { conversationId: string };

    const listResp = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`);
    expect(listResp.status).toBe(200);
    const listed = (await listResp.json()) as {
      conversations: Array<{ id: string; sessionMode: string }>;
    };
    expect(listed.conversations.find((conversation) => conversation.id === createBody.conversationId)?.sessionMode)
      .toBe('plan');

    const chatResp = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Ask thread', sessionMode: 'chat' }),
    });
    expect(chatResp.status).toBe(200);
    const chatBody = (await chatResp.json()) as { conversation: { id: string; sessionMode: string } };
    expect(chatBody.conversation.sessionMode).toBe('chat');

    const patchResp = await fetch(
      `${baseUrl}/api/projects/${projectId}/conversations/${chatBody.conversation.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'plan' }),
      },
    );
    expect(patchResp.status).toBe(200);
    const patched = (await patchResp.json()) as { conversation: { sessionMode: string } };
    expect(patched.conversation.sessionMode).toBe('plan');

    const invalidPatchResp = await fetch(
      `${baseUrl}/api/projects/${projectId}/conversations/${chatBody.conversation.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionMode: 'review' }),
      },
    );
    expect(invalidPatchResp.status).toBe(400);
    const invalidBody = (await invalidPatchResp.json()) as { error?: { code?: string; message?: string } };
    expect(invalidBody.error?.code).toBe('BAD_REQUEST');
    expect(invalidBody.error?.message).toMatch(/sessionMode/i);
  });

  it('persists run session mode and workspace context on the pinned assistant message', async () => {
    const projectId = `proj-run-context-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Run context fixture',
        sessionMode: 'design',
      }),
    });
    expect(createResp.status).toBe(200);
    const { conversationId } = (await createResp.json()) as { conversationId: string };
    const assistantMessageId = `assistant-run-context-${Date.now()}`;
    const workspaceContext = {
      workspaceItems: [
        { id: 'active-file:index.html', label: 'index.html', kind: 'file' },
      ],
    };

    const runResp = await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        conversationId,
        assistantMessageId,
        agentId: 'codex',
        message: 'Use the active file as context.',
        sessionMode: 'plan',
        context: workspaceContext,
      }),
    });
    expect(runResp.status).toBe(202);

    const messagesResp = await fetch(`${baseUrl}/api/projects/${projectId}/conversations/${conversationId}/messages`);
    expect(messagesResp.status).toBe(200);
    const messages = ((await messagesResp.json()) as {
      messages: Array<{
        id: string;
        role: string;
        runId?: string;
        sessionMode?: string;
        runContext?: { workspaceItems?: Array<{ label?: string }> };
      }>;
    }).messages;
    const assistant = messages.find((message) => message.id === assistantMessageId);
    expect(assistant).toMatchObject({
      role: 'assistant',
      sessionMode: 'plan',
    });
    expect(assistant?.runId).toBeTruthy();
    expect(assistant?.runContext).toEqual(workspaceContext);
  });

  it('inherits conversation session mode when pinning a run without explicit session mode', async () => {
    const projectId = `proj-run-context-inherited-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Run context inherited mode fixture',
        sessionMode: 'plan',
      }),
    });
    expect(createResp.status).toBe(200);
    const { conversationId } = (await createResp.json()) as { conversationId: string };
    const assistantMessageId = `assistant-inherited-run-mode-${Date.now()}`;

    const runResp = await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        conversationId,
        assistantMessageId,
        agentId: 'codex',
        message: 'Inherit the conversation mode.',
      }),
    });
    expect(runResp.status).toBe(202);

    const messagesResp = await fetch(`${baseUrl}/api/projects/${projectId}/conversations/${conversationId}/messages`);
    expect(messagesResp.status).toBe(200);
    const messages = ((await messagesResp.json()) as {
      messages: Array<{
        id: string;
        role: string;
        runId?: string;
        sessionMode?: string;
      }>;
    }).messages;
    const assistant = messages.find((message) => message.id === assistantMessageId);
    expect(assistant).toMatchObject({
      role: 'assistant',
      sessionMode: 'plan',
    });
    expect(assistant?.runId).toBeTruthy();
  });

  it('inherits the default conversation session mode for project-only runs', async () => {
    const projectId = `proj-run-context-project-only-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Run context project-only inherited mode fixture',
        sessionMode: 'plan',
      }),
    });
    expect(createResp.status).toBe(200);
    const { conversationId } = (await createResp.json()) as { conversationId: string };

    const runResp = await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        agentId: 'codex',
        message: 'Use the project default conversation.',
      }),
    });
    expect(runResp.status).toBe(202);
    const runBody = (await runResp.json()) as {
      conversationId?: string | null;
      assistantMessageId?: string | null;
    };
    expect(runBody.conversationId).toBe(conversationId);
    expect(runBody.assistantMessageId).toBeTruthy();

    const messagesResp = await fetch(`${baseUrl}/api/projects/${projectId}/conversations/${conversationId}/messages`);
    expect(messagesResp.status).toBe(200);
    const messages = ((await messagesResp.json()) as {
      messages: Array<{
        id: string;
        role: string;
        runId?: string;
        sessionMode?: string;
      }>;
    }).messages;
    const assistant = messages.find((message) => message.id === runBody.assistantMessageId);
    expect(assistant).toMatchObject({
      role: 'assistant',
      sessionMode: 'plan',
    });
    expect(assistant?.runId).toBeTruthy();
  });

  it('overwrites stale run session mode and workspace context when pinning a preexisting assistant message', async () => {
    const projectId = `proj-run-context-existing-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Run context existing message fixture',
      }),
    });
    expect(createResp.status).toBe(200);
    const { conversationId } = (await createResp.json()) as { conversationId: string };
    const assistantMessageId = `assistant-existing-run-context-${Date.now()}`;
    const staleWorkspaceContext = {
      workspaceItems: [
        { id: 'active-file:stale.html', label: 'stale.html', kind: 'file' },
      ],
    };
    const workspaceContext = {
      workspaceItems: [
        { id: 'active-file:existing.html', label: 'existing.html', kind: 'file' },
      ],
    };

    const seedResp = await fetch(
      `${baseUrl}/api/projects/${projectId}/conversations/${conversationId}/messages/${assistantMessageId}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: assistantMessageId,
          role: 'assistant',
          content: 'placeholder',
          sessionMode: 'design',
          runContext: staleWorkspaceContext,
        }),
      },
    );
    expect(seedResp.status).toBe(200);

    const runResp = await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        conversationId,
        assistantMessageId,
        agentId: 'codex',
        message: 'Continue with this existing assistant row.',
        sessionMode: 'chat',
        context: workspaceContext,
      }),
    });
    expect(runResp.status).toBe(202);

    const messagesResp = await fetch(`${baseUrl}/api/projects/${projectId}/conversations/${conversationId}/messages`);
    expect(messagesResp.status).toBe(200);
    const messages = ((await messagesResp.json()) as {
      messages: Array<{
        id: string;
        content: string;
        runId?: string;
        sessionMode?: string;
        runContext?: { workspaceItems?: Array<{ label?: string }> };
      }>;
    }).messages;
    const assistant = messages.find((message) => message.id === assistantMessageId);
    expect(assistant).toMatchObject({
      content: 'placeholder',
      sessionMode: 'chat',
    });
    expect(assistant?.runId).toBeTruthy();
    expect(assistant?.runContext).toEqual(workspaceContext);
  });

  it('returns 404 with PROJECT_NOT_FOUND for unknown ids', async () => {
    const resp = await fetch(`${baseUrl}/api/projects/does-not-exist-${Date.now()}`);
    expect(resp.status).toBe(404);
    const body = (await resp.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe('PROJECT_NOT_FOUND');
  });

  // Folder routes (#3516) must refuse to touch the filesystem for an unknown
  // project id. Without the guard, POST reaches createProjectFolder ->
  // ensureProject and would materialize a `.od/projects/<id>/...` directory
  // with no DB row, leaving orphaned state and breaking the invariant the
  // neighboring project-file routes rely on.
  it('returns 404 for unknown project folder routes without creating project files', async () => {
    const missingProjectId = `missing-folder-routes-${Date.now()}`;
    const requests = [
      fetch(`${baseUrl}/api/projects/${missingProjectId}/folders`),
      fetch(`${baseUrl}/api/projects/${missingProjectId}/folders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'orphan' }),
      }),
      fetch(`${baseUrl}/api/projects/${missingProjectId}/folders`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: 'orphan' }),
      }),
    ];

    for (const response of await Promise.all(requests)) {
      expect(response.status).toBe(404);
      const body = (await response.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe('PROJECT_NOT_FOUND');
    }

    const dataDir = process.env.OD_DATA_DIR;
    if (!dataDir) throw new Error('OD_DATA_DIR is required for daemon route tests');
    await expect(stat(path.join(dataDir, 'projects', missingProjectId))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('creates, lists, and deletes a folder for a real project', async () => {
    const projectId = `proj-folders-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Folder fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createResp.status).toBe(200);

    const postResp = await fetch(`${baseUrl}/api/projects/${projectId}/folders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'references' }),
    });
    expect(postResp.status).toBe(200);
    const created = (await postResp.json()) as { folder: { path: string } };
    expect(created.folder.path).toContain('references');

    const dataDir = process.env.OD_DATA_DIR;
    if (!dataDir) throw new Error('OD_DATA_DIR is required for daemon route tests');
    await writeFile(
      path.join(dataDir, 'projects', projectId, 'references', 'README.md'),
      '# Folder fixture',
    );

    const listResp = await fetch(`${baseUrl}/api/projects/${projectId}/folders`);
    expect(listResp.status).toBe(200);
    const listed = (await listResp.json()) as { folders: Array<{ path: string }> };
    expect(listed.folders.some((f) => f.path.includes('references'))).toBe(true);

    const deleteResp = await fetch(`${baseUrl}/api/projects/${projectId}/folders`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: created.folder.path }),
    });
    expect(deleteResp.status).toBe(200);
    const deleted = (await deleteResp.json()) as { ok: boolean };
    expect(deleted.ok).toBe(true);
  });

  it('rejects folder create and delete requests for internal file-version storage', async () => {
    const projectId = `proj-file-version-folder-guard-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'File version folder guard',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createResp.status).toBe(200);

    const postResp = await fetch(`${baseUrl}/api/projects/${projectId}/folders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '.file-versions' }),
    });
    expect(postResp.status).toBe(400);

    const dataDir = process.env.OD_DATA_DIR;
    if (!dataDir) throw new Error('OD_DATA_DIR is required for daemon route tests');
    const versionRoot = path.join(dataDir, 'projects', projectId, '.file-versions');
    const marker = path.join(versionRoot, 'sentinel', 'manifest.json');
    await mkdir(path.dirname(marker), { recursive: true });
    await writeFile(marker, '{}');

    const deleteResp = await fetch(`${baseUrl}/api/projects/${projectId}/folders`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '.file-versions' }),
    });
    expect(deleteResp.status).toBe(400);
    expect((await stat(marker)).isFile()).toBe(true);
  });

  // PR #974: `fromTrustedPicker` is privileged the same way `baseDir`
  // is — only the HMAC-gated POST /api/import/folder may set it. POST
  // /api/projects (the generic create endpoint) and PATCH
  // /api/projects/:id must reject any client-supplied attempt to
  // acquire or flip the marker, otherwise a compromised renderer could
  // mark a previously-untrusted folder-imported project as trusted and
  // re-open the openPath bypass.
  it('rejects fromTrustedPicker on POST /api/projects', async () => {
    const projectId = `proj-trusted-${Date.now()}`;
    const resp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Smuggled trust',
        skillId: null,
        designSystemId: null,
        metadata: { kind: 'prototype', fromTrustedPicker: true },
      }),
    });
    expect(resp.status).toBe(400);
    const body = (await resp.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('BAD_REQUEST');
    expect(body.error?.message).toMatch(/fromTrustedPicker/i);
  });

  it('rejects orchestratorWorkspace on POST /api/projects', async () => {
    const projectId = `proj-orchestrator-create-${Date.now()}`;
    const resp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Smuggled scratch provenance',
        skillId: null,
        designSystemId: null,
        metadata: {
          kind: 'prototype',
          orchestratorWorkspace: {
            kind: 'scratch',
            sourceRef: 'main@abc123',
            writeback: 'external',
          },
        },
      }),
    });
    expect(resp.status).toBe(400);
    const body = (await resp.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('BAD_REQUEST');
    expect(body.error?.message).toMatch(/orchestratorWorkspace.*import\/folder/i);
  });

  it('rejects fromTrustedPicker on PATCH /api/projects/:id', async () => {
    // Create a vanilla native project, then try to PATCH the
    // trusted-picker marker onto it. The handler must refuse —
    // PATCHing privileged metadata fields is the same threat surface
    // as setting them on creation.
    const projectId = `proj-trusted-patch-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Native fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createResp.status).toBe(200);

    const patchResp = await fetch(`${baseUrl}/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ metadata: { kind: 'prototype', fromTrustedPicker: true } }),
    });
    expect(patchResp.status).toBe(400);
    const body = (await patchResp.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('BAD_REQUEST');
    expect(body.error?.message).toMatch(/fromTrustedPicker/i);
  });

  it('rejects valid orchestratorWorkspace on PATCH for OD-owned projects', async () => {
    const projectId = `proj-orchestrator-owned-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Native fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createResp.status).toBe(200);

    const patchResp = await fetch(`${baseUrl}/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        metadata: {
          kind: 'prototype',
          orchestratorWorkspace: {
            kind: 'scratch',
            sourceRef: 'main@abc123',
            writeback: 'external',
          },
        },
      }),
    });
    expect(patchResp.status).toBe(400);
    const body = (await patchResp.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('BAD_REQUEST');
    expect(body.error?.message).toMatch(/orchestratorWorkspace.*import\/folder/i);
  });

  it('rejects malformed orchestratorWorkspace on PATCH /api/projects/:id', async () => {
    const projectId = `proj-orchestrator-patch-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Native fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createResp.status).toBe(200);

    const patchResp = await fetch(`${baseUrl}/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        metadata: {
          kind: 'prototype',
          orchestratorWorkspace: {
            kind: 'scratch',
            source_reference: 'typo',
          },
        },
      }),
    });
    expect(patchResp.status).toBe(400);
    const body = (await patchResp.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('BAD_REQUEST');
    expect(body.error?.message).toMatch(/unsupported field: source_reference/i);
  });
  it('removes the development preview tab and fences stale tab writes', async () => {
    const projectId = `proj-preview-cleanup-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Preview cleanup fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createResp.status).toBe(200);
    const tabsUrl = `${baseUrl}/api/projects/${projectId}/tabs`;
    const previewTab = {
      id: '__browser__:dev-preview',
      label: 'Preview',
      url: 'http://127.0.0.1:4321',
    };
    const normalTab = { id: '__browser__:1', label: 'Browser' };
    const put = (state: Record<string, unknown>) => fetch(tabsUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(state),
    });

    expect((await put({
      tabs: ['index.html'],
      active: '__browser__:dev-preview',
      browserTabs: [previewTab, normalTab],
      developmentPreviewOpenedAt: 10,
    })).status).toBe(200);
    const cleanup = await fetch(`${tabsUrl}/remove-development-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestedAt: 100 }),
    });
    expect(cleanup.status).toBe(200);
    const cleaned = await cleanup.json() as {
      browserTabs?: Array<{ id: string }>;
      developmentPreviewCleanupAt?: number;
    };
    expect(cleaned.browserTabs?.map(tab => tab.id)).toEqual(['__browser__:1']);
    expect(cleaned.developmentPreviewCleanupAt).toBe(100);

    const stalePut = await put({
      tabs: ['index.html'],
      active: '__browser__:dev-preview',
      browserTabs: [previewTab, normalTab],
      developmentPreviewOpenedAt: 50,
    });
    expect(stalePut.status).toBe(200);
    expect(((await stalePut.json()) as { browserTabs?: Array<{ id: string }> })
      .browserTabs?.map(tab => tab.id)).toEqual(['__browser__:1']);

    const reopened = await put({
      tabs: ['index.html'],
      active: '__browser__:dev-preview',
      browserTabs: [previewTab, normalTab],
      developmentPreviewOpenedAt: 150,
    });
    expect(((await reopened.json()) as { browserTabs?: Array<{ id: string }> })
      .browserTabs?.map(tab => tab.id)).toContain('__browser__:dev-preview');

    const delayedCleanup = await fetch(`${tabsUrl}/remove-development-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestedAt: 120 }),
    });
    expect(((await delayedCleanup.json()) as { browserTabs?: Array<{ id: string }> })
      .browserTabs?.map(tab => tab.id)).toContain('__browser__:dev-preview');
  });
});

// ---------------------------------------------------------------------------
// Project locations routes: GET, PUT, scan, and project creation under an
// external project location.
// ---------------------------------------------------------------------------
describe('project locations routes', () => {
  let server: http.Server;
  let baseUrl: string;
  const tempDirs: string[] = [];

  beforeAll(async () => {
    const started = (await startServer({ port: 0, returnServer: true })) as {
      url: string;
      server: http.Server;
    };
    baseUrl = started.url;
    server = started.server;
  });

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  afterAll(() => {
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function makeTempDir(): string {
    const d = mkdtempSync(path.join(tmpdir(), 'od-proj-loc-routes-'));
    tempDirs.push(d);
    return d;
  }

  async function putProjectLocations(
    locations: Array<{ id?: string; name?: string; path: string }>,
  ): Promise<Response> {
    return fetch(`${baseUrl}/api/project-locations`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locations }),
    });
  }

  async function putAppConfig(config: Record<string, unknown>): Promise<Response> {
    return fetch(`${baseUrl}/api/app-config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    });
  }

  it('GET /api/project-locations returns built-in default plus empty external', async () => {
    const resp = await fetch(`${baseUrl}/api/project-locations`);
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { locations: Array<{ id: string; name: string; builtIn?: boolean; path: string }> };
    expect(body.locations).toHaveLength(1); // only default on fresh start
    const loc0 = body.locations[0]!;
    expect(loc0.id).toBe('default');
    expect(loc0.builtIn).toBe(true);
    expect(loc0.name).toBe('HiDesign projects');
  });

  it('PUT /api/project-locations creates external roots and GET returns them alongside default', async () => {
    const extDir = makeTempDir();
    const resp = await putProjectLocations([
      { id: 'ext-root', name: 'External', path: extDir },
    ]);
    expect(resp.status).toBe(200);
    const putBody = (await resp.json()) as { locations: Array<{ id: string; builtIn?: boolean; path: string }> };
    expect(putBody.locations).toHaveLength(2);
    const putLoc0 = putBody.locations[0]!;
    const putLoc1 = putBody.locations[1]!;
    expect(putLoc0.id).toBe('default');
    expect(putLoc1.id).toBe('ext-root');
    expect(putLoc1.path).toBe(await realpath(extDir));

    // GET returns the same
    const getResp = await fetch(`${baseUrl}/api/project-locations`);
    expect(getResp.status).toBe(200);
    const getBody = (await getResp.json()) as { locations: Array<{ id: string; builtIn?: boolean; path: string }> };
    expect(getBody.locations).toHaveLength(2);
    const getLoc0 = getBody.locations[0]!;
    const getLoc1 = getBody.locations[1]!;
    expect(getLoc0.id).toBe('default');
    expect(getLoc1.id).toBe('ext-root');
  });

  it('POST /api/project-locations/scan returns empty result when no manifests found', async () => {
    const extDir = makeTempDir();
    await putProjectLocations([{ id: 'empty-ext', name: 'Empty', path: extDir }]);

    const scanResp = await fetch(`${baseUrl}/api/project-locations/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(scanResp.status).toBe(200);
    const body = (await scanResp.json()) as {
      scanned: number;
      imported: unknown[];
      existing: string[];
      skipped: unknown[];
    };
    expect(body.scanned).toBe(0);
    expect(body.imported).toEqual([]);
  });

  it('POST /api/project-locations/scan imports manifest-backed project and skips on re-scan', async () => {
    const extDir = makeTempDir();
    // Create a project directory with a valid manifest
    const projectDir = path.join(extDir, 'scan-test-proj');
    const odDir = path.join(projectDir, '.open-design');
    await mkdir(odDir, { recursive: true });
    const manifest = {
      schemaVersion: 1 as const,
      id: 'scan-test-proj',
      name: 'Scanned Project',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      skillId: null,
      designSystemId: null,
    };
    await writeFile(
      path.join(projectDir, '.open-design', 'project.json'),
      JSON.stringify(manifest, null, 2),
      'utf8',
    );

    // Register the location
    await putProjectLocations([{ id: 'scan-ext', name: 'Scan External', path: extDir }]);

    // First scan: should import
    const scan1 = await fetch(`${baseUrl}/api/project-locations/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(scan1.status).toBe(200);
    const body1 = (await scan1.json()) as {
      scanned: number;
      imported: Array<{ id: string; name: string; metadata?: { baseDir?: string; importedFrom?: string } }>;
      existing: string[];
      skipped: unknown[];
    };
    expect(body1.scanned).toBeGreaterThanOrEqual(1);
    expect(body1.imported).toHaveLength(1);
    const imported0 = body1.imported[0]!;
    expect(imported0.id).toBe('scan-test-proj');
    expect(imported0.name).toBe('Scanned Project');
    // The imported project should have metadata pointing at the external dir
    // (ensureProjectLocation calls realpath which resolves /var -> /private/var on macOS)
    expect(imported0.metadata?.baseDir).toBe(await realpath(projectDir));
    expect(imported0.metadata?.importedFrom).toBe('project-location');
    expect(body1.existing).toEqual([]);

    // Second scan: project already exists, should be in "existing"
    const scan2 = await fetch(`${baseUrl}/api/project-locations/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(scan2.status).toBe(200);
    const body2 = (await scan2.json()) as {
      scanned: number;
      imported: unknown[];
      existing: string[];
    };
    expect(body2.imported).toEqual([]);
    expect(body2.existing).toEqual(['scan-test-proj']);
  });

  it('POST /api/projects with projectLocationId creates project under external root and writes .open-design/project.json', async () => {
    const extDir = makeTempDir();
    // Register an external location
    await putProjectLocations([{ id: 'create-ext', name: 'Create External', path: extDir }]);

    const projectId = `ext-proj-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'External Project',
        skillId: null,
        designSystemId: null,
        projectLocationId: 'create-ext',
      }),
    });
    expect(createResp.status).toBe(200);
    const createBody = (await createResp.json()) as {
      project: { id: string; metadata?: { baseDir?: string; importedFrom?: string; projectLocationId?: string } };
    };
    expect(createBody.project.id).toBe(projectId);
    expect(createBody.project.metadata?.importedFrom).toBe('project-location');
    expect(createBody.project.metadata?.projectLocationId).toBe('create-ext');

    // The project should be under <extDir>/<projectId> (ensureProjectLocation realpaths)
    const expectedProjectDir = await realpath(path.join(extDir, projectId));
    expect(createBody.project.metadata?.baseDir).toBe(expectedProjectDir);

    // Verify .open-design/project.json was written
    const manifestPath = path.join(expectedProjectDir, '.open-design', 'project.json');
    const manifestRaw = await import('node:fs/promises').then((m) => m.readFile(manifestPath, 'utf8'));
    const manifest = JSON.parse(manifestRaw);
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.id).toBe(projectId);
    expect(manifest.name).toBe('External Project');

    // GET /api/projects/:id resolvedDir equals the external project dir
    const detailResp = await fetch(`${baseUrl}/api/projects/${projectId}`);
    expect(detailResp.status).toBe(200);
    const detail = (await detailResp.json()) as { resolvedDir: string };
    expect(detail.resolvedDir).toBe(expectedProjectDir);
  });

  it('POST /api/projects uses the configured default project location when no location is supplied', async () => {
    const extDir = makeTempDir();
    const locationId = 'default-create-location';
    await putProjectLocations([{ id: locationId, name: 'Default External', path: extDir }]);
    const cfgResp = await putAppConfig({ defaultProjectLocationId: locationId });
    expect(cfgResp.status).toBe(200);

    const projectId = `default-location-project-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Default location project',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createResp.status).toBe(200);
    const body = (await createResp.json()) as {
      project: { metadata?: { baseDir?: string; projectLocationId?: string; importedFrom?: string } };
    };
    expect(body.project.metadata?.projectLocationId).toBe(locationId);
    expect(body.project.metadata?.importedFrom).toBe('project-location');
    expect(body.project.metadata?.baseDir).toBe(await realpath(path.join(extDir, projectId)));

    await putAppConfig({ defaultProjectLocationId: null });
    await putProjectLocations([]);
  });

  it('POST /api/projects falls back to built-in storage when configured default location is unavailable', async () => {
    await putProjectLocations([]);
    const cfgResp = await putAppConfig({ defaultProjectLocationId: 'missing-location' });
    expect(cfgResp.status).toBe(200);

    const projectId = `missing-default-project-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Missing default project',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createResp.status).toBe(200);
    const body = (await createResp.json()) as {
      project: { metadata?: { baseDir?: string; projectLocationId?: string } };
    };
    expect(body.project.metadata?.baseDir).toBeUndefined();
    expect(body.project.metadata?.projectLocationId).toBeUndefined();

    await putAppConfig({ defaultProjectLocationId: null });
  });

  it('PATCH /api/projects/:id preserves project-location provenance with baseDir', async () => {
    const extDir = makeTempDir();
    await putProjectLocations([{ id: 'patch-ext', name: 'Patch External', path: extDir }]);

    const projectId = `ext-patch-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Patch External Project',
        projectLocationId: 'patch-ext',
      }),
    });
    expect(createResp.status).toBe(200);
    const createBody = (await createResp.json()) as {
      project: { metadata?: { baseDir?: string; importedFrom?: string; projectLocationId?: string } };
    };

    const patchResp = await fetch(`${baseUrl}/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ metadata: { kind: 'prototype', skipDiscoveryBrief: true } }),
    });
    expect(patchResp.status).toBe(200);
    const patchBody = (await patchResp.json()) as {
      project: { metadata?: { baseDir?: string; importedFrom?: string; projectLocationId?: string; skipDiscoveryBrief?: boolean } };
    };
    expect(patchBody.project.metadata?.baseDir).toBe(createBody.project.metadata?.baseDir);
    expect(patchBody.project.metadata?.importedFrom).toBe('project-location');
    expect(patchBody.project.metadata?.projectLocationId).toBe('patch-ext');
    expect(patchBody.project.metadata?.skipDiscoveryBrief).toBe(true);
  });

  it('PATCH /api/projects/:id rejects metadata null for project-location projects', async () => {
    const extDir = makeTempDir();
    await putProjectLocations([{ id: 'patch-null-ext', name: 'Patch Null External', path: extDir }]);

    const projectId = `ext-patch-null-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Patch Null External Project',
        projectLocationId: 'patch-null-ext',
      }),
    });
    expect(createResp.status).toBe(200);

    const patchResp = await fetch(`${baseUrl}/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ metadata: null }),
    });
    expect(patchResp.status).toBe(400);
    const patchBody = (await patchResp.json()) as { error?: { code?: string; message?: string } };
    expect(patchBody.error?.code).toBe('BAD_REQUEST');
    expect(patchBody.error?.message).toMatch(/metadata cannot be cleared/i);
  });

  it('POST /api/projects with unknown projectLocationId returns 400', async () => {
    const projectId = `bad-loc-${Date.now()}`;
    const resp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Bad Location Project',
        projectLocationId: 'nonexistent-location-id',
      }),
    });
    expect(resp.status).toBe(400);
    const body = (await resp.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('BAD_REQUEST');
    expect(body.error?.message).toMatch(/project location/i);
  });

  it('POST /api/projects ignores a retired designSystemId and creates the external task folder', async () => {
    const extDir = makeTempDir();
    await putProjectLocations([{ id: 'retired-ds-ext', name: 'Retired DS External', path: extDir }]);

    const projectId = `retired-ds-${Date.now()}`;
    // Standalone design systems were retired: an older client may still send
    // a stale id, but it must not be bound or block task creation.
    const resp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Retired design system project',
        designSystemId: `missing-design-system-${Date.now()}`,
        projectLocationId: 'retired-ds-ext',
      }),
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { project: { designSystemId: string | null } };
    expect(body.project.designSystemId).toBeNull();
    expect((await stat(path.join(extDir, projectId))).isDirectory()).toBe(true);
  });

  it('PUT /api/project-locations rejects non-array locations body', async () => {
    const resp = await fetch(`${baseUrl}/api/project-locations`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locations: 'not-an-array' }),
    });
    expect(resp.status).toBe(400);
    const body = (await resp.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe('BAD_REQUEST');
  });

  // -----------------------------------------------------------------------
  // Security boundaries — see #451 (project-locations) for context.
  // -----------------------------------------------------------------------

  it('POST /api/projects with projectLocationId rejects unsafe id "."', async () => {
    const extDir = makeTempDir();
    await putProjectLocations([{ id: 'sec-ext', name: 'Security External', path: extDir }]);

    const resp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: '.',
        name: 'Dot Project',
        projectLocationId: 'sec-ext',
      }),
    });
    expect(resp.status).toBe(400);
    const body = (await resp.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('BAD_REQUEST');
    expect(body.error?.message).toMatch(/invalid project id/i);
  });

  it('POST /api/projects with projectLocationId rejects unsafe id ".."', async () => {
    const extDir = makeTempDir();
    await putProjectLocations([{ id: 'sec-ext2', name: 'Security External 2', path: extDir }]);

    const resp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: '..',
        name: 'DotDot Project',
        projectLocationId: 'sec-ext2',
      }),
    });
    expect(resp.status).toBe(400);
    const body = (await resp.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('BAD_REQUEST');
    expect(body.error?.message).toMatch(/invalid project id/i);
  });

  it('POST /api/projects with projectLocationId rejects when target path already exists as a symlink', async () => {
    const extDir = makeTempDir();
    await putProjectLocations([{ id: 'sym-ext', name: 'Symlink External', path: extDir }]);

    const projectId = `symlink-proj-${Date.now()}`;
    const realTargetDir = path.join(extDir, 'real-target');
    await mkdir(realTargetDir, { recursive: true });

    // Pre-create a symlink at <extDir>/<projectId> pointing to another directory
    const symlinkPath = path.join(extDir, projectId);
    // A directory symlink needs a Windows privilege; a junction is the
    // equivalent reparse point and must be rejected the same way.
    await symlink(realTargetDir, symlinkPath, process.platform === 'win32' ? 'junction' : 'dir');

    const resp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Symlink Project',
        projectLocationId: 'sym-ext',
      }),
    });
    expect(resp.status).toBe(400);
    const body = (await resp.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('BAD_REQUEST');
  });

  it('POST /api/projects reports PROJECT_LOCATION_UNAVAILABLE when the task folder already exists', async () => {
    const extDir = makeTempDir();
    await putProjectLocations([{ id: 'existing-ext', name: 'Existing External', path: extDir }]);

    const projectId = `existing-location-${Date.now()}`;
    // A leftover task folder with the same id must not surface as a raw
    // filesystem error: the request fails with a stable, actionable code and
    // leaves no project row behind.
    await mkdir(path.join(extDir, projectId), { recursive: true });

    const resp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Existing Location Project',
        projectLocationId: 'existing-ext',
      }),
    });
    expect(resp.status).toBe(400);
    const body = (await resp.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('PROJECT_LOCATION_UNAVAILABLE');
    expect(body.error?.message).toMatch(/already exists/i);

    const detailResp = await fetch(`${baseUrl}/api/projects/${projectId}`);
    expect(detailResp.status).toBe(404);
  });

  it('PUT /api/project-locations rejects a root overlapping the daemon projects dir', async () => {
    const dataDir = process.env.OD_DATA_DIR;
    if (!dataDir) throw new Error('OD_DATA_DIR required for daemon route tests');
    const projectsDir = path.join(dataDir, 'projects');

    const canonicalProjectsDir = await realpath(projectsDir);

    const resp = await putProjectLocations([
      { id: 'overlap-projects', name: 'Overlap Projects', path: canonicalProjectsDir },
    ]);

    expect(resp.status).toBe(400);
    const body = (await resp.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('BAD_REQUEST');
    expect(body.error?.message).toMatch(/cannot overlap|daemon data/i);
  });

  it('PUT /api/project-locations rejects filesystem root "/" via isBlocked check', async () => {
    // isBlocked in linked-dirs.ts rejects the filesystem root.
    const resp = await putProjectLocations([
      { id: 'root-loc', name: 'Root', path: '/' },
    ]);
    expect(resp.status).toBe(400);
    const body = (await resp.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('BAD_REQUEST');
  });

  it('app-config bypass: PUT /api/app-config persists invalid path but GET /api/project-locations does not expose it', async () => {
    // Persist a projectLocations entry with a system-protected path ('/') via
    // the generic PUT /api/app-config route, which only validates format, not
    // safety. The GET /api/project-locations route must filter it out because
    // configuredProjectLocations() runs validateLinkedDirs + locationOverlapsDaemonData.
    const appCfgResp = await fetch(`${baseUrl}/api/app-config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectLocations: [
          { id: 'bad-root', name: 'Bad Root', path: '/' },
        ],
      }),
    });
    expect(appCfgResp.status).toBe(200);

    // Verify the persisted config (read back) contains the entry (format validation passed)
    const readCfgResp = await fetch(`${baseUrl}/api/app-config`);
    expect(readCfgResp.status).toBe(200);
    const cfgBody = (await readCfgResp.json()) as {
      config: { projectLocations?: Array<{ id: string; path: string }> };
    };
    // The entry was normalized and persisted
    const locs = cfgBody.config.projectLocations;
    expect(locs).toBeDefined();
    expect(locs!.length).toBeGreaterThanOrEqual(1);

    // But GET /api/project-locations must NOT expose it
    const locResp = await fetch(`${baseUrl}/api/project-locations`);
    expect(locResp.status).toBe(200);
    const locBody = (await locResp.json()) as {
      locations: Array<{ id: string }>;
    };
    const ids = locBody.locations.map((l) => l.id);
    expect(ids).toContain('default'); // built-in always present
    // The invalid location must not appear
    expect(ids).not.toContain('bad-root');

    // Clean up: remove the invalid projectLocations
    await fetch(`${baseUrl}/api/app-config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectLocations: [] }),
    });
  });

  it('app-config bypass: POST /api/projects with invalid persisted root id returns 400 unknown project location', async () => {
    // Persist a projectLocations entry with '/' via app-config.
    // The auto-generated id follows the loc_<base64url> pattern.
    const appCfgResp = await fetch(`${baseUrl}/api/app-config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectLocations: [
          { id: 'evil-root', name: 'Evil Root', path: '/' },
        ],
      }),
    });
    expect(appCfgResp.status).toBe(200);

    // Try to create a project under this location id. Since configuredProjectLocations
    // filters it, the lookup returns nothing → 400 "unknown project location".
    const projectId = `evil-proj-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Evil Project',
        projectLocationId: 'evil-root',
      }),
    });
    expect(createResp.status).toBe(400);
    const body = (await createResp.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('BAD_REQUEST');
    expect(body.error?.message).toMatch(/unknown project location/i);

    // Clean up
    await fetch(`${baseUrl}/api/app-config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectLocations: [] }),
    });
  });

  it('removing an external location hides its projects but preserves DB history and disk files for re-scan', async () => {
    const extDir = makeTempDir();
    const locationId = 'unreg-loc';
    await putProjectLocations([{ id: locationId, name: 'Unreg External', path: extDir }]);

    // Create a project under this external location
    const projectId = `unreg-proj-${Date.now()}`;
    const createResp = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Project To Unregister',
        skillId: null,
        designSystemId: null,
        projectLocationId: locationId,
      }),
    });
    expect(createResp.status).toBe(200);
    const createBody = (await createResp.json()) as {
      project: { id: string };
      conversationId: string;
    };
    expect(createBody.project.id).toBe(projectId);

    const messageId = `msg-${Date.now()}`;
    const messageResp = await fetch(`${baseUrl}/api/projects/${projectId}/conversations/${createBody.conversationId}/messages/${messageId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        role: 'user',
        content: 'restore this conversation after location re-add',
      }),
    });
    expect(messageResp.status).toBe(200);

    // Confirm the project is listed
    const listBefore = await fetch(`${baseUrl}/api/projects`);
    expect(listBefore.status).toBe(200);
    const beforeBody = (await listBefore.json()) as { projects: Array<{ id: string }> };
    expect(beforeBody.projects.some((p) => p.id === projectId)).toBe(true);

    // The project directory and manifest should exist on disk
    const expectedProjectDir = await realpath(path.join(extDir, projectId));
    const manifestPath = path.join(expectedProjectDir, '.open-design', 'project.json');
    const manifestBefore = await readFile(manifestPath, 'utf8');
    expect(JSON.parse(manifestBefore).id).toBe(projectId);

    // Remove the external location: PUT empty locations so the location is dropped.
    // This is an unmount/hide operation, not a destructive project delete.
    const removeResp = await putProjectLocations([]);
    expect(removeResp.status).toBe(200);
    const removeBody = (await removeResp.json()) as {
      locations: Array<{ id: string }>;
      removedProjectIds?: string[];
    };
    // The response must include removedProjectIds with our project
    expect(removeBody.removedProjectIds).toBeDefined();
    expect(removeBody.removedProjectIds).toContain(projectId);
    // Only the built-in default location should remain
    expect(removeBody.locations).toHaveLength(1);
    expect(removeBody.locations[0]!.id).toBe('default');

    // The project should no longer appear in GET /api/projects
    const listAfter = await fetch(`${baseUrl}/api/projects`);
    expect(listAfter.status).toBe(200);
    const afterBody = (await listAfter.json()) as { projects: Array<{ id: string }> };
    expect(afterBody.projects.some((p) => p.id === projectId)).toBe(false);

    // GET /api/projects/:id should return 404 while the location is unmounted.
    const detailResp = await fetch(`${baseUrl}/api/projects/${projectId}`);
    expect(detailResp.status).toBe(404);

    // The on-disk project directory and manifest must still be intact
    const manifestAfter = await readFile(manifestPath, 'utf8');
    expect(JSON.parse(manifestAfter).id).toBe(projectId);

    // Re-add the same base and scan: the existing DB row should be revealed,
    // not recreated from only the manifest, so conversation history survives.
    await putProjectLocations([{ id: locationId, name: 'Unreg External', path: extDir }]);
    const scanResp = await fetch(`${baseUrl}/api/project-locations/scan`, { method: 'POST' });
    expect(scanResp.status).toBe(200);
    const scanBody = (await scanResp.json()) as { imported: Array<{ id: string }>; existing: string[] };
    expect(scanBody.imported.some((p) => p.id === projectId)).toBe(false);
    expect(scanBody.existing).toContain(projectId);

    const listReadded = await fetch(`${baseUrl}/api/projects`);
    expect(listReadded.status).toBe(200);
    const readdedBody = (await listReadded.json()) as { projects: Array<{ id: string }> };
    expect(readdedBody.projects.some((p) => p.id === projectId)).toBe(true);

    const messagesResp = await fetch(`${baseUrl}/api/projects/${projectId}/conversations/${createBody.conversationId}/messages`);
    expect(messagesResp.status).toBe(200);
    const messagesBody = (await messagesResp.json()) as { messages: Array<{ id: string; content: string }> };
    expect(messagesBody.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: messageId,
          content: 'restore this conversation after location re-add',
        }),
      ]),
    );
  });

  // Linked directories are read-only reference code by default. Write access
  // is the user's explicit decision, pressed in the web chat: the browser may
  // grant it here, a run token may not, and the generic create/patch metadata
  // surface never can.
  describe('POST /api/projects/:id/linked-dir-access', () => {
    let projectSeq = 0;

    type LinkedDirMetadata = {
      linkedDirs?: string[];
      linkedWritableDirs?: string[];
    };

    // The enclosing locations suite only exposes `makeTempDir`; these cases
    // talk about linked folders, so keep the folder-named alias local.
    function makeFolder(): string {
      return makeTempDir();
    }

    // The pending-request store is module-level and shared with every other
    // suite in this vitest pool, so each case starts and ends with it empty.
    beforeEach(() => {
      resetLinkedDirAccessRequestsForTests();
    });

    afterEach(() => {
      resetLinkedDirAccessRequestsForTests();
    });

    async function createProject(metadata: Record<string, unknown> = {}): Promise<string> {
      const projectId = `proj-linked-access-${Date.now()}-${projectSeq++}`;
      const resp = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: projectId,
          name: 'Linked dir access',
          metadata: { kind: 'prototype', ...metadata },
        }),
      });
      expect(resp.status).toBe(200);
      return projectId;
    }

    function setAccess(
      projectId: string,
      body: unknown,
      headers: Record<string, string> = {},
    ) {
      return fetch(`${baseUrl}/api/projects/${projectId}/linked-dir-access`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
    }

    async function readMetadata(projectId: string): Promise<LinkedDirMetadata> {
      const resp = await fetch(`${baseUrl}/api/projects/${projectId}`);
      expect(resp.status).toBe(200);
      const body = (await resp.json()) as { project?: { metadata?: LinkedDirMetadata } };
      return body.project?.metadata ?? {};
    }

    function patchMetadata(projectId: string, metadata: Record<string, unknown>) {
      return fetch(`${baseUrl}/api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ metadata }),
      });
    }

    it('grants write access to a linked dir when the user asks', async () => {
      const dir = makeFolder();
      const canonical = await realpath(dir);
      const projectId = await createProject({ linkedDirs: [dir] });

      const resp = await setAccess(projectId, { dir, writable: true });

      expect(resp.status).toBe(200);
      const body = (await resp.json()) as { project?: { metadata?: LinkedDirMetadata } };
      expect(body.project?.metadata?.linkedWritableDirs).toEqual([canonical]);
      expect(body.project?.metadata?.linkedDirs).toContain(canonical);
    });

    it('links an unlinked dir when the user grants write access to it', async () => {
      // Designating a folder as the working directory is the authorization, so
      // a directory that was never linked still becomes linked and writable.
      const dir = makeFolder();
      const canonical = await realpath(dir);
      const projectId = await createProject();

      const resp = await setAccess(projectId, { dir, writable: true });

      expect(resp.status).toBe(200);
      const metadata = await readMetadata(projectId);
      expect(metadata.linkedDirs).toEqual([canonical]);
      expect(metadata.linkedWritableDirs).toEqual([canonical]);
    });

    it('revokes write access without a token and keeps the directory linked', async () => {
      const dir = makeFolder();
      const canonical = await realpath(dir);
      const projectId = await createProject({ linkedDirs: [dir] });
      const granted = await setAccess(projectId, { dir, writable: true });
      expect(granted.status).toBe(200);

      const resp = await setAccess(projectId, { dir, writable: false });

      expect(resp.status).toBe(200);
      const body = (await resp.json()) as { project?: { metadata?: LinkedDirMetadata } };
      expect(body.project?.metadata?.linkedWritableDirs).toBeUndefined();
      expect(body.project?.metadata?.linkedDirs).toContain(canonical);
    });

    it('refuses a grant that a run token asks for', async () => {
      const dir = makeFolder();
      const projectId = await createProject({ linkedDirs: [dir] });

      const resp = await setAccess(
        projectId,
        { dir, writable: true },
        { authorization: 'Bearer odtt_fake-run-token' },
      );

      expect(resp.status).toBe(403);
      const body = (await resp.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe('TOOL_OPERATION_DENIED');
      expect((await readMetadata(projectId)).linkedWritableDirs).toBeUndefined();
    });

    it('rejects malformed requests and unknown projects', async () => {
      const dir = makeFolder();
      const projectId = await createProject({ linkedDirs: [dir] });

      const missingDir = await setAccess(projectId, { writable: true });
      expect(missingDir.status).toBe(400);
      expect(((await missingDir.json()) as { error?: { code?: string } }).error?.code)
        .toBe('BAD_REQUEST');

      const badFlag = await setAccess(projectId, { dir, writable: 'yes' });
      expect(badFlag.status).toBe(400);
      expect(((await badFlag.json()) as { error?: { code?: string } }).error?.code)
        .toBe('BAD_REQUEST');

      const missingDirOnDisk = await setAccess(projectId, {
        dir: path.join(dir, 'missing'),
        writable: true,
      });
      expect(missingDirOnDisk.status).toBe(400);
      expect(((await missingDirOnDisk.json()) as { error?: { code?: string } }).error?.code)
        .toBe('INVALID_LINKED_DIR');

      const unknownProject = await setAccess('proj-does-not-exist', { dir, writable: false });
      expect(unknownProject.status).toBe(404);
    });

    it('rejects metadata.linkedWritableDirs on POST /api/projects', async () => {
      const dir = makeFolder();
      const projectId = `proj-linked-access-create-${Date.now()}`;

      const resp = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: projectId,
          name: 'Self-granted write access',
          metadata: {
            kind: 'prototype',
            linkedDirs: [dir],
            linkedWritableDirs: [dir],
          },
        }),
      });

      expect(resp.status).toBe(400);
      const body = (await resp.json()) as { error?: { code?: string; message?: string } };
      expect(body.error?.code).toBe('BAD_REQUEST');
      expect(body.error?.message).toMatch(/linkedWritableDirs/);
      const detail = await fetch(`${baseUrl}/api/projects/${projectId}`);
      expect(detail.status).toBe(404);
    });

    it('rejects a PATCH that changes linkedWritableDirs', async () => {
      const dir = makeFolder();
      const otherDir = makeFolder();
      const canonical = await realpath(dir);
      const projectId = await createProject({ linkedDirs: [dir] });
      expect((await setAccess(projectId, { dir, writable: true })).status).toBe(200);

      const clear = await patchMetadata(projectId, {
        kind: 'prototype',
        linkedDirs: [dir],
        linkedWritableDirs: [],
      });
      expect(clear.status).toBe(400);
      expect(((await clear.json()) as { error?: { code?: string; message?: string } }).error?.message)
        .toMatch(/linkedWritableDirs/);

      const widen = await patchMetadata(projectId, {
        kind: 'prototype',
        linkedDirs: [dir, otherDir],
        linkedWritableDirs: [canonical, await realpath(otherDir)],
      });
      expect(widen.status).toBe(400);

      expect((await readMetadata(projectId)).linkedWritableDirs).toEqual([canonical]);
    });

    it('keeps stored grants when a PATCH re-spreads, omits, or unlinks them', async () => {
      const dir = makeFolder();
      const otherDir = makeFolder();
      const canonical = await realpath(dir);
      const otherCanonical = await realpath(otherDir);
      const projectId = await createProject({ linkedDirs: [dir] });
      expect((await setAccess(projectId, { dir, writable: true })).status).toBe(200);

      // `updateProject` replaces metadata wholesale, so a patch that simply
      // omits the grants must not erase what the user authorized.
      const omitted = await patchMetadata(projectId, { kind: 'prototype', linkedDirs: [dir] });
      expect(omitted.status).toBe(200);
      expect(((await omitted.json()) as { project?: { metadata?: LinkedDirMetadata } })
        .project?.metadata?.linkedWritableDirs).toEqual([canonical]);

      // A client that re-spreads the whole metadata object keeps its grants.
      const respread = await patchMetadata(projectId, {
        kind: 'prototype',
        linkedDirs: [dir],
        linkedWritableDirs: [canonical],
      });
      expect(respread.status).toBe(200);
      expect(((await respread.json()) as { project?: { metadata?: LinkedDirMetadata } })
        .project?.metadata?.linkedWritableDirs).toEqual([canonical]);

      // Unlinking the directory does not retire the grant: the whitelist is
      // per directory, and run time only honours grants whose directory is
      // currently linked.
      const unlinked = await patchMetadata(projectId, {
        kind: 'prototype',
        linkedDirs: [otherDir],
      });
      expect(unlinked.status).toBe(200);
      const unlinkedBody = (await unlinked.json()) as { project?: { metadata?: LinkedDirMetadata } };
      expect(unlinkedBody.project?.metadata?.linkedDirs).toEqual([otherCanonical]);
      expect(unlinkedBody.project?.metadata?.linkedWritableDirs).toEqual([canonical]);

      // Re-linking the whitelisted directory restores write access without a
      // second grant: the user already authorized exactly this directory.
      const relinked = await patchMetadata(projectId, {
        kind: 'prototype',
        linkedDirs: [dir, otherDir],
      });
      expect(relinked.status).toBe(200);
      const relinkedBody = (await relinked.json()) as { project?: { metadata?: LinkedDirMetadata } };
      expect(relinkedBody.project?.metadata?.linkedWritableDirs).toEqual([canonical]);

      // Revoking is the one way out of the whitelist, and it needs no token.
      expect((await setAccess(projectId, { dir, writable: false })).status).toBe(200);
      expect((await readMetadata(projectId)).linkedWritableDirs).toBeUndefined();
    });

    // An agent (or a person at the CLI) can only ASK: the request waits here
    // until the user presses the confirmation button in the chat, and that
    // answer is the only thing that writes the whitelist entry.
    describe.skipIf(process.platform === 'win32')('linked-dir access requests', () => {
      type RequestBody = {
        requestId: string;
        dir: string;
        canonicalDir: string;
        reason: string | null;
        source: string;
        status: string;
      };

      function requestsUrl(projectId: string): string {
        return `${baseUrl}/api/projects/${projectId}/linked-dir-access-requests`;
      }

      function createRequest(
        projectId: string,
        body: unknown,
        headers: Record<string, string> = {},
      ) {
        return fetch(requestsUrl(projectId), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify(body),
        });
      }

      function resolveRequest(
        projectId: string,
        requestId: string,
        approve: boolean,
        headers: Record<string, string> = {},
      ) {
        return fetch(`${requestsUrl(projectId)}/${requestId}/resolve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ approve }),
        });
      }

      async function pendingRequests(projectId: string): Promise<RequestBody[]> {
        const resp = await fetch(requestsUrl(projectId));
        expect(resp.status).toBe(200);
        const body = (await resp.json()) as { requests: RequestBody[] };
        return body.requests;
      }

      it('parks a request and grants only when the user approves it', async () => {
        const dir = makeFolder();
        const canonical = await realpath(dir);
        const projectId = await createProject({ linkedDirs: [dir] });

        const created = await createRequest(projectId, { dir, reason: 'fix the failing test' });
        expect(created.status).toBe(200);
        const createdBody = (await created.json()) as {
          request: RequestBody | null;
          alreadyGranted: boolean;
        };
        expect(createdBody.alreadyGranted).toBe(false);
        expect(createdBody.request?.status).toBe('pending');
        expect(createdBody.request?.source).toBe('cli');
        expect(createdBody.request?.canonicalDir).toBe(canonical);
        expect(createdBody.request?.reason).toBe('fix the failing test');
        // Nothing is granted while the question is waiting.
        expect((await readMetadata(projectId)).linkedWritableDirs).toBeUndefined();

        const requestId = createdBody.request!.requestId;
        expect((await pendingRequests(projectId)).map((r) => r.requestId)).toEqual([requestId]);

        const single = await fetch(`${requestsUrl(projectId)}/${requestId}`);
        expect(single.status).toBe(200);
        expect(((await single.json()) as { request: RequestBody }).request.requestId).toBe(requestId);

        const resolved = await resolveRequest(projectId, requestId, true);
        expect(resolved.status).toBe(200);
        const resolvedBody = (await resolved.json()) as {
          request: RequestBody;
          project?: { metadata?: LinkedDirMetadata };
        };
        expect(resolvedBody.request.status).toBe('approved');
        expect(resolvedBody.project?.metadata?.linkedWritableDirs).toEqual([canonical]);

        expect(await pendingRequests(projectId)).toEqual([]);

        // The chat can load the decision even after the in-memory prompts are cleared.
        resetLinkedDirAccessRequestsForTests();
        const history = await fetch(requestsUrl(projectId));
        expect(history.status).toBe(200);
        expect(await history.json()).toEqual({
          requests: [],
          decisions: [expect.objectContaining({ requestId, status: 'approved', resolvedAt: expect.any(Number) })],
        });
        const recorded = await fetch(`${requestsUrl(projectId)}/${requestId}`);
        expect(recorded.status).toBe(200);
        expect((await recorded.json() as { request: RequestBody }).request.status).toBe('approved');
      });

      it('grants nothing when the user denies the request', async () => {
        const dir = makeFolder();
        const projectId = await createProject({ linkedDirs: [dir] });
        const created = await createRequest(projectId, { dir });
        const { request } = (await created.json()) as { request: RequestBody };

        const resolved = await resolveRequest(projectId, request.requestId, false);
        expect(resolved.status).toBe(200);
        expect(((await resolved.json()) as { request: RequestBody }).request.status).toBe('denied');
        expect((await readMetadata(projectId)).linkedWritableDirs).toBeUndefined();
        expect(await pendingRequests(projectId)).toEqual([]);
      });

      it('answers one request only once', async () => {
        const dir = makeFolder();
        const projectId = await createProject({ linkedDirs: [dir] });
        const created = await createRequest(projectId, { dir });
        const { request } = (await created.json()) as { request: RequestBody };

        expect((await resolveRequest(projectId, request.requestId, true)).status).toBe(200);
        expect((await resolveRequest(projectId, request.requestId, false)).status).toBe(409);
        expect((await resolveRequest(projectId, 'no-such-request', true)).status).toBe(404);
      });

      it('does not ask again once the directory is whitelisted', async () => {
        const dir = makeFolder();
        const projectId = await createProject({ linkedDirs: [dir] });
        expect((await setAccess(projectId, { dir, writable: true })).status).toBe(200);

        const created = await createRequest(projectId, { dir });
        expect(created.status).toBe(200);
        const body = (await created.json()) as {
          request: RequestBody | null;
          alreadyGranted: boolean;
        };
        expect(body.alreadyGranted).toBe(true);
        expect(body.request).toBeNull();
        expect(await pendingRequests(projectId)).toEqual([]);
      });

      it('joins a second requester to the pending question', async () => {
        const dir = makeFolder();
        const projectId = await createProject({ linkedDirs: [dir] });
        const first = await createRequest(projectId, { dir, reason: 'first' });
        const second = await createRequest(projectId, { dir, reason: 'second' });

        const firstBody = (await first.json()) as { request: RequestBody };
        const secondBody = (await second.json()) as { request: RequestBody };
        expect(secondBody.request.requestId).toBe(firstBody.request.requestId);
        expect(await pendingRequests(projectId)).toHaveLength(1);
      });

      it('refuses to let a run token answer its own request', async () => {
        const dir = makeFolder();
        const projectId = await createProject({ linkedDirs: [dir] });
        const created = await createRequest(projectId, { dir });
        const { request } = (await created.json()) as { request: RequestBody };

        const resolved = await resolveRequest(projectId, request.requestId, true, {
          authorization: 'Bearer odtt_fake-run-token',
        });

        expect(resolved.status).toBe(403);
        const body = (await resolved.json()) as { error?: { code?: string } };
        expect(body.error?.code).toBe('TOOL_OPERATION_DENIED');
        expect((await readMetadata(projectId)).linkedWritableDirs).toBeUndefined();
        // The question is still waiting for the user.
        expect(await pendingRequests(projectId)).toHaveLength(1);
      });

      it('rejects a request for a directory that cannot be granted', async () => {
        const dir = makeFolder();
        const projectId = await createProject({ linkedDirs: [dir] });

        const missing = await createRequest(projectId, { dir: path.join(dir, 'missing') });
        expect(missing.status).toBe(400);
        expect(((await missing.json()) as { error?: { code?: string } }).error?.code)
          .toBe('INVALID_LINKED_DIR');

        const noDir = await createRequest(projectId, { reason: 'no directory' });
        expect(noDir.status).toBe(400);
        expect(((await noDir.json()) as { error?: { code?: string } }).error?.code)
          .toBe('BAD_REQUEST');
        expect(await pendingRequests(projectId)).toEqual([]);
      });
    });

    describe.runIf(process.platform === 'win32')('Windows linked-dir access requests', () => {
      function requestsUrl(projectId: string): string {
        return `${baseUrl}/api/projects/${projectId}/linked-dir-access-requests`;
      }

      it('accepts an explicit user request without a card or persisted grant', async () => {
        const dir = makeFolder();
        const canonical = await realpath(dir);
        const projectId = await createProject({ linkedDirs: [dir] });

        const created = await fetch(requestsUrl(projectId), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dir, reason: 'write the requested output' }),
        });

        expect(created.status).toBe(200);
        expect(await created.json()).toEqual({ request: null, alreadyGranted: true });
        const pending = await fetch(requestsUrl(projectId));
        expect(await pending.json()).toMatchObject({ requests: [] });
        const metadata = await readMetadata(projectId);
        expect(metadata.linkedDirs).toEqual([canonical]);
        expect(metadata.linkedWritableDirs).toBeUndefined();
      });

      it('keeps the daemon data boundary when no card is shown', async () => {
        const dataDir = process.env.OD_DATA_DIR;
        if (!dataDir) throw new Error('OD_DATA_DIR is required for linked-dir access tests');
        const projectId = await createProject();

        const created = await fetch(requestsUrl(projectId), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dir: dataDir }),
        });

        expect(created.status).toBe(400);
        expect(((await created.json()) as { error?: { code?: string } }).error?.code)
          .toBe('INVALID_LINKED_DIR');
        const pending = await fetch(requestsUrl(projectId));
        expect(await pending.json()).toMatchObject({ requests: [] });
      });
    });
  });
});

async function withSandboxMode<T>(run: () => Promise<T>): Promise<T> {
  const previous = process.env.OD_SANDBOX_MODE;
  process.env.OD_SANDBOX_MODE = '1';
  try {
    return await run();
  } finally {
    if (previous == null) delete process.env.OD_SANDBOX_MODE;
    else process.env.OD_SANDBOX_MODE = previous;
  }
}
