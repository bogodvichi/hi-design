// @vitest-environment jsdom
//
// recvpZCr4MAqNQ: a project's name stayed "未命名" forever, even after its
// first prompt ran and produced real content. Root cause: the Drafts / All-
// projects empty-state "New project" CTA (`EntryShell.startBlankProjectFromRail`)
// created a project with the literal placeholder name and NO `nameSource`
// metadata at all. `canAutoRenameProjectFromPrompt` (utils/projectName.ts)
// only re-engages for `nameSource: 'generated' | 'prompt'` — a project
// missing the field entirely fails closed forever, unlike every other blank/
// no-name create path (`handleCreateProjectFromDesignSystem`, the New Project
// panel's blank pick), which already tag `nameSource: 'generated'`.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  buildWorkspacePermissions,
  buildWorkspaceSeatSummary,
  type WorkspaceCollabContext,
} from '@open-design/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installMockOpenDesignHost } from '@open-design/host/testing';

import * as workspaceContextReads from '../../src/collab/useWorkspaceContext';
import * as auth from '../../src/auth/auth';
import * as deterministicId from '../../src/utils/deterministicId';
import { EntryShell } from '../../src/components/EntryShell';
import { I18nProvider } from '../../src/i18n';
import { setHomeHeroPrompt } from '../helpers/home-hero-lexical';
import { navigate } from '../../src/router';
import type { AgentInfo, AppConfig, Project } from '../../src/types';
import {
  notifyWorkspaceContextRefresh,
  resetTeamProjectsCache,
  resetWorkspaceContextCache,
} from '../../src/collab/useWorkspaceContext';
import { workspaceDirectoryFixture } from '../helpers/workspace-context';
import {
  fetchProjectFiles,
  invalidateProjectFilesCache,
} from '../../src/providers/registry';

const originalFetch = globalThis.fetch;
const originalResizeObserver = globalThis.ResizeObserver;

class ResizeObserverMock {
  observe() {}
  disconnect() {}
  unobserve() {}
}

type EventSourceListener = (event: unknown) => void;
class MockWorkspaceEventSource {
  static instances: MockWorkspaceEventSource[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  listeners = new Map<string, Set<EventSourceListener>>();

  constructor(readonly url: string) {
    MockWorkspaceEventSource.instances.push(this);
  }

  addEventListener(name: string, listener: EventSourceListener): void {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name)!.add(listener);
  }

  removeEventListener(name: string, listener: EventSourceListener): void {
    this.listeners.get(name)?.delete(listener);
  }

  dispatch(name: string, data: unknown): void {
    for (const listener of this.listeners.get(name) ?? []) {
      listener({ data: JSON.stringify(data) });
    }
  }

  close(): void {}
}

function findContentReadyStream(workspaceMemberId: string) {
  return MockWorkspaceEventSource.instances.find((stream) => {
    const { searchParams } = new URL(stream.url, 'http://d.local');
    return searchParams.get('workspaceId') === 'ws-1'
      && searchParams.get('workspaceMemberId') === workspaceMemberId
      && Boolean(stream.listeners.get('team-project-content-ready')?.size);
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// Drafts / All-projects are workspace-only views: EntryShell redirects them
// back to Home once the workspace-context read resolves with nothing. Give
// every test a resolved team context up front — the real bug reproduces
// inside a team workspace ("OD Feature Team" in the live acceptance check) —
// so the empty-state CTA renders deterministically instead of racing a
// same-tick redirect.
function teamContext(
  overrides: Partial<WorkspaceCollabContext> = {},
): WorkspaceCollabContext {
  const role = 'member' as const;
  const lifecycleState = 'active' as const;
  return {
    workspaceId: 'ws-1',
    workspaceType: 'team',
    workspaceMemberId: 'wm-1',
    role,
    memberStatus: 'active',
    lifecycleState,
    billingState: 'active',
    planId: null,
    providerMode: 'platform_credits',
    seatSummary: buildWorkspaceSeatSummary({ seatLimit: 5, usedSeats: 1 }),
    permissions: buildWorkspacePermissions({ role, lifecycleState }),
    displayName: 'Ma Shu',
    ...overrides,
  };
}

function installFetchMock() {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const pathname = new URL(String(input), 'http://d.local').pathname;
    if (pathname.endsWith('/workspace/directory')) {
      return jsonResponse(workspaceDirectoryFixture([teamContext()]));
    }
    if (pathname.endsWith('/workspace/context')) {
      return jsonResponse({ context: teamContext() });
    }
    if (pathname.endsWith('/workspace/projects/team')) {
      return jsonResponse({ projects: [] });
    }
    return jsonResponse({});
  }) as typeof fetch;
}

function cliAgent(overrides: Partial<AgentInfo> = {}): AgentInfo {
  return {
    id: 'claude-code',
    name: 'Claude Code',
    bin: 'claude',
    available: true,
    version: '1.0.0',
    models: [{ id: 'sonnet', label: 'Sonnet' }],
    ...overrides,
  };
}

function baseConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    mode: 'daemon',
    agentId: 'claude-code',
    agentModels: { 'claude-code': { model: 'sonnet' } },
    apiProtocol: 'anthropic',
    apiProtocolConfigs: {},
    apiKey: '',
    baseUrl: '',
    model: '',
    theme: 'system',
    ...overrides,
  } as AppConfig;
}

function renderAt(path: string, overrides: Partial<React.ComponentProps<typeof EntryShell>> = {}) {
  window.history.replaceState(null, '', path);
  const props: React.ComponentProps<typeof EntryShell> = {
    skills: [],
    designTemplates: [],
    projects: [],
    templates: [],
    promptTemplates: [],
    connectors: [],
    connectorsLoading: false,
    config: baseConfig(),
    agents: [cliAgent()],
    daemonLive: true,
    onModeChange: vi.fn(),
    onAgentChange: vi.fn(),
    onAgentModelChange: vi.fn(),
    onApiProtocolChange: vi.fn(),
    onApiModelChange: vi.fn(),
    onConfigPersist: vi.fn(),
    onRefreshAgents: vi.fn(() => [cliAgent()]),
    onCreateProject: vi.fn(() => Promise.resolve(true)),
    onCreatePluginShareProject: vi.fn(),
    onOpenProject: vi.fn(),
    onOpenLiveArtifact: vi.fn(),
    onDeleteProject: vi.fn(),
    onRenameProject: vi.fn(),
    onPersistComposioKey: vi.fn(),
    onOpenSettings: vi.fn(),
    onCompleteOnboarding: vi.fn(),
    ...overrides,
  };

  render(
    <I18nProvider initial="en">
      <EntryShell {...props} />
    </I18nProvider>,
  );

  return props;
}

beforeEach(() => {
  globalThis.ResizeObserver = ResizeObserverMock as typeof ResizeObserver;
  resetWorkspaceContextCache();
  resetTeamProjectsCache();
  MockWorkspaceEventSource.instances = [];
  installFetchMock();
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  globalThis.ResizeObserver = originalResizeObserver;
  resetWorkspaceContextCache();
  resetTeamProjectsCache();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('resolves one bound identity per workspace cohort while filling recent owners', async () => {
  const storageKey = 'od:recently-opened-projects';
  const previous = localStorage.getItem(storageKey);
  const resolve = vi.spyOn(workspaceContextReads, 'resolveBoundProjectWorkspaceContext')
    .mockResolvedValue(teamContext({ workspaceId: 'ws-other' }));
  const rows = Array.from({ length: 6 }, (_, index) => ({
    id: `recent-${index}`, name: `Recent ${index}`, workspaceId: 'ws-other',
    skillId: null, designSystemId: null, createdAt: 1, updatedAt: 1, openedAt: Date.now(),
  }));
  localStorage.setItem(storageKey, JSON.stringify(rows));
  const baseFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async (input, init) => {
    if (String(input).endsWith('/workspace/projects/team')) return jsonResponse({ projects: rows.map(row => ({
      projectId: row.id, name: row.name, ownerDisplayName: 'Author', ownerMemberId: 'owner',
    })) });
    return baseFetch(input, init);
  });
  try {
    renderAt('/', { projects: [] });
    await waitFor(() => expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual(
      rows.map(row => expect.objectContaining({ id: row.id, ownerDisplayName: 'Author' })),
    ));
    // The provisional and verified shell may each start a pass; six rows do
    // not independently resolve six copies of the same directory identity.
    expect(resolve.mock.calls.length).toBeLessThanOrEqual(2);
  } finally {
    cleanup(); resolve.mockRestore();
    if (previous === null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, previous);
  }
});

it('publishes the exact Home recent feed to the tray, including cross-workspace history', async () => {
  const storageKey = 'od:recently-opened-projects';
  const previousRecents = localStorage.getItem(storageKey);
  const recent: Project = {
    id: 'home-recent', name: 'Opened project', workspaceId: 'ws-1',
    skillId: null, designSystemId: null, createdAt: 1, updatedAt: 100,
  };
  const gap: Project = {
    ...recent, id: 'home-gap', name: 'Other team project', workspaceId: 'ws-other', workspaceVisibility: 'team',
  };
  localStorage.setItem(storageKey, JSON.stringify([
    { ...gap, openedAt: Date.now() }, { ...recent, openedAt: Date.now() - 1 },
  ]));
  const setRecentProjects = vi.fn();
  let openFromTray: (id: string) => void = () => undefined;
  const restoreHost = installMockOpenDesignHost({ host: { tray: {
    setRecentProjects,
    subscribeOpenProject: (listener) => { openFromTray = listener; return () => undefined; },
  } } });
  try {
    const props = renderAt('/', { projects: [
      { ...recent, id: 'never-opened', name: 'Not in Home recents', updatedAt: 1000 }, recent,
    ] });
    await waitFor(() => expect(setRecentProjects).toHaveBeenLastCalledWith([
      { id: gap.id, name: gap.name }, { id: recent.id, name: recent.name },
    ]));
    const cards = screen.getByTestId('entry-view-home').querySelectorAll('[data-project-id]');
    expect([...cards].map((card) => card.getAttribute('data-project-id'))).toEqual([gap.id, recent.id]);
    act(() => openFromTray(gap.id));
    expect(props.onOpenProject).toHaveBeenCalledWith(gap.id, undefined, expect.objectContaining({ homeWorkspaceId: 'ws-other' }));
  } finally {
    cleanup();
    restoreHost();
    if (previousRecents === null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, previousRecents);
  }
});

describe('EntryShell team project content readiness', () => {
  it('renders another member\'s catalog name and timestamp on Home instead of the fresh pulled placeholder', async () => {
    const catalogUpdatedAt = Date.now() - (2 * 24 * 60 * 60 * 1000);
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      if (pathname.endsWith('/workspace/directory')) {
        return jsonResponse(workspaceDirectoryFixture([teamContext()]));
      }
      if (pathname.endsWith('/workspace/context')) {
        return jsonResponse({ context: teamContext() });
      }
      if (pathname.endsWith('/workspace/projects/team')) {
        return jsonResponse({
          projects: [{
            projectId: 'shared-pulled',
            ownerMemberId: 'wm-owner',
            sharedAt: '2026-07-25T00:00:00.000Z',
            name: 'Owner catalog name',
            updatedAt: catalogUpdatedAt,
          }],
        });
      }
      if (pathname.endsWith('/files')) return jsonResponse({ files: [] });
      return jsonResponse({});
    }) as typeof fetch;

    const project: Project = {
      id: 'shared-pulled',
      name: '共享项目',
      skillId: null,
      designSystemId: null,
      workspaceId: 'ws-1',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const storageKey = 'od:recently-opened-projects';
    const previous = localStorage.getItem(storageKey);
    localStorage.setItem(storageKey, JSON.stringify([{ ...project, openedAt: Date.now() }]));
    try {
      renderAt('/', { projects: [project] });

      const card = await screen.findByRole('button', { name: /Owner catalog name/ });
      expect(card.textContent).toContain('Owner catalog name');
      expect(card.textContent).toContain('2d ago');
      expect(card.textContent).not.toContain('just now');
    } finally {
      if (previous === null) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, previous);
    }
  });

  it('opens a materialized local Team row without hydration or pull', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      if (pathname.endsWith('/workspace/directory')) {
        return jsonResponse(workspaceDirectoryFixture([teamContext()]));
      }
      if (pathname.endsWith('/workspace/context')) {
        return jsonResponse({ context: teamContext() });
      }
      if (pathname.endsWith('/workspace/projects/team')) {
        return jsonResponse({
          projects: [{
            projectId: 'shared-ready',
            ownerMemberId: 'wm-owner',
            sharedAt: '2026-07-25T00:00:00.000Z',
            name: 'Ready shared project',
            updatedAt: 42,
          }],
        });
      }
      if (pathname.endsWith('/files')) return jsonResponse({ files: [] });
      return jsonResponse({});
    }) as typeof fetch;
    const onTeamProjectContentReady = vi.fn(async () => true);
    const onOpenProject = vi.fn(async () => true);
    renderAt('/all-projects', {
      projects: [{
        id: 'shared-ready',
        name: '共享项目',
        skillId: null,
        designSystemId: null,
        workspaceId: 'ws-1',
        createdAt: 100,
        updatedAt: 100,
      }],
      onOpenProject,
      onTeamProjectContentReady,
    });

    const activeCard = await screen.findByRole('button', {
      name: /Ready shared project/,
    });
    fireEvent.click(activeCard);

    await waitFor(() => {
      expect(onOpenProject).toHaveBeenCalledWith(
        'shared-ready',
        undefined,
        {
          authoritative: true,
          name: 'Ready shared project',
          workspaceId: 'ws-1',
          workspaceMemberId: 'wm-1',
        },
      );
    });
    expect(onTeamProjectContentReady).not.toHaveBeenCalled();
    expect(vi.mocked(globalThis.fetch).mock.calls.some(([input, init]) => (
      init?.method === 'POST'
      && String(input).includes('/api/projects/shared-ready/collab/pull')
    ))).toBe(false);
  });

  it('hydrates a local shared-project placeholder before opening it', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      if (pathname.endsWith('/workspace/directory')) {
        return jsonResponse(workspaceDirectoryFixture([teamContext()]));
      }
      if (pathname.endsWith('/workspace/context')) {
        return jsonResponse({ context: teamContext() });
      }
      if (pathname.endsWith('/workspace/projects/team')) {
        return jsonResponse({
          projects: [{
            projectId: 'shared-ready',
            ownerMemberId: 'wm-owner',
            sharedAt: '2026-07-25T00:00:00.000Z',
            name: 'Ready shared project',
            updatedAt: 42,
          }],
        });
      }
      return jsonResponse({});
    }) as typeof fetch;
    let finishHydration!: (hydrated: boolean) => void;
    const hydration = new Promise<boolean>((resolve) => {
      finishHydration = resolve;
    });
    const onTeamProjectContentReady = vi.fn(async () => hydration);
    const onOpenProject = vi.fn(async () => true);
    renderAt('/all-projects', {
      projects: [{
        id: 'shared-ready',
        name: '共享项目',
        skillId: null,
        designSystemId: null,
        workspaceId: 'ws-1',
        metadata: { kind: 'prototype', sharedProjectPlaceholderAt: 100 },
        createdAt: 100,
        updatedAt: 100,
      }],
      onOpenProject,
      onTeamProjectContentReady,
    });

    const readyProjectCard = await screen.findByRole('button', {
      name: /Ready shared project/,
    });
    fireEvent.click(readyProjectCard);

    await waitFor(() => {
      expect(onTeamProjectContentReady).toHaveBeenCalledWith(
        'shared-ready',
        'ws-1',
        'wm-1',
      );
    });
    expect(onOpenProject).not.toHaveBeenCalled();

    await act(async () => {
      finishHydration(true);
      await hydration;
    });
    await waitFor(() => expect(onOpenProject).toHaveBeenCalledWith(
      'shared-ready',
      undefined,
      {
        authoritative: true,
        name: 'Ready shared project',
        workspaceId: 'ws-1',
        workspaceMemberId: 'wm-1',
      },
    ));
  });

  it('hydrates only a catalog-confirmed ready project and opens it without a second pull', async () => {
    vi.stubGlobal('EventSource', MockWorkspaceEventSource as unknown as typeof EventSource);
    const requests: Array<{
      url: string;
      method: string;
      workspaceId: string | null;
      workspaceMemberId: string | null;
    }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const pathname = new URL(url, 'http://d.local').pathname;
      const headers = new Headers(init?.headers);
      requests.push({
        url,
        method: init?.method ?? 'GET',
        workspaceId: headers.get('x-od-workspace-id'),
        workspaceMemberId: headers.get('x-od-workspace-member-id'),
      });
      if (pathname.endsWith('/workspace/directory')) {
        return jsonResponse(workspaceDirectoryFixture([teamContext()]));
      }
      if (pathname.endsWith('/workspace/context')) {
        return jsonResponse({ context: teamContext() });
      }
      if (pathname.endsWith('/workspace/projects/team')) {
        return jsonResponse({
          projects: [{
            projectId: 'shared-ready',
            ownerMemberId: 'wm-owner',
            sharedAt: '2026-07-25T00:00:00.000Z',
            name: 'Ready shared project',
          }],
        });
      }
      if (pathname.endsWith('/files')) return jsonResponse({ files: [] });
      return jsonResponse({});
    }) as typeof fetch;
    const onOpenProject = vi.fn(async () => true);
    const onProjectsRefresh = vi.fn();
    let finishHydration!: (hydrated: boolean) => void;
    const hydration = new Promise<boolean>((resolve) => {
      finishHydration = resolve;
    });
    const onTeamProjectContentReady = vi.fn(async () => hydration);
    renderAt('/all-projects', {
      onOpenProject,
      onProjectsRefresh,
      onTeamProjectContentReady,
    });

    expect(await screen.findByText('Ready shared project')).toBeTruthy();
    expect(MockWorkspaceEventSource.instances).toHaveLength(1);
    act(() => {
      MockWorkspaceEventSource.instances[0]!.dispatch('team-project-content-ready', {
        type: 'team-project-content-ready',
        projectId: 'shared-ready',
        workspaceId: 'ws-1',
      });
      MockWorkspaceEventSource.instances[0]!.dispatch('team-project-content-ready', {
        type: 'team-project-content-ready',
        projectId: 'shared-ready',
        workspaceId: 'ws-1',
      });
    });
    await waitFor(() => {
      expect(onTeamProjectContentReady).toHaveBeenCalledWith('shared-ready', 'ws-1', 'wm-1');
    });
    expect(onTeamProjectContentReady).toHaveBeenCalledTimes(1);

    const requestedMaterialization = () => requests.some(({ url, method }) =>
      (method === 'POST' && url.includes('/api/projects/shared-ready/collab/pull'))
      || (method === 'PUT' && url.includes('/api/projects/shared-ready/collab/bootstrap')),
    );
    fireEvent.click(screen.getByRole('button', { name: /Ready shared project/ }));
    expect(onOpenProject).not.toHaveBeenCalled();
    expect(requestedMaterialization()).toBe(false);
    await act(async () => {
      finishHydration(true);
      await hydration;
    });
    await waitFor(() => expect(onOpenProject).toHaveBeenCalledWith(
      'shared-ready',
      undefined,
      {
        authoritative: true,
        name: 'Ready shared project',
        workspaceId: 'ws-1',
        workspaceMemberId: 'wm-1',
      },
    ));
    expect(onProjectsRefresh).not.toHaveBeenCalled();
    expect(requestedMaterialization()).toBe(false);
  });

  it('bootstraps a progressive open when ready hydration does not succeed', async () => {
    vi.stubGlobal('EventSource', MockWorkspaceEventSource as unknown as typeof EventSource);
    const workspace = teamContext();
    const materializedFile = {
      name: 'index.html',
      path: 'index.html',
      size: 128,
      mtime: 123,
      isDirectory: false,
      kind: 'code' as const,
      mime: 'text/html',
    };
    let bootstrapSucceeded = false;
    const requests: Array<{
      url: string;
      method: string;
      workspaceId: string | null;
      workspaceMemberId: string | null;
    }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const pathname = new URL(url, 'http://d.local').pathname;
      const headers = new Headers(init?.headers);
      requests.push({
        url,
        method: init?.method ?? 'GET',
        workspaceId: headers.get('x-od-workspace-id'),
        workspaceMemberId: headers.get('x-od-workspace-member-id'),
      });
      if (pathname.endsWith('/workspace/directory')) {
        return jsonResponse(workspaceDirectoryFixture([teamContext()]));
      }
      if (pathname.endsWith('/workspace/context')) {
        return jsonResponse({ context: workspace });
      }
      if (pathname.endsWith('/workspace/projects/team')) {
        return jsonResponse({
          projects: [{
            projectId: 'shared-ready',
            ownerMemberId: 'wm-owner',
            sharedAt: '2026-07-25T00:00:00.000Z',
            name: 'Ready shared project',
          }],
        });
      }
      if (pathname.endsWith('/collab/bootstrap') && init?.method === 'PUT') {
        bootstrapSucceeded = true;
        return jsonResponse({ ok: true, awaitingFirstMaterialization: true }, 202);
      }
      if (pathname.endsWith('/files')) {
        return jsonResponse({ files: bootstrapSucceeded ? [materializedFile] : [] });
      }
      return jsonResponse({});
    }) as typeof fetch;
    const onOpenProject = vi.fn(async () => true);
    const onProjectsRefresh = vi.fn();
    let finishHydration!: (hydrated: boolean) => void;
    const hydration = new Promise<boolean>((resolve) => {
      finishHydration = resolve;
    });
    const onTeamProjectContentReady = vi.fn(async () => hydration);
    renderAt('/all-projects', {
      onOpenProject,
      onProjectsRefresh,
      onTeamProjectContentReady,
    });

    await expect(fetchProjectFiles('shared-ready', {
      workspaceContext: workspace,
      fresh: true,
    })).resolves.toEqual([]);

    expect(await screen.findByText('Ready shared project')).toBeTruthy();
    act(() => {
      MockWorkspaceEventSource.instances[0]!.dispatch('team-project-content-ready', {
        type: 'team-project-content-ready',
        projectId: 'shared-ready',
        workspaceId: 'ws-1',
      });
    });
    await waitFor(() => expect(onTeamProjectContentReady).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: /Ready shared project/ }));
    expect(
      requests.some(({ url, method }) =>
        method === 'PUT' && url.includes('/api/projects/shared-ready/collab/bootstrap')),
    ).toBe(false);
    await act(async () => {
      finishHydration(false);
      await hydration;
    });
    await waitFor(() => expect(onOpenProject).toHaveBeenCalledWith(
      'shared-ready',
      undefined,
      {
        authoritative: true,
        name: 'Ready shared project',
        workspaceId: 'ws-1',
        workspaceMemberId: 'wm-1',
      },
    ));
    expect(onProjectsRefresh).toHaveBeenCalledTimes(1);
    expect(
      requests.some(({ url, method }) =>
        method === 'PUT' && url.includes('/api/projects/shared-ready/collab/bootstrap')),
    ).toBe(true);
    const bootstrapRequest = requests.find(
      ({ url, method }) =>
        method === 'PUT'
        && url.includes('/api/projects/shared-ready/collab/bootstrap'),
    );
    expect(bootstrapRequest).toMatchObject({
      workspaceId: 'ws-1',
      workspaceMemberId: 'wm-1',
    });
    await expect(fetchProjectFiles('shared-ready', {
      workspaceContext: workspace,
    })).resolves.toEqual([materializedFile]);
    invalidateProjectFilesCache('shared-ready', workspace);
  });

  it('keeps a failed ambient list refresh off the unhandled-rejection path after a progressive open', async () => {
    const failure = new Error('workspace membership authority is temporarily unavailable');
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      if (pathname.endsWith('/workspace/directory')) {
        return jsonResponse(workspaceDirectoryFixture([teamContext()]));
      }
      if (pathname.endsWith('/workspace/context')) {
        return jsonResponse({ context: teamContext() });
      }
      if (pathname.endsWith('/workspace/projects/team')) {
        return jsonResponse({
          projects: [{
            projectId: 'shared-ready',
            ownerMemberId: 'wm-owner',
            sharedAt: '2026-07-25T00:00:00.000Z',
            name: 'Ready shared project',
          }],
        });
      }
      if (pathname.endsWith('/collab/bootstrap') && init?.method === 'PUT') {
        return jsonResponse({ ok: true, awaitingFirstMaterialization: true }, 202);
      }
      if (pathname.endsWith('/files')) return jsonResponse({ files: [] });
      return jsonResponse({});
    }) as typeof fetch;
    const onOpenProject = vi.fn(async () => true);
    // A plain function, not a `vi.fn` mock: Vitest attaches its own handler to
    // every promise a mock returns, which would hide the unhandled rejection
    // this case exists to catch.
    let ambientRefreshes = 0;
    const onProjectsRefresh = () => {
      ambientRefreshes += 1;
      return Promise.reject(failure);
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const recordUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', recordUnhandled);
    try {
      renderAt('/all-projects', {
        onOpenProject,
        onProjectsRefresh,
        onTeamProjectContentReady: vi.fn(async () => true),
      });

      fireEvent.click(await screen.findByRole('button', { name: /Ready shared project/ }));
      await waitFor(() => expect(ambientRefreshes).toBe(1));
      await waitFor(() => expect(onOpenProject).toHaveBeenCalledWith(
        'shared-ready',
        undefined,
        {
          authoritative: true,
          name: 'Ready shared project',
          workspaceId: 'ws-1',
          workspaceMemberId: 'wm-1',
        },
      ));
      // Node reports an unhandled rejection on the microtask drain, so the
      // macrotask boundary is the earliest point this assertion can observe
      // whether anything was left unhandled.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(unhandled).toEqual([]);
      expect(warn).toHaveBeenCalledWith('[projects] ambient list refresh failed', failure);
    } finally {
      process.off('unhandledRejection', recordUnhandled);
      warn.mockRestore();
    }
  });

  it('clears content-ready latches when the member changes inside the same workspace', async () => {
    vi.stubGlobal('EventSource', MockWorkspaceEventSource as unknown as typeof EventSource);
    let workspaceMemberId = 'wm-1';
    const requests: Array<{ url: string; method: string }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const pathname = new URL(url, 'http://d.local').pathname;
      requests.push({ url, method: init?.method ?? 'GET' });
      if (pathname.endsWith('/workspace/directory')) {
        return jsonResponse(workspaceDirectoryFixture([teamContext()]));
      }
      if (pathname.endsWith('/workspace/context')) {
        return jsonResponse({
          context: teamContext({
            workspaceMemberId,
            displayName: workspaceMemberId === 'wm-1' ? 'Member A' : 'Member B',
          }),
        });
      }
      if (pathname.endsWith('/workspace/projects/team')) {
        return jsonResponse({
          projects: [{
            projectId: 'shared-ready',
            ownerMemberId: 'wm-owner',
            sharedAt: '2026-07-25T00:00:00.000Z',
            name: 'Ready shared project',
          }],
        });
      }
      if (pathname.endsWith('/files')) return jsonResponse({ files: [] });
      return jsonResponse({});
    }) as typeof fetch;
    const onOpenProject = vi.fn(async () => true);
    const onProjectsRefresh = vi.fn();
    const onTeamProjectContentReady = vi.fn(async () => true);
    renderAt('/all-projects', {
      onOpenProject,
      onProjectsRefresh,
      onTeamProjectContentReady,
    });

    expect(await screen.findByText('Ready shared project')).toBeTruthy();
    act(() => {
      MockWorkspaceEventSource.instances[0]!.dispatch('team-project-content-ready', {
        type: 'team-project-content-ready',
        projectId: 'shared-ready',
        workspaceId: 'ws-1',
      });
    });
    await waitFor(() => {
      expect(onTeamProjectContentReady).toHaveBeenCalledWith(
        'shared-ready',
        'ws-1',
        'wm-1',
      );
    });

    workspaceMemberId = 'wm-2';
    act(() => {
      notifyWorkspaceContextRefresh({
        context: teamContext({
          workspaceMemberId,
          displayName: 'Member B',
        }),
      });
    });
    await waitFor(() => expect(findContentReadyStream(workspaceMemberId)).toBeDefined());

    fireEvent.click(screen.getByRole('button', { name: /Ready shared project/ }));
    await waitFor(() => expect(onOpenProject).toHaveBeenCalledWith(
      'shared-ready',
      undefined,
      {
        authoritative: true,
        name: 'Ready shared project',
        workspaceId: 'ws-1',
        workspaceMemberId: 'wm-2',
      },
    ));
    expect(onProjectsRefresh).toHaveBeenCalledTimes(1);
    expect(
      requests.some(({ url, method }) =>
        method === 'PUT' && url.includes('/api/projects/shared-ready/collab/bootstrap')),
    ).toBe(true);
    expect(onTeamProjectContentReady).toHaveBeenCalledTimes(1);
  });

  it('retries a ready hydration after its catalog row arrives', async () => {
    vi.stubGlobal('EventSource', MockWorkspaceEventSource as unknown as typeof EventSource);
    let releaseCatalog!: (response: Response) => void;
    const catalogResponse = new Promise<Response>((resolve) => {
      releaseCatalog = resolve;
    });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      if (pathname.endsWith('/workspace/directory')) {
        return jsonResponse(workspaceDirectoryFixture([teamContext()]));
      }
      if (pathname.endsWith('/workspace/context')) {
        return jsonResponse({ context: teamContext() });
      }
      if (pathname.endsWith('/workspace/projects/team')) return catalogResponse;
      if (pathname.endsWith('/files')) return jsonResponse({ files: [] });
      return jsonResponse({});
    }) as typeof fetch;
    const onTeamProjectContentReady = vi.fn(async () => true);
    renderAt('/all-projects', { onTeamProjectContentReady });

    await waitFor(() => expect(MockWorkspaceEventSource.instances).toHaveLength(1));
    const stream = await waitFor(() => {
      const readyStream = findContentReadyStream('wm-1');
      expect(readyStream).toBeDefined();
      return readyStream!;
    });
    act(() => {
      stream.dispatch('team-project-content-ready', {
        type: 'team-project-content-ready',
        projectId: 'shared-ready',
        workspaceId: 'ws-1',
      });
    });
    expect(onTeamProjectContentReady).not.toHaveBeenCalled();

    releaseCatalog(jsonResponse({
      projects: [{
        projectId: 'shared-ready',
        ownerMemberId: 'wm-owner',
        sharedAt: '2026-07-25T00:00:00.000Z',
        name: 'Ready shared project',
      }],
    }));
    expect(await screen.findByText('Ready shared project')).toBeTruthy();
    await waitFor(() => {
      expect(onTeamProjectContentReady).toHaveBeenCalledWith('shared-ready', 'ws-1', 'wm-1');
    });
  });
});

describe('EntryShell defers blank-task creation until the first message', () => {
  beforeEach(() => {
    localStorage.removeItem('od:home-folder-context');
    vi.spyOn(workspaceContextReads, 'useWorkspaceContext').mockReturnValue({
      context: teamContext(), loading: false,
    });
  });
  it.each([
    { path: '/drafts', button: 'New task', placement: {} },
    { path: '/all-projects', button: 'New task', placement: {} },
    { path: '/team/ws-1', button: 'New task', placement: { targetWorkspaceId: 'ws-1', targetFolderId: null } },
    { path: '/team/ws-1/folder/folder-1', button: 'New task', placement: { targetWorkspaceId: 'ws-1', targetFolderId: 'folder-1' } },
    { path: '/personal-all', button: 'New task', placement: {} },
    { path: '/personal/folder/folder-1', button: 'New task', placement: { folderId: 'folder-1' } },
  ])('opens an unsaved task and preserves placement on first send from $path', async ({ path, button, placement }) => {
    vi.spyOn(auth, 'getStoredUsername').mockReturnValue('teammate');
    vi.spyOn(deterministicId, 'getTeamMemberId').mockResolvedValue('wm-1');
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/workspace/directory')) {
        const directory = workspaceDirectoryFixture([teamContext()]);
        return jsonResponse({ ...directory, items: directory.items.map(item => ({ ...item, isDefaultTeam: true })) });
      }
      if (url.startsWith('/api/folders/folder-1?')) {
        return jsonResponse({ data: { path: [{ folder_id: 'folder-1', folder_name: 'Drafts' }] } });
      }
      if (/\/api\/hdw\/api\/team\/ws-1\/member\//.test(url)) {
        return jsonResponse({ code: 0, data: { workspace_member_id: 'wm-1', role: 'member' } });
      }
      if (url.startsWith('/api/hdw/api/folder/detail?')) {
        return jsonResponse({ code: 0, data: { folder_id: 'folder-1', folder_name: 'Drafts', folder_pid: null } });
      }
      return baseFetch(input, init);
    });
    const props = renderAt(path);

    fireEvent.click(await screen.findByRole('button', { name: button }));
    await screen.findByTestId('blank-task-header');

    expect(props.onCreateProject).not.toHaveBeenCalled();
    expect(screen.getByTestId('blank-task-header')).toBeTruthy();
    expect(screen.getByTestId('blank-task-header').closest('.app')).not.toBeNull();
    expect(screen.getByTestId('blank-task-header').closest('.entry-shell')).toBeNull();
    expect(window.location.pathname).toBe(`/new-task/${encodeURIComponent(path)}`);
    fireEvent.click(screen.getByRole('button', { name: 'Back to tasks' }));
    expect(props.onCreateProject).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId('blank-task-header')).toBeNull());
    expect(window.location.pathname).toBe(path);

    fireEvent.click(await screen.findByRole('button', { name: button }));
    await screen.findByTestId('blank-task-header');
    await screen.findByTestId('home-hero-input');
    const plus = screen.getByTestId('home-hero-plus-trigger');
    fireEvent.click(plus);
    const library = screen.queryByRole('menuitem', { name: 'Attach project materials' });
    if ('targetWorkspaceId' in placement) expect(library).toBeInTheDocument();
    else expect(library).toBeNull();
    fireEvent.click(plus);
    setHomeHeroPrompt('Build a launch dashboard');
    const send = await screen.findByTestId('home-hero-submit');
    await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() => expect(props.onCreateProject).toHaveBeenCalledTimes(1));
    expect(props.onCreateProject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      name: 'Launch Dashboard',
      skillId: null,
      designSystemId: null,
      metadata: expect.objectContaining({ nameSource: 'prompt' }),
      pendingPrompt: 'Build a launch dashboard',
      autoSendFirstMessage: true,
      ...placement,
    }));
    expect(window.location.pathname).toBe(`/new-task/${encodeURIComponent(path)}`);
  });

  it('does not carry an unsent personal message into a project task draft', async () => {
    const props = renderAt('/new-task/%2Fpersonal-all');
    await screen.findByTestId('blank-task-header');
    setHomeHeroPrompt('Personal task draft');
    await act(async () => { navigate({ kind: 'new-task', sourcePath: '/team/ws-1' }); });
    await waitFor(() => expect(screen.getByTestId('home-hero-input').textContent).toBe(''));
    expect(props.onCreateProject).not.toHaveBeenCalled();
  });

  it('confirms a new task’s destination before updating its welcome and first send', async () => {
    const original = teamContext({ workspaceName: 'Original project' });
    const destination = teamContext({
      workspaceId: 'ws-2',
      workspaceMemberId: 'wm-2',
      workspaceName: 'Destination project',
    });
    vi.mocked(workspaceContextReads.useWorkspaceContext).mockReturnValue({ context: original, loading: false });
    const baseFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input).endsWith('/workspace/directory')) {
        return jsonResponse(workspaceDirectoryFixture([original, destination]));
      }
      return baseFetch(input, init);
    });
    const props = renderAt('/new-task/' + encodeURIComponent('/team/ws-1'));
    const trigger = await screen.findByTestId('project-location-trigger');
    const draft = within(screen.getByTestId('task-draft-view'));
    const welcome = draft.getByText('Let’s make something together in');
    expect(welcome).toHaveTextContent('Let’s make something together in Original project');
    setHomeHeroPrompt('Design the project dashboard');

    async function requestSwitch() {
      fireEvent.click(trigger);
      fireEvent.click(await screen.findByRole('menuitem', { name: destination.workspaceName }));
      return screen.getByRole('alertdialog', { name: 'Switch project?' });
    }

    let dialog = await requestSwitch();
    expect(dialog).toHaveAccessibleDescription('This task will be created in “Destination project” after you send your first message.');
    expect(trigger).toHaveTextContent('Original project');
    expect(welcome).toHaveTextContent('Let’s make something together in Original project');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(trigger).toHaveFocus();
    expect(welcome).toHaveTextContent('Let’s make something together in Original project');

    dialog = await requestSwitch();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Switch project' }));
    expect(trigger).toHaveTextContent('Destination project');
    expect(welcome).toHaveTextContent('Let’s make something together in Destination project');
    expect(props.onCreateProject).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('home-hero-submit'));
    await waitFor(() => expect(props.onCreateProject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      targetWorkspaceId: destination.workspaceId,
      targetFolderId: null,
      pendingPrompt: 'Design the project dashboard',
    })));
  });

  it.each([
    { entry: 'Home', path: '/' },
    { entry: 'a task draft', path: '/new-task/' + encodeURIComponent('/team/ws-1') },
  ])('creates and selects a project without leaving $entry', async ({ path }) => {
    vi.spyOn(auth, 'getStoredUsername').mockReturnValue('teammate');
    const original = teamContext({ workspaceName: 'Original project' });
    const created = teamContext({
      workspaceId: 'ws-created',
      workspaceMemberId: 'wm-created',
      workspaceName: 'New dashboard project',
    });
    vi.mocked(workspaceContextReads.useWorkspaceContext).mockReturnValue({ context: original, loading: false });
    const baseFetch = globalThis.fetch;
    const linkedDir = '/tmp/dashboard-reference';
    let createAttempts = 0;
    let activationAttempts = 0;
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/workspace/directory')) {
        // The directory can lag behind the successful create and activation responses.
        return jsonResponse(workspaceDirectoryFixture([original]));
      }
      if (url === '/api/hdw/api/team/add' && init?.method === 'POST') {
        createAttempts += 1;
        if (path === '/' && createAttempts === 1) return jsonResponse({ msg: 'Could not create project' }, 503);
        return jsonResponse({ code: 0, data: {
          workspace_id: created.workspaceId,
          workspace_member_id: created.workspaceMemberId,
        } });
      }
      if (url === '/api/workspace/active' && init?.method === 'PUT') {
        activationAttempts += 1;
        if (path !== '/' && activationAttempts === 1) return jsonResponse({}, 503);
        return jsonResponse({ context: created });
      }
      if (url === '/api/dialog/open-folder') return jsonResponse({ path: linkedDir });
      return baseFetch(input, init);
    });
    const props = renderAt(path);
    const projectPicker = await screen.findByTestId('project-location-trigger');
    const folderPicker = screen.getByRole('button', { name: 'Link folder' });
    fireEvent.click(folderPicker);
    fireEvent.click(screen.getByTestId('working-dir-pick'));
    await waitFor(() => expect(folderPicker).toHaveAccessibleDescription('dashboard-reference'));
    const attachment = new File(['Project brief'], 'dashboard-brief.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByTestId('home-hero-file-input'), { target: { files: [attachment] } });
    setHomeHeroPrompt('Build a launch dashboard');

    fireEvent.click(projectPicker);
    fireEvent.click(screen.getByTestId('project-location-new-project'));
    const dialog = await screen.findByRole('dialog', { name: 'Create project' });
    const name = within(dialog).getByPlaceholderText('Enter project name');
    const create = within(dialog).getByRole('button', { name: 'Create and select' });
    fireEvent.change(name, { target: { value: created.workspaceName } });
    fireEvent.click(create);

    const error = await within(dialog).findByRole('alert');
    if (path === '/') {
      expect(error).toHaveTextContent('Could not create project');
      expect(projectPicker).toHaveTextContent('Choose project');
      expect(name).toHaveValue(created.workspaceName);
      fireEvent.click(create);
    } else {
      expect(error).toHaveTextContent('The project was created. Try selecting it again.');
      expect(projectPicker).toHaveTextContent('Original project');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Retry selection' }));
    }

    await waitFor(() => expect(projectPicker).toHaveTextContent(created.workspaceName!));
    expect(createAttempts).toBe(path === '/' ? 2 : 1);
    expect(window.location.pathname).toBe(path);
    expect(folderPicker).toHaveAccessibleDescription('dashboard-reference');
    expect(screen.getByTestId('home-hero-input')).toHaveTextContent('Build a launch dashboard');
    if (path !== '/') {
      expect(screen.getByTestId('blank-task-header')).toHaveTextContent(created.workspaceName!);
      expect(screen.getByTestId('task-draft-welcome')).toHaveTextContent(created.workspaceName!);
    }
    expect(props.onCreateProject).not.toHaveBeenCalled();

    fireEvent.click(projectPicker);
    expect(await screen.findByRole('menuitem', { name: created.workspaceName })).toHaveAttribute('aria-current', 'true');
    fireEvent.keyDown(document, { key: 'Escape' });

    const send = screen.getByTestId('home-hero-submit');
    expect(send).toBeEnabled();
    fireEvent.click(send);
    await waitFor(() => expect(props.onCreateProject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      targetWorkspaceId: created.workspaceId,
      targetFolderId: null,
      pendingPrompt: 'Build a launch dashboard',
      pendingFiles: [attachment],
      metadata: expect.objectContaining({ linkedDirs: [linkedDir] }),
    })));
  });

  it('stages project library files before the first message of a new project task', async () => {
    const baseFetch = globalThis.fetch;
    const material = { id: 'brief', name: 'Brief.md', kind: 'document', parentId: null, permissions: { reference: true } };
    const libraryUrl = '/api/hdw/api/workspaces/ws-1/library?q=';
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === libraryUrl) return jsonResponse({ items: [material] });
      return baseFetch(input, init);
    });
    globalThis.fetch = fetcher;
    const props = renderAt('/new-task/' + encodeURIComponent('/team/ws-1'));
    await screen.findByTestId('blank-task-header');
    fireEvent.click(screen.getByTestId('home-hero-plus-trigger'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Attach project materials' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: material.name }));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByTestId('home-hero-outside-contexts').textContent).toContain(material.name);
    expect(fetcher).toHaveBeenCalledWith(libraryUrl, expect.objectContaining({ cache: 'no-store' }));
    expect(props.onCreateProject).not.toHaveBeenCalled();

    setHomeHeroPrompt('Use the project brief');
    fireEvent.click(screen.getByTestId('home-hero-submit'));
    await waitFor(() => expect(props.onCreateProject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      targetWorkspaceId: 'ws-1',
      pendingLibraryFiles: { workspaceId: 'ws-1', items: [material] },
      autoSendFirstMessage: true,
    })));
  });

  it('attaches materials from the selected project when sending from Home', async () => {
    const baseFetch = globalThis.fetch;
    const destinationName = 'Design project';
    const destination = teamContext({ workspaceId: 'ws-2', workspaceMemberId: 'wm-2', workspaceName: destinationName });
    const material = { id: 'brief', name: 'Brief.md', kind: 'document', parentId: null, permissions: { reference: true } };
    const linkedDir = '/tmp/local-reference';
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input).endsWith('/workspace/directory')) {
        return jsonResponse(workspaceDirectoryFixture([teamContext(), destination]));
      }
      if (String(input).endsWith('/api/dialog/open-folder')) return jsonResponse({ path: linkedDir });
      if (String(input) === '/api/hdw/api/workspaces/ws-2/library?q=') return jsonResponse({ items: [material] });
      return baseFetch(input, init);
    });
    const props = renderAt('/');
    const plus = await screen.findByTestId('home-hero-plus-trigger');
    fireEvent.click(plus);
    expect(screen.queryByTestId('composer-plus-library')).toBeNull();
    fireEvent.click(plus);
    fireEvent.click(screen.getByTestId('project-location-trigger'));
    fireEvent.click(await screen.findByRole('menuitem', { name: destination.workspaceName }));

    const branchTrigger = screen.getByTestId('git-branch-trigger');
    const folderTrigger = screen.getByRole('button', { name: 'Link folder' });
    expect(folderTrigger).toHaveAttribute('data-icon-only');
    expect(branchTrigger.closest('[data-testid="git-branch-picker"]')?.nextElementSibling)
      .toBe(folderTrigger.closest('[data-testid="working-dir-picker"]'));
    fireEvent.click(folderTrigger);
    expect(screen.queryByTestId('project-location-space-list')).toBeNull();
    fireEvent.click(screen.getByTestId('working-dir-pick'));
    expect(await screen.findByText('local-reference')).toBeVisible();
    expect(folderTrigger).toHaveTextContent('local-reference');
    expect(folderTrigger).toHaveAccessibleDescription('local-reference');
    expect(screen.getByTestId('project-location-trigger')).toHaveTextContent(destinationName);

    fireEvent.click(plus);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Attach project materials' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: material.name }));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(props.onCreateProject).not.toHaveBeenCalled();

    setHomeHeroPrompt('Use the project brief');
    fireEvent.click(screen.getByTestId('home-hero-submit'));
    await waitFor(() => expect(props.onCreateProject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      targetWorkspaceId: destination.workspaceId,
      metadata: expect.objectContaining({ linkedDirs: [linkedDir] }),
      pendingLibraryFiles: { workspaceId: destination.workspaceId, items: [material] },
    })));
  });

  it('removes the project materials entry and staged materials when the draft project is cleared', async () => {
    const baseFetch = globalThis.fetch;
    const material = { id: 'brief', name: 'Brief.md', kind: 'document', parentId: null, permissions: { reference: true } };
    const linkedDir = '/tmp/draft-reference';
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input) === '/api/hdw/api/workspaces/ws-1/library?q=') return jsonResponse({ items: [material] });
      if (String(input).endsWith('/api/recent-dirs')) return jsonResponse({ dirs: [linkedDir] });
      return baseFetch(input, init);
    });
    const props = renderAt('/new-task/' + encodeURIComponent('/team/ws-1'));
    const plus = await screen.findByTestId('home-hero-plus-trigger');
    fireEvent.click(plus);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Attach project materials' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: material.name }));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByTestId('home-hero-outside-contexts')).toHaveTextContent(material.name);

    const folderTrigger = screen.getByRole('button', { name: 'Link folder' });
    fireEvent.click(folderTrigger);
    fireEvent.click(screen.getByTestId('working-dir-recent'));
    fireEvent.click(await screen.findByText(linkedDir));
    fireEvent.click(screen.getByTestId('project-location-trigger'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Work outside a project' }));
    expect(screen.getByTestId('project-location-trigger')).toHaveTextContent('Choose project');
    expect(folderTrigger).toHaveTextContent('draft-reference');
    expect(folderTrigger).toHaveAccessibleDescription('draft-reference');

    fireEvent.click(plus);
    expect(screen.getByRole('menuitem', { name: 'Attach local files' })).toBeInTheDocument();
    expect(screen.queryByTestId('composer-plus-library')).toBeNull();
    expect(screen.queryByText(material.name)).toBeNull();
    fireEvent.click(plus);
    setHomeHeroPrompt('Create a personal task');
    fireEvent.click(screen.getByTestId('home-hero-submit'));
    await waitFor(() => expect(props.onCreateProject).toHaveBeenCalledTimes(1));
    const [createInput] = vi.mocked(props.onCreateProject).mock.calls[0]!;
    expect(createInput.targetWorkspaceId).toBeUndefined();
    expect(createInput.metadata?.linkedDirs).toEqual([linkedDir]);
  });

  it('stages attachments without creating a task until a message is sent', async () => {
    const props = renderAt('/drafts');
    fireEvent.click(await screen.findByRole('button', { name: 'New task' }));
    await screen.findByTestId('blank-task-header');
    const file = new File(['Design brief'], 'brief.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByTestId('home-hero-file-input'), { target: { files: [file] } });
    expect(props.onCreateProject).not.toHaveBeenCalled();
    setHomeHeroPrompt('Review this brief');
    const send = screen.getByTestId('home-hero-submit');
    await waitFor(() => expect((send as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(send);
    await waitFor(() => expect(props.onCreateProject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      pendingPrompt: 'Review this brief', pendingFiles: [file], autoSendFirstMessage: true,
    })));
  });

  it('keeps the Home prompt separate from an abandoned blank task', async () => {
    const key = 'open-design:home-composer:prompt';
    const previous = localStorage.getItem(key);
    const saved = JSON.stringify({ text: 'Existing Home draft', mentions: [] });
    localStorage.setItem(key, saved);
    try {
      const props = renderAt('/drafts');
      fireEvent.click(await screen.findByRole('button', { name: 'New task' }));
      await screen.findByTestId('blank-task-header');
      expect(screen.getByTestId('home-hero-input').textContent).toBe('');
      setHomeHeroPrompt('Unsent task message');
      expect(props.onCreateProject).not.toHaveBeenCalled();
      expect(localStorage.getItem(key)).toBe(saved);
      fireEvent.click(screen.getByRole('button', { name: 'Back to tasks' }));
      await waitFor(() => expect(screen.queryByTestId('blank-task-header')).toBeNull());
      expect(localStorage.getItem(key)).toBe(saved);
      expect(props.onCreateProject).not.toHaveBeenCalled();
    } finally {
      cleanup();
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    }
  });
});
