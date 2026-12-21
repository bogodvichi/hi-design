// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { Brand, LinkedDirAccessDecision } from '@open-design/contracts';
import type { ComponentProps, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ProjectView } from '../../src/components/ProjectView';
import { BROWSER_PAGE_ARCHIVE_SCHEMA } from '../../src/components/design-browser-tools';
import { useI18n } from '../../src/i18n';
import type { TodoItem } from '../../src/runtime/todos';
import type {
  AgentInfo,
  AppConfig,
  ChatMessage,
  Conversation,
  DesignSystemSummary,
  Project,
  ProjectFile,
  SkillSummary,
} from '../../src/types';
import {
  createConversation,
  listConversations,
  listMessages,
  saveMessage,
} from '../../src/state/projects';
import { fetchPreviewComments, fetchProjectFiles } from '../../src/providers/registry';
import { streamViaDaemon } from '../../src/providers/daemon';
import { useProjectFileEvents } from '../../src/providers/project-events';
import { resetSharedCancellableGet } from '../../src/lib/shared-cancellable-get';
import {
  cancelBrandExtraction,
  continueBrandExtraction,
  extractBrandFromHtml,
  fetchBrands,
} from '../../src/runtime/brands';

const brandBrowserBridgeMocks = vi.hoisted(() => ({
  getBrandBrowser: vi.fn(),
}));
const registryOriginals = vi.hoisted(() => ({
  fetchProjectFiles: null as null | ((
    projectId: string,
    options?: {
      signal?: AbortSignal;
      workspaceContext?: import('@open-design/contracts').WorkspaceCollabContext | null;
      fresh?: boolean;
      requireAuthoritative?: boolean;
    },
  ) => Promise<ProjectFile[]>),
}));

const fileWorkspaceSpy = vi.hoisted(() => vi.fn());
const chatPaneSpy = vi.hoisted(() => vi.fn());
const developerToolsMenuSpy = vi.hoisted(() => vi.fn());

type MockChatPaneProps = {
  messages?: ChatMessage[];
  activeConversationId?: string | null;
  initialDraft?: string;
  composerWorkingDirRowAccessory?: ReactNode;
  onContinueRemainingTasks?: (message: ChatMessage, todos: TodoItem[]) => Promise<boolean>;
  onLinkedDirAccessResolved?: (project: Project, request: LinkedDirAccessDecision) => void;

};

vi.mock('../../src/i18n', () => ({
  useI18n: vi.fn(() => ({
    locale: 'en',
    setLocale: () => undefined,
    t: (key: string) => key,
  })),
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

vi.mock('../../src/collab/useProjectWorkspaceScope', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/collab/useProjectWorkspaceScope')>()),
  useProjectWorkspaceScope: (projectId: string) => ({
    loading: false,
    scope: {
      kind: 'unbound',
      projectId,
      workspaceId: null,
      context: null,
    },
  }),
}));

vi.mock('../../src/runtime/brands', async () => {
  const actual = await vi.importActual<typeof import('../../src/runtime/brands')>(
    '../../src/runtime/brands',
  );
  return {
    ...actual,
    cancelBrandExtraction: vi.fn().mockResolvedValue({ ok: true, status: 'failed' }),
    continueBrandExtraction: vi.fn().mockResolvedValue({
      ok: true,
      result: {
        id: 'brand-retry',
        projectId: 'brand-retry',
        conversationId: 'conv-brand-retry',
        sourceUrl: 'https://economist.com/',
        status: 'extracting',
        designSystemId: 'user:brand-retry',
      },
    }),
    extractBrandFromHtml: vi.fn().mockResolvedValue({
      ok: true,
      result: {
        id: 'brand-retry',
        brand: null,
        designSystemId: 'user:brand-retry',
        projectId: 'brand-retry',
        files: [],
      },
    }),
    fetchBrands: vi.fn().mockResolvedValue([]),
  };
});

vi.mock('../../src/runtime/brand-browser-bridge', () => ({
  BRAND_BROWSER_TAB_ID: '__browser__:1',
  getBrandBrowser: brandBrowserBridgeMocks.getBrandBrowser,
}));

vi.mock('../../src/providers/registry', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/registry')>(
    '../../src/providers/registry',
  );
  registryOriginals.fetchProjectFiles = actual.fetchProjectFiles;
  return {
    ...actual,
    deletePreviewComment: vi.fn(),
    fetchDesignSystem: vi.fn(),
    fetchLiveArtifacts: vi.fn().mockResolvedValue([]),
    fetchPreviewComments: vi.fn(),
    fetchProjectFiles: vi.fn(actual.fetchProjectFiles),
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
    createConversation: vi.fn(),
    listConversations: vi.fn(),
    listMessages: vi.fn(),
    loadTabs: vi.fn().mockResolvedValue({ tabs: [], active: null }),
    patchConversation: vi.fn(),
    patchProject: vi.fn(),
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
  FileWorkspace: (props: {
    openRequest?: { name: string } | null;
    browserOpenRequest?: { tabId?: string; url: string; nonce: number } | null;
    onBrandExtractionStopRequest?: () => void;
    designSystemEditable?: boolean;
    filesRefreshKey?: number;
    filesGeneration?: number;
    files?: ProjectFile[];
    onRefreshFiles?: (options?: { fresh?: boolean }) => Promise<{
      acceptedGeneration: number | null;
    }>;
  }) => {
    fileWorkspaceSpy(props);
    return <div data-testid="file-workspace" />;
  },
}));

vi.mock('../../src/components/Loading', () => ({
  CenteredLoader: () => <div data-testid="loader" />,
}));

vi.mock('../../src/components/DeveloperToolsMenu', () => ({
  DeveloperToolsMenu: (props: { taskId: string; conversationId: string }) => {
    developerToolsMenuSpy(props);
    return <div data-testid="developer-tools" />;
  },
}));

vi.mock('../../src/components/ChatPane', () => ({
  ChatPane: (props: MockChatPaneProps) => {
    chatPaneSpy(props);
    return (
      <>
        <div data-testid="active-conversation">{props.activeConversationId ?? ''}</div>
        <div data-testid="chat-message-content">
          {props.messages?.map((message) => message.content).join('\n') ?? ''}
        </div>
        <textarea
          data-testid="chat-composer-input"
          readOnly
          value={props.initialDraft ?? ''}
        />
        {props.composerWorkingDirRowAccessory}
      </>
    );
  },
}));

const mockedListConversations = vi.mocked(listConversations);
const mockedCreateConversation = vi.mocked(createConversation);
const mockedListMessages = vi.mocked(listMessages);
const mockedFetchPreviewComments = vi.mocked(fetchPreviewComments);
const mockedFetchProjectFiles = vi.mocked(fetchProjectFiles);
const mockedUseProjectFileEvents = vi.mocked(useProjectFileEvents);
const mockedCancelBrandExtraction = vi.mocked(cancelBrandExtraction);
const mockedContinueBrandExtraction = vi.mocked(continueBrandExtraction);
const mockedExtractBrandFromHtml = vi.mocked(extractBrandFromHtml);
const mockedFetchBrands = vi.mocked(fetchBrands);
const mockedSaveMessage = vi.mocked(saveMessage);

const config: AppConfig = {
  mode: 'api',
  apiProtocol: 'openai',
  apiKey: 'byok-test-key',
  baseUrl: 'https://api.openai.com/v1',
  model: 'api-model',
  agentId: null,
  skillId: null,
  designSystemId: null,
};

const project = (id: string, pendingPrompt?: string): Project => ({
  id,
  name: `Project ${id}`,
  skillId: null,
  designSystemId: null,
  createdAt: 1,
  updatedAt: 1,
  ...(pendingPrompt ? { pendingPrompt } : {}),
});

const conversation = (projectId: string): Conversation => ({
  id: `conv-${projectId}`,
  projectId,
  title: null,
  createdAt: 1,
  updatedAt: 1,
});

function projectViewElement(
  currentProject: Project,
  onClearPendingPrompt = vi.fn(),
  overrides: Partial<ComponentProps<typeof ProjectView>> = {},
) {
  return (
    <ProjectView
      project={currentProject}
      routeFileName={null}
      config={config}
      agents={[] as AgentInfo[]}
      skills={[] as SkillSummary[]}
      designTemplates={[] as SkillSummary[]}
      designSystems={[] as DesignSystemSummary[]}
      daemonLive
      onModeChange={vi.fn()}
      onAgentChange={vi.fn()}
      onAgentModelChange={vi.fn()}
      onRefreshAgents={vi.fn()}
      onOpenSettings={vi.fn()}
      onBack={vi.fn()}
      onClearPendingPrompt={onClearPendingPrompt}
      onTouchProject={vi.fn()}
      onProjectChange={vi.fn()}
      onProjectsRefresh={vi.fn()}
      {...overrides}
    />
  );
}

function renderProjectView(
  currentProject: Project,
  onClearPendingPrompt = vi.fn(),
  overrides: Partial<ComponentProps<typeof ProjectView>> = {},
) {
  return render(projectViewElement(currentProject, onClearPendingPrompt, overrides));
}

describe('ProjectView pending prompt seeding', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    vi.mocked(useI18n).mockReset();
    mockedListConversations.mockImplementation(async (projectId) => [
      conversation(projectId),
    ]);
    mockedCreateConversation.mockImplementation(async (projectId) =>
      conversation(projectId),
    );
    mockedListMessages.mockResolvedValue([]);
    mockedFetchPreviewComments.mockResolvedValue([]);
    mockedFetchProjectFiles.mockResolvedValue([]);
    mockedFetchBrands.mockResolvedValue([]);
    brandBrowserBridgeMocks.getBrandBrowser.mockReturnValue(null);
  });

  afterEach(() => {
    cleanup();
    resetSharedCancellableGet();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('prefills chat once when the project has a pending prompt and requests persistence clear', async () => {
    const onClearPendingPrompt = vi.fn();
    renderProjectView(project('with-prompt', 'Use this prompt'), onClearPendingPrompt);

    await waitFor(() => {
      expect(composerValue()).toBe('Use this prompt');
    });
    expect(onClearPendingPrompt).toHaveBeenCalledTimes(1);
  });

  it('mounts developer tools for every project and assumes capabilities for Vue projects', async () => {
    const cases: Array<{
      id: string;
      metadata: Project['metadata'];
      assumedCapabilities: boolean;
    }> = [
      {
        id: 'confirmed-vue',
        metadata: {
          kind: 'prototype',
          framework: 'vue',
          vueArtifactCheck: { status: 'confirmed' },
        },
        assumedCapabilities: true,
      },
      {
        id: 'unresolved-vue',
        metadata: {
          kind: 'prototype',
          framework: 'vue',
          vueArtifactCheck: { status: 'unresolved' },
        },
        assumedCapabilities: true,
      },
      {
        id: 'confirmed-other',
        metadata: {
          kind: 'prototype',
          framework: 'other',
          vueArtifactCheck: { status: 'not-applicable' },
        },
        assumedCapabilities: false,
      },
      { id: 'unclassified', metadata: { kind: 'prototype' }, assumedCapabilities: false },
    ];

    for (const currentCase of cases) {
      developerToolsMenuSpy.mockClear();
      const currentProject: Project = {
        ...project(currentCase.id),
        metadata: currentCase.metadata,
      };
      renderProjectView(currentProject);
      await waitFor(() => {
        expect(screen.getByTestId('active-conversation').textContent)
          .toBe(`conv-${currentProject.id}`);
      });
      expect(screen.getByTestId('developer-tools')).toBeInTheDocument();
      expect(developerToolsMenuSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          taskId: currentProject.id,
          conversationId: `conv-${currentProject.id}`,
          assumedCapabilities: currentCase.assumedCapabilities,
        }),
      );
      cleanup();
    }
  });

  it('commits refreshed file metadata and its generation key atomically', async () => {
    const oldFile: ProjectFile = {
      name: 'index.html',
      path: 'index.html',
      size: 100,
      mtime: 1_000,
      kind: 'html',
      mime: 'text/html',
    };
    const newFile: ProjectFile = { ...oldFile, size: 120, mtime: 2_000 };
    mockedFetchProjectFiles.mockResolvedValueOnce([oldFile]);

    renderProjectView(project('atomic-files'));
    await waitFor(() => {
      const props = fileWorkspaceSpy.mock.calls.at(-1)?.[0];
      expect(props?.files).toEqual([oldFile]);
      expect(props?.filesRefreshKey).toBe(0);
    });

    let resolveRefresh!: (files: ProjectFile[]) => void;
    mockedFetchProjectFiles.mockImplementationOnce(() => new Promise((resolve) => {
      resolveRefresh = resolve;
    }));
    const handleProjectEvent = mockedUseProjectFileEvents.mock.calls.at(-1)?.[2] as
      | ((event: { type: 'file-changed'; path: string; kind: 'change' }) => void)
      | undefined;
    expect(handleProjectEvent).toBeTypeOf('function');
    const callsBeforeEvent = fileWorkspaceSpy.mock.calls.length;

    act(() => {
      handleProjectEvent?.({ type: 'file-changed', path: 'index.html', kind: 'change' });
    });
    await waitFor(() => expect(mockedFetchProjectFiles).toHaveBeenCalledTimes(2));

    const pendingCalls = fileWorkspaceSpy.mock.calls.slice(callsBeforeEvent);
    expect(pendingCalls.some(([props]) => (
      props.filesRefreshKey === 1 && props.files?.[0]?.mtime === oldFile.mtime
    ))).toBe(false);

    resolveRefresh([newFile]);
    await waitFor(() => {
      const props = fileWorkspaceSpy.mock.calls.at(-1)?.[0];
      expect(props?.filesRefreshKey).toBe(1);
      expect(props?.files).toEqual([newFile]);
    });
  });

  it('advances the accepted file generation for a fresh same-key revalidation', async () => {
    const oldFile: ProjectFile = {
      name: 'index.html',
      path: 'index.html',
      size: 100,
      mtime: 1_000,
      kind: 'html',
      mime: 'text/html',
    };
    const recreatedFile: ProjectFile = { ...oldFile, size: 120, mtime: 2_000 };
    mockedFetchProjectFiles
      .mockResolvedValueOnce([oldFile])
      .mockResolvedValueOnce([recreatedFile]);

    renderProjectView(project('same-key-generation'));
    await waitFor(() => {
      const props = fileWorkspaceSpy.mock.calls.at(-1)?.[0];
      expect(props?.files).toEqual([oldFile]);
      expect(props?.filesRefreshKey).toBe(0);
      expect(props?.filesGeneration).toBe(1);
    });

    const onRefreshFiles = fileWorkspaceSpy.mock.calls.at(-1)?.[0]?.onRefreshFiles;
    expect(onRefreshFiles).toBeTypeOf('function');
    let refreshResult: { acceptedGeneration: number | null } | undefined;
    await act(async () => {
      refreshResult = await onRefreshFiles?.({ fresh: true });
    });

    await waitFor(() => {
      const props = fileWorkspaceSpy.mock.calls.at(-1)?.[0];
      expect(props?.files).toEqual([recreatedFile]);
      expect(props?.filesRefreshKey).toBe(0);
      expect(props?.filesGeneration).toBe(2);
    });
    expect(refreshResult).toEqual({ acceptedGeneration: 2 });
    expect(mockedFetchProjectFiles.mock.calls.at(-1)?.[1]?.fresh).toBe(true);
  });

  it('does not advance the file generation when a fresh revalidation fails', async () => {
    const file: ProjectFile = {
      name: 'index.html',
      path: 'index.html',
      size: 100,
      mtime: 1_000,
      kind: 'html',
      mime: 'text/html',
    };
    mockedFetchProjectFiles
      .mockResolvedValueOnce([file])
      .mockRejectedValueOnce(new Error('files unavailable'));

    renderProjectView(project('failed-generation'));
    await waitFor(() => {
      const props = fileWorkspaceSpy.mock.calls.at(-1)?.[0];
      expect(props?.files).toEqual([file]);
      expect(props?.filesGeneration).toBe(1);
    });

    const onRefreshFiles = fileWorkspaceSpy.mock.calls.at(-1)?.[0]?.onRefreshFiles;
    await expect(onRefreshFiles?.({ fresh: true })).resolves.toEqual({
      acceptedGeneration: null,
    });

    const finalProps = fileWorkspaceSpy.mock.calls.at(-1)?.[0];
    expect(finalProps?.files).toEqual([file]);
    expect(finalProps?.filesRefreshKey).toBe(0);
    expect(finalProps?.filesGeneration).toBe(1);
    expect(mockedFetchProjectFiles.mock.calls.at(-1)?.[1]).toMatchObject({
      fresh: true,
      requireAuthoritative: true,
    });
  });

  it('forces a fresh project-files read when a file event races an older in-flight read', async () => {
    const oldFile: ProjectFile = {
      name: 'index.html',
      path: 'index.html',
      size: 100,
      mtime: 1_000,
      kind: 'html',
      mime: 'text/html',
    };
    const newFile: ProjectFile = { ...oldFile, size: 120, mtime: 2_000 };
    const actualFetchProjectFiles = registryOriginals.fetchProjectFiles;
    if (!actualFetchProjectFiles) throw new Error('expected actual fetchProjectFiles');
    mockedFetchProjectFiles.mockImplementation(actualFetchProjectFiles);
    resetSharedCancellableGet();

    let fileReads = 0;
    let phase: 'initial' | 'older-inflight' | 'fresh' = 'initial';
    let olderInflightReads = 0;
    let resolveOlderRead!: () => void;
    const olderRead = new Promise<void>((resolve) => {
      resolveOlderRead = resolve;
    });
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string'
        ? input
        : input instanceof Request
          ? input.url
          : String(input);
      if (!url.endsWith('/api/projects/inflight-files/files')) {
        return new Response('', { status: 404 });
      }
      fileReads += 1;
      if (phase === 'older-inflight') {
        olderInflightReads += 1;
        await olderRead;
        return new Response(JSON.stringify({ files: [oldFile] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({
        files: [phase === 'fresh' ? newFile : oldFile],
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }));

    renderProjectView(project('inflight-files'));
    await waitFor(() => {
      const props = fileWorkspaceSpy.mock.calls.at(-1)?.[0];
      expect(props?.files).toEqual([oldFile]);
      expect(props?.filesRefreshKey).toBe(0);
    });

    resetSharedCancellableGet();
    phase = 'older-inflight';
    const onRefreshFiles = fileWorkspaceSpy.mock.calls.at(-1)?.[0]?.onRefreshFiles;
    expect(onRefreshFiles).toBeTypeOf('function');
    const olderRefresh = onRefreshFiles?.();
    await waitFor(() => expect(olderInflightReads).toBe(1));

    phase = 'fresh';
    const handleProjectEvent = mockedUseProjectFileEvents.mock.calls.at(-1)?.[2] as
      | ((event: { type: 'file-changed'; path: string; kind: 'change' }) => void)
      | undefined;
    act(() => {
      handleProjectEvent?.({ type: 'file-changed', path: 'index.html', kind: 'change' });
    });

    await waitFor(() => expect(fileReads).toBeGreaterThan(olderInflightReads + 1));
    await waitFor(() => {
      const props = fileWorkspaceSpy.mock.calls.at(-1)?.[0];
      expect(props?.files).toEqual([newFile]);
      expect(props?.filesRefreshKey).toBe(1);
    });

    resolveOlderRead();
    await olderRefresh;
    await Promise.resolve();
    const finalProps = fileWorkspaceSpy.mock.calls.at(-1)?.[0];
    expect(finalProps?.files).toEqual([newFile]);
    expect(finalProps?.filesRefreshKey).toBe(1);
  });

  it('bypasses a settled project-files result still inside the shared one-second TTL', async () => {
    const oldFile: ProjectFile = {
      name: 'index.html',
      path: 'index.html',
      size: 100,
      mtime: 1_000,
      kind: 'html',
      mime: 'text/html',
    };
    const newFile: ProjectFile = { ...oldFile, size: 120, mtime: 2_000 };
    const actualFetchProjectFiles = registryOriginals.fetchProjectFiles;
    if (!actualFetchProjectFiles) throw new Error('expected actual fetchProjectFiles');
    mockedFetchProjectFiles.mockImplementation(actualFetchProjectFiles);
    resetSharedCancellableGet();

    let fileReads = 0;
    let servedFiles = [oldFile];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string'
        ? input
        : input instanceof Request
          ? input.url
          : String(input);
      if (!url.endsWith('/api/projects/settled-files/files')) {
        return new Response('', { status: 404 });
      }
      fileReads += 1;
      return new Response(JSON.stringify({ files: servedFiles }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }));

    renderProjectView(project('settled-files'));
    await waitFor(() => {
      const props = fileWorkspaceSpy.mock.calls.at(-1)?.[0];
      expect(props?.files).toEqual([oldFile]);
      expect(props?.filesRefreshKey).toBe(0);
    });
    await new Promise((resolve) => window.setTimeout(resolve, 20));
    const cachedReadCount = fileReads;
    expect(cachedReadCount).toBeGreaterThan(0);

    servedFiles = [newFile];
    const handleProjectEvent = mockedUseProjectFileEvents.mock.calls.at(-1)?.[2] as
      | ((event: { type: 'file-changed'; path: string; kind: 'change' }) => void)
      | undefined;
    act(() => {
      handleProjectEvent?.({ type: 'file-changed', path: 'index.html', kind: 'change' });
    });

    await waitFor(() => expect(fileReads).toBeGreaterThan(cachedReadCount));
    expect(mockedFetchProjectFiles.mock.calls.some(([, options]) => options?.fresh === true)).toBe(true);
    await waitFor(() => {
      const props = fileWorkspaceSpy.mock.calls.at(-1)?.[0];
      expect(props?.files).toEqual([newFile]);
      expect(props?.filesRefreshKey).toBe(1);
    });
  });

  it('auto-sends the Home-carried workspace context with the first user message', async () => {
    const projectId = 'with-context';
    const workspaceItem = {
      id: 'project:reference-a',
      kind: 'project',
      label: 'Reference A',
      title: 'Reference A',
      path: 'reference-a',
      absolutePath: '/tmp/open-design/missing-reference-a',
    };
    window.sessionStorage.setItem(`od:auto-send-first:${projectId}`, '1');
    window.sessionStorage.setItem(
      `od:auto-send-context:${projectId}`,
      JSON.stringify({ workspaceItems: [workspaceItem] }),
    );

    renderProjectView(project(projectId, 'Use the reference project'));

    await waitFor(() => {
      expect(mockedSaveMessage).toHaveBeenCalled();
    });
    const userMessageCall = mockedSaveMessage.mock.calls.find(
      ([, , message]) => message.role === 'user',
    );
    expect(userMessageCall?.[0]).toBe(projectId);
    expect(userMessageCall?.[1]).toBe(`conv-${projectId}`);
    expect(userMessageCall?.[2]).toEqual(expect.objectContaining({
      role: 'user',
      content: 'Use the reference project',
      runContext: {
        workspaceItems: [workspaceItem],
      },
    }));
  });

  it('auto-sends the session-carried prompt when the project projection drops pendingPrompt', async () => {
    const projectId = 'with-session-prompt';
    const prompt = 'Create the artifact after the project list refreshes';
    window.sessionStorage.setItem(`od:auto-send-first:${projectId}`, '1');
    window.sessionStorage.setItem(`od:auto-send-prompt:${projectId}`, prompt);

    renderProjectView(project(projectId));

    await waitFor(() => {
      expect(mockedSaveMessage).toHaveBeenCalled();
    });
    const userMessageCall = mockedSaveMessage.mock.calls.find(
      ([, , message]) => message.role === 'user',
    );
    expect(userMessageCall?.[2]).toEqual(expect.objectContaining({
      role: 'user',
      content: prompt,
    }));
    expect(window.sessionStorage.getItem(`od:auto-send-first:${projectId}`)).toBeNull();
    expect(window.sessionStorage.getItem(`od:auto-send-prompt:${projectId}`)).toBeNull();
  });

  it.each([
    {
      language: 'en-US',
      opening: 'Review these items carried over from the previous turn. Their recorded status may be stale.',
      checkEvidence: 'Compare them with the current files and existing verification evidence before editing, rebuilding, or running checks.',
      reuseEvidence: 'Reuse passing results that still apply to the current inputs and deliverable.',
      finishVerified: 'If all items are verified, finish after updating the list and citing the existing evidence.',
    },
    {
      language: 'zh-HK',
      opening: '请核对上一轮留下的以下待办项。清单记录可能已过时。',
      checkEvidence: '在编辑文件、重新构建或运行检查前，请先将待办项与当前项目文件及已有的验证证据核对。',
      reuseEvidence: '复用仍适用于当前输入和交付物的通过结果。',
      finishVerified: '若所有事项都已核验完成，更新清单并引用现有证据后结束。',
    },
  ])('localizes the todo continuation prompt for $language and checks existing evidence', async ({
    language,
    opening,
    checkEvidence,
    reuseEvidence,
    finishVerified,
  }) => {
    const { I18nProvider, useI18n: useRealI18n } =
      await vi.importActual<typeof import('../../src/i18n')>('../../src/i18n');
    vi.mocked(useI18n).mockImplementation(useRealI18n);
    vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue([language]);
    const assistant: ChatMessage = {
      id: 'dark-mode-delivery',
      role: 'assistant',
      content: 'Dark mode shipped. All skin, browser and offline checks passed.',
      createdAt: 1,
      runStatus: 'succeeded',
    };
    mockedListMessages.mockResolvedValue([assistant]);
    render(<I18nProvider>{projectViewElement(project('continue-todos'))}</I18nProvider>);
    await waitFor(() => expect(latestChatPaneProps().messages).toEqual([assistant]));

    await act(async () => {
      await latestChatPaneProps().onContinueRemainingTasks!(assistant, [
        { content: 'Rebuild standalone HTML', status: 'pending' },
        { content: 'Verify dark mode', status: 'in_progress', activeForm: 'Verifying dark mode' },
      ]);
    });

    const userMessage = mockedSaveMessage.mock.calls.find(([, , message]) => message.role === 'user')?.[2];
    const prompt = userMessage?.content;
    expect(prompt?.startsWith(opening + '\n\n1. Rebuild standalone HTML\n2. Verify dark mode\n\n')).toBe(true);
    expect(prompt).not.toMatch(/\[pending\]|\[in_progress\]|Verifying dark mode/);
    expect(prompt).toContain(checkEvidence);
    expect(prompt).toContain(reuseEvidence);
    expect(prompt).toContain(finishVerified);
  });

  it('keeps the Home auto-send pending when preflight rejects transiently, then retries after recovery', async () => {
    const projectId = 'auto-send-retry';
    const currentProject = project(projectId, 'Create the artifact');
    const onClearPendingPrompt = vi.fn();
    const onOpenSettings = vi.fn();
    window.sessionStorage.setItem(`od:auto-send-first:${projectId}`, '1');

    const view = renderProjectView(currentProject, onClearPendingPrompt, {
      config: {
        ...config,
        apiKey: '',
      },
      onOpenSettings,
    });

    await waitFor(() => {
      expect(onOpenSettings).toHaveBeenCalledWith('execution');
    });
    expect(mockedSaveMessage).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(`od:auto-send-first:${projectId}`)).toBe('1');

    view.rerender(projectViewElement(currentProject, onClearPendingPrompt, {
      config,
      onOpenSettings,
    }));

    await waitFor(() => {
      expect(mockedSaveMessage).toHaveBeenCalled();
    });
    expect(window.sessionStorage.getItem(`od:auto-send-first:${projectId}`)).toBeNull();
  });

  it.each(['new approval', 'saved approval'])(
    'continues from a %s without saving another user message', async (source) => {
      const currentProject = project('linked-dir-approval');
      const conversationId = `conv-${currentProject.id}`;
      const dir = '/Users/me/linked';
      const updated: Project = {
        ...currentProject,
        metadata: { kind: 'prototype', linkedDirs: [dir], linkedWritableDirs: [dir] },
      };
      const previousMessages: ChatMessage[] = [
        { id: 'original-user', role: 'user', content: 'Update the linked folder' },
        { id: 'requesting-reply', role: 'assistant', content: 'I need permission to update it.', runStatus: 'succeeded' },
      ];
      mockedListMessages.mockResolvedValue(previousMessages);
      const onProjectChange = vi.fn();
      if (source === 'saved approval') {
        window.localStorage.setItem(`od:chat-queued-sends:${currentProject.id}:v1`, JSON.stringify([{
          id: 'linked-dir-access-request-1',
          conversationId,
          prompt: '已批准目录写入权限，请从中断处继续当前任务。',
          attachments: [],
          commentAttachments: [],
          meta: { clientRequestId: 'linked-dir-access-request-1' },
          createdAt: 2,
        }]));
      }
      renderProjectView(currentProject, vi.fn(), {
        onProjectChange,
        config: { ...config, mode: 'daemon', agentId: 'opencode' },
      });
      if (source === 'new approval') {
        await waitFor(() => expect(latestChatPaneProps().messages).toEqual(previousMessages));
        await act(async () => {
          latestChatPaneProps().onLinkedDirAccessResolved?.(updated, {
            requestId: 'request-1',
            projectId: currentProject.id,
            conversationId,
            assistantMessageId: 'requesting-reply',
            dir,
            canonicalDir: dir,
            reason: 'Continue the task',
            source: 'agent',
            status: 'approved',
            requestedAt: 1,
            expiresAt: 2,
            resolvedAt: 2,
          });
        });
        expect(onProjectChange).toHaveBeenCalledWith(updated);
      }

      await waitFor(() => expect(streamViaDaemon).toHaveBeenCalledWith(expect.objectContaining({
        projectId: currentProject.id,
        conversationId,
        userMessageId: null,
        linkedDirAccessRequestId: 'request-1',
        history: previousMessages,
      })));
      expect(latestChatPaneProps().messages?.filter(message => message.role === 'user')).toEqual([previousMessages[0]]);
      expect(mockedSaveMessage.mock.calls.some(([, , message]) => message.role === 'user')).toBe(false);
    },
  );

  it('does not prefill when re-entering a project after the pending prompt was cleared', async () => {
    renderProjectView(project('cleared'));

    await waitFor(() => {
      expect(composerValue()).toBe('');
    });
  });

  it('refreshes design systems when a brand project references a missing backing system', async () => {
    const onDesignSystemsRefresh = vi.fn();
    renderProjectView(
      {
        ...project('brand-draft'),
        metadata: {
          kind: 'brand',
          importedFrom: 'brand-extraction',
          brandId: 'brand-draft',
          brandDesignSystemId: 'user:brand-draft',
        },
      },
      vi.fn(),
      { onDesignSystemsRefresh },
    );

    await waitFor(() => expect(onDesignSystemsRefresh).toHaveBeenCalledTimes(1));
  });

  it('auto-opens a draft design system tab before the registry summary refreshes', async () => {
    renderProjectView(
      {
        ...project('brand-draft-open'),
        metadata: {
          kind: 'brand',
          importedFrom: 'brand-extraction',
          brandId: 'brand-draft-open',
          brandSourceUrl: 'https://nexu.io/',
          brandDesignSystemId: 'user:brand-draft-open',
        },
      },
    );

    await waitFor(() => {
      expect(
        fileWorkspaceSpy.mock.calls.some(([props]) =>
          props.openRequest?.name === '__design_system__',
        ),
      ).toBe(true);
    });
  });

  it('auto-opens the design system tab once a brand extraction backing system is available', async () => {
    renderProjectView(
      {
        ...project('brand-ready'),
        metadata: {
          kind: 'brand',
          importedFrom: 'brand-extraction',
          brandId: 'brand-ready',
          brandDesignSystemId: 'user:brand-ready',
        },
      },
      vi.fn(),
      {
        designSystems: [
          {
            id: 'user:brand-ready',
            title: 'Brand Ready',
            category: 'Brands',
            summary: '',
            swatches: [],
            surface: 'web',
            body: '# Brand Ready',
            source: 'user',
            status: 'draft',
            isEditable: true,
          } as DesignSystemSummary,
        ],
      },
    );

    await waitFor(() => {
      expect(
        fileWorkspaceSpy.mock.calls.some(([props]) =>
          props.openRequest?.name === '__design_system__',
        ),
      ).toBe(true);
    });
  });

  // recvqb6mfyqXLD: a design system materialized from a teammate's team share
  // is only mutable by whoever can manage that share — the same server-side
  // verdict (`canMutateUserDesignSystem`) mirrored onto the design system's
  // `canMutate` field. This tab is a genuinely separate surface from
  // `DesignSystemsTab`'s own team-tab pane (fixed earlier): `projectCollab
  // .viewerOnly` does not catch it, because team-sharing a design system does
  // not also register its backing project as team-shared at the project-
  // collab/hub level, so `designSystemEditable` needs its own signal off the
  // `designSystems` list this project's design-system tab already reads.
  it('disables the in-project design system tab for a team-synced design system the caller may not manage', async () => {
    renderProjectView(
      {
        ...project('teammate-ds-project'),
        designSystemId: 'user:teammate-ds',
        metadata: {
          kind: 'other',
          importedFrom: 'design-system',
          entryFile: 'DESIGN.md',
          sourceFileName: 'user:teammate-ds',
        },
      },
      vi.fn(),
      {
        designSystems: [
          {
            id: 'user:teammate-ds',
            title: 'Teammate DS',
            category: 'Custom',
            summary: '',
            swatches: [],
            surface: 'web',
            body: '# Teammate DS',
            source: 'user',
            status: 'draft',
            isEditable: true,
            teamSynced: true,
            canMutate: false,
          } as DesignSystemSummary,
        ],
      },
    );

    await waitFor(() => {
      expect(fileWorkspaceSpy.mock.calls.length).toBeGreaterThan(0);
    });
    expect(fileWorkspaceSpy.mock.calls.at(-1)?.[0].designSystemEditable).toBe(false);
  });

  it('keeps the in-project design system tab editable for the caller\'s own (non-team-synced) design system', async () => {
    renderProjectView(
      {
        ...project('my-ds-project'),
        designSystemId: 'user:my-ds',
        metadata: {
          kind: 'other',
          importedFrom: 'design-system',
          entryFile: 'DESIGN.md',
          sourceFileName: 'user:my-ds',
        },
      },
      vi.fn(),
      {
        designSystems: [
          {
            id: 'user:my-ds',
            title: 'My DS',
            category: 'Custom',
            summary: '',
            swatches: [],
            surface: 'web',
            body: '# My DS',
            source: 'user',
            status: 'draft',
            isEditable: true,
          } as DesignSystemSummary,
        ],
      },
    );

    await waitFor(() => {
      expect(fileWorkspaceSpy.mock.calls.length).toBeGreaterThan(0);
    });
    expect(fileWorkspaceSpy.mock.calls.at(-1)?.[0].designSystemEditable).toBe(true);
  });

  it('stops a programmatic brand extraction and returns to the draft design system tab', async () => {
    const onDesignSystemsRefresh = vi.fn();
    const onProjectsRefresh = vi.fn();
    renderProjectView(
      {
        ...project('brand-stop'),
        metadata: {
          kind: 'brand',
          importedFrom: 'brand-extraction',
          brandId: 'brand-stop',
          brandSourceUrl: 'https://nexu.io/',
          brandDesignSystemId: 'user:brand-stop',
        },
      },
      vi.fn(),
      { onDesignSystemsRefresh, onProjectsRefresh },
    );

    await waitFor(() => {
      expect(fileWorkspaceSpy.mock.calls.at(-1)?.[0].onBrandExtractionStopRequest).toBeTypeOf('function');
    });
    expect(fileWorkspaceSpy.mock.calls.at(-1)?.[0].designSystemEditable).toBe(false);
    fileWorkspaceSpy.mock.calls.at(-1)?.[0].onBrandExtractionStopRequest?.();

    await waitFor(() => expect(mockedCancelBrandExtraction).toHaveBeenCalledWith('brand-stop'));
    await waitFor(() => expect(onDesignSystemsRefresh).toHaveBeenCalled());
    await waitFor(() => {
      expect(
        fileWorkspaceSpy.mock.calls.some(([props]) =>
          props.openRequest?.name === '__design_system__',
        ),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(
        fileWorkspaceSpy.mock.calls.some(([props]) =>
          props.designSystemEditable === true && props.openRequest?.name === '__design_system__',
        ),
      ).toBe(true);
    });
  });

  it('does not duplicate a persisted browser-assist card already in the conversation', async () => {
    mockedFetchBrands.mockResolvedValue([
      {
        meta: {
          id: 'brand-blocked',
          sourceUrl: 'https://economist.com/',
          createdAt: 1,
          updatedAt: 2,
          status: 'failed',
          blocked: true,
          blockedReason: 'Cloudflare',
          designSystemId: 'user:brand-blocked',
        },
        brand: null,
      },
    ]);
    mockedListMessages.mockResolvedValueOnce([
      {
        id: 'existing-assist',
        role: 'assistant',
        content:
          'chat.brandBrowserAssistMessage\n\n<od-card type="brand-browser-assist">{"brandId":"brand-blocked","browserTabId":"__browser__:1","url":"https://economist.com/","reason":"Cloudflare"}</od-card>',
        createdAt: 2,
      },
    ]);

    renderProjectView(
      {
        ...project('brand-blocked'),
        metadata: {
          kind: 'brand',
          importedFrom: 'brand-extraction',
          brandId: 'brand-blocked',
          brandSourceUrl: 'https://economist.com/',
          brandDesignSystemId: 'user:brand-blocked',
        },
      },
    );

    await waitFor(() => expect(mockedFetchBrands).toHaveBeenCalled());
    await Promise.resolve();
    await Promise.resolve();

    expect(
      mockedSaveMessage.mock.calls.some((call) =>
        String(call[2]?.content ?? '').includes('<od-card type="brand-browser-assist"'),
      ),
    ).toBe(false);
  });

  it('refreshes brand.html when the brand extraction reaches a failed terminal state', async () => {
    mockedFetchBrands.mockResolvedValue([
      {
        meta: {
          id: 'brand-failed',
          sourceUrl: 'https://economist.com/',
          createdAt: 1,
          updatedAt: 2,
          status: 'failed',
          designSystemId: 'user:brand-failed',
        },
        brand: null,
      },
    ]);

    renderProjectView(
      {
        ...project('brand-failed'),
        metadata: {
          kind: 'brand',
          importedFrom: 'brand-extraction',
          brandId: 'brand-failed',
          brandSourceUrl: 'https://economist.com/',
          brandDesignSystemId: 'user:brand-failed',
        },
      },
    );

    await waitFor(() => {
      expect(fileWorkspaceSpy.mock.calls.some(([props]) => (props.filesRefreshKey ?? 0) > 0)).toBe(true);
    });
  });

  it('does not leak a prior project prompt into a template project without one', async () => {
    const first = project('source', 'Old seed');
    const second = {
      ...project('template'),
      metadata: { kind: 'template' as const, templateId: 'tmpl-1' },
    };
    const view = renderProjectView(first);

    await waitFor(() => {
      expect(composerValue()).toBe('Old seed');
    });

    view.rerender(
      <ProjectView
        project={second}
        routeFileName={null}
        config={config}
        agents={[]}
        skills={[]}
        designTemplates={[]}
        designSystems={[]}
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

    await waitFor(() => {
      expect(composerValue()).toBe('');
    });
  });
});

function composerValue(): string {
  return (screen.getByTestId('chat-composer-input') as HTMLTextAreaElement)
    .value;
}

function latestChatPaneProps(): MockChatPaneProps {
  const latest = chatPaneSpy.mock.calls.at(-1);
  if (!latest) throw new Error('ChatPane was not rendered');
  return latest[0] as MockChatPaneProps;
}
