// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { loadWorkspaceLibrary, materializeLibraryReferences, saveWorkspaceLibrary } from '../../src/components/workspace-library-api';
import { queueLibraryAttachments, takeLibraryAttachments } from '../../src/components/workspace-library-handoff';
import type { WorkspaceLibraryItem } from '../../src/components/workspace-library-model';

const identity = vi.hoisted(() => ({ account: 'alice' }));
vi.mock('../../src/auth/auth', () => ({ getStoredUsername: () => identity.account }));
vi.mock('../../src/state/projects', () => ({ workspaceProjectHeaders: () => ({ 'x-od-workspace-id': 'workspace', 'x-od-workspace-member-id': 'member' }) }));
const material = (id: string, parentId: string | null = null): WorkspaceLibraryItem => ({ id, parentId, name: `${id}.md`, kind: 'document', ownerId: 'member', updatedBy: 'Alice', updatedAt: 1, size: 3 });
afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); identity.account = 'alice'; });

describe('library API boundary', () => {
  it('uploads original file bytes and nested folder identities, and keeps per-item failures', async () => {
    const fetcher = vi.fn(async () => Response.json({ items: [], results: [{ id: 'good', ok: true }, { id: 'bad', ok: false, error: 'DUPLICATE_NAME' }] }));
    vi.stubGlobal('fetch', fetcher);
    const folder = { ...material('folder'), kind: 'folder' as const };
    const file = new File(['original'], 'good.md', { type: 'text/markdown' });
    const result = await saveWorkspaceLibrary('workspace', [], [folder, { ...material('good', 'folder'), file }]);
    const request = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    const form = request[1].body as FormData;
    expect(form.get('good')).toBe(file);
    expect(JSON.parse(String(form.get('operations')))).toEqual([
      { action: 'create', id: 'folder', parentId: null, name: 'folder.md', kind: 'folder' },
      { action: 'create', id: 'good', parentId: 'folder', name: 'good.md', kind: 'file', fileKey: 'good' },
    ]);
    expect(result.results[1]).toMatchObject({ ok: false, error: 'DUPLICATE_NAME' });
  });
  it('deletes a selected tree through one root operation rather than deleting children twice', async () => {
    const fetcher = vi.fn(async () => Response.json({ items: [], results: [] })); vi.stubGlobal('fetch', fetcher);
    const before = [material('folder'), material('child', 'folder')];
    await saveWorkspaceLibrary('workspace', before, before.map(item => ({ ...item, deletedAt: 1 })));
    const request = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String((request[1].body as FormData).get('operations')))).toEqual([{ action: 'delete', id: 'folder' }]);
  });
  it('rejects failed reads instead of presenting them as an empty library', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'FORBIDDEN' }, { status: 403 })));
    await expect(loadWorkspaceLibrary('workspace', '', new AbortController().signal)).rejects.toThrow('FORBIDDEN');
  });
  it('uses the authorized snapshot endpoint and stages only successful references', async () => {
    const fetcher = vi.fn(async () => Response.json({ references: [{ workspaceId: 'workspace', materialId: 'good', name: 'good.md', path: '资料库/source/digest/good.md' }], results: [{ id: 'good', ok: true }, { id: 'bad', ok: false, error: 'FORBIDDEN' }] }));
    vi.stubGlobal('fetch', fetcher);
    const result = await materializeLibraryReferences({ workspaceId: 'workspace' } as WorkspaceCollabContext, 'target', [material('good'), material('bad')]);
    const request = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(request[0]).toBe('/api/projects/target/library-references');
    expect(JSON.parse(String(request[1].body))).toEqual({ workspaceId: 'workspace', itemIds: ['good', 'bad'] });
    expect(result.attachments).toHaveLength(1);
    expect(result.failed).toEqual(['bad.md']);
  });
});

describe('library conversation handoff', () => {
  it('isolates attachments by account and exact conversation, deduplicates retries and consumes once', () => {
    const files = [{ path: '资料库/source/hash/a.md', name: 'a.md', kind: 'file' as const, size: 3 }];
    queueLibraryAttachments('task', 'conversation', files);
    queueLibraryAttachments('task', 'conversation', files);
    identity.account = 'bob';
    expect(takeLibraryAttachments('od:chat-composer:draft:task:conversation')).toEqual([]);
    identity.account = 'alice';
    expect(takeLibraryAttachments('od:chat-composer:draft:task:other')).toEqual([]);
    expect(takeLibraryAttachments('od:chat-composer:draft:task:conversation')).toEqual(files);
    expect(takeLibraryAttachments('od:chat-composer:draft:task:conversation')).toEqual([]);
  });
  it('ignores damaged session data rather than breaking the composer', () => {
    sessionStorage.setItem(`od:library-handoff:${JSON.stringify(['alice', 'draft'])}`, '{');
    expect(takeLibraryAttachments('draft')).toEqual([]);
  });
});
