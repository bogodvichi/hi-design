// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { I18nProvider } from '../../src/i18n';
import { workspaceContextFromDirectoryItem } from '../../src/collab/useWorkspaceContext';
import { useWorkspaceLibraryCapture } from '../../src/components/useWorkspaceLibraryCapture';
import { readLibrarySession } from '../../src/components/workspace-library-model';

const identity = vi.hoisted(() => ({ account: 'capture-user' }));
vi.mock('../../src/auth/auth', async original => ({ ...await original<typeof import('../../src/auth/auth')>(), getStoredUsername: () => identity.account }));
let sequence = 0;
function workspace(type: 'team' | 'personal' = 'team'): WorkspaceCollabContext {
  return workspaceContextFromDirectoryItem({ workspaceId: `capture-${++sequence}`, workspaceName: 'Design', workspaceType: type, workspaceMemberId: 'member-1', role: 'member', memberStatus: 'active', lifecycleState: 'active', isDefaultTeam: false });
}
function Harness({ context, files = ['design.png'] }: { context: WorkspaceCollabContext; files?: string[] }) {
  const capture = useWorkspaceLibraryCapture(context);
  return <>{capture.available && <><button disabled={capture.importing} onClick={() => void capture.importTaskFiles('task-1', files)}>Capture files</button><button onClick={capture.createRevision}>Create revision</button></>}{capture.dialog}</>;
}
function view(context: WorkspaceCollabContext, files?: string[]) { return <I18nProvider initial="en"><Harness context={context} files={files} /></I18nProvider>; }
beforeEach(() => {
  identity.account = 'capture-user';
  vi.stubGlobal('fetch', vi.fn(async () => new Response('image-bytes', { headers: { 'content-type': 'image/png' } })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('project library capture shortcuts', () => {
  it('appends revision entries to one pinned document through the conversation shortcut', () => {
    const context = workspace();
    render(view(context));
    for (const content of ['First decision', 'Second decision']) {
      fireEvent.click(screen.getByRole('button', { name: 'Create revision' }));
      const dialog = within(screen.getByRole('dialog'));
      fireEvent.change(dialog.getByLabelText('Changes and decisions'), { target: { value: content } });
      fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    }
    const records = readLibrarySession(JSON.stringify([identity.account, context.workspaceId]));
    expect(records).toHaveLength(1);
    expect(records[0]?.pinned).toBe(true);
    expect(records[0]?.text).toContain('First decision');
    expect(records[0]?.text).toContain('Second decision');
    expect(records[0]?.text).toContain('capture-user');
  });

  it('does not expose project revision or library capture in personal tasks', () => {
    render(view(workspace('personal')));
    expect(screen.queryByRole('button', { name: 'Create revision' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Capture files' })).toBeNull();
  });

  it('reads task bytes under the exact workspace identity before confirming library import', async () => {
    const context = workspace();
    render(view(context));
    fireEvent.click(screen.getByRole('button', { name: 'Capture files' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('design.png')).toBeTruthy();
    const url = String(vi.mocked(fetch).mock.calls[0]?.[0]);
    expect(url).toContain('/api/projects/task-1/raw/design.png');
    expect(vi.mocked(fetch).mock.calls[0]?.[1]?.headers).toEqual(expect.objectContaining({ 'x-od-workspace-id': context.workspaceId, 'x-od-workspace-member-id': 'member-1' }));
    expect(readLibrarySession(JSON.stringify([identity.account, context.workspaceId]))).toHaveLength(0);
    fireEvent.click(dialog.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(readLibrarySession(JSON.stringify([identity.account, context.workspaceId]))[0]?.name).toBe('design.png');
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
    expect(fetch).toHaveBeenCalledTimes(25);
    expect(dialog.getByText('25 files ready')).toBeTruthy();
  });
});
