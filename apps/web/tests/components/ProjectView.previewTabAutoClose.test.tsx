// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeveloperToolsStatus } from '@open-design/contracts';

import { ProjectView } from '../../src/components/ProjectView';
import type {
  AgentInfo,
  AppConfig,
  Conversation,
  DesignSystemSummary,
  Project,
  SkillSummary,
} from '../../src/types';
import {
  createConversation,
  listConversations,
  listMessages,
  loadTabs,
} from '../../src/state/projects';
import { fetchPreviewComments, fetchProjectFiles } from '../../src/providers/registry';
import { refreshDeveloperToolsStatus } from '../../src/providers/developer-tools-status';

const PREVIEW_TAB_ID = '__browser__:dev-preview';

/** The provider replays its last status across mounts; tests publish new objects here. */
const statusStore = vi.hoisted(() => ({
  snapshot: { status: null, unavailable: false } as {
    status: DeveloperToolsStatus | null;
    unavailable: boolean;
  },
}));

vi.mock('../../src/providers/developer-tools-status', () => ({
  useDeveloperToolsStatus: () => statusStore.snapshot,
  refreshDeveloperToolsStatus: vi.fn(),
  adoptDeveloperToolsStatus: vi.fn(),
  markDeveloperToolsStatusUnavailable: vi.fn(),
}));

vi.mock('../../src/i18n', () => ({
  useI18n: () => ({
    locale: 'en',
    setLocale: () => undefined,
    t: (key: string) => key,
  }),
  useT: () => (key: string) => key,
}));

vi.mock('../../src/router', () => ({
  navigate: vi.fn(),
}));

vi.mock('../../src/providers/anthropic', () => ({
  streamMessage: vi.fn(),
}));

vi.mock('../../src/providers/daemon', () => ({
  fetchChatRunStatus: vi.fn(),
  listActiveChatRuns: vi.fn().mockResolvedValue([]),
  listProjectRuns: vi.fn().mockResolvedValue([]),
  publishDaemonRunFinishedEvent: vi.fn(),
  reattachDaemonRun: vi.fn(),
  streamViaDaemon: vi.fn(),
}));

vi.mock('../../src/providers/project-events', () => ({
  useProjectFileEvents: vi.fn(),
}));

vi.mock('../../src/providers/registry', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/registry')>(
    '../../src/providers/registry',
  );
  return {
    ...actual,
    deletePreviewComment: vi.fn(),
    fetchDesignSystem: vi.fn(),
    fetchLiveArtifacts: vi.fn().mockResolvedValue([]),
    fetchPreviewComments: vi.fn(),
    fetchProjectFiles: vi.fn().mockResolvedValue([]),
    fetchSkill: vi.fn(),
    getTemplate: vi.fn(),
    patchPreviewCommentStatus: vi.fn(),
    upsertPreviewComment: vi.fn(),
    writeProjectTextFile: vi.fn(),
  };
});

vi.mock('../../src/state/projects', async () => {
  const actual = await vi.importActual<typeof import('../../src/state/projects')>(
    '../../src/state/projects',
  );
  return {
    ...actual,
    cacheTabsLocally: vi.fn((_projectId: string, state: { tabs: string[]; active: string | null }) => state),
    createConversation: vi.fn(),
    listConversations: vi.fn(),
    listMessages: vi.fn(),
    loadTabs: vi.fn(),
    patchConversation: vi.fn(),
    patchProject: vi.fn(),
    persistTabsToDaemonNow: vi.fn(),
    saveMessage: vi.fn(),
    saveTabs: vi.fn(),
  };
});

vi.mock('../../src/components/AppChromeHeader', () => ({
  AppChromeHeader: ({ children }: { children: ReactNode }) => (
    <header>{children}</header>
  ),
}));

vi.mock('../../src/components/InlineModelSwitcher', () => ({
  InlineModelSwitcher: () => null,
}));

vi.mock('../../src/components/FileWorkspace', () => ({
  DESIGN_SYSTEM_TAB: '__design_system__',
  FileWorkspace: ({ browserCloseRequest }: {
    browserCloseRequest?: { tabId: string; nonce: number } | null;
  }) => (
    <div
      data-testid="file-workspace"
      data-close-request={browserCloseRequest?.tabId ?? ''}
    />
  ),
}));

vi.mock('../../src/components/Loading', () => ({
  CenteredLoader: () => <div data-testid="loader" />,
}));

vi.mock('../../src/components/ChatPane', () => ({
  ChatPane: ({ activeConversationId, composerWorkingDirRowAccessory }: {
    activeConversationId?: string;
    composerWorkingDirRowAccessory?: ReactNode;
  }) => (
    <div data-testid="chat-pane" data-conversation-id={activeConversationId}>
      {composerWorkingDirRowAccessory}
    </div>
  ),
}));

vi.mock('../../src/components/DeveloperToolsMenu', () => ({
  DeveloperToolsMenu: () => <span data-testid="developer-tools" />,
}));

const mockedListConversations = vi.mocked(listConversations);
const mockedListMessages = vi.mocked(listMessages);
const mockedLoadTabs = vi.mocked(loadTabs);
const mockedFetchPreviewComments = vi.mocked(fetchPreviewComments);
const mockedFetchProjectFiles = vi.mocked(fetchProjectFiles);
const mockedCreateConversation = vi.mocked(createConversation);
const mockedRefresh = vi.mocked(refreshDeveloperToolsStatus);

const config: AppConfig = {
  mode: 'api',
  apiKey: '',
  baseUrl: '',
  model: '',
  agentId: null,
  skillId: null,
  designSystemId: null,
};

const NO_AGENTS: AgentInfo[] = [];
const NO_SKILLS: SkillSummary[] = [];
const NO_DESIGN_SYSTEMS: DesignSystemSummary[] = [];
const noop = () => undefined;

type PreviewState = DeveloperToolsStatus['preview']['state'];

function statusWith(state: PreviewState): DeveloperToolsStatus {
  return {
    preview: {
      state,
      url: state === 'running' ? 'http://127.0.0.1:5173/' : null,
      pid: null,
      error: null,
      output: '',
      canRestart: true,
      generation: 1,
    },
    build: null,
  };
}

interface TaskFixture {
  project: Project;
  conversation: Conversation;
}

function taskFixture(projectId: string): TaskFixture {
  return {
    project: {
      id: projectId,
      name: projectId,
      skillId: null,
      designSystemId: null,
      createdAt: 1,
      updatedAt: 1,
    },
    conversation: {
      id: `${projectId}-conversation`,
      projectId,
      title: null,
      createdAt: 1,
      updatedAt: 1,
    },
  };
}

function projectViewElement({ project, conversation }: TaskFixture) {
  return (
    <ProjectView
      project={project}
      routeFileName={null}
      routeConversationId={conversation.id}
      config={config}
      agents={NO_AGENTS}
      skills={NO_SKILLS}
      designTemplates={NO_SKILLS}
      designSystems={NO_DESIGN_SYSTEMS}
      daemonLive
      onModeChange={noop}
      onAgentChange={noop}
      onAgentModelChange={noop}
      onRefreshAgents={noop}
      onOpenSettings={noop}
      onBack={noop}
      onClearPendingPrompt={noop}
      onTouchProject={noop}
      onProjectChange={noop}
      onProjectsRefresh={noop}
    />
  );
}

function closeRequest(): string {
  return screen.getByTestId('file-workspace').dataset.closeRequest ?? '';
}

function mountTask(fixture: TaskFixture, previewTabOpen: boolean) {
  mockedListConversations.mockResolvedValue([fixture.conversation]);
  mockedCreateConversation.mockResolvedValue(fixture.conversation);
  mockedListMessages.mockResolvedValue([]);
  mockedFetchProjectFiles.mockResolvedValue([
    { name: 'index.html', size: 1, mtime: 1, kind: 'html', mime: 'text/html' },
  ]);
  mockedFetchPreviewComments.mockResolvedValue([]);
  mockedLoadTabs.mockResolvedValue({
    tabs: ['index.html'],
    active: previewTabOpen ? PREVIEW_TAB_ID : 'index.html',
    ...(previewTabOpen
      ? {
          browserTabs: [
            {
              id: PREVIEW_TAB_ID,
              insertAfter: 'index.html',
              label: 'Browser',
              url: 'http://127.0.0.1:5173/',
            },
          ],
        }
      : {}),
  });
  const view = render(projectViewElement(fixture));
  const publishStatus = (state: PreviewState, unavailable = false) => {
    act(() => {
      statusStore.snapshot = { status: statusWith(state), unavailable };
      view.rerender(projectViewElement(fixture));
    });
  };
  return { view, publishStatus };
}

/** The preview verdict is keyed by conversation, so wait until it settles. */
async function waitForSettledConversation(fixture: TaskFixture): Promise<void> {
  await screen.findByTestId('file-workspace');
  await waitFor(() => {
    expect(screen.getByTestId('chat-pane').dataset.conversationId).toBe(fixture.conversation.id);
  });
}

describe('ProjectView local-preview tab auto close', () => {
  beforeEach(() => {
    statusStore.snapshot = { status: statusWith('running'), unavailable: false };
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('closes the preview tab after a stopped preview is confirmed by a fresh read', async () => {
    const fixture = taskFixture('auto-close-stopped');
    const { publishStatus } = mountTask(fixture, true);
    await waitForSettledConversation(fixture);
    expect(closeRequest()).toBe('');

    // First dead verdict only arms the hook and forces a daemon re-read.
    publishStatus('stopped');
    expect(mockedRefresh).toHaveBeenLastCalledWith(expect.objectContaining({
      projectId: fixture.project.id,
      conversationId: fixture.conversation.id,
    }));
    expect(closeRequest()).toBe('');

    publishStatus('stopped');
    expect(closeRequest()).toBe(PREVIEW_TAB_ID);
  });

  it('re-checks a dead cached status when the task view is entered', async () => {
    const fixture = taskFixture('auto-close-entered');
    statusStore.snapshot = { status: statusWith('stopped'), unavailable: false };
    const { publishStatus } = mountTask(fixture, true);
    await waitForSettledConversation(fixture);

    // The replayed status is not trusted on its own: the tab survives until a
    // fresh read still reports the preview dead.
    expect(mockedRefresh).toHaveBeenCalled();
    expect(closeRequest()).toBe('');

    publishStatus('failed');
    expect(closeRequest()).toBe(PREVIEW_TAB_ID);
  });

  it('never requests a close while the preview is running', async () => {
    const fixture = taskFixture('auto-close-running');
    const { publishStatus } = mountTask(fixture, true);
    await waitForSettledConversation(fixture);

    publishStatus('running');
    publishStatus('starting');
    expect(mockedRefresh).not.toHaveBeenCalled();
    expect(closeRequest()).toBe('');
  });

  it('never requests a close when the preview tab is not open', async () => {
    const fixture = taskFixture('auto-close-closed-tab');
    statusStore.snapshot = { status: statusWith('stopped'), unavailable: false };
    const { publishStatus } = mountTask(fixture, false);
    await waitForSettledConversation(fixture);

    publishStatus('stopped');
    publishStatus('stopped');
    expect(mockedRefresh).not.toHaveBeenCalled();
    expect(closeRequest()).toBe('');
  });

  it('keeps the tab when a failed status read cannot confirm the verdict', async () => {
    const fixture = taskFixture('auto-close-unavailable');
    const { publishStatus } = mountTask(fixture, true);
    await waitForSettledConversation(fixture);

    publishStatus('stopped');
    publishStatus('stopped', true);
    expect(closeRequest()).toBe('');
  });
});
