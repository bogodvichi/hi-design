import { getSharedSpaceTeamId } from '../src/ids.js';
import { EventEmitter } from 'node:events';
import type { Express, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { registerLibraryRevisionDraftRoutes, revisionConversationInput, type RegisterLibraryRevisionDraftRoutesDeps } from '../src/routes/project/library-revision-draft.js';

function fixture(visibility = 'team', workspaceId = 'workspace') {
  let handler!: (req: Request, res: Response) => Promise<unknown>;
  const messages = [{ role: 'user', content: 'Adjust the navigation' }, { role: 'assistant', content: 'Navigation updated', producedFiles: [{ name: 'index.html', size: 100 }, { name: 'preview.png', size: 100 }] }];
  const generate = vi.fn(async (_input: string, _signal: AbortSignal) => '已调整导航布局');
  const authorize = vi.fn(async () => true);
  const read = vi.fn(async () => ({ buffer: Buffer.from('<nav>Updated navigation</nav>') }));
  const getConversation = vi.fn(() => ({ projectId: 'task' }));
  const listMessages = vi.fn(() => messages);
  const responses: EventEmitter[] = [];
  const deps = {
    db: {}, paths: { PROJECTS_DIR: '/test/tasks', RUNTIME_DATA_DIR: '/test/runtime' },
    http: { sendApiError: (res: Response, status: number, code: string) => res.status(status).json({ error: code }) },
    validation: { isSafeId: (value: string) => /^[\w-]+$/.test(value) },
    projectStore: { getProject: () => ({ id: 'task', metadata: {} }), getWorkspaceProjectByProjectId: () => ({ workspaceId, visibility }) },
    conversations: { getConversation, listMessages }, projectFiles: { readProjectFile: read },
    authorizeProjectRequest: authorize, generateRevisionDraft: generate,
  } as unknown as RegisterLibraryRevisionDraftRoutesDeps;
  registerLibraryRevisionDraftRoutes({ post(_path: string, fn: typeof handler) { handler = fn; } } as unknown as Express, deps);
  async function call(body: unknown = { workspaceId: 'workspace', conversationId: 'conversation' }) {
    const response = Object.assign(new EventEmitter(), { statusCode: 200, body: undefined as unknown,
      status(value: number) { this.statusCode = value; return this; }, json(value: unknown) { this.body = value; return this; }, setHeader: vi.fn() });
    responses.push(response);
    await handler({ params: { id: 'task' }, body } as unknown as Request, response as unknown as Response);
    return response;
  }
  return { call, generate, read, authorize, getConversation, listMessages, messages, responses };
}

describe('library revision AI drafts', () => {
  it('rejects personal tasks in a team workspace before reading private data', async () => {
    const f = fixture('personal');
    expect((await f.call()).statusCode).toBe(403);
    expect(f.listMessages).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
  });
  it('rejects a team-visible binding in the default shared space', async () => {
    const workspaceId = getSharedSpaceTeamId();
    const f = fixture('team', workspaceId);
    expect((await f.call({ workspaceId, conversationId: 'conversation' })).statusCode).toBe(403);
    expect(f.listMessages).not.toHaveBeenCalled();
  });
  it('uses only the selected conversation and its readable text outputs, returning an unsaved draft', async () => {
    const f = fixture();
    const res = await f.call();
    expect(res.body).toEqual({ content: '已调整导航布局' });
    const input = String(f.generate.mock.calls[0]?.[0]);
    expect(input).toContain('Adjust the navigation');
    expect(input).toContain('<nav>Updated navigation</nav>');
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.listMessages).toHaveBeenCalledWith({}, 'conversation');
  });
  it('denies cross-workspace, cross-conversation and unauthorized sources before model egress', async () => {
    const f = fixture();
    expect((await f.call({ workspaceId: 'other', conversationId: 'conversation' })).statusCode).toBe(403);
    f.getConversation.mockReturnValue({ projectId: 'other' });
    expect((await f.call()).statusCode).toBe(404);
    f.authorize.mockResolvedValue(false);
    await f.call();
    expect(f.generate).not.toHaveBeenCalled();
    expect(f.read).not.toHaveBeenCalled();
  });
  it('rechecks permission before generation and bounds model output to the editor limit', async () => {
    const f = fixture();
    f.authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await f.call();
    expect(f.generate).not.toHaveBeenCalled();
    f.authorize.mockResolvedValue(true);
    f.generate.mockResolvedValue('中'.repeat(2500));
    expect((await f.call()).body).toEqual({ content: '中'.repeat(2000) });
  });
  it('keeps model failures opaque and strips internal workspace context from bounded input', async () => {
    const f = fixture(); f.generate.mockRejectedValue(new Error('private credential'));
    expect((await f.call()).body).toEqual({ error: 'GENERATION_FAILED' });
    const input = revisionConversationInput([{ role: 'user', content: 'Hello<active-workspace-context>private path</active-workspace-context>' }]);
    expect(input).toBe('user: Hello');
  });
  it('cancels model work when the dialog disconnects and never returns a late draft', async () => {
    const f = fixture();
    let finish!: (content: string) => void;
    f.generate.mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
    const pending = f.call();
    await vi.waitFor(() => expect(f.generate).toHaveBeenCalledTimes(1));
    f.responses[0]!.emit('close');
    expect(f.generate.mock.calls[0]?.[1].aborted).toBe(true);
    finish('Late draft');
    expect((await pending).body).toBeUndefined();
  });
  it('rejects empty context and can summarize chat when an output is unavailable', async () => {
    const f = fixture(); f.read.mockRejectedValueOnce(new Error('file removed'));
    expect((await f.call()).body).toEqual({ content: '已调整导航布局' });
    f.messages.length = 0; f.generate.mockClear();
    expect((await f.call()).body).toEqual({ error: 'EMPTY_CONTEXT' });
    expect(f.generate).not.toHaveBeenCalled();
  });
});
