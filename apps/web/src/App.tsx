import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Button } from '@open-design/components';
import { useAuth } from './auth/LoginGate';
import { VueGuideProvider } from './components/vue-guide/VueGuide';
import { createTaskActivityExpansion, TaskActivityExpansionContext } from './components/TaskActivityExpansion';
import { createTaskReplyReminders, TaskReplyRemindersContext } from './components/TaskReplyReminders';
import { CommunityModelContext } from './state/community-model';
import { selectionForConfig, amrProfileForConfig, configForExecution, configWithDefaultCli, migrateLegacyModelConnections, preserveModelSwitchRollbackConfig, refreshModelConnections, useModelConnections } from './state/model-connections';
import type { ModelCheckResult } from './state/model-connections';
import type { ConversationExecutionSelection } from '@open-design/contracts';
import { applyLanzAccountConfig, scopeLanzAccountConfig } from './state/lanz-account';
import { reportAgentDetectDiagnostics } from './analytics/agent-detect';
import { rememberInstalledCliNames } from './utils/visibleAgents';
import { useAnalytics } from './analytics/provider';
import {
  trackFileUploadResult,
  trackProjectCreateResult,
} from './analytics/events';
import { deriveUploadCohort } from './analytics/upload-tracking';
import { detectClientType } from './analytics/identity';
import {
  stashOnboardingEntryForProject,
  type OnboardingEntry,
} from './onboarding/onboarding-entry';
import {
  deriveConfigureGlobals,
  projectKindFromMetadataToTracking,
  fidelityToTracking,
} from '@open-design/contracts/analytics';
import type {
  AmrModelsResponse,
  ChatSessionMode,
  CreateProjectExampleReference,
  LocalCatalogScope,
  RunContextSelection,
  TeamProject,
  WorkspaceCollabContext,
  WorkspaceInvalidationSsePayload,
  ProjectWorkspaceScope,
  ProjectScenarioTaskProfile,
  WorkspaceProjectSummary,
  WorkspaceActiveResponse,
} from '@open-design/contracts';
import { EntryView } from './components/EntryView';
import type { ProjectMutationSource, ProjectTitleHint } from './components/EntryShell';
import type { IntegrationTab } from './components/IntegrationsView';
import { MarketplaceView } from './components/MarketplaceView';
import { PluginDetailView } from './components/PluginDetailView';
import type { CreateInput } from './types';
import {
  MemoryToast,
  memoryToastSubscriptionMode,
} from './components/MemoryToast';
import { Toast } from './components/Toast';
import { notifyToast } from './components/toast-context';
import { userFacingError } from './utils/userFacingError';
import { CenteredLoader } from './components/Loading';
import appStyles from './App.module.css';
import type {
  ProjectRenameFenceToken,
  ProjectNameAuthorityResolution,
  ProjectWorkspaceLayout,
} from './components/ProjectView';
import { ProjectCreationPendingView } from './components/ProjectCreationPendingView';
import { BackToTopButton } from './components/BackToTopButton';
import { FeedbackFab } from './components/feedback/FeedbackFab';
import { TooltipLayer } from './components/TooltipLayer';
import { UpdateDialog } from './components/UpdateDialog';
import { UpdaterPopup } from './components/UpdaterPopup';
import {
  openWorkspaceTab,
  removeWorkspaceProjectTabs,
  WorkspaceTabsBar,
} from './components/WorkspaceTabsBar';
import { HiMindWorkspaceFrame } from './components/HiMindWorkspaceFrame';
import {
  AiResearchWorkspaceFrame,
  AI_RESEARCH_RESOURCE_KEY,
} from './components/AiResearchWorkspaceFrame';
import { WorkspaceTopRightAccountCluster } from './components/EntryNavRail';
import { ProjectWorkspaceRecoveryTip } from './components/ProjectWorkspaceRecoveryTip';
import {
  IframeKeepAliveProvider,
  useIframeKeepAlivePool,
} from './components/IframeKeepAlivePool';
import { PUBLISHED_READONLY_PREVIEW_KEY } from './components/published-readonly-preview';
import type { SettingsSection, SettingsHighlight } from './components/SettingsDialog';
import { switchApiProtocolConfig, updateCurrentApiProtocolConfig } from './state/apiProtocolConfig';
import { PrivacyConsentModal } from './components/PrivacyConsentModal';
import {
  daemonIsLive,
  fetchAppVersionInfo,
  fetchAgents,
  fetchAgentsStream,
  fetchDesignTemplates,
  invalidateProjectFilesCache,
  fetchPromptTemplates,
  fetchSkills,
  openExternalUrl,
  uploadProjectFiles,
  replaceProjectWorkingDir,
} from './providers/registry';
import { openFirstPartyExternalLinkFromClick } from './first-party-external-link';
import {
  fetchAmrModels,
  fetchVelaLoginStatus,
  type VelaLoginStatus,
} from './providers/daemon';
import { useDeveloperToolsUnload } from './providers/developer-tools-status';
import {
  AMR_LOGIN_STATUS_EVENT,
  amrLoginStatusEventReason,
  isAmrSessionAuthenticated,
} from './components/amrLoginPolling';
import { CollabDemoView } from './collab/CollabDemoView';
import {
  WorkspaceMemberDirectoryPreloader,
} from './collab/WorkspaceMemberDirectoryPreloader';
import {
  beginTeamProjectMetadataRefresh,
  fetchTeamProjectCatalogEntry as fetchScopedTeamProjectCatalogEntry,
  fetchTeamProjectsCatalog,
} from './collab/team-projects-catalog';
import { fetchSharedWithMeCatalog } from './collab/shared-space-catalog';
import { useWorkspaceInvalidation } from './collab/workspace-events';
import { publishProjectCoverDigest } from './lib/project-cover-refresh';
import { useWorkspaceSnapshotActivation } from './collab/workspace-snapshot-activation';
import { workspaceProjectHeaders } from './collab/workspace-identity';
import {
  beginWorkspaceScopedRead,
  currentWorkspaceAccountGeneration,
  lastResolvedTeamProjects,
  notifyTeamProjectsChanged,
  notifyWorkspaceContextRefresh,
  readCachedBoundProjectWorkspaceContext,
  readWorkspaceDirectoryForCurrentGeneration,
  readVerifiedWorkspaceSelection,
  resolveBoundProjectWorkspaceContext,
  resolveCurrentWorkspaceContextReadWitness,
  subscribeTeamProjectCatalog,
  useTeamProjects,
  useWorkspaceBilling,
  useWorkspaceContext,
  workspaceIdentityCacheKey,
  workspaceResourceReadContext,
} from './collab/useWorkspaceContext';
import { invalidateHtmlSourceSnapshotProject } from './components/html-source-snapshot-cache';
import { useProjectRouteWorkspaceContext } from './collab/useProjectRouteWorkspaceContext';
import {
  fetchProjectWorkspaceScope,
  projectWorkspaceContext,
  ProjectWorkspaceScopeFetchError,
} from './collab/useProjectWorkspaceScope';
import { resolvePlanTier } from './collab/team-plan';
import { deriveTabIdentityScope, UNSET_ACCOUNT_BUCKET } from './collab/tab-scope';
import { CommunityView } from './components/CommunityView';
import { COMMUNITY_UI_VISIBLE } from './features/communityUi';
import { seedHomeComposerPrompt } from './components/HomeView';
import { materializeLibraryReferences } from './components/workspace-library-api';
import { queueLibraryAttachments } from './components/workspace-library-handoff';
import type { PendingLibraryFiles } from './components/workspace-library-model';
import {
  createPluginUseHandoff,
  stashHomePromptHandoff,
} from './components/home-hero/plugin-authoring';
import { isSettingsRoute, navigate, parseRoute, useRoute, type Route } from './router';
import {
  fetchDaemonConfig,
  DEFAULT_CONFIG,
  DEFAULT_NOTIFICATIONS,
  fetchMediaProvidersFromDaemon,
  hasAnyConfiguredProvider,
  fetchComposioConfigFromDaemon,
  loadConfig,
  mergeDaemonConfig,
  mergeDaemonMediaProviders,
  saveConfig,
  shouldSyncLocalMediaProvidersToDaemon,
  syncComposioConfigToDaemon,
  syncConfigToDaemon,
  syncMediaProvidersToDaemon,
} from './state/config';
import { applyAppearanceToDocument } from './state/appearance';
import { isMacPlatform } from './utils/platform';
import { randomUUID } from './utils/uuid';
import { summarizeProjectNameFromPrompt } from './utils/projectName';
import { armCompletionFeedbackOnFirstGesture } from './utils/notifications';
import {
  amrBalanceGateScopeForWorkspaceContext,
  amrBalanceGateScopesMatch,
  type AmrBalanceGateScope,
} from './runtime/amr-balance-gate';
import {
  AMR_AUTH_RETRY_CONTINUATION_TTL_MS,
  routeStillMatchesAmrAuthRetryContinuation,
  type AmrAuthRetryContinuation,
} from './runtime/amr-auth-retry-continuation';
import { installFontRecovery } from './runtime/font-recovery';
import {
  bootstrapFirstOpenTeamProjectRoute,
  bootstrapProjectRoute,
  createProject,
  createPluginShareProject,
  deleteProject as deleteProjectApi,
  copySharedProjectToPersonal,
  duplicateProject,
  getProject,
  invalidatePluginCatalogCache,
  invalidateWorkspaceProjectLists,
  listWorkspaceProjectSummaries,
  listProjects,
  listTemplates,
  duplicatePluginAsProject,
  patchProject,
  projectListRetryDelayMs,
  resolvedWorkspaceContextForWrite,
  moveWorkspaceProject,
  WorkspaceProjectMoveError,
  workspaceProjectMoveErrorCode,
} from './state/projects';
import { useModalWindowDragGuard } from './hooks/useModalWindowDragGuard';
import { resumeThumbnailLoads, suspendThumbnailLoads } from './lib/thumbnail-load-gate';
import { notifyProjectDeleted } from './lib/project-events';
import {
  recordRecentlyOpenedProject,
  recentlyOpenedSharedWithMeWorkspaceId,
  removeRecentlyOpenedProject,
  touchRecentlyOpenedProject,
  updateRecentlyOpenedProjectName,
  updateRecentlyOpenedProjectOwner,
  RECENTLY_OPENED_PROJECTS_CHANGED_EVENT,
  republishRecentlyOpenedProjectCover,
  updateRecentlyOpenedProjectCover,
} from './lib/recently-opened-projects';
import {
  markProjectDisplaySnapshotsDirty,
  patchProjectDisplaySnapshots,
  projectDisplaySnapshotKey,
  readProjectDisplaySnapshot,
  removeProjectFromDisplaySnapshots,
  writeProjectDisplaySnapshot,
} from './state/project-display-cache';
import { getOpenDesignHost } from '@open-design/host';
import { useI18n } from './i18n';
import { liveArtifactTabId } from './types';
import type { WorkspaceDirectoryItem } from '@open-design/contracts';
import type { PluginShareAction, PluginShareProjectOutcome, WorkspaceProjectListView } from './state/projects';
import type { AgentInfo, AgentModelChoice, ApiProtocol, AppConfig, AppVersionInfo, ChatAttachment, DesignSystemGenerationJob, DesignSystemSummary, Project, ProjectMetadata, ProjectTemplate, ProviderModelOption, PromptTemplateSummary, SkillSummary } from './types';

type AppCreateProjectInput = Omit<CreateInput, 'metadata'> & {
  metadata?: CreateInput['metadata'];
  pendingPrompt?: string;
  pluginId?: string;
  pluginSource?: string;
  skillCatalogScope?: LocalCatalogScope | null;
  designSystemCatalogScope?: LocalCatalogScope | null;
  pluginType?: string;
  appliedPluginSnapshotId?: string;
  pluginInputs?: Record<string, unknown>;
  automaticStrategyTaskProfile?: ProjectScenarioTaskProfile;
  /** Official example card the user picked under the automatic route. */
  exampleReference?: CreateProjectExampleReference;
  initialRunContext?: RunContextSelection | null;
  conversationMode?: ChatSessionMode;
  autoSendFirstMessage?: boolean;
  /** Exact workspace/member authority checked by the Home AMR preflight. */
  amrGatePrecheckWitness?: AmrBalanceGateScope;
  requestId?: string;
  pendingFiles?: File[];
  pendingLibraryFiles?: PendingLibraryFiles;
  userWorkingDirToken?: string;
  linkedDirs?: string[] | null;
  onboardingEntry?: OnboardingEntry;
  folderId?: string;
  targetWorkspaceId?: string;
  targetFolderId?: string | null;
};

interface PendingProjectCreation {
  projectId: string;
  prompt: string;
}

const SettingsDialog = lazy(() => import('./components/SettingsDialog').then(module => ({ default: module.SettingsDialog })));
const ProjectView = lazy(() => import('./components/ProjectView').then((module) => ({ default: module.ProjectView })));

const APP_CONFIG_CHANGED_EVENT = 'open-design:app-config-changed';
const AMR_AGENT_ID = 'amr';
const AGENT_FOCUS_REFRESH_THROTTLE_MS = 10_000;

/**
 * Whether this launch should hand the user to the first-run onboarding flow.
 *
 * Two conditions, both about the *user*, neither about where they happen to be
 * in the app: they have never completed onboarding (on either the local or the
 * daemon copy — `mergeDaemonConfig` ratchets the two before this runs), and
 * they did not arrive through an explicit deep link that onboarding must not
 * hijack (the collab demo and, on channels where it is visible, the community
 * gallery are shareable URLs).
 *
 * Deliberately a pure predicate over a resolved config: the redirect belongs to
 * the one-shot boot pass, and expressing it as a function of "who the user is"
 * rather than "what just happened" keeps it from being re-decided mid-session.
 */
export function shouldRouteToFirstRunOnboarding(
  config: AppConfig,
  pathname: string,
): boolean {
  if (config.onboardingCompleted === true) return false;
  if (
    pathname.startsWith('/projects/')
    || pathname.startsWith('/collab-demo')
    || (COMMUNITY_UI_VISIBLE && pathname.startsWith('/community'))
  ) {
    return false;
  }
  return true;
}

function workspaceProjectListViewForRoute(route: Route): WorkspaceProjectListView {
  if (route.kind === 'home' && route.view === 'all-projects') return 'all';
  if (route.kind === 'home' && route.view === 'drafts') return 'drafts';
  if (route.kind === 'project') return 'all';
  return 'recent';
}

export type ProjectReturnRefreshPlan = Readonly<{
  projectId: string;
}>;

/**
 * Detect the route transition that leaves an open project and name the ONE
 * project whose card cover may have changed. No list scope is involved: the
 * new cover digest is already known locally after an HTML save, so returning
 * only needs to re-announce that digest to the still-mounted cards.
 *
 * Keyed to the ROUTE TRANSITION rather than a Back handler: the chat header's
 * top-left arrow goes through `onBack -> handleBack`, the workspace entry tab
 * (`workspace-tab__main`) calls `openTab -> navigate` directly, and browser
 * Back does neither. All three produce the same project -> non-project change.
 */
export function projectReturnRefreshPlan(
  previousRoute: Route | null,
  nextRoute: Route,
): ProjectReturnRefreshPlan | null {
  if (previousRoute?.kind !== 'project' || nextRoute.kind === 'project') return null;
  return { projectId: previousRoute.projectId };
}

export function shouldSyncMediaProvidersOnSave(
  mediaProviders: AppConfig['mediaProviders'],
  options?: { force?: boolean },
): boolean {
  return Boolean(options?.force) || hasAnyConfiguredProvider(mediaProviders);
}

function normalizeSavedComposioConfig(config: AppConfig['composio']): AppConfig['composio'] {
  const apiKey = config?.apiKey?.trim() ?? '';
  if (apiKey) {
    return {
      ...config,
      apiKey: '',
      apiKeyConfigured: true,
      apiKeyTail: apiKey.slice(-4),
    };
  }
  return { ...(config ?? {}) };
}

// The workbench unmounts on sign-out. Keep its last catalogue in this page,
// scoped to the authenticated account and the local CLI profile.
let lastComposerAgents: { username: string; profile: string | null; agents: AgentInfo[] } | undefined;

function mergeLinkedDirsIntoMetadata(
  metadata: ProjectMetadata | undefined,
  linkedDirs?: string[] | null,
): ProjectMetadata | undefined {
  const nextDirs = (linkedDirs ?? []).map((dir) => dir.trim()).filter(Boolean);
  if (nextDirs.length === 0) return metadata;
  const baseMetadata = metadata ?? { kind: 'other' };
  return {
    ...baseMetadata,
    linkedDirs: Array.from(new Set([...(baseMetadata.linkedDirs ?? []), ...nextDirs])),
  };
}

function sameAgentModelChoice(
  left: AgentModelChoice | undefined,
  right: AgentModelChoice | undefined,
): boolean {
  return (left?.model ?? null) === (right?.model ?? null)
    && (left?.reasoning ?? null) === (right?.reasoning ?? null)
    && (left?.serviceTier ?? null) === (right?.serviceTier ?? null);
}

export function mergeAgentModelChoice(
  previous: AgentModelChoice | undefined,
  next: { model?: string; reasoning?: string; serviceTier?: string },
): AgentModelChoice {
  const merged = { ...(previous ?? {}), ...next };
  for (const key of ['reasoning', 'serviceTier'] as const) {
    if (
      Object.prototype.hasOwnProperty.call(next, key) &&
      next[key] === undefined
    ) {
      delete merged[key];
    }
  }
  return merged;
}

function clearStaleAmrModelChoiceOnProfileChange(
  previous: AppConfig,
  next: AppConfig,
): AppConfig {
  if (amrProfileForConfig(previous) === amrProfileForConfig(next)) return next;

  const previousChoice = previous.agentModels?.[AMR_AGENT_ID];
  const nextChoice = next.agentModels?.[AMR_AGENT_ID];
  if (!nextChoice || !sameAgentModelChoice(previousChoice, nextChoice)) return next;

  const nextAgentModels = { ...(next.agentModels ?? {}) };
  delete nextAgentModels[AMR_AGENT_ID];
  return { ...next, agentModels: nextAgentModels };
}

/**
 * Active Cloud sign-out is an account boundary. Remove every saved execution
 * choice that could leak account A's Hosted/Local/BYOK setup into account B,
 * while preserving unrelated product preferences and authored content.
 */
export function resetExecutionConfigAfterSignOut(config: AppConfig): AppConfig {
  return {
    ...config,
    executionSelection: undefined,
    onboardingCompleted: true,
    mode: DEFAULT_CONFIG.mode,
    agentId: null,
    agentModels: {},
    agentCliEnv: {},
    agentCliEnvIntent: {},
    apiProtocol: DEFAULT_CONFIG.apiProtocol,
    apiKey: DEFAULT_CONFIG.apiKey,
    apiVersion: DEFAULT_CONFIG.apiVersion,
    baseUrl: DEFAULT_CONFIG.baseUrl,
    model: DEFAULT_CONFIG.model,
    byokImageModel: DEFAULT_CONFIG.byokImageModel,
    byokVideoModel: DEFAULT_CONFIG.byokVideoModel,
    byokSpeechModel: DEFAULT_CONFIG.byokSpeechModel,
    byokSpeechVoice: DEFAULT_CONFIG.byokSpeechVoice,
    byokProviderConfigDrafts: {},
    byokPendingProviderKey: undefined,
    maxTokens: DEFAULT_CONFIG.maxTokens,
    apiProviderBaseUrl: DEFAULT_CONFIG.apiProviderBaseUrl,
    apiProtocolConfigs: {},
  };
}

type ProjectListRequest = {
  generation: number;
  mutationVersion: number;
  accountGeneration: number;
  scopeKey: string;
  displayKey: string;
  workspaceView: WorkspaceProjectListView | undefined;
};

type PendingProjectNameProjection = {
  accountGeneration: number;
  scopeKey: string;
  project: Project;
  mutationVersion: number;
  confirmed: boolean;
};

type QueuedProjectRenameState = {
  generation: number;
  confirmed: Project;
  pending: number;
  tail: Promise<void>;
};

/**
 * The scope key for a caller with NO resolved workspace identity — either the
 * context has not landed yet (every fresh boot passes through this) or the
 * daemon has no workspace plane at all. It is deliberately NOT treated as "a
 * workspace you left": a boot that lists projects before the context resolves
 * did not read another workspace's data, so promoting `local` → `ws:member`
 * must not discard the list it just loaded.
 */
const UNRESOLVED_PROJECT_LIST_SCOPE = 'local';

function projectListScopeKey(context: WorkspaceCollabContext | null): string {
  return context
    ? `workspace:${workspaceIdentityCacheKey(context)}`
    : UNRESOLVED_PROJECT_LIST_SCOPE;
}

export function projectViewAuthorizationLifetimeKey(
  projectId: string,
  context: WorkspaceCollabContext | null,
): string {
  return `${projectListScopeKey(context)}:${projectId}`;
}

/**
 * React mount identity for ProjectView. Permission/role/billing bits are live
 * state and must NOT remount the whole project surface when they refresh. The
* authorization lifetime above intentionally remains stricter for async
* authority fences; this key only changes when the actual project caller
* identity changes.
 *
 * The key is derived from the project's *persisted* Workspace binding, not
 * the async-resolved `WorkspaceCollabContext`. A project moved into a team
 * has a `workspaceId` from the moment the row lands; the caller authority
 * (member id, role, status) is resolved asynchronously by
 * `useProjectRouteWorkspaceContext`. Basing the mount key on the resolved
 * context would change it from `local:<id>` to `workspace:<ws>:<member>:<id>`
 * when that async lookup completes — remounting ProjectView and destroying all
 * in-flight UI state (file selection, comment drafts, chat composer) at a
 * time the user is already interacting with the project. Member/role changes
 * within the same Workspace are handled by `projectAuthorizationKey` inside
 * ProjectView without a remount.
*/
export function projectViewMountKey(
  projectId: string,
  persistedWorkspaceId: string | null | undefined,
): string {
  if (!persistedWorkspaceId) return `local:${projectId}`;
  return `workspace:${persistedWorkspaceId}:${projectId}`;
}

/**
 * Project mutation endpoints return the persisted SQLite row, while project
 * list/detail reads also overlay Workspace binding fields. Keep those
 * read-side fields when a mutation response omits them: dropping workspaceId
 * changes ProjectView's authorization key and remounts the whole composer.
 */
export function reconcileProjectMutationResult(
  previous: Project,
  updated: Project,
): Project {
  if (previous.id !== updated.id) return updated;
  return { ...previous, ...updated };
}

export async function persistComposioConfigChange(
  current: AppConfig,
  composio: AppConfig['composio'],
  sync: (config: AppConfig['composio']) => Promise<boolean> = syncComposioConfigToDaemon,
): Promise<AppConfig> {
  const saved = await sync(composio);
  if (!saved) throw new Error('Composio config save failed');
  return {
    ...current,
    composio: normalizeSavedComposioConfig(composio),
  };
}

export function buildPersistedConfig(next: AppConfig, current: AppConfig): AppConfig {
  const stalePrivacySnapshot =
    current.privacyDecisionAt != null && next.privacyDecisionAt == null;
  return {
    ...next,
    onboardingCompleted: current.onboardingCompleted ? true : next.onboardingCompleted,
    ...(stalePrivacySnapshot
      ? {
          installationId: current.installationId,
          privacyDecisionAt: current.privacyDecisionAt,
          telemetry: current.telemetry,
        }
      : {}),
    composio: next.composio
      ? {
          apiKey: '',
          apiKeyConfigured: Boolean(next.composio.apiKeyConfigured),
          apiKeyTail: next.composio.apiKeyTail ?? '',
        }
      : next.composio,
  };
}

/**
 * True when `next` and `last` produce an identical persisted shape —
 * i.e. the only diffs between them are fields that buildPersistedConfig
 * intentionally strips before disk/daemon writes (the Composio API key
 * draft today; any future save-on-explicit-confirm secrets later).
 *
 * The autosave loop in Settings uses this to skip the "All changes
 * saved" indicator transition when the user has only typed an unsaved
 * secret. Without it, autosave completes a no-op write and flashes
 * "Saved" — misleading users into trusting that a sensitive key has
 * been persisted when in fact only the section-local "Save key"
 * gesture commits it.
 */
export function isAutosaveDraftOnlyChange(next: AppConfig, last: AppConfig): boolean {
  return (
    JSON.stringify(buildPersistedConfig(next, next))
    === JSON.stringify(buildPersistedConfig(last, last))
  );
}

export function resolveSettingsCloseConfig(
  rendered: AppConfig,
  latestPersisted: AppConfig,
): AppConfig {
  const base = latestPersisted === rendered ? rendered : latestPersisted;
  return base.onboardingCompleted ? base : { ...base, onboardingCompleted: true };
}

function mergeAmrModelsIntoAgents(
  agents: AgentInfo[],
  amrModels: AmrModelsResponse | null,
): AgentInfo[] {
  if (!amrModels || amrModels.models.length === 0) return agents;
  return agents.map((agent) => {
    if (agent.id !== 'amr') return agent;
    const shouldPreferAgentModels =
      amrModels.source === 'preset' &&
      Array.isArray(agent.models) &&
      agent.models.length > 0;
    if (shouldPreferAgentModels) return agent;
    return { ...agent, models: amrModels.models, modelsSource: 'live' };
  });
}

const CANONICAL_AGENT_ORDER = [
  'amr',
  'claude',
  'codex',
  'devin',
  'gemini',
  'opencode',
  'hermes',
  'trae-cli',
  'grok-build',
  'kimi',
  'cursor-agent',
  'qwen',
  'qoder',
  'copilot',
  'pi',
  'kiro',
  'kilo',
  'vibe',
  'deepseek',
  'aider',
  'antigravity',
  'reasonix',
] as const;

const CANONICAL_AGENT_ORDER_INDEX = new Map<string, number>(
  CANONICAL_AGENT_ORDER.map((id, index) => [id, index]),
);

function orderAgentsByRegistry(agents: AgentInfo[]): AgentInfo[] {
  return agents
    .map((agent, index) => ({ agent, index }))
    .sort((left, right) => {
      const leftRank =
        CANONICAL_AGENT_ORDER_INDEX.get(left.agent.id) ??
        CANONICAL_AGENT_ORDER.length;
      const rightRank =
        CANONICAL_AGENT_ORDER_INDEX.get(right.agent.id) ??
        CANONICAL_AGENT_ORDER.length;
      if (leftRank !== rightRank) return leftRank - rightRank;
      return left.index - right.index;
    })
    .map(({ agent }) => agent);
}

function upsertAgent(agents: AgentInfo[], agent: AgentInfo): AgentInfo[] {
  const index = agents.findIndex((item) => item.id === agent.id);
  if (index === -1) return [...agents, agent];
  const next = agents.slice();
  next[index] = agent;
  return next;
}

function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name?: unknown }).name === 'AbortError'
  );
}

/**
 * `isTeamShared` is the hub-backed truth: `/api/workspace/projects/team`
 * reads the team's resource-hub catalog directly (see
 * `apps/daemon/src/routes/collab-context.ts`), not this daemon's local
 * sqlite. It stays true the instant the hub confirms the project is shared
 * to the caller's team, well before the pull below has materialized a local
 * row. Callers that need to distinguish "not on the hub catalog" (genuinely
 * not shared / no access) from "on the catalog but the local mirror hasn't
 * landed yet" must branch on `isTeamShared`, not on `pulled` — a pull can
 * return `ok: true` with no bytes materialized yet (see collab-sync.ts's
 * `/collab/pull` handler, which only registers the local project once
 * `pullLatest` resolves a non-null version).
 */
type TeamSharedProjectPullOutcome = {
  isTeamShared: boolean;
  pulled: boolean;
};

type TeamProjectCatalogLookup =
  | { ok: true; project: TeamProject | null }
  | { ok: false };

async function fetchTeamProjectCatalogEntry(
  projectId: string,
  workspaceContext: WorkspaceCollabContext | null,
  coalesce = true,
): Promise<TeamProjectCatalogLookup> {
  if (!workspaceContext) return { ok: true, project: null };
  try {
    const projects = await fetchTeamProjectsCatalog({
      context: workspaceContext,
      coalesce,
    });
    return {
      ok: true,
      project: projects.find((project) => project.projectId === projectId) ?? null,
    };
  } catch {
    return { ok: false };
  }
}

async function pullTeamSharedProjectIfAvailable(
  projectId: string,
  workspaceContext: WorkspaceCollabContext | null,
): Promise<TeamSharedProjectPullOutcome> {
  if (!workspaceContext) return { isTeamShared: false, pulled: false };
  const lookup = await fetchTeamProjectCatalogEntry(projectId, workspaceContext);
  if (!lookup.ok || !lookup.project) return { isTeamShared: false, pulled: false };
  try {
    const pullResponse = await fetch(`/api/projects/${encodeURIComponent(projectId)}/collab/pull`, {
      method: 'POST',
      headers: workspaceProjectHeaders(workspaceContext),
    });
    if (pullResponse.ok) {
      invalidateProjectFilesCache(projectId, workspaceContext);
    }
    return { isTeamShared: true, pulled: pullResponse.ok };
  } catch {
    return { isTeamShared: false, pulled: false };
  }
}

/**
 * Received projects need not appear in the home workspace's team catalog.
 * Pull directly and let the daemon verify the workspace or share grant.
 */
async function pullSharedProjectViaShare(
  projectId: string,
  workspaceContext: WorkspaceCollabContext | null,
): Promise<TeamSharedProjectPullOutcome> {
  if (!workspaceContext) return { isTeamShared: false, pulled: false };
  try {
    const pullResponse = await fetch(`/api/projects/${encodeURIComponent(projectId)}/collab/pull`, {
      method: 'POST',
      headers: workspaceProjectHeaders(workspaceContext),
    });
    if (pullResponse.ok) {
      invalidateProjectFilesCache(projectId, workspaceContext);
    }
    return { isTeamShared: true, pulled: pullResponse.ok };
  } catch {
    return { isTeamShared: false, pulled: false };
  }
}

// A member's first-ever open of a just-shared project races the daemon's
// local materialization (POST /collab/pull's registerPulledProject, or
// ProjectView's own /collab/status poll firing ensureSharedProjectPlaceholder
// — see collab-sync.ts) against the deep-link bootstrap effect below. Give
// that materialization a bounded window instead of trusting a single
// immediate miss.
//
// 21 attempts * 600ms = ~12s total. The original budget here was 4 * 600ms =
// ~2.4s, sized well under the real /collab/pull latency observed against a
// live vela-backed hub (up to ~10s for a fresh project's first pull) —
// exhausting the window and falling through to "not found" while the pull
// was still genuinely in flight is a false negative, not a correctness
// backstop. ~12s matches the budget ProjectView's own
// CONVERSATION_LOAD_RETRY_DELAYS_MS already established for the identical
// "team-shared project not yet materialized locally" race on the
// conversations-list read, so both retry loops now cover the same worst
// case instead of one giving up 5x sooner than the other. This is still a
// BOUNDED retry, not an unconditional hang: `everConfirmedTeamShared`
// already keeps the caller from navigating home the moment the hub confirms
// team membership even once (see `still-materializing` below), so widening
// this window only helps the case where the hub itself is slow to reflect a
// share, not a genuinely-missing/no-access project — that path still falls
// through to the not-found/navigate-home handling unchanged.
const DEEP_LINK_TEAM_SHARE_RETRY_ATTEMPTS = 21;
const DEEP_LINK_TEAM_SHARE_RETRY_DELAY_MS = 600;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface RouteProjectSnapshot {
  project: Project;
  accountGeneration: number;
  capturedAfterListGeneration: number;
  projectDetailAuthoritative?: boolean;
  workspaceScope?: ProjectWorkspaceScope;
  resolvedDir?: string | null;
  folderId?: string | null;
  workspaceContext?: WorkspaceCollabContext;
  awaitingFirstMaterialization?: boolean;
  restoredTabContext?: WorkspaceCollabContext;
}

const MAX_RECENT_PROJECT_TAB_SNAPSHOTS = 5;

export type DeepLinkedProjectResolution =
  | { kind: 'found'; project: Project }
  // The hub confirmed team membership at least once during the retry window:
  // the project exists and the caller has access. Local materialization is
  // still catching up — the caller must NOT treat this as "not found".
  | { kind: 'still-materializing' }
  // Never confirmed as team-shared within the retry window (or genuinely not
  // shared at all) — the caller's existing not-found handling applies.
  | { kind: 'not-found' };

export type ProjectRouteSurfaceState =
  | 'ready'
  | 'loading-projects'
  | 'resolving-deep-link'
  | 'missing'
  | 'materialization-failed'
  | 'daemon-unavailable';

interface SettingsReturnTarget {
  route: Extract<Route, { kind: 'project' }>;
  accountGeneration: number;
  identityScopeKey: string;
}

/**
 * The project route must never use `!activeProject` as an unbounded loading
 * condition. Once the initial list is complete, every absent-project path is
 * either a bounded deep-link resolution or an explicit terminal surface.
 */
export function projectRouteSurfaceState(input: {
  projectsLoading: boolean;
  hasActiveProject: boolean;
  daemonLive: boolean;
  resolutionFailure?: 'missing' | 'materialization-failed' | 'access-revoked';
}): ProjectRouteSurfaceState {
  // A revoked share is authoritative over any stale local/materialized copy.
  // Ordinary deep-link failures remain lower-priority so a successfully loaded
  // project can still recover from stale failure metadata.
  if (input.resolutionFailure === 'access-revoked') return 'missing';
  if (input.hasActiveProject) return 'ready';
  if (input.projectsLoading) return 'loading-projects';
  if (!input.daemonLive) return 'daemon-unavailable';
  if (input.resolutionFailure) {
    // By this point `access-revoked` is already handled by the early return
    // above, so `resolutionFailure` is `missing` or `materialization-failed`.
    return input.resolutionFailure;
  }
  return 'resolving-deep-link';
}

export function duplicateSourceWorkspaceId(
  explicitWorkspaceId: string | undefined,
  sourceProject: Pick<Project, 'workspaceId'> | undefined,
): string {
  return explicitWorkspaceId?.trim()
    || sourceProject?.workspaceId?.trim()
    || '';
}

/**
 * Resolves a project a member has just deep-linked to but has no local
 * record of yet. Bounded-retries `getProject` + `pullTeamSharedProjectIfAvailable`
 * so a first-ever open of a freshly team-shared project survives the local
 * materialization race instead of being misread as "doesn't exist" on the
 * first miss. Pulled out of the App.tsx bootstrap effect as a plain async
 * function (no React, no timers beyond the injected `delay`) so the retry
 * decision — when does "not found yet" become "still materializing" versus
 * "genuinely not found" — is unit-testable without mounting the component.
 */
export async function resolveDeepLinkedTeamSharedProject(
  projectId: string,
  deps: {
    getProject: (id: string) => Promise<Project | null>;
    pullTeamSharedProjectIfAvailable: (id: string) => Promise<TeamSharedProjectPullOutcome>;
    delay: (ms: number) => Promise<void>;
    retryAttempts?: number;
    retryDelayMs?: number;
    isCancelled?: () => boolean;
  },
): Promise<DeepLinkedProjectResolution> {
  const attempts = deps.retryAttempts ?? DEEP_LINK_TEAM_SHARE_RETRY_ATTEMPTS;
  const retryDelayMs = deps.retryDelayMs ?? DEEP_LINK_TEAM_SHARE_RETRY_DELAY_MS;
  const isCancelled = () => deps.isCancelled?.() ?? false;
  let everConfirmedTeamShared = false;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) {
      await deps.delay(retryDelayMs);
      if (isCancelled()) return { kind: 'still-materializing' };
    }
    const project = await deps.getProject(projectId).catch(() => null);
    if (isCancelled()) return { kind: 'still-materializing' };
    if (project) return { kind: 'found', project };
    const { isTeamShared, pulled } = await deps.pullTeamSharedProjectIfAvailable(projectId);
    if (isCancelled()) return { kind: 'still-materializing' };
    if (isTeamShared) everConfirmedTeamShared = true;
    if (pulled) {
      const pulledProject = await deps.getProject(projectId).catch(() => null);
      if (isCancelled()) return { kind: 'still-materializing' };
      if (pulledProject) return { kind: 'found', project: pulledProject };
    }
  }
  return everConfirmedTeamShared ? { kind: 'still-materializing' } : { kind: 'not-found' };
}

export async function hydrateReadyTeamProject(
  projectId: string,
  workspaceId: string,
  deps: {
    getWorkspaceContext: () => WorkspaceCollabContext | null;
    listWorkspaceProjects: (
      context: WorkspaceCollabContext,
    ) => Promise<WorkspaceProjectSummary[]>;
    onReady?: (project: Project, context: WorkspaceCollabContext) => void;
    applyProject: (project: Project) => void;
  },
): Promise<Project | null> {
  const initialContext = deps.getWorkspaceContext();
  if (
    !initialContext ||
    initialContext.workspaceType !== 'team' ||
    initialContext.workspaceId !== workspaceId ||
    initialContext.memberStatus !== 'active' ||
    initialContext.lifecycleState !== 'active'
  ) {
    return null;
  }
  const contextMatches = () => {
    const context = deps.getWorkspaceContext();
    return Boolean(
      context &&
      context.workspaceType === 'team' &&
      context.workspaceId === initialContext.workspaceId &&
      context.workspaceMemberId === initialContext.workspaceMemberId &&
      context.memberStatus === 'active' &&
      context.lifecycleState === 'active' &&
      (context.teamId ?? context.workspaceId) ===
        (initialContext.teamId ?? initialContext.workspaceId)
    );
  };
  const summaries = await deps.listWorkspaceProjects(initialContext).catch(() => []);
  if (!contextMatches()) return null;
  const summary = summaries.find((candidate) =>
    candidate.id === projectId &&
    candidate.project.id === projectId
  );
  const hasMaterializedTeamBinding = Boolean(
    summary &&
    summary.workspaceId === workspaceId &&
    summary.project.workspaceId === workspaceId &&
    summary.visibility === 'team' &&
    summary.resourceState === 'active' &&
    summary.cloudTombstonedAt == null &&
    summary.currentUserAccess.canOpen === true &&
    typeof summary.resourceHubResourceId === 'string' &&
    summary.resourceHubResourceId.trim() &&
    summary.syncState === 'synced'
  );
  if (!summary || !hasMaterializedTeamBinding) return null;
  deps.onReady?.(summary.project, initialContext);
  deps.applyProject(summary.project);
  return summary.project;
}

export function App() {
  // AppEntry loads the workbench only after LoginGate confirms authentication.
  return (
    <IframeKeepAliveProvider>
      <WorkspaceMemberDirectoryPreloader />
      <AppInner />
    </IframeKeepAliveProvider>
  );
}

function readHomeFolderContextWorkspaceId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem('od:home-folder-context');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { workspaceId?: unknown };
    return typeof parsed.workspaceId === 'string' && parsed.workspaceId.trim()
      ? parsed.workspaceId
      : null;
  } catch {
    return null;
  }
}

function clearHomeFolderContext(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem('od:home-folder-context');
  } catch {
    // localStorage may be unavailable; the in-memory refresh below still runs.
  }
  window.dispatchEvent(new Event('od:folder-context-changed'));
}

function AppInner() {
  const modelConnections = useModelConnections();
  const { username, lanzAccount } = useAuth();
  const { t } = useI18n();
  useDeveloperToolsUnload();
  const iframeKeepAlivePool = useIframeKeepAlivePool();
  const clientType = useMemo(() => detectClientType(), []);
  const hostPlatform = useMemo(() => getOpenDesignHost()?.client.platform, []);
  useModalWindowDragGuard();
  const workspaceContextState = useWorkspaceContext();
  const {
    context: workspaceContext,
    loading: workspaceContextLoading,
  } = workspaceContextState;
  const currentWorkspaceIdentity = workspaceIdentityCacheKey(workspaceContext);
  const workspaceAccountGeneration = currentWorkspaceAccountGeneration();
  // Task views remount on navigation, but an open tab keeps its own layout.
  const taskTabLayouts = useMemo(
    () => new Map<string, { workspaceId: string | null; layout: ProjectWorkspaceLayout }>(),
    [workspaceAccountGeneration],
  );
  const saveTaskTabLayout = useCallback((
    projectId: string,
    workspaceId: string | null,
    layout: ProjectWorkspaceLayout,
  ) => {
    taskTabLayouts.set(projectId, { workspaceId, layout });
  }, [taskTabLayouts]);
  const taskActivityExpansion = useMemo(createTaskActivityExpansion, [workspaceAccountGeneration]);
  const taskReplyReminders = useMemo(createTaskReplyReminders, [workspaceAccountGeneration]);
  useEffect(() => () => taskReplyReminders.clear(), [taskReplyReminders]);
  const clearTaskTabState = useCallback((projectId: string) => {
    taskTabLayouts.delete(projectId);
    taskActivityExpansion.clearTask(projectId);
    taskReplyReminders.clearTask(projectId);
  }, [taskTabLayouts, taskActivityExpansion, taskReplyReminders]);
  // Catalog display state is account-scoped in addition to Workspace-scoped.
  // During an unseeded identity transition the hook intentionally retains the
  // previous context while the replacement account is resolved; a pending
  // sentinel makes that retained context unusable for display immediately.
  const currentWorkspaceCatalogIdentity = JSON.stringify(
    workspaceContextState.identityChangePending
      ? ['pending-account', workspaceAccountGeneration]
      : ['workspace-account', workspaceAccountGeneration, currentWorkspaceIdentity],
  );
  const workspaceBilling = useWorkspaceBilling();
  const workspaceContextRef = useRef<WorkspaceCollabContext | null>(null);
  const workspaceContextStateRef = useRef(workspaceContextState);
  const projectRouteWorkspaceContextRef = useRef<WorkspaceCollabContext | null>(null);
  const projectOpenWorkspaceWitnessRef = useRef<{
    projectId: string;
    projectWorkspaceId: string;
    context: WorkspaceCollabContext;
    accountGeneration: number;
  } | null>(null);
  workspaceContextRef.current = workspaceContext;
  workspaceContextStateRef.current = workspaceContextState;
  const listCurrentWorkspaceProjects = useCallback(
    (options?: { throwOnError?: boolean; workspaceView?: WorkspaceProjectListView }) => {
      const context = workspaceContextRef.current;
      return listProjects({
        ...options,
        workspaceContext: context,
        workspaceView: context ? options?.workspaceView ?? 'recent' : undefined,
      });
    },
    [],
  );
  useEffect(() => {
    const onFirstPartyExternalLink = (event: MouseEvent) => openFirstPartyExternalLinkFromClick(
      event,
      (url) => { void openExternalUrl(url); },
    );
    // React handlers append AMR attribution while the event bubbles; bridge the final URL afterwards.
    document.addEventListener('click', onFirstPartyExternalLink);
    return () => document.removeEventListener('click', onFirstPartyExternalLink);
  }, []);
  // Icon fonts whose startup fetch lost a race stay tofu forever without
  // this — see runtime/font-recovery.ts.
  useEffect(() => installFontRecovery(), []);
  // Observability marker. `apps/web/src/observability/white-screen.ts`
  // keys its "app actually mounted" success condition on this attribute
  // because the dynamic-import loading shell (`<div class="od-loading-shell">
  // Loading HiDesign…</div>`) is itself >MIN_VISIBLE_TEXT and would
  // otherwise be mistaken for a real mount. Survives subsequent render
  // crashes — once App has mounted at least once, it's no longer a white
  // screen (subsequent failures show up as `$exception`).
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-od-app-mounted', '1');
      document.querySelectorAll('.od-loading-shell').forEach((node) => node.remove());
    }
  }, []);
  const [config, setConfig] = useState<AppConfig>(() => {
    const loaded = loadConfig();
    const scoped = scopeLanzAccountConfig(loaded, username);
    if (scoped !== loaded) saveConfig(scoped);
    return scoped;
  });
  const configRef = useRef(config);
  configRef.current = config;
  const latestPersistedConfigRef = useRef(config);
  latestPersistedConfigRef.current = config;
  const settingsDraftConfigRef = useRef<AppConfig | null>(null);
  const completionFeedbackGestureConsumedRef = useRef(false);
  useEffect(() => {
    if (completionFeedbackGestureConsumedRef.current) return undefined;
    const notifications = config.notifications ?? DEFAULT_NOTIFICATIONS;
    if (!notifications.soundEnabled && !notifications.desktopEnabled) return undefined;
    return armCompletionFeedbackOnFirstGesture(notifications, ({ desktopPermission }) => {
      completionFeedbackGestureConsumedRef.current = true;
      if (
        !notifications.desktopEnabled
        || desktopPermission === null
        || desktopPermission === 'granted'
      ) return;
      // The product default expresses intent, but an unsupported/denied browser
      // permission cannot honestly remain Active. Reconcile only the desktop
      // switch; the independent completion-sound preference stays enabled.
      setConfig((previous) => {
        const previousNotifications = previous.notifications ?? DEFAULT_NOTIFICATIONS;
        if (!previousNotifications.desktopEnabled) return previous;
        const next: AppConfig = {
          ...previous,
          notifications: { ...previousNotifications, desktopEnabled: false },
        };
        latestPersistedConfigRef.current = next;
        saveConfig(next);
        return next;
      });
    });
  }, [config.notifications?.desktopEnabled, config.notifications?.soundEnabled]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Surfaced when a Home-picked working dir could not be applied to a freshly
  // created project (expired/invalid desktop token, daemon rejection). Without
  // this the failure was swallowed and the user believed their folder was in
  // effect while the project actually stayed in the managed root.
  const [workingDirError, setWorkingDirError] = useState<string | null>(null);
  const [projectCreateError, setProjectCreateError] = useState<string | null>(null);
  const [projectOpenError, setProjectOpenError] = useState<string | null>(null);
  const [deepLinkResolutionFailure, setDeepLinkResolutionFailure] = useState<{
    projectId: string;
    failure: 'missing' | 'materialization-failed' | 'access-revoked';
    restoredTab?: boolean;
  } | null>(null);
  const [deepLinkRetryRevision, setDeepLinkRetryRevision] = useState(0);
  const [settingsWelcome, setSettingsWelcome] = useState(false);
  const [settingsInitialSection, setSettingsInitialSection] = useState<SettingsSection>('execution');
  const [settingsHighlight, setSettingsHighlight] = useState<SettingsHighlight>(null);
  const [integrationInitialTab, setIntegrationInitialTab] = useState<IntegrationTab>('mcp');
  const [daemonLive, setDaemonLive] = useState(false);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [restoredComposerAgents, setRestoredComposerAgents] = useState(() => lastComposerAgents);
  const modelCheckRef = useRef<{
    promise: Promise<ModelCheckResult | null>;
    resolve: (result: ModelCheckResult | null) => void;
  } | null>(null);
  useLayoutEffect(() => {
    let resolve!: (result: ModelCheckResult | null) => void;
    const promise = new Promise<ModelCheckResult | null>((settle) => { resolve = settle; });
    modelCheckRef.current = { promise, resolve };
    return () => {
      modelCheckRef.current = null;
      resolve(null);
    };
  }, []);
  const waitForModelCheck = useCallback(() => modelCheckRef.current?.promise ?? Promise.resolve(null), []);
  const amrModelsRef = useRef<AmrModelsResponse | null>(null);
  const amrPollGenerationRef = useRef(0);
  const agentStreamRequestSeqRef = useRef(0);
  const agentStreamAbortRef = useRef<AbortController | null>(null);
  const agentFocusRefreshLastRunRef = useRef(Date.now());
  const [amrPollRestartToken, setAmrPollRestartToken] = useState(0);
  const [providerModelsCache, setProviderModelsCache] = useState<
    Record<string, ProviderModelOption[]>
  >({});
  // Functional skills (capabilities the agent invokes mid-task) — stays
  // small and lives under the Settings → Skills surface.
  const [workspaceSkills, setWorkspaceSkills] = useState<{
    identity: string;
    items: SkillSummary[];
  }>(() => ({
    identity: currentWorkspaceCatalogIdentity,
    items: [],
  }));
  // A workspace-scoped response is safe to render only under the exact
  // identity it was fetched for. The replacement read starts in an effect, so
  // clearing in that effect would still paint one frame of A's skills under B.
  // Derive the visible catalog during render instead: an identity mismatch is
  // a fail-closed empty list until B's own response commits.
  const skills =
    workspaceSkills.identity === currentWorkspaceCatalogIdentity
      ? workspaceSkills.items
      : [];
  // Design templates (rendering catalogue: decks, prototypes, image/video/
  // audio templates) — sourced from /api/design-templates and shown in the
  // EntryView Templates tab. See specs/current/skills-and-design-templates.md.
  const [designTemplates, setDesignTemplates] = useState<SkillSummary[]>([]);
  // Like skills and projects, a design-system catalog belongs to one exact
  // Workspace membership. Effects refresh after React commits, so merely
  // guarding late responses is not enough: without this render-time identity
  // check, switching A -> B paints A's systems under B until B's request
  // finishes. Fail closed during that gap; opening the picker still reuses the
  // already-loaded list instantly when the identity has not changed.
  const skillsRequestGenerationRef = useRef<Map<string, number>>(new Map());
  const [projects, setProjects] = useState<Project[]>([]);
  const [pendingProjectCreation, setPendingProjectCreation] =
    useState<PendingProjectCreation | null>(null);
  const newTaskChatEntryRef = useRef<string | null>(null);
  const [appliedProjectListWitness, setAppliedProjectListWitness] = useState<{
    scopeKey: string;
    generation: number;
    workspaceView: WorkspaceProjectListView | undefined;
    projectIds: ReadonlySet<string>;
  } | null>(null);
  const projectsRef = useRef<Project[]>(projects);
  useEffect(() => {
    const previousProjects = projectsRef.current;
    projectsRef.current = projects;
    // Eviction notifies mounted preview subscribers, so it must happen after
    // commit rather than inside a project state updater during render.
    for (const project of projects) {
      const previous = previousProjects.find((p) => p.id === project.id);
      if (
        previous
        && (
          previous.skillId !== project.skillId
          || previous.customInstructions !== project.customInstructions
        )
      ) {
        iframeKeepAlivePool.evictMatching(entry => entry.projectId === project.id
          && !entry.fileName.includes(PUBLISHED_READONLY_PREVIEW_KEY), { includeActive: true });
      }
    }
  }, [iframeKeepAlivePool, projects]);
  // Project names from another member's team-catalog row are authoritative:
  // the local mirror can carry an older real name (not only "共享项目") with a
  // newer local timestamp. Scope keys prevent a project id observed in one
  // workspace/member context from leaking its title authority into another.
  const [authoritativeProjectNames, setAuthoritativeProjectNames] = useState<
    Record<string, string>
  >({});
  const authoritativeProjectNamesRef = useRef(authoritativeProjectNames);
  authoritativeProjectNamesRef.current = authoritativeProjectNames;
  const projectNameAuthorityRequestGenerationRef = useRef<Map<string, number>>(new Map());
  const refreshTargetedProjectMetadata = useCallback(async (
    payload: Extract<WorkspaceInvalidationSsePayload, { type: 'team-projects-changed' }>,
  ) => {
    const projectId = payload.projectId;
    if (!projectId) return;
    const issuedContext = workspaceContextRef.current;
    if (!issuedContext) return;
    const issuedAccountGeneration = currentWorkspaceAccountGeneration();
    const issuedIdentity = workspaceIdentityCacheKey(issuedContext);
    const metadataRefresh = beginTeamProjectMetadataRefresh({
      accountGeneration: issuedAccountGeneration,
      context: issuedContext,
      projectId,
      event: payload,
    });
    const metadataRequestIsCurrent = () =>
      currentWorkspaceAccountGeneration() === issuedAccountGeneration
      && workspaceIdentityCacheKey(workspaceContextRef.current) === issuedIdentity
      && metadataRefresh.isLatest();
    try {
      const catalogProject = await fetchScopedTeamProjectCatalogEntry({
        context: issuedContext,
        projectId,
        force: true,
        cacheDiscriminator: metadataRefresh.cacheDiscriminator,
      });
      if (
        !catalogProject
        || !metadataRequestIsCurrent()
      ) return;
      const name = catalogProject.name?.trim();
      if (!name) return;
      setProjects((current) => {
        if (!metadataRequestIsCurrent()) return current;
        return current.map((project) =>
          project.id === projectId
          && project.workspaceId === issuedContext.workspaceId
            ? { ...project, name }
            : project
        );
      });
      if (!metadataRequestIsCurrent()) return;
      patchProjectDisplaySnapshots({
        accountGeneration: issuedAccountGeneration,
        context: issuedContext,
        patch: (projects) => projects.map((project) =>
          project.id === projectId
            ? {
                ...project,
                name,
                ...(catalogProject.metadata ? { metadata: catalogProject.metadata } : {}),
                ...(catalogProject.updatedAt !== undefined
                  ? { updatedAt: catalogProject.updatedAt }
                  : {}),
              }
            : project),
      });
      // Another member's catalog row is title authority over a stale local
      // mirror. The creator's own local row remains authoritative, but still
      // receives the exact hub-confirmed projection update above (for another
      // window/device logged into the same member).
      if (catalogProject.ownerMemberId !== issuedContext.workspaceMemberId) {
        const authorityKey = projectViewAuthorizationLifetimeKey(projectId, issuedContext);
        setAuthoritativeProjectNames((current) => {
          if (!metadataRequestIsCurrent()) return current;
          return current[authorityKey] === name
            ? current
            : { ...current, [authorityKey]: name };
        });
      }
    } catch {
      // Keep the last-good projection. Reconnect/poll performs full catch-up.
    }
  }, []);
  const refreshProjectCatalogRef = useRef<() => void>(() => {});
  const teamResourceRefreshRefs = useRef<{
    skill: (resourceId?: string) => void;
    plugin: (
      context: WorkspaceCollabContext | null,
      accountGeneration: number,
    ) => void;
    catchUp: () => void;
  }>({
    skill: () => {},
    plugin: () => {},
    catchUp: () => {},
  });
  const invalidationWorkspaceContext = workspaceContext;
  const invalidationAccountGeneration = workspaceAccountGeneration;
  const resourceStreamIdentity = JSON.stringify([
    invalidationAccountGeneration,
    workspaceIdentityCacheKey(invalidationWorkspaceContext),
  ]);
  const handleTeamResourceStreamActive = useWorkspaceSnapshotActivation({
    enabled: invalidationWorkspaceContext?.workspaceType === 'team',
    identity: resourceStreamIdentity,
    refresh: () => teamResourceRefreshRefs.current.catchUp(),
  });
  useWorkspaceInvalidation({
    'team-projects-changed': (payload) => {
      if (payload.kind === 'metadata' && payload.projectId) {
        void refreshTargetedProjectMetadata(payload);
        return;
      }
      refreshProjectCatalogRef.current();
    },
    'project-cover-changed': (payload) => {
      publishProjectCoverDigest(payload.projectId, payload.coverDigest, 'daemon');
    },
    'team-resources-changed': (payload) => {
      if (payload.resourceKind === 'skill') {
        teamResourceRefreshRefs.current.skill(payload.resourceId);
        return;
      }
      if (payload.resourceKind === 'design_system') return;
      teamResourceRefreshRefs.current.plugin(
        invalidationWorkspaceContext,
        invalidationAccountGeneration,
      );
    },
  }, {
    workspaceContext,
    onActive: handleTeamResourceStreamActive,
  });
  const [projectRunActivity, setProjectRunActivity] = useState<{
    projectId: string | null;
    active: boolean;
  }>({ projectId: null, active: false });
  const handleProjectRunActivityChange = useCallback(
    (projectId: string, active: boolean) => {
      setProjectRunActivity({ projectId, active });
    },
    [],
  );
  const pendingLocalProjectIdsRef = useRef<Set<string>>(new Set());
  const currentProjectListScope = projectListScopeKey(workspaceContext);
  const currentPendingLocalProjectScope = [
    currentWorkspaceAccountGeneration(),
    currentProjectListScope,
  ].join(':');
  const pendingLocalProjectScopeRef = useRef(currentPendingLocalProjectScope);
  const projectAuthorizationScopeRef = useRef(currentProjectListScope);
  const projectAuthorizationGenerationRef = useRef(0);
  if (projectAuthorizationScopeRef.current !== currentProjectListScope) {
    projectAuthorizationScopeRef.current = currentProjectListScope;
    projectAuthorizationGenerationRef.current += 1;
  }
  if (pendingLocalProjectScopeRef.current !== currentPendingLocalProjectScope) {
    pendingLocalProjectScopeRef.current = currentPendingLocalProjectScope;
    pendingLocalProjectIdsRef.current.clear();
  }
  const locallyDeletedProjectIdsRef = useRef<Map<string, number>>(new Map());
  const projectListMutationVersionRef = useRef(0);
  const projectRenameStatesRef = useRef<Map<string, QueuedProjectRenameState>>(new Map());
  const pendingProjectNameProjectionsRef = useRef<Map<string, PendingProjectNameProjection>>(
    new Map(),
  );
  const projectListRequestGenerationRef = useRef(0);
  const latestAppliedProjectListGenerationRef = useRef(0);
  const [templates, setTemplates] = useState<ProjectTemplate[]>([]);
  const [promptTemplates, setPromptTemplates] = useState<
    PromptTemplateSummary[]
  >([]);
  const [appVersionInfo, setAppVersionInfo] = useState<AppVersionInfo | null>(
    null,
  );


  const [daemonMediaProviders, setDaemonMediaProviders] = useState<
    AppConfig['mediaProviders'] | null
  >(null);
  const [daemonMediaProvidersFetchState, setDaemonMediaProvidersFetchState] = useState<
    'idle' | 'ok' | 'error'
  >('idle');
  const [mediaProvidersNotice, setMediaProvidersNotice] = useState<string | null>(null);
  // Per-resource loading flags. Each goes false the moment its own fetch
  // resolves so each entry-view tab can render as its data lands instead of
  // every tab waiting on the slowest endpoint (typically `/api/agents`,
  // which probes CLI versions and can take seconds on cold start). The entry
  // view picks the right flag for whichever tab the user is currently on.
  const [agentsLoading, setAgentsLoading] = useState(true);
  const [skillsLoading, setSkillsLoading] = useState(true);
  // Functional skills and design templates are two independent registry reads
  // that gate ONE loader: the EntryView must not stop spinning until both have
  // answered, or whichever tab the user is on renders an incomplete catalog as
  // if it were final. They are now read from two different places (the boot pass
  // reads templates; the workspace-keyed effect reads skills once the caller's
  // identity is known), so the pair of flags lives here rather than inside one
  // effect's closure.
  const skillRegistriesReadyRef = useRef({ functional: false, templates: false });
  const markSkillRegistryReady = useCallback((half: 'functional' | 'templates') => {
    skillRegistriesReadyRef.current[half] = true;
    const { functional, templates } = skillRegistriesReadyRef.current;
    if (functional && templates) setSkillsLoading(false);
  }, []);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [promptTemplatesLoading, setPromptTemplatesLoading] = useState(true);
  // Goes true once the daemon-persisted config (agentId/designSystemId/etc.)
  // has merged into local state. Auto-selection effects below wait on this
  // so they don't race ahead of the daemon-stored choice and overwrite it
  // with a freshly picked first-available agent.
  const [daemonConfigLoaded, setDaemonConfigLoaded] = useState(false);
  useEffect(() => {
    if (!daemonConfigLoaded) return;
    const previous = latestPersistedConfigRef.current;
    const scoped = scopeLanzAccountConfig(previous, username);
    const next = lanzAccount && lanzAccount.username.toLowerCase() === username?.toLowerCase()
      ? applyLanzAccountConfig(scoped, lanzAccount)
      : scoped;
    if (next === previous) return;
    latestPersistedConfigRef.current = next;
    saveConfig(next);
    setConfig(next);
  }, [daemonConfigLoaded, username, lanzAccount]);
  useEffect(() => {
    if (daemonConfigLoaded) void refreshModelConnections().catch(() => {});
  }, [daemonConfigLoaded, username]);
  // True only when GET /api/app-config returned a real config object. Gates
  // features that need to know the daemon-backed config has actually landed
  // rather than treating a failed/null fetch as "no preference yet".
 const [daemonAppConfigReady, setDaemonAppConfigReady] = useState(false);
  // Narrower flag dedicated to the Composio API key hydration. The key is
  // persisted by the daemon (and only reflected back via apiKeyConfigured
  // + apiKeyTail), so after a dev-server restart there is a window where
  // the dialog can render an empty Composio input even though a saved key
  // exists. Settings → Connectors uses this to render a skeleton over the
  // input + buttons instead of an empty input that the user might
  // mistake for "no key saved" — and to disable Save/Clear so a misclick
  // can't overwrite the saved state with `''` before hydration lands.
  const [composioConfigLoading, setComposioConfigLoading] = useState(true);
  const route = useRoute();
  const routeRef = useRef(route);
  routeRef.current = route;
  const layoutRouteProjectId = route.kind === 'project' ? route.projectId : null;
  useEffect(() => {
    // This hint belongs to the first creation visit, not later task opens.
    if (newTaskChatEntryRef.current !== layoutRouteProjectId) {
      newTaskChatEntryRef.current = null;
    }
  }, [layoutRouteProjectId]);
  const projectReturnRouteRef = useRef<Route>(
    route.kind === 'project' || isSettingsRoute(route) ? { kind: 'home', view: 'home' } : route,
  );
  const previousRouteForProjectReturnRef = useRef<Route>(route);
  useEffect(() => {
    const previousRoute = previousRouteForProjectReturnRef.current;
    // External tools are sibling workspace tabs, not project launch surfaces.
    // Reactivating an existing project from one must preserve the catalogue or
    // folder that originally opened the project as its Back destination.
    if (
      route.kind === 'project'
      && previousRoute.kind !== 'project'
      && previousRoute.kind !== 'external'
      && !isSettingsRoute(previousRoute)
    ) {
      projectReturnRouteRef.current = previousRoute.kind === 'new-task'
        ? parseRoute(previousRoute.sourcePath)
        : previousRoute;
    }
    previousRouteForProjectReturnRef.current = route;
  }, [route]);
  // Home is a persistent workspace surface: once it has mounted for this
  // account, keep the same React tree alive behind project/tool tabs so local
  // composer, scroll, picker, and modal state survives clicking the Home tab.
  // Reset the keep-alive boundary on account generation changes so UI state is
  // never carried across sign-in identities.
  const entryKeepAliveMountedRef = useRef(false);
  const entryKeepAliveAccountGenerationRef = useRef(workspaceAccountGeneration);
  if (entryKeepAliveAccountGenerationRef.current !== workspaceAccountGeneration) {
    entryKeepAliveAccountGenerationRef.current = workspaceAccountGeneration;
    entryKeepAliveMountedRef.current = false;
  }
  const settingsReturnTargetRef = useRef<SettingsReturnTarget | null>(null);
  const settingsTabsRightInsetRef = useRef('');
  const settingsPageActive = isSettingsRoute(route);
  useEffect(() => {
    if (settingsPageActive) return;
    settingsReturnTargetRef.current = null;
    settingsDraftConfigRef.current = null;
  }, [settingsPageActive]);
  const workspaceProjectView = workspaceProjectListViewForRoute(route);
  // Read-only mirror for the boot effect. The boot pass needs to know which
  // project list to seed, but it must NOT restart when that answer changes:
  // see the "boot is a one-shot" note on the bootstrap effect below. A
  // dedicated effect already re-lists projects whenever the view or the
  // workspace changes, so nothing is lost by the boot pass not reacting.
  const workspaceProjectViewRef = useRef(workspaceProjectView);
  workspaceProjectViewRef.current = workspaceProjectView;
  // `listCurrentWorkspaceProjects` already collapses `workspaceView` to
  // `undefined` when there is no resolved `workspaceContext` (see its
  // `context ? options?.workspaceView ?? 'recent' : undefined` above), so the
  // request it sends never actually varies by home tab outside a workspace.
  // But the raw route-derived `workspaceProjectView` still changes string
  // value on every 最近/全部/草稿 tab switch, and that alone is enough to
  // re-run the effect below (dependency arrays compare the value passed in,
  // not what the callback does with it) — re-fetching the identical list on
  // every click. Mirror the callback's own collapse here so the effect's
  // dependency is stable outside a workspace, matching the fetch it triggers.
  const effectiveWorkspaceProjectView = workspaceContext ? workspaceProjectView : undefined;
  const projectDisplayAccountGeneration = currentWorkspaceAccountGeneration();
  const currentProjectDisplayKey = projectDisplaySnapshotKey({
    accountGeneration: projectDisplayAccountGeneration,
    context: workspaceContext,
    view: effectiveWorkspaceProjectView,
  });
  // Display snapshots are deliberately separate from authorization. They may
  // prevent a warm view from flashing a loader, but every network read and
  // mutation still carries the current request's independently verified
  // Workspace context. An exact account/workspace/member+view hit is safe to
  // render while it revalidates; any other identity is cleared before paint.
  const projectListScopeRef = useRef(currentProjectListScope);
  const projectDisplayKeyRef = useRef(currentProjectDisplayKey);
  if (projectDisplayKeyRef.current !== currentProjectDisplayKey) {
    const leftAResolvedWorkspace =
      projectListScopeRef.current !== UNRESOLVED_PROJECT_LIST_SCOPE;
    const snapshot = readProjectDisplaySnapshot(currentProjectDisplayKey);
    // A create/import is immediately projected into `projects`, but opening
    // that project changes the list projection from Home's `recent` to `all`.
    // An older exact-scope `all` snapshot must not erase the pending local row:
    // ProjectView can keep rendering from its route snapshot, while later
    // rename callbacks then have no list row to update and Back restores the
    // stale Home cards. Personal creates belong to recent/all/drafts; Team is
    // intentionally excluded until the share mutation is authoritative.
    const pendingProjects = effectiveWorkspaceProjectView === 'team'
      ? []
      : projects.filter((project) =>
          pendingLocalProjectScopeRef.current === currentPendingLocalProjectScope
          && pendingLocalProjectIdsRef.current.has(project.id)
          && (
            workspaceContext === null
              ? project.workspaceId == null
              : project.workspaceId === workspaceContext.workspaceId
          ));
    projectListScopeRef.current = currentProjectListScope;
    projectDisplayKeyRef.current = currentProjectDisplayKey;
    if (snapshot) {
      const snapshotIds = new Set(snapshot.projects.map((project) => project.id));
      const preserved = pendingProjects.filter((project) => !snapshotIds.has(project.id));
      setProjects(preserved.length > 0 ? [...preserved, ...snapshot.projects] : snapshot.projects);
      setProjectsLoading(false);
    } else if (leftAResolvedWorkspace) {
      setProjects(pendingProjects);
      setProjectsLoading(true);
    }
  }
  const projectScopeRefreshMountedRef = useRef(false);
  const analytics = useAnalytics();

  // Single-flight guard for `/api/agents?stream=1`: beginning a new request
  // physically aborts the previous stream, not just invalidates its
  // callbacks. Stacked live streams are what deadlocked the packaged app —
  // each navigation/focus refresh opened another slow cold-probe stream,
  // and once they pinned every upstream connection slot the whole od://
  // proxy starved (see apps/packaged/src/index.ts ignore-connections-limit
  // note for the other half of that fix).
  const beginAgentStreamRequest = useCallback(() => {
    agentStreamAbortRef.current?.abort();
    agentStreamAbortRef.current = new AbortController();
    agentStreamRequestSeqRef.current += 1;
    return agentStreamRequestSeqRef.current;
  }, []);

  const isCurrentAgentStreamRequest = useCallback((requestId: number) => {
    return agentStreamRequestSeqRef.current === requestId;
  }, []);

  const restartAmrPolling = useCallback(() => {
    amrPollGenerationRef.current += 1;
    setAmrPollRestartToken((current) => current + 1);
  }, []);

  // v2 schema removed the standalone `app_launch` event; the initial
  // page_view fires from each top-level page surface (home / projects /
  // automations / plugins / design_systems / integrations) instead.
  // `detectClientType` still feeds analytics identity via the provider.
  void detectClientType;

  const rememberLocalProject = useCallback((projectId: string) => {
    pendingLocalProjectIdsRef.current.add(projectId);
    locallyDeletedProjectIdsRef.current.delete(projectId);
    projectListMutationVersionRef.current += 1;
    const context = workspaceContextRef.current;
    if (context) {
      markProjectDisplaySnapshotsDirty({
        accountGeneration: currentWorkspaceAccountGeneration(),
        context,
      });
    }
  }, []);

  const handleTeamProjectContentReady = useCallback(async (
    projectId: string,
    workspaceId: string,
    workspaceMemberId: string,
  ): Promise<boolean> => {
    if (workspaceContextRef.current?.workspaceMemberId !== workspaceMemberId) {
      return false;
    }
    const project = await hydrateReadyTeamProject(projectId, workspaceId, {
      getWorkspaceContext: () => workspaceContextRef.current,
      listWorkspaceProjects: (context) =>
        listWorkspaceProjectSummaries({
          context,
          workspaceView: 'team',
          throwOnError: true,
        }),
      onReady: (_project, context) => {
        invalidateProjectFilesCache(projectId, context);
      },
      applyProject: (project) => {
        rememberLocalProject(projectId);
        setProjects((current) => [
          project,
          ...current.filter((candidate) => candidate.id !== projectId),
        ]);
      },
    });
    return project != null;
  }, [rememberLocalProject]);

  const clearLocalProject = useCallback((projectId: string, options?: { deleted?: boolean }) => {
    pendingLocalProjectIdsRef.current.delete(projectId);
    projectListMutationVersionRef.current += 1;
    if (options?.deleted) {
      locallyDeletedProjectIdsRef.current.set(
        projectId,
        projectListMutationVersionRef.current,
      );
    }
  }, []);

  const beginProjectListRequest = useCallback((
    workspaceView: WorkspaceProjectListView | undefined,
  ): ProjectListRequest => {
    projectListRequestGenerationRef.current += 1;
    const issuedContext = workspaceContextRef.current;
    const accountGeneration = currentWorkspaceAccountGeneration();
    const effectiveView = issuedContext ? workspaceView ?? 'recent' : undefined;
    return {
      generation: projectListRequestGenerationRef.current,
      mutationVersion: projectListMutationVersionRef.current,
      accountGeneration,
      scopeKey: projectListScopeKey(issuedContext),
      displayKey: projectDisplaySnapshotKey({
        accountGeneration,
        context: issuedContext,
        view: effectiveView,
      }),
      workspaceView: effectiveView,
    };
  }, []);

  const reconcileFetchedProjects = useCallback((list: Project[], request: ProjectListRequest) => {
    if (
      request.accountGeneration !== currentWorkspaceAccountGeneration()
      || request.scopeKey !== projectListScopeKey(workspaceContextRef.current)
    ) {
      return false;
    }
    const projectedList = list.map((project) => {
      const key = JSON.stringify([
        request.accountGeneration,
        request.scopeKey,
        project.id,
      ]);
      const pending = pendingProjectNameProjectionsRef.current.get(key);
      if (!pending) return project;
      if (
        pending.confirmed
        && request.mutationVersion >= pending.mutationVersion
      ) {
        // A request issued after the local mutation settled is authoritative,
        // even when another tab has already committed a newer name. The fence
        // only protects requests that were already in flight when the local
        // optimistic rename began; keeping it past the first post-write read
        // would permanently hide later remote renames.
        pendingProjectNameProjectionsRef.current.delete(key);
        return project;
      }
      return {
        ...project,
        name: pending.project.name,
        metadata: pending.project.metadata,
        updatedAt: Math.max(project.updatedAt, pending.project.updatedAt),
      };
    });
    const pendingLocalProjectIds = pendingLocalProjectIdsRef.current;
    const locallyDeletedProjectIds = locallyDeletedProjectIdsRef.current;
    const fetchedIds = new Set(projectedList.map((project) => project.id));
    if (request.generation < latestAppliedProjectListGenerationRef.current) {
      const visibleList =
        locallyDeletedProjectIds.size > 0
          ? projectedList.filter((project) => !locallyDeletedProjectIds.has(project.id))
          : projectedList;
      if (visibleList.length === 0) return false;
      const hydratableProjects = visibleList.filter(
        (project) =>
          pendingLocalProjectIds.has(project.id),
      );
      if (hydratableProjects.length === 0) return false;
      const hydratableById = new Map(
        hydratableProjects.map((project) => [project.id, project]),
      );
      for (const project of hydratableProjects) {
        pendingLocalProjectIds.delete(project.id);
      }
      setProjects((current) => {
        let changed = false;
        const currentIds = new Set<string>();
        const next = current.map((project) => {
          currentIds.add(project.id);
          const hydrated = hydratableById.get(project.id);
          if (!hydrated) return project;
          changed = true;
          hydratableById.delete(project.id);
          return hydrated;
        });
        for (const project of hydratableById.values()) {
          if (currentIds.has(project.id)) continue;
          changed = true;
          next.push(project);
        }
        return changed ? next : current;
      });
      return true;
    }
    latestAppliedProjectListGenerationRef.current = request.generation;
    setAppliedProjectListWitness({
      scopeKey: request.scopeKey,
      generation: request.generation,
      workspaceView: request.workspaceView,
      projectIds: fetchedIds,
    });
    for (const id of fetchedIds) pendingLocalProjectIds.delete(id);
    for (const [id, deletedAtMutationVersion] of locallyDeletedProjectIds) {
      if (
        request.mutationVersion >= deletedAtMutationVersion
        && !fetchedIds.has(id)
      ) {
        locallyDeletedProjectIds.delete(id);
      }
    }
    const activeDeletedProjectIds = new Set(locallyDeletedProjectIds.keys());
    const visibleList =
      activeDeletedProjectIds.size > 0
        ? projectedList.filter((project) => !activeDeletedProjectIds.has(project.id))
        : projectedList;
    const visibleFetchedIds =
      activeDeletedProjectIds.size > 0
        ? new Set(visibleList.map((project) => project.id))
        : fetchedIds;
    writeProjectDisplaySnapshot({
      accountGeneration: request.accountGeneration,
      context: workspaceContextRef.current,
      view: request.workspaceView,
    }, visibleList);
    setProjects((current) => {
      const preserved = current.filter(
        (project) =>
          pendingLocalProjectIds.has(project.id) &&
          !visibleFetchedIds.has(project.id) &&
          !activeDeletedProjectIds.has(project.id),
      );
      return preserved.length > 0 ? [...preserved, ...visibleList] : visibleList;
    });
    return true;
  }, []);

  // Propagate the Privacy toggle through to PostHog without a reload —
  // posthog-js's opt_out_capturing flips a localStorage flag that makes
  // every subsequent capture() a no-op. When the user opts back in we
  // call opt_in_capturing to resume.
  useEffect(() => {
    analytics.setConsent(config.telemetry?.metrics === true);
  }, [analytics.setConsent, config.telemetry?.metrics]);

  // Sync PostHog's distinct_id with the anonymous installationId, both on
  // first opt-in (when the daemon stamps a fresh id) and on Delete-my-data
  // rotation (when PrivacySection.tsx generates a new one). posthog-js
  // caches the previous id in localStorage; identify() alone would stitch
  // the two ids together, so applyIdentity() does reset() first to
  // guarantee the new session is fully decoupled from the deleted one.
  useEffect(() => {
    if (config.telemetry?.metrics !== true) return;
    analytics.setIdentity(config.installationId ?? null);
  }, [analytics.setIdentity, config.installationId, config.telemetry?.metrics]);

  // App-level AMR sign-in state — declared here because the configure
  // globals effect below reads it; the sync effects live next to the
  // other AMR plumbing further down.
  const [amrLoginStatus, setAmrLoginStatus] = useState<VelaLoginStatus | null>(null);
  // Inline AMR auth can invalidate the caller identity and intentionally tear
  // down ProjectView before the login poll reports success. Keep only the
  // exact failed-turn continuation above that authorization lifetime; the
  // fresh ProjectView must prove the same route + Workspace authority before
  // it may consume this one-shot retry.
  const [amrAuthRetryContinuation, setAmrAuthRetryContinuation] =
    useState<AmrAuthRetryContinuation | null>(null);
  const amrAuthRetryContinuationRef = useRef<AmrAuthRetryContinuation | null>(null);
  const clearAmrAuthRetryContinuation = useCallback((expected?: AmrAuthRetryContinuation) => {
    if (expected && amrAuthRetryContinuationRef.current !== expected) return;
    amrAuthRetryContinuationRef.current = null;
    setAmrAuthRetryContinuation(null);
  }, []);
  const armAmrAuthRetryContinuation = useCallback((
    input: Omit<AmrAuthRetryContinuation, 'accountIdAtArm' | 'createdAtMs'>,
  ) => {
    const next: AmrAuthRetryContinuation = {
      ...input,
      accountIdAtArm:
        isAmrSessionAuthenticated(amrLoginStatusRef.current)
          ? amrLoginStatusRef.current?.user?.id ?? null
          : null,
      createdAtMs: Date.now(),
    };
    amrAuthRetryContinuationRef.current = next;
    setAmrAuthRetryContinuation(next);
  }, []);
  const consumeAmrAuthRetryContinuation = useCallback((
    expected: AmrAuthRetryContinuation,
  ): boolean => {
    if (amrAuthRetryContinuationRef.current !== expected) return false;
    clearAmrAuthRetryContinuation(expected);
    return true;
  }, [clearAmrAuthRetryContinuation]);
  useEffect(() => {
    if (!amrAuthRetryContinuation) return;
    const remainingMs =
      amrAuthRetryContinuation.createdAtMs
      + AMR_AUTH_RETRY_CONTINUATION_TTL_MS
      - Date.now();
    if (remainingMs <= 0) {
      clearAmrAuthRetryContinuation(amrAuthRetryContinuation);
      return;
    }
    const timeout = window.setTimeout(() => {
      clearAmrAuthRetryContinuation(amrAuthRetryContinuation);
    }, remainingMs);
    return () => window.clearTimeout(timeout);
  }, [amrAuthRetryContinuation, clearAmrAuthRetryContinuation]);
  // Child surfaces report status snapshots, not login events. Deduplicate the
  // signed-in transition here: restarting the model poll for every Settings
  // snapshot updates `agents`, which makes Settings fetch status again and
  // creates a status -> models -> agents request loop.
  const amrLoginStatusRef = useRef<VelaLoginStatus | null>(null);
  const applyAmrLoginStatus = useCallback((
    status: VelaLoginStatus,
    options: { forceModelRefresh?: boolean; restartOnSignIn?: boolean } = {},
  ) => {
    const previousStatus = amrLoginStatusRef.current;
    const wasLoggedIn = isAmrSessionAuthenticated(previousStatus);
    const isLoggedIn = isAmrSessionAuthenticated(status);
    const pendingRetry = amrAuthRetryContinuationRef.current;
    const accountChangedWhileAuthorizing = Boolean(
      pendingRetry
      && (
        (wasLoggedIn && !isLoggedIn)
        || (
          isLoggedIn
          && pendingRetry.accountIdAtArm !== null
          && status.user?.id !== pendingRetry.accountIdAtArm
        )
      )
    );
    if (accountChangedWhileAuthorizing && pendingRetry) {
      clearAmrAuthRetryContinuation(pendingRetry);
    }
    amrLoginStatusRef.current = status;
    setAmrLoginStatus(status);
    const currentRoute = routeRef.current;
    if (
      pendingRetry
      && !accountChangedWhileAuthorizing
      && isLoggedIn
      && status.user?.id
      && (
        pendingRetry.accountIdAtArm === null
        || pendingRetry.accountIdAtArm === status.user.id
      )
      && currentRoute.kind === 'home'
      && currentRoute.view === 'settings'
    ) {
      // The Settings page intentionally unmounts ProjectView while AMR login
      // completes. Return only to the exact failed conversation carried by the
      // App-owned continuation; the fresh ProjectView must still prove its
      // persisted Workspace authority before ChatPane may consume the retry.
      settingsReturnTargetRef.current = null;
      navigate({
        kind: 'project',
        projectId: pendingRetry.projectId,
        conversationId: pendingRetry.conversationId,
        fileName: null,
      }, { replace: true });
    }
    if (
      isLoggedIn
      && (
        options.forceModelRefresh === true
        || (options.restartOnSignIn === true && !wasLoggedIn)
      )
    ) {
      restartAmrPolling();
    }
  }, [clearAmrAuthRetryContinuation, restartAmrPolling]);

  // Tab-scope identity key, fed to WorkspaceTabsBar so it can close every open
  // tab down to a single fresh Home tab whenever the caller's identity
  // changes — signing out, signing in as a different account, switching
  // workspace, or simply never having signed into AMR at all are each their
  // own scope, and a tab opened under one must not silently keep pointing at
  // a project/section the next identity has no standing to see (see
  // WorkspaceTabsBar's own doc, and deriveTabIdentityScope's, for the full
  // design rationale — notably why the workspace half of the key LATCHES
  // across a null `workspaceContext` instead of reacting to it directly, and
  // why `workspaceContextLoading` must ride along: on every fresh boot
  // (first load OR a plain refresh) `amrLoginStatus` and `workspaceContext`
  // resolve on independent timers, and without the loading flag the
  // in-between "logged in, workspace context not landed yet" tick reads as a
  // confirmed no-workspace baseline — so the real workspace context landing a
  // beat later looks exactly like a workspace switch and bounces a team
  // member's own deep-linked/refreshed project back to Home).
  const tabScopeWorkspaceIdRef = useRef<string>('none');
  const tabScopeAccountIdRef = useRef<string>(UNSET_ACCOUNT_BUCKET);
  const {
    scopeKey: identityScopeKey,
    nextWorkspaceBucket: nextTabScopeWorkspaceId,
    nextAccountBucket: nextTabScopeAccountId,
  } = deriveTabIdentityScope({
    amrLoginStatus,
    workspaceContext,
    workspaceContextLoading,
    previousWorkspaceBucket: tabScopeWorkspaceIdRef.current,
    previousAccountBucket: tabScopeAccountIdRef.current,
  });
  tabScopeWorkspaceIdRef.current = nextTabScopeWorkspaceId;
  tabScopeAccountIdRef.current = nextTabScopeAccountId;

  // v2 analytics requires every event to carry the configure-state
  // triplet (has_available_configure_cli / configure_type /
  // configure_availability). We push it into the PostHog global register
  // whenever the user's execution-mode config or the detected agent list
  // changes; the next capture inherits the fresh values, so dashboards
  // can segment by execution setup without per-helper boilerplate.
  //
  // Gated on `agentsLoading` so the cold-start probe (`fetchAgentsStream()`
  // lands asynchronously after this effect's first run) does not stamp
  // the first home/projects/plugins page_view with
  // has_available_configure_cli=false / configure_availability=unavailable
  // on machines that DO have an installed CLI. While the probe is in
  // flight we leave the boot defaults ('unknown'/'unknown') in place,
  // matching what the helper would return for an empty agent list with
  // no mode pinned.
  useEffect(() => {
    if (agentsLoading) return;
    const byokConfigured = (() => {
      const protocols = config.apiProtocolConfigs;
      if (!protocols) return Boolean(config.apiKey?.trim());
      return Object.values(protocols).some(
        (cfg) => Boolean(cfg?.apiKey?.trim()),
      );
    })();
    const globals = deriveConfigureGlobals({
      mode: config.mode,
      agentId: config.agentId,
      agents: agents.map((a) => ({ id: a.id, available: a.available })),
      byokConfigured,
      amrAuthorized: isAmrSessionAuthenticated(amrLoginStatus),
    });
    analytics.setConfigureGlobals(globals);
  }, [
    analytics.setConfigureGlobals,
    agentsLoading,
    amrLoginStatus,
    config.mode,
    config.agentId,
    config.apiKey,
    config.apiProtocolConfigs,
    agents,
  ]);

  // Stamp the app appearance onto the <html> element so CSS variables pick it
  // up. The theme itself is a constant (light-only), but the accent still comes
  // from config, and the stamp must be re-applied whenever that changes.
  // useLayoutEffect (vs useEffect) fires before the browser paints, so no
  // 1-frame flash. Safe here because the component tree is ssr:false.
  useLayoutEffect(() => {
    applyAppearanceToDocument({ accentColor: config.accentColor });
  }, [config.accentColor]);

  // Tell the daemon what the user is currently looking at, so the MCP
  // server can surface it as `get_active_context` to a coding agent in
  // another repo. Best-effort fire-and-forget; the daemon holds it in
  // memory with a short TTL and the MCP layer falls back to
  // {active:false} if this hasn't run.
  const activeProjectId = route.kind === 'project' ? route.projectId : null;
  const activeFileName = route.kind === 'project' ? route.fileName : null;
  // While a project route is active, background home-surface thumbnail
  // documents must not compete with the project's own foreground reads; the
  // card-click handler suspends the gate synchronously and this effect keeps
  // it authoritative for every other entry path (deep links, quick switcher)
  // and resumes it when the user returns home (Batch A §4.2).
  useEffect(() => {
    if (route.kind === 'project') suspendThumbnailLoads();
    else resumeThumbnailLoads();
  }, [route.kind]);
  // Gate the privacy banner on three things:
  //   1. Daemon config has hydrated (privacyDecisionAt is daemon-owned).
  //   2. The user has not yet made a privacy decision.
  //   3. Onboarding is complete (Skip and design-system creation both flip
  //      onboardingCompleted to true; see handleCompleteOnboarding wiring).
  // Once onboarding is done the banner is allowed on any route — including
  // the project view the design-system finish path drops the user into, so
  // they can read and acknowledge the disclosure while the first generation
  // is running. Settings is irrelevant to visibility; the banner sits above
  // the modal-backdrop layer in index.css so opening Settings does not hide
  // it.
  const showPrivacyConsent =
    daemonConfigLoaded &&
    config.privacyDecisionAt == null &&
    config.onboardingCompleted === true;
  useEffect(() => {
    const body = activeProjectId
      ? { projectId: activeProjectId, fileName: activeFileName }
      : { active: false };
    fetch('/api/active', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => {
      // Daemon down or transient network — not worth surfacing.
    });
  }, [activeProjectId, activeFileName]);

  useEffect(() => {
    if (!daemonLive) return;
    let cancelled = false;
    let timer: number | null = null;
    const pollGeneration = amrPollGenerationRef.current + 1;
    amrPollGenerationRef.current = pollGeneration;
    const pollDelayMs = 1_000;
    const maxPresetPolls = 10;
    let presetPolls = 0;

    const applyAmrModels = async () => {
      const result = await fetchAmrModels();
      if (
        cancelled ||
        amrPollGenerationRef.current !== pollGeneration ||
        !result ||
        !Array.isArray(result.models) ||
        result.models.length === 0
      ) {
        return;
      }
      amrModelsRef.current = result;
      setAgents((current) => mergeAmrModelsIntoAgents(current, result));
      const shouldPollPreset =
        result.source === 'preset' &&
        !result.remoteError &&
        presetPolls < maxPresetPolls;
      if (shouldPollPreset) {
        presetPolls += 1;
        timer = window.setTimeout(() => {
          void applyAmrModels();
        }, pollDelayMs);
      }
    };

    void applyAmrModels();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [amrPollRestartToken, daemonLive]);

  // App-level AMR sign-in state. Feeds two analytics globals: the
  // `amr` configure_type bucket (deriveConfigureGlobals below) and the
  // `user_id` public param (the AMR account id is the only join key
  // between this PostHog project and the AMR-side one). Child surfaces
  // push status changes up via onAmrLoginStatusChange; the global
  // AMR_LOGIN_STATUS_EVENT covers logins finishing in surfaces that
  // unmounted before their poll settled.
  useEffect(() => {
    let cancelled = false;
    const sync = async (
      options: { refresh?: boolean } = {},
      restartOnSignIn = false,
    ) => {
      const status = await fetchVelaLoginStatus(options);
      if (!cancelled && status) {
        applyAmrLoginStatus(status, {
          forceModelRefresh: options.refresh === true,
          restartOnSignIn,
        });
      }
    };
    void sync();
    const onStatusEvent = (event: Event) => {
      if (amrLoginStatusEventReason(event) === 'login-canceled') {
        clearAmrAuthRetryContinuation();
      }
      void sync({}, true);
    };
    const onReturnToApp = () => {
      if (document.visibilityState === 'hidden') return;
      void sync({ refresh: true });
    };
    window.addEventListener(AMR_LOGIN_STATUS_EVENT, onStatusEvent);
    window.addEventListener('focus', onReturnToApp);
    document.addEventListener('visibilitychange', onReturnToApp);
    return () => {
      cancelled = true;
      window.removeEventListener(AMR_LOGIN_STATUS_EVENT, onStatusEvent);
      window.removeEventListener('focus', onReturnToApp);
      document.removeEventListener('visibilitychange', onReturnToApp);
    };
  }, [applyAmrLoginStatus, clearAmrAuthRetryContinuation, daemonLive]);

  useEffect(() => {
    analytics.setUserId(
      isAmrSessionAuthenticated(amrLoginStatus) ? amrLoginStatus?.user?.id ?? null : null,
    );
  }, [analytics.setUserId, amrLoginStatus]);

  const handleAmrLoginStatusChange = useCallback((status: VelaLoginStatus | null) => {
    if (status) applyAmrLoginStatus(status, { restartOnSignIn: true });
  }, [applyAmrLoginStatus]);

  useEffect(() => {
    const usesOpenDesignCloud =
      config.mode === 'daemon'
      && config.agentId === AMR_AGENT_ID;
    const cloudIdentityRejected =
      workspaceContextState.failure === 'reauth-required'
      || (
        usesOpenDesignCloud
        && (
          amrLoginStatus?.loggedIn === false
          || amrLoginStatus?.sessionState === 'reauth_required'
        )
      );
    if (!cloudIdentityRejected) return;
    // Onboarding is the entry flow, not a passive reauthentication surface.
    // Keep completed users on their current workspace so an expired credential
    // can recover inline instead of replacing a running project with onboarding.
    if (config.onboardingCompleted === true) return;
    if (route.kind === 'home' && route.view === 'onboarding') return;
    navigate({ kind: 'home', view: 'onboarding' }, { replace: true });
  }, [
    amrLoginStatus,
    config.agentId,
    config.mode,
    config.onboardingCompleted,
    route,
    workspaceContextState.failure,
  ]);

  // Centralized workspace context switching: /team/xxx views use the team
  // workspace context, and /new-task follows the project selected in the
  // composer picker. Every other route reverts to the personal workspace
  // context. This runs at the app level (not just inside EntryShell) so it
  // also fires for non-home routes like /community — the context switches
  // underneath, but the route itself never changes.
  const workspaceRoute = route.kind === 'new-task' ? parseRoute(route.sourcePath) : route;
  const routeTeamId = workspaceRoute.kind === 'home' ? workspaceRoute.teamId : undefined;
  const isTeamRoute =
    workspaceRoute.kind === 'home' && (workspaceRoute.view === 'team-space' || workspaceRoute.view === 'team-folder');
  // Track whether the folder-context stash (set by the team "New Project"
  // button) still names a team workspace. While it does, the workspace
  // context must stay on the team so the project is created and run under
  // the correct authority. Once the stash is cleared (project created or
  // user dismisses the folder tag), the effect re-runs and reverts to the
  // default workspace.
  const [folderContextWorkspaceId, setFolderContextWorkspaceId] = useState<
    string | null
  >(readHomeFolderContextWorkspaceId);
  useEffect(() => {
    function sync() {
      setFolderContextWorkspaceId(readHomeFolderContextWorkspaceId());
    }
    sync();
    window.addEventListener('storage', sync);
    window.addEventListener('od:folder-context-changed', sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener('od:folder-context-changed', sync);
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    // Skip the switch to the default workspace while the folder-context
    // stash still names a team workspace (team "New Project" flow).
    // Once the stash is cleared, the effect re-runs via the state
    // dependency and reverts to the default workspace.
    if (!isTeamRoute && folderContextWorkspaceId && route.kind !== 'new-task') return;
    const targetWorkspaceId = route.kind === 'new-task'
      ? folderContextWorkspaceId
      : isTeamRoute ? routeTeamId : null;
    if (targetWorkspaceId && readVerifiedWorkspaceSelection(targetWorkspaceId)) return;
    void (async () => {
      try {
        const body = await readWorkspaceDirectoryForCurrentGeneration();
        if (cancelled) return;
        const target = targetWorkspaceId
          ? body.items?.find((item) => item.workspaceId === targetWorkspaceId)
          : body.items?.find((item) => item.isDefaultTeam === true);
        if (!target || cancelled) return;
        const activeRes = await fetch('/api/workspace/active', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            workspaceId: target.workspaceId,
            workspaceMemberId: target.workspaceMemberId,
          }),
        });
        if (cancelled) return;
        if (activeRes.ok) {
          const activeBody = await activeRes.json() as WorkspaceActiveResponse;
          if (!cancelled && activeBody?.context) {
            notifyWorkspaceContextRefresh({ context: activeBody.context });
          }
        }
      } catch {
        // Context switch failed; the previous context remains active.
      }
    })();
    return () => { cancelled = true; };
  }, [isTeamRoute, routeTeamId, folderContextWorkspaceId, route.kind]);

  // Bootstrap — detect daemon, then fan out independent fetches so each
  // entry-view tab can render the moment its own data lands. Earlier this
  // was one Promise.all behind a global "Loading workspace…" placeholder,
  // which made the slowest endpoint (typically `/api/agents` on cold start)
  // gate every tab including the ones that don't need agents at all.
  //
  // Boot is a ONE-SHOT: every dependency below is a stable callback, so this
  // runs once per app launch and never again. That is load-bearing, not
  // incidental — this pass owns the first-run onboarding routing decision and
  // rewrites the merged config back to localStorage + the daemon. Re-running it
  // on navigation replays both: a user is re-judged against a config read that
  // may lag their own completion, and gets bounced into the first-run flow they
  // already finished. Anything route- or workspace-derived that boot needs must
  // be read through a ref (see `workspaceProjectViewRef`), and anything that
  // must react to those changes belongs in its own effect.
  useEffect(() => {
    let cancelled = false;
    let effectAgentStreamAbort: AbortController | null = null;
    (async () => {
      const alive = await daemonIsLive();
      if (cancelled) return;
      setDaemonLive(alive);
      if (!alive) {
        // No daemon — clear every loading flag so empty states render
        // instead of the entry view sitting on indefinite spinners.
        setAgentsLoading(false);
        setSkillsLoading(false);
        setProjectsLoading(false);
        setPromptTemplatesLoading(false);
        setDaemonConfigLoaded(true);
        setDaemonAppConfigReady(false);
        // Composio hydration also depends on the daemon. With no daemon
        // we just keep whatever localStorage already held; drop the
        // skeleton so the Settings → Connectors input reflects state.
        setComposioConfigLoading(false);
        return;
      }

      const agentRequestId = beginAgentStreamRequest();
      effectAgentStreamAbort = agentStreamAbortRef.current;
      void fetchAgentsStream({
        signal: effectAgentStreamAbort?.signal,
        onAgent: (agent) => {
          if (cancelled || !isCurrentAgentStreamRequest(agentRequestId)) return;
          setAgents((current) =>
            mergeAmrModelsIntoAgents(
              upsertAgent(current, agent),
              amrModelsRef.current,
            ),
          );
        },
      })
        .catch((error) => {
          if (cancelled || isAbortError(error) || !isCurrentAgentStreamRequest(agentRequestId)) throw error;
          return fetchAgents({ throwOnError: true, signal: effectAgentStreamAbort?.signal });
        })
        .then((list) => {
          if (cancelled || !isCurrentAgentStreamRequest(agentRequestId)) return;
          reportAgentDetectDiagnostics(analytics.track, list);
          rememberInstalledCliNames(list);
          setAgents(
            mergeAmrModelsIntoAgents(
              orderAgentsByRegistry(list),
              amrModelsRef.current,
            ),
          );
        })
        // Keep the rows already received if both discovery requests fail.
        .catch(() => {})
        .finally(() => {
          if (cancelled || !isCurrentAgentStreamRequest(agentRequestId)) return;
          setAgentsLoading(false);
        });

      // Functional skills + design templates land independently. Both
      // gate `skillsLoading` together so the EntryView stops rendering
      // its loader once both registries respond — neither tab would have
      // a complete picture if we cleared the flag on the first reply.
      //
      // Only the TEMPLATE half is read here. Functional skills are
      // workspace-scoped on the daemon and must carry the caller's identity
      // headers, which do not exist until `/api/workspace/context` settles —
      // so that read belongs to the workspace-keyed effect below, which owns
      // the `functional` half of this gate. Reading it here as well would
      // spend a second `/api/skills` request per launch, and the first one
      // would be the headerless (fail-closed) answer.
      void fetchDesignTemplates().then((list) => {
        if (cancelled) return;
        setDesignTemplates(list);
        markSkillRegistryReady('templates');
      });

      const request = beginProjectListRequest(workspaceProjectViewRef.current);
      void listCurrentWorkspaceProjects({
        workspaceView: workspaceProjectViewRef.current,
      }).then((list) => {
        if (cancelled) return;
        reconcileFetchedProjects(list, request);
        setProjectsLoading(false);
      });

      void listTemplates().then((list) => {
        if (cancelled) return;
        setTemplates(list);
      });

      void fetchPromptTemplates().then((list) => {
        if (cancelled) return;
        setPromptTemplates(list);
        setPromptTemplatesLoading(false);
      });

      void fetchAppVersionInfo().then((info) => {
        if (cancelled) return;
        setAppVersionInfo(info);
      });

      // Daemon-persisted config + composio config + media provider config land
      // together so the welcome-modal decision and daemon-backed settings
      // apply in one merge, avoiding a flash where local-only state is shown
      // before daemon overrides it.
      void Promise.all([
        fetchDaemonConfig(),
        fetchComposioConfigFromDaemon(),
        fetchMediaProvidersFromDaemon(),
      ]).then(async ([
        daemonConfig,
        daemonComposioConfig,
        daemonMediaProvidersResult,
      ]) => {
        if (cancelled) return;
        const daemonMediaProvidersLoaded =
          daemonMediaProvidersResult.status === 'ok'
            ? daemonMediaProvidersResult.providers
            : null;
        setDaemonMediaProviders(daemonMediaProvidersLoaded);
        setDaemonMediaProvidersFetchState(daemonMediaProvidersResult.status);
        setMediaProvidersNotice(
          daemonMediaProvidersResult.status === 'error'
            ? t('settings.mediaProviderLoadError')
            : null,
        );
        // Settings remain interactive while daemon hydration is in flight.
        // Rebase the daemon response on the latest persisted state so a
        // completed user write cannot be overwritten by the boot snapshot.
        const baseConfig = latestPersistedConfigRef.current;
        const migratedLocalMediaProviders = shouldSyncLocalMediaProvidersToDaemon(
          baseConfig.mediaProviders,
          daemonMediaProvidersLoaded,
        );
        const next = mergeDaemonMediaProviders(
          clearStaleAmrModelChoiceOnProfileChange(
            baseConfig,
            mergeDaemonConfig(baseConfig, daemonConfig),
          ),
          daemonMediaProvidersLoaded,
        );
        const hasLocalComposioKey = Boolean(next.composio?.apiKey?.trim());
        if (!hasLocalComposioKey && daemonComposioConfig) {
          next.composio = daemonComposioConfig;
        }
        // The Composio PUT treats an explicit empty apiKey as a destructive
        // clear. Bootstrap used to issue that write unconditionally, which
        // allowed the empty startup request to arrive after the user's first
        // explicit Save and erase the freshly stored key (plus connector
        // credentials). Startup only needs to write when migrating a legacy
        // plaintext key. Keep the credentials surface locked until that one
        // migration settles so an older key cannot race a user replacement.
        if (hasLocalComposioKey) {
          const migrated = await syncComposioConfigToDaemon(next.composio);
          if (cancelled) return;
          // Only remove the legacy plaintext after the daemon confirms it was
          // stored. A failed migration deliberately leaves the existing local
          // draft intact so the user can retry Save instead of losing the only
          // remaining copy of the credential.
          if (migrated) {
            next.composio = normalizeSavedComposioConfig(next.composio);
          }
        }
        saveConfig(next);
        if (
          daemonMediaProvidersResult.status === 'ok'
          && migratedLocalMediaProviders
          && hasAnyConfiguredProvider(next.mediaProviders)
        ) {
          void syncMediaProvidersToDaemon(next.mediaProviders, {
            daemonProviders: daemonMediaProvidersLoaded,
          });
        }
        // Migrate localStorage prefs to daemon on first boot with the new
        // endpoint. If daemon already had values the merge above used them;
        // writing back is idempotent and keeps both sides in sync.
        void syncConfigToDaemon(next);
        latestPersistedConfigRef.current = next;
        setConfig(next);

        // Route first-run users through the global onboarding panel.
        // The onboarding panel and the privacy banner have independent
        // lifecycles: onboarding keys off `onboardingCompleted`, the
        // banner keys off `privacyDecisionAt`. They may coexist on the
        // first launch; the banner sits above the modal layer so it
        // stays actionable regardless of the active view.
        if (shouldRouteToFirstRunOnboarding(next, window.location.pathname)) {
          navigate({ kind: 'home', view: 'onboarding' }, { replace: true });
        }
        setDaemonConfigLoaded(true);
        // Only a non-null GET payload means we actually observed daemon prefs.
        setDaemonAppConfigReady(daemonConfig != null);
        // Composio key hydration is part of this same daemon-config
        // fetch — by the time we land here the daemon has either
        // returned the saved-key shape (apiKeyConfigured + tail) or
        // it errored and we kept whatever localStorage held. Either
        // way it is safe to drop the skeleton.
        setComposioConfigLoading(false);
      });
    })();
    return () => {
      cancelled = true;
      effectAgentStreamAbort?.abort();
    };
    // `workspaceProjectView` is intentionally absent: it is route-derived, and
    // depending on it would turn this one-shot boot pass into a per-navigation
    // one. It is read through `workspaceProjectViewRef` instead.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    beginAgentStreamRequest,
    beginProjectListRequest,
    isCurrentAgentStreamRequest,
    listCurrentWorkspaceProjects,
    reconcileFetchedProjects,
  ]);

  // Keep the active projection's last-good display in sync with optimistic
  // local mutations (rename/delete/create). Related projections are marked
  // dirty by the mutation helpers and still revalidate when selected.
  useEffect(() => {
    if (projectsLoading) return;
    writeProjectDisplaySnapshot({
      accountGeneration: projectDisplayAccountGeneration,
      context: workspaceContext,
      view: effectiveWorkspaceProjectView,
    }, projects);
  }, [
    currentProjectDisplayKey,
    effectiveWorkspaceProjectView,
    projectDisplayAccountGeneration,
    projects,
    projectsLoading,
    workspaceContext,
  ]);

  const agentProfile = amrProfileForConfig(config);
  const composerModelReady = daemonConfigLoaded && !agentsLoading;
  const restoredAgents = !composerModelReady && restoredComposerAgents
    && restoredComposerAgents.username === username
    && restoredComposerAgents.profile === agentProfile
    ? restoredComposerAgents.agents
    : undefined;
  const composerConfig = useMemo(
    () => composerModelReady || restoredAgents
      ? configWithDefaultCli(config, restoredAgents ?? agents)
      : config,
    [config, agents, restoredAgents, composerModelReady],
  );
  useLayoutEffect(() => {
    if (!composerModelReady) return;
    modelCheckRef.current?.resolve({ config: composerConfig, agents });
    setRestoredComposerAgents(undefined);
    if (username && agents.length > 0) {
      lastComposerAgents = { username, profile: agentProfile, agents };
    }
  }, [agentProfile, agents, composerConfig, composerModelReady, username]);

  const refreshProjects = useCallback(async () => {
    const request = beginProjectListRequest(workspaceProjectView);
    const list = await listCurrentWorkspaceProjects({ workspaceView: workspaceProjectView });
    reconcileFetchedProjects(list, request);
  }, [beginProjectListRequest, listCurrentWorkspaceProjects, reconcileFetchedProjects, workspaceProjectView]);

  const refreshRequestedProjects = useCallback(async (request: ProjectListRequest) => {
    const list = await listCurrentWorkspaceProjects({
      throwOnError: true,
      workspaceView: request.workspaceView,
    });
    reconcileFetchedProjects(list, request);
  }, [listCurrentWorkspaceProjects, reconcileFetchedProjects]);

  const refreshProjectsStrict = useCallback(
    () => refreshRequestedProjects(beginProjectListRequest(workspaceProjectView)),
    [beginProjectListRequest, refreshRequestedProjects, workspaceProjectView],
  );

  const reportProjectListRefreshFailure = useCallback((error: unknown, request: ProjectListRequest) => {
    if (request.displayKey !== projectDisplayKeyRef.current
      || request.generation < latestAppliedProjectListGenerationRef.current) return;
    console.error('[projects] failed to refresh workspace projects', error);
  }, []);

  const refreshProjectsAfterTeamCatalogChange = useCallback(() => {
    const context = workspaceContextRef.current;
    if (!context) return;
    invalidateWorkspaceProjectLists(
      context,
      currentWorkspaceAccountGeneration(),
    );
    // Preserve the exact principal's last-good rows while the authoritative
    // list reconciles. The request/reconcile pair independently captures and
    // rechecks account + Workspace identity, so a late response cannot cross a
    // switch boundary.
    const request = beginProjectListRequest(workspaceProjectView);
    void refreshRequestedProjects(request).catch((error: unknown) => {
      reportProjectListRefreshFailure(error, request);
    });
  }, [beginProjectListRequest, refreshRequestedProjects, reportProjectListRefreshFailure, workspaceProjectView]);
  refreshProjectCatalogRef.current = refreshProjectsAfterTeamCatalogChange;

  useEffect(() => {
    // Bootstrap already reads this exact scope on mount. Only re-list after
    // the resolved workspace identity or a workspace-specific route changes;
    // local navigation does not alter the unscoped project catalogue.
    if (!projectScopeRefreshMountedRef.current) {
      projectScopeRefreshMountedRef.current = true;
      return;
    }
    let cancelled = false;
    const request = beginProjectListRequest(effectiveWorkspaceProjectView);
    const snapshot = readProjectDisplaySnapshot(request.displayKey);
    if (snapshot) {
      setProjects(snapshot.projects);
      setProjectsLoading(false);
    } else {
      setProjectsLoading(true);
    }
    (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const list = await listCurrentWorkspaceProjects({
            throwOnError: true,
            workspaceView: effectiveWorkspaceProjectView,
          });
          if (!cancelled) reconcileFetchedProjects(list, request);
          return;
        } catch (err) {
          if (cancelled) return;
          const retryDelayMs = attempt === 0 ? projectListRetryDelayMs(err) : null;
          if (retryDelayMs !== null) {
            // Switching into a team workspace can race the daemon's remote
            // team-project-catalog session warming up for it (recvqaeREM6pdv:
            // a transient 502 here used to be silently downgraded to an empty
            // list, which HomeView cannot tell apart from a genuinely empty
            // workspace and renders as the first-run empty state). Retry once
            // before giving up instead of reconciling a failure as "no
            // projects" — but only after the daemon's own outage window, since
            // a retry inside it is answered from the circuit and changes
            // nothing. A window too long to sit out is reported immediately.
            await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
            continue;
          }
          reportProjectListRefreshFailure(err, request);
          return;
        }
      }
    })().finally(() => {
      if (!cancelled) setProjectsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [
    workspaceContext?.workspaceId,
    beginProjectListRequest,
    currentProjectDisplayKey,
    effectiveWorkspaceProjectView,
    listCurrentWorkspaceProjects,
    reconcileFetchedProjects,
    reportProjectListRefreshFailure,
  ]);

  // The design-system catalog is verified against the exact Workspace/member
  // identity. Re-read whenever either half changes; a role replacement can
  // reuse the Workspace id while changing the authoritative membership.

  const refreshSkills = useCallback(async (scoped = true) => {
    // The workspace-keyed effect and composer scope tabs both need the
    // workspace identity so the daemon can discover `.team-workspaces`
    // materializations and attach owner/workspace bindings. Mutation and
    // focus catch-up reads must keep that complete catalogue too.
    if (workspaceContextStateRef.current.identityChangePending) return;
    const issuedAccountGeneration = currentWorkspaceAccountGeneration();
    const read = beginWorkspaceScopedRead(workspaceContextRef.current);
    const issuedCatalogIdentity = JSON.stringify([
      'workspace-account',
      issuedAccountGeneration,
      workspaceIdentityCacheKey(read.context),
    ]);
    const requestGeneration =
      (skillsRequestGenerationRef.current.get(issuedCatalogIdentity) ?? 0) + 1;
    skillsRequestGenerationRef.current.set(issuedCatalogIdentity, requestGeneration);
    const list = await fetchSkills(scoped ? read.context : null, {
      aggregateAllWorkspaces: Boolean(scoped),
    });
    // A read for the workspace the user has since LEFT must not restore that
    // workspace's catalog over the current one — see `beginWorkspaceScopedRead`.
    // Skipping the gate too is deliberate: this response is not an answer about
    // the current identity, and the newer read that replaced it will mark it.
    if (
      workspaceContextStateRef.current.identityChangePending
      || skillsRequestGenerationRef.current.get(issuedCatalogIdentity) !== requestGeneration
      || currentWorkspaceAccountGeneration() !== issuedAccountGeneration
      || !read.isStillCurrent(workspaceContextRef.current)
    ) return;
    setWorkspaceSkills({
      identity: issuedCatalogIdentity,
      items: list,
    });
    markSkillRegistryReady('functional');
  }, [markSkillRegistryReady]);

  // The skills catalog is workspace-scoped on the daemon exactly like the
  // design-system catalog above, and needs the same workspace-keyed refresh for
  // the same reason: the switcher lives ON the home view, so `route.kind` stays
  // 'home' and no route change fires.
  //
  // It additionally waits for `workspaceContextLoading` to settle, because
  // unlike design systems (whose scope the daemon resolves from its own vela
  // session) this read carries the identity in REQUEST HEADERS — there is
  // nothing correct to send until the context has resolved. Gating on it also
  // keeps launch at exactly one `/api/skills` request: the boot pass no longer
  // reads skills, this effect performs the first read, and a switch performs
  // one more.
  // Keyed on the SAME digest the commit guard compares, not just `workspaceId`.
  // The guard discards a response whenever `workspaceIdentityCacheKey` moves —
  // which includes member id, role, status, lifecycle and the two permission
  // bits. A trigger that only watched `workspaceId` would therefore discard a
  // response without starting its successor: two accounts active in the same
  // shared team workspace differ only by membership, so A's pending read would
  // be dropped for B while the workspace id, being unchanged, suppressed B's
  // replacement read — leaving the functional registry loading forever on
  // startup, or holding A's list later. "Discarded and never replaced" is a
  // worse outcome than the staleness it replaced, so every transition that
  // invalidates a response must also start its successor.
  const skillsReadIdentity = currentWorkspaceCatalogIdentity;
  const skillsReadIdentityRef = useRef<string | null>(null);
  useEffect(() => {
    if (workspaceContextLoading || workspaceContextState.identityChangePending) return;
    if (skillsReadIdentityRef.current === skillsReadIdentity) return;
    skillsReadIdentityRef.current = skillsReadIdentity;
    void refreshSkills(true);
  }, [
    workspaceContextLoading,
    workspaceContextState.identityChangePending,
    skillsReadIdentity,
    refreshSkills,
  ]);

  const refreshTemplates = useCallback(async () => {
    const list = await listTemplates();
    setTemplates(list);
  }, []);

  const reloadMediaProvidersFromDaemon = useCallback(async () => {
    const result = await fetchMediaProvidersFromDaemon();
    if (result.status !== 'ok') {
      setDaemonMediaProvidersFetchState('error');
      setMediaProvidersNotice(
        t('settings.mediaProviderLoadError'),
      );
      return null;
    }
    setDaemonMediaProviders(result.providers);
    setDaemonMediaProvidersFetchState('ok');
    setMediaProvidersNotice(null);
    setConfig((prev) => {
      const merged = mergeDaemonMediaProviders(prev, result.providers);
      saveConfig(merged);
      return merged;
    });
    return result.providers;
  }, []);


  /**
   * Autosave-driven persistence path. The settings dialog calls this on
   * every committed edit (via a debounced effect) so localStorage and
   * the daemon stay in lock-step with the user's draft. We deliberately
   * do NOT touch the Composio secret here — it has its own gesture
   * (handleConfigPersistComposioKey) so partial keys never leave the
   * browser. Onboarding is also left alone; the dialog's close path
   * is the canonical "I'm done" signal.
   */
  const handleConfigPersist = useCallback(async (
    next: AppConfig,
    options?: { forceMediaProviderSync?: boolean },
  ) => {
    // Strip the in-flight Composio secret before anything hits disk so
    // a half-typed key can't survive in localStorage. If the dialog is
    // closing, preserve any onboarding completion that the close gesture
    // already committed so an unmount autosave cannot re-open the welcome flow.
    const persisted = buildPersistedConfig(next, configRef.current);
    latestPersistedConfigRef.current = persisted;
    saveConfig(persisted);
    setConfig(persisted);
    const shouldSyncMediaProviders =
      daemonMediaProvidersFetchState === 'ok'
      && shouldSyncMediaProvidersOnSave(persisted.mediaProviders, {
        force: options?.forceMediaProviderSync,
      });
    await Promise.all([
      shouldSyncMediaProviders
        ? syncMediaProvidersToDaemon(persisted.mediaProviders, {
            force: options?.forceMediaProviderSync,
            daemonProviders: daemonMediaProviders,
            throwOnError: options?.forceMediaProviderSync,
          })
        : Promise.resolve(),
      syncConfigToDaemon(persisted, { throwOnError: true }),
    ]);
  }, [daemonMediaProviders, daemonMediaProvidersFetchState]);

  const handleSettingsDraftChange = useCallback((draft: AppConfig) => {
    settingsDraftConfigRef.current = draft;
  }, []);

  const handlePrivacyConsentChoice = useCallback((share: boolean) => {
    const base = settingsDraftConfigRef.current ?? latestPersistedConfigRef.current;
    const installationId = share
      ? base.installationId ?? generateInstallationIdSafe()
      : null;
    void handleConfigPersist({
      ...base,
      installationId,
      privacyDecisionAt: Date.now(),
      telemetry: {
        ...(base.telemetry ?? {}),
        metrics: share,
        content: share,
      },
    });
  }, [handleConfigPersist]);

  /**
   * Explicit Composio API-key save. Called from the section-local
   * "Save key" button so secrets never ride the autosave keystroke
   * loop. Once the daemon confirms, we normalize the saved config
   * (strip the secret, store apiKeyConfigured + apiKeyTail) and feed
   * it back into local state so the saved-key badge appears.
   */
  const handleConfigPersistComposioKey = useCallback(
    async (composio: AppConfig['composio']) => {
      const next = await persistComposioConfigChange(
        latestPersistedConfigRef.current,
        composio,
      );
      latestPersistedConfigRef.current = next;
      saveConfig(next);
      setConfig(next);
    },
    [],
  );

  const connectionMigrationStarted = useRef(false);
  useEffect(() => {
    if (!daemonConfigLoaded || !modelConnections.length || connectionMigrationStarted.current) return;
    connectionMigrationStarted.current = true;
    void migrateLegacyModelConnections(latestPersistedConfigRef.current).catch(error => { connectionMigrationStarted.current = false; console.error(error); });
  }, [daemonConfigLoaded, modelConnections]);
  const defaultExecutionSelectionOrder = useRef({ requested: 0, saved: 0 });
  const handleDefaultExecutionSelectionChange = useCallback((
    selection: ConversationExecutionSelection,
    conversationSaved?: Promise<boolean>,
  ) => {
    const order = defaultExecutionSelectionOrder.current;
    const request = ++order.requested;
    const accountGeneration = currentWorkspaceAccountGeneration();
    const remember = () => {
      if (request <= order.saved || accountGeneration !== currentWorkspaceAccountGeneration()) return;
      preserveModelSwitchRollbackConfig();
      const next = configForExecution(latestPersistedConfigRef.current, selection, modelConnections);
      latestPersistedConfigRef.current = next;
      saveConfig(next);
      order.saved = request;
      setConfig(next);
    };
    if (conversationSaved) {
      void conversationSaved.then((saved) => { if (saved) remember(); });
    } else {
      remember();
    }
  }, [modelConnections]);
  const handleModeChange = useCallback(
    (mode: AppConfig['mode']) => {
      const next = { ...latestPersistedConfigRef.current, executionSelection: undefined, mode };
      latestPersistedConfigRef.current = next;
      saveConfig(next);
      setConfig(next);
    },
    [],
  );

  const handleAgentChange = useCallback(
    (agentId: string) => {
      const next = { ...latestPersistedConfigRef.current, executionSelection: undefined, agentId };
      latestPersistedConfigRef.current = next;
      saveConfig(next);
      void syncConfigToDaemon(next);
      setConfig(next);
    },
    [],
  );

  const handleAgentModelChange = useCallback(
    (agentId: string, choice: { model?: string; reasoning?: string; serviceTier?: string }) => {
      const current = latestPersistedConfigRef.current;
      const prev = current.agentModels?.[agentId] ?? {};
      const merged = mergeAgentModelChoice(prev, choice);
      const nextAgentModels = {
        ...(current.agentModels ?? {}),
        [agentId]: merged,
      };
      const next = { ...current, agentModels: nextAgentModels };
      latestPersistedConfigRef.current = next;
      saveConfig(next);
      void syncConfigToDaemon(next);
      setConfig(next);
    },
    [],
  );

  // BYOK protocol switch — also flips `mode` to 'api' so the user does
  // not have to take a second step after picking a provider from the
  // inline switcher. The helper preserves any per-protocol fields the
  // user had previously configured for the target protocol.
  const handleApiProtocolChange = useCallback(
    (protocol: ApiProtocol) => {
      const next = switchApiProtocolConfig(
        latestPersistedConfigRef.current,
        protocol,
      );
      latestPersistedConfigRef.current = next;
      saveConfig(next);
      void syncConfigToDaemon(next);
      setConfig(next);
    },
    [],
  );

  // BYOK model picker — patches `model` (and the per-protocol shadow
  // copy) without touching apiKey/baseUrl so the user can swap models
  // mid-session without retyping their key.
  const handleApiModelChange = useCallback(
    (model: string) => {
      const next = updateCurrentApiProtocolConfig(
        latestPersistedConfigRef.current,
        { model },
      );
      latestPersistedConfigRef.current = next;
      saveConfig(next);
      void syncConfigToDaemon(next);
      setConfig(next);
    },
    [],
  );

  const refreshAgents = useCallback(
    async (options?: { throwOnError?: boolean; agentCliEnv?: AppConfig['agentCliEnv']; background?: boolean }) => {
      if (options && Object.prototype.hasOwnProperty.call(options, 'agentCliEnv')) {
        const current = latestPersistedConfigRef.current;
        const nextConfig = clearStaleAmrModelChoiceOnProfileChange(current, {
          ...current,
          agentCliEnv: options.agentCliEnv ?? {},
        });
        latestPersistedConfigRef.current = nextConfig;
        amrModelsRef.current = null;
        saveConfig(nextConfig);
        setConfig(nextConfig);
        await syncConfigToDaemon(nextConfig);
      }
      const agentRequestId = beginAgentStreamRequest();
      if (!options?.background) setAgentsLoading(true);
      try {
        const next = await fetchAgentsStream({
          signal: agentStreamAbortRef.current?.signal,
          onAgent: (agent) => {
            // A focus refresh keeps the last complete catalogue until the new probe finishes.
            if (options?.background || !isCurrentAgentStreamRequest(agentRequestId)) return;
            setAgents((current) =>
              mergeAmrModelsIntoAgents(
                upsertAgent(current, agent),
                amrModelsRef.current,
              ),
            );
          },
        });
        const ordered = orderAgentsByRegistry(next);
        reportAgentDetectDiagnostics(analytics.track, ordered);
        if (isCurrentAgentStreamRequest(agentRequestId)) {
          rememberInstalledCliNames(ordered);
          setAgents(mergeAmrModelsIntoAgents(ordered, amrModelsRef.current));
          setAgentsLoading(false);
        }
        return ordered;
      } catch (err) {
        if (!isCurrentAgentStreamRequest(agentRequestId)) return [];
        setAgentsLoading(false);
        if (options?.throwOnError) throw err;
        return [];
      }
    },
    [beginAgentStreamRequest, isCurrentAgentStreamRequest],
  );

  useEffect(() => {
    if (!daemonLive || agentsLoading) return;

    let refreshing = false;
    const refreshIfDue = () => {
      if (refreshing || document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - agentFocusRefreshLastRunRef.current < AGENT_FOCUS_REFRESH_THROTTLE_MS) return;
      agentFocusRefreshLastRunRef.current = now;
      refreshing = true;
      void refreshAgents({ background: true }).finally(() => { refreshing = false; });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') refreshIfDue();
    };

    window.addEventListener('focus', refreshIfDue);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('focus', refreshIfDue);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [agentsLoading, daemonLive, refreshAgents]);

  useEffect(() => {
    const handleAppConfigChanged = () => {
      void fetchDaemonConfig().then((daemonConfig) => {
        const previous = latestPersistedConfigRef.current;
        const next = clearStaleAmrModelChoiceOnProfileChange(
          previous,
          mergeDaemonConfig(previous, daemonConfig),
        );
        const amrProfileChanged = amrProfileForConfig(previous) !== amrProfileForConfig(next);
        latestPersistedConfigRef.current = next;
        saveConfig(next);
        setConfig(next);
        // The native Develop menu changes the complete AMR account boundary,
        // not only the agent model catalog. Retire the old workspace selection,
        // context, directory and every account-scoped cache before refreshing
        // the new profile; otherwise prod workspace links remain mounted while
        // status/models/billing already point at feature-test.
        if (amrProfileChanged) notifyWorkspaceContextRefresh();
        amrModelsRef.current = null;
        restartAmrPolling();
        void refreshAgents();
      });
    };
    window.addEventListener(APP_CONFIG_CHANGED_EVENT, handleAppConfigChanged);
    return () => window.removeEventListener(APP_CONFIG_CHANGED_EVENT, handleAppConfigChanged);
  }, [refreshAgents, restartAmrPolling]);

  const handleCreateProject = useCallback(
    async (
      input: AppCreateProjectInput,
    ): Promise<boolean> => {
      const derivedPendingPrompt =
      input.pendingPrompt ??
      (input.metadata?.promptTemplate?.prompt?.trim() || undefined);

      const metadata = mergeLinkedDirsIntoMetadata(input.metadata, input.linkedDirs);
      const kind = metadata?.kind ?? null;
      const fidelity = fidelityToTracking(metadata?.fidelity ?? null);
      const creationSource: 'blank' | 'template' | 'zip' | 'folder' =
        kind === 'template' ? 'template' : 'blank';
      let createWorkspaceContext: WorkspaceCollabContext | null = null;
      let optimisticProjectId: string | null = null;
      let result;
      const rollbackOptimisticProject = () => {
        if (!optimisticProjectId) return;
        clearLocalProject(optimisticProjectId);
        removeWorkspaceProjectTabs(optimisticProjectId);
        setProjects((current) =>
          current.filter((project) => project.id !== optimisticProjectId));
        setPendingProjectCreation((current) =>
          current?.projectId === optimisticProjectId ? null : current);
        if (
          routeRef.current.kind === 'project'
          && routeRef.current.projectId === optimisticProjectId
        ) {
          navigate({ kind: 'home', view: 'home' });
        }
      };
      try {
        // PRODUCT INVARIANT: ordinary project creation is local. Reuse a
        // current in-memory Workspace snapshot for `personal` + `local_only`
        // attribution when available, but never start identity discovery or
        // block creation on Workspace availability. Remote share/sync/move
        // operations retain their authoritative gates.
        const createWorkspaceState = workspaceContextStateRef.current;
        createWorkspaceContext = createWorkspaceState.failure === 'unsupported'
          ? null
          : workspaceResourceReadContext(createWorkspaceState);
        if (
          input.amrGatePrecheckWitness &&
          !amrBalanceGateScopesMatch(
            input.amrGatePrecheckWitness,
            amrBalanceGateScopeForWorkspaceContext(createWorkspaceContext),
          )
        ) {
          throw new Error('AMR_WORKSPACE_GATE_STALE');
        }
        // Home already accepted the run (including its balance gate), so move
        // into the project frame immediately. The id is client-owned and the
        // daemon already accepts that exact id for idempotent retries. Keep the
        // real ProjectView unmounted until the response settles; the pending
        // surface is deliberately read-free so an unpersisted project cannot
        // fan out unauthorized conversation/file/presence requests.
        if (input.autoSendFirstMessage) {
          optimisticProjectId = randomUUID();
          const now = Date.now();
          const optimisticProject: Project = {
            id: optimisticProjectId,
            name: input.name.trim(),
            skillId: input.skillId,
            designSystemId: input.designSystemId,
            createdAt: now,
            updatedAt: now,
            ...(derivedPendingPrompt ? { pendingPrompt: derivedPendingPrompt } : {}),
            ...(metadata ? { metadata } : {}),
            ...(input.appliedPluginSnapshotId
              ? { appliedPluginSnapshotId: input.appliedPluginSnapshotId }
              : {}),
            ...(createWorkspaceContext?.workspaceId
              ? { workspaceId: createWorkspaceContext.workspaceId }
              : {}),
          };
          rememberLocalProject(optimisticProjectId);
          newTaskChatEntryRef.current = optimisticProjectId;
          flushSync(() => {
            setPendingProjectCreation({
              projectId: optimisticProjectId!,
              prompt: derivedPendingPrompt ?? '',
            });
            setProjects((current) => [
              optimisticProject,
              ...current.filter((project) => project.id !== optimisticProjectId),
            ]);
          });
          const optimisticRoute = {
            kind: 'project',
            projectId: optimisticProjectId,
            fileName: null,
          } as const;
          openWorkspaceTab(optimisticRoute);
          navigate(optimisticRoute);
        }
        result = await createProject({
          ...(optimisticProjectId ? { id: optimisticProjectId } : {}),
         name: input.name,
         skillId: input.skillId,
         ...(input.skillCatalogScope
           ? { skillCatalogScope: input.skillCatalogScope }
           : {}),
          designSystemId: null,
         ...(input.designSystemCatalogScope
            ? { designSystemCatalogScope: input.designSystemCatalogScope }
            : {}),
          pendingPrompt: derivedPendingPrompt,
          metadata,
          ...(input.conversationMode ? { conversationMode: input.conversationMode } : {}),
          ...(input.pluginId ? { pluginId: input.pluginId } : {}),
          ...(input.pluginSource ? { pluginSource: input.pluginSource } : {}),
          ...(input.appliedPluginSnapshotId
            ? { appliedPluginSnapshotId: input.appliedPluginSnapshotId }
            : {}),
          ...(input.pluginInputs ? { pluginInputs: input.pluginInputs } : {}),
          ...(input.automaticStrategyTaskProfile
            ? { automaticStrategyTaskProfile: input.automaticStrategyTaskProfile }
            : {}),
         ...(input.exampleReference
           ? { exampleReference: input.exampleReference }
           : {}),
         workspaceContext: createWorkspaceContext,
         ...(input.folderId ? { folderId: input.folderId } : {}),
       });
     } catch (err) {
        const errorCode =
          err instanceof Error && err.message.trim()
            ? err.message
            : 'CREATE_REQUEST_FAILED';
        trackProjectCreateResult(
          analytics.track,
          {
            page_name: 'home',
            area: 'new_project',
            project_source: 'create_button',
            project_id: null,
            project_kind: projectKindFromMetadataToTracking(metadata),
            fidelity,
            result: 'failed',
            error_code: errorCode,
          },
          { requestId: input.requestId },
        );
        if (optimisticProjectId) {
          rollbackOptimisticProject();
          setProjectCreateError(errorCode);
          return false;
        }
        throw err;
      }
      if (!result) {
        trackProjectCreateResult(
          analytics.track,
          {
            page_name: 'home',
            area: 'new_project',
            project_source: 'create_button',
            project_id: null,
            project_kind: projectKindFromMetadataToTracking(metadata),
            fidelity,
            ...(input.pluginId ? { plugin_id: input.pluginId } : {}),
            ...(input.pluginType ? { plugin_type: input.pluginType } : {}),
            result: 'failed',
            error_code: 'CREATE_REQUEST_FAILED',
          },
          { requestId: input.requestId },
        );
        return false;
      }
      let project = result.appliedPluginSnapshotId
        ? {
            ...result.project,
            appliedPluginSnapshotId: result.appliedPluginSnapshotId,
          }
        : result.project;
     // If the project was created from a team space, move it into the
      // target team/folder now that the local project exists.
      if (input.targetWorkspaceId) {
        try {
          const moved = await moveWorkspaceProject({
            projectId: result.project.id,
            visibility: 'team',
            workspaceContext: createWorkspaceContext,
            targetWorkspaceId: input.targetWorkspaceId,
            targetFolderId: input.targetFolderId ?? null,
          });
          // The move summary owns the final binding. Carry it into the first
          // ProjectView mount instead of reopening the pre-move create result.
          project = {
            ...project,
            ...moved.project,
            workspaceId: moved.workspaceId,
            workspaceVisibility: moved.visibility,
            createdByWorkspaceMemberId: moved.createdByWorkspaceMemberId,
          };
          notifyTeamProjectsChanged();
        } catch (err) {
          console.warn('[App] failed to move project to team/folder', err);
          // The daemon rolls the binding back to personal but records
          // sync_failed, so the project stays listed in the Team space. Keep
          // the local conversation and let the project view offer a manual
          // retry; deleting it here would throw away the user's first prompt.
          project = {
            ...project,
            workspaceId: input.targetWorkspaceId,
            workspaceVisibility: 'personal',
            createdByWorkspaceMemberId: createWorkspaceContext?.workspaceMemberId ?? null,
          };
          notifyTeamProjectsChanged();
        }
      }
      if (optimisticProjectId) {
        rememberLocalProject(project.id);
        flushSync(() => {
          setProjects((curr) => [
            project,
            ...curr.filter((candidate) => candidate.id !== project.id),
          ]);
        });
      }
      try {
        // Setup writes follow the committed destination, just like run creation.
        // The source membership authorizes the move, not uploads after the move.
        if (project.workspaceId && project.workspaceId !== createWorkspaceContext?.workspaceId) {
          createWorkspaceContext = await resolveBoundProjectWorkspaceContext(project.workspaceId);
          if (!createWorkspaceContext) {
            throw new Error('project Workspace authority is unavailable');
          }
        }
        const pendingFiles = Array.isArray(input.pendingFiles)
          ? input.pendingFiles.filter((file): file is File => file instanceof File)
          : [];
        // Flip the project onto the user-picked working directory BEFORE
        // uploading staged Home attachments. `replaceProjectWorkingDir` changes
        // `metadata.baseDir`, so the project starts reading from the external
        // folder. If we uploaded first, the staged files would land in the
        // temporary managed `.od/projects/<id>` root and then silently vanish
        // from Design Files and the first auto-send context once the working
        // dir flips. Doing the handoff first means the initial upload lands in
        // the final tree.
        const userWorkingDir = metadata?.userWorkingDir;
        let workingDirHandoffFailed = false;
        if (userWorkingDir) {
          try {
            await replaceProjectWorkingDir(
              result.project.id,
              userWorkingDir,
              input.userWorkingDirToken,
              createWorkspaceContext,
            );
          } catch (err) {
            // The desktop working-dir token is short-lived (~60s TTL); if the
            // user lingered on Home or the POST was otherwise rejected, the
            // handoff fails AFTER the project already exists. Do NOT swallow
            // this and do NOT proceed: uploading staged attachments or
            // auto-sending the first message would target the managed
            // `.od/projects/<id>` root the user did not choose. Mark the
            // handoff as failed so the upload + auto-send branches below are
            // skipped, then surface a create-time error so the user can
            // re-pick the working directory from inside the project.
            console.warn('Failed to set working directory for new project', userWorkingDir, err);
            workingDirHandoffFailed = true;
            setWorkingDirError(
              `Couldn't apply the chosen folder "${userWorkingDir}". The project was created in the default location — re-pick the working directory from the project before uploading files or sending a message.`,
            );
          }
        }
        let firstMessageAttachments: ChatAttachment[] = [];
        if (!workingDirHandoffFailed && pendingFiles.length > 0) {
          // Home composer attaches stay client-side until submit lands a
          // project; the actual upload happens here. v2 doc wants one
          // file_upload_result per surface — `page_name='home'` /
          // `area='chat_composer'` so it's distinguishable from the
          // file_manager Upload button and the chat_panel composer.
          const cohort = deriveUploadCohort(pendingFiles);
          const uploadResult = await uploadProjectFiles(
            result.project.id,
            pendingFiles,
            undefined,
            createWorkspaceContext,
          );
          firstMessageAttachments = uploadResult.uploaded;
          const partial = uploadResult.failed.length > 0;
          if (partial) {
            console.warn('Some Home attachments failed to upload', uploadResult.failed);
          }
          trackFileUploadResult(analytics.track, {
            page_name: 'home',
            area: 'chat_composer',
            project_id: result.project.id,
            ...cohort,
            result: partial ? 'failed' : 'success',
            ...(partial && uploadResult.error
              ? { error_code: uploadResult.error }
              : {}),
          });
        }
        let libraryAttachmentError: string | null = null;
        const libraryFiles = input.pendingLibraryFiles;
        if (!workingDirHandoffFailed && libraryFiles?.items.length) {
          try {
            if (!createWorkspaceContext
              || createWorkspaceContext.workspaceId !== libraryFiles.workspaceId
              || project.workspaceId !== libraryFiles.workspaceId) {
              throw new Error('WORKSPACE_MISMATCH');
            }
            const referenced = await materializeLibraryReferences(createWorkspaceContext, project.id, libraryFiles.items);
            firstMessageAttachments = [...firstMessageAttachments, ...referenced.attachments];
            if (referenced.failed.length) {
              libraryAttachmentError = `${t('workspaceLibrary.requestFailed')} ${referenced.failed.join('、')}`;
            }
          } catch {
            libraryAttachmentError = t('workspaceLibrary.requestFailed');
          }
          if (libraryAttachmentError) {
            queueLibraryAttachments(project.id, result.conversationId, firstMessageAttachments);
            setProjectCreateError(libraryAttachmentError);
          }
        }
        trackProjectCreateResult(
          analytics.track,
          {
            page_name: 'home',
            area: 'new_project',
            project_source: 'create_button',
            project_id: result.project.id,
            project_kind: projectKindFromMetadataToTracking(metadata),
            fidelity,
            ...(input.pluginId ? { plugin_id: input.pluginId } : {}),
            ...(input.pluginType ? { plugin_type: input.pluginType } : {}),
            result: 'success',
          },
          { requestId: input.requestId },
        );
        // PluginLoopHome flow: the user already typed (or accepted) the
        // first message on Home. Mark this project so ProjectView fires
        // sendMessage(pendingPrompt) once on mount instead of just
        // pre-filling the composer. Scoped to sessionStorage so a page
        // reload after the run has started does not refire.
        if (
          !workingDirHandoffFailed &&
          !libraryAttachmentError &&
          input.autoSendFirstMessage &&
          (derivedPendingPrompt !== undefined || firstMessageAttachments.length > 0)
        ) {
          try {
            window.sessionStorage.setItem(
              `od:auto-send-first:${result.project.id}`,
              '1',
            );
            if (derivedPendingPrompt !== undefined) {
              window.sessionStorage.setItem(
                `od:auto-send-prompt:${result.project.id}`,
                derivedPendingPrompt,
              );
            } else {
              window.sessionStorage.removeItem(
                `od:auto-send-prompt:${result.project.id}`,
              );
            }
            if (input.amrGatePrecheckWitness) {
              window.sessionStorage.setItem(
                `od:auto-send-amr-gate-witness:${result.project.id}`,
                JSON.stringify(input.amrGatePrecheckWitness),
              );
            } else {
              window.sessionStorage.removeItem(
                `od:auto-send-amr-gate-witness:${result.project.id}`,
              );
            }
            window.sessionStorage.removeItem(
              `od:auto-send-amr-gate-ok:${result.project.id}`,
            );
            if (firstMessageAttachments.length > 0) {
              window.sessionStorage.setItem(
                `od:auto-send-attachments:${result.project.id}`,
                JSON.stringify(firstMessageAttachments),
              );
            } else {
              window.sessionStorage.removeItem(
                `od:auto-send-attachments:${result.project.id}`,
              );
            }
            if (input.initialRunContext && Object.keys(input.initialRunContext).length > 0) {
              window.sessionStorage.setItem(
                `od:auto-send-context:${result.project.id}`,
                JSON.stringify(input.initialRunContext),
              );
            } else {
              window.sessionStorage.removeItem(
                `od:auto-send-context:${result.project.id}`,
              );
            }
          } catch {
            /* sessionStorage may be unavailable (e.g. SSR / private mode); fall
               back to manual send. */
          }
        }
        // Home recommendation handoff: now that the project exists and its id is
        // known, stash the onboarding entry keyed by that id. Studio consumes it
        // by the same id on mount. Keying by id (instead of a single global slot
        // written before create) removes the race where opening an unrelated
        // project mid-create could steal the personalized funnel context, and
        // means a failed/aborted create leaves nothing behind.
        if (input.onboardingEntry) {
          // Cache the prefilled seed prompt WITH the entry so the first-prompt
          // funnel's `has_prefilled_prompt` comparison base survives a
          // reopen-before-send (project.pendingPrompt is wiped on first mount).
          stashOnboardingEntryForProject(result.project.id, {
            ...input.onboardingEntry,
            ...(derivedPendingPrompt
              ? { seedPrompt: derivedPendingPrompt.trim() }
              : {}),
          });
        }
        if (!optimisticProjectId) {
          rememberLocalProject(project.id);
          flushSync(() => {
            setProjects((curr) => [
              project,
              ...curr.filter((candidate) => candidate.id !== project.id),
            ]);
          });
        }
      } catch (err) {
        if (!optimisticProjectId) throw err;
        const errorCode =
          err instanceof Error && err.message.trim() ? err.message : 'PROJECT_SETUP_FAILED';
        console.warn('Failed to finish setting up new project', project.id, err);
        setProjectCreateError(errorCode);
      } finally {
        setPendingProjectCreation((current) =>
          current?.projectId === optimisticProjectId ? null : current,
        );
        // Keep the selected project context while the move is pending or
        // failed. Once the project is correctly bound, the project route owns
        // the destination Workspace and the picker tag can be consumed.
        clearHomeFolderContext();
      }
      const projectRoute = {
        kind: 'project',
        projectId: project.id,
        fileName: null,
      } as const;
      // The Home auto-send path already owns this route from the optimistic
      // handoff. Do not re-navigate after persistence: if the user deliberately
      // backed out while creation finished, reopening the project would steal
      // focus. Non-optimistic creation paths retain the existing navigation.
     if (!optimisticProjectId) {
       newTaskChatEntryRef.current = project.id;
       openWorkspaceTab(projectRoute);
       navigate(projectRoute);
     }
      // Record the newly created project in localStorage so it appears in
      // the Home recent-projects strip immediately on return.
      recordRecentlyOpenedProject(project);
     return true;
   },
   [analytics.track, clearLocalProject, rememberLocalProject, t],
 );

 const resolveSourceProjectWorkspaceContext = useCallback(async (
    sourceProjectId: string,
    sourceWorkspaceId?: string,
  ): Promise<WorkspaceCollabContext | null> => {
    const routeProject = routeProjectSnapshotRef.current?.project;
    const sourceProject =
      routeProject?.id === sourceProjectId
        ? routeProject
        : projects.find((project) => project.id === sourceProjectId);
    // Home's recent-projects list can contain a localStorage-only project from
    // another Workspace, so it is not necessarily present in App's current
    // `projects` list. Its route bootstrap has already resolved the persisted
    // source Workspace; carry that exact id into this resolver instead of
    // dropping the authority witness at the component boundary.
    const persistedWorkspaceId = duplicateSourceWorkspaceId(sourceWorkspaceId, sourceProject);
    if (!persistedWorkspaceId) return null;

    const routeContext = projectRouteWorkspaceContextRef.current;
    if (routeContext?.workspaceId === persistedWorkspaceId) return routeContext;
    const ambientContext = workspaceContextRef.current;
    if (ambientContext?.workspaceId === persistedWorkspaceId) return ambientContext;

    const resolved = await resolveBoundProjectWorkspaceContext(persistedWorkspaceId);
    if (!resolved) {
      throw new Error('source project Workspace authority is unavailable');
    }
    return resolved;
  }, [projects]);

  const handleDuplicateProject = useCallback(
    async (
      sourceProjectId: string,
      input: {
        name?: string;
        sourceWorkspaceId?: string;
        targetWorkspaceId?: string;
        targetFolderId?: string | null;
      } = {},
    ) => {
      const { sourceWorkspaceId, targetFolderId, targetWorkspaceId, name } = input;
      const sourceWorkspaceContext =
        await resolveSourceProjectWorkspaceContext(sourceProjectId, sourceWorkspaceId);
      if (
        (targetFolderId !== undefined || targetWorkspaceId !== undefined)
        && !sourceWorkspaceContext
      ) {
        throw new Error('Workspace context is required to copy a project into its current folder');
      }
      const sameWorkspaceTeamCopy = targetWorkspaceId !== undefined
        && sourceWorkspaceContext?.workspaceId === targetWorkspaceId;
      const sameWorkspacePersonalCopy = targetWorkspaceId === undefined
        && targetFolderId !== undefined
        && sourceWorkspaceContext !== null;
      const result = await duplicateProject(
        sourceProjectId,
        {
          ...(name ? { name } : {}),
          ...(sameWorkspaceTeamCopy
            ? { visibility: 'team' as const, targetFolderId }
            : sameWorkspacePersonalCopy
              ? { visibility: 'personal' as const, targetFolderId }
              : {}),
        },
        sourceWorkspaceContext,
      );
      const retainedProject = targetWorkspaceId && sourceWorkspaceContext
        && targetWorkspaceId !== sourceWorkspaceContext.workspaceId
        ? {
          ...result.project,
          workspaceId: sourceWorkspaceContext.workspaceId,
          workspaceVisibility: 'personal' as const,
        }
        : result.project;
      if (
        targetWorkspaceId !== undefined
        && sourceWorkspaceContext
        && targetWorkspaceId !== sourceWorkspaceContext.workspaceId
      ) {
        try {
          await moveWorkspaceProject({
            projectId: result.project.id,
            visibility: 'team',
            workspaceContext: sourceWorkspaceContext,
            targetWorkspaceId,
            targetFolderId,
          });
        } catch (error) {
          if (workspaceProjectMoveErrorCode(error) === 'UPSTREAM_UNAVAILABLE') {
            rememberLocalProject(result.project.id);
            setProjects((curr) => [
              retainedProject,
              ...curr.filter((p) => p.id !== retainedProject.id),
            ]);
            window.dispatchEvent(new CustomEvent('personal:folders-updated'));
          } else {
            await deleteProjectApi(result.project.id, sourceWorkspaceContext).catch(() => {});
          }
          throw error;
        }
      }
      rememberLocalProject(result.project.id);
      setProjects((curr) => [
        retainedProject,
        ...curr.filter((p) => p.id !== retainedProject.id),
      ]);
      recordRecentlyOpenedProject(result.project);
      if (targetWorkspaceId !== undefined) {
        notifyTeamProjectsChanged({ kind: 'catalog', projectId: result.project.id });
        window.dispatchEvent(
          new CustomEvent('hdw:folders-updated', { detail: { teamId: targetWorkspaceId } }),
        );
        if (targetFolderId != null) {
          window.dispatchEvent(
            new CustomEvent('hdw:subfolders-updated', {
              detail: { teamId: targetWorkspaceId, folderId: targetFolderId },
            }),
          );
        }
      }
      window.dispatchEvent(new CustomEvent('personal:folders-updated'));
      navigate({
        kind: 'project',
        projectId: result.project.id,
        conversationId: result.conversationId,
        fileName: null,
      });
    },
   [rememberLocalProject, resolveSourceProjectWorkspaceContext],
 );

  // Copy (duplicate) a project in the personal-all view without navigating
  // to the new project. The personal:folders-updated event refreshes the list.
  const handleCopyProject = useCallback(
    async (
      sourceProjectId: string,
      input: {
        name?: string;
        sourceWorkspaceId?: string;
        targetWorkspaceId?: string;
        targetFolderId?: string | null;
      } = {},
    ) => {
      const sourceWorkspaceContext =
        await resolveSourceProjectWorkspaceContext(sourceProjectId, input.sourceWorkspaceId);
      const { targetFolderId, targetWorkspaceId, name } = input;
      if (
        (targetFolderId !== undefined || targetWorkspaceId !== undefined) &&
        !sourceWorkspaceContext
      ) {
        throw new Error('Workspace context is required to copy a project into a folder');
      }
      const sameWorkspaceTeamCopy = targetWorkspaceId !== undefined
        && sourceWorkspaceContext?.workspaceId === targetWorkspaceId;
      const sameWorkspacePersonalCopy = targetWorkspaceId === undefined
        && targetFolderId !== undefined
        && sourceWorkspaceContext !== null;
      const result = await duplicateProject(
        sourceProjectId,
        {
          ...(name ? { name } : {}),
          ...(sameWorkspaceTeamCopy
            ? { visibility: 'team' as const, targetFolderId }
            : sameWorkspacePersonalCopy
              ? { visibility: 'personal' as const, targetFolderId }
              : {}),
        },
        sourceWorkspaceContext,
      );
      const retainedProject = targetWorkspaceId && sourceWorkspaceContext
        && targetWorkspaceId !== sourceWorkspaceContext.workspaceId
        ? {
          ...result.project,
          workspaceId: sourceWorkspaceContext.workspaceId,
          workspaceVisibility: 'personal' as const,
        }
        : result.project;
      if (
        targetWorkspaceId !== undefined
        && sourceWorkspaceContext
        && targetWorkspaceId !== sourceWorkspaceContext.workspaceId
      ) {
        try {
          await moveWorkspaceProject({
            projectId: result.project.id,
            visibility: 'team',
            workspaceContext: sourceWorkspaceContext,
            targetWorkspaceId,
            targetFolderId,
          });
        } catch (error) {
          if (workspaceProjectMoveErrorCode(error) === 'UPSTREAM_UNAVAILABLE') {
            rememberLocalProject(result.project.id);
            setProjects((curr) => [
              retainedProject,
              ...curr.filter((p) => p.id !== retainedProject.id),
            ]);
            window.dispatchEvent(new CustomEvent('personal:folders-updated'));
          } else {
            await deleteProjectApi(result.project.id, sourceWorkspaceContext).catch(() => {});
          }
          throw error;
        }
      }
      rememberLocalProject(result.project.id);
      setProjects((curr) => [
        retainedProject,
        ...curr.filter((p) => p.id !== retainedProject.id),
      ]);
      if (sameWorkspaceTeamCopy && result.project.workspaceVisibility !== 'team') {
        window.dispatchEvent(new CustomEvent('personal:folders-updated'));
        throw new WorkspaceProjectMoveError('Team synchronization is temporarily unavailable', 'UPSTREAM_UNAVAILABLE');
      }
      if (targetWorkspaceId !== undefined) {
        notifyTeamProjectsChanged({ kind: 'catalog', projectId: result.project.id });
        window.dispatchEvent(
          new CustomEvent('hdw:folders-updated', { detail: { teamId: targetWorkspaceId } }),
        );
        if (targetFolderId != null) {
          window.dispatchEvent(
            new CustomEvent('hdw:subfolders-updated', {
              detail: { teamId: targetWorkspaceId, folderId: targetFolderId },
            }),
          );
        }
      }
      window.dispatchEvent(new CustomEvent('personal:folders-updated'));
    },
    [rememberLocalProject, resolveSourceProjectWorkspaceContext],
  );

  const handleCopySharedProject = useCallback(
    async (sourceProjectId: string, homeWorkspaceId: string) => {
      const result = await copySharedProjectToPersonal(sourceProjectId, homeWorkspaceId);
      rememberLocalProject(result.project.id);
      setProjects((curr) => [
        result.project,
        ...curr.filter((p) => p.id !== result.project.id),
      ]);
      window.dispatchEvent(new CustomEvent('personal:folders-updated'));
      return result.project.id;
    },
    [rememberLocalProject],
  );

 const handleCreatePluginShareProject = useCallback(
    async (
      pluginId: string,
      action: PluginShareAction,
      locale?: string,
    ): Promise<PluginShareProjectOutcome> => {
      // Best-effort, NOT `resolvedWorkspaceContextForWrite`: that helper throws
      // while the identity read is in flight, and refusing this create would be
      // a new block on a path that works today. Sending the context whenever it
      // is known is a strict improvement — this call used to send none, ever —
      // and the daemon binds a headerless create to its own signed-in workspace
      // (`createdProjectWorkspaceHome`), so the loading window no longer
      // produces an orphan either way.
      const outcome = await createPluginShareProject(
        pluginId,
        action,
        locale,
        workspaceContextStateRef.current.context,
      );
      if (!outcome.ok) return outcome;
      try {
        window.sessionStorage.setItem(
          `od:auto-send-first:${outcome.project.id}`,
          '1',
        );
        if (outcome.project.pendingPrompt !== undefined) {
          window.sessionStorage.setItem(
            `od:auto-send-prompt:${outcome.project.id}`,
            outcome.project.pendingPrompt,
          );
        }
      } catch {
        // If sessionStorage is unavailable, the project still opens with
        // the prepared prompt in the composer.
      }
      const project = outcome.appliedPluginSnapshotId
        ? {
            ...outcome.project,
            appliedPluginSnapshotId: outcome.appliedPluginSnapshotId,
          }
        : outcome.project;
      rememberLocalProject(project.id);
      setProjects((curr) => [
        project,
        ...curr.filter((p) => p.id !== project.id),
      ]);
      navigate({
        kind: 'project',
        projectId: project.id,
        fileName: null,
      });
      return outcome;
    },
    [rememberLocalProject],
  );

  const rememberAuthoritativeProjectName = useCallback((
    key: string,
    name: string | null,
    isCurrent: () => boolean = () => true,
  ) => {
    setAuthoritativeProjectNames((current) => {
      if (!isCurrent()) return current;
      if (name) {
        if (current[key] === name) return current;
        return { ...current, [key]: name };
      }
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }, []);

  const resolveAuthoritativeProjectName = useCallback(async (
    projectId: string,
    expectedAuthorizationKey: string,
  ): Promise<ProjectNameAuthorityResolution> => {
    const context = projectRouteWorkspaceContextRef.current;
    const key = projectViewAuthorizationLifetimeKey(projectId, context);
    if (key !== expectedAuthorizationKey) return { kind: 'stale' };
    const authorizationGeneration = projectAuthorizationGenerationRef.current;
    const requestGeneration =
      (projectNameAuthorityRequestGenerationRef.current.get(key) ?? 0) + 1;
    projectNameAuthorityRequestGenerationRef.current.set(key, requestGeneration);
    const authorityRequestIsCurrent = () =>
      projectAuthorizationGenerationRef.current === authorizationGeneration
      && projectNameAuthorityRequestGenerationRef.current.get(key) === requestGeneration
      && projectViewAuthorizationLifetimeKey(
        projectId,
        projectRouteWorkspaceContextRef.current,
      ) === key;
    const lookup = await fetchTeamProjectCatalogEntry(projectId, context, false);
    if (!authorityRequestIsCurrent()) {
      // Workspace/member changed while the catalog request was in flight.
      // A newer same-key request also supersedes this response, so an older
      // catalog snapshot cannot roll back a rename that resolved first.
      return { kind: 'stale' };
    }
    if (!lookup.ok) {
      // A transport failure is not evidence that ownership/title authority
      // changed. Keep the last catalog title until a successful read says so.
      return {
        kind: 'resolved',
        name: authoritativeProjectNamesRef.current[key] ?? null,
      };
    }
    const catalogProject = lookup.project;
    const catalogName = catalogProject?.name?.trim() || null;
    const belongsToAnotherMember = Boolean(
      catalogProject
      && catalogProject.ownerMemberId !== context?.workspaceMemberId,
    );
    const authoritativeName = belongsToAnotherMember ? catalogName : null;
    rememberAuthoritativeProjectName(key, authoritativeName, authorityRequestIsCurrent);
    if (authoritativeName) {
      // Merge title only into the already-authorized local row; never construct
      // a catalog-shaped Project because catalog rows do not carry workspace
      // binding or the full project metadata.
      setProjects((current) => {
        if (!authorityRequestIsCurrent()) return current;
        return current.map((project) =>
          project.id === projectId
            && project.workspaceId
            && (!context?.workspaceId || project.workspaceId === context.workspaceId)
            ? { ...project, name: authoritativeName }
            : project);
      });
    }
    return { kind: 'resolved', name: authoritativeName };
  }, [rememberAuthoritativeProjectName]);

  const handleOpenProject = useCallback(async (
    id: string,
    fileName?: string,
    projectTitleHint?: ProjectTitleHint,
  ): Promise<boolean> => {
    const routeFileName = fileName ?? null;
    const hintedProjectName = projectTitleHint?.name.trim() || null;
    const hintedSharedWithMe = projectTitleHint?.sharedWithMe === true;
    const hintedWorkspaceContext = projectTitleHint?.workspaceContext;
    const validHintedWorkspaceContext = hintedWorkspaceContext
      && hintedWorkspaceContext.workspaceId === projectTitleHint?.workspaceId
      && hintedWorkspaceContext.workspaceMemberId === projectTitleHint?.workspaceMemberId
      ? hintedWorkspaceContext
      : null;
    const recentContext = validHintedWorkspaceContext ?? workspaceContextRef.current;
    const recentSharedHomeWorkspaceId = recentlyOpenedSharedWithMeWorkspaceId(id, {
      workspaceId: recentContext?.workspaceId ?? null,
      workspaceMemberId: recentContext?.workspaceMemberId ?? null,
      isSharedSpace: recentContext?.isSharedSpace === true || recentContext?.isDefaultTeam === true,
    });
    const requiresBoundCatalogProject = projectTitleHint?.authoritative === true;
    const openingAccountGeneration = currentWorkspaceAccountGeneration();
    let openingContext = validHintedWorkspaceContext ?? workspaceContextRef.current;
    const knownUnboundLocalProject = !requiresBoundCatalogProject
      && projectsRef.current.some((project) =>
        project.id === id && !project.workspaceId?.trim()
      );
    let pendingContextWitness: Awaited<
      ReturnType<typeof resolveCurrentWorkspaceContextReadWitness>
    > | null = null;
    if (
      !validHintedWorkspaceContext
      && !knownUnboundLocalProject
      && (
        !openingContext
        || workspaceContextStateRef.current.identityChangePending === true
      )
    ) {
      try {
        pendingContextWitness = await resolveCurrentWorkspaceContextReadWitness();
      } catch {
        pendingContextWitness = null;
      }
      if (currentWorkspaceAccountGeneration() !== openingAccountGeneration) return false;
      if (pendingContextWitness) {
        if (!pendingContextWitness.isStillCurrent()) return false;
        openingContext = pendingContextWitness.context;
      } else {
        // The richer hook may have settled while the directory read failed or
        // was invalidated. Reuse it only when no identity change remains in
        // flight; otherwise a cached pre-switch context is not authority.
        const liveState = workspaceContextStateRef.current;
        openingContext = liveState.identityChangePending ? null : liveState.context;
      }
    }
    const openingAuthorizationGeneration = projectAuthorizationGenerationRef.current;
    const openingScopeKey = projectListScopeKey(openingContext);
    const expectedWorkspaceId = openingContext?.workspaceId ?? null;
    // When opening a shared-with-me project, the project lives in a different
    // workspace (homeWorkspaceId from the share record). Resolve that
    // workspace's context so the pull path queries the correct team catalog.
    // The project stays in its original workspace — it is NOT moved to the
   // shared space. Navigation still uses openingContext (shared space).
   let homeWorkspaceId = projectTitleHint?.homeWorkspaceId?.trim()
     || recentSharedHomeWorkspaceId
     || null;
   let pullContext = openingContext;
   let pullWorkspaceId = expectedWorkspaceId;
    if (homeWorkspaceId && homeWorkspaceId !== expectedWorkspaceId) {
      try {
        const homeContext = await resolveBoundProjectWorkspaceContext(homeWorkspaceId);
       if (homeContext) {
         pullContext = homeContext;
         pullWorkspaceId = homeContext.workspaceId;
       }
     } catch {
       // Fall back to openingContext if the home workspace can't be resolved.
     }
     if (currentWorkspaceAccountGeneration() !== openingAccountGeneration) return false;
   }
   // A received share can live in the current workspace or another workspace
   // the viewer belongs to. Neither case requires a team-catalog entry.
   const shareBasedPull = hintedSharedWithMe
     || recentSharedHomeWorkspaceId !== null
     || (pullContext === openingContext
       && Boolean(homeWorkspaceId)
       && homeWorkspaceId !== expectedWorkspaceId);
  const hintMatchesOpeningScope =
      !projectTitleHint
      || Boolean(
        expectedWorkspaceId
        && openingContext?.workspaceMemberId
        && projectTitleHint.workspaceId === expectedWorkspaceId
        && projectTitleHint.workspaceMemberId === openingContext.workspaceMemberId,
      );
    if (requiresBoundCatalogProject && !hintMatchesOpeningScope) return false;
    // A stale non-authoritative card may still open the current local row, but
    // its old-workspace title must never overwrite that row. Authoritative
    // catalog cards fail closed above; own/local cards simply drop the hint.
    const catalogName = hintMatchesOpeningScope ? hintedProjectName : null;
    const titleAuthorityKey = projectViewAuthorizationLifetimeKey(
      id,
      openingContext,
    );
    const openingScopeIsCurrent = () => {
      if (currentWorkspaceAccountGeneration() !== openingAccountGeneration) return false;
      // A collection card carries the exact Workspace membership that produced
      // it. That source remains valid even if the shell's ambient context is
      // still settling on the previously visited personal/team workspace.
      if (validHintedWorkspaceContext) return true;
      if (!pendingContextWitness) {
        return projectAuthorizationGenerationRef.current === openingAuthorizationGeneration
          && projectListScopeKey(workspaceContextRef.current) === openingScopeKey;
      }
      if (!pendingContextWitness.isStillCurrent()) return false;
      const liveState = workspaceContextStateRef.current;
      const liveContext = liveState.context ?? liveState.resourceReadIdentity?.context ?? null;
      if (!openingContext) {
        return liveContext === null && liveState.identityChangePending !== true;
      }
      return liveContext
        ? workspaceIdentityCacheKey(liveContext) === workspaceIdentityCacheKey(openingContext)
        : liveState.loading === true || liveState.identityChangePending === true;
    };
   // A Shared-with-me project can have a fully materialized local copy. That
   // copy is only a cache: losing the share grant must immediately revoke
   // access instead of letting the local fast path bypass authorization.
   const legacyShareCandidate = Boolean(
     homeWorkspaceId
     && homeWorkspaceId !== expectedWorkspaceId
     && pullContext === openingContext,
   );
   const requiresSharedGrant = hintedSharedWithMe
     || recentSharedHomeWorkspaceId !== null
     || legacyShareCandidate;
   let sharedGrantVerified = !requiresSharedGrant;
   if (requiresSharedGrant) {
     try {
       const liveShares = await fetchSharedWithMeCatalog({ force: true });
       if (!openingScopeIsCurrent()) return false;
       const liveShare = liveShares.find((row) =>
         row.projectId === id
         && (!homeWorkspaceId || row.homeWorkspaceId === homeWorkspaceId));
       if (!liveShare) {
         // Keep the recent-project card as historical navigation, but clear all
         // route-local materialized state. An already-open project tab can retain
         // a route snapshot even after the ambient projects list drops the row;
         // without clearing that snapshot, `loadedActiveProject` stays non-null
         // and ProjectView would reopen the stale local mirror despite the grant
         // having been revoked.
         if (routeProjectSnapshotRef.current?.project.id === id) {
           routeProjectSnapshotRef.current = null;
           setRouteProjectSnapshotRevision((current) => current + 1);
         }
         if (projectOpenWorkspaceWitnessRef.current?.projectId === id) {
           projectOpenWorkspaceWitnessRef.current = null;
         }
         iframeKeepAlivePool.evictProject(id, { includeActive: true });
         setProjects((current) => current.filter((project) => project.id !== id));
         setDeepLinkResolutionFailure({ projectId: id, failure: 'access-revoked' });
         setProjectOpenError(null);
         navigate({ kind: 'project', projectId: id, fileName: routeFileName });
         return false;
       }
       setDeepLinkResolutionFailure((current) =>
         current?.projectId === id && current.failure === 'access-revoked'
           ? null
           : current
       );
       sharedGrantVerified = true;
       if (!homeWorkspaceId) homeWorkspaceId = liveShare.homeWorkspaceId;
     } catch {
       // Authorization could not be revalidated. Never fall back to a stale
       // local Shared-with-me materialization on an uncertain grant.
       sharedGrantVerified = false;
     }
   }

   const canUseLocalProject = (project: Project) => {
     if (requiresSharedGrant && !sharedGrantVerified) return false;
     if (project.workspaceId) {
       return project.workspaceId === expectedWorkspaceId
         || project.workspaceId === pullWorkspaceId
         || (shareBasedPull && project.workspaceId === homeWorkspaceId);
     }
     return !requiresBoundCatalogProject;
   };
  // getProject does not reliably return ownerDisplayName for team-owned rows —
  // that field comes from the HDW team catalog JOIN, not the SQLite projects
  // table. Fetch the scoped catalog entry whenever owner metadata is missing,
  // including same-workspace opens, to backfill the creator identity Home
  // needs without delaying project navigation.
  const enrichProjectWithCatalogOwner = async (
    project: Project,
  ): Promise<Project> => {
    if (project.ownerDisplayName?.trim()) return project;
    if (!pullContext) return project;
    try {
      const lookup = await fetchTeamProjectCatalogEntry(project.id, pullContext);
      if (!openingScopeIsCurrent()) return project;
      const entry = lookup.ok ? lookup.project : null;
      if (!entry) return project;
      const ownerDisplayName = entry.ownerDisplayName?.trim() || null;
      const createdByWorkspaceMemberId = entry.ownerMemberId?.trim() || null;
      if (!ownerDisplayName && !createdByWorkspaceMemberId) return project;
      return {
        ...project,
        ...(ownerDisplayName ? { ownerDisplayName } : {}),
        ...(createdByWorkspaceMemberId
          ? { createdByWorkspaceMemberId }
          : {}),
      };
    } catch {
      return project;
    }
  };
  const navigateToOpenedProject = (project: Project) => {
    const projectWorkspaceId = project.workspaceId?.trim() ?? '';
    // Don't overwrite a witness already set by ensureShareBootstrapWitness
    // (shared-with-me projects where openingContext is the shared space,
    // not the project's home workspace).
    if (!projectOpenWorkspaceWitnessRef.current) {
      projectOpenWorkspaceWitnessRef.current =
        projectWorkspaceId
        && openingContext?.workspaceId === projectWorkspaceId
        && openingContext.workspaceMemberId.trim().length > 0
        && openingContext.memberStatus === 'active'
        && openingContext.lifecycleState !== 'deleted'
          ? {
              projectId: project.id,
              projectWorkspaceId,
              context: openingContext,
              accountGeneration: openingAccountGeneration,
            }
          : null;
    }
    recordRecentlyOpenedProject(project, { sharedWithMe: requiresSharedGrant });
    navigate({ kind: 'project', projectId: id, fileName: routeFileName });
    // Creator labels are display metadata, not an access check. Refresh them
    // after navigation so a slow catalog does not block opening the dialogue.
    void enrichProjectWithCatalogOwner(project).then((enriched) => {
      if (!openingScopeIsCurrent() || enriched === project) return;
      if (updateRecentlyOpenedProjectOwner(id, enriched)) {
        window.dispatchEvent(new CustomEvent(RECENTLY_OPENED_PROJECTS_CHANGED_EVENT));
      }
    });
    // The local project read supplies the PNG for personal cards. Team cards
    // use their catalog cover unless the current client just saved a new one.
    void getProject(id, openingContext ?? undefined).then((fresh) => {
      if (openingScopeIsCurrent() && fresh?.coverDigest) {
        updateRecentlyOpenedProjectCover(id, fresh.coverDigest, 'local-read');
      }
    }).catch(() => {});
    return true;
  };
    const ensureShareBootstrapWitness = async (project: Project) => {
      if (projectOpenWorkspaceWitnessRef.current) return;
      const projectWorkspaceId = project.workspaceId?.trim() ?? '';
      if (!projectWorkspaceId) return;
      if (openingContext?.workspaceId === projectWorkspaceId) return;
      try {
        const scopeResponse = await fetch(
          `/api/projects/${encodeURIComponent(project.id)}/workspace-scope`,
          { cache: 'no-store' },
        );
        if (!scopeResponse.ok) return;
        const body = (await scopeResponse.json()) as { scope?: { context?: WorkspaceCollabContext } };
        const ctx = body.scope?.context;
        if (ctx && ctx.workspaceId === projectWorkspaceId && ctx.memberStatus === 'active') {
          projectOpenWorkspaceWitnessRef.current = {
            projectId: project.id,
            projectWorkspaceId,
            context: ctx,
            accountGeneration: openingAccountGeneration,
          };
        }
      } catch {
        // best-effort: navigateToOpenedProject proceeds without a witness
      }
    };
    const rememberHintAuthority = () => {
      if (projectTitleHint?.authoritative && catalogName && openingScopeIsCurrent()) {
        // A catalog card is an authority response too. Invalidate any older
        // deep-link/metadata lookup that started before this newer UI snapshot
        // was accepted, otherwise its late response could roll the title back.
        const nextRequestGeneration =
          (projectNameAuthorityRequestGenerationRef.current.get(titleAuthorityKey) ?? 0) + 1;
        projectNameAuthorityRequestGenerationRef.current.set(
          titleAuthorityKey,
          nextRequestGeneration,
        );
        rememberAuthoritativeProjectName(
          titleAuthorityKey,
          catalogName,
          openingScopeIsCurrent,
        );
      }
    };
    // EntryShell's shared-project grid has already reconciled local SQLite with
    // the workspace catalog. Preserve its authoritative display name during the
    // route transition instead of reopening the stale local placeholder by id.
    //
    // The catalog row is NOT a local project record: it may omit workspaceId
    // and other binding fields. Treat it as a name hint only, and merge it into
    // an already-bound local row. If App has not observed that row yet, keep
    // loading through GET/pull/list below instead of inserting an unbound
    // catalog-shaped Project into local state.
    if (
      catalogName
      && projectsRef.current.some((project) => project.id === id && canUseLocalProject(project))
    ) {
      setProjects((current) => {
        if (!openingScopeIsCurrent()) return current;
        const existingIndex = current.findIndex(
          (project) => project.id === id && canUseLocalProject(project),
        );
        if (existingIndex < 0) return current;
        const existing = current[existingIndex]!;
        if (existing.name === catalogName) return current;
        const next = [...current];
        next[existingIndex] = {
          ...existing,
          name: catalogName,
        };
        return next;
      });
     rememberHintAuthority();
    const localProject = projectsRef.current.find(
      (project) => project.id === id && canUseLocalProject(project),
    );
     if (localProject) {
       await ensureShareBootstrapWitness(localProject);
        return navigateToOpenedProject(localProject);
     }
     return false;
   }
   if (
     !catalogName
     && projectsRef.current.some(
       (project) => project.id === id && canUseLocalProject(project),
     )
   ) {
     const localProject = projectsRef.current.find(
       (project) => project.id === id && canUseLocalProject(project),
     );
     if (localProject) {
       await ensureShareBootstrapWitness(localProject);
        return navigateToOpenedProject(localProject);
     }
     return false;
   }
try {
  const project = await getProject(id, pullContext);
  if (!openingScopeIsCurrent()) return false;
  // If the backend returned the project, it authorized access (possibly via
  // a share record). Open it directly — canUseLocalProject would reject a
  // shared project whose workspaceId belongs to the home workspace.
  if (project) {
    const openedProject = catalogName ? { ...project, name: catalogName } : project;
    setProjects((curr) => openingScopeIsCurrent()
      ? [
          openedProject,
          ...curr.filter((candidate) => candidate.id !== openedProject.id),
        ]
      : curr);
   rememberHintAuthority();
   await ensureShareBootstrapWitness(openedProject);
    return navigateToOpenedProject(openedProject);
  }
  // A recent-project card can point at a Team project that this daemon has not
  // materialized yet. Team collection cards perform this exact bootstrap before
  // calling onOpenProject; keep the Home/recent path equivalent so a first open
  // does not fall through to the missing-project state.
  if (
    !shareBasedPull
    && pullContext?.workspaceType === 'team'
    && pullContext.memberStatus === 'active'
    && pullContext.lifecycleState === 'active'
  ) {
    const firstOpen = await bootstrapFirstOpenTeamProjectRoute(id, {
      accountGeneration: openingAccountGeneration,
      exactContext: pullContext,
    });
    if (!openingScopeIsCurrent()) return false;
    if (firstOpen.kind === 'found') {
      const openedProject = catalogName
        ? { ...firstOpen.project, name: catalogName }
        : firstOpen.project;
      projectOpenWorkspaceWitnessRef.current = {
        projectId: id,
        projectWorkspaceId: pullContext.workspaceId,
        context: pullContext,
        accountGeneration: openingAccountGeneration,
      };
      setProjects((curr) => openingScopeIsCurrent()
        ? [openedProject, ...curr.filter((candidate) => candidate.id !== id)]
        : curr);
      rememberHintAuthority();
      return navigateToOpenedProject(openedProject);
    }
  }
const { pulled } = await (shareBasedPull
 ? pullSharedProjectViaShare(id, pullContext)
 : pullTeamSharedProjectIfAvailable(id, pullContext));
if (!openingScopeIsCurrent()) return false;
 if (pulled) {
   const pulledProject = await getProject(id, pullContext);
   if (!openingScopeIsCurrent()) return false;
   if (pulledProject) {
     const openedProject = catalogName
       ? { ...pulledProject, name: catalogName }
       : pulledProject;
     setProjects((curr) => openingScopeIsCurrent()
       ? [
           openedProject,
           ...curr.filter((candidate) => candidate.id !== openedProject.id),
         ]
       : curr);
    rememberHintAuthority();
     await ensureShareBootstrapWitness(openedProject);
      return navigateToOpenedProject(openedProject);
   }
 }
  const request = beginProjectListRequest('all');
  const list = await listCurrentWorkspaceProjects({ workspaceView: 'all' });
  if (!openingScopeIsCurrent()) return false;
  const reconciledList = catalogName
    ? list.map((candidate) =>
        candidate.id === id && canUseLocalProject(candidate)
          ? { ...candidate, name: catalogName }
          : candidate)
    : list;
  reconcileFetchedProjects(reconciledList, request);
  const fetchedProject = locallyDeletedProjectIdsRef.current.has(id)
    ? undefined
    : reconciledList.find(
        (candidate) => candidate.id === id && canUseLocalProject(candidate),
      );
if (fetchedProject) {
  rememberHintAuthority();
   await ensureShareBootstrapWitness(fetchedProject);
    return navigateToOpenedProject(fetchedProject);
}
  // A recent task can retain the Workspace binding from before it was moved
  // into another 项目. The stale scoped reads above cannot see the new binding;
  // discover it through the route bootstrap's persisted scope, but only after
  // the normal Workspace-scoped path has failed and any share grant was
  // revalidated. Unlike a collection card, the moved task stays in a route
  // snapshot instead of being injected into the ambient current list.
  if (!requiresSharedGrant || sharedGrantVerified) {
    const bootstrap = await bootstrapProjectRoute(id, {
      accountGeneration: openingAccountGeneration,
      exactContext: null,
    });
    if (openingScopeIsCurrent() && bootstrap.kind === 'found') {
      const targetContext = bootstrap.scope.context;
      routeProjectSnapshotRef.current = {
        project: bootstrap.project,
        accountGeneration: openingAccountGeneration,
        capturedAfterListGeneration: latestAppliedProjectListGenerationRef.current,
        projectDetailAuthoritative: true,
        workspaceScope: bootstrap.scope,
        resolvedDir: bootstrap.resolvedDir,
        folderId: bootstrap.folderId,
        ...(targetContext ? { workspaceContext: targetContext } : {}),
      };
      setRouteProjectSnapshotRevision((current) => current + 1);
      if (targetContext) {
        projectOpenWorkspaceWitnessRef.current = {
          projectId: id,
          projectWorkspaceId: bootstrap.project.workspaceId?.trim() ?? '',
          context: targetContext,
          accountGeneration: openingAccountGeneration,
        };
      }
      recordRecentlyOpenedProject(bootstrap.project);
      navigate({ kind: 'project', projectId: id, fileName: routeFileName });
      return true;
    }
  }
} catch {
    // Fall through to the same visible missing-project state. The daemon can
    // return 404 or transiently fail while reconciling a deleted backing
    // project; either way the user needs feedback instead of a silent bounce.
  }
  if (!openingScopeIsCurrent()) return false;
  setProjectOpenError(t('project.missing'));
  return false;
  }, [
    beginProjectListRequest,
    listCurrentWorkspaceProjects,
    reconcileFetchedProjects,
    rememberAuthoritativeProjectName,
    t,
  ]);

  const handleOpenLiveArtifact = useCallback((projectId: string, artifactId: string) => {
    navigate({ kind: 'project', projectId, fileName: liveArtifactTabId(artifactId) });
  }, []);

  const handleDeleteProject = useCallback(async (id: string, source?: ProjectMutationSource) => {
    // Folder collections may be ahead of the shell's active workspace.
    const mutationContext = source ? source.workspaceContext : workspaceContextRef.current;
    if (source && !mutationContext) throw new Error('Source workspace context is required');
    const mutationAccountGeneration = currentWorkspaceAccountGeneration();
    await deleteProjectApi(id, mutationContext);
    if (mutationContext) {
      removeProjectFromDisplaySnapshots({
        accountGeneration: mutationAccountGeneration,
        context: mutationContext,
        projectId: id,
      });
    }
    clearLocalProject(id, { deleted: true });
    removeRecentlyOpenedProject(id);
    removeWorkspaceProjectTabs(id);
    iframeKeepAlivePool.evictProject(id, { includeActive: true });
    setProjects((curr) => curr.filter((p) => p.id !== id));
    notifyTeamProjectsChanged({ kind: 'catalog', projectId: id });
    window.dispatchEvent(new CustomEvent('personal:folders-updated'));
    if (mutationContext) {
      invalidateWorkspaceProjectLists(
        mutationContext,
        mutationAccountGeneration,
      );
      window.dispatchEvent(
        new CustomEvent('hdw:folders-updated', {
          detail: { teamId: mutationContext.workspaceId },
        }),
      );
      window.dispatchEvent(
        new CustomEvent('hdw:subfolders-updated', {
          detail: { teamId: mutationContext.workspaceId },
        }),
      );
    }
    if (route.kind === 'project' && route.projectId === id) {
      navigate({ kind: 'home', view: 'home' });
    }
    notifyProjectDeleted(id);
    return true;
  }, [clearLocalProject, iframeKeepAlivePool, route]);

  const handleRenameProject = useCallback(async (
    id: string,
    name: string,
    source?: ProjectMutationSource,
  ) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const previous = (source?.project.id === id ? source.project : null)
      ?? projectsRef.current.find((project) => project.id === id);
    const renameContext = source?.workspaceContext ?? workspaceContextRef.current;
    const renameAccountGeneration = currentWorkspaceAccountGeneration();
    const renameScopeKey = projectListScopeKey(renameContext);
    const renameProjectionKey = JSON.stringify([
      renameAccountGeneration,
      renameScopeKey,
      id,
    ]);
    let renameState = projectRenameStatesRef.current.get(renameProjectionKey);
    if (!renameState || renameState.pending === 0) {
      if (!previous) return;
      renameState = {
        generation: 0,
        confirmed: previous,
        pending: 0,
        tail: Promise.resolve(),
      };
      projectRenameStatesRef.current.set(renameProjectionKey, renameState);
    }
    const renameGeneration = ++renameState.generation;
    renameState.pending += 1;
    projectListMutationVersionRef.current += 1;
    const renameMutationVersion = projectListMutationVersionRef.current;
    const optimistic = { ...(previous ?? renameState.confirmed), name: trimmed };
    pendingProjectNameProjectionsRef.current.set(renameProjectionKey, {
      accountGeneration: renameAccountGeneration,
      scopeKey: renameScopeKey,
      project: optimistic,
      mutationVersion: renameMutationVersion,
      confirmed: false,
    });
    setProjects((curr) =>
      curr.map((p) => (p.id === id ? { ...p, name: trimmed } : p)),
    );
    if (renameContext) {
      patchProjectDisplaySnapshots({
        accountGeneration: renameAccountGeneration,
        context: renameContext,
        patch: (cachedProjects) => cachedProjects.map((project) =>
          project.id === id ? { ...project, name: trimmed } : project),
      });
    }
    const runRename = async () => {
      let persisted: Project | null = null;
      let renameError: unknown;
      try {
        persisted = await patchProject(id, { name: trimmed }, renameContext, { throwOnError: true });
      } catch (error) {
        renameError = error;
      }
      if (persisted) renameState.confirmed = persisted;
      const isLatestQueuedRename =
        projectRenameStatesRef.current.get(renameProjectionKey) === renameState
        && renameState.generation === renameGeneration;
      if (!isLatestQueuedRename) return null;
      if (persisted && currentWorkspaceAccountGeneration() === renameAccountGeneration) {
        updateRecentlyOpenedProjectName(persisted);
      }
      const nextProject = persisted ?? renameState.confirmed;
      const pendingProjection = pendingProjectNameProjectionsRef.current.get(renameProjectionKey);
      if (pendingProjection?.mutationVersion === renameMutationVersion) {
        pendingProjection.project = nextProject;
        pendingProjection.confirmed = true;
      }
      if (renameContext) {
        patchProjectDisplaySnapshots({
          accountGeneration: renameAccountGeneration,
          context: renameContext,
          patch: (cachedProjects) => cachedProjects.map((project) =>
            project.id === id && (persisted || project.name === trimmed)
              ? {
                  ...project,
                  name: nextProject.name,
                  metadata: nextProject.metadata,
                  updatedAt: nextProject.updatedAt,
                }
              : project),
        });
      }
      const isCurrentScope =
        currentWorkspaceAccountGeneration() === renameAccountGeneration
        && projectListScopeKey(workspaceContextRef.current) === renameScopeKey;
      if (!isCurrentScope) {
        return currentWorkspaceAccountGeneration() === renameAccountGeneration ? nextProject : null;
      }
      if (!persisted) {
        notifyToast({ message: userFacingError(renameError, t, 'feedback.renameFailed', t('feedback.objectProject')), tone: 'error' });
        setProjects((current) => current.map((project) =>
          project.id === id && project.name === trimmed
            ? {
                ...project,
                name: nextProject.name,
                metadata: nextProject.metadata,
                updatedAt: nextProject.updatedAt,
              }
            : project
        ));
        await refreshProjects();
        return nextProject;
      }
      notifyToast({ message: t('feedback.renamed'), tone: 'success' });
      setProjects((current) => current.map((project) =>
        project.id === id
          ? {
              ...project,
              name: persisted.name,
              metadata: persisted.metadata,
              updatedAt: persisted.updatedAt,
            }
          : project
      ));
      // The write is already saved; a list refresh failure must not report a
      // failed rename or discard the confirmed result needed by collections.
      try {
        await refreshProjects();
      } catch {
        // Normal list refresh/reconnect paths will reconcile later.
      }
      return persisted;
    };
    const queued = renameState.tail.then(runRename, runRename);
    renameState.tail = queued.then(
      () => undefined,
      () => undefined,
    ).finally(() => {
      renameState.pending -= 1;
      if (
        renameState.pending === 0
        && projectRenameStatesRef.current.get(renameProjectionKey) === renameState
      ) {
        projectRenameStatesRef.current.delete(renameProjectionKey);
      }
    });
    try {
      return await queued;
    } catch (err) {
      notifyToast({ message: userFacingError(err, t, 'feedback.renameFailed'), tone: 'error' });
      return null;
    }
  }, [refreshProjects, t]);

  // Leaving a conversation view only re-announces the cover digest that the
  // HTML save already produced locally. No list re-read, no cache eviction and
  // no request of any kind: every card surface subscribes to the digest store
  // and swaps exactly one <img> src. Keyed to the ROUTE TRANSITION so the chat
  // header arrow, the workspace entry tab and browser Back are all covered
  // without touching any of those controls' behavior.
  const refreshProjectCoverForReturn = useCallback((plan: ProjectReturnRefreshPlan) => {
    republishRecentlyOpenedProjectCover(plan.projectId);
  }, []);

  // Kept separate from `previousRouteForProjectReturnRef` above: that effect
  // records where Back should go and updates its ref before this one runs.
  const previousRouteForProjectRefreshRef = useRef<Route | null>(null);
  useEffect(() => {
    const previous = previousRouteForProjectRefreshRef.current;
    previousRouteForProjectRefreshRef.current = route;
    const plan = projectReturnRefreshPlan(previous, route);
    if (plan) refreshProjectCoverForReturn(plan);
  }, [route, refreshProjectCoverForReturn]);

  // Project Back returns to the exact surface that opened the project (team
  // folder, personal list, community/tool view, etc.), not to whichever
  // workspace/tab snapshot happens to be active now. Browser history remains
  // unsuitable because tab restores and project-internal route changes can put
  // another project entry behind the current URL.
  const handleBack = useCallback(() => {
    const currentProjectId = route.kind === 'project' ? route.projectId : null;
    const returnRoute = projectReturnRouteRef.current;
    navigate(returnRoute, {
      onCommit: () => {
        if (!currentProjectId) return;
        iframeKeepAlivePool.evictMatching(entry => entry.projectId === currentProjectId
          && !entry.fileName.includes(PUBLISHED_READONLY_PREVIEW_KEY), { includeActive: true });
      },
    });
  }, [iframeKeepAlivePool, route]);

  const handleClearPendingPrompt = useCallback(() => {
    const projectId = route.kind === 'project' ? route.projectId : null;
    if (!projectId) return;
    setProjects((curr) =>
      curr.map((p) =>
        p.id === projectId ? { ...p, pendingPrompt: undefined } : p,
      ),
    );
    const mutationContext = workspaceContextRef.current;
    if (mutationContext) {
      patchProjectDisplaySnapshots({
        accountGeneration: currentWorkspaceAccountGeneration(),
        context: mutationContext,
        patch: (cachedProjects) => cachedProjects.map((project) =>
          project.id === projectId ? { ...project, pendingPrompt: undefined } : project),
      });
    }
    void patchProject(projectId, { pendingPrompt: null }, mutationContext);
  }, [route]);

  const handleTouchProject = useCallback(() => {
    const projectId = route.kind === 'project' ? route.projectId : null;
    if (!projectId) return;
    const updatedAt = Date.now();
    setProjects((curr) =>
      curr.map((p) => (p.id === projectId ? { ...p, updatedAt } : p)),
    );
    const mutationContext = workspaceContextRef.current;
    if (mutationContext) {
      patchProjectDisplaySnapshots({
        accountGeneration: currentWorkspaceAccountGeneration(),
        context: mutationContext,
        patch: (cachedProjects) => cachedProjects.map((project) =>
          project.id === projectId ? { ...project, updatedAt } : project),
      });
    }
    void patchProject(projectId, { updatedAt }, mutationContext);
  }, [route]);

  const handleProjectChange = useCallback((updated: Project) => {
    // ProjectView is pinned to the opened project's persisted Workspace, which
    // can differ from the shell's ambient selection while a switch settles.
    // Patch every list projection for that exact principal so an inline rename
    // cannot restore an old title when the user next opens Personal or Team.
    const projectContext = projectRouteWorkspaceContextRef.current;
    const accountGeneration = currentWorkspaceAccountGeneration();
    // A cold deep link can mount from this route-owned snapshot before the
    // ambient project list resolves. Keep that independent row current too,
    // but only under the exact account + Workspace principal that opened it.
    const routeSnapshot = routeProjectSnapshotRef.current;
    const routeSnapshotContext =
      routeSnapshot?.workspaceContext
      ?? routeSnapshot?.workspaceScope?.context
      ?? null;
    const reconciledRouteProject = routeSnapshot?.project.id === updated.id
      ? reconcileProjectMutationResult(routeSnapshot.project, updated)
      : updated;
    const routeSnapshotMatches =
      routeRef.current.kind === 'project'
      && routeRef.current.projectId === updated.id
      && routeSnapshot?.project.id === updated.id
      && routeSnapshot.accountGeneration === accountGeneration
      && (routeSnapshot.project.workspaceId ?? null)
        === (reconciledRouteProject.workspaceId ?? null)
      && (
        routeSnapshotContext === null && projectContext === null
        || (
          routeSnapshotContext !== null
          && projectContext !== null
          && workspaceIdentityCacheKey(routeSnapshotContext)
            === workspaceIdentityCacheKey(projectContext)
        )
      );
    if (routeSnapshotMatches) {
      routeProjectSnapshotRef.current = {
        ...routeSnapshot,
        project: reconciledRouteProject,
      };
      setRouteProjectSnapshotRevision((current) => current + 1);
    }
    setProjects((curr) => curr.map((p) =>
      p.id === updated.id ? reconcileProjectMutationResult(p, updated) : p
    ));
    if (projectContext) {
      patchProjectDisplaySnapshots({
        accountGeneration,
        context: projectContext,
        patch: (cachedProjects) => cachedProjects.map((project) =>
          project.id === updated.id ? { ...project, ...updated } : project),
      });
    }
  }, []);

  const handleProjectRenameStarted = useCallback((
    optimistic: Project,
  ): ProjectRenameFenceToken => {
    const context = projectRouteWorkspaceContextRef.current;
    const accountGeneration = currentWorkspaceAccountGeneration();
    const scopeKey = projectListScopeKey(context);
    projectListMutationVersionRef.current += 1;
    const mutationVersion = projectListMutationVersionRef.current;
    const key = JSON.stringify([accountGeneration, scopeKey, optimistic.id]);
    pendingProjectNameProjectionsRef.current.set(
      key,
      {
        accountGeneration,
        scopeKey,
        project: optimistic,
        mutationVersion,
        confirmed: false,
      },
    );
    return {
      accountGeneration,
      scopeKey,
      projectId: optimistic.id,
      mutationVersion,
    };
  }, []);

  const handleProjectRenameSettled = useCallback((
    token: ProjectRenameFenceToken | null,
    confirmed: Project,
  ) => {
    if (!token || token.projectId !== confirmed.id) return;
    const key = JSON.stringify([token.accountGeneration, token.scopeKey, token.projectId]);
    const pending = pendingProjectNameProjectionsRef.current.get(key);
    if (!pending || pending.mutationVersion !== token.mutationVersion) return;
    if (token.accountGeneration === currentWorkspaceAccountGeneration()) {
      updateRecentlyOpenedProjectName(confirmed);
    }
    pending.project = confirmed;
    pending.confirmed = true;
  }, []);

  // ProjectView's prompt-context signature derives from SkillSummary /
  // DesignSystemSummary fields, so a body-only registry edit (same name,
  // description, etc.) leaves every signature unchanged and the active
  // preview keeps serving stale prompt context. Settings → Skills /
  // Settings → Design Systems call back through these handlers after
  // every successful mutation; we drop any pool entry whose project
  // depends on the affected id — active or parked — so the next mount
  // recomposes the system prompt with the new body.

  const handleSkillsChanged = useCallback(
    (affectedSkillId?: string) => {
      void refreshSkills();
      void fetchDesignTemplates().then((list) => setDesignTemplates(list));
      iframeKeepAlivePool.evictMatching(
        (entry) => {
          if (entry.fileName.includes(PUBLISHED_READONLY_PREVIEW_KEY)) return false;
          const proj = projectsRef.current.find((p) => p.id === entry.projectId);
          if (!proj) return false;
          if (affectedSkillId) return proj.skillId === affectedSkillId;
          return proj.skillId != null;
        },
        { includeActive: true },
      );
    },
    [iframeKeepAlivePool, refreshSkills],
  );

  const handlePluginsChanged = useCallback((
    context: WorkspaceCollabContext | null,
    accountGeneration: number,
  ) => {
    invalidatePluginCatalogCache({ workspaceContext: context, accountGeneration });
    window.dispatchEvent(new CustomEvent('open-design:plugins-changed'));
  }, []);

 teamResourceRefreshRefs.current.skill = handleSkillsChanged;
 teamResourceRefreshRefs.current.plugin = handlePluginsChanged;
 teamResourceRefreshRefs.current.catchUp = () => {
   // Focus/reconnect is snapshot catch-up, not a mutation. Keep project
   // previews intact and never fan out the plugin mutation CustomEvent.
   void refreshSkills();
 };
  // The AddSkillDialog dispatches `personal:skill-refresh` after a successful
  // install. App owns the global skills catalog, so listen here to refresh it
  // even when the dialog was opened from the composer "+" menu (not from
  // /personal-all, whose CloudSkillList listens on its own).
  useEffect(() => {
    function handleSkillRefresh() {
      void refreshSkills();
    }
    window.addEventListener('personal:skill-refresh', handleSkillRefresh);
    return () => window.removeEventListener('personal:skill-refresh', handleSkillRefresh);
  }, [refreshSkills]);

  // The project list belongs to the shell's ambient Workspace and is cleared
  // immediately when the navigation rail switches A -> B. An already-open
  // project is not ambient: retain its persisted row independently so that
  // clearing/replacing the Home catalog cannot tear down ProjectView, lose the
  // exact A authority, or reinterpret the same route under B.
  const routeProjectSnapshotRef = useRef<RouteProjectSnapshot | null>(null);
  const recentProjectTabSnapshotsRef = useRef(new Map<string, RouteProjectSnapshot>());
  const departingProjectTabRef = useRef<RouteProjectSnapshot | null>(null);
  const shouldRetainTaskPreview = useCallback((projectId: string) => {
    const departing = departingProjectTabRef.current;
    if (departing?.project.id !== projectId) return false;
    departingProjectTabRef.current = null;
    return departing.accountGeneration === currentWorkspaceAccountGeneration();
  }, []);
  const restoreProjectTab = useCallback((projectId: string) => {
    const previousRoute = routeRef.current;
    const departing = previousRoute.kind === 'project' && previousRoute.projectId !== projectId
      ? recentProjectTabSnapshotsRef.current.get(previousRoute.projectId)
      : undefined;
    departingProjectTabRef.current = departing?.workspaceContext
      && workspaceIdentityCacheKey(departing.workspaceContext)
        === workspaceIdentityCacheKey(projectRouteWorkspaceContextRef.current)
      ? departing : null;

    const saved = recentProjectTabSnapshotsRef.current.get(projectId);
    if (
      !saved?.workspaceContext
      || saved.accountGeneration !== currentWorkspaceAccountGeneration()
      || workspaceContextStateRef.current.identityChangePending
      || locallyDeletedProjectIdsRef.current.has(projectId)
    ) return;
    const { workspaceId } = saved.workspaceContext;
    const listedProject = projectsRef.current.find((project) => project.id === projectId);
    if (listedProject && listedProject.workspaceId !== workspaceId) return;
    const ambient = workspaceContextRef.current;
    const context = ambient?.workspaceId === workspaceId
      ? ambient
      : readCachedBoundProjectWorkspaceContext(workspaceId);
    if (
      !context
      || context.workspaceMemberId !== saved.workspaceContext.workspaceMemberId
      || context.memberStatus !== 'active'
      || context.lifecycleState === 'deleted'
      || context.role === 'guest'
    ) return;
    // Keep the row and file position visible while independently rechecking the
    // workspace binding. Historical scopes must not short-circuit that check.
    routeProjectSnapshotRef.current = {
      ...saved,
      workspaceScope: undefined,
      workspaceContext: undefined,
      restoredTabContext: context,
    };
  }, []);
  const [, setRouteProjectSnapshotRevision] = useState(0);
  const activeAccountGeneration = currentWorkspaceAccountGeneration();
  let loadedActiveProject: Project | null = null;
  if (route.kind === 'project') {
    const listedProject = projects.find((project) => project.id === route.projectId);
    if (listedProject) {
      const previous = routeProjectSnapshotRef.current;
      const openingWitness = projectOpenWorkspaceWitnessRef.current;
      const exactOpeningContext =
        openingWitness?.projectId === listedProject.id
        && openingWitness.projectWorkspaceId === listedProject.workspaceId
        && openingWitness.accountGeneration === activeAccountGeneration
          ? openingWitness.context
          : null;
      const preservesBootstrapWitness =
        previous?.project.id === listedProject.id
        && previous.accountGeneration === activeAccountGeneration
        && previous.project.workspaceId === listedProject.workspaceId;
      routeProjectSnapshotRef.current = {
        project: listedProject,
        accountGeneration: activeAccountGeneration,
        capturedAfterListGeneration: latestAppliedProjectListGenerationRef.current,
        projectDetailAuthoritative: false,
        ...(preservesBootstrapWitness && previous.workspaceScope
          ? { workspaceScope: previous.workspaceScope }
          : {}),
        ...(preservesBootstrapWitness && previous.resolvedDir !== undefined
          ? { resolvedDir: previous.resolvedDir }
          : {}),
        ...(preservesBootstrapWitness && previous.folderId !== undefined
          ? { folderId: previous.folderId }
          : {}),
        ...(preservesBootstrapWitness && previous.workspaceContext
          ? { workspaceContext: previous.workspaceContext }
          : exactOpeningContext
            ? { workspaceContext: exactOpeningContext }
            : {}),
        ...(preservesBootstrapWitness && previous.restoredTabContext
          ? { restoredTabContext: previous.restoredTabContext }
          : {}),
        ...((preservesBootstrapWitness && previous.awaitingFirstMaterialization)
          || listedProject.metadata?.sharedProjectPlaceholderAt != null
          ? { awaitingFirstMaterialization: true }
          : {}),
      };
      if (exactOpeningContext) projectOpenWorkspaceWitnessRef.current = null;
    } else if (
      routeProjectSnapshotRef.current?.project.id !== route.projectId
      || routeProjectSnapshotRef.current.accountGeneration !== activeAccountGeneration
      || (
        appliedProjectListWitness?.scopeKey === currentProjectListScope
        && appliedProjectListWitness.workspaceView === 'all'
        && appliedProjectListWitness.generation
          > routeProjectSnapshotRef.current.capturedAfterListGeneration
        && !appliedProjectListWitness.projectIds.has(route.projectId)
        && workspaceContext?.workspaceId
          === routeProjectSnapshotRef.current.project.workspaceId
      )
    ) {
      recentProjectTabSnapshotsRef.current.delete(route.projectId);
      routeProjectSnapshotRef.current = null;
    }
    loadedActiveProject =
      listedProject
      ?? routeProjectSnapshotRef.current?.project
      ?? null;
  } else {
    routeProjectSnapshotRef.current = null;
  }
  // A fresh project deep link starts before the shell's ambient Workspace
  // context has resolved. Derive the exact caller from the persisted project
  // binding + signed-in account directory instead; this is independent of
  // whichever Workspace another tab or the navigation rail currently selects.
  const projectWorkspaceSnapshot = routeProjectSnapshotRef.current?.project.id === loadedActiveProject?.id
    ? routeProjectSnapshotRef.current
    : null;
  const projectRouteWorkspaceContext = useProjectRouteWorkspaceContext(
    loadedActiveProject?.workspaceId,
    workspaceContextState,
    projectWorkspaceSnapshot?.workspaceContext ?? projectWorkspaceSnapshot?.workspaceScope?.context,
    { bootstrapFromLocalScope: !projectWorkspaceSnapshot?.workspaceContext },
  );
  // Never mount ProjectView around the synthetic "Untitled" placeholder. Its
  // effects immediately fan out project-owned reads, but before the project
  // list lands there is no persisted Workspace id with which to scope them.
  // Waiting for the real row is the authorization gate that turns the cold
  // start from two headerless 400 waves plus a scoped retry into one scoped
  // wave. Unbound local projects still mount as soon as their real row lands.
  const activeProject = loadedActiveProject;
  const restoredTabContext = routeProjectSnapshotRef.current?.restoredTabContext;
  const activeProjectWorkspaceContext = activeProject
    ? projectRouteWorkspaceContext.context
      ?? (projectRouteWorkspaceContext.loading || projectRouteWorkspaceContext.failure === 'unavailable'
        ? restoredTabContext ?? null
        : null)
    : null;
  // A list-created snapshot can precede its exact route identity. Retain that
  // verified identity so later mutations can update the snapshot even after
  // the ambient workspace list has switched away from this open project.
  const routeSnapshot = routeProjectSnapshotRef.current;
  if (
    projectRouteWorkspaceContext.context
    && routeSnapshot
    && routeSnapshot.project.id === activeProject?.id
    && routeSnapshot.accountGeneration === activeAccountGeneration
    && routeSnapshot.project.workspaceId === projectRouteWorkspaceContext.context.workspaceId
  ) {
    routeProjectSnapshotRef.current = {
      ...routeSnapshot,
      workspaceContext: projectRouteWorkspaceContext.context,
    };
  }
  const routeProjectId = route.kind === 'project' ? route.projectId : null;
  const activeRouteProjectId = activeProject?.id;
  const activeProjectRouteFailure = deepLinkResolutionFailure?.projectId === routeProjectId
    ? deepLinkResolutionFailure?.failure
    : undefined;
  const activeProjectAccessRevoked = activeProjectRouteFailure === 'access-revoked';
  useEffect(() => {
    setDeepLinkResolutionFailure((current) =>
      current?.restoredTab && current.projectId !== routeProjectId ? null : current,
    );
  }, [routeProjectId]);
  useEffect(() => {
    if (!activeRouteProjectId || !restoredTabContext) return;
    const controller = new AbortController();
    const discardRestoredTask = () => {
      if (
        controller.signal.aborted
        || currentWorkspaceAccountGeneration() !== activeAccountGeneration
        || routeProjectSnapshotRef.current?.project.id !== activeRouteProjectId
        || routeProjectSnapshotRef.current.restoredTabContext !== restoredTabContext
      ) return;
      recentProjectTabSnapshotsRef.current.delete(activeRouteProjectId);
      routeProjectSnapshotRef.current = null;
      invalidateHtmlSourceSnapshotProject(activeRouteProjectId);
      iframeKeepAlivePool.evictProject(activeRouteProjectId, { includeActive: true });
      setDeepLinkResolutionFailure({
        projectId: activeRouteProjectId, failure: 'access-revoked', restoredTab: true,
      });
    };
    // ProjectView joins this scoped read. It also refreshes files and tabs
    // independently of the route, with its own cancellation on navigation.
    void fetchProjectWorkspaceScope(activeRouteProjectId, controller.signal, {
      workspaceAuthority: restoredTabContext,
      workspaceIdentityKey: workspaceIdentityCacheKey(restoredTabContext),
    }).then((scope) => {
      if (scope.workspaceId !== restoredTabContext.workspaceId) {
        discardRestoredTask();
      } else if (scope.kind !== 'unavailable'
        && projectWorkspaceContext(scope)?.workspaceMemberId !== restoredTabContext.workspaceMemberId
      ) {
        discardRestoredTask();
      }
    }, (error: unknown) => {
      if (
        error instanceof ProjectWorkspaceScopeFetchError
        && (error.failure === 'forbidden' || error.status === 401 || error.status === 404)
      ) discardRestoredTask();
    });
    return () => controller.abort();
  }, [activeRouteProjectId, activeAccountGeneration, restoredTabContext, iframeKeepAlivePool]);

  useEffect(() => {
    if (
      !activeRouteProjectId
      || !projectRouteWorkspaceContext.context
      || projectRouteWorkspaceContext.context.role === 'guest'
      || projectRouteWorkspaceContext.failure
      || activeProjectRouteFailure
      || recentlyOpenedSharedWithMeWorkspaceId(activeRouteProjectId) !== null
    ) return;
    const snapshot = routeProjectSnapshotRef.current;
    if (!snapshot?.workspaceContext || snapshot.awaitingFirstMaterialization) return;
    const snapshots = recentProjectTabSnapshotsRef.current;
    snapshots.delete(activeRouteProjectId);
    snapshots.set(activeRouteProjectId, snapshot);
    if (snapshots.size > MAX_RECENT_PROJECT_TAB_SNAPSHOTS) {
      snapshots.delete(snapshots.keys().next().value!);
    }
  }, [
    activeProject,
    activeRouteProjectId,
    activeProjectRouteFailure,
    projectRouteWorkspaceContext.context,
    projectRouteWorkspaceContext.failure,
  ]);
  projectRouteWorkspaceContextRef.current = activeProjectWorkspaceContext;
  // Card clicks already record the full project. This catches deep links and
  // later re-entries into the same project route, where only the open time
  // should move so Home's recent strip re-sorts without losing card metadata.
  useEffect(() => {
    if (route.kind !== 'project' || !activeProject) return;
    touchRecentlyOpenedProject(activeProject.id);
  }, [activeProject, route.kind]);
  useEffect(() => {
    const pending = amrAuthRetryContinuationRef.current;
    if (!pending) return;
    if (route.kind === 'home' && route.view === 'settings') {
      // This is the one permitted non-project route: the failed-turn CTA
      // deliberately opens AMR Settings and ProjectView unmounts while the
      // authorization attempt is in flight. Every other route exit clears the
      // continuation below.
      return;
    }
    if (!routeStillMatchesAmrAuthRetryContinuation(pending, route)) {
      clearAmrAuthRetryContinuation(pending);
      return;
    }
    if (projectRouteWorkspaceContext.failure) {
      clearAmrAuthRetryContinuation(pending);
      return;
    }
    // A null context is the expected fail-closed refresh window. Wait for the
    // fresh exact witness rather than borrowing or latching the old one.
    if (
      activeProjectWorkspaceContext
      && workspaceIdentityCacheKey(activeProjectWorkspaceContext)
        !== pending.workspaceIdentityKey
    ) {
      clearAmrAuthRetryContinuation(pending);
    }
  }, [
    activeProjectWorkspaceContext,
    amrAuthRetryContinuation,
    clearAmrAuthRetryContinuation,
    projectRouteWorkspaceContext.failure,
    route,
  ]);
  // Workspace tabs are account-global, not workspace-scoped. Personal, shared,
  // team directories, projects, and first-party tools all participate in one
  // tab strip for the signed-in account. We still fail closed while the account
  // identity itself is unresolved, and a real account change gets a distinct
  // global scope so tabs never leak across users.
  const workspaceTabsIdentityScopeKey =
    identityScopeKey === null || nextTabScopeAccountId === UNSET_ACCOUNT_BUCKET
      ? null
      : `${nextTabScopeAccountId}::global`;
  const tabCatalogContext = workspaceResourceReadContext(workspaceContextState);
  const tabCatalogScopeKey = projectListScopeKey(tabCatalogContext);
  // An open task retains its bound Workspace while the rail selects another.
  const activeTabCatalogContext = projectRouteWorkspaceContext.context?.workspaceType === 'team'
    ? projectRouteWorkspaceContext.context
    : null;
  const activeTabCatalogScopeKey = projectListScopeKey(activeTabCatalogContext);
  const entryAlreadyReadsCatalog = entryKeepAliveMountedRef.current
    && activeTabCatalogScopeKey === tabCatalogScopeKey;
  const { projects: activeTabTeamProjects } = useTeamProjects(
    entryAlreadyReadsCatalog ? null : activeTabCatalogContext,
  );
  const activeTabCatalogProject = activeTabTeamProjects.find((project) =>
    project.projectId === activeProject?.id
  );
  const teamProjectTitles = useSyncExternalStore(
    subscribeTeamProjectCatalog,
    () => workspaceTabsIdentityScopeKey === null
      ? null
      : lastResolvedTeamProjects(tabCatalogContext),
    () => null,
  );
  const tabCatalogProjectsById = useMemo(
    () => new Map(teamProjectTitles?.map((project) => [project.projectId, project])),
    [teamProjectTitles],
  );
  const resolveProjectDisplayName = (project: Project, context: WorkspaceCollabContext | null) => {
    if (!context || project.workspaceId !== context.workspaceId) return undefined;
    const authoritativeName = authoritativeProjectNames[
      projectViewAuthorizationLifetimeKey(project.id, context)
    ];
    if (authoritativeName) return authoritativeName;

    const scopeKey = projectListScopeKey(context);
    const catalogProject = (
      project.id === activeProject?.id && scopeKey === activeTabCatalogScopeKey
        ? activeTabCatalogProject
        : undefined
    ) ?? (scopeKey === tabCatalogScopeKey ? tabCatalogProjectsById.get(project.id) : undefined);
    const catalogName = catalogProject?.name?.trim();
    const catalogIsNewer = (catalogProject?.updatedAt ?? 0) > project.updatedAt;
    if (!catalogName || !catalogIsNewer) return undefined;

    // Another client can rename the owner's task while this local
    // copy lags. An in-flight local rename still owns its preview.
    const pending = pendingProjectNameProjectionsRef.current.get(
      JSON.stringify([workspaceAccountGeneration, scopeKey, project.id]),
    );
    return pending?.confirmed === false ? undefined : catalogName;
  };
  const activeProjectDisplayName = activeProject
    ? resolveProjectDisplayName(activeProject, activeProjectWorkspaceContext)
    : undefined;
  const loadWorkspaceTabProjectName = useCallback(async (projectId: string) => {
    const accountGeneration = currentWorkspaceAccountGeneration();
    const result = await bootstrapProjectRoute(projectId, { accountGeneration });
    return result.kind === 'found' && currentWorkspaceAccountGeneration() === accountGeneration
      ? result.project.name?.trim() || null
      : null;
  }, []);
  const activeAuthoritativeProjectName =
    route.kind === 'project'
      ? authoritativeProjectNames[
          projectViewAuthorizationLifetimeKey(
            route.projectId,
            activeProjectWorkspaceContext,
          )
        ]
      : undefined;
  const activeProjectAuthorizationKey =
    route.kind === 'project'
      ? projectViewAuthorizationLifetimeKey(
          route.projectId,
          activeProjectWorkspaceContext,
        )
      : null;

  // A full-page refresh/deep link does not pass through EntryShell's card
  // click, and the local list may already contain a stale shared-project row.
  // Calibrate that bound row from the hub catalog as soon as both the route and
  // workspace identity have settled. This closes the path where the effect
  // below skipped resolution merely because SQLite returned "some" row.
  useEffect(() => {
    if (route.kind !== 'project') return;
    if (!loadedActiveProject?.workspaceId) return;
    if (!activeProjectWorkspaceContext) return;
    if (!activeProjectAuthorizationKey || activeAuthoritativeProjectName) return;
    void resolveAuthoritativeProjectName(route.projectId, activeProjectAuthorizationKey);
  }, [
    route.kind,
    route.kind === 'project' ? route.projectId : null,
    loadedActiveProject?.id,
    loadedActiveProject?.workspaceId,
    activeAuthoritativeProjectName,
    activeProjectAuthorizationKey,
    activeProjectWorkspaceContext,
    resolveAuthoritativeProjectName,
  ]);

  // Deep-linked route to a project we don't have yet (e.g. after a refresh
  // that finishes after the project list comes back, OR a member's first-ever
  // open of a project their team just shared with them). Fetch it in the
  // background so the view can render rather than bouncing to home.
  //
  // A member's first open of a freshly-shared project is a genuine race: the
  // hub already confirms the project belongs to their team, but the local
  // sqlite mirror (materialized by POST /collab/pull's registerPulledProject,
  // or by ProjectView's own /collab/status poll firing
  // ensureSharedProjectPlaceholder — see collab-sync.ts) hasn't landed yet. A
  // single immediate miss used to be indistinguishable from "this project
  // doesn't exist / I have no access", and navigated the member straight back
  // to Home mid-sync. `pullTeamSharedProjectIfAvailable`'s
  // `isTeamShared` is the reliable signal here: it comes from the hub-backed
  // `/api/workspace/projects/team` catalog, not from local sqlite state that
  // can simply be running behind. Retry on that signal for a short bounded
  // window, and once the hub has confirmed team membership even once, never
  // fall through to the not-found/navigate-home path for this project — only
  // a hub-confirmed absence does.
  useEffect(() => {
    if (route.kind !== 'project' || activeProjectAccessRevoked) return;
    if (loadedActiveProject) return;
    if (projects.some((p) => p.id === route.projectId)) return;
    let cancelled = false;
    const projectId = route.projectId;
    setDeepLinkResolutionFailure((current) =>
      current?.projectId === projectId ? null : current
    );
    const deepLinkContext = workspaceContextRef.current;
    const deepLinkIdentity = workspaceIdentityCacheKey(deepLinkContext);
    const identityChanged = () =>
      workspaceIdentityCacheKey(workspaceContextRef.current) !== deepLinkIdentity;
    const accountGeneration = currentWorkspaceAccountGeneration();
    const accountChanged = () =>
      currentWorkspaceAccountGeneration() !== accountGeneration;
    void (async () => {
      const openingWitness = projectOpenWorkspaceWitnessRef.current;
      const exactOpenContext =
        openingWitness?.projectId === projectId
        && openingWitness.accountGeneration === accountGeneration
          ? openingWitness.context
          : null;
      const bootstrap = await bootstrapProjectRoute(projectId, {
        accountGeneration,
        exactContext: exactOpenContext,
      });
      // This scope came from the project's persisted binding, not the shell's
      // selection. Ambient null -> B settlement and A -> B navigation cannot
      // invalidate it; only a real account boundary can.
      if (cancelled || accountChanged()) return;
      if (bootstrap.kind === 'found') {
        routeProjectSnapshotRef.current = {
          project: bootstrap.project,
          accountGeneration,
          capturedAfterListGeneration: latestAppliedProjectListGenerationRef.current,
          projectDetailAuthoritative: true,
          workspaceScope: bootstrap.scope,
          resolvedDir: bootstrap.resolvedDir,
          folderId: bootstrap.folderId,
          awaitingFirstMaterialization:
            bootstrap.project.metadata?.sharedProjectPlaceholderAt != null,
        };
        setRouteProjectSnapshotRevision((current) => current + 1);
        return;
      }
      if (bootstrap.kind === 'forbidden') {
        setDeepLinkResolutionFailure({ projectId, failure: 'missing' });
        return;
      }
      if (bootstrap.kind === 'unavailable') {
        // The optimistic bootstrap races the daemon health/list boot on purpose.
        // A transport miss before those settle is not terminal; the dependency
        // change below retries the bootstrap through its evicted failure key.
        if (projectsLoading || !daemonLive) return;
        setDeepLinkResolutionFailure({
          projectId,
          failure: 'materialization-failed',
        });
        return;
      }
      // A verified Team identity can bootstrap independently of the shell's
      // project list, so begin local authority + background content work now.
      const firstOpenTeamContext = exactOpenContext ?? deepLinkContext;
      if (
        firstOpenTeamContext?.workspaceType === 'team'
        && firstOpenTeamContext.memberStatus === 'active'
        && firstOpenTeamContext.lifecycleState === 'active'
      ) {
        const progressive = await bootstrapFirstOpenTeamProjectRoute(projectId, {
          accountGeneration,
          exactContext: firstOpenTeamContext,
        });
        if (
          cancelled
          || accountChanged()
          || (!exactOpenContext && identityChanged())
        ) return;
        if (progressive.kind === 'found') {
          routeProjectSnapshotRef.current = {
            project: progressive.project,
            accountGeneration,
            capturedAfterListGeneration: latestAppliedProjectListGenerationRef.current,
            projectDetailAuthoritative: true,
            workspaceScope: progressive.scope,
            resolvedDir: progressive.resolvedDir,
            folderId: progressive.folderId,
            workspaceContext: firstOpenTeamContext,
            awaitingFirstMaterialization:
              progressive.awaitingFirstMaterialization,
          };
          setRouteProjectSnapshotRevision((current) => current + 1);
          return;
        }
        if (progressive.kind === 'forbidden') {
          setDeepLinkResolutionFailure({ projectId, failure: 'missing' });
          return;
        }
        // `not-found` can be a hub propagation race and `unavailable` includes
        // old daemons that registered an unbound placeholder. Both retain the
        // proven, bounded full-pull fallback below.
      }
      // The exact Team bootstrap above is independent of the shell project
      // list, so it intentionally starts while that list is still loading.
      // Only the legacy catalog+blocking-pull fallback waits for ambient boot.
      if (projectsLoading || !daemonLive) return;
      const resolution = await resolveDeepLinkedTeamSharedProject(projectId, {
        getProject: (id) => getProject(id, deepLinkContext),
        pullTeamSharedProjectIfAvailable: (id) =>
          pullTeamSharedProjectIfAvailable(id, deepLinkContext),
        delay,
        isCancelled: () => cancelled || identityChanged(),
      });
      if (cancelled || identityChanged()) return;
      if (resolution.kind === 'found') {
        const fetched = resolution.project;
        setProjects((curr) => {
          const existingIndex = curr.findIndex((candidate) => candidate.id === fetched.id);
          if (existingIndex < 0) {
            return [...curr, fetched];
          }
          return curr.map((candidate) => (candidate.id === fetched.id ? fetched : candidate));
        });
        return;
      }
      // The hub confirmed at least once during the retry window that this
      // project belongs to the caller's team: it exists and they have access.
      // Local materialization is just still catching up — leave the route
      // alone instead of bouncing the member off a project they can see, but
      // stop the spinner and offer an explicit retry after the bounded window.
      if (resolution.kind === 'still-materializing') {
        setDeepLinkResolutionFailure({
          projectId,
          failure: 'materialization-failed',
        });
        return;
      }
      const request = beginProjectListRequest('all');
      let list: Project[];
      try {
        list = await listCurrentWorkspaceProjects({
          throwOnError: true,
          workspaceView: 'all',
        });
      } catch {
        setDeepLinkResolutionFailure({
          projectId,
          failure: 'materialization-failed',
        });
        return;
      }
      if (cancelled || identityChanged()) return;
      const applied = reconcileFetchedProjects(list, request);
      if (!applied) return;
      const fetchedProject = locallyDeletedProjectIdsRef.current.has(projectId)
        ? undefined
        : list.find((p) => p.id === projectId);
      const staleRequest = request.mutationVersion < projectListMutationVersionRef.current;
      const knownLocalProject =
        staleRequest && pendingLocalProjectIdsRef.current.has(projectId);
      if (!fetchedProject && !knownLocalProject) {
        setDeepLinkResolutionFailure({ projectId, failure: 'missing' });
      }
    })().catch(() => {
      if (cancelled || identityChanged()) return;
      setDeepLinkResolutionFailure({
        projectId,
        failure: 'materialization-failed',
      });
    });
    return () => {
      cancelled = true;
    };
  }, [
    route,
    loadedActiveProject,
    projects,
    projectsLoading,
    daemonLive,
    deepLinkRetryRevision,
    activeProjectAccessRevoked,
    beginProjectListRequest,
    listCurrentWorkspaceProjects,
    reconcileFetchedProjects,
  ]);

  const openSettings = useCallback((
    section: SettingsSection = 'execution',
    opts?: { highlight?: SettingsHighlight },
  ) => {
    if (section === 'composio' || section === 'mcpClient' || section === 'integrations') {
      settingsReturnTargetRef.current = null;
      setIntegrationInitialTab(
        section === 'composio'
          ? 'connectors'
          : section === 'mcpClient'
            ? 'mcp'
            : 'use-everywhere',
      );
      navigate({ kind: 'home', view: 'integrations' });
      return;
    }
    const currentRoute = routeRef.current;
    if (currentRoute.kind !== 'home' || currentRoute.view !== 'settings') {
      // Keep the outgoing tab strip's width when Settings unmounts the controls.
      settingsTabsRightInsetRef.current = document.documentElement.style.getPropertyValue(
        '--workspace-tabs-right-safe-area',
      );
    }
    settingsReturnTargetRef.current =
      currentRoute.kind === 'project' && identityScopeKey !== null
        ? {
            route: { ...currentRoute },
            accountGeneration: currentWorkspaceAccountGeneration(),
            identityScopeKey,
          }
        : null;
    setSettingsWelcome(false);
    setSettingsInitialSection(section);
    setSettingsHighlight(opts?.highlight ?? null);
    navigate({ kind: 'home', view: 'settings' });
  }, [identityScopeKey]);

  // Entry point from the failed-run AMR nudge: open Settings on the execution
  // section and flag the AMR agent card for a one-shot scroll-into-view +
  // highlight (and a sign-in coachmark when not yet authorized).
  const openAmrSettings = useCallback(() => {
    openSettings('execution', { highlight: 'amr' });
  }, [openSettings]);

  const openMcpSettings = useCallback(() => {
    setIntegrationInitialTab('mcp');
    navigate({ kind: 'home', view: 'integrations' });
  }, []);

  // The composer "+" menu's "add plugin" / "add connector" rows route to the
  // home plugin-registry / connector-integration surfaces.
  const openPluginRegistry = useCallback(() => {
    navigate({ kind: 'home', view: 'plugins' });
  }, []);

  const openConnectorIntegrations = useCallback(() => {
    setIntegrationInitialTab('connectors');
    navigate({ kind: 'home', view: 'integrations' });
  }, []);

  const handleCompleteOnboarding = useCallback(() => {
    const current = latestPersistedConfigRef.current;
    if (current.onboardingCompleted) return;
    const next: AppConfig = { ...current, onboardingCompleted: true };
    latestPersistedConfigRef.current = next;
    saveConfig(next);
    void syncConfigToDaemon(next);
    setConfig(next);
  }, []);

  // Cmd+, (mac) / Ctrl+, (win/linux) opens Settings. Capture phase so we
  // beat the browser's default Preferences dialog. Platform-gated so
  // meta/ctrl don't conflict across OS.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const primary = isMacPlatform() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (primary && !e.shiftKey && !e.altKey && e.key === ',') {
        if (e.isComposing) return;
        e.preventDefault();
        openSettings();
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [openSettings]);

  // When the user lands on the entry view (route.kind === 'home'), pull
  // a fresh template list. The template store is global — if they just
  // saved a template inside a project, returning home should reflect it
  // immediately in the From-template tab without forcing a page reload.
  useEffect(() => {
    if (route.kind !== 'home') return;
    void refreshTemplates();
  }, [route.kind, refreshTemplates]);

  // Functional-skills-only enabled subset — what ProjectView's chat
  // composer @-picker should see. Without this, a skill the user has
  // disabled in Settings still appears in an existing project's @-mention
  // popover and can ride along to the daemon via skillIds, breaking the
  // Library toggle for projects opened on the post-split branch.
  const enabledFunctionalSkills = useMemo(
    () =>
      skills.filter(
        (s) => !(config.disabledSkills ?? []).includes(s.id),
      ),
    [skills, config.disabledSkills],
  );
  // Templates-only enabled subset — what the EntryView Templates gallery
  // actually renders. Filtering in App keeps the EntryView prop surface
  // narrow ("here are the templates the user has not disabled").
  const enabledDesignTemplates = useMemo(
    () =>
      designTemplates.filter(
        (s) => !(config.disabledSkills ?? []).includes(s.id),
      ),
    [designTemplates, config.disabledSkills],
  );

  const handleCloseSettings = () => {
    // Closing Settings is still the canonical "I'm done" gesture now that
    // there is no global Save button. The same close path is shared by the
    // legacy modal and the full-page route. We mark onboardingCompleted on
    // close so the welcome modal stops re-prompting on every refresh,
    // regardless of whether the user changed anything during the session.
    const next = resolveSettingsCloseConfig(config, latestPersistedConfigRef.current);
    if (!next.onboardingCompleted || !config.onboardingCompleted) {
      latestPersistedConfigRef.current = next;
      saveConfig(next);
      void syncConfigToDaemon(next);
      setConfig(next);
    }
    setSettingsOpen(false);
    settingsDraftConfigRef.current = null;
    setSettingsHighlight(null);
    if (route.kind === 'home' && route.view === 'settings') {
      const returnTarget = settingsReturnTargetRef.current;
      settingsReturnTargetRef.current = null;
      const returnIdentityStillMatches = Boolean(
        returnTarget
        && returnTarget.accountGeneration === currentWorkspaceAccountGeneration()
        && returnTarget.identityScopeKey === identityScopeKey
      );
      navigate(
        returnIdentityStillMatches && returnTarget
          ? returnTarget.route
          : { kind: 'home', view: 'home' },
      );
    }
  };

  const handleActiveCloudSignOut = useCallback(async () => {
    const order = defaultExecutionSelectionOrder.current;
    order.saved = ++order.requested;
    const next = resetExecutionConfigAfterSignOut(latestPersistedConfigRef.current);
    latestPersistedConfigRef.current = next;
    saveConfig(next);
    setConfig(next);
    setProviderModelsCache({});
    setSettingsOpen(false);
    settingsDraftConfigRef.current = null;
    setSettingsHighlight(null);
    navigate({ kind: 'home', view: 'onboarding' });
    await syncConfigToDaemon(next, { allowOnboardingReset: true });
  }, []);

  const renderSettingsSurface = (presentation: 'modal' | 'page') => (
    <Suspense fallback={<CenteredLoader label={t('common.loading')} />}>
    <SettingsDialog
      presentation={presentation}
      initial={config}
      agents={agents}
      agentsLoading={agentsLoading}
      daemonLive={daemonLive}
      appVersionInfo={appVersionInfo}
      welcome={presentation === 'modal' ? settingsWelcome : false}
      initialSection={settingsInitialSection}
      initialHighlight={settingsHighlight}
      persistedProjectWorkspaceId={
        route.kind === 'project'
          ? projects.find((project) => project.id === route.projectId)?.workspaceId ?? null
          : null
      }
      composioConfigLoading={composioConfigLoading}
     onPersist={handleConfigPersist}
     onDraftChange={handleSettingsDraftChange}
     onPersistComposioKey={handleConfigPersistComposioKey}
    onClose={handleCloseSettings}
     onAmrSignedOut={handleActiveCloudSignOut}
      onRefreshAgents={refreshAgents}
      onAmrLoginStatusChange={handleAmrLoginStatusChange}
      daemonMediaProviders={daemonMediaProviders}
      daemonMediaProvidersFetchState={daemonMediaProvidersFetchState}
      mediaProvidersNotice={mediaProvidersNotice}
      onReloadMediaProviders={reloadMediaProvidersFromDaemon}
      onProjectsRefresh={refreshProjects}
      onSkillsChanged={handleSkillsChanged}
      providerModelsCache={providerModelsCache}
      onProviderModelsCacheChange={setProviderModelsCache}
    />
    </Suspense>
  );

  // Phase 2B / spec §11.6 — marketplace deep UI dispatch. The
  // /marketplace and /marketplace/:id routes render outside the
  // EntryView / ProjectView split so the discovery surface stays
  // independent of any active project.
  let appMain: ReactNode;
  const pendingFirstRunOnboardingRoute =
    route.kind === 'home' &&
    route.view === 'home' &&
    config.onboardingCompleted !== true &&
    !daemonConfigLoaded;
  const entrySurfaceRouteActive =
    (route.kind === 'home' && !settingsPageActive) || route.kind === 'new-task';
  const entrySurfaceColdLoading =
    entrySurfaceRouteActive
    && route.kind === 'home'
    && route.view !== 'onboarding'
    && !entryKeepAliveMountedRef.current
    && (
      pendingFirstRunOnboardingRoute
      || (route.view !== 'home' && (projectsLoading || workspaceContextLoading))
    );
  const entrySurfaceActive = entrySurfaceRouteActive && !entrySurfaceColdLoading;
  if (
    entrySurfaceActive
    && route.kind === 'home'
    && route.view !== 'onboarding'
  ) {
    entryKeepAliveMountedRef.current = true;
  }
  const shouldMountEntrySurface =
    entrySurfaceActive || entryKeepAliveMountedRef.current
    || (clientType === 'desktop' && hostPlatform === 'win32');
  const entrySurface = shouldMountEntrySurface ? (
    <EntryView
      active={entrySurfaceActive}
      skills={enabledFunctionalSkills}
      designTemplates={enabledDesignTemplates}
      projects={projects}
      templates={templates}
      promptTemplates={promptTemplates}
      agents={agents}
      agentsLoading={agentsLoading || !daemonConfigLoaded}
      restoredAgents={restoredAgents}
      waitForModelCheck={restoredAgents ? waitForModelCheck : undefined}
      amrLoggedIn={amrLoginStatus?.loggedIn ?? null}
      amrSessionState={amrLoginStatus?.sessionState}
      amrAccountPlan={
        amrLoginStatus?.account?.plan?.trim()
        || amrLoginStatus?.user?.plan?.trim()
        || null
      }
      config={composerConfig}
      providerModelsCache={providerModelsCache}
      onProviderModelsCacheChange={setProviderModelsCache}
      integrationInitialTab={integrationInitialTab}
      composioConfigLoading={composioConfigLoading}
      daemonLive={daemonLive}
      onExecutionSelectionChange={handleDefaultExecutionSelectionChange}
      onModeChange={handleModeChange}
      onAgentChange={handleAgentChange}
      onAgentModelChange={handleAgentModelChange}
      onApiProtocolChange={handleApiProtocolChange}
      onApiModelChange={handleApiModelChange}
      onConfigPersist={handleConfigPersist}
     daemonAppConfigReady={daemonAppConfigReady}
     onSkillsRefresh={refreshSkills}
      onSkillsChanged={handleSkillsChanged}
      onRefreshAgents={refreshAgents}
      skillsLoading={
        workspaceSkills.identity !== currentWorkspaceCatalogIdentity || skillsLoading
      }
      projectsLoading={projectsLoading}
      promptTemplatesLoading={promptTemplatesLoading}
      onCreateProject={handleCreateProject}
      onCreatePluginShareProject={handleCreatePluginShareProject}
      onOpenProject={handleOpenProject}
      onOpenLiveArtifact={handleOpenLiveArtifact}
      onDeleteProject={handleDeleteProject}
      onDuplicateProject={handleDuplicateProject}
      onRenameProject={handleRenameProject}
      onProjectsRefresh={refreshProjectsStrict}
      onCopyProject={handleCopyProject}
      onCopySharedProject={handleCopySharedProject}
      onTeamProjectContentReady={handleTeamProjectContentReady}
      onPersistComposioKey={handleConfigPersistComposioKey}
      onOpenSettings={openSettings}
      onCompleteOnboarding={handleCompleteOnboarding}
      onSignedOut={handleActiveCloudSignOut}
      onAmrLoginStatusChange={handleAmrLoginStatusChange}
    />
  ) : null;
  if (pendingFirstRunOnboardingRoute) {
    appMain = (
      <div className="entry-shell entry-shell--no-header">
        <CenteredLoader label={t('entry.loadingWorkspace')} />
      </div>
    );
  } else if (route.kind === 'marketplace') {
    appMain = <MarketplaceView />;
  } else if (route.kind === 'marketplace-detail') {
    appMain = (
      <PluginDetailView
        pluginId={route.pluginId}
        workspaceContextState={workspaceContextState}
      />
    );
} else if (route.kind === 'collab-demo') {
  appMain = <CollabDemoView projectId={route.projectId} />;
 } else if (
  route.kind === 'external'
  && (route.resourceKey === 'himind' || route.resourceKey === AI_RESEARCH_RESOURCE_KEY)
 ) {
  // Federated tools own persistent iframes rendered below. Do not also mount the
  // fallback EntryView, which would cover or displace the iframe when its
  // singleton tab is activated again.
  appMain = null;
 } else if (route.kind === 'external') {
  appMain = (
    <iframe
      src={route.url}
      title={route.title}
      className="external-tab-iframe"
      style={{ width: '100%', height: '100%', border: 'none' }}
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
    />
  );
} else if (COMMUNITY_UI_VISIBLE && route.kind === 'community') {
    appMain = (
      <CommunityView
        onRemixTemplate={({ templateId, prompt }) => {
          // Remix carries the template's PROJECT along, not just its prompt:
          // duplicate the plugin's example artifact into a fresh project,
          // seed the composer with the template prompt, then open it on the
          // copied entry file (keep in sync with the EntryShell-embedded
          // community tab). Templates without a duplicable artifact fall
          // back to the old prompt-only project.
          return (async () => {
            const name = summarizeProjectNameFromPrompt(prompt) || t('common.untitled');
            try {
              // One resolved authority for BOTH requests: the create binds the
              // copied project to this workspace, and the seed patch is then
              // authorized against that same binding. A headerless create is
              // read by the daemon as a legacy caller and leaves the project
              // bound to no workspace at all, which is what kept remixed
              // projects out of the member's own 草稿 list.
              const writeContext = resolvedWorkspaceContextForWrite(workspaceContextState);
              const result = await duplicatePluginAsProject(templateId, { name }, writeContext);
              const seeded = await patchProject(
                result.projectId,
                { pendingPrompt: prompt },
                writeContext,
              );
              if (!seeded) {
                // The project itself exists and is bound — only the prompt seed
                // was refused. Keep the user on it (retrying through the catch
                // below would leave the copy orphaned and create a second,
                // empty project) and surface the dropped seed instead of
                // discarding it silently.
                console.error('Community remix: could not seed the template prompt.');
              }
              // Record the remixed project in localStorage so the Home strip
              // shows it immediately. Cover digest enrichment is handled by
              // enrichRecentlyOpenedProjectCovers() in EntryShell, which
              // batch-queries the daemon's projects table on Home load.
              recordRecentlyOpenedProject(result.project);
              navigate({
                kind: 'project',
                projectId: result.projectId,
                conversationId: result.conversationId,
                fileName: result.relPath,
              });
            } catch {
              await handleCreateProject({
                name,
                skillId: null,
                designSystemId: null,
                metadata: { kind: 'other', nameSource: 'prompt' },
                pendingPrompt: prompt,
              });
            }
          })();
        }}
        onUsePrompt={(target) => {
          seedHomeComposerPrompt(target.prompt);
          stashHomePromptHandoff(createPluginUseHandoff(Date.now(), target.templateId, {
            action: 'use',
            chipId: target.chipId,
            projectKind: target.projectKind,
          }));
          navigate({ kind: 'home', view: 'home' });
        }}
        onUsePlugin={(record, action, target) => {
          stashHomePromptHandoff(createPluginUseHandoff(Date.now(), record.id, {
            action,
            chipId: target.chipId,
            projectKind: target.projectKind,
          }));
          navigate({ kind: 'home', view: 'home' });
        }}
      />
    );
  } else if (settingsPageActive) {
    appMain = renderSettingsSurface('page');
  } else if (route.kind === 'project') {
    const pendingCreation =
      activeProject && pendingProjectCreation?.projectId === activeProject.id
        ? pendingProjectCreation
        : null;
    const routeSurfaceState = projectRouteSurfaceState({
      projectsLoading,
      hasActiveProject: activeProject !== null,
      daemonLive,
      resolutionFailure: activeProjectRouteFailure,
    });
    if (pendingCreation && activeProject) {
      // Same `div.app` element as the ProjectView branch below, deliberately.
      // React reconciles one element across the pending -> real hand-off, so
      // the `.app` entrance animation plays once for the whole transition
      // instead of restarting when ProjectView takes over (the pending surface
      // lives ~150ms, shorter than the 180ms animation, so a second mount read
      // as the project frame flashing twice).
      appMain = (
        <div className={`app ${appStyles.taskSurface}`}>
          <ProjectCreationPendingView
            project={activeProject}
            prompt={pendingCreation.prompt}
            agentId={config.agentId}
            onBack={handleBack}
          />
        </div>
      );
    } else if (
      routeSurfaceState === 'loading-projects'
      || routeSurfaceState === 'resolving-deep-link'
      || (
        activeProject
        && activeProject.workspaceId?.trim()
        && !activeProjectWorkspaceContext
        && projectRouteWorkspaceContext.loading
      )
    ) {
      appMain = (
        <div className={`app ${appStyles.taskSurface}`}>
          <CenteredLoader label={t('entry.loadingWorkspace')} />
        </div>
      );
    } else if (routeSurfaceState !== 'ready') {
      const canRetry = routeSurfaceState === 'materialization-failed';
      appMain = (
        <div className={`app ${appStyles.taskSurface}`}>
          <div className="centered-loader">
            <span role="alert">
              {routeSurfaceState === 'missing'
                ? t('project.missing')
                : t('connectors.unavailable')}
            </span>
            <Button
              onClick={
                canRetry
                  ? () => setDeepLinkRetryRevision((current) => current + 1)
                  : handleBack
              }
            >
              {canRetry
                ? t('promptTemplates.retry')
                : t('project.backToProjects')}
            </Button>
          </div>
        </div>
      );
    } else if (
      activeProject
      && projectRouteWorkspaceContext.failure
      && (
        projectRouteWorkspaceContext.failure === 'forbidden'
        || activeProjectWorkspaceContext === null
      )
    ) {
      appMain = (
        <div className={`app ${appStyles.taskSurface}`}>
          <div className="centered-loader">
            <span role="alert">
              {projectRouteWorkspaceContext.failure === 'forbidden'
                ? t('project.missing')
                : t('connectors.unavailable')}
            </span>
            <Button onClick={projectRouteWorkspaceContext.retry}>
              {t('promptTemplates.retry')}
            </Button>
          </div>
        </div>
      );
    } else if (activeProject) {
      const savedLayout = taskTabLayouts.get(activeProject.id);
      appMain = (
        <div className={`app ${appStyles.taskSurface}`}>
        <Suspense fallback={<CenteredLoader label={t('entry.loadingWorkspace')} />}>
        <ProjectView
            designSystems={[]}
         key={projectViewMountKey(
           activeProject.id,
            activeProject.workspaceId,
         )}
          project={activeProject}
          shouldRetainTaskPreview={shouldRetainTaskPreview}
          initialDesignFilesCollapsed={newTaskChatEntryRef.current === activeProject.id}
          initialWorkspaceLayout={
            savedLayout?.workspaceId === (activeProject.workspaceId ?? null)
              ? savedLayout.layout
              : undefined
          }
          onWorkspaceLayoutChange={saveTaskTabLayout}
          initialSharedWithMe={
            recentlyOpenedSharedWithMeWorkspaceId(activeProject.id) !== null
          }
          workspaceContextOverride={
            activeProject.workspaceId
              ? activeProjectWorkspaceContext
              : undefined
          }
          initialWorkspaceScope={
            routeProjectSnapshotRef.current?.project.id === activeProject.id
              ? routeProjectSnapshotRef.current.workspaceScope
              : undefined
          }
          initialProjectDetail={
            routeProjectSnapshotRef.current?.project.id === activeProject.id
            && routeProjectSnapshotRef.current.resolvedDir !== undefined
              ? {
                  project: routeProjectSnapshotRef.current.project,
                  resolvedDir: routeProjectSnapshotRef.current.resolvedDir,
                  folderId: routeProjectSnapshotRef.current.folderId ?? null,
                  authoritative:
                    routeProjectSnapshotRef.current.projectDetailAuthoritative === true,
                }
              : undefined
          }
          initialMaterializationPending={
            routeProjectSnapshotRef.current?.project.id === activeProject.id
              ? routeProjectSnapshotRef.current.awaitingFirstMaterialization
                ?? (activeProject.metadata?.sharedProjectPlaceholderAt != null)
              : undefined
          }
          projectAuthorizationKey={
            activeProjectAuthorizationKey ?? activeProject.id
          }
          amrAuthRetryContinuation={amrAuthRetryContinuation}
          onArmAmrAuthRetryContinuation={armAmrAuthRetryContinuation}
          onConsumeAmrAuthRetryContinuation={consumeAmrAuthRetryContinuation}
          onDiscardAmrAuthRetryContinuation={clearAmrAuthRetryContinuation}
          authoritativeProjectName={activeProjectDisplayName}
          resolveAuthoritativeProjectName={resolveAuthoritativeProjectName}
          routeFileName={route.fileName}
          routeConversationId={route.conversationId ?? null}
          config={composerConfig}
          agents={agents}
          agentsLoading={agentsLoading || !daemonConfigLoaded}
          restoredAgents={restoredAgents}
          waitForModelCheck={restoredAgents ? waitForModelCheck : undefined}
         skills={enabledFunctionalSkills}
          onSkillsRefresh={refreshSkills}
         designTemplates={designTemplates}
          daemonLive={daemonLive}
          onModeChange={handleModeChange}
          onAgentChange={handleAgentChange}
          onAgentModelChange={handleAgentModelChange}
          providerModelsCache={providerModelsCache}
          onProviderModelsCacheChange={setProviderModelsCache}
          onApiProtocolChange={handleApiProtocolChange}
          onApiModelChange={handleApiModelChange}
          onNewConversationExecutionSelectionChange={handleDefaultExecutionSelectionChange}
          onOpenSettings={openSettings}
          onOpenAmrSettings={openAmrSettings}
          onOpenMcpSettings={openMcpSettings}
          onBrowsePlugins={openPluginRegistry}
          onOpenConnectors={openConnectorIntegrations}
          onBack={handleBack}
          onClearPendingPrompt={handleClearPendingPrompt}
          onTouchProject={handleTouchProject}
          onProjectChange={handleProjectChange}
          onProjectRenameStarted={handleProjectRenameStarted}
          onProjectRenameSettled={handleProjectRenameSettled}
          onProjectsRefresh={refreshProjects}
          onDeleteProject={handleDeleteProject}
          onDuplicateProject={handleDuplicateProject}
          onRunActivityChange={handleProjectRunActivityChange}
        />
        </Suspense>
        </div>
      );
    }
  } else if (
    route.kind === 'home'
    && route.view !== 'onboarding'
    && !entryKeepAliveMountedRef.current
    && (projectsLoading || workspaceContextLoading)
  ) {
    // Hold the loading shell until the recent-projects list and the workspace
    // context have both settled. Entering Home with half-loaded data flashed
    // stale/empty cards and mis-attributed the workspace scope on cold boot.
    appMain = (
      <div className="entry-shell entry-shell--no-header">
        <CenteredLoader label={t('entry.loadingWorkspace')} />
      </div>
    );
  } else {
    appMain = null;
  }
  return (
    <CommunityModelContext.Provider value={{ executionSelection: selectionForConfig(composerConfig) }}>
    <VueGuideProvider
      onStartDesign={() => navigate({ kind: 'home', view: 'home' })}
      surface={{ config: composerConfig, modelConnections, agents: restoredAgents ?? agents, projects, workspace: workspaceContext }}
      account={username}
      ready={daemonConfigLoaded && !showPrivacyConsent && !settingsOpen && !settingsPageActive
        && !pendingFirstRunOnboardingRoute && !workspaceContextLoading
        && ((route.kind === 'home' && route.view !== 'onboarding' && entrySurfaceActive)
          || route.kind === 'new-task' || (route.kind === 'project' && Boolean(activeProject)))}
    >
      <div
        className={`workspace-shell workspace-shell--${clientType}`}
        data-client-type={clientType}
        data-settings-page={settingsPageActive ? '' : undefined}
        data-host-platform={hostPlatform}
        style={settingsPageActive && settingsTabsRightInsetRef.current
          ? { '--workspace-tabs-right-safe-area': settingsTabsRightInsetRef.current } as CSSProperties
          : undefined}
      >
        <WorkspaceTabsBar
          route={route}
          teamProjectTitles={teamProjectTitles}
          // The ambient list may still be loading (or belong to a different
          // selected Workspace) while a deep-linked project is already open.
          // Supply only that route-owned row to chrome; never insert it into
          // the ambient Home catalogue.
          projects={
            (activeProject && !projects.some((project) => project.id === activeProject.id)
              ? [...projects, activeProject]
              : projects).map((project) => {
              const name = project.id === activeProject?.id
                ? activeProjectDisplayName
                : resolveProjectDisplayName(project, workspaceContext);
              return name ? { ...project, name } : project;
            })
          }
          activeProjectWorkspaceId={
            route.kind === 'project' && activeProject
              ? activeProject.workspaceId ?? null
              : undefined
          }
          onboardingCompleted={config.onboardingCompleted === true}
          identityScopeKey={workspaceTabsIdentityScopeKey}
          loadProjectName={daemonLive ? loadWorkspaceTabProjectName : undefined}
          onActivateProjectTab={restoreProjectTab}
          onCloseProjectTab={clearTaskTabState}
        />
        {/* Avatar + credits keep their home-view spot (the fixed top-right
            corner over the tabs chrome) while a project or tool tab is open. EntryShell
            now remains mounted as a hidden Home keep-alive, but its active prop
            suppresses the rail-owned updater/account overlays; the visible
            project/tool route therefore owns the one top-right cluster on screen. */}
        {route.kind === 'project' || route.kind === 'external' || route.kind === 'new-task' ? (
          <WorkspaceTopRightAccountCluster
            onOpenSettings={openSettings}
            onSignedOut={handleActiveCloudSignOut}
            updaterSlot={
              <UpdaterPopup
              />
            }
            workspaceContextOverride={
              activeProject?.workspaceId
                ? activeProjectWorkspaceContext
                : undefined
            }
            workspaceContextLoading={
              activeProject?.workspaceId
                ? projectRouteWorkspaceContext.loading
                : undefined
            }
            amrLoggedIn={amrLoginStatus?.loggedIn ?? null}
            amrAccountPlan={
              amrLoginStatus?.account?.plan?.trim()
              || amrLoginStatus?.user?.plan?.trim()
              || null
            }
            metricsConsent={config.telemetry?.metrics === true}
            installationId={config.installationId}
          />
        ) : null}
        {route.kind === 'project'
          && activeProjectWorkspaceContext
          && projectRouteWorkspaceContext.failure === 'unavailable' ? (
          <ProjectWorkspaceRecoveryTip />
        ) : null}
        <div className="workspace-shell__body">
          {entrySurface}
          <TaskActivityExpansionContext.Provider value={taskActivityExpansion}>
            <TaskReplyRemindersContext.Provider value={taskReplyReminders}>
              {appMain}
            </TaskReplyRemindersContext.Provider>
          </TaskActivityExpansionContext.Provider>
          <HiMindWorkspaceFrame
            key={workspaceTabsIdentityScopeKey ?? 'pending'}
            route={route}
          />
          <AiResearchWorkspaceFrame
            key={`ai-research:${workspaceTabsIdentityScopeKey ?? 'pending'}`}
            route={route}
          />
        </div>
      </div>
      {route.kind === 'project' || route.kind === 'new-task' ? null : (
        <>
          <BackToTopButton key={JSON.stringify(route)} />
          <FeedbackFab />
        </>
      )}
      <TooltipLayer />
      <UpdateDialog />
      <AnimatePresence>
      {settingsOpen ? (
        renderSettingsSurface('modal')
      ) : null}
      </AnimatePresence>
      <MemoryToast
        onOpenMemory={() => openSettings('memory')}
        subscriptionMode={memoryToastSubscriptionMode({
          routeKind: route.kind,
          projectRunActive:
            route.kind === 'project'
            && projectRunActivity.projectId === route.projectId
            && projectRunActivity.active,
          memorySurfaceOpen:
            settingsInitialSection === 'memory'
            && (
              settingsOpen
              || (route.kind === 'home' && route.view === 'settings')
            ),
        })}
      />
      {workingDirError ? (
        <Toast
          message={workingDirError}
          tone="error"
          role="alert"
          onDismiss={() => setWorkingDirError(null)}
        />
      ) : null}
      {projectCreateError ? (
        <Toast
          message={projectCreateError}
          role="alert"
          tone="error"
          onDismiss={() => setProjectCreateError(null)}
        />
      ) : null}
      {projectOpenError ? (
        <Toast
          message={projectOpenError}
          role="alert"
          tone="error"
          onDismiss={() => setProjectOpenError(null)}
        />
      ) : null}
      {/* First-run privacy consent banner. It waits for daemon config
          hydration because privacyDecisionAt is daemon-owned and stripped
          from localStorage. It waits for `onboardingCompleted` so first-run
          users see the welcome panel before the disclosure (Skip and
          finish both flip the flag). Independent of Settings: z-index in
          index.css sits above modal backdrops so opening Settings does
          not hide the banner. */}
      <AnimatePresence>
      {showPrivacyConsent ? (
        <motion.div
          initial={{ opacity: 0, y: 20, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 10, scale: 0.97 }}
          transition={{ type: 'spring', stiffness: 400, damping: 28 }}
        >
        <PrivacyConsentModal
          onShare={() => {
            // The banner owns only the privacy decision; it does not drive
            // navigation. Choosing Share keeps the current anonymous identity
            // when one already exists and enables the telemetry surface.
            handlePrivacyConsentChoice(true);
          }}
          onDecline={() => {
            handlePrivacyConsentChoice(false);
          }}
        />
      </motion.div>
      ) : null}
      </AnimatePresence>
    </VueGuideProvider>
    </CommunityModelContext.Provider>
  );
}

function generateInstallationIdSafe(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `inst-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
