import { createHash } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { HdwCloudError } from '../src/integrations/hdw-cloud.js';
import { registerWorkspaceLibraryReferenceRoutes, type RegisterWorkspaceLibraryReferenceRoutesDeps } from '../src/routes/project/library-references.js';

function fixture() {
  const bytes = Buffer.from('Confirmed project conclusion');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const material = { id: 'source', workspaceId: 'workspace', parentId: 'parent-folder', name: 'decision.md', digest, kind: 'document', permissions: { reference: true } };
  const current = { id: 'target', metadata: { kind: 'prototype', custom: 'preserve' } };
  const request = vi.fn(async () => ({ payload: { item: material, contentBase64: bytes.toString('base64') } }));
  const files = new Map<string, Buffer>();
  const write = vi.fn(async (_root: string, _id: string, name: string, bytes: Buffer, options: { overwrite?: boolean }, _metadata: unknown) => {
    if (options.overwrite === false && files.has(name)) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
    files.set(name, bytes); return { name };
  });
  const read = vi.fn(async (_root: string, _id: string, name: string) => {
    if (!files.has(name)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return { buffer: files.get(name)! };
  });
  const update = vi.fn((_db, _id, value) => Object.assign(current, value));
  const authorize = vi.fn(async () => true);
  let handler: (req: Request, res: Response) => Promise<void>;
  const app = { post(_route: string, callback: typeof handler) { handler = callback; } } as unknown as Express;
  const deps = {
    db: {}, http: { sendApiError: vi.fn() }, paths: { PROJECTS_DIR: '/test/tasks' },
    projectStore: { getProject: () => current, getWorkspaceProject: vi.fn(), getWorkspaceProjectByProjectId: () => ({ workspaceId: 'workspace' }), updateProject: update },
    projectFiles: { writeProjectFile: write, readProjectFile: read }, hdwClient: { request }, enforceWorkspaceProjectMutation: authorize,
  } as unknown as RegisterWorkspaceLibraryReferenceRoutesDeps;
  registerWorkspaceLibraryReferenceRoutes(app, deps);
  async function call(body: unknown = { workspaceId: 'workspace', itemIds: ['source'] }) {
    const response = { statusCode: 200, body: undefined as unknown, status(value: number) { this.statusCode = value; return this; }, json(value: unknown) { this.body = value; return this; } };
    await handler!({ params: { id: 'target' }, body } as unknown as Request, response as unknown as Response);
    return response;
  }
  return { bytes, digest, material, current, request, write, read, files, update, authorize, deps, call };
}

describe('project library snapshot references', () => {
  it('copies verified original bytes, records source provenance and preserves unrelated metadata', async () => {
    const f = fixture();
    const result = await f.call();
    expect(f.write.mock.calls[0]?.[3]).toEqual(f.bytes);
    expect(f.write.mock.calls[0]?.[2]).toBe('decision.md');
    expect(f.write.mock.calls[0]?.[4]).toEqual({ overwrite: false });
    expect(f.write.mock.calls[0]?.[5]).toMatchObject({ custom: 'preserve' });
    expect(f.current.metadata).toMatchObject({ custom: 'preserve', libraryReferences: [{ materialId: 'source', workspaceId: 'workspace', digest: f.digest }] });
    expect(result.body).toMatchObject({ references: [{ name: 'decision.md', path: 'decision.md' }], results: [{ id: 'source', ok: true }] });
  });
  it('keeps existing conversation files and gives a same-name import a readable suffix', async () => {
    const f = fixture(); f.files.set('decision.md', Buffer.from('existing work'));
    expect((await f.call()).body).toMatchObject({ references: [{ name: 'decision (1).md', path: 'decision (1).md' }] });
    expect(f.files.get('decision.md')?.toString()).toBe('existing work');
    expect(f.files.get('decision (1).md')).toEqual(f.bytes);
  });
  it('reuses an unchanged copied material on retry instead of creating duplicate names', async () => {
    const f = fixture(); await f.call();
    expect((await f.call()).body).toMatchObject({ references: [{ name: 'decision.md', path: 'decision.md' }] });
    expect(f.write).toHaveBeenCalledTimes(1);
  });
  it('preserves edits to an earlier copy when the same material is brought in again', async () => {
    const f = fixture(); await f.call(); f.files.set('decision.md', Buffer.from('user edits'));
    expect((await f.call()).body).toMatchObject({ references: [{ name: 'decision (1).md', path: 'decision (1).md' }] });
    expect(f.files.get('decision.md')?.toString()).toBe('user edits');
  });
  it('denies target writes before reading any source or copying bytes', async () => {
    const f = fixture();
    f.authorize.mockResolvedValue(false);
    await f.call();
    expect(f.request).not.toHaveBeenCalled();
    expect(f.write).not.toHaveBeenCalled();
  });
  it('rejects a cross-workspace target even when its local write check passes', async () => {
    const f = fixture();
    expect((await f.call({ workspaceId: 'another', itemIds: ['source'] })).statusCode).toBe(403);
    expect(f.request).not.toHaveBeenCalled();
  });
  it('rejects mismatched source bytes instead of silently changing the referenced version', async () => {
    const f = fixture();
    f.material.digest = '0'.repeat(64);
    expect((await f.call()).body).toMatchObject({ results: [{ ok: false }] });
    expect(f.write).not.toHaveBeenCalled();
  });
  it('returns per-item permission failures without rolling back a valid snapshot', async () => {
    const f = fixture();
    f.request.mockRejectedValueOnce(new HdwCloudError(403, 'FORBIDDEN'));
    expect((await f.call({ workspaceId: 'workspace', itemIds: ['denied', 'source'] })).body).toMatchObject({ results: [{ id: 'denied', error: 'FORBIDDEN' }, { id: 'source', ok: true }] });
    expect(f.write).toHaveBeenCalledTimes(1);
  });
  it('rechecks target authority after fetching the source and before writing', async () => {
    const f = fixture();
    f.authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await f.call();
    expect(f.request).toHaveBeenCalledTimes(1);
    expect(f.write).not.toHaveBeenCalled();
  });
  it('fails closed when the target mutation authority is unavailable', async () => {
    const f = fixture();
    delete f.deps.enforceWorkspaceProjectMutation;
    expect((await f.call()).statusCode).toBe(503);
    expect(f.request).not.toHaveBeenCalled();
  });
});
