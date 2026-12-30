// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpenDesignHostUpdaterStatusSnapshot } from '@open-design/host';
import { installMockOpenDesignHost } from '@open-design/host/testing';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { en } from '../../src/i18n/locales/en';

const lanzAuth = vi.hoisted(() => ({
  account: null as import('@open-design/contracts').LanzAccountCredentials | null,
}));
vi.mock('../../src/auth/LoginGate', () => ({
  useAuth: () => ({ username: 'alice', userInfo: null, lanzAccount: lanzAuth.account }),
}));

function optionNames(container: HTMLElement): string[] {
  return within(container).getAllByRole('option').map((option) => {
    const labelledBy = option.getAttribute('aria-labelledby');
    if (!labelledBy) return option.textContent?.trim() ?? '';
    return labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent?.trim() ?? '')
      .filter(Boolean)
      .join(' ');
  });
}

const {
  playSoundMock,
  requestNotificationPermissionMock,
  showCompletionNotificationMock,
  notificationPermissionMock,
  fetchSkillsMock,
  fetchDesignSystemsMock,
  fetchSkillMock,
  fetchDesignSystemMock,
  importLocalDesignSystemMock,
  importGitHubDesignSystemMock,
  fetchProviderModelsMock,
  fetchLatestGithubReleaseInfoMock,
  openExternalUrlMock,
  analyticsTrackMock,
} = vi.hoisted(() => ({
  playSoundMock: vi.fn(),
  requestNotificationPermissionMock: vi.fn(),
  showCompletionNotificationMock: vi.fn(),
  notificationPermissionMock: vi.fn(),
  fetchSkillsMock: vi.fn(),
  fetchDesignSystemsMock: vi.fn(),
  fetchSkillMock: vi.fn(),
  fetchDesignSystemMock: vi.fn(),
  importLocalDesignSystemMock: vi.fn(),
  importGitHubDesignSystemMock: vi.fn(),
  fetchProviderModelsMock: vi.fn(),
  fetchLatestGithubReleaseInfoMock: vi.fn(),
  openExternalUrlMock: vi.fn(),
  analyticsTrackMock: vi.fn(),
}));

async function waitForProviderModelDiscovery(): Promise<void> {
  await waitFor(() => {
    expect(analyticsTrackMock).toHaveBeenCalledWith(
      'settings_byok_models_fetch_result',
      expect.objectContaining({ result: 'success' }),
      undefined,
    );
  });
  expect(screen.queryByText(/✓ Loaded \d+ models(?: from your account)?\./)).toBeNull();
}

vi.mock('../../src/utils/notifications', async () => {
  const actual = await vi.importActual<typeof import('../../src/utils/notifications')>(
    '../../src/utils/notifications',
  );
  return {
    ...actual,
    playSound: playSoundMock,
    requestNotificationPermission: requestNotificationPermissionMock,
    showCompletionNotification: showCompletionNotificationMock,
    notificationPermission: notificationPermissionMock,
  };
});

vi.mock('../../src/providers/registry', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/registry')>(
    '../../src/providers/registry',
  );
  return {
    ...actual,
    fetchSkills: fetchSkillsMock,
    fetchDesignSystems: fetchDesignSystemsMock,
    fetchSkill: fetchSkillMock,
    fetchDesignSystem: fetchDesignSystemMock,
    importLocalDesignSystem: importLocalDesignSystemMock,
    importGitHubDesignSystem: importGitHubDesignSystemMock,
    fetchLatestGithubReleaseInfo: fetchLatestGithubReleaseInfoMock,
    openExternalUrl: openExternalUrlMock,
  };
});

vi.mock('../../src/providers/provider-models', () => ({
  fetchProviderModels: fetchProviderModelsMock,
}));

vi.mock('../../src/analytics/provider', () => ({
  useAnalytics: () => ({
    track: analyticsTrackMock,
    setConsent: () => undefined,
    setIdentity: () => undefined,
    setConfigureGlobals: () => undefined,
    anonymousId: 'test-anonymous',
    sessionId: 'test-session',
    newRequestId: () => 'test-request',
  }),
}));

import { SettingsDialog } from '../../src/components/SettingsDialog';
import { IntegrationsView } from '../../src/components/IntegrationsView';
import type { AgentRefreshOptions, SettingsSection } from '../../src/components/SettingsDialog';
import { reconcileAmrModelChoice } from '../../src/components/SettingsDialog';
import { reconcileAmrProfileEnv } from '../../src/components/SettingsDialog';
import { providerModelsCacheKey } from '../../src/components/providerModelsCache';
import { I18nProvider } from '../../src/i18n';
import { LOCALES } from '../../src/i18n/types';
import { MAX_MAX_TOKENS, MIN_MAX_TOKENS } from '../../src/state/maxTokens';
import { DEFAULT_CONFIG, loadConfig, saveConfig } from '../../src/state/config';
import { workspaceDirectoryFixture } from '../helpers/workspace-context';
import type {
  AgentInfo,
  AppConfig,
  AppVersionInfo,
  ProviderModelOption,
} from '../../src/types';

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
};

const availableAgents: AgentInfo[] = [
  {
    id: 'codex',
    name: 'Codex CLI',
    bin: 'codex',
    available: true,
    version: '0.80.0',
    models: [{ id: 'default', label: 'Default' }],
  },
];

const amrAgent: AgentInfo = {
  id: 'amr',
  name: 'AMR (vela)',
  bin: 'amr',
  available: true,
  version: '1.0.0',
  models: [{ id: 'default', label: 'Default' }],
  supportsCustomModel: false,
};

// recvqfYKutwWlQ: the AMR upgrade entry point must only render for a caller
// who can actually act on it (`permissions.canManageBilling`), never just a
// caller whose plan tier happens to be upgradeable. Personal workspaces
// resolve `canManageBilling` true because the user is always their own owner
// there (`buildWorkspacePermissions`: `canManageBilling: readable && isOwner`),
// so this fixture doubles as the "personal identity keeps the upgrade entry"
// control case.
function personalWorkspaceContext(
  overrides: Partial<WorkspaceCollabContext> = {},
): WorkspaceCollabContext {
  return {
    workspaceId: 'ws-personal',
    workspaceType: 'personal',
    workspaceMemberId: 'wm-1',
    role: 'owner',
    memberStatus: 'active',
    lifecycleState: 'active',
    billingState: 'active',
    planId: null,
    providerMode: 'personal_byok',
    seatSummary: { seatLimit: 1, usedSeats: 1, availableSeats: 0, isSeatFull: false },
    permissions: {
      canManageMembers: true,
      canManageBilling: true,
      canInviteMembers: true,
      canManageAutoRecharge: true,
      canShareProjects: true,
      canWriteSyncedFiles: true,
      canViewWorkspaceSettings: true,
      canManageSharedResources: true,
    },
    ...overrides,
  } as WorkspaceCollabContext;
}

// A team MEMBER (not owner/admin) — `canManageBilling` folds in role, so this
// is the "cannot act on billing" case the upgrade entry must hide for.
function teamMemberWorkspaceContext(
  overrides: Partial<WorkspaceCollabContext> = {},
): WorkspaceCollabContext {
  return {
    ...personalWorkspaceContext(),
    workspaceId: 'ws-team',
    workspaceType: 'team',
    role: 'member',
    teamId: 'team-1',
    teamName: 'OD Feature Team',
    permissions: {
      canManageMembers: false,
      canManageBilling: false,
      canInviteMembers: false,
      canManageAutoRecharge: false,
      canShareProjects: true,
      canWriteSyncedFiles: true,
      canViewWorkspaceSettings: true,
      canManageSharedResources: false,
    },
    ...overrides,
  } as WorkspaceCollabContext;
}

function workspaceContextResponse(context: WorkspaceCollabContext | null) {
  return new Response(JSON.stringify({ context }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function workspaceDirectoryResponse(
  context: WorkspaceCollabContext | null,
): Response {
  return new Response(
    JSON.stringify(workspaceDirectoryFixture(context ? [context] : [])),
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
    },
  );
}

const inFlightAuthAttemptId = '936da01f-9abd-4d9d-80c7-02af85c822a8';

type OnRefreshAgents = (
  options?: AgentRefreshOptions,
) => void | AgentInfo[] | Promise<void | AgentInfo[]>;

const sampleSkills = [
  {
    id: 'blog-post',
    name: 'blog-post',
    description: 'A long-form article / blog post.',
    mode: 'prototype',
    previewType: 'HTML',
  },
  {
    id: 'dashboard',
    name: 'dashboard',
    description: 'Admin / analytics dashboard.',
    mode: 'prototype',
    previewType: 'HTML',
  },
  {
    id: 'sales-deck',
    name: 'sales-deck',
    description: 'A narrative sales presentation.',
    mode: 'deck',
    previewType: 'PPTX',
  },
];

const sampleDesignSystems = [
  {
    id: 'neutral-modern',
    title: 'Neutral Modern',
    summary: 'Calm editorial neutrals.',
    category: 'Default',
    swatches: ['#111827', '#f5f5f4'],
  },
  {
    id: 'signal-green',
    title: 'Signal Green',
    summary: 'Brighter utility system.',
    category: 'Experimental',
    swatches: ['#14532d', '#86efac'],
  },
];

let restoreOpenDesignHost: (() => void) | null = null;

function updateStatus(
  overrides: Partial<OpenDesignHostUpdaterStatusSnapshot> = {},
): OpenDesignHostUpdaterStatusSnapshot {
  return {
    arch: 'arm64',
    capabilities: {
      canApplyInPlace: false,
      canDownload: true,
      canOpenInstaller: true,
      requiresManualInstall: true,
    },
    channel: 'beta',
    currentVersion: '1.2.3-beta.3',
    enabled: true,
    mode: 'package-launcher',
    platform: 'darwin',
    state: 'idle',
    supported: true,
    ...overrides,
  };
}

function renderSettingsDialog(
  initial: Partial<AppConfig> = {},
  options: {
    agents?: AgentInfo[];
    daemonLive?: boolean;
    onRefreshAgents?: OnRefreshAgents;
    initialSection?: SettingsSection;
    locale?: Parameters<typeof I18nProvider>[0]['initial'];
    appVersionInfo?: AppVersionInfo | null;
    providerModelsCache?: Record<string, ProviderModelOption[]>;
   welcome?: boolean;
 } = {},
) {
  const onPersist = vi.fn();
  const onPersistComposioKey = vi.fn();
  const onClose = vi.fn();
  const onRefreshAgents = options.onRefreshAgents ?? vi.fn<OnRefreshAgents>();

  const dialog = (
    <SettingsDialog
      initial={{ ...baseConfig, ...initial }}
      agents={options.agents ?? availableAgents}
      daemonLive={options.daemonLive ?? true}
      appVersionInfo={options.appVersionInfo ?? null}
      initialSection={options.initialSection ?? 'execution'}
      providerModelsCache={options.providerModelsCache}
      welcome={options.welcome}
      onPersist={onPersist}
      onPersistComposioKey={onPersistComposioKey}
     onClose={onClose}
     onRefreshAgents={onRefreshAgents}
    />
  );
  const view = render(
    options.locale
      ? <I18nProvider initial={options.locale}>{dialog}</I18nProvider>
      : dialog,
  );

  return {
    onPersist,
    onPersistComposioKey,
    onClose,
    onRefreshAgents,
    ...view,
  };
}

function renderIntegrationsView(
  initial: Partial<AppConfig> = {},
  options: {
    initialTab?: 'mcp' | 'connectors' | 'skills' | 'use-everywhere';
  } = {},
) {
  const onConfigPersist = vi.fn();
  const onPersistComposioKey = vi.fn();
  const view = render(
    <IntegrationsView
      config={{ ...baseConfig, ...initial }}
      initialTab={options.initialTab ?? 'mcp'}
      onConfigPersist={onConfigPersist}
      onPersistComposioKey={onPersistComposioKey}
    />,
  );

  return { onConfigPersist, onPersistComposioKey, ...view };
}

function renderLanguageSettingsDialog(initialLocale: Parameters<typeof I18nProvider>[0]['initial'] = 'en') {
  const onPersist = vi.fn();
  const onClose = vi.fn();

  render(
    <I18nProvider initial={initialLocale}>
      <SettingsDialog
        initial={baseConfig}
        agents={availableAgents}
        daemonLive={true}
        appVersionInfo={null}
        initialSection="language"
        onPersist={onPersist}
        onPersistComposioKey={vi.fn()}
        onClose={onClose}
        onRefreshAgents={vi.fn()}
      />
    </I18nProvider>,
  );

  return { onPersist, onClose };
}

async function waitForPersist(
  onPersist: ReturnType<typeof vi.fn>,
  expectedConfig: unknown,
  expectedOptions: { forceMediaProviderSync?: boolean } = { forceMediaProviderSync: false },
) {
  await waitFor(() => {
    expect(onPersist).toHaveBeenCalledWith(
      expectedConfig,
      expect.objectContaining(expectedOptions),
    );
  });
}

function openGatewayPresetPopover() {
  fireEvent.click(screen.getByRole('combobox', { name: 'Provider preset' }));
  return screen.getByTestId('settings-byok-provider-preset-popover');
}

function selectGatewayPreset(label: string) {
  const popover = openGatewayPresetPopover();
  fireEvent.click(within(popover).getByRole('option', { name: label }));
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  playSoundMock.mockReset();
  requestNotificationPermissionMock.mockReset();
  showCompletionNotificationMock.mockReset();
  notificationPermissionMock.mockReset();
  fetchSkillsMock.mockReset();
  fetchDesignSystemsMock.mockReset();
  fetchSkillMock.mockReset();
  fetchDesignSystemMock.mockReset();
  importLocalDesignSystemMock.mockReset();
  importGitHubDesignSystemMock.mockReset();
  fetchProviderModelsMock.mockReset();
  openExternalUrlMock.mockReset();
  analyticsTrackMock.mockReset();
  notificationPermissionMock.mockReturnValue('default');
  requestNotificationPermissionMock.mockResolvedValue('granted');
  showCompletionNotificationMock.mockResolvedValue('shown');
  fetchSkillsMock.mockResolvedValue(sampleSkills);
  fetchDesignSystemsMock.mockResolvedValue(sampleDesignSystems);
  fetchSkillMock.mockImplementation(async (id: string) => ({
    id,
    body: `skill body for ${id}`,
  }));
  fetchDesignSystemMock.mockImplementation(async (id: string) => ({
    id,
    body: `design system body for ${id}`,
  }));
  fetchLatestGithubReleaseInfoMock.mockReset();
  fetchLatestGithubReleaseInfoMock.mockResolvedValue(null);
  openExternalUrlMock.mockResolvedValue(true);
  importLocalDesignSystemMock.mockResolvedValue({
    designSystem: {
      id: 'imported-system',
      title: 'Imported System',
      summary: 'A newly imported system.',
      category: 'Imported',
      swatches: ['#0f766e', '#ccfbf1'],
    },
  });
  importGitHubDesignSystemMock.mockResolvedValue({
    designSystem: {
      id: 'github-system',
      title: 'GitHub System',
      summary: 'A GitHub imported system.',
      category: 'Imported',
      swatches: ['#1d4ed8', '#bfdbfe'],
    },
  });
  fetchProviderModelsMock.mockResolvedValue({
    ok: true,
    kind: 'success',
    latencyMs: 1,
    models: [],
  });
});

afterEach(() => {
  restoreOpenDesignHost?.();
  restoreOpenDesignHost = null;
});

describe('SettingsDialog privacy settings interactions', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('preserves a pending privacy choice when an unrelated parent config update arrives', async () => {
    const randomUUID = vi.fn(() => 'inst-new');
    vi.stubGlobal('crypto', { randomUUID });
    const initial: AppConfig = {
      ...baseConfig,
      mode: 'daemon',
      agentId: null,
      installationId: null,
      // Undecided: the consent card (and its Share button) only renders before
      // a choice exists — deciding swaps it for the toggles it just set.
      telemetry: { metrics: false, content: false, artifactManifest: true },
    };
    const view = renderSettingsDialog(initial, { initialSection: 'privacy' });

    fireEvent.click(screen.getByRole('button', { name: 'Share' }));

    await waitFor(() => {
      expect((screen.getByLabelText('Anonymous ID') as HTMLInputElement).value).toBe('inst-new');
    });

    view.rerender(
      <SettingsDialog
        initial={{ ...initial, agentId: 'codex' }}
        agents={availableAgents}
        daemonLive={true}
        appVersionInfo={null}
        initialSection="privacy"
        onPersist={view.onPersist}
        onPersistComposioKey={view.onPersistComposioKey}
        onClose={view.onClose}
        onRefreshAgents={view.onRefreshAgents}
      />,
    );

    // The pending choice survives the unrelated parent update: the card is
    // gone (a decision exists now) and the toggles it set are still on.
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
    expect((screen.getByLabelText('Anonymous ID') as HTMLInputElement).value).toBe('inst-new');
    expect(screen.getByRole('button', { name: /Anonymous metrics/ }).getAttribute('aria-pressed'))
      .toBe('true');
    expect(screen.getByRole('button', { name: /Conversation and tool content/ }).getAttribute('aria-pressed'))
      .toBe('true');
  });
});

describe('SettingsDialog execution settings BYOK interactions', () => {
  afterEach(() => {
    lanzAuth.account = null;
    cleanup();
    vi.unstubAllGlobals();
  });
  it.each(['daemon', 'api'] as const)('shows the %s configuration tab without a current-use badge', (mode) => {
    renderSettingsDialog({ mode, agentId: 'codex' });
    const activeTab = screen.getByRole('tab', { name: mode === 'daemon' ? /Local CLI/i : /API providers/i });

    expect(screen.queryByText(en['settings.modeInUse'])).toBeNull();
  });

  it('browses API connections without replacing the current CLI selection', async () => {
    const { onPersist } = renderSettingsDialog({ mode: 'daemon', agentId: 'codex' });
    fireEvent.click(screen.getByRole('tab', { name: /API providers/i }));

    expect(screen.getByRole('tab', { name: /API providers/i })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByText(en['settings.modeInUse'])).toBeNull();
    expect(screen.getByRole('button', { name: en['modelConnections.add'] })).toBeTruthy();
    expect(onPersist.mock.calls.every(([config]) => config.mode === 'daemon')).toBe(true);
  });

  it('browses installed CLIs without replacing the current API selection', async () => {
    const { onPersist } = renderSettingsDialog({ apiKey: 'sk-ant-configured', agentId: 'codex' });
    fireEvent.click(screen.getByRole('tab', { name: /Local CLI/i }));

    const activeTab = screen.getByRole('tab', { name: /API providers/i });
    expect(screen.queryByText(en['settings.modeInUse'])).toBeNull();
    expect(screen.getByRole('tab', { name: /Local CLI/i })).toHaveAttribute('aria-selected', 'true');
    expect(onPersist.mock.calls.every(([config]) => config.mode === 'api')).toBe(true);
  });

  it('collapses the settings sidebar and toggles fullscreen from dialog chrome', () => {
    const { container } = renderSettingsDialog();
    const dialog = screen.getByRole('dialog');
    const sidebar = container.querySelector('#settings-sidebar');

    expect(dialog.classList.contains('settings-fullscreen')).toBe(true);
    expect(screen.getByRole('button', { name: 'Exit fullscreen' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Exit fullscreen' }));
    expect(dialog.classList.contains('settings-fullscreen')).toBe(false);
    expect(screen.getByRole('button', { name: 'Fullscreen' })).toBeTruthy();

    expect(dialog.classList.contains('settings-sidebar-collapsed')).toBe(false);
    expect(sidebar?.getAttribute('aria-hidden')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Collapse settings sidebar' }));
    expect(dialog.classList.contains('settings-sidebar-collapsed')).toBe(true);
    expect(sidebar?.getAttribute('aria-hidden')).toBe('true');
    expect(
      screen
        .getByRole('button', { name: 'Expand settings sidebar' })
        .getAttribute('aria-pressed'),
    ).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Expand settings sidebar' }));
    expect(dialog.classList.contains('settings-sidebar-collapsed')).toBe(false);
    expect(sidebar?.getAttribute('aria-hidden')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Fullscreen' }));
    expect(dialog.classList.contains('settings-fullscreen')).toBe(true);
    expect(screen.getByRole('button', { name: 'Exit fullscreen' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Exit fullscreen' }));
    expect(dialog.classList.contains('settings-fullscreen')).toBe(false);
  });

});

describe('SettingsDialog execution settings Local CLI interactions', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      enabled: true, memories: [], extraction: null, connectionModels: {},
    }), { status: 200 })));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('keeps a single curated install list and preserves installed compatibility adapters', () => {
    const agents = [
      { id: 'grok-build', name: 'Grok Build', available: false },
      { id: 'aider', name: 'Aider', available: false },
      { id: 'cursor-agent', name: 'Cursor Agent', available: true },
      { id: 'deepseek', name: 'CodeWhale', available: false },
      { id: 'copilot', name: 'GitHub Copilot CLI', available: false },
      { id: 'trae-cli', name: 'Trae CLI', available: false },
      { id: 'kimi', name: 'Kimi CLI', available: false },
    ].map((agent) => ({ ...agent, bin: agent.id, version: null, models: [] }));
    renderSettingsDialog({ mode: 'daemon' }, { agents });

    fireEvent.click(screen.getByRole('tab', { name: /Local CLI/i }));
    const summary = screen.getByText('Available CLIs (4)').closest('summary')!;
    expect(summary.parentElement).not.toHaveAttribute('open');
    fireEvent.click(summary);
    const cards = within(summary.parentElement!).getAllByRole('group', { hidden: true });
    expect(cards.map((card) => card.getAttribute('data-testid'))).toEqual([
      'settings-agent-card-kimi',
      'settings-agent-card-trae-cli',
      'settings-agent-card-copilot',
      'settings-agent-card-grok-build',
    ]);
    expect(screen.getByTestId('settings-agent-configure-cursor-agent')).toBeVisible();
    expect(screen.queryByTestId('settings-agent-card-aider')).toBeNull();
    expect(screen.queryByTestId('settings-agent-card-deepseek')).toBeNull();
  });

  it('lets users configure an installed CLI while preserving the new-chat default', async () => {
    const installed = availableAgents[0]!;
    const unavailable: AgentInfo = {
      id: 'kimi',
      name: 'Kimi CLI',
      bin: 'kimi',
      available: false,
      version: null,
      models: [],
      installUrl: 'https://github.com/MoonshotAI/kimi-cli',
      docsUrl: 'https://www.kimi.com/code/docs/en/kimi-cli/guides/getting-started.html?aff=open-design',
    };
    const { onPersist } = renderSettingsDialog(
      { mode: 'daemon', agentId: null },
      { agents: [installed, unavailable] },
    );

    const localCliTab = screen.getByRole('tab', { name: /Local CLI.*1 installed/i });
    fireEvent.click(localCliTab);

    expect(screen.getByText('Installed CLIs (1)')).toBeTruthy();
    const installGroupSummary = screen.getByText('Available CLIs (1)');
    expect(installGroupSummary.closest('details')?.hasAttribute('open')).toBe(false);
    const codexCard = screen.getByTestId('settings-agent-configure-codex');
    fireEvent.click(installGroupSummary);
    const kimiGroup = screen.getByRole('group', { name: /Kimi CLI/i });
    expect(within(kimiGroup).queryByRole('button', { name: 'Configure' })).toBeNull();
    expect(within(kimiGroup).getByText('Moonshot Kimi CLI')).toBeTruthy();
    expect(
      (within(kimiGroup).getByRole('link', { name: en['settings.agentInstall.install'] }) as HTMLAnchorElement).getAttribute('href'),
    ).toBe(
      'https://github.com/MoonshotAI/kimi-cli',
    );
    expect(
      screen.getByText(en['settings.agentInstall.stepAuth']),
    ).toBeTruthy();
    expect(
      screen.getByText(en['settings.agentInstall.stepSelect']),
    ).toBeTruthy();
    expect(screen.getByText(en['settings.agentInstall.pathHint'])).toBeTruthy();

    fireEvent.click(codexCard);
    const selectedCard = codexCard.closest('.agent-card') as HTMLElement;
    const selectedModelPicker = within(selectedCard).getByRole('combobox', {
      name: en['settings.modelPicker'],
    });
    expect(selectedModelPicker.textContent).toContain('CLI default');
    expect(
      selectedCard.compareDocumentPosition(installGroupSummary) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(onPersist).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitForPersist(
      onPersist,
      expect.objectContaining({
        mode: 'daemon',
        agentId: null,
      }),
      {},
    );
  });

  it('selects CLI reasoning through the shared dropdown and persists the choice', async () => {
    const { onPersist } = renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { agents: [{ ...availableAgents[0]!, reasoningOptions: [
        { id: 'default', label: 'Default' },
        { id: 'low', label: 'Low' },
        { id: 'high', label: 'High' },
      ] }] },
    );
    fireEvent.click(screen.getByTestId('settings-agent-configure-codex'));
    const picker = screen.getByRole('combobox', { name: en['settings.reasoningPicker'] });
    expect(picker.tagName).toBe('BUTTON');
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole('option', { name: 'High' }));
    expect(picker).toHaveTextContent('High');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onPersist).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitForPersist(onPersist, expect.objectContaining({
      agentModels: { codex: { reasoning: 'high' } },
    }), {});
  });

  it('downgrades CLI reasoning when switching to a model with fewer levels', async () => {
    const { onPersist } = renderSettingsDialog(
      {
        mode: 'daemon',
        agentId: 'codex',
        agentModels: {
          codex: { model: 'full', reasoning: 'xhigh' },
        },
      },
      {
        agents: [{
          ...availableAgents[0]!,
          models: [
            {
              id: 'full',
              label: 'Full',
              reasoningOptions: [
                { id: 'low', label: 'Low' },
                { id: 'medium', label: 'Medium' },
                { id: 'high', label: 'High' },
                { id: 'xhigh', label: 'XHigh' },
              ],
            },
            {
              id: 'limited',
              label: 'Limited',
              reasoningOptions: [
                { id: 'low', label: 'Low' },
                { id: 'medium', label: 'Medium' },
              ],
            },
          ],
        }],
      },
    );

    fireEvent.click(screen.getByTestId('settings-agent-configure-codex'));
    fireEvent.click(screen.getByRole('combobox', {
      name: en['settings.modelPicker'],
    }));
    const modelPopover = screen.getByTestId('settings-agent-model-popover-codex');
    fireEvent.click(within(modelPopover).getByRole('option', {
      name: 'Limited',
    }));

    expect(screen.getByRole('combobox', {
      name: en['settings.reasoningPicker'],
    })).toHaveTextContent('Medium');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitForPersist(onPersist, expect.objectContaining({
      agentModels: {
        codex: { model: 'limited', reasoning: 'medium' },
      },
    }), {});
  });

  it('filters long Local CLI model lists in Settings without hiding the current selection', () => {
    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex', agentModels: { codex: { model: 'gpt-4.1-mini' } } },
      {
        agents: [
          {
            ...availableAgents[0]!,
            modelsSource: 'live',
            models: [
              { id: 'default', label: 'Default' },
              { id: 'gpt-4.1-mini', label: 'gpt-4.1-mini' },
              { id: 'gpt-4.1', label: 'gpt-4.1' },
              { id: 'gpt-5.5', label: 'gpt-5.5' },
              { id: 'o4-mini', label: 'o4-mini' },
              { id: 'o3', label: 'o3' },
              { id: 'o1', label: 'o1' },
              { id: 'gpt-4o', label: 'gpt-4o' },
              { id: 'gpt-4o-mini', label: 'gpt-4o-mini' },
            ],
          },
        ],
      },
    );

    fireEvent.click(screen.getByRole('tab', { name: /Local CLI/i }));
    const codexCard = screen.getByTestId('settings-agent-configure-codex');
    fireEvent.click(codexCard);

    const modelPicker = screen.getByRole('combobox', {
      name: en['settings.modelPicker'],
    });
    fireEvent.click(modelPicker);

    const searchInput = screen.getByTestId('settings-agent-model-search-codex') as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: '5.5' } });

    const modelPopover = screen.getByTestId('settings-agent-model-popover-codex');
    expect(optionNames(modelPopover)).toEqual(['gpt-4.1-mini', 'gpt-5.5', 'Custom (type below)…']);
  });

  it('keeps the Local CLI custom model input clearable when default is the fallback model', () => {
    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      {
        agents: [
          {
            ...availableAgents[0]!,
            models: [{ id: 'default', label: 'Default' }],
          },
        ],
      },
    );

    fireEvent.click(screen.getByRole('tab', { name: /Local CLI/i }));
    fireEvent.click(screen.getByTestId('settings-agent-configure-codex'));
    fireEvent.click(screen.getByRole('combobox', {
      name: en['settings.modelPicker'],
    }));
    const modelPopover = screen.getByTestId('settings-agent-model-popover-codex');
    fireEvent.click(within(modelPopover).getByRole('option', {
      name: en['settings.modelCustom'],
    }));

    const customModelInput = screen.getByLabelText(
      en['settings.modelCustomLabel'],
    ) as HTMLInputElement;
    expect(customModelInput.value).toBe('');

    fireEvent.change(customModelInput, { target: { value: 'default' } });
    expect(customModelInput.value).toBe('default');

    fireEvent.change(customModelInput, { target: { value: '' } });
    expect(customModelInput.value).toBe('');
  });

  it('labels live CLI model metadata in the model picker', () => {
    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      {
        agents: [
          {
            ...availableAgents[0]!,
            modelsSource: 'live',
            models: [
              { id: 'default', label: 'Default' },
              { id: 'gpt-6-codex', label: 'GPT-6 Codex' },
            ],
          },
        ],
      },
    );

    fireEvent.click(screen.getByRole('tab', { name: /Local CLI/i }));
    fireEvent.click(screen.getByTestId('settings-agent-configure-codex'));
    expect(screen.getByText('Synced from CLI')).toBeTruthy();
    // The badge is the only source label; the explanatory hint under the
    // picker was removed.
    expect(screen.queryByText(/Model list comes from this CLI/i)).toBeNull();
  });

  it('labels fallback CLI model metadata in the model picker', () => {
    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      {
        agents: [
          {
            ...availableAgents[0]!,
            modelsSource: 'fallback',
          },
        ],
      },
    );

    fireEvent.click(screen.getByRole('tab', { name: /Local CLI/i }));
    fireEvent.click(screen.getByTestId('settings-agent-configure-codex'));
    expect(screen.getByText('Built-in list')).toBeTruthy();
    // The badge is the only source label; the explanatory hint under the
    // picker was removed.
    expect(screen.queryByText(/Showing built-in defaults/i)).toBeNull();
  });

  it('shows an empty state when no local CLI agents are detected', () => {
    renderSettingsDialog(
      { mode: 'daemon', agentId: null },
      { agents: [] },
    );

    fireEvent.click(screen.getByRole('tab', { name: /Local CLI.*0 installed/i }));
    expect(screen.getByText(/No agents detected yet/i)).toBeTruthy();
  });

  it('shows the memory model inside the configured Local CLI card', async () => {
    const agents: AgentInfo[] = [
      ...availableAgents,
      {
        id: 'claude',
        name: 'Claude Code',
        bin: 'claude',
        available: true,
        version: '1.2.3',
        models: [{ id: 'default', label: 'Default (CLI config)' }],
      },
    ];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url === '/api/workspace/context') {
        return new Response(JSON.stringify({ context: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/memory') {
        return new Response(
          JSON.stringify({ enabled: true, memories: [], extraction: null }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }));

    renderSettingsDialog(
      { mode: 'daemon', agentId: 'claude' },
      { agents },
    );

    fireEvent.click(screen.getByRole('tab', { name: /Local CLI.*2 installed/i }));
    fireEvent.click(screen.getByTestId('settings-agent-configure-claude'));

    const memoryModel = await screen.findByRole('combobox', { name: 'Memory model' });
    expect(memoryModel.textContent).toBe(en['settings.memoryModelInlineSameAsChat']);
    expect(memoryModel.closest('[data-testid="settings-agent-card-claude"]')).toBeTruthy();
  });

  it('shows rescan loading, avoids duplicate rescans, and renders the success notice', async () => {
    const nextAgents: AgentInfo[] = [
      availableAgents[0]!,
      {
        id: 'claude',
        name: 'Claude Code',
        bin: 'claude',
        available: true,
        version: '1.2.3',
        models: [{ id: 'default', label: 'Default' }],
      },
    ];
    const pending = deferred<AgentInfo[]>();
    const onRefreshAgents = vi.fn(() => pending.promise);

    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { agents: availableAgents, onRefreshAgents },
    );

    fireEvent.click(screen.getByRole('tab', { name: /Local CLI.*1 installed/i }));
    const rescanButton = screen.getByRole('button', { name: /Rescan|Scanning/i }) as HTMLButtonElement;

    fireEvent.click(rescanButton);
    expect(onRefreshAgents).toHaveBeenCalledTimes(1);
    expect(onRefreshAgents).toHaveBeenCalledWith({
      throwOnError: true,
      agentCliEnv: {},
    });
    expect(rescanButton.disabled).toBe(true);
    expect(screen.getByText('Scanning...')).toBeTruthy();

    fireEvent.click(rescanButton);
    expect(onRefreshAgents).toHaveBeenCalledTimes(1);

    pending.resolve(nextAgents);

    await waitFor(() => {
      expect(screen.getByText('Scan complete. 2 available.')).toBeTruthy();
      expect((screen.getByRole('button', { name: /Rescan/i }) as HTMLButtonElement).disabled).toBe(false);
    });
  });

  it('renders an error notice when rescan fails', async () => {
    const onRefreshAgents = vi.fn(async () => {
      throw new Error('boom');
    });

    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { agents: availableAgents, onRefreshAgents },
    );

    fireEvent.click(screen.getByRole('tab', { name: /Local CLI.*1 installed/i }));
    fireEvent.click(screen.getByRole('button', { name: /Rescan/i }));

    await waitFor(() => {
      expect(screen.getByText('Scan failed. Check the daemon and try again.')).toBeTruthy();
    });
  });

  it('renders diagnostics and fix actions on installed agents with auth failures', async () => {
    const docsUrl = 'https://docs.example.com/codex-auth';
    const authMissingAgent: AgentInfo = {
      ...availableAgents[0]!,
      authStatus: 'missing',
      authMessage: 'Codex CLI is installed but not authenticated.',
      docsUrl,
      diagnostics: [
        {
          reason: 'auth-missing',
          severity: 'error',
          message: 'Codex CLI is installed but not authenticated.',
          fixActions: [{ kind: 'openDocs' }, { kind: 'rescan' }],
        },
      ],
    };
    const onRefreshAgents = vi.fn(async () => [authMissingAgent]);

    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { agents: [authMissingAgent], onRefreshAgents },
    );

    fireEvent.click(screen.getByRole('tab', { name: /Local CLI.*1 installed/i }));
    fireEvent.click(screen.getByTestId('settings-agent-configure-codex'));
    const codexCard = screen.getByTestId('settings-agent-card-codex');

    expect(
      within(codexCard).getByText('Codex CLI is installed but not authenticated.'),
    ).toBeTruthy();

    fireEvent.click(within(codexCard).getByRole('button', {
      name: en['settings.agentInstall.docs'],
    }));
    expect(openExternalUrlMock).toHaveBeenCalledWith(docsUrl);

    fireEvent.click(within(codexCard).getByRole('button', {
      name: en['settings.rescan'],
    }));
    await waitFor(() => {
      expect(onRefreshAgents).toHaveBeenCalledWith({
        throwOnError: true,
        agentCliEnv: {},
      });
    });
  });

  it('rescans automatically when returning after opening an install link', async () => {
    const unavailable: AgentInfo = {
      id: 'kimi',
      name: 'Kimi CLI',
      bin: 'kimi',
      available: false,
      version: null,
      models: [],
      installUrl: 'https://github.com/MoonshotAI/kimi-cli',
    };
    const onRefreshAgents = vi.fn(async () => availableAgents);

    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { agents: [availableAgents[0]!, unavailable], onRefreshAgents },
    );

    fireEvent.click(screen.getByRole('tab', { name: /Local CLI.*1 installed/i }));
    fireEvent.click(screen.getByText('Available CLIs (1)'));
    fireEvent.click(screen.getByRole('link', { name: en['settings.agentInstall.install'] }));
    expect(onRefreshAgents).not.toHaveBeenCalled();

    document.dispatchEvent(new Event('visibilitychange'));

    await waitFor(() => {
      expect(onRefreshAgents).toHaveBeenCalledWith({
        throwOnError: true,
        agentCliEnv: {},
      });
    });
  });

  it('saves a provider-qualified model from the Harness catalog', async () => {
    const id = 'deepseek-harness';
    const { onPersist } = renderSettingsDialog({ mode: 'daemon', agentId: id }, {
      agents: [{ ...availableAgents[0]!, id, name: 'DeepSeek Harness', bin: 'dsh',
        modelsSource: 'live', supportsCustomModel: false,
        models: [{ id: 'default', label: 'Default' }, { id: 'gateway/one', label: 'One · Gateway' }] }],
    });
    fireEvent.click(screen.getByTestId(`settings-agent-configure-${id}`));
    expect(screen.getByRole('combobox', { name: en['settings.dshModelProfile'] })).toHaveTextContent('web');
    fireEvent.click(screen.getByRole('combobox', { name: en['settings.modelPicker'] }));
    fireEvent.click(screen.getByRole('option', { name: 'One · Gateway' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitForPersist(onPersist, expect.objectContaining({
      agentModels: { [id]: { model: 'gateway/one' } },
    }), {});
  });

  it('refreshes the Harness catalog with the newly saved profile', async () => {
    const id = 'deepseek-harness';
    const onRefreshAgents = vi.fn(async () => []);
    const { onPersist } = renderSettingsDialog({
      mode: 'daemon', agentId: id, agentModels: { [id]: { model: 'gateway/one', reasoning: 'high' } },
    }, {
      agents: [{ ...availableAgents[0]!, id, name: 'DeepSeek Harness', bin: 'dsh' }], onRefreshAgents,
    });
    fireEvent.click(screen.getByTestId(`settings-agent-configure-${id}`));
    fireEvent.click(screen.getByRole('combobox', { name: en['settings.dshModelProfile'] }));
    fireEvent.click(screen.getByRole('option', { name: 'desktop' }));
    expect(screen.queryByRole('combobox', { name: en['settings.modelPicker'] })).toBeNull();
    expect(onPersist).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const agentCliEnv = { [id]: { OD_DSH_MODEL_PROFILE: 'desktop' } };
    await waitForPersist(onPersist, expect.objectContaining({
      agentCliEnv, agentModels: { [id]: { model: 'default' } },
    }), {});
    await waitFor(() => expect(onRefreshAgents).toHaveBeenCalledWith({ throwOnError: true, agentCliEnv }));
  });

  it.each([
    ['qwen', 'Qwen Code', 'qwen-auth/openai/audit-model', 'QWEN_HOME', '~/.qwen-team', en['settings.cliConfigurationDirectory'], en['settings.cliSetupQwen']],
    ['opencode', 'OpenCode', 'local/audit-model#high', 'OPENCODE_CONFIG', 'provider-config.json', `${en['settings.cliConfigurationFile']} (OPENCODE_CONFIG)`, en['settings.cliSetupOpenCode']],
    ['copilot', 'GitHub Copilot CLI', 'local/audit-model', 'COPILOT_PROVIDERS_CONFIG', 'providers.json', `${en['settings.cliConfigurationFile']} (COPILOT_PROVIDERS_CONFIG)`, en['settings.cliSetupCopilot']],
  ] as const)('tests and saves the chosen %s model with the same CLI configuration', async (agentId, name, model, key, value, field, hint) => {
    const env = { [agentId]: { [key]: value } };
    const { onPersist } = renderSettingsDialog({ mode: 'daemon', agentId }, {
      agents: [{ ...availableAgents[0]!, id: agentId, name, bin: agentId,
        modelsSource: 'live', models: [{ id: 'default', label: 'Default' }, { id: model, label: 'Audit Model' }] }],
    });
    vi.mocked(fetch).mockImplementation(async (request) => new Response(JSON.stringify(
      String(request).endsWith('/api/test/connection')
        ? { ok: true, kind: 'success', sample: 'ok', model, latencyMs: 50 }
        : { enabled: true, memories: [], extraction: null, connectionModels: {} },
    )));
    fireEvent.click(screen.getByTestId(`settings-agent-configure-${agentId}`));
    expect(screen.getByText(hint)).toBeVisible();
    fireEvent.click(screen.getByRole('combobox', { name: en['settings.modelPicker'] }));
    fireEvent.click(screen.getByRole('option', { name: 'Audit Model' }));
    fireEvent.click(screen.getByText(en['settings.cliEnvTitle']));
    fireEvent.change(screen.getByLabelText(field), { target: { value } });
    fireEvent.click(screen.getByTestId(`settings-agent-test-${agentId}`));
    await waitFor(() => {
      const call = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/api/test/connection'));
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ agentId, model, agentCliEnv: env });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitForPersist(onPersist, expect.objectContaining({
      agentModels: { [agentId]: { model } }, agentCliEnv: env,
    }), {});
  });

  it('saves CLI env overrides only with the card Save button', async () => {
    const { onPersist } = renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { agents: availableAgents },
    );

    fireEvent.click(screen.getByTestId('settings-agent-configure-codex'));
    expect(screen.getByTestId('settings-cli-env')).not.toHaveAttribute('open');
    fireEvent.click(screen.getByText(en['settings.cliEnvTitle']));
    expect(
      screen.getByLabelText('Codex/OpenAI CLI API key (CODEX_API_KEY)'),
    ).toBeTruthy();
    expect(
      screen.getByLabelText('Codex/OpenAI CLI API key (OPENAI_API_KEY)'),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Codex home'), {
      target: { value: ' ~/.codex-team ' },
    });

    expect(onPersist).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitForPersist(
      onPersist,
      expect.objectContaining({
        mode: 'daemon',
        agentId: 'codex',
        agentCliEnv: {
          codex: { CODEX_HOME: '~/.codex-team' },
        },
      }),
      {},
    );
  });

  it('disables Local CLI mode when the daemon is offline', () => {
    renderSettingsDialog(
      { mode: 'api' },
      { agents: availableAgents, daemonLive: false },
    );

    const localCliTab = screen.getByRole('tab', { name: /Local CLI.*daemon offline/i }) as HTMLButtonElement;
    expect(localCliTab.disabled).toBe(true);
    expect(localCliTab.getAttribute('title')).toBe('Daemon is not running');
    expect(screen.getByRole('tab', { name: /API providers.*API provider/i }).getAttribute('aria-selected')).toBe('true');
  });

  it('renders a Local CLI connection test beside Configure even when collapsed', () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url === '/api/workspace/context') {
        return new Response(JSON.stringify({ context: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === '/api/memory') {
        return new Response(
          JSON.stringify({ enabled: true, memories: [], extraction: null }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { agents: availableAgents },
    );

    fireEvent.click(screen.getByRole('tab', { name: /Local CLI.*1 installed/i }));

    expect(screen.getByTestId('settings-agent-card-codex')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Test' })).toBeTruthy();
    expect(screen.getByTestId('settings-agent-test-codex').parentElement)
      .toBe(screen.getByTestId('settings-agent-configure-codex').parentElement);
  });

  it('discards CLI model, env and Memory drafts on Cancel and does not flush them on close', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.mocked(fetch);
    const { onPersist, unmount } = renderSettingsDialog({ mode: 'daemon', agentId: 'codex' }, {
      agents: [{ ...availableAgents[0]!, models: [{ id: 'default', label: 'Default' }, { id: 'custom-mini', label: 'Mini' }] }],
    });
    fireEvent.click(screen.getByTestId('settings-agent-configure-codex'));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByRole('combobox', { name: en['settings.modelPicker'] }));
    fireEvent.click(screen.getByRole('option', { name: 'Mini' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Memory model' }));
    fireEvent.click(screen.getByRole('option', { name: 'Mini' }));
    fireEvent.click(screen.getByText(en['settings.cliEnvTitle']));
    fireEvent.change(screen.getByLabelText('Codex home'), { target: { value: '~/.draft-only' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(onPersist).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/memory/config')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByTestId('settings-agent-configure-codex'));
    expect(screen.getByRole('combobox', { name: en['settings.modelPicker'] })).toHaveTextContent('CLI default');
    expect(screen.getByLabelText('Codex home')).toHaveValue('');
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole('combobox', { name: 'Memory model' })).toHaveTextContent(en['settings.memoryModelInlineSameAsChat']);
    fireEvent.change(screen.getByLabelText('Codex home'), { target: { value: '~/.not-flushed' } });
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(onPersist).not.toHaveBeenCalled();
  });

  it.each(['claude', 'opencode'])('saves model, Memory and advanced fields for installed %s without replacing another CLI', async (id) => {
    const agent: AgentInfo = { ...availableAgents[0]!, id, name: id, available: true,
      models: [{ id: 'default', label: 'Default' }, { id: 'small', label: 'Small' }] };
    const { onPersist } = renderSettingsDialog({ mode: 'daemon', agentId: 'codex',
      agentModels: { codex: { model: 'kept' } }, agentCliEnv: { codex: { CODEX_HOME: '~/.kept' } },
      executionSelection: { kind: 'cli', agentId: 'codex', model: 'kept' },
    }, { agents: [availableAgents[0]!, agent] });
    fireEvent.click(screen.getByTestId(`settings-agent-configure-${id}`));
    const memory = screen.getByRole('combobox', { name: 'Memory model' });
    await waitFor(() => expect(memory).not.toBeDisabled());
    fireEvent.click(memory);
    fireEvent.click(screen.getByRole('option', { name: 'Small' }));
    fireEvent.click(screen.getByRole('tab', { name: /API providers/i }));
    fireEvent.click(screen.getByRole('tab', { name: /Local CLI/i }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Memory model' })).not.toBeDisabled());
    expect(screen.getByRole('combobox', { name: 'Memory model' })).toHaveTextContent('Small');
    fireEvent.click(screen.getByRole('combobox', { name: en['settings.modelPicker'] }));
    fireEvent.click(screen.getByRole('option', { name: 'Small' }));
    expect(screen.getByTestId('settings-cli-env')).not.toHaveAttribute('open');
    fireEvent.click(screen.getByText(en['settings.cliEnvTitle']));
    fireEvent.change(screen.getByLabelText('Executable path'), { target: { value: `/tools/${id}` } });
    expect(onPersist).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/memory/config', expect.objectContaining({
      method: 'PATCH', body: JSON.stringify({ connectionModel: { kind: 'cli', id, model: 'small' } }),
    })));
    expect(onPersist).toHaveBeenCalledWith(expect.objectContaining({
      agentId: 'codex', executionSelection: { kind: 'cli', agentId: 'codex', model: 'kept' },
      agentModels: { codex: { model: 'kept' }, [id]: expect.objectContaining({ model: 'small' }) },
      agentCliEnv: { codex: { CODEX_HOME: '~/.kept' }, [id]: { [`${id.toUpperCase()}_BIN`]: `/tools/${id}` } },
    }), {});
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
  });

  it('keeps a failed CLI save editable for retry and omits unsupported Memory settings', async () => {
    const { onPersist } = renderSettingsDialog({ mode: 'daemon', agentId: 'codex' }, {
      agents: [{ ...availableAgents[0]!, id: 'qoder', name: 'Qoder CLI', available: true }],
    });
    onPersist.mockRejectedValueOnce(new Error('Save unavailable'));
    fireEvent.click(screen.getByTestId('settings-agent-configure-qoder'));
    expect(screen.queryByRole('combobox', { name: 'Memory model' })).toBeNull();
    fireEvent.click(screen.getByText(en['settings.cliEnvTitle']));
    fireEvent.change(screen.getByLabelText('Executable path'), { target: { value: '/tools/qodercli' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Save unavailable');
    expect(screen.getByLabelText('Executable path')).toHaveValue('/tools/qodercli');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
    expect(onPersist).toHaveBeenLastCalledWith(expect.objectContaining({ agentCliEnv: { qoder: { QODER_BIN: '/tools/qodercli' } } }), {});
  });

  it('keeps CLI retry inside the failure card and reruns the same agent', async () => {
    const fetchMock = vi.mocked(fetch);
    const fallback = fetchMock.getMockImplementation()!;
    const pending = deferred<Response>();
    let attempts = 0;
    fetchMock.mockImplementation((...args) => {
      if (args[0] !== '/api/test/connection') return fallback(...args);
      attempts += 1;
      return attempts === 1
        ? Promise.resolve(new Response(JSON.stringify({ ok: false, kind: 'auth_failed', latencyMs: 1, model: 'default' })))
        : pending.promise;
    });
    renderSettingsDialog({ mode: 'daemon', agentId: 'qoder' }, {
      agents: [{ ...availableAgents[0]!, id: 'qoder', name: 'Qoder CLI' }],
    });
    fireEvent.click(screen.getByTestId('settings-agent-test-qoder'));
    const retry = await screen.findByRole('button', { name: en['settings.testRetry'] });
    const failureCard = screen.getByRole('alert');
    expect(failureCard).toContainElement(retry);
    expect(failureCard).toHaveTextContent(en['settings.testAuthFailed']);
    fireEvent.click(retry);
    expect(attempts).toBe(2);
    expect(screen.queryByRole('button', { name: en['settings.testRetry'] })).toBeNull();
    expect(screen.getByTestId('settings-agent-test-qoder')).toBeDisabled();
    expect(fetchMock).toHaveBeenLastCalledWith('/api/test/connection', expect.objectContaining({
      body: JSON.stringify({ mode: 'agent', agentId: 'qoder', agentCliEnv: {} }),
    }));
    await act(async () => {
      pending.resolve(new Response(JSON.stringify({ ok: true, latencyMs: 1, model: 'default' })));
    });
    expect(screen.getByTestId('settings-agent-test-qoder')).not.toBeDisabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('tests the clicked CLI using its saved configuration, or its own open draft', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ ok: true, latencyMs: 1, model: 'model' })));
    const { onPersist } = renderSettingsDialog({ mode: 'daemon', agentId: 'codex',
      agentModels: { qoder: { model: 'qoder-saved' } },
    }, { agents: [availableAgents[0]!, { ...availableAgents[0]!, id: 'qoder', name: 'Qoder CLI' }] });
    fireEvent.click(screen.getByTestId('settings-agent-test-qoder'));
    await waitFor(() => expect(screen.getByTestId('settings-agent-test-qoder')).not.toBeDisabled());
    expect(fetchMock).toHaveBeenCalledWith('/api/test/connection', expect.objectContaining({
      body: JSON.stringify({ mode: 'agent', agentId: 'qoder', model: 'qoder-saved', agentCliEnv: {} }),
    }));
    fireEvent.click(screen.getByTestId('settings-agent-configure-qoder'));
    fireEvent.change(screen.getByLabelText(en['settings.modelCustomLabel']), { target: { value: 'qoder-draft' } });
    fireEvent.click(screen.getByTestId('settings-agent-test-qoder'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/test/connection', expect.objectContaining({
      body: JSON.stringify({ mode: 'agent', agentId: 'qoder', model: 'qoder-draft', agentCliEnv: {} }),
    })));
    expect(onPersist).not.toHaveBeenCalled();
  });

});

describe('SettingsDialog media providers interactions', () => {
  afterEach(() => {
    cleanup();
  });

  it('sorts configured providers ahead of unconfigured ones and shows configured badges', () => {
    renderSettingsDialog(
      {
        mode: 'daemon',
        agentId: 'codex',
        mediaProviders: {
          openai: { apiKey: 'sk-media', baseUrl: 'https://custom.openai.example/v1' },
          minimax: { apiKey: 'mini-key', baseUrl: 'https://api.minimaxi.chat/v1' },
        },
      },
      { initialSection: 'media' },
    );

    // #5517 layout: providers render as selector pills (configured first),
    // each carrying a status dot; the pill title encodes label + state.
    const pills = Array.from(
      document.querySelectorAll('.media-provider-tabs .protocol-chip'),
    );
    const titles = pills.map((pill) => pill.getAttribute('title'));
    expect(titles.slice(0, 2)).toEqual(['MiniMax · Configured', 'OpenAI · Configured']);
    expect(pills[0]?.querySelector('.media-provider-chip-status.is-connected')).toBeTruthy();
    expect(pills[1]?.querySelector('.media-provider-chip-status.is-connected')).toBeTruthy();
    expect(pills[2]?.querySelector('.media-provider-chip-status.is-connected')).toBeFalsy();
  });

  it('renders non-integrated providers in the coming-soon section without input fields', () => {
    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { initialSection: 'media' },
    );

    // Non-integrated providers (e.g. Fal.ai, Black Forest Labs) are shown in
    // a separate "Coming soon" disclosure without editable inputs.
    expect(screen.queryByLabelText('Black Forest Labs API key')).toBeNull();
    expect(screen.queryByLabelText('Black Forest Labs Base URL')).toBeNull();
    expect(document.querySelector('.media-provider-coming-soon')).toBeTruthy();
    expect(screen.getByText('ComfyUI')).toBeTruthy();
  });

  it('renders ElevenLabs as an integrated media provider with enabled inputs', () => {
    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { initialSection: 'media' },
    );

    // #5517 layout: one detail card at a time — select the provider pill
    // before asserting on its fields.
    fireEvent.click(screen.getByRole('tab', { name: /ElevenLabs/ }));

    const apiKeyInput = screen.getByLabelText('ElevenLabs API key') as HTMLInputElement;
    const baseUrlInput = screen.getByLabelText('ElevenLabs Base URL') as HTMLInputElement;
    expect(apiKeyInput.disabled).toBe(false);
    expect(baseUrlInput.disabled).toBe(false);
  });

  it('clears an existing provider config and removes it from the persisted payload', async () => {
    const { onPersist } = renderSettingsDialog(
      {
        mode: 'daemon',
        agentId: 'codex',
        mediaProviders: {
          openai: { apiKey: 'sk-media', baseUrl: 'https://custom.openai.example/v1' },
        },
      },
      { initialSection: 'media' },
    );

    // Issue #737 added a window.confirm guard on the Clear button so a
    // stray click cannot wipe a saved API key. Auto-accept the prompt
    // here so the test still exercises the cleared-payload path.
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);

    const clearButtons = screen.getAllByRole('button', { name: 'Clear configuration' });
    fireEvent.click(clearButtons[0]!);

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText('OpenAI API key') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('OpenAI Base URL') as HTMLInputElement).value).toBe('');

    await waitForPersist(
      onPersist,
      expect.objectContaining({
        mediaProviders: {},
      }),
      { forceMediaProviderSync: true },
    );

    confirmSpy.mockRestore();
  });

  it('cancels Clear when the confirmation is dismissed (issue #737)', () => {
    const { onPersist } = renderSettingsDialog(
      {
        mode: 'daemon',
        agentId: 'codex',
        mediaProviders: {
          openai: { apiKey: 'sk-media', baseUrl: 'https://custom.openai.example/v1' },
        },
      },
      { initialSection: 'media' },
    );

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const clearButtons = screen.getAllByRole('button', { name: 'Clear configuration' });
    fireEvent.click(clearButtons[0]!);

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    // Saved key + base URL must stay intact when the user dismisses
    // the confirmation; without this guard a fat-fingered click on
    // Clear would silently wipe the key. Autosave should never fire
    // because nothing changed.
    expect((screen.getByLabelText('OpenAI API key') as HTMLInputElement).value).toBe('sk-media');
    expect((screen.getByLabelText('OpenAI Base URL') as HTMLInputElement).value).toBe(
      'https://custom.openai.example/v1',
    );
    expect(onPersist).not.toHaveBeenCalled();

    confirmSpy.mockRestore();
  });

  it('supports persisting provider API key and base URL edits', async () => {
    const { onPersist } = renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { initialSection: 'media' },
    );

    // #5517 layout: one detail card at a time — select the provider pill
    // before editing its fields.
    fireEvent.click(screen.getByRole('tab', { name: /FishAudio/ }));

    fireEvent.change(screen.getByLabelText('FishAudio API key'), {
      target: { value: 'fish-key' },
    });
    fireEvent.change(screen.getByLabelText('FishAudio Base URL'), {
      target: { value: 'https://fish.example.com' },
    });

    await waitForPersist(
      onPersist,
      expect.objectContaining({
        mediaProviders: expect.objectContaining({
          fishaudio: {
            apiKey: 'fish-key',
            baseUrl: 'https://fish.example.com',
            model: '',
          },
        }),
      }),
      { forceMediaProviderSync: true },
    );
  });

  it('re-masks a replacement media provider API key until reveal is used again', () => {
    renderSettingsDialog(
      {
        mode: 'daemon',
        agentId: 'codex',
        mediaProviders: {
          openai: { apiKey: 'sk-media', baseUrl: 'https://api.openai.com/v1' },
        },
      },
      { initialSection: 'media' },
    );

    const apiKeyInput = screen.getByLabelText('OpenAI API key') as HTMLInputElement;
    expect(apiKeyInput.type).toBe('password');

    fireEvent.click(screen.getByRole('button', { name: 'OpenAI Show key' }));
    expect(apiKeyInput.type).toBe('text');

    // Issue #737 added a window.confirm guard on Clear; jsdom's
    // unimplemented confirm() returns undefined, which would cancel
    // the clear and leave this test asserting the wrong reveal state.
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear configuration' })[0]!);
    expect(apiKeyInput.type).toBe('password');

    fireEvent.change(apiKeyInput, { target: { value: 'sk-replacement' } });
    expect(apiKeyInput.type).toBe('password');

    fireEvent.click(screen.getByRole('button', { name: 'OpenAI Show key' }));
    expect(apiKeyInput.type).toBe('text');

    confirmSpy.mockRestore();
  });

  it('supports providers with a custom model override field', async () => {
    const { onPersist } = renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { initialSection: 'media' },
    );

    // #5517 layout: one detail card at a time — select the provider pill
    // before editing its fields. The model override renders as a labeled
    // "Model" field in the detail card.
    fireEvent.click(screen.getByRole('tab', { name: /Nano Banana/ }));

    fireEvent.change(screen.getByLabelText('Nano Banana API key'), {
      target: { value: 'banana-key' },
    });
    fireEvent.change(screen.getByLabelText('Nano Banana Base URL'), {
      target: { value: 'https://gateway.example.com' },
    });
    fireEvent.change(screen.getByLabelText('Nano Banana Model'), {
      target: { value: 'gemini-3.1-flash-image-preview' },
    });

    await waitForPersist(
      onPersist,
      expect.objectContaining({
        mediaProviders: expect.objectContaining({
          nanobanana: {
            apiKey: 'banana-key',
            baseUrl: 'https://gateway.example.com',
            model: 'gemini-3.1-flash-image-preview',
          },
        }),
      }),
      { forceMediaProviderSync: true },
    );
  });

  it('catches unmount flush failures for pending media-provider autosaves', async () => {
    const rejection = new Error('daemon unavailable');
    const handleUnhandledRejection = vi.fn((event: PromiseRejectionEvent) => {
      event.preventDefault();
    });
    window.addEventListener('unhandledrejection', handleUnhandledRejection);

    try {
      const { onPersist, unmount } = renderSettingsDialog(
        { mode: 'daemon', agentId: 'codex' },
        { initialSection: 'media' },
      );
      onPersist.mockRejectedValueOnce(rejection);

      // #5517 layout: select the OpenAI pill first — nothing is configured
      // here, so the default detail card is the first alphabetical provider.
      fireEvent.click(screen.getByRole('tab', { name: /OpenAI/ }));
      fireEvent.change(screen.getByLabelText('OpenAI API key'), {
        target: { value: 'sk-unmount-media' },
      });

      await waitFor(() => {
        expect(screen.getByText('Saving…')).toBeTruthy();
      });
      unmount();
      await Promise.resolve();
      await Promise.resolve();

      expect(onPersist).toHaveBeenCalledWith(
        expect.objectContaining({
          mediaProviders: expect.objectContaining({
            openai: expect.objectContaining({ apiKey: 'sk-unmount-media' }),
          }),
        }),
        expect.objectContaining({ forceMediaProviderSync: true }),
      );
      expect(handleUnhandledRejection).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    }
  });

  it('closes media settings via the close button while ignoring the backdrop', () => {
    const first = renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { initialSection: 'media' },
    );

    // #5517 layout: select the OpenAI pill before editing its detail card.
    fireEvent.click(screen.getByRole('tab', { name: /OpenAI/ }));
    fireEvent.change(screen.getByLabelText('OpenAI API key'), {
      target: { value: 'sk-unsaved-media' },
    });
    fireEvent.click(first.container.querySelector('.settings-close') as HTMLElement);
    expect(first.onClose).toHaveBeenCalledTimes(1);

    cleanup();

    const second = renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { initialSection: 'media' },
    );
    fireEvent.click(screen.getByRole('tab', { name: /OpenAI/ }));
    fireEvent.change(screen.getByLabelText('OpenAI API key'), {
      target: { value: 'sk-unsaved-media-2' },
    });
    fireEvent.click(document.querySelector('.modal-backdrop') as HTMLElement);
    expect(second.onClose).not.toHaveBeenCalled();
    fireEvent.click(second.container.querySelector('.settings-close') as HTMLElement);
    expect(second.onClose).toHaveBeenCalledTimes(1);
  });
});

describe('SettingsDialog connectors interactions', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders a saved Composio key state with masked tail and replacement guidance', () => {
    renderSettingsDialog(
      {
        mode: 'daemon',
        agentId: 'codex',
        composio: {
          apiKey: '',
          apiKeyConfigured: true,
          apiKeyTail: 'uQEg',
        },
      },
      { initialSection: 'composio' },
    );

    expect(screen.getAllByRole('heading', { name: 'Connectors' }).length).toBeGreaterThan(0);
    expect(screen.getByText('Saved · ••••uQEg')).toBeTruthy();
    expect((screen.getByPlaceholderText('Enter a new key to replace the saved key') as HTMLInputElement).value).toBe('');
    expect(screen.getByText(/your key is saved in the local daemon/i)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Clear' }) as HTMLButtonElement).disabled).toBe(false);

    const getApiKeyLink = screen.getByRole('link', { name: /Get API Key/i }) as HTMLAnchorElement;
    expect(getApiKeyLink.href).toBe('https://app.composio.dev/');
  });

  it('supports replacing a saved Composio key and saving the pending edit', async () => {
    const { onPersistComposioKey } = renderSettingsDialog(
      {
        mode: 'daemon',
        agentId: 'codex',
        composio: {
          apiKey: '',
          apiKeyConfigured: true,
          apiKeyTail: 'uQEg',
        },
      },
      { initialSection: 'composio' },
    );

    fireEvent.change(screen.getByPlaceholderText('Enter a new key to replace the saved key'), {
      target: { value: 'cmp_replacement_secret' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await waitFor(() => {
      expect(onPersistComposioKey).toHaveBeenCalledWith({
        apiKey: 'cmp_replacement_secret',
        apiKeyConfigured: true,
        apiKeyTail: 'uQEg',
      });
    });
  });

  it('clears a saved Composio key from the payload', async () => {
    const { onPersistComposioKey } = renderSettingsDialog(
      {
        mode: 'daemon',
        agentId: 'codex',
        composio: {
          apiKey: '',
          apiKeyConfigured: true,
          apiKeyTail: 'uQEg',
        },
      },
      { initialSection: 'composio' },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    await waitFor(() => {
      expect((screen.getByRole('button', { name: /hold on|disconnect/i }) as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(screen.getByRole('button', { name: /hold on|disconnect/i }));

    await waitFor(() => {
      expect(onPersistComposioKey).toHaveBeenCalledWith({
        apiKey: '',
        apiKeyConfigured: false,
        apiKeyTail: '',
      });
    });
    expect(screen.getByText(/keys are stored locally and never shared/i)).toBeTruthy();
  });

  it('closes Composio settings via the close button while ignoring the backdrop', () => {
    const first = renderSettingsDialog(
      {
        mode: 'daemon',
        agentId: 'codex',
        composio: {
          apiKey: '',
          apiKeyConfigured: true,
          apiKeyTail: 'uQEg',
        },
      },
      { initialSection: 'composio' },
    );

    fireEvent.change(screen.getByPlaceholderText('Enter a new key to replace the saved key'), {
      target: { value: 'cmp_unsaved_secret' },
    });
    fireEvent.click(first.container.querySelector('.settings-close') as HTMLElement);
    expect(first.onClose).toHaveBeenCalledTimes(1);

    cleanup();

    const second = renderSettingsDialog(
      {
        mode: 'daemon',
        agentId: 'codex',
        composio: {
          apiKey: '',
          apiKeyConfigured: true,
          apiKeyTail: 'uQEg',
        },
      },
      { initialSection: 'composio' },
    );
    fireEvent.change(screen.getByPlaceholderText('Enter a new key to replace the saved key'), {
      target: { value: 'cmp_unsaved_secret_2' },
    });
    fireEvent.click(document.querySelector('.modal-backdrop') as HTMLElement);
    expect(second.onClose).not.toHaveBeenCalled();
    fireEvent.click(second.container.querySelector('.settings-close') as HTMLElement);
    expect(second.onClose).toHaveBeenCalledTimes(1);
  });
});

describe('SettingsDialog MCP server interactions', () => {
  const installInfo = {
    command: '/Applications/Hi Design.app/Contents/Resources/open-design/bin/node',
    args: [
      '/Applications/Hi Design.app/Contents/Resources/app/node_modules/@open-design/daemon/dist/cli.js',
      'mcp',
      '--daemon-url',
      'http://127.0.0.1:51706',
    ],
    daemonUrl: 'http://127.0.0.1:51706',
    platform: 'darwin',
    cliExists: true,
    nodeExists: true,
    buildHint: null,
  };

  let fetchMock: ReturnType<typeof vi.fn>;
  let writeTextMock: ReturnType<typeof vi.fn>;
  let originalClipboard: PropertyDescriptor | undefined;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => installInfo,
    });
    vi.stubGlobal('fetch', fetchMock);

    originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: writeTextMock,
      },
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    if (originalClipboard) {
      Object.defineProperty(navigator, 'clipboard', originalClipboard);
    } else {
      delete (navigator as { clipboard?: Clipboard }).clipboard;
    }
    vi.clearAllMocks();
  });

  it('renders the default Claude Code install snippet after fetching daemon install info', async () => {
    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { initialSection: 'integrations' },
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/mcp/install-info');
    });
    expect(screen.getByRole('heading', { name: /Connect HiDesign to your coding agent/i })).toBeTruthy();
    expect(screen.queryByText(/Run this command in your terminal/i)).toBeNull();
    await waitFor(() => {
      expect(screen.getByText(/claude mcp add-json --scope user open-design/i)).toBeTruthy();
    });
    expect(screen.getByText(/Keep HiDesign running\. Restart your coding agent after setup\./i)).toBeTruthy();
    expect(screen.getByText(/What your agent can do/i)).toBeTruthy();
  });

  it('switches client instructions and snippet content when a different MCP client is selected', async () => {
    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { initialSection: 'integrations' },
    );

    await waitFor(() => {
      expect(screen.getByText(/claude mcp add-json --scope user open-design/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /Claude Code/i }));
    fireEvent.click(screen.getByRole('option', { name: /Codex/i }));

    await waitFor(() => {
      expect(screen.getByText(/Append this table to ~\/\.codex\/config\.toml/i)).toBeTruthy();
    });
    expect(screen.getByText(/\[mcp_servers\.open-design\]/i)).toBeTruthy();

    // Scope to the picker trigger ("Codex" + the TOML method chip) so
    // we don't collide with the new one-click "Install in Codex" /
    // "Remove from Codex" button on the same panel.
    fireEvent.click(screen.getByRole('button', { name: /Codex.*TOML/i }));
    fireEvent.click(screen.getByRole('option', { name: /Cursor/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Install in Cursor/i })).toBeTruthy();
    });
    expect(screen.getByText(/merge this JSON into ~\/\.cursor\/mcp\.json/i)).toBeTruthy();
    expect(screen.getByText(/"mcpServers"/i)).toBeTruthy();
  });

  it('copies the currently selected MCP snippet to the clipboard', async () => {
    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { initialSection: 'integrations' },
    );

    await waitFor(() => {
      expect(screen.getByText(/claude mcp add-json --scope user open-design/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Copy setup command' }));

    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(
        expect.stringContaining("claude mcp add-json --scope user open-design"),
      );
    });
    expect(screen.getByText('Copied')).toBeTruthy();
  });

  it('shows a daemon error state when install paths cannot be resolved', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network down'));

    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { initialSection: 'integrations' },
    );

    await waitFor(() => {
      const errorCard = document.querySelector('.empty-card');
      expect(errorCard?.textContent).toContain('reach the local daemon to resolve install paths');
    });
    expect(screen.getByText(/# resolving paths failed, see the error above/i)).toBeTruthy();
  });
});

describe('SettingsDialog language interactions', () => {
  afterEach(() => {
    cleanup();
    window.localStorage.removeItem('open-design:locale');
    document.documentElement.removeAttribute('lang');
    document.documentElement.removeAttribute('dir');
  });

  // #5517 replaced the 4×N locale tile grid with one compact select. The
  // capability is unchanged — every locale is still offered — so these specs
  // now drive the <select> instead of clicking radio tiles.
  it('offers every locale in the language select and shows the current one', async () => {
    renderLanguageSettingsDialog('en');

    const select = (await screen.findByLabelText('Language')) as HTMLSelectElement;
    expect(select.tagName).toBe('SELECT');
    expect(within(select).getAllByRole('option')).toHaveLength(LOCALES.length);
    expect(select.value).toBe('en');
    expect(within(select).getByRole('option', { name: /简体中文/i })).toBeTruthy();
  });

  it('switches locale immediately and updates localStorage', async () => {
    renderLanguageSettingsDialog('en');

    const select = screen.getByLabelText('Language') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'zh-CN' } });

    expect((screen.getByLabelText('界面语言') as HTMLSelectElement).value).toBe('zh-CN');
    expect(window.localStorage.getItem('open-design:locale')).toBe('zh-CN');
    expect(document.documentElement.getAttribute('lang')).toBe('zh-CN');
    expect(document.documentElement.getAttribute('dir')).toBe('ltr');
  });

  it('sets rtl direction for rtl locales', async () => {
    renderLanguageSettingsDialog('en');

    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'fa' } });

    expect(window.localStorage.getItem('open-design:locale')).toBe('fa');
    expect(document.documentElement.getAttribute('lang')).toBe('fa');
    expect(document.documentElement.getAttribute('dir')).toBe('rtl');
  });

  it('does not route language changes through autosave and closing does not revert an applied locale', async () => {
    const { onPersist, onClose } = renderLanguageSettingsDialog('en');

    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'de' } });

    expect(window.localStorage.getItem('open-design:locale')).toBe('de');
    expect(document.documentElement.getAttribute('lang')).toBe('de');

    fireEvent.click(screen.getByTitle(/close|schließen/i));
    expect(onPersist).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem('open-design:locale')).toBe('de');
    expect(document.documentElement.getAttribute('lang')).toBe('de');
    expect(document.documentElement.getAttribute('dir')).toBe('ltr');
  });
});

describe('SettingsDialog notifications interactions', () => {
  afterEach(() => {
    cleanup();
  });

  it('resolves retired pet settings to General without removing notifications', () => {
    renderSettingsDialog(
      { pet: { ...DEFAULT_CONFIG.pet!, adopted: true, enabled: true } },
      { initialSection: 'pet' },
    );

    expect(screen.queryByRole('heading', { name: 'Pets' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Custom' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Completion sound' })).toBeTruthy();
    expect(screen.getByRole('group', { name: en['settings.notifyDesktop'] })).toBeTruthy();
  });

  it('renders notifications active by default and keeps the sound choices available', () => {
    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { initialSection: 'notifications' },
    );

    expect(screen.getByRole('group', { name: 'Completion sound' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'active' })[0]?.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByRole('button', { name: 'active' })[1]?.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByRole('button', { name: 'inactive' })[0]?.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getAllByRole('button', { name: 'inactive' })[1]?.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('group', { name: 'Success sound' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Failure sound' })).toBeTruthy();
  });

  it('updates completion success and failure sounds and autosaves the edited notification config', async () => {
    const { onPersist } = renderSettingsDialog(
      {
        mode: 'daemon',
        agentId: 'codex',
        notifications: {
          soundEnabled: true,
          successSoundId: 'chime',
          failureSoundId: 'two-tone-down',
          desktopEnabled: false,
        },
      },
      { initialSection: 'notifications' },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Pluck' }));
    fireEvent.click(screen.getByRole('button', { name: 'Thud' }));

    expect(playSoundMock).toHaveBeenNthCalledWith(1, 'pluck');
    expect(playSoundMock).toHaveBeenNthCalledWith(2, 'thud');

    await waitForPersist(
      onPersist,
      expect.objectContaining({
        notifications: {
          soundEnabled: true,
          successSoundId: 'pluck',
          failureSoundId: 'thud',
          desktopEnabled: false,
        },
      }),
      {},
    );
  });

  it('enables desktop notifications after permission is granted and sends a test notification', async () => {
    notificationPermissionMock.mockReturnValueOnce('default').mockReturnValue('granted');
    requestNotificationPermissionMock.mockResolvedValue('granted');
    showCompletionNotificationMock.mockResolvedValue('shown');

    renderSettingsDialog(
      {
        mode: 'daemon',
        agentId: 'codex',
        notifications: {
          soundEnabled: true,
          successSoundId: 'ding',
          failureSoundId: 'buzz',
          desktopEnabled: false,
        },
      },
      { initialSection: 'notifications' },
    );

    // Row 0 is Completion sound, row 1 is Desktop notifications — each a
    // 使用中/未使用 pill pair; "active" (使用中) at index 1 is desktop's on-toggle.
    const desktopToggle = screen.getAllByRole('button', { name: 'active' })[1] as HTMLButtonElement;
    fireEvent.click(desktopToggle);

    await waitFor(() => {
      expect(requestNotificationPermissionMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.getAllByRole('button', { name: 'active' })[1]?.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Send test' }));
    await waitFor(() => {
      expect(showCompletionNotificationMock).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'succeeded' }),
      );
    });
    expect(screen.getByText(/Test notification sent/i)).toBeTruthy();
  });

  it('shows a blocked hint and keeps desktop notifications disabled when permission is denied', async () => {
    notificationPermissionMock.mockReturnValueOnce('default').mockReturnValue('denied');
    requestNotificationPermissionMock.mockResolvedValue('denied');

    renderSettingsDialog(
      {
        mode: 'daemon',
        agentId: 'codex',
        notifications: {
          soundEnabled: true,
          successSoundId: 'ding',
          failureSoundId: 'buzz',
          desktopEnabled: false,
        },
      },
      { initialSection: 'notifications' },
    );

    const desktopToggle = screen.getAllByRole('button', { name: 'active' })[1] as HTMLButtonElement;
    fireEvent.click(desktopToggle);

    await waitFor(() => {
      expect(requestNotificationPermissionMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText(/Notifications blocked by the browser/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send test' })).toBeNull();
  });

  it('closes notification settings via the close button while ignoring the backdrop', () => {
    const first = renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { initialSection: 'notifications' },
    );

    fireEvent.click(screen.getAllByRole('button', { name: 'active' })[0] as HTMLButtonElement);
    fireEvent.click(first.container.querySelector('.settings-close') as HTMLElement);
    expect(first.onClose).toHaveBeenCalledTimes(1);

    cleanup();

    const second = renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { initialSection: 'notifications' },
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'active' })[0] as HTMLButtonElement);
    fireEvent.click(document.querySelector('.modal-backdrop') as HTMLElement);
    expect(second.onClose).not.toHaveBeenCalled();
    fireEvent.click(second.container.querySelector('.settings-close') as HTMLElement);
    expect(second.onClose).toHaveBeenCalledTimes(1);
  });
});

// Was 'SettingsDialog appearance interactions'. The eight theme/accent cases
// this block opened with are retired: the product removed theme selection
// outright ("主题设置不要了，因为 workspace 功能不支持暗色主题，要干掉"), which
// also formally overturns the NON-ALIGNMENT #9 note that had argued for keeping
// the segmented control as the last "follow system" entry point. The document
// theme/accent teardown went with them — nothing here writes those any more.
// What survives is the AMR draft-reconciliation coverage that merely happened
// to live in this block.
describe('SettingsDialog draft reconciliation', () => {
  afterEach(() => {
    cleanup();
  });

  it('reconciles the open settings draft when the parent agent CLI env changes', async () => {
    const view = renderSettingsDialog(
      {
        mode: 'daemon',
        agentId: 'amr',
        // Seeded on so the one click below is a real state change: the
        // completion-sound pills are no-ops when clicked in their current state.
        notifications: {
          soundEnabled: true,
          successSoundId: 'chime',
          failureSoundId: 'two-tone-down',
          desktopEnabled: false,
        },
        agentModels: {
          amr: {
            model: 'prod-only-model',
            reasoning: 'default',
          },
        },
        agentCliEnv: {
          codex: { CODEX_BIN: '/tmp/codex-dev' },
          amr: {
            OPEN_DESIGN_AMR_PROFILE: 'prod',
            AMR_API_BASE_URL: 'https://draft.example.test',
          },
        },
      },
      { initialSection: 'notifications', agents: [amrAgent, ...availableAgents] },
    );

    view.rerender(
      <SettingsDialog
        initial={{
          ...baseConfig,
          mode: 'daemon',
          agentId: 'amr',
          notifications: {
            soundEnabled: true,
            successSoundId: 'chime',
            failureSoundId: 'two-tone-down',
            desktopEnabled: false,
          },
          agentCliEnv: {
            amr: {
              OPEN_DESIGN_AMR_PROFILE: 'local',
              AMR_API_BASE_URL: 'https://daemon.example.test',
            },
          },
        }}
        agents={[amrAgent, ...availableAgents]}
        daemonLive={true}
        appVersionInfo={null}
        initialSection="notifications"
        onPersist={view.onPersist}
        onPersistComposioKey={view.onPersistComposioKey}
        onClose={view.onClose}
        onRefreshAgents={view.onRefreshAgents}
      />,
    );

    // Any committed edit will do — this test is about what the draft carries
    // when it autosaves, not about which control fired it. It used to ride the
    // Appearance theme control; with theme selection removed, the notifications
    // completion-sound toggle is the equivalent one-click persisted edit.
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Completion sound' })).getByRole('button', {
        name: 'inactive',
      }),
    );

    await waitForPersist(
      view.onPersist,
      expect.objectContaining({
        notifications: expect.objectContaining({ soundEnabled: false }),
        agentModels: {},
        agentCliEnv: {
          codex: { CODEX_BIN: '/tmp/codex-dev' },
          amr: {
            OPEN_DESIGN_AMR_PROFILE: 'local',
            AMR_API_BASE_URL: 'https://draft.example.test',
          },
        },
      }),
      {},
    );
  });

  it('clears a stale AMR draft model when the external profile changes and the draft still matches the previous config', () => {
    expect(
      reconcileAmrModelChoice(
        {
          amr: {
            model: 'prod-only-model',
            reasoning: 'default',
          },
        },
        {
          ...baseConfig,
          agentModels: {
            amr: {
              model: 'prod-only-model',
              reasoning: 'default',
            },
          },
          agentCliEnv: {
            amr: {
              OPEN_DESIGN_AMR_PROFILE: 'prod',
            },
          },
        },
        {
          ...baseConfig,
          agentModels: {},
          agentCliEnv: {
            amr: {
              OPEN_DESIGN_AMR_PROFILE: 'local',
            },
          },
        },
      ),
    ).toEqual({});
  });

  it('preserves unrelated draft env entries when reconciling the AMR profile', () => {
    expect(
      reconcileAmrProfileEnv(
        {
          codex: { CODEX_BIN: '/tmp/codex-dev' },
          amr: {
            OPEN_DESIGN_AMR_PROFILE: 'prod',
            AMR_API_BASE_URL: 'https://draft.example.test',
          },
        },
        {
          amr: {
            OPEN_DESIGN_AMR_PROFILE: 'local',
            AMR_API_BASE_URL: 'https://daemon.example.test',
          },
        },
      ),
    ).toEqual({
      codex: { CODEX_BIN: '/tmp/codex-dev' },
      amr: {
        OPEN_DESIGN_AMR_PROFILE: 'local',
        AMR_API_BASE_URL: 'https://draft.example.test',
      },
    });
  });
});

describe('IntegrationsView skills tab', () => {
  beforeEach(() => {
    // SkillsSection deliberately waits for an authoritative Workspace answer
    // before reading a catalog. These filter tests exercise the legal
    // signed-out/headerless path, so terminate that boundary explicitly rather
    // than letting jsdom's relative fetch fail into `unavailable` (which must
    // remain fail-closed).
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/workspace/directory')) {
        return workspaceDirectoryResponse(null);
      }
      throw new Error(`Unexpected IntegrationsView request: ${url}`);
    }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('lists functional skills and filters them by mode + search', async () => {
    renderIntegrationsView(
      { mode: 'daemon', agentId: 'codex' },
      { initialTab: 'skills' },
    );

    await waitFor(() => {
      expect(screen.getByText('blog-post')).toBeTruthy();
      expect(screen.getByText('sales-deck')).toBeTruthy();
    });

    fireEvent.change(screen.getByRole('combobox', { name: 'Type' }), {
      target: { value: 'deck' },
    });
    expect(screen.queryByText('blog-post')).toBeNull();
    expect(screen.getByText('sales-deck')).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('Search...'), {
      target: { value: 'sales' },
    });
    expect(screen.getByText('sales-deck')).toBeTruthy();
    expect(screen.queryByText('dashboard')).toBeNull();
  });

  it('updates skill filter counts from the current filter context', async () => {
    fetchSkillsMock.mockResolvedValue([
      {
        id: 'product-image',
        name: 'product-image',
        description: 'Product image generation.',
        mode: 'image',
        category: 'marketing',
        previewType: 'PNG',
        source: 'built-in',
      },
      {
        id: 'document-brief',
        name: 'document-brief',
        description: 'Document brief.',
        mode: 'deck',
        category: 'documents',
        previewType: 'HTML',
        source: 'built-in',
      },
      {
        id: 'landing-page',
        name: 'landing-page',
        description: 'Landing page.',
        mode: 'prototype',
        category: 'marketing',
        previewType: 'HTML',
        source: 'built-in',
      },
    ]);

    renderIntegrationsView(
      { mode: 'daemon', agentId: 'codex' },
      { initialTab: 'skills' },
    );

    await waitFor(() => {
      expect(screen.getByText('product-image')).toBeTruthy();
      expect(screen.getByText('document-brief')).toBeTruthy();
    });

    fireEvent.change(screen.getByRole('combobox', { name: 'Type' }), {
      target: { value: 'image' },
    });

    const categorySelect = screen.getByRole('combobox', { name: 'Category' });
    expect(
      within(categorySelect).getByRole('option', { name: 'Documents (0)' }),
    ).toBeTruthy();
    expect(
      within(categorySelect).getByRole('option', { name: 'Marketing (1)' }),
    ).toBeTruthy();

    fireEvent.change(categorySelect, {
      target: { value: 'documents' },
    });

    expect(screen.getByText('No items match your search.')).toBeTruthy();
    expect(
      within(screen.getByRole('combobox', { name: 'Category' })).getByRole(
        'option',
        { name: 'Documents (0)' },
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByRole('combobox', { name: 'Type' })).getByRole('option', {
        name: 'image (0)',
      }),
    ).toBeTruthy();
  });

  it('opens a skill detail panel and persists disabled skills from toggle switches', async () => {
    const { onConfigPersist } = renderIntegrationsView(
      { mode: 'daemon', agentId: 'codex' },
      { initialTab: 'skills' },
    );

    await waitFor(() => {
      expect(screen.getByText('blog-post')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('blog-post'));
    await waitFor(() => {
      expect(fetchSkillMock).toHaveBeenCalledWith('blog-post', null);
      expect(screen.getByText('skill body for blog-post')).toBeTruthy();
    });

    const toggles = screen.getAllByTitle('Toggle');
    fireEvent.click(toggles[0] as HTMLElement);

    await waitFor(() => {
      expect(onConfigPersist).toHaveBeenCalledWith(
        expect.objectContaining({
          disabledSkills: ['blog-post'],
        }),
      );
    });
  });

  it('shows an empty state when search matches nothing', async () => {
    renderIntegrationsView(
      { mode: 'daemon', agentId: 'codex' },
      { initialTab: 'skills' },
    );

    await waitFor(() => {
      expect(screen.getByText('blog-post')).toBeTruthy();
    });

    fireEvent.change(screen.getByPlaceholderText('Search...'), {
      target: { value: 'zzz-no-match' },
    });
    expect(screen.getByText('No items match your search.')).toBeTruthy();
  });
});

describe('SettingsDialog design systems section', () => {
  afterEach(() => {
    cleanup();
  });

  it('lists design systems and persists disabled selections from toggle switches', async () => {
    const { onPersist } = renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { initialSection: 'designSystems' },
    );

    await waitFor(() => {
      expect(screen.getByText('Neutral Modern')).toBeTruthy();
      expect(screen.getByText('Signal Green')).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText('Category'), {
      target: { value: 'Experimental' },
    });
    expect(screen.queryByText('Neutral Modern')).toBeNull();
    expect(screen.getByText('Signal Green')).toBeTruthy();

    fireEvent.click(screen.getByText('Signal Green'));
    await waitFor(() => {
      expect(fetchDesignSystemMock).toHaveBeenCalledWith('signal-green', null);
      expect(screen.getByText('design system body for signal-green')).toBeTruthy();
    });

    fireEvent.click(screen.getAllByLabelText('Show in home gallery')[0] as HTMLElement);

    await waitForPersist(
      onPersist,
      expect.objectContaining({
        disabledDesignSystems: ['signal-green'],
      }),
      {},
    );
  });

  it('shows an imported design system from the hidden-only import CTA', async () => {
    renderSettingsDialog(
      {
        mode: 'daemon',
        agentId: 'codex',
        disabledDesignSystems: ['neutral-modern'],
      },
      { initialSection: 'designSystems' },
    );

    await waitFor(() => {
      expect(screen.getByText('Neutral Modern')).toBeTruthy();
      expect(screen.getByText('Signal Green')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Show hidden' }));
    expect(screen.getByText('Neutral Modern')).toBeTruthy();
    expect(screen.queryByText('Signal Green')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Add design system' }));
    fireEvent.change(screen.getByPlaceholderText('/path/to/project'), {
      target: { value: '/tmp/imported-system' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import from task' }));

    await waitFor(() => {
      expect(importLocalDesignSystemMock).toHaveBeenCalledWith({
        baseDir: '/tmp/imported-system',
        importMode: 'hybrid',
        craftApplies: [],
      });
      expect(screen.getByText('Imported Imported System')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'View imported design system' }));

    await waitFor(() => {
      expect(screen.getByText('Imported System')).toBeTruthy();
    });
    expect(screen.queryByText('No items match your search.')).toBeNull();
  });
});

describe('SettingsDialog about interactions', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
 });

  it('renders app version and runtime details when version info is available', () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      {
        initialSection: 'about',
        appVersionInfo: {
          version: '0.4.1',
          channel: 'beta',
          packaged: true,
          platform: 'darwin',
          arch: 'arm64',
        },
      },
    );

    expect(screen.getByText('Version')).toBeTruthy();
    expect(screen.getByText('0.4.1')).toBeTruthy();
    expect(screen.getByText('Channel')).toBeTruthy();
    expect(screen.getByText('beta')).toBeTruthy();
    expect(screen.getByText('Runtime')).toBeTruthy();
    expect(screen.getByText('Packaged app')).toBeTruthy();
    expect(screen.getByText('Platform')).toBeTruthy();
    expect(screen.getByText('darwin')).toBeTruthy();
    expect(screen.getByText('Architecture')).toBeTruthy();
    expect(screen.getByText('arm64')).toBeTruthy();
    // OD Next routing is product-owned and invisible to end users. About must
    // not expose the daemon's internal rollout latch/reset control.
    expect(screen.queryByTestId('od-next-rollout-control')).toBeNull();
    expect(fetchMock.mock.calls.some(([input]) => (
      String(input).includes('/api/strategies/od-next/rollout')
    ))).toBe(false);
  });

  it('renders the unavailable fallback when app version info is missing', () => {
    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      { initialSection: 'about', appVersionInfo: null },
    );

    expect(
      screen.getByText(/Version details are unavailable while the daemon is offline\./i),
    ).toBeTruthy();
  });

  it('does not create dirty state on the about page', () => {
    const first = renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      {
        initialSection: 'about',
        appVersionInfo: {
          version: '0.4.1',
          channel: 'beta',
          packaged: false,
          platform: 'linux',
          arch: 'x64',
        },
      },
    );

    fireEvent.click(first.container.querySelector('.settings-close') as HTMLElement);
    expect(first.onClose).toHaveBeenCalledTimes(1);

    cleanup();

    const second = renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      {
        initialSection: 'about',
        appVersionInfo: {
          version: '0.4.1',
          channel: 'beta',
          packaged: false,
          platform: 'linux',
          arch: 'x64',
        },
      },
    );

    fireEvent.click(document.querySelector('.modal-backdrop') as HTMLElement);
    expect(second.onClose).not.toHaveBeenCalled();
    fireEvent.click(second.container.querySelector('.settings-close') as HTMLElement);
    expect(second.onClose).toHaveBeenCalledTimes(1);
  });

  it('shows development builds as unsupported for in-app updates', () => {
    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      {
        initialSection: 'about',
        appVersionInfo: {
          version: '0.4.1',
          channel: 'beta',
          packaged: false,
          platform: 'darwin',
          arch: 'arm64',
        },
      },
    );

    expect(screen.getByText(en['settings.updateStatusDevelopment'])).toBeTruthy();
    expect(screen.queryByRole('button', { name: en['settings.installLatest'] })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: en['settings.updateViewReleases'] }));

    expect(openExternalUrlMock).toHaveBeenCalledWith('https://github.com/nexu-io/open-design/releases');
  });

  it('downloads an available packaged update from the about page', async () => {
    const available = updateStatus({
      availableVersion: '1.2.3-beta.4',
      state: 'available',
    });
    const downloaded = updateStatus({
      artifact: {
        name: 'Hi Design Beta.dmg',
        platformKey: 'macAppleSilicon',
        type: 'dmg',
        url: 'https://fixture.test/Hi Design Beta.dmg',
      },
      availableVersion: '1.2.3-beta.4',
      downloadPath: '/tmp/open-design-updater/Hi Design Beta.dmg',
      state: 'downloaded',
    });
    const download = vi.fn(async () => downloaded);
    restoreOpenDesignHost = installMockOpenDesignHost({
      host: {
        updater: {
          download,
          status: vi.fn(async () => available),
        },
      },
    });

    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      {
        initialSection: 'about',
        appVersionInfo: {
          version: '1.2.3-beta.3',
          channel: 'beta',
          packaged: true,
          platform: 'darwin',
          arch: 'arm64',
        },
      },
    );

    expect(
      await screen.findByText('New version 1.2.3-beta.4 found. Preparing download.'),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: en['updater.download'] }));

    await waitFor(() => {
      expect(download).toHaveBeenCalledWith({ payload: { source: 'settings-about' } });
    });
    expect(screen.getByText('Version 1.2.3-beta.4 is ready to install.')).toBeTruthy();
  });

  it('clears the updater cache from the about page after inline confirmation', async () => {
    const cleared = updateStatus({ state: 'idle' });
    const clearCache = vi.fn(async () => cleared);
    restoreOpenDesignHost = installMockOpenDesignHost({
      host: {
        updater: {
          'clear-cache': clearCache,
          status: vi.fn(async () => updateStatus()),
        },
      },
    });

    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      {
        initialSection: 'about',
        appVersionInfo: {
          version: '1.2.3-beta.3',
          channel: 'beta',
          packaged: true,
          platform: 'darwin',
          arch: 'arm64',
        },
      },
    );

    // Two-stage inline confirm: the first click only arms the action.
    const trigger = await screen.findByTestId('settings-clear-updater-cache');
    fireEvent.click(trigger);
    expect(clearCache).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('settings-clear-updater-cache-confirm'));

    await waitFor(() => {
      expect(clearCache).toHaveBeenCalled();
    });
    expect(await screen.findByText(en['settings.clearUpdaterCacheSuccess'])).toBeTruthy();
  });

  it('hides updater cache recovery when packaged updates are unsupported', async () => {
    restoreOpenDesignHost = installMockOpenDesignHost({
      host: {
        updater: {
          status: vi.fn(async () => updateStatus({
            platform: 'linux',
            state: 'unsupported',
            supported: false,
          })),
        },
      },
    });

    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      {
        initialSection: 'about',
        appVersionInfo: {
          version: '1.2.3-beta.3',
          channel: 'beta',
          packaged: true,
          platform: 'linux',
          arch: 'x64',
        },
      },
    );

    await screen.findByText(en['settings.updateStatusUnsupported']);
    expect(screen.queryByTestId('settings-clear-updater-cache')).toBeNull();
  });

  it('installs a downloaded payload update from the about page', async () => {
    const payloadReady = updateStatus({
      artifact: {
        name: 'open-design-1.2.3-beta.4-mac-arm64-payload.zip',
        platformKey: 'mac',
        type: 'payload',
        url: 'https://fixture.test/open-design-1.2.3-beta.4-mac-arm64-payload.zip',
      },
      availableVersion: '1.2.3-beta.4',
      capabilities: {
        canApplyInPlace: true,
        canDownload: true,
        canOpenInstaller: false,
        requiresManualInstall: false,
      },
      downloadPath: '/tmp/open-design-updater/open-design-1.2.3-beta.4-mac-arm64-payload.zip',
      state: 'downloaded',
    });
    const installing = updateStatus({
      ...payloadReady,
      state: 'installing',
    });
    const install = vi.fn(async () => installing);
    const quit = vi.fn(async () => ({ ok: true as const }));
    restoreOpenDesignHost = installMockOpenDesignHost({
      host: {
        updater: {
          install,
          quit,
          status: vi.fn(async () => payloadReady),
        },
      },
    });

    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      {
        initialSection: 'about',
        appVersionInfo: {
          version: '1.2.3-beta.3',
          channel: 'beta',
          packaged: true,
          platform: 'darwin',
          arch: 'arm64',
        },
      },
    );

    expect(await screen.findByText('Version 1.2.3-beta.4 is ready to install.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: en['updater.installRestart'] }));

    await waitFor(() => {
      expect(install).toHaveBeenCalledWith({ payload: { source: 'settings-about' } });
    });
    await waitFor(() => {
      expect(quit).toHaveBeenCalledWith({ payload: { source: 'settings-about' } });
    });
  });

  it('keeps a quit retry action when update install succeeds but quit throws or fails', async () => {
    const payloadReady = updateStatus({
      artifact: {
        name: 'open-design-1.2.3-beta.4-mac-arm64-payload.zip',
        platformKey: 'mac',
        type: 'payload',
        url: 'https://fixture.test/open-design-1.2.3-beta.4-mac-arm64-payload.zip',
      },
      availableVersion: '1.2.3-beta.4',
      capabilities: {
        canApplyInPlace: true,
        canDownload: true,
        canOpenInstaller: false,
        requiresManualInstall: false,
      },
      downloadPath: '/tmp/open-design-updater/open-design-1.2.3-beta.4-mac-arm64-payload.zip',
      state: 'downloaded',
    });
    const installed = updateStatus({
      ...payloadReady,
      installResult: {
        dryRun: true,
        openedAt: '2026-05-19T00:00:00.000Z',
        path: '/tmp/open-design-updater/open-design-1.2.3-beta.4-mac-arm64-payload.zip',
      },
    });
    const install = vi.fn(async () => installed);
    const quit = vi.fn()
      .mockRejectedValueOnce(new Error('desktop quit failed'))
      .mockResolvedValue({
        ok: false as const,
        reason: 'desktop quit is not available',
      });
    restoreOpenDesignHost = installMockOpenDesignHost({
      host: {
        updater: {
          install,
          quit,
          status: vi.fn(async () => payloadReady),
        },
      },
    });

    renderSettingsDialog(
      { mode: 'daemon', agentId: 'codex' },
      {
        initialSection: 'about',
        appVersionInfo: {
          version: '1.2.3-beta.3',
          channel: 'beta',
          packaged: true,
          platform: 'darwin',
          arch: 'arm64',
        },
      },
    );

    fireEvent.click(await screen.findByRole('button', { name: en['updater.installRestart'] }));

    await waitFor(() => {
      expect(install).toHaveBeenCalledWith({ payload: { source: 'settings-about' } });
    });
    await waitFor(() => {
      expect(quit).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByRole('button', { name: en['updater.quitButton'] })).toBeTruthy();
    expect(screen.getAllByText(en['updater.quitFailedTitle']).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: en['updater.quitButton'] }));

    await waitFor(() => {
      expect(quit).toHaveBeenCalledTimes(2);
    });
   expect(install).toHaveBeenCalledTimes(1);
 });
});
