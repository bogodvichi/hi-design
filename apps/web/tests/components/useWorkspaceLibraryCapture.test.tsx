// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceCollabContext, WorkspaceLibraryMaterial, WorkspaceLibraryOperation } from '@open-design/contracts';
import { I18nProvider } from '../../src/i18n';
import { workspaceContextFromDirectoryItem } from '../../src/collab/useWorkspaceContext';
import { useWorkspaceLibraryCapture } from '../../src/components/useWorkspaceLibraryCapture';
import { WorkspaceLibraryPanel } from '../../src/components/WorkspaceLibraryPanel';
import { workspaceLibraryUrl } from '../../src/components/workspace-library-api';
import { readLibrarySession, writeLibrarySession } from '../../src/components/workspace-library-model';

const identity = vi.hoisted(() => ({ account: 'capture-user' }));
vi.mock('../../src/auth/auth', async original => ({ ...await original<typeof import('../../src/auth/auth')>(), getStoredUsername: () => identity.account }));
let sequence = 0;
function workspace(type: 'team' | 'personal' = 'team'): WorkspaceCollabContext {
  return workspaceContextFromDirectoryItem({ workspaceId: `capture-${++sequence}`, workspaceName: 'Design', workspaceType: type, workspaceMemberId: 'member-1', role: 'member', memberStatus: 'active', lifecycleState: 'active', isDefaultTeam: false });
}
function Harness({ context, files = ['design.png'] }: { context: WorkspaceCollabContext; files?: string[] }) {
  const capture = useWorkspaceLibraryCapture(context, { taskId: 'task-1', conversationId: 'conversation-1' });
  return <>{capture.available && <><button disabled={capture.importing} onClick={() => void capture.importTaskFiles('task-1', files)}>Capture files</button><button onClick={capture.createRevision}>Create revision</button></>}{capture.dialog}</>;
}
function view(context: WorkspaceCollabContext, files?: string[]) { return <I18nProvider initial="en"><Harness context={context} files={files} /></I18nProvider>; }
function rawFileResponse() { return new Response('image-bytes', { headers: { 'content-type': 'image/png' } }); }
function batchOperations(form: FormData): WorkspaceLibraryOperation[] {
  return JSON.parse(String(form.get('operations')));
}
beforeEach(() => {
  identity.account = 'capture-user';
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/library?q=') ? Response.json({ items: [] }) : rawFileResponse()));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('project library capture shortcuts', () => {
  it('generates an editable AI draft from the exact conversation without saving until confirmed', async () => {
    let finish!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const context = workspace(); render(view(context));
    fireEvent.click(screen.getByRole('button', { name: 'Create revision' }));
    const dialog = within(screen.getByRole('dialog'));
    const input = dialog.getByLabelText('Changes and decisions') as HTMLTextAreaElement;
    expect(input.maxLength).toBe(2000);
    fireEvent.click(dialog.getByRole('button', { name: 'Generate with AI' }));
    expect(input.disabled).toBe(true);
    expect((dialog.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe('/api/projects/task-1/library-revision-draft');
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body))).toEqual({ workspaceId: context.workspaceId, conversationId: 'conversation-1' });
    await act(async () => finish(Response.json({ content: '已调整导航布局' })));
    expect(input.value).toBe('已调整导航布局');
    expect(input.disabled).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: '已调整导航布局，确认间距' } });
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ item: { id: 'revision-log', pinned: true } }));
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[1]?.[1]?.body))).toEqual({ content: '已调整导航布局，确认间距' });
  });

  it('retains manual content on generation failure, enforces the length limit and aborts on close', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'GENERATION_FAILED' }, { status: 502 }));
    render(view(workspace()));
    fireEvent.click(screen.getByRole('button', { name: 'Create revision' }));
    const dialog = within(screen.getByRole('dialog'));
    const input = dialog.getByLabelText('Changes and decisions') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Keep this decision' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Generate with AI' }));
    await screen.findByRole('alert');
    expect(input.value).toBe('Keep this decision');
    fireEvent.change(input, { target: { value: '中'.repeat(2001) } });
    expect((dialog.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: '中'.repeat(2000) } });
    expect(dialog.getByText('2000 / 2000')).toBeTruthy();
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.click(dialog.getByRole('button', { name: 'Generate with AI' }));
    const signal = vi.mocked(fetch).mock.calls[1]?.[1]?.signal;
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(signal?.aborted).toBe(true);
  });
  it('saves manual revisions through the project library API before closing the dialog', async () => {
    const context = workspace();
    const saved: string[] = [];
    vi.mocked(fetch).mockImplementation(async (_url, options) => {
      saved.push(JSON.parse(String(options?.body)).content);
      return Response.json({ item: { id: 'revision-log', workspaceId: context.workspaceId, name: '修改记录.md', kind: 'document', pinned: true, parentId: null, ownerId: 'creator', updatedBy: 'Server author', updatedAt: 1000, size: 100 } });
    });
    render(view(context));
    for (const content of ['First decision', 'Second decision']) {
      fireEvent.click(screen.getByRole('button', { name: 'Create revision' }));
      const dialog = within(screen.getByRole('dialog'));
      fireEvent.change(dialog.getByLabelText('Changes and decisions'), { target: { value: content } });
      fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
    expect(saved).toEqual(['First decision', 'Second decision']);
    expect(fetch).toHaveBeenCalledWith(`/api/hdw/api/workspaces/${context.workspaceId}/library/revisions`, expect.objectContaining({ method: 'POST', body: JSON.stringify({ content: 'Second decision' }) }));
    const records = readLibrarySession(JSON.stringify([identity.account, context.workspaceId]));
    expect(records).toHaveLength(1);
    expect(records[0]?.pinned).toBe(true);
    expect(records[0]?.updatedBy).toBe('Server author');
  });

  it('keeps a failed revision editable and waits for a successful retry without duplicate submissions', async () => {
    const context = workspace();
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'UNAVAILABLE' }, { status: 503 }));
    let finish!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render(view(context));
    fireEvent.click(screen.getByRole('button', { name: 'Create revision' }));
    const dialog = within(screen.getByRole('dialog'));
    expect((dialog.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText('Changes and decisions'), { target: { value: 'Keep this change' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await screen.findByRole('alert');
    expect((dialog.getByLabelText('Changes and decisions') as HTMLTextAreaElement).value).toBe('Keep this change');
    expect(readLibrarySession(JSON.stringify([identity.account, context.workspaceId]))).toEqual([]);
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('dialog')).toBeTruthy();
    await act(async () => finish(Response.json({ item: { id: 'revision-log', name: '修改记录.md', pinned: true } })));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('does not save a revision when the user cancels the dialog', () => {
    render(view(workspace()));
    fireEvent.click(screen.getByRole('button', { name: 'Create revision' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not expose project revision or library capture in personal tasks', () => {
    render(view(workspace('personal')));
    expect(screen.queryByRole('button', { name: 'Create revision' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Capture files' })).toBeNull();
  });

  it('uploads the original task bytes on confirmation and loads the saved material from the library', async () => {
    const context = workspace();
    const libraryUrl = workspaceLibraryUrl(context.workspaceId);
    const folder: WorkspaceLibraryMaterial = {
      id: 'review', workspaceId: context.workspaceId, parentId: null, name: 'Review', kind: 'folder',
      ownerId: 'member-1', updatedBy: 'Server author', updatedAt: 1000, size: 0,
      permissions: { download: true, reference: true, rename: true, move: true, delete: true },
    };
    const stored = [folder];
    const upload = vi.fn((form: FormData) => {
      const [operation] = batchOperations(form);
      if (operation?.action !== 'create') throw new Error('Expected a create operation');
      stored.push({ ...folder, id: operation.id, parentId: operation.parentId, name: operation.name, kind: 'image', size: 11 });
      return Response.json({ items: stored, results: [{ id: operation.id, ok: true }] });
    });
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      if (url === `${libraryUrl}/batch?q=` && options?.method === 'POST') return upload(options.body as FormData);
      if (url === `${libraryUrl}?q=`) return Response.json({ items: stored });
      return rawFileResponse();
    });
    const page = render(view(context));
    fireEvent.click(screen.getByRole('button', { name: 'Capture files' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('design.png')).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/projects/task-1/raw/design.png'),
      expect.objectContaining({ headers: expect.objectContaining({ 'x-od-workspace-id': context.workspaceId, 'x-od-workspace-member-id': 'member-1' }) }));
    expect(upload).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('combobox', { name: 'Save to' }));
    fireEvent.click(within(dialog.getByRole('treeitem', { name: 'Review' })).getByText('Review'));
    await act(async () => fireEvent.click(dialog.getByRole('button', { name: 'Add' })));
    expect(upload).toHaveBeenCalledTimes(1);
    const form = upload.mock.calls[0]![0];
    expect(batchOperations(form)).toEqual([{ action: 'create', id: stored[1]!.id, name: 'design.png', parentId: 'review', kind: 'file', fileKey: stored[1]!.id }]);
    const uploaded = form.get(stored[1]!.id) as File;
    expect(uploaded.type).toBe('image/png');
    const bytes = await new Promise<string | ArrayBuffer | null>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsText(uploaded);
    });
    expect(bytes).toBe('image-bytes');
    expect(screen.queryByRole('dialog')).toBeNull();

    writeLibrarySession(JSON.stringify([identity.account, context.workspaceId]), []);
    page.rerender(<I18nProvider initial="en"><WorkspaceLibraryPanel workspaceId={context.workspaceId} context={context} /></I18nProvider>);
    expect((await screen.findByRole('button', { name: 'design.png' })).closest('tr')?.dataset.depth).toBe('1');
  });

  it('saves a standalone HTML snapshot with the task runtime assets', async () => {
    const context = workspace();
    const libraryUrl = workspaceLibraryUrl(context.workspaceId);
    const entry = 'screens/index.html';
    const snapshot = '<style>h1{color:green}</style><h1>{{ title }}</h1><script>window.Vue = {};</script>';
    let uploaded: File | undefined;
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      if (url === `${libraryUrl}?q=`) return Response.json({ items: [] });
      if (url === `${libraryUrl}/batch?q=`) {
        const form = options?.body as FormData;
        const [operation] = batchOperations(form);
        if (operation?.action !== 'create') throw new Error('Expected a create operation');
        uploaded = form.get(operation.fileKey!) as File;
        return Response.json({ items: [], results: [{ id: operation.id, ok: true }] });
      }
      const html = String(url).endsWith('/export/html') ? snapshot : '<script src="../.od-resources/hui/vue.min.js"></script>';
      return new Response(html, { headers: { 'content-type': 'text/html' } });
    });

    render(view(context, [entry]));
    fireEvent.click(screen.getByRole('button', { name: 'Capture files' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(uploaded?.name).toBe('index.html');
    const content = await new Promise<string | ArrayBuffer | null>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsText(uploaded!);
    });
    expect(content).toBe(snapshot);
    expect(fetch).toHaveBeenCalledWith('/api/projects/task-1/export/html', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ 'x-od-workspace-id': context.workspaceId }),
      body: JSON.stringify({ fileName: entry }),
    }));
  });

  it('keeps files after a failed request and retries only the failed items after a partial save', async () => {
    const context = workspace();
    const libraryUrl = workspaceLibraryUrl(context.workspaceId);
    const upload = vi.fn<(form: FormData) => Promise<Response>>();
    upload.mockResolvedValueOnce(Response.json({ error: 'UNAVAILABLE' }, { status: 503 }));
    let stored: WorkspaceLibraryMaterial;
    upload.mockImplementationOnce(async form => {
      const [first, second] = batchOperations(form);
      if (first?.action !== 'create' || second?.action !== 'create') throw new Error('Expected two create operations');
      stored = {
        id: first.id, workspaceId: context.workspaceId, parentId: first.parentId, name: first.name, kind: 'image',
        ownerId: 'member-1', updatedBy: 'Server author', updatedAt: 1000, size: 11,
        permissions: { download: true, reference: true, rename: true, move: true, delete: true },
      };
      return Response.json({ items: [stored], results: [{ id: first.id, ok: true }, { id: second.id, ok: false, error: 'UNAVAILABLE' }] });
    });
    upload.mockImplementationOnce(async form => {
      const [operation] = batchOperations(form);
      if (operation?.action !== 'create') throw new Error('Expected a create operation');
      return Response.json({
        items: [stored, { ...stored, id: operation.id, name: operation.name }],
        results: [{ id: operation.id, ok: true }],
      });
    });
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      if (url === `${libraryUrl}/batch?q=` && options?.method === 'POST') return upload(options.body as FormData);
      if (url === `${libraryUrl}?q=`) return Response.json({ items: [] });
      return rawFileResponse();
    });
    render(view(context, ['design.png', 'second.png']));
    fireEvent.click(screen.getByRole('button', { name: 'Capture files' }));
    const dialog = within(await screen.findByRole('dialog'));
    const add = dialog.getByRole('button', { name: 'Add' });
    fireEvent.click(add);
    expect((await dialog.findByRole('alert')).textContent).toContain('The operation failed');
    expect(dialog.getByText('2 files ready')).toBeTruthy();
    fireEvent.click(add);
    await waitFor(() => expect(dialog.getByRole('alert').textContent).toContain('1 succeeded, 1 failed'));
    expect(dialog.getByText('1 files ready')).toBeTruthy();
    fireEvent.click(add);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(upload.mock.calls.map(([form]) => batchOperations(form).map(operation => operation.action === 'create' && operation.name)))
      .toEqual([['design.png', 'second.png'], ['design.png', 'second.png'], ['second.png']]);
  });

  it('drops a pending capture when the workspace changes', async () => {
    let resolve: (value: Response) => void = () => {};
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>(done => { resolve = done; }));
    const first = workspace();
    const next = workspace();
    const page = render(view(first));
    fireEvent.click(screen.getByRole('button', { name: 'Capture files' }));
    const signal = vi.mocked(fetch).mock.calls[0]?.[1]?.signal;
    page.rerender(view(next));
    expect(signal?.aborted).toBe(true);
    await act(async () => resolve(new Response('image')));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(readLibrarySession(JSON.stringify([identity.account, next.workspaceId]))).toHaveLength(0);
  });

  it('prepares more than ten task files for confirmation', async () => {
    render(view(workspace(), Array.from({ length: 25 }, (_, i) => `${i}.png`)));
    fireEvent.click(screen.getByRole('button', { name: 'Capture files' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/raw/'))).toHaveLength(25);
    expect(dialog.getByText('25 files ready')).toBeTruthy();
  });
});
