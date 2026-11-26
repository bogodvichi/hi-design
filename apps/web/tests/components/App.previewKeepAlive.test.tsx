// @vitest-environment jsdom

vi.mock('../../src/auth/LoginGate', () => import('../helpers/auth-gate'));

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../../src/App';
import appStyles from '../../src/App.module.css';
import { navigate, type Route } from '../../src/router';
import type { AppConfig, Project } from '../../src/types';
import {
  fetchComposioConfigFromDaemon,
  fetchDaemonConfig,
  fetchMediaProvidersFromDaemon,
  loadConfig,
  mergeDaemonConfig,
  saveConfig,
  syncComposioConfigToDaemon,
  syncConfigToDaemon,
} from '../../src/state/config';
import {
  daemonIsLive,
  fetchAgents,
  fetchAppVersionInfo,
  fetchDesignSystems,
  fetchDesignTemplates,
  fetchPromptTemplates,
  fetchSkills,
} from '../../src/providers/registry';
import { listProjects, listTemplates } from '../../src/state/projects';
import { useIframeKeepAlivePool } from '../../src/components/IframeKeepAlivePool';
import { PUBLISHED_READONLY_PREVIEW_KEY } from '../../src/components/published-readonly-preview';

const evictProjectMock = vi.fn();
const evictMatchingMock = vi.fn();
const PROJECT_ROUTE: Route = {
  kind: 'project' as const,
  projectId: 'project-1',
  conversationId: null,
  fileName: null,
};
const SETTINGS_ROUTE: Route = { kind: 'home', view: 'settings' };
const useRouteMock = vi.fn<() => Route>(() => PROJECT_ROUTE);

vi.mock('../../src/router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/router')>()),
  navigate: vi.fn(),
  useRoute: () => useRouteMock(),
}));

vi.mock('../../src/components/IframeKeepAlivePool', async () => {
  const actual = await vi.importActual<typeof import('../../src/components/IframeKeepAlivePool')>(
    '../../src/components/IframeKeepAlivePool',
  );
  return {
    ...actual,
    useIframeKeepAlivePool: vi.fn(),
  };
});

vi.mock('../../src/components/EntryView', () => ({
  EntryView: () => <div>Entry view</div>,
}));

vi.mock('../../src/components/ProjectView', () => ({
  ProjectView: ({
    project,
    onProjectChange,
    onOpenSettings,
    onBack,
  }: {
    project: Project;
    onProjectChange: (project: Project) => void;
    onOpenSettings: (section?: string) => void;
    onBack: () => void;
  }) => (
    <div>
      <button type="button" onClick={onBack}>
        Back to tasks
      </button>
      <button
        type="button"
        onClick={() =>
          onProjectChange({
            ...project,
            skillId: 'fresh-skill',
          })
        }
      >
        Change skill
      </button>
      <button
        type="button"
        onClick={() =>
          onProjectChange({
            ...project,
            designSystemId: 'fresh-design-system',
          })
        }
      >
        Change design system
      </button>
      <button
        type="button"
        onClick={() =>
          onProjectChange({
            ...project,
            customInstructions: 'Fresh project instructions',
          })
        }
      >
        Change custom instructions
      </button>
      <button type="button" onClick={() => onOpenSettings('skills')}>
        Open settings
      </button>
    </div>
  ),
}));

vi.mock('../../src/components/SettingsDialog', () => ({
  SettingsDialog: ({
    onSkillsChanged,
  }: {
    onSkillsChanged?: (id?: string) => void;
  }) => (
    <div>
      <button
        type="button"
        onClick={() => onSkillsChanged?.('old-skill')}
      >
        Trigger skill body change
      </button>
      <button
        type="button"
        onClick={() => onSkillsChanged?.('unrelated-skill')}
      >
        Trigger unrelated skill change
      </button>
    </div>
  ),
}));

vi.mock('../../src/components/WorkspaceTabsBar', () => ({
  WorkspaceTabsBar: () => null,
}));

vi.mock('../../src/components/MemoryToast', async () => {
  const actual = await vi.importActual<typeof import('../../src/components/MemoryToast')>(
    '../../src/components/MemoryToast',
  );
  return {
    ...actual,
    MemoryToast: () => null,
  };
});

vi.mock('../../src/components/PrivacyConsentModal', () => ({
  PrivacyConsentModal: () => null,
}));

vi.mock('../../src/providers/registry', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/registry')>(
    '../../src/providers/registry',
  );
  return {
    ...actual,
    daemonIsLive: vi.fn(),
    fetchAgents: vi.fn(),
    fetchAppVersionInfo: vi.fn(),
    fetchDesignSystems: vi.fn(),
    fetchDesignTemplates: vi.fn(),
    fetchPromptTemplates: vi.fn(),
    fetchSkills: vi.fn(),
  };
});

vi.mock('../../src/state/projects', async () => {
  const actual = await vi.importActual<typeof import('../../src/state/projects')>(
    '../../src/state/projects',
  );
  return {
    ...actual,
    listProjects: vi.fn(),
    listTemplates: vi.fn(),
  };
});

vi.mock('../../src/state/config', async () => {
  const actual = await vi.importActual<typeof import('../../src/state/config')>(
    '../../src/state/config',
  );
  return {
    ...actual,
    fetchComposioConfigFromDaemon: vi.fn(),
    fetchDaemonConfig: vi.fn(),
    fetchMediaProvidersFromDaemon: vi.fn(),
    loadConfig: vi.fn(),
    mergeDaemonConfig: vi.fn(),
    saveConfig: vi.fn(),
    syncComposioConfigToDaemon: vi.fn().mockResolvedValue(true),
    syncConfigToDaemon: vi.fn().mockResolvedValue(undefined),
  };
});

const mockedDaemonIsLive = vi.mocked(daemonIsLive);
const mockedFetchAgents = vi.mocked(fetchAgents);
const mockedFetchAppVersionInfo = vi.mocked(fetchAppVersionInfo);
const mockedFetchDesignSystems = vi.mocked(fetchDesignSystems);
const mockedFetchDesignTemplates = vi.mocked(fetchDesignTemplates);
const mockedFetchPromptTemplates = vi.mocked(fetchPromptTemplates);
const mockedFetchSkills = vi.mocked(fetchSkills);
const mockedListProjects = vi.mocked(listProjects);
const mockedListTemplates = vi.mocked(listTemplates);
const mockedFetchComposioConfigFromDaemon = vi.mocked(fetchComposioConfigFromDaemon);
const mockedFetchDaemonConfig = vi.mocked(fetchDaemonConfig);
const mockedFetchMediaProvidersFromDaemon = vi.mocked(fetchMediaProvidersFromDaemon);
const mockedLoadConfig = vi.mocked(loadConfig);
const mockedMergeDaemonConfig = vi.mocked(mergeDaemonConfig);
const mockedUseIframeKeepAlivePool = vi.mocked(useIframeKeepAlivePool);
const mockedNavigate = vi.mocked(navigate);

const baseConfig: AppConfig = {
  mode: 'api',
  apiKey: '',
  apiProtocol: 'anthropic',
  apiVersion: '',
  baseUrl: 'https://api.anthropic.com',
  model: 'claude-sonnet-4-5',
  apiProviderBaseUrl: 'https://api.anthropic.com',
  apiProtocolConfigs: {},
  agentId: null,
  skillId: null,
  designSystemId: null,
  onboardingCompleted: true,
  mediaProviders: {},
  agentModels: {},
  agentCliEnv: {},
  privacyDecisionAt: 1778244000000,
};

const project: Project = {
  id: 'project-1',
  name: 'Project 1',
  skillId: 'old-skill',
  designSystemId: 'old-design-system',
  customInstructions: 'Old project instructions',
  createdAt: 1,
  updatedAt: 1,
};

describe('App preview keep-alive invalidation', () => {
  beforeEach(() => {
    useRouteMock.mockReturnValue(PROJECT_ROUTE);
    mockedUseIframeKeepAlivePool.mockReturnValue({
      attach: vi.fn(),
      release: vi.fn(),
      evict: vi.fn(),
      evictProject: evictProjectMock,
      evictMatching: evictMatchingMock,
      subscribe: vi.fn(() => () => {}),
      revision: vi.fn(() => 0),
    });
    mockedDaemonIsLive.mockResolvedValue(true);
    mockedFetchAgents.mockResolvedValue([]);
    mockedFetchSkills.mockResolvedValue([]);
    mockedFetchDesignTemplates.mockResolvedValue([]);
    mockedFetchDesignSystems.mockResolvedValue([]);
    mockedFetchPromptTemplates.mockResolvedValue([]);
    mockedFetchAppVersionInfo.mockResolvedValue(null);
    mockedListProjects.mockResolvedValue([project]);
    mockedListTemplates.mockResolvedValue([]);
    mockedFetchDaemonConfig.mockResolvedValue({});
    mockedFetchComposioConfigFromDaemon.mockResolvedValue(null);
    mockedFetchMediaProvidersFromDaemon.mockResolvedValue({ status: 'ok', providers: {} });
    mockedMergeDaemonConfig.mockImplementation((local) => local);
    mockedLoadConfig.mockReturnValue({ ...baseConfig });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({}),
      }),
    );
    window.history.replaceState(null, '', '/projects/project-1');
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('keeps the task shell mounted while the project list loads and the task opens', async () => {
    let resolveProjects!: (projects: Project[]) => void;
    const pendingProjects = new Promise<Project[]>((resolve) => { resolveProjects = resolve; });
    mockedListProjects.mockReturnValue(pendingProjects);
    const { container } = render(<App />);
    let loadingShell: Element | null = null;

    try {
      await waitFor(() => expect(mockedListProjects).toHaveBeenCalled());
      // The plain task shell suppresses the body wash before ProjectView loads.
      loadingShell = container.querySelector('.workspace-shell__body > .app');
      expect(loadingShell).not.toBeNull();
      expect(loadingShell?.className.split(/\s+/)).toContain(appStyles.taskSurface);
    } finally {
      await act(async () => { resolveProjects([project]); });
    }

    await screen.findByRole('button', { name: 'Back to tasks' });
    expect(container.querySelector('.workspace-shell__body > .app')).toBe(loadingShell);
    expect(loadingShell?.className.split(/\s+/)).toContain(appStyles.taskSurface);
  });

  it.each([
    'Change skill',
    'Change custom instructions',
  ])('evicts the active preview when the open project prompt context changes: %s', async (buttonName) => {
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: buttonName }));

    await waitFor(() => expect(evictMatchingMock).toHaveBeenCalledWith(expect.any(Function), { includeActive: true }));
    const [matches] = evictMatchingMock.mock.calls.at(-1)!;
    expect(matches({ projectId: 'project-1', fileName: 'index.html' })).toBe(true);
    expect(matches({ projectId: 'project-1', fileName: `index.html${PUBLISHED_READONLY_PREVIEW_KEY}lease` })).toBe(false);
  });

  it('does not evict the active preview while guarded Back is pending or after it is denied', async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Back to tasks' }));

    expect(mockedNavigate).toHaveBeenCalledWith(
      { kind: 'home', view: 'home' },
      { onCommit: expect.any(Function) },
    );
    // Cross the browser task boundary used by the old unconditional eviction.
    // A denied guard has no commit signal, so the active iframe must survive.
    await act(async () => {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    });
    expect(evictProjectMock).not.toHaveBeenCalled();
    expect(evictMatchingMock).not.toHaveBeenCalled();
  });

  it('evicts the task preview after guarded Back commits while retaining published read-only previews', async () => {
    mockedNavigate.mockImplementationOnce((_route, options) => {
      options?.onCommit?.();
    });
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Back to tasks' }));

    expect(evictMatchingMock).toHaveBeenCalledWith(expect.any(Function), { includeActive: true });
    const [evict] = evictMatchingMock.mock.calls.at(-1)!;
    expect(evict({ projectId: 'project-1', fileName: 'page.html' })).toBe(true);
    expect(evict({ projectId: 'project-1', fileName: `page.html${PUBLISHED_READONLY_PREVIEW_KEY}scope` })).toBe(false);
    expect(evict({ projectId: 'other-project', fileName: 'page.html' })).toBe(false);
  });

  // Regression for the mrcfps follow-up on PR #2190: ProjectView's
  // signature only hashes SkillSummary / DesignSystemSummary fields, so a
  // body-only registry edit leaves every signature unchanged and the
  // signature-driven eviction path silently misses it. Settings →
  // Skills / Design Systems now call back through App.tsx after every
  // mutation so the pool drops any project that depends on the affected
  // id — active or parked — regardless of which summary fields moved.
  it('evicts pool entries for projects that use a changed skill, even on body-only edits', async () => {
    const view = render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Open settings' }));
    useRouteMock.mockReturnValue(SETTINGS_ROUTE);
    view.rerender(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Trigger skill body change' }));

    await waitFor(() => {
      expect(evictMatchingMock).toHaveBeenCalled();
    });
    const [predicate, options] = evictMatchingMock.mock.calls.at(-1) ?? [];
    expect(options).toEqual({ includeActive: true });
    expect(typeof predicate).toBe('function');
    expect(
      (predicate as (entry: { projectId: string; key: string; fileName: string }) => boolean)({
        key: 'project-1 file.html',
        projectId: 'project-1',
        fileName: 'file.html',
      }),
    ).toBe(true);
  });

  it('does not evict pool entries for projects that use a different skill', async () => {
    const view = render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Open settings' }));
    useRouteMock.mockReturnValue(SETTINGS_ROUTE);
    view.rerender(<App />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Trigger unrelated skill change' }),
    );

    await waitFor(() => {
      expect(evictMatchingMock).toHaveBeenCalled();
    });
    const [predicate] = evictMatchingMock.mock.calls.at(-1) ?? [];
    expect(
      (predicate as (entry: { projectId: string; key: string; fileName: string }) => boolean)({
        key: 'project-1 file.html',
        projectId: 'project-1',
        fileName: 'file.html',
      }),
    ).toBe(false);
  });

});
