import http from 'node:http';
import express from 'express';
import { afterEach, expect, it, vi } from 'vitest';

import { prepareProjectGitWorktree } from '../../src/git-workspace.js';
import { registerProjectConversationRoutes } from '../../src/routes/project/conversations.js';

vi.mock('../../src/git-workspace.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/git-workspace.js')>(),
  prepareProjectGitWorktree: vi.fn(),
}));

const prepareProjectGitWorktreeMock = vi.mocked(prepareProjectGitWorktree);

let server: http.Server | null = null;

function createApp(
  projectId: string,
  ensureGitRuntimeMirror?: (taskRoot: string, runtimeRoot: string) => Promise<void>,
) {
  const conversations: Array<{ id: string; projectId: string }> = [];
  const app = express();
  app.use(express.json());
  registerProjectConversationRoutes(app, {
    db: {},
    http: { sendApiError: (res: any, status: any, code: any, message: any) =>
      res.status(status).json({ error: { code, message } }) },
    paths: { PROJECTS_DIR: '/tmp/unused-projects', BRANDS_DIR: '/tmp/unused-brands' },
    projectStore: {
      getProject: () => ({
        id: projectId,
        metadata: {
          defaultGitBranch: {
            repositoryUrl: 'https://example.com/team/repo.git',
            branch: 'main',
          },
        },
      }),
    },
    appConfig: { readAppConfig: vi.fn() },
    agents: { getAgentDef: vi.fn() },
    conversations: {
      insertConversation: (db: unknown, conversation: { id: string; projectId: string }) => {
        conversations.push(conversation);
        return conversation;
      },
      getConversation: (db: unknown, conversationId: unknown) =>
        conversations.find(conversation => conversation.id === conversationId),
      listConversations: (db: unknown, id: unknown) =>
        conversations.filter(conversation => conversation.projectId === id),
      updateConversation: vi.fn(),
      getMessage: vi.fn(),
      listMessages: vi.fn(() => []),
      upsertMessage: vi.fn(),
    },
    ids: { randomId: () => `conversation-${conversations.length + 1}` },
    authorizeProjectRequest: async () => true,
    runtimeDataDir: '/tmp/unused-runtime-data',
    ...(ensureGitRuntimeMirror ? { ensureGitRuntimeMirror } : {}),
  } as never);
  return app;
}

async function listen(app: express.Express): Promise<string> {
  server = http.createServer(app);
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server did not bind');
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  prepareProjectGitWorktreeMock.mockReset();
  if (!server) return;
  const current = server;
  server = null;
  await new Promise<void>(resolve => current.close(() => resolve()));
});

it('prepares only the task worktree in the background after the first conversation', async () => {
  prepareProjectGitWorktreeMock.mockResolvedValue({
    gitDir: '/tmp/unused-projects/task/.worktree/.git',
    worktreeRoot: '/tmp/unused-projects/task/.worktree',
    targetDir: '/tmp/unused-projects/task/.worktree',
    branch: 'main',
    selectedBranch: 'main',
    worktreeCreated: true,
  });
  const mirrored: Array<[string, string]> = [];

  const baseUrl = await listen(createApp('task', async (taskRoot, runtimeRoot) => {
    mirrored.push([taskRoot, runtimeRoot]);
  }));
  const response = await fetch(`${baseUrl}/api/projects/task/conversations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'First' }),
  });
  expect(response.ok).toBe(true);
  await vi.waitFor(() => expect(prepareProjectGitWorktreeMock).toHaveBeenCalledTimes(1));
  // First-conversation warming never creates this task's runner or starts its
  // task-directory mirror. Both stay lazy until an explicit writable action.
  expect(prepareProjectGitWorktreeMock.mock.calls[0]?.[0]).toEqual({
    preferLocalReference: true,
    metadata: {
      defaultGitBranch: {
        repositoryUrl: 'https://example.com/team/repo.git',
        branch: 'main',
      },
    },
    projectId: 'task',
    projectsRoot: '/tmp/unused-projects',
    dataDir: '/tmp/unused-runtime-data',
    preserveExistingFiles: true,
  });
  expect(mirrored).toEqual([]);

  await fetch(`${baseUrl}/api/projects/task/conversations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Second' }),
  });
  expect(prepareProjectGitWorktreeMock).toHaveBeenCalledTimes(1);
});
