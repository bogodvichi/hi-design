import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { normalizeProjectCover } from '../src/artifacts/project-cover.js';
import { registerProjectExportRoutes } from '../src/import-export-routes.js';
import * as projectFiles from '../src/projects.js';

vi.mock('../src/db.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/db.js')>(),
  getConversation: () => ({ projectId: 'publish-cover-project', executionSelection: { kind: 'cli', agentId: 'codex', model: 'old' } }),
}));

const hdwMocks = vi.hoisted(() => ({
  complete: vi.fn(async () => ({ updated: true })),
  publishedInputs: [] as Array<Record<string, unknown>>,
}));

vi.mock('../src/http/hdw.js', () => ({
  hdwPost: hdwMocks.complete,
  uploadHdwCommunityBlob: vi.fn(async (filePath: string) => {
    const { readFile } = await import('node:fs/promises');
    const data = await readFile(filePath);
    return {
      digest: createHash('sha256').update(data).digest('hex'),
      size: data.length,
    };
  }),
  publishHdwCommunityPluginDetailed: vi.fn(async (input: Record<string, unknown>) => {
    hdwMocks.publishedInputs.push(input);
    return {
      ok: true,
      result: {
        name: input.name,
        pluginId: 'plugin-id',
        versionId: 'version-id',
        version: input.version,
      },
    };
  }),
  createHdwCommunityPublicationName: vi.fn((_projectId: string, attemptId: string) => `community-${attemptId}`),
  HDW_COMMUNITY_PUBLICATION_VERSION: '1.0.0',
  removeHdwCommunityDeletion: vi.fn(),
  writeCoverDigest: vi.fn(),
  fetchHdwMarketplaceManifestText: vi.fn(async () => ''),
  HDW_MARKETPLACE_ID: 'test-marketplace',
  HDW_MARKETPLACE_URL: 'https://example.test/marketplace.json',
}));

vi.mock('../src/community-used-ids.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/community-used-ids.js')>();
  return {
    ...actual,
    listProjectUsedSkillIds: vi.fn(() => []),
    listProjectUsedMcpIds: vi.fn(() => []),
  };
});

describe('community project publishing cover selection', () => {
  it.each(['cover', 'pending', 'manual', 'failed', 'regenerate-failed', 'cancel'])('publishes a 16:9 community cover without changing the task cover (%s)', async (mode) => {
    let resolveNotes!: (value: string) => void;
    let rejectNotes!: (error: Error) => void;
    let started!: () => void;
    const generation = new Promise<string>((resolve, reject) => { resolveNotes = resolve; rejectNotes = reject; });
    const analysisStarted = new Promise<void>(resolve => { started = resolve; });
    const analyze = vi.fn(async ({ signal }: { signal: AbortSignal }) => {
      signal.addEventListener('abort', () => rejectNotes(signal.reason), { once: true });
      started();
      return generation;
    });
    hdwMocks.complete.mockClear();
    const root = await mkdtemp(path.join(tmpdir(), 'od-publish-cover-'));
    const projectsDir = path.join(root, 'projects');
    const projectId = 'publish-cover-project';
    const projectDir = path.join(projectsDir, projectId);
    await mkdir(projectDir, { recursive: true });
    await writeFile(path.join(projectDir, 'index.html'), '<h1>Entry</h1>');
    const pixels = Buffer.alloc(16 * 24 * 3);
    for (let index = 0; index < pixels.length; index += 3) {
      pixels[index] = 16 + (index / 3) % 16 * 14;
      pixels[index + 1] = 32 + (index / 3) % 16 * 14;
      pixels[index + 2] = (index / 3) % 2 === 0 ? 48 : 224;
    }
    const taskCover = await normalizeProjectCover(await sharp(
      pixels,
      { raw: { width: 16, height: 24, channels: 3 } },
    ).png().toBuffer());
    await writeFile(path.join(projectDir, '.cover.png'), taskCover);
    hdwMocks.publishedInputs.length = 0;
    const capture = await sharp(pixels, { raw: { width: 16, height: 24, channels: 3 } })
      .resize(1200, 800, { fit: 'fill' }).negate().png().toBuffer();
    const desktopArtifactExporter = vi.fn(async () => {
      if (mode !== 'cover') return { ok: false, error: 'capture unavailable' };
      const output = path.join(root, 'capture.png');
      await writeFile(output, capture);
      return { ok: true, path: output };
    });

    const authorizeProjectRequest = vi.fn(async () => true);
    const app = express();
    app.use(express.json());
    registerProjectExportRoutes(app, {
      db: {},
      analyzeCommunityDesign: analyze,
      http: {
        sendApiError: (res: Response, status: number, code: string, message: string) => res.status(status).json({ code, message }),
      },
      node: { fs, path },
      ids: { randomId: randomUUID },
      uploads: {
        importUpload: {
          single: () => (_req: Request, _res: Response, next: NextFunction) => next(),
          array: () => (_req: Request, _res: Response, next: NextFunction) => next(),
        },
      },
      paths: { PROJECTS_DIR: projectsDir, RUNTIME_DATA_DIR_CANONICAL: root },
      imports: { importClaudeDesignZip: vi.fn(), projectDir, detectEntryFile: vi.fn() },
      auth: {
        consumedImportNonces: new Set(),
        desktopAuthSecret: '',
        isDesktopAuthGateActive: () => false,
        pruneExpiredImportNonces: vi.fn(),
        verifyDesktopImportToken: vi.fn(),
        authorizeToolRequest: vi.fn(),
        requestProjectOverride: vi.fn(() => false),
      },
      projectStore: {
        getProject: vi.fn(() => ({
          id: projectId,
          name: 'Task cover publish',
          metadata: { entryFile: 'index.html' },
          coverDigest: createHash('sha256').update(taskCover).digest('hex'),
        })),
        getWorkspaceProject: vi.fn(() => null),
        getWorkspaceProjectByProjectId: vi.fn(() => null),
        insertProject: vi.fn(),
        updateProject: vi.fn(),
        ensureWorkspaceProject: vi.fn(),
      },
      projectFiles,
      resources: { listAllSkillLikeEntries: vi.fn(async () => []) },
      validation: {
        validateProjectDesignSystemId: vi.fn(() => true),
        validateProjectSkillId: vi.fn(() => true),
        isSafeId: vi.fn((id: string) => /^[A-Za-z0-9_-]+$/.test(id)),
      },
      exports: {
        createProjectArchiveStream: projectFiles.createProjectArchiveStream,
        buildDesktopPdfExportInput: vi.fn(),
        buildDesktopArtifactExportInput: vi.fn(async () => ({ baseHref: 'http://localhost/' })),
        desktopPdfExporter: undefined,
        desktopSlideRenderer: undefined,
        desktopArtifactExporter: ['cover', 'pending'].includes(mode) ? desktopArtifactExporter : null,
        daemonUrlRef: { current: 'http://127.0.0.1:1234' },
        sanitizeArchiveFilename: vi.fn(),
      },
      authorizeProjectRequest,
      authorizeProjectToolRequest: vi.fn(async () => ({
        workspace: { workspaceId: 'workspace-1', workspaceMemberId: 'member-1' },
      })),
      isApiTokenAuthorization: vi.fn(() => false),
      projectPreviewScopes: { create: vi.fn(), get: vi.fn(), revoke: vi.fn() },
    } as unknown as Parameters<typeof registerProjectExportRoutes>[1]);

    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('test server did not start');
      if (mode === 'cover') {
        const denied = await fetch(
          `http://127.0.0.1:${address.port}/api/projects/${projectId}/publish-community`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-od-workspace-id': 'workspace-1',
              'x-od-workspace-member-id': 'member-1',
              'x-od-workspace-can-write-synced-files': 'false',
            },
            body: JSON.stringify({ title: 'Read only' }),
          },
        );
        expect(denied.status).toBe(403);
        expect(hdwMocks.publishedInputs).toHaveLength(0);
      }
      const analysisId = randomUUID();
      const analysis = mode !== 'cover' ? fetch(
        `http://127.0.0.1:${address.port}/api/projects/${projectId}/community-design`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ analysisId, conversationId: 'active', executionSelection: { kind: 'cli', agentId: 'codex', model: 'current' } }) },
      ) : null;
      if (analysis) {
        await Promise.race([analysisStarted, analysis.then(r => expect(r.status).toBe(200))]);
        expect(analyze).toHaveBeenCalledWith(expect.objectContaining({
          selection: { kind: 'cli', agentId: 'codex', model: 'current' },
          sources: [expect.objectContaining({ text: '<h1>Entry</h1>' })], screenshot: taskCover,
        }));
      }
      if (mode === 'cancel' && analysis) {
        const cancel = () => fetch('http://127.0.0.1:' + address.port + '/api/community/design-analysis/cancel', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ analysisId }),
        });
        expect(await (await cancel()).json()).toEqual({ cancelled: true });
        expect(analyze.mock.calls[0]?.[0].signal.aborted).toBe(true);
        expect((await analysis).status).toBe(204);
        expect(await (await cancel()).json()).toEqual({ cancelled: false });
        return;
      }
      const response = await fetch(
        `http://127.0.0.1:${address.port}/api/projects/${projectId}/publish-community`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'Task cover publish',
            ...(mode === 'manual' ? { coverImage: 'data:image/png;base64,' + capture.toString('base64') } : {}),
            ...(analysis ? { designAnalysisId: analysisId } : {}),
            ...(mode === 'regenerate-failed' ? { designNotesFallback: 'Prior notes' } : {}),
            ...(mode === 'manual' ? { designNotes: 'Keep my edits' } : {}),
          }),
        },
      );
      expect(authorizeProjectRequest).toHaveBeenCalledWith(expect.anything(), expect.anything(), projectId,
        { mode: 'write', capability: 'writeFiles' });
      expect(response.status, await response.clone().text()).toBe(200);
      if (analysis) {
        if (mode.endsWith('failed')) rejectNotes(new Error('provider unavailable'));
        else resolveNotes('Two-column grid');
        const result = await analysis;
        if (mode.endsWith('failed')) expect(result.status).toBe(502);
        else expect(await result.json()).toEqual({ designNotes: 'Two-column grid' });
        if (mode === 'pending' || mode === 'regenerate-failed') {
          expect(hdwMocks.complete).toHaveBeenCalledWith(
            expect.stringContaining('/design-notes'),
            expect.objectContaining({ versionId: 'version-id', designNotes: mode === 'pending' ? 'Two-column grid' : 'Prior notes' }),
            expect.anything(),
          );
        } else {
          expect(hdwMocks.complete).not.toHaveBeenCalled();
          if (mode === 'manual') expect(hdwMocks.publishedInputs[0]?.designNotes).toBe('Keep my edits');
        }
      }
      expect(desktopArtifactExporter).toHaveBeenCalledTimes(['cover', 'pending'].includes(mode) ? 1 : 0);
      expect(await readFile(path.join(projectDir, '.cover.png'))).toEqual(taskCover);
      const expected = await sharp(mode === 'cover' || mode === 'manual' ? capture : taskCover)
        .resize(800, 450, { fit: 'cover', position: 'top' }).png().toBuffer();
      expect(hdwMocks.publishedInputs[0]).toMatchObject({
        coverDigest: createHash('sha256').update(expected).digest('hex'),
      });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });
});
