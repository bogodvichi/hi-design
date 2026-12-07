// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWorkspacePermissions, type WorkspaceCollabContext } from '@open-design/contracts';

import { ProjectView } from '../../src/components/ProjectView';
import { navigate } from '../../src/router';
import type {
  AgentInfo,
  AppConfig,
  Conversation,
  DesignSystemSummary,
  Project,
  SkillSummary,
} from '../../src/types';
import {
  cacheTabsLocally,
  createConversation,
  listConversations,
  listMessages,
  loadTabs,
} from '../../src/state/projects';
import { fetchPreviewComments, fetchProjectFiles } from '../../src/providers/registry';
import { useProjectFileEvents } from '../../src/providers/project-events';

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
  FileWorkspace: ({ tabsState, onTabsStateChange, designSystemProject, openRequest, filesRefreshKey }: {
    tabsState: { tabs: string[]; active: string | null };
    filesRefreshKey: number;
    onTabsStateChange: (state: { tabs: string[]; active: string | null }) => void;
    designSystemProject?: DesignSystemSummary | null;
    openRequest?: { name: string; nonce: number } | null;
  }) => {
    useEffect(() => {
      if (!openRequest?.name) return;
      if (tabsState.active === openRequest.name && tabsState.tabs.includes(openRequest.name)) return;
      const tabs = tabsState.tabs.includes(openRequest.name)
        ? tabsState.tabs
        : [...tabsState.tabs, openRequest.name];
      onTabsStateChange({ tabs, active: openRequest.name });
    }, [onTabsStateChange, openRequest?.name, openRequest?.nonce, tabsState.tabs]);
    return (
      <div data-testid="file-workspace" data-files-refresh-key={filesRefreshKey}>
        <output data-testid="workspace-active-tab">{tabsState.active ?? ''}</output>
        <output data-testid="workspace-design-system-id">{designSystemProject?.id ?? ''}</output>
        <button
          type="button"
          onClick={() => onTabsStateChange({ tabs: ['preview.html'], active: 'preview.html' })}
        >
          Open preview
        </button>
        <button
          type="button"
          data-testid="close-all-tabs"
          onClick={() => onTabsStateChange({ tabs: [], active: null })}
        >
          close all tabs
        </button>
      </div>
    );
  },
}));

vi.mock('../../src/components/Loading', () => ({
  CenteredLoader: () => <div data-testid="loader" />,
}));

vi.mock('../../src/components/ChatPane', () => ({
  ChatPane: ({ activeConversationId, sendDisabled, composerWorkingDirRowAccessory }: {
    activeConversationId?: string; sendDisabled?: boolean; composerWorkingDirRowAccessory?: ReactNode;
  }) => (
    <div data-testid="chat-pane" data-conversation-id={activeConversationId} data-send-disabled={sendDisabled}>
      {composerWorkingDirRowAccessory}
    </div>
  ),
}));

vi.mock('../../src/components/DeveloperToolsMenu', () => ({
  DeveloperToolsMenu: ({ taskId, conversationId }: { taskId: string; conversationId: string }) => (
    <span data-testid="developer-tools" data-task-id={taskId} data-chat-id={conversationId} />
  ),
}));

const mockedListConversations = vi.mocked(listConversations);
const mockedCreateConversation = vi.mocked(createConversation);
const mockedListMessages = vi.mocked(listMessages);
const mockedLoadTabs = vi.mocked(loadTabs);
const mockedCacheTabsLocally = vi.mocked(cacheTabsLocally);
const mockedFetchPreviewComments = vi.mocked(fetchPreviewComments);
const mockedFetchProjectFiles = vi.mocked(fetchProjectFiles);
const mockedNavigate = vi.mocked(navigate);

const config: AppConfig = {
  mode: 'api',
  apiKey: '',
  baseUrl: '',
  model: '',
  agentId: null,
  skillId: null,
  designSystemId: null,
};

const project: Project = {
  id: 'project-1',
  name: 'Project 1',
  skillId: null,
  designSystemId: null,
  createdAt: 1,
  updatedAt: 1,
};

const conversation: Conversation = {
  id: 'conv-1',
  projectId: project.id,
  title: null,
  createdAt: 1,
  updatedAt: 1,
};

function renderProjectView(props?: {
  project?: Project;
  designSystems?: DesignSystemSummary[];
  routeFileName?: string | null;
  routeConversationId?: string | null;
  workspaceContext?: WorkspaceCollabContext;
}) {
  return render(
    <ProjectView
      project={props?.project ?? project}
      routeFileName={props?.routeFileName ?? null}
      routeConversationId={props?.routeConversationId ?? null}
      workspaceContextOverride={props?.workspaceContext}
      config={config}
      agents={[] as AgentInfo[]}
      skills={[] as SkillSummary[]}
      designTemplates={[] as SkillSummary[]}
      designSystems={props?.designSystems ?? ([] as DesignSystemSummary[])}
      daemonLive
      onModeChange={vi.fn()}
      onAgentChange={vi.fn()}
      onAgentModelChange={vi.fn()}
      onRefreshAgents={vi.fn()}
      onOpenSettings={vi.fn()}
      onBack={vi.fn()}
      onClearPendingPrompt={vi.fn()}
      onTouchProject={vi.fn()}
      onProjectChange={vi.fn()}
      onProjectsRefresh={vi.fn()}
    />,
  );
}

describe('ProjectView tab URL hydration', () => {
  beforeEach(() => {
    mockedListConversations.mockResolvedValue([conversation]);
    mockedCreateConversation.mockResolvedValue(conversation);
    mockedListMessages.mockResolvedValue([]);
    mockedLoadTabs.mockResolvedValue({ tabs: ['index.html'], active: 'index.html' });
    mockedFetchProjectFiles.mockResolvedValue([]);
    mockedFetchPreviewComments.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('mounts developer tools for the active conversation without Vue publication metadata', async () => {
    renderProjectView({ routeConversationId: conversation.id, routeFileName: 'prototype/index.html' });
    const tools = await screen.findByTestId('developer-tools');
    expect(tools.closest('[data-testid="chat-pane"]')).not.toBeNull();
    expect(tools.dataset.taskId).toBe(project.id);
    expect(tools.dataset.chatId).toBe(conversation.id);
  });

  it('preserves a library file deep link while the new conversation tabs are hydrating', async () => {
    let resolveTabs!: (state: { tabs: string[]; active: string | null }) => void;
    mockedLoadTabs.mockReturnValueOnce(new Promise(resolve => { resolveTabs = resolve; }));
    mockedFetchProjectFiles.mockResolvedValue([
      { name: 'Brief.md', size: 100, mtime: 1, kind: 'text', mime: 'text/markdown' },
    ]);
    renderProjectView({ routeFileName: 'Brief.md', routeConversationId: conversation.id });
    expect(screen.queryByTestId('file-workspace')).toBeNull();
    expect(mockedNavigate.mock.calls.some(([route]) => route.kind === 'project' && route.fileName !== 'Brief.md')).toBe(false);
    await act(async () => resolveTabs({ tabs: ['index.html'], active: 'index.html' }));
    expect(screen.getByTestId('workspace-active-tab').textContent).toBe('Brief.md');
  });

  it('keeps a preview opened while the saved tabs are still loading', async () => {
    const workspaceContext = {
      workspaceId: 'team-hydrating', workspaceType: 'team', workspaceMemberId: 'member-hydrating',
      role: 'owner', lifecycleState: 'active', memberStatus: 'active',
      permissions: buildWorkspacePermissions({ role: 'owner', lifecycleState: 'active' }),
    } as WorkspaceCollabContext;
    const options = { project: { ...project, id: 'hydrating-team-task', workspaceId: workspaceContext.workspaceId }, workspaceContext };
    mockedFetchProjectFiles.mockResolvedValue([
      { name: 'index.html', size: 100, mtime: 1, kind: 'html', mime: 'text/html' },
      { name: 'preview.html', size: 100, mtime: 1, kind: 'html', mime: 'text/html' },
    ]);
    const first = renderProjectView(options);
    await screen.findByTestId('file-workspace');
    first.unmount();
    let resolveTabs!: (state: { tabs: string[]; active: string | null }) => void;
    mockedLoadTabs.mockReturnValueOnce(new Promise(resolve => { resolveTabs = resolve; }));
    renderProjectView(options);
    await waitFor(() => expect(mockedLoadTabs).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: 'Open preview' }));
    expect(screen.getByTestId('workspace-active-tab').textContent).toBe('preview.html');

    await act(async () => resolveTabs({ tabs: ['saved.html'], active: null }));

    expect(screen.getByTestId('workspace-active-tab').textContent).toBe('preview.html');
    expect(mockedCacheTabsLocally).toHaveBeenCalledWith(
      options.project.id,
      expect.objectContaining({ tabs: ['saved.html', 'preview.html'], active: 'preview.html' }),
      workspaceContext,
    );
  });

  it('syncs a persisted active tab to the URL before the file list has hydrated', async () => {
    let resolveFiles!: (files: Awaited<ReturnType<typeof fetchProjectFiles>>) => void;
    mockedFetchProjectFiles.mockReturnValueOnce(new Promise(resolve => { resolveFiles = resolve; }));
    renderProjectView();

    expect(screen.queryByTestId('file-workspace')).toBeNull();
    expect(screen.getByTestId('workspace-restoring-toolbar')).toBeInTheDocument();
    await waitFor(() => {
      expect(mockedNavigate).toHaveBeenCalledWith(
        // The active conversation id is threaded into the URL alongside
        // the active tab so a reload / share preserves the conversation
        // segment of `/projects/:id/conversations/:cid/files/...`
        // (PerishCode + Codex P1 on PR #1508).
        {
          kind: 'project',
          projectId: project.id,
          conversationId: 'conv-1',
          fileName: 'index.html',
        },
        { replace: true },
      );
    });
    expect(screen.queryByTestId('file-workspace')).toBeNull();
    await act(async () => resolveFiles([
      { name: 'index.html', size: 100, mtime: 1, kind: 'html', mime: 'text/html' },
    ]));
    expect(screen.getByTestId('workspace-active-tab').textContent).toBe('index.html');
    expect(screen.queryByTestId('workspace-restoring-toolbar')).toBeNull();
  });

  it.each([false, true])('reconciles the first watcher ready against the loaded files (asset changed: %s)', async (assetChanged) => {
    const files = [
      { name: 'index.html', size: 100, mtime: 1, kind: 'html' as const, mime: 'text/html' },
      { name: 'layout.css', size: 100, mtime: 1, kind: 'text' as const, mime: 'text/css' },
    ];
    mockedFetchProjectFiles.mockResolvedValue(files);
    renderProjectView();

    const workspace = await screen.findByTestId('file-workspace');
    const previewRevision = Number(workspace.dataset.filesRefreshKey);
    const events = vi.mocked(useProjectFileEvents).mock.calls.at(-1)?.[3];
    mockedFetchProjectFiles.mockClear();
    mockedFetchProjectFiles.mockResolvedValue([files[0]!, { ...files[1]!, mtime: assetChanged ? 2 : 1 }]);
    await act(async () => events?.onReady?.());

    expect(mockedFetchProjectFiles).toHaveBeenCalledWith(project.id, expect.objectContaining({ fresh: true }));
    expect(Number(workspace.dataset.filesRefreshKey)).toBe(previewRevision + Number(assetChanged));
  });

  it('restores the file and conversation on the first render while fresh reads are pending', async () => {
    const workspaceContext = {
      workspaceId: 'team-restore', workspaceType: 'team', workspaceMemberId: 'member-restore',
      role: 'owner', lifecycleState: 'active', memberStatus: 'active',
      permissions: buildWorkspacePermissions({ role: 'owner', lifecycleState: 'active' }),
    } as WorkspaceCollabContext;
    const options = { project: { ...project, id: 'recent-team-task', workspaceId: workspaceContext.workspaceId }, workspaceContext };
    const files = [{ name: 'index.html', size: 100, mtime: 1, kind: 'html' as const, mime: 'text/html' }];
    mockedFetchProjectFiles.mockResolvedValue(files);
    mockedListConversations.mockResolvedValue([{ ...conversation, projectId: options.project.id }]);
    const first = renderProjectView(options);
    await screen.findByTestId('file-workspace');
    await screen.findByTestId('chat-pane');
    first.unmount();

    mockedLoadTabs.mockImplementationOnce(() => new Promise(() => {}));
    mockedFetchProjectFiles.mockImplementationOnce(() => new Promise(() => {}));
    mockedListConversations.mockImplementationOnce(() => new Promise(() => {}));
    mockedListMessages.mockImplementationOnce(() => new Promise(() => {}));
    renderProjectView({ ...options, routeConversationId: conversation.id });
    expect(screen.getByTestId('workspace-active-tab').textContent).toBe('index.html');
    expect(screen.getByTestId('chat-pane').dataset.conversationId).toBe(conversation.id);
    expect(screen.getByTestId('chat-pane').dataset.sendDisabled).toBe('true');

    const events = vi.mocked(useProjectFileEvents).mock.calls.at(-1)?.[3];
    const workspace = screen.getByTestId('file-workspace');
    const restoredRefreshKey = workspace.dataset.filesRefreshKey;
    mockedFetchProjectFiles.mockClear();
    await act(async () => events?.onReady?.());
    expect(mockedFetchProjectFiles).toHaveBeenCalledWith(options.project.id, expect.objectContaining({ fresh: true }));
    expect(workspace.dataset.filesRefreshKey).toBe(restoredRefreshKey);

    mockedFetchProjectFiles.mockResolvedValue([{ ...files[0]!, mtime: 2 }]);
    await act(async () => events?.onReady?.());
    expect(Number(workspace.dataset.filesRefreshKey)).toBe(Number(restoredRefreshKey) + 1);
  });

  it('keeps the retired Design System tab disabled for legacy brand-extraction projects', async () => {
    const extractedSystem: DesignSystemSummary = {
      id: 'user:baidu',
      title: '百度一下，你就知道',
      category: 'Custom',
      summary: 'Programmatic extraction from DESIGN.md.',
      swatches: [],
      surface: 'web',
      source: 'user',
      status: 'draft',
      isEditable: true,
    };
    renderProjectView({
      project: {
        ...project,
        name: '百度一下，你就知道',
        designSystemId: null,
        metadata: {
          kind: 'brand',
          importedFrom: 'brand-extraction',
          brandDesignSystemId: 'user:baidu',
        },
      },
      designSystems: [extractedSystem],
    });

    expect(await screen.findByTestId('workspace-design-system-id')).toBeEmptyDOMElement();
  });

  it('does not auto-open the brand design system over a routed file', async () => {
    mockedLoadTabs.mockResolvedValue({ tabs: [], active: null });
    const extractedSystem: DesignSystemSummary = {
      id: 'user:baidu',
      title: '百度一下，你就知道',
      category: 'Custom',
      summary: 'Programmatic extraction from DESIGN.md.',
      swatches: [],
      surface: 'web',
      source: 'user',
      status: 'draft',
      isEditable: true,
    };
    renderProjectView({
      project: {
        ...project,
        name: '百度一下，你就知道',
        metadata: {
          kind: 'brand',
          importedFrom: 'brand-extraction',
          brandDesignSystemId: 'user:baidu',
        },
      },
      designSystems: [extractedSystem],
      routeFileName: 'brand.html',
    });

    await waitFor(() => expect(screen.getByTestId('workspace-active-tab').textContent).toBe('brand.html'));
    expect(mockedCacheTabsLocally.mock.calls.at(-1)).toEqual([
      project.id,
      { tabs: ['brand.html'], active: 'brand.html' },
      null,
    ]);
  });

  it('does not auto-open the brand design system over a persisted active tab', async () => {
    mockedLoadTabs.mockResolvedValue({ tabs: ['brand.html'], active: 'brand.html', hasSavedState: true });
    const extractedSystem: DesignSystemSummary = {
      id: 'user:baidu',
      title: '百度一下，你就知道',
      category: 'Custom',
      summary: 'Programmatic extraction from DESIGN.md.',
      swatches: [],
      surface: 'web',
      source: 'user',
      status: 'draft',
      isEditable: true,
    };
    renderProjectView({
      project: {
        ...project,
        name: '百度一下，你就知道',
        metadata: {
          kind: 'brand',
          importedFrom: 'brand-extraction',
          brandDesignSystemId: 'user:baidu',
        },
      },
      designSystems: [extractedSystem],
    });

    await waitFor(() => expect(screen.getByTestId('workspace-active-tab').textContent).toBe('brand.html'));
    expect(mockedCacheTabsLocally).not.toHaveBeenCalledWith(
      project.id,
      expect.objectContaining({ active: '__design_system__' }),
    );
  });

  it('preserves a restarted deep-linked conversation while its DB conversation list hydrates', async () => {
    // Race shape: `loadTabs` resolves and sets the active tab BEFORE
    // `listConversations` resolves and restores `activeConversationId`. The
    // route already identifies the persisted DB conversation, so the interim
    // tab sync must retain it instead of replacing
    // `/projects/:id/conversations/:cid/files/...` with `/projects/:id/files/...`.
    // Once the list resolves, the same id becomes active and remains canonical.
    let resolveConversations: (value: Conversation[]) => void = () => {};
    const conversationsPromise = new Promise<Conversation[]>((resolve) => {
      resolveConversations = resolve;
    });
    mockedListConversations.mockReturnValue(conversationsPromise);
    mockedLoadTabs.mockResolvedValue({ tabs: ['index.html'], active: 'index.html' });

    renderProjectView({ routeConversationId: conversation.id });

    // First navigate: active tab synced, conversation still loading. The
    // existing route is the only conversation authority available.
    await waitFor(() => {
      expect(mockedNavigate).toHaveBeenCalledWith(
        {
          kind: 'project',
          projectId: project.id,
          conversationId: conversation.id,
          fileName: 'index.html',
        },
        { replace: true },
      );
    });
    expect(mockedNavigate).not.toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: null }),
      { replace: true },
    );

    // Now resolve the conversation list. The routed conversation is present in
    // DB and becomes the active conversation without an intermediate route loss.
    resolveConversations([conversation]);

    await waitFor(() => {
      expect(mockedNavigate).toHaveBeenCalledWith(
        {
          kind: 'project',
          projectId: project.id,
          conversationId: 'conv-1',
          fileName: 'index.html',
        },
        { replace: true },
      );
    });
  });

  it('does not reopen the primary file after the user closes the last tab', async () => {
    mockedLoadTabs.mockResolvedValue({ tabs: [], active: null });
    mockedFetchProjectFiles.mockResolvedValue([
      {
        name: 'index.html',
        path: 'index.html',
        type: 'file',
        size: 1,
        mtime: 1,
        mime: 'text/html',
        kind: 'html',
        artifactManifest: {
          version: 1,
          kind: 'html',
          title: 'Index',
          entry: 'index.html',
          renderer: 'html',
          primary: true,
          exports: ['html'],
        },
      },
    ]);

    renderProjectView();

    await waitFor(() => expect(screen.getByTestId('workspace-active-tab').textContent).toBe('index.html'));
    // Tab state persists synchronously through cacheTabsLocally (the daemon PUT
    // is debounced via persistTabsToDaemonNow); assert on the synchronous cache
    // write so the test stays deterministic without driving the debounce timer.
    expect(mockedCacheTabsLocally).toHaveBeenCalledWith(
      project.id,
      { tabs: ['index.html'], active: 'index.html' },
      null,
    );

    fireEvent.click(screen.getByTestId('close-all-tabs'));

    await waitFor(() => expect(screen.getByTestId('workspace-active-tab').textContent).toBe(''));
    await waitFor(() => {
      expect(mockedCacheTabsLocally.mock.calls.at(-1)).toEqual([
        project.id,
        { tabs: [], active: null },
        null,
      ]);
    });
    // Exactly two writes — the initial primary open and the close-all — proving
    // the primary file is not silently reopened after the last tab closes.
    expect(mockedCacheTabsLocally).toHaveBeenCalledTimes(2);
  });

  it('does not auto-open a project that only contains image and PDF artifacts', async () => {
    mockedLoadTabs.mockResolvedValue({ tabs: [], active: null });
    mockedFetchProjectFiles.mockResolvedValue([
      {
        name: 'cover.png',
        path: 'cover.png',
        type: 'file',
        size: 1,
        mtime: 2,
        mime: 'image/png',
        kind: 'image',
      },
      {
        name: 'brief.pdf',
        path: 'brief.pdf',
        type: 'file',
        size: 1,
        mtime: 1,
        mime: 'application/pdf',
        kind: 'pdf',
      },
    ]);

    renderProjectView();

    await waitFor(() => expect(mockedFetchProjectFiles).toHaveBeenCalled());
    expect(screen.getByTestId('workspace-active-tab').textContent).toBe('');
    expect(mockedCacheTabsLocally).not.toHaveBeenCalled();
  });

  it('does not auto-open the primary file when saved tabs were explicitly empty', async () => {
    mockedLoadTabs.mockResolvedValue({ tabs: [], active: null, hasSavedState: true });
    mockedFetchProjectFiles.mockResolvedValue([
      {
        name: 'index.html',
        path: 'index.html',
        type: 'file',
        size: 1,
        mtime: 1,
        mime: 'text/html',
        kind: 'html',
        artifactManifest: {
          version: 1,
          kind: 'html',
          title: 'Index',
          entry: 'index.html',
          renderer: 'html',
          primary: true,
          exports: ['html'],
        },
      },
    ]);

    renderProjectView();

    await waitFor(() => expect(screen.getByTestId('workspace-active-tab').textContent).toBe(''));
    expect(mockedCacheTabsLocally).not.toHaveBeenCalled();
  });
});
