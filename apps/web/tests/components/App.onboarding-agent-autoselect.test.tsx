// @vitest-environment jsdom

vi.mock('../../src/auth/LoginGate', async () => ({
  ...await import('../helpers/auth-gate'),
  useAuth: vi.fn(),
}));

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../../src/App';
import { useAuth } from '../../src/auth/LoginGate';
import { UnifiedModelPicker } from '../../src/components/UnifiedModelPicker';
import type { AgentInfo, AppConfig } from '../../src/types';
import { loadConfig, mergeDaemonConfig, fetchDaemonConfig } from '../../src/state/config';
import {
  daemonIsLive,
  fetchAgentsStream,
  fetchAppVersionInfo,
  fetchDesignSystems,
  fetchPromptTemplates,
  fetchSkills,
} from '../../src/providers/registry';
import { fetchAmrModels } from '../../src/providers/daemon';
import { listProjects, listTemplates } from '../../src/state/projects';

vi.mock('../../src/router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/router')>()),
  navigate: vi.fn(),
  useRoute: () => ({ kind: 'home' as const, view: 'home' as const }),
}));

// Minimal EntryView that surfaces the agent selection + onboarding state so
// the test can observe whether the App-level auto-select fired.
vi.mock('../../src/components/EntryView', () => ({
  EntryView: ({ config, agents, agentsLoading, restoredAgents }: {
    config: AppConfig;
    agents: AgentInfo[];
    agentsLoading: boolean;
    restoredAgents?: AgentInfo[];
  }) => (
    <>
      <div data-testid="agent-id">{config.agentId ?? 'none'}</div>
      <div data-testid="onboarding-completed">
        {String(config.onboardingCompleted)}
      </div>
      <UnifiedModelPicker
        config={config}
        agents={restoredAgents ?? agents}
        agentsLoading={agentsLoading}
        onChange={() => {}}
        onOpenSettings={() => {}}
      />
    </>
  ),
}));

vi.mock('../../src/components/ProjectView', () => ({
  ProjectView: () => <div>Project view</div>,
}));

vi.mock('../../src/components/SettingsDialog', () => ({
  SettingsDialog: () => null,
}));

vi.mock('../../src/providers/registry', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/registry')>(
    '../../src/providers/registry',
  );
  return {
    ...actual,
    daemonIsLive: vi.fn(),
    fetchAgentsStream: vi.fn(),
    fetchAppVersionInfo: vi.fn(),
    fetchDesignSystems: vi.fn(),
    fetchPromptTemplates: vi.fn(),
    fetchSkills: vi.fn(),
  };
});

vi.mock('../../src/providers/daemon', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/daemon')>(
    '../../src/providers/daemon',
  );
  return {
    ...actual,
    fetchAmrModels: vi.fn(),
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
    fetchComposioConfigFromDaemon: vi.fn().mockResolvedValue(null),
    loadConfig: vi.fn(),
    // Use the real merge so onboardingCompleted / agentId flow exactly as in
    // production from the daemon config.
    mergeDaemonConfig: vi.fn(actual.mergeDaemonConfig),
    saveConfig: vi.fn(),
    fetchDaemonConfig: vi.fn(),
    fetchMediaProvidersFromDaemon: vi.fn().mockResolvedValue({
      status: 'ok',
      providers: null,
    }),
    syncComposioConfigToDaemon: vi.fn().mockResolvedValue(true),
    syncConfigToDaemon: vi.fn().mockResolvedValue(undefined),
    syncMediaProvidersToDaemon: vi.fn().mockResolvedValue(undefined),
  };
});

const mockedDaemonIsLive = vi.mocked(daemonIsLive);
const mockedFetchAgentsStream = vi.mocked(fetchAgentsStream);
const mockedFetchAppVersionInfo = vi.mocked(fetchAppVersionInfo);
const mockedFetchDesignSystems = vi.mocked(fetchDesignSystems);
const mockedFetchPromptTemplates = vi.mocked(fetchPromptTemplates);
const mockedFetchSkills = vi.mocked(fetchSkills);
const mockedFetchAmrModels = vi.mocked(fetchAmrModels);
const mockedListProjects = vi.mocked(listProjects);
const mockedListTemplates = vi.mocked(listTemplates);
const mockedLoadConfig = vi.mocked(loadConfig);
const mockedFetchDaemonConfig = vi.mocked(fetchDaemonConfig);

function firstRunConfig(): AppConfig {
  return {
    mode: 'daemon',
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
    // First run: the user has NOT finished onboarding yet. Onboarding owns
    // the agent pick (AMR is the recommended default).
    onboardingCompleted: false,
    mediaProviders: {},
    composio: {},
    agentModels: {},
    agentCliEnv: {},
  };
}

// Only Claude is detected on the first agent probe. AMR (vela) detection is
// asynchronous and can lag behind the initial bootstrap — this is the window
// in which the App-level fallback is tempted to snap the agent to Claude.
const claudeOnly = [
  {
    id: 'claude',
    name: 'Claude Code',
    bin: 'claude',
    available: true,
    version: '1.0.0',
    models: [{ id: 'sonnet', label: 'Sonnet' }],
  },
];

describe('App first-run agent auto-select', () => {
  let accountId = 0;
  beforeEach(() => {
    vi.mocked(useAuth).mockReturnValue({ username: `fixture-account-${++accountId}`, userInfo: null });
    mockedDaemonIsLive.mockResolvedValue(true);
    mockedFetchAgentsStream.mockResolvedValue([...claudeOnly]);
    mockedFetchSkills.mockResolvedValue([]);
    mockedFetchDesignSystems.mockResolvedValue([]);
    mockedFetchPromptTemplates.mockResolvedValue([]);
    mockedFetchAppVersionInfo.mockResolvedValue(null);
    mockedListProjects.mockResolvedValue([]);
    mockedListTemplates.mockResolvedValue([]);
    mockedFetchAmrModels.mockResolvedValue({
      source: 'preset',
      refreshing: false,
      models: [{ id: 'amr-model', label: 'AMR Model' }],
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('does not render the Home entry before first-run onboarding routing is known', async () => {
    let resolveDaemonConfig!: (value: {}) => void;
    mockedLoadConfig.mockReturnValue(firstRunConfig());
    mockedFetchDaemonConfig.mockReturnValue(
      new Promise((resolve) => {
        resolveDaemonConfig = resolve;
      }),
    );

    render(<App />);

    expect(screen.queryByTestId('agent-id')).toBeNull();
    expect(screen.getByText('Loading workspace…')).toBeTruthy();

    resolveDaemonConfig({});
    await waitFor(() => {
      expect(screen.getByTestId('onboarding-completed').textContent).toBe('false');
    });
  });

  it('does not auto-pick a default agent while first-run onboarding is in progress', async () => {
    const { syncConfigToDaemon } = await import('../../src/state/config');
    const mockedSync = vi.mocked(syncConfigToDaemon);
    mockedLoadConfig.mockReturnValue(firstRunConfig());
    // Daemon has nothing persisted yet (fresh install): no agentId, onboarding
    // not completed.
    mockedFetchDaemonConfig.mockResolvedValue({});

    render(<App />);

    // Once the daemon config + the (Claude-only, AMR-still-detecting) agent
    // list have both landed, the App-level auto-select effect is eligible to
    // run. During first-run onboarding it must stay its hand — the onboarding
    // flow owns the first agent pick (AMR is the recommended default) — so the
    // agent slot stays empty rather than snapping to Claude and racing the
    // onboarding's own AMR selection.
    await waitFor(() => {
      expect(screen.getByTestId('onboarding-completed').textContent).toBe('false');
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByTestId('agent-id').textContent).toBe('none');
    // And it must not have persisted a Claude default to the daemon, which is
    // what later clobbers the user's AMR pick on the next launch.
    const wroteClaude = mockedSync.mock.calls.some(
      ([cfg]) => (cfg as AppConfig | undefined)?.agentId === 'claude',
    );
    expect(wroteClaude).toBe(false);
  });

  it('auto-picks the first available agent once onboarding is complete', async () => {
    mockedLoadConfig.mockReturnValue({
      ...firstRunConfig(),
      onboardingCompleted: true,
    });
    mockedFetchDaemonConfig.mockResolvedValue({ onboardingCompleted: true });

    render(<App />);

    // Returning user with an empty agent slot: the fallback should still fill
    // it with the first available agent.
    await waitFor(() => {
      expect(screen.getByTestId('agent-id').textContent).toBe('claude');
    });
  });

  it.each(['same account and profile', 'different account', 'different profile'] as const)('restores the last model only when signing in with the same account and profile (%s)', async (scenario) => {
    const loginConfig = { ...firstRunConfig(), onboardingCompleted: true, agentId: 'mock' };
    mockedLoadConfig.mockReturnValue(loginConfig);
    mockedFetchDaemonConfig.mockResolvedValue({ onboardingCompleted: true, agentId: 'mock' });
    let finishDetection!: (agents: AgentInfo[]) => void;
    const detection = new Promise<AgentInfo[]>((resolve) => { finishDetection = resolve; });
    mockedFetchAgentsStream.mockResolvedValueOnce(claudeOnly).mockReturnValueOnce(detection);

    const { rerender } = render(<App />);
    await screen.findByRole('button', { name: 'Sonnet' });

    // LoginGate unmounts the workbench on sign-out and mounts it on sign-in.
    rerender(null);
    if (scenario === 'different account') {
      vi.mocked(useAuth).mockReturnValue({ username: 'another-account', userInfo: null });
    } else if (scenario === 'different profile') {
      const agentCliEnv = { amr: { OPEN_DESIGN_AMR_PROFILE: 'feature-test' } };
      mockedLoadConfig.mockReturnValue({ ...loginConfig, agentCliEnv });
      mockedFetchDaemonConfig.mockResolvedValue({ onboardingCompleted: true, agentId: 'mock', agentCliEnv });
    }
    rerender(<App />);

    const picker = await screen.findByTestId('unified-model-picker');
    expect(mockedFetchAgentsStream).toHaveBeenCalledTimes(2);
    const restored = scenario === 'same account and profile';
    expect(screen.getByRole('button', { name: restored ? 'Sonnet' : 'Checking…' })).toBeInTheDocument();
    expect(picker.querySelector('.agent-icon-fallback')).toBeNull();
    expect(picker.querySelector('.inline-switcher__chip-conn')).toHaveAttribute('data-availability', restored ? 'available' : 'checking');

    await act(async () => { finishDetection(claudeOnly); });
    expect(screen.getByRole('button', { name: 'Sonnet' })).toBeInTheDocument();
    expect(picker.querySelector('.inline-switcher__chip-conn')).toHaveAttribute('data-availability', 'available');
  });

  it('keeps the last detected model until a focus refresh succeeds', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    mockedLoadConfig.mockReturnValue({ ...firstRunConfig(), onboardingCompleted: true, agentId: 'mock' });
    mockedFetchDaemonConfig.mockResolvedValue({ onboardingCompleted: true, agentId: 'mock' });
    let failRefresh!: (error: Error) => void;
    const refresh = new Promise<AgentInfo[]>((_, reject) => { failRefresh = reject; });
    mockedFetchAgentsStream.mockResolvedValueOnce(claudeOnly).mockReturnValueOnce(refresh);

    const { container } = render(<App />);
    await screen.findByRole('button', { name: 'Sonnet' });

    clock.mockReturnValue(now + 10_000);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(mockedFetchAgentsStream).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Sonnet' })).toBeInTheDocument();
    expect(container.querySelector('.inline-switcher__chip-conn')).toHaveAttribute('data-availability', 'available');

    await act(async () => { failRefresh(new Error('agents stream ended before done')); });
    expect(screen.getByRole('button', { name: 'Sonnet' })).toBeInTheDocument();
    expect(container.querySelector('.inline-switcher__chip-conn')).toHaveAttribute('data-availability', 'available');

    mockedFetchAgentsStream.mockResolvedValueOnce([
      { ...claudeOnly[0]!, models: [{ id: 'opus', label: 'Opus' }] },
    ]);
    clock.mockReturnValue(now + 20_000);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(screen.getByRole('button', { name: 'Opus' })).toBeInTheDocument();
  });
});
