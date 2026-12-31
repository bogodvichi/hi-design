import { CommunityModelContext } from '../state/community-model';
import { notifyToast } from './toast-context';
import {
  DeveloperToolsMenu,
  type DeveloperToolsActivityHandle,
  type PreviewCommand,
} from './DeveloperToolsMenu';
import { userFacingError } from '../utils/userFacingError';
import {
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useLayoutEffect,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type SetStateAction,
} from 'react';
import { AnimatePresence } from 'motion/react';
import { DesignFilesToggle } from './DesignFilesToggle';
import { TaskHeaderTitle } from './TaskHeaderTitle';
import { createTaskReplyReminders, TaskReplyRemindersContext } from './TaskReplyReminders';
import { WorkspaceFullViewToggle } from './WorkspaceFullViewToggle';
import splitStyles from './ProjectView.module.css';
import { Button } from '@open-design/components';
import { createHtmlArtifactManifest, inferLegacyManifest } from '../artifacts/manifest';
import { resolveHtmlPointerArtifactTarget } from '../artifacts/pointer';
import { validateHtmlArtifact } from '../artifacts/validate';
import { recoverHtmlDocumentFromMarkdownFence, recoverStandaloneHtmlDocument, resolvePersistedArtifactHtml } from '../artifacts/recover';
import { createArtifactParser } from '../artifacts/parser';
import { useI18n } from '../i18n';
import {
  fetchChatRunStatus,
  GENERIC_DAEMON_DISCONNECT_CODE,
  GENERIC_DAEMON_DISCONNECT_MESSAGE,
  listActiveChatRuns,
  listProjectRuns,
  publishDaemonRunFinishedEvent,
  reattachDaemonRun,
  reportChatRunFeedback,
  streamViaDaemon,
} from '../providers/daemon';
import { normalizeCustomReason } from '@open-design/contracts/analytics';
import {
  deletePreviewComment,
  fetchConnectorStatuses,
  fetchPreviewComments,
  fetchLiveArtifacts,
  fetchProjectFiles,
  fetchProjectFileText,
  fetchSkill,
  invalidateProjectFilesCache,
  patchPreviewCommentSortKey,
  patchPreviewCommentStatus,
  projectRawUrl,
  uploadProjectFiles,
  upsertPreviewComment,
  writeProjectTextFile,
} from '../providers/registry';
import { useProjectFileEvents, type ProjectEvent } from '../providers/project-events';
import {
  DEVELOPMENT_PREVIEW_REFRESH_EVENT,
  LINKED_DIR_ACCESS_REQUEST_EVENT,
  LINKED_DIR_ACCESS_REQUEST_RESOLVED_EVENT,
} from '@open-design/contracts';
import { useDeveloperToolsStatus } from '../providers/developer-tools-status';
import { claimProjectTurnIndex, claimRunTurnIndex } from '../analytics/identity';
import {
  buildInitialTaskAnalytics,
  buildRecoveryTaskAnalytics,
  runAgentProviderId,
} from '../analytics/run-task';
import { useCoalescedCallback } from '../hooks/useCoalescedCallback';
import { useDevelopmentPreviewTabAutoClose } from '../hooks/useDevelopmentPreviewTabAutoClose';
import {
  resolveQuestionFormStrategyTaskExecutionId,
  strategySettledMessageFields,
} from '../runtime/strategy-question-continuation';
import {
  isActiveProjectGitWorktreeState,
  type ByokChatProviderConfig,
  type ByokMediaDefaults,
  type ByokChatProtocol,
  type ChatActionCard,
  type ChatTaskExecutionAnalytics,
  type ProjectGitWorktreeInitializationDiagnostic,
  type ProjectWorkspaceScope,
  type ResearchOptions,
} from '@open-design/contracts';
import {
  anonymizeArtifactId,
  artifactKindToTracking,
  byokProtocolToTracking,
  executionModeToTracking,
  projectKindFromMetadataToTracking,
  projectKindToTracking,
  sessionModeToTracking,
} from '@open-design/contracts/analytics';
import type {
  TrackingArtifactKind,
  TrackingConversationForkErrorCode,
  TrackingConversationForkPoint,
  TrackingRunRecoveryActionType,
} from '@open-design/contracts/analytics';
import { useAnalytics } from '../analytics/provider';
import {
  trackByokPreflightBlocked,
  trackComposerBarClick,
  trackConversationForkClick,
  trackConversationForkResult,
  trackPageView,
  trackOnboardingPromptPrefilled,
  trackOnboardingFirstPromptSent,
  trackOnboardingFirstGenerationCompleted,
  trackRunRecoveryActionClick,
  trackRunStartBlockedSurfaceView,
} from '../analytics/events';
import { byokPreflightBlockReason } from './byok/preflight';
import {
  clearOnboardingSessionId,
  peekOnboardingSessionId,
} from '../analytics/onboarding-session';
import { navigate } from '../router';
import { agentDisplayName, agentModelDisplayName } from '../utils/agentLabels';
import { isMacPlatform } from '../utils/platform';
import {
  canAutoRenameProjectFromPrompt,
  summarizeProjectNameFromPrompt,
} from '../utils/projectName';
import {
  apiProtocolAgentId,
  apiProtocolModelLabel,
  usesAnthropicProxy,
} from '../utils/apiProtocol';
import { playSound, showCompletionNotification } from '../utils/notifications';
import { dispatchWorkspaceProjectCompleted } from './workspaceTabEvents';
import { randomUUID } from '../utils/uuid';
import { DEFAULT_NOTIFICATIONS, KNOWN_PROVIDERS } from '../state/config';
import type { TodoItem } from '../runtime/todos';
import type {
  AmrAuthRetryContinuation,
  AmrAuthRetryPersonalAdoptionWitness,
} from '../runtime/amr-auth-retry-continuation';
import {
  appendErrorStatusEvent,
  removeErrorStatusEvent,
  runFailureFieldsFromError,
} from '../runtime/chat-events';
import type { RunFailureClassificationFields } from '../runtime/chat-events';
import {
  designDeliveryReconciliationStale,
  designDeliveryVerificationPending,
  isRetryableAssistantTerminalFailure,
  resolveDesignDeliveryOutcome,
  type DesignDeliveryOutcome,
} from '../runtime/design-delivery';
import { notifyArtifactDelivered } from './experience-survey-trigger';
import { RESUME_CONTINUE_PROMPT } from '../runtime/resume';
import {
  amrBalanceGateScopeForWorkspaceContext,
  amrBalanceGateScopesMatch,
  checkAmrBalanceGate,
  isAmrBalanceGateScope,
  type AmrBalanceGateScope,
} from '../runtime/amr-balance-gate';
import {
  cancelBrandExtraction,
} from '../runtime/brands';
import {
  BRAND_BROWSER_TAB_ID,
} from '../runtime/brand-browser-bridge';
import {
  DEVELOPMENT_PREVIEW_TAB_ID,
  type BrowserElementSnapshot,
} from './design-browser-tools';
import { requestDeveloperTools } from '../providers/developer-tools';
import {
  isProgrammaticBrandExtractionProject,
} from '../runtime/brand-enrichment';
import { useBrandExtractionStatus } from '../runtime/useBrandExtractionStatus';
import { isLiveArtifactTabId, liveArtifactTabId } from '../types';
import {
  DESIGN_SYSTEM_WORKSPACE_DISPLAY_TITLE,
  isDesignSystemWorkspacePrompt,
} from '../design-system-auto-prompt';
import { createConversation, deleteConversation as deleteConversationApi, fetchAppliedPluginSnapshot, getProject, hasDevelopmentPreviewTab, installGeneratedPluginFolder, listConversations, listMessages, loadTabs, patchConversation, patchProject, ProjectConversationsHttpError, ProjectMessageListError, reconcileDevelopmentPreviewCleanup, requestTeamProjectSync, saveMessage, startGeneratedPluginShareTask, cacheTabsLocally, persistTabsToDaemonNow, subscribeDevelopmentPreviewCleanup, type SaveMessageOptions, waitGeneratedPluginShareTask } from '../state/projects';
import type { AppliedPluginSnapshot, BrandStatus, ChatAnalyticsEntryFrom, ChatSessionMode, DevelopmentAction, LinkedDirAccessDecision, RunContextSelection, WorkspaceCollabContext, WorkspaceContextItem, WorkspaceDirectoryItem } from '@open-design/contracts';
import type {
  AgentEvent,
  AgentInfo,
  ApiProtocol,
  AppConfig,
  Artifact,
  ChatAttachment,
  ChatCommentAttachment,
  ChatMessage,
  ChatMessageFeedbackChange,
  Conversation,
  DesignSystemSummary,
  OpenTabsState,
  Project,
  ProjectMetadata,
  PreviewComment,
  PreviewCommentAttachment,
  PreviewCommentStatus,
  PreviewCommentTarget,
  ProjectFile,
  LiveArtifactEventItem,
  LiveArtifactSummary,
  SkillSummary,
} from '../types';
import {
  commentsToAttachments,
  historyWithCommentAttachmentContext,
  mergeAttachedComments,
  isPreviewCommentAuthor,
  previewCommentAuthorId,
  queuedSlideNavTarget,
  removeAttachedComment,
} from '../comments';
import { historyWithApiAttachmentContext } from '../api-attachment-context';
import { filterImplicitProducedFiles } from '../produced-files';
import { InlineModelSwitcher } from './InlineModelSwitcher';
import type { ProviderModelsCache } from './providerModelsCache';
import { Icon } from './Icon';
import { isProjectHtmlFile } from './project-file-html';
import { useProjectCollab, type ProjectCollab } from '../collab/useProjectCollab';
import {
  workspaceIdentityCacheKey,
  workspaceProjectHeaders,
} from '../collab/workspace-identity';
import { captureAndUploadCover, captureCoverForEditedHtml } from '../lib/capture-cover';
import { requestProjectCoverChecksIfNeeded } from '../lib/project-cover-repair';
import { updateRecentlyOpenedProjectCover } from '../lib/recently-opened-projects';
import {
  currentWorkspaceAccountGeneration,
  notifyTeamProjectsChanged,
  readWorkspaceDirectoryForCurrentGeneration,
  useWorkspaceContext,
  workspaceIdentityCanBillAmr,
} from '../collab/useWorkspaceContext';
import {
  projectWorkspaceContext,
  projectWorkspaceScopeAuthorizesAmr,
  projectWorkspaceScopeReady,
  runWorkspaceIdentity,
  runWorkspacePersonalAdoptionWitness,
  useProjectWorkspaceScope,
} from '../collab/useProjectWorkspaceScope';
import {
  CollabProvider,
  type CollabContextValue,
  type ProjectResourceAuthority,
} from '../collab/collab-context';
import { ChatPane, type ComposerDraftSignal } from './ChatPane';
import { irdmsPromptName } from './home-hero/placeholderScenarios';
import type { ChatSendMeta, ChatSendOutcome } from './ChatComposer';
import { normalizeBrowserAddress } from './DesignBrowserPanel';
import type { PreviewServiceCardState } from './DesignFilesPanel';
import type { FocusDevelopmentResult } from './DevelopmentResults';
import {
  CritiqueTheaterMount,
  useCritiqueTheaterEnabled,
} from './Theater';
import { useIframeKeepAlivePool } from './IframeKeepAlivePool';
import { invalidateHtmlSourceSnapshotProject } from './html-source-snapshot-cache';
import { invalidatePublishedReadonlyPreview, PUBLISHED_READONLY_PREVIEW_KEY } from './published-readonly-preview';
import {
  decideAutoOpenAfterWrite,
  selectAutoOpenProducedArtifact,
  selectAutoOpenTurnArtifact,
} from './auto-open-file';
import { buildRepoImportPrompt, designSystemNeedsRepoConnect } from './design-system-github-evidence';
import { isDesignSystemProject, resolveProjectDesignSystemId } from './design-system-project';
import { collectReferencedJsxNames } from '../runtime/jsx-module-refs';
import {
  DESIGN_SYSTEM_TAB,
  FileWorkspace,
  type BrowserCloseRequest,
  type BrowserOpenRequest,
  type FileRefreshResult,
  type WorkspaceOpenRequest,
} from './FileWorkspace';
import {
  type PluginFolderAgentAction,
} from './design-files/pluginFolderActions';
import { CenteredLoader } from './Loading';
import viewerToolbarStyles from './FileViewerToolbar.module.css';
import type { SettingsSection } from './SettingsDialog';
import { Toast } from './Toast';
import { FirstArtifactHint } from './FirstArtifactHint';
import {
  consumeOnboardingEntryForProject,
  hasSentFirstOnboardingPrompt,
  markFirstOnboardingPromptSent,
  hasCompletedFirstOnboardingGeneration,
  markFirstOnboardingGenerationCompleted,
  type OnboardingEntry,
} from '../onboarding/onboarding-entry';
import { producedPreviewableArtifact } from '../onboarding/first-generation';
import { sentPrefilledPrompt } from '../onboarding/first-prompt';
import { beginFirstLoop, recordFirstLoopStep } from '../onboarding/first-loop';
import { useDesignMdState } from '../hooks/useDesignMdState';
import { useFinalizeProject } from '../hooks/useFinalizeProject';
import {
  useProjectDetail,
  type ProjectDetailSeed,
} from '../hooks/useProjectDetail';
import { useTerminalLaunch } from '../hooks/useTerminalLaunch';
import { buildContinueInCliToast } from '../lib/build-continue-in-cli-toast';
import { buildClipboardPrompt } from '../lib/build-clipboard-prompt';
import { copyToClipboard } from '../lib/copy-to-clipboard';
import { effectiveMaxTokens } from '../state/maxTokens';
import { TaskPreviewTabContext } from './TaskPreviewTabContext';
import { takeOverviewCommentSend } from './overview-comment-send';
import { effectiveAgentModelChoice, effectiveAgentModelId } from './agentModelSelection';
import { projectSkillForTurn } from '../runtime/project-skill-selection';
import { mediaExecutionPolicyForProjectMetadata } from '../media/execution-policy';
import { mediaModelProviderId } from '../media/models';
import { configForExecution, isSameVerifiedCliModel, selectionForConfig, useModelConnections, type WaitForModelCheck } from '../state/model-connections';
import type { ConversationExecutionSelection } from '@open-design/contracts';
import { byokProviderRequiresApiKey } from '../utils/byokProvider';
import {
  useByokImageModelOptions,
  useByokVideoModelOptions,
  useByokSpeechModelOptions,
} from '../media/aihubmix-image-models';
import {
  buildFinalizeCredentialsMissingToast,
  buildFinalizeRequest,
} from '../lib/resolve-finalize-request';
import type { CommentSendResult } from './comment-send-result';

interface ProjectGitWorktreeInitializationState {
  projectId: string;
  conversationId: string;
  runId: string;
}

type ProjectChatSendMeta = ChatSendMeta & {
  /** Stable persisted row ids for a replayable handoff such as Home auto-send. */
  userMessageId?: string;
  assistantMessageId?: string;
  linkedDirAccessRequestId?: string;
  queueOnly?: boolean;
  retryOfAssistantId?: string;
  sessionMode?: ChatSessionMode;
  /** Overrides the run_created / run_finished `entry_from` analytics prop for
   *  this send (e.g. 'resume_continue' from the resumable-failure Continue
   *  action). Behavior never depends on it; it only shapes PostHog props. */
  entryFrom?: ChatAnalyticsEntryFrom;
  /** Marks this send as the AI-optimize (deep enrichment) run so the daemon
   *  can emit design_system_enrich_result + flag the DS as ai_refined on
   *  success (tracking spec C14/C15). Daemon mode only. */
  dsEnrichment?: boolean;
  /** Marks a send replayed from the queued-sends drain. Its payload already
   *  lives in the queue item, so a pre-run block (e.g. the AMR balance gate)
   *  must NOT re-queue it — only pause further drains. */
  queueDrain?: boolean;
  /** The HiDesign Cloud balance gate already ran for this exact send at
   *  the home submit (with any soft warning answered there); skip re-gating
   *  so the user is never double-prompted for one task. */
  amrGatePrechecked?: boolean;
  /** Report a durably queued send as accepted so its original draft can be
   *  cleared. This flag is stripped before queue persistence. */
  acceptQueuedSend?: boolean;
  /** Stable task lineage for retries, resumes and clarification answers. */
  taskAnalytics?: ChatTaskExecutionAnalytics;
  /** Explicit daemon-issued OD Next continuation handle. */
  strategyTaskExecutionId?: string;
};

export function mergeSavedPreviewComment(current: PreviewComment[], saved: PreviewComment): PreviewComment[] {
  const existingIndex = current.findIndex((comment) => comment.id === saved.id);
  if (existingIndex < 0) return [...current, saved];
  return current.map((comment, index) => (index === existingIndex ? saved : comment));
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function conversationForkErrorCode(error: unknown): TrackingConversationForkErrorCode {
  if (error instanceof ProjectConversationsHttpError) {
    if (error.status === 400) return 'bad_request';
    if (error.status === 401 || error.status === 403) return 'permission_denied';
    if (error.status === 404) return 'fork_source_not_found';
    if (error.status === 413) return 'payload_too_large';
    if (error.status >= 500) return 'server_error';
    return 'http_error';
  }
  if (error instanceof TypeError) return 'network_error';
  return 'unknown_error';
}

function conversationForkPoint(
  messages: ChatMessage[],
  assistantMessageId: string,
  forkIndex: number,
): TrackingConversationForkPoint {
  if (forkIndex < 0) return 'unknown';
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== 'assistant') continue;
    return message.id === assistantMessageId ? 'latest' : 'historical';
  }
  return 'unknown';
}

export async function listConversationsWithRetry(
  projectId: string,
  workspaceContext?: WorkspaceCollabContext | null,
): Promise<Conversation[]> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= CONVERSATION_LOAD_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      return await listConversations(projectId, {
        throwOnError: true,
        workspaceContext,
      });
    } catch (err) {
      lastError = err;
      // A shared project may be visible in the catalog just before its local
      // conversation materialization completes. Only that transient 404 earns
      // the bounded retry window; auth/permission/request failures are settled
      // and retrying them merely leaves the entire project in a loading state.
      if (
        !(err instanceof ProjectConversationsHttpError)
        || err.status !== 404
        || workspaceContext?.workspaceType !== 'team'
      ) {
        throw err;
      }
      const delay = CONVERSATION_LOAD_RETRY_DELAYS_MS[attempt];
      if (delay === undefined) break;
      await wait(delay);
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error('Could not load conversations for this project.');
}

/**
 * Server messages whose local copy is longer only because the live stream
 * folded a LATER Run of the same logical task into it.
 *
 * A Full Plan turn spans several physical Runs. The live stream re-points one
 * assistant message at each successor Run (`onRunCreated`), so that message
 * accumulates every stage's output; the daemon meanwhile persists one message
 * per Run. On the post-run refresh the two views meet, and the ordinary
 * "longer local body is fresher" rule (#6396) reads the accumulation as
 * freshness and keeps it — next to the successor's own row. The successor's
 * answer then renders twice.
 *
 * Only a message with a LATER sibling in the same task qualifies: the task's
 * final Run has nothing to have absorbed, and its local copy really is the
 * freshest one.
 */
function messagesThatAbsorbedASuccessorRun(
  serverMessages: readonly ChatMessage[],
): Set<string> {
  const lastRunIndexByTask = new Map<string, number>();
  for (const message of serverMessages) {
    const task = message.strategyTaskExecutionId;
    if (!task) continue;
    const runIndex = message.strategyTaskRunIndex ?? 0;
    lastRunIndexByTask.set(task, Math.max(lastRunIndexByTask.get(task) ?? 0, runIndex));
  }
  const absorbed = new Set<string>();
  for (const message of serverMessages) {
    const task = message.strategyTaskExecutionId;
    if (!task) continue;
    if ((message.strategyTaskRunIndex ?? 0) < (lastRunIndexByTask.get(task) ?? 0)) {
      absorbed.add(message.id);
    }
  }
  return absorbed;
}

function mergeServerMessageWithLocal(
  server: ChatMessage,
  local?: ChatMessage,
  absorbedASuccessorRun = false,
): ChatMessage {
  if (!local) return server;
  const merged: ChatMessage = { ...server };
  if (local.role === 'assistant' && server.role === 'assistant' && !absorbedASuccessorRun) {
    if ((local.content?.length ?? 0) > (server.content?.length ?? 0)) {
      merged.content = local.content;
    }
    if ((local.events?.length ?? 0) > (server.events?.length ?? 0)) {
      merged.events = local.events;
    }
  }
  if (!server.producedFiles?.length && local.producedFiles?.length) {
    merged.producedFiles = local.producedFiles;
  }
  if (!server.preTurnFileNames?.length && local.preTurnFileNames?.length) {
    merged.preTurnFileNames = local.preTurnFileNames;
  }
  if (!server.lastRunEventId && local.lastRunEventId) {
    merged.lastRunEventId = local.lastRunEventId;
  }
  if (!server.startedAt && local.startedAt) {
    merged.startedAt = local.startedAt;
  }
  if (!server.endedAt && local.endedAt) {
    merged.endedAt = local.endedAt;
  }
  if (!server.runStatus && local.runStatus) {
    merged.runStatus = local.runStatus;
  }
  return merged;
}

export function mergeServerMessagesIntoConversation(
  current: ChatMessage[],
  serverMessages: ChatMessage[],
): ChatMessage[] {
  const currentById = new Map(current.map((message) => [message.id, message]));
  const serverIds = new Set(serverMessages.map((message) => message.id));
  const absorbed = messagesThatAbsorbedASuccessorRun(serverMessages);
  const merged = serverMessages.map((message) =>
    mergeServerMessageWithLocal(
      message,
      currentById.get(message.id),
      absorbed.has(message.id),
    ),
  );
  for (const message of current) {
    if (!serverIds.has(message.id)) merged.push(message);
  }
  return normalizeConversationMessageOrder(merged);
}

export function normalizeConversationMessageOrder(messages: ChatMessage[]): ChatMessage[] {
  let normalized: ChatMessage[] | null = null;
  for (let index = 0; index < messages.length - 1; index += 1) {
    const assistant = (normalized ?? messages)[index];
    const user = (normalized ?? messages)[index + 1];
    if (
      assistant?.role !== 'assistant'
      || user?.role !== 'user'
      || typeof assistant.runId !== 'string'
      || assistant.runId.length === 0
      || typeof assistant.startedAt !== 'number'
      || typeof user.createdAt !== 'number'
      || assistant.startedAt !== user.createdAt
    ) {
      continue;
    }
    // POST /api/runs pins the assistant synchronously. Older clients persisted
    // the matching user row through a separate best-effort PUT, so the two
    // requests could land in the opposite order. The identical turn-start
    // timestamp is a narrow positive witness; unrelated assistant/user pairs
    // keep their server position.
    normalized ??= [...messages];
    normalized[index] = user;
    normalized[index + 1] = assistant;
    index += 1;
  }
  return normalized ?? messages;
}

export interface ProjectWorkspaceLayout {
  // Undefined lets shared tasks continue to use their existing default.
  fullView: boolean | undefined;
  designFilesCollapsed: boolean;
}

interface Props {
  project: Project;
  /**
   * Exact project-bound Workspace authority resolved by the route gate.
   * Production deep links pass this instead of borrowing the shell's mutable
   * current/default Workspace. Tests and legacy embedded callers may omit it
   * and retain the existing provider behavior.
   */
  workspaceContextOverride?: WorkspaceCollabContext | null;
  /** Fresh route-bootstrap witnesses, reused to avoid repeating scope/detail reads. */
  initialWorkspaceScope?: ProjectWorkspaceScope | null;
  initialProjectDetail?: ProjectDetailSeed | null;
  /** The seeded project row is a Team-bound placeholder, not content authority. */
  initialMaterializationPending?: boolean;
  /** Opening/history presentation hint; never grants or denies writer authority. */
  initialSharedWithMe?: boolean;
  /** Local creation-entry layout hint; existing task opens keep their default. */
  initialDesignFilesCollapsed?: boolean;
  initialWorkspaceLayout?: ProjectWorkspaceLayout;
  onWorkspaceLayoutChange?: (
    projectId: string,
    workspaceId: string | null,
    layout: ProjectWorkspaceLayout,
  ) => void;
  /** Workspace/member authorization lifetime for async title reads. */
  projectAuthorizationKey?: string;
  amrAuthRetryContinuation?: AmrAuthRetryContinuation | null;
  onArmAmrAuthRetryContinuation?: (
    continuation: Omit<AmrAuthRetryContinuation, 'accountIdAtArm' | 'createdAtMs'>,
  ) => void;
  onConsumeAmrAuthRetryContinuation?: (
    continuation: AmrAuthRetryContinuation,
  ) => boolean;
  onDiscardAmrAuthRetryContinuation?: (
    continuation: AmrAuthRetryContinuation,
  ) => void;
  /**
   * The current title from the team catalog when this project is shared by
   * another member. That catalog is the naming authority; the member's local
   * mirror may carry an older real name with a newer local timestamp.
   */
  authoritativeProjectName?: string;
  /** Re-read the catalog after a metadata invalidation before merging detail. */
  resolveAuthoritativeProjectName?: (
    projectId: string,
    expectedAuthorizationKey: string,
  ) => Promise<ProjectNameAuthorityResolution>;
  routeFileName: string | null;
  shouldRetainTaskPreview?: (projectId: string) => boolean;
  /**
   * Routed conversation id. When set (the URL is
   * `/projects/:id/conversations/:cid[/...]`), the project view picks
   * this conversation as active instead of defaulting to `list[0]`.
   * Falls through to the default picker if the conversation does not
   * exist (e.g. the run was deleted between the route landing and the
   * conversation list loading). Issue #1505. Optional so existing
   * test harnesses that mount ProjectView with a stub props bag do
   * not have to be updated; production callers in `App.tsx` always
   * pass the value from `useRoute()`.
   */
  routeConversationId?: string | null;
  config: AppConfig;
  agents: AgentInfo[];
  agentsLoading?: boolean;
  restoredAgents?: AgentInfo[];
  waitForModelCheck?: WaitForModelCheck;
  // Mentionable functional skills — already filtered by config.disabledSkills
  // upstream, so this drives only the chat composer's @-picker scope. For
  // resolving an existing project's `skillId` (which can also point at a
  // design template after the skills/design-templates split), use
  // `designTemplates` as a fallback in the skill-name / skill-mode lookups
  // below.
 skills: SkillSummary[];
  /** Re-fetches the skills list from the cloud. Called when the user switches the Skills scope tab in ComposerPlusMenu. */
  onSkillsRefresh?: (scoped?: boolean) => Promise<void> | void;
 // All known design templates (unfiltered). Required so projects created
  // from the Templates surface keep composing the template body in API
  // mode even when the user later disables the template in Settings.
  designTemplates: SkillSummary[];
  designSystems?: DesignSystemSummary[];
  daemonLive: boolean;
  onModeChange: (mode: AppConfig['mode']) => void;
  onAgentChange: (id: string) => void;
  onAgentModelChange: (
    id: string,
    choice: { model?: string; reasoning?: string; serviceTier?: string },
  ) => void;
  providerModelsCache?: ProviderModelsCache;
  onProviderModelsCacheChange?: (
    value: SetStateAction<ProviderModelsCache>,
  ) => void;
  onApiProtocolChange?: (protocol: ApiProtocol) => void;
  onApiModelChange?: (model: string) => void;
  onNewConversationExecutionSelectionChange?: (
    selection: ConversationExecutionSelection,
    conversationSaved: Promise<boolean>,
  ) => void;
  /** Retained for embedded/test callers; the shared switcher refreshes itself. */
  onRefreshAgents?: () => void;
  onOpenSettings: (section?: SettingsSection) => void;
  onOpenAmrSettings?: () => void;
  onOpenMcpSettings?: () => void;
  onBrowsePlugins?: () => void;
  onOpenConnectors?: () => void;
  onBack: () => void;
  onClearPendingPrompt: () => void;
  onTouchProject: () => void;
  onProjectChange: (next: Project) => void;
  onProjectRenameStarted?: (optimistic: Project) => ProjectRenameFenceToken | null;
  onProjectRenameSettled?: (
    token: ProjectRenameFenceToken | null,
    confirmed: Project,
  ) => void;
  onProjectsRefresh: () => void;
  onDeleteProject?: (id: string) => Promise<boolean> | boolean;
  onChangeDefaultDesignSystem?: (designSystemId: string | null) => void;
  onDesignSystemsRefresh?: () => Promise<void> | void;
  onCreateDesignSystemFromProject?: (
    sourceProjectId: string,
    input: { name?: string; pendingPrompt?: string },
  ) => Promise<void> | void;
  onDuplicateProject?: (
    sourceProjectId: string,
    input?: { name?: string },
  ) => Promise<void> | void;
  /** Lets the shell spend the optional memory-notification SSE slot only while
   * this project can produce a post-run extraction. */
  onRunActivityChange?: (projectId: string, active: boolean) => void;
}

export type ProjectRenameFenceToken = Readonly<{
  accountGeneration: number;
  scopeKey: string;
  projectId: string;
  mutationVersion: number;
}>;

interface QueuedChatSend {
  id: string;
  conversationId: string;
  prompt: string;
  attachments: ChatAttachment[];
  commentAttachments: ChatCommentAttachment[];
  meta?: ProjectChatSendMeta;
  createdAt: number;
}

interface QueuedChatSendUpdate {
  prompt: string;
  attachments: ChatAttachment[];
  commentAttachments: ChatCommentAttachment[];
  meta?: ProjectChatSendMeta;
}

let liveArtifactEventSequence = 0;
// The brand-extraction project's design-system (brand kit) preview tab. Mirrors
// the daemon `BRAND_KIT_FILE` (apps/daemon/src/brands/kit-render.ts); kept as a
// local literal to respect the web↔daemon boundary.
const BRAND_KIT_FILE = 'brand.html';
const BRAND_EMPTY_TRANSCRIPT_RETRY_DELAYS_MS = [120, 500, 1_200, 2_000] as const;
const CHAT_PANEL_WIDTH_STORAGE_KEY = 'open-design.project.chatPanelWidth';
const DEFAULT_CHAT_PANEL_WIDTH = 460;
const MIN_CHAT_PANEL_WIDTH = 345;
const MAX_CHAT_PANEL_WIDTH = 720;
const MIN_WORKSPACE_PANEL_WIDTH = 400;
const SPLIT_RESIZE_HANDLE_WIDTH = 1;
const BYOK_PROVIDER_REQUIRED_MESSAGE =
  'BYOK OpenCode requires a provider, API key, and model. Complete BYOK settings before starting a run.';
const BEDROCK_BYOK_UNSUPPORTED_MESSAGE =
  'AWS Bedrock BYOK chat requires AWS credential signing and is not supported by the current API-key proxy.';
const CHAT_PANEL_KEYBOARD_STEP = 16;
const DESIGN_SYSTEM_AUDIT_AUTO_REPAIR_ATTEMPTS = 2;
// The conversations list 404s while a project is not yet in the local daemon DB.
// For a personal project that is a transient blip, but opening a TEAM-SHARED
// project a member has not pulled yet only registers it locally after the collab
// status resolves and the auto-pull completes — several seconds against a remote
// collab backend (e.g. a packaged feature-env build round-tripping through vela).
// The old ~1s window ran out mid-pull and surfaced a hard "conversations 404"
// error on first open of a shared project. Retry on the 404 long enough to cover
// that sync (~12s); a genuinely missing project is rare on this path (the user
// navigated in from a real project list) and still surfaces the error afterward.
const CONVERSATION_LOAD_RETRY_DELAYS_MS = [
  120, 300, 600, 1000, 1500, 2000, 2500, 3500,
] as const;
type ConversationMaterializationRecovery = {
  projectId: string;
  authorityKey: string;
  generation: number;
  workspaceContext: WorkspaceCollabContext;
  errorMessage: string;
};
export function reconcileConversationRecoveryGlobalError(
  current: string | null,
  previousConversationError: string,
  nextConversationError: string,
): string {
  return current === null || current === previousConversationError
    ? nextConversationError
    : current;
}
export function createConversationMaterializationGenerationController() {
  let current = 0;
  return {
    begin(): number {
      current += 1;
      return current;
    },
    invalidate(generation: number): void {
      if (current === generation) current += 1;
    },
    isCurrent(generation: number): boolean {
      return current === generation;
    },
  };
}
// Trailing-debounce window for the canonical (daemon + SQLite) tab-state write.
// Embedded-browser navigation bursts settle well within this; the local cache
// is written immediately so nothing is lost if the daemon write is coalesced.
const TAB_PERSIST_DEBOUNCE_MS = 400;
// The generic browser-side SSE reconnect-budget exhaustion message emitted by
// consumeDaemonRun when the daemon status fetch still shows the run as
// queued/running (providers/daemon.ts).  Both the live-stream onError and the
// reattach-stream onError share this message; neither constitutes an
// authoritative terminal failure.  Use isGenericDaemonDisconnect() at both
// sites so generic disconnects stay eligible for attachRecoverableRuns to
// re-query daemon authoritative status on the next tick.
function isGenericDaemonDisconnect(err: unknown): boolean {
  return err instanceof Error && (
    (err as Error & { code?: string }).code === GENERIC_DAEMON_DISCONNECT_CODE ||
    err.message === GENERIC_DAEMON_DISCONNECT_MESSAGE
  );
}

// A persisted status/error event represents a generic daemon disconnect when
// either its structured `code` matches GENERIC_DAEMON_DISCONNECT_CODE, OR
// (legacy rows persisted before this code was introduced) its `detail`
// equals the canonical GENERIC_DAEMON_DISCONNECT_MESSAGE with no code set.
// Mirrors isGenericDaemonDisconnect() above, which checks the equivalent
// code-or-message pair on live Error objects for the same reason.
function hasGenericDisconnectFailureEvent(message: ChatMessage): boolean {
  return (message.events ?? []).some(
    (event) =>
      event.kind === 'status' &&
      event.label === 'error' &&
      (event.code === GENERIC_DAEMON_DISCONNECT_CODE ||
        event.detail === GENERIC_DAEMON_DISCONNECT_MESSAGE),
  );
}
const MIN_NORMAL_SPLIT_WIDTH =
  MIN_CHAT_PANEL_WIDTH + SPLIT_RESIZE_HANDLE_WIDTH + MIN_WORKSPACE_PANEL_WIDTH;
const SPLIT_LAYOUT_HYSTERESIS = 16;
type DesignSystemReviewEntry = NonNullable<ProjectMetadata['designSystemReview']>[string];
type DesignSystemReviewAgentTask = NonNullable<DesignSystemReviewEntry['agentTask']>;
interface DesignSystemReviewDetails {
  feedback?: string;
  files?: string[];
  agentTask?: DesignSystemReviewAgentTask;
}

function workspacePanelMinWidthForSplit(splitWidth: number): number {
  if (!Number.isFinite(splitWidth) || splitWidth <= 0) return MIN_WORKSPACE_PANEL_WIDTH;
  return splitWidth < MIN_NORMAL_SPLIT_WIDTH ? 0 : MIN_WORKSPACE_PANEL_WIDTH;
}

export function stableWorkspacePanelMinWidthForSplit(
  splitWidth: number,
  currentMinWidth: number,
): number {
  if (!Number.isFinite(splitWidth) || splitWidth <= 0) return currentMinWidth;
  if (currentMinWidth === 0) {
    return splitWidth >= MIN_NORMAL_SPLIT_WIDTH + SPLIT_LAYOUT_HYSTERESIS
      ? MIN_WORKSPACE_PANEL_WIDTH
      : 0;
  }
  return splitWidth <= MIN_NORMAL_SPLIT_WIDTH - SPLIT_LAYOUT_HYSTERESIS
    ? 0
    : MIN_WORKSPACE_PANEL_WIDTH;
}

export function projectWorkspaceFocusIsForced(
  projectId: string,
  writerAuthority: ProjectCollab['writerAuthority'],
  latchedProjectId: string | null,
): boolean {
  return writerAuthority === 'denied' || latchedProjectId === projectId;
}

export function stableProjectReadOnlyPresentation(
  previous: { projectId: string; readOnly: boolean } | null,
  projectId: string,
  writerAuthority: ProjectCollab['writerAuthority'],
  localProjectWritable = false,
): { projectId: string; readOnly: boolean } {
  const readOnly = writerAuthority === 'denied'
    || (writerAuthority === 'pending' && !localProjectWritable);
  if (!previous || previous.projectId !== projectId) {
    return { projectId, readOnly };
  }
  if (writerAuthority === 'pending' && !localProjectWritable) return previous;
  return previous.readOnly === readOnly ? previous : { projectId, readOnly };
}

function maxChatPanelWidthForSplit(splitWidth: number): number {
  if (!Number.isFinite(splitWidth) || splitWidth <= 0) return MAX_CHAT_PANEL_WIDTH;
  const workspaceMinWidth = workspacePanelMinWidthForSplit(splitWidth);
  const viewportAwareMax = splitWidth - SPLIT_RESIZE_HANDLE_WIDTH - workspaceMinWidth;
  return Math.max(0, Math.min(MAX_CHAT_PANEL_WIDTH, Math.floor(viewportAwareMax)));
}

function clampPreferredChatPanelWidth(width: number): number {
  return Math.min(MAX_CHAT_PANEL_WIDTH, Math.max(MIN_CHAT_PANEL_WIDTH, Math.round(width)));
}

function clampChatPanelWidth(width: number, maxWidth = MAX_CHAT_PANEL_WIDTH): number {
  const effectiveMax = Math.max(0, Math.min(MAX_CHAT_PANEL_WIDTH, Math.floor(maxWidth)));
  const effectiveMin = Math.min(MIN_CHAT_PANEL_WIDTH, effectiveMax);
  return Math.min(effectiveMax, Math.max(effectiveMin, Math.round(width)));
}

function designSystemFeedbackAttachments(
  projectFiles: ProjectFile[],
  sectionFiles: string[],
): ChatAttachment[] {
  const fileLookup = new Map(projectFiles.map((file) => [file.name, file]));
  return sectionFiles
    .map((name) => fileLookup.get(name))
    .filter((file): file is ProjectFile => Boolean(file))
    .slice(0, 8)
    .map((file) => ({
      path: file.name,
      name: file.name,
      kind: file.kind === 'image' ? 'image' : 'file',
      size: file.size,
    }));
}

function designSystemNameForSourceProject(project: Project): string {
  const sourceName = project.name.trim() || 'Untitled';
  return /\bdesign system\b/i.test(sourceName)
    ? sourceName
    : `${sourceName} Design System`;
}

function buildCreateDesignSystemFromProjectPrompt(input: {
  project: Project;
  projectFiles: readonly ProjectFile[];
  activeDesignSystem?: DesignSystemSummary | null;
}): string {
  const visibleFiles = input.projectFiles
    .filter((file) => file.name.trim())
    .slice(0, 140)
    .map((file) => `  - ${file.name}${file.size > 0 ? ` (${Math.round(file.size / 1024)}KB)` : ''}`);
  const metadataJson = input.project.metadata
    ? JSON.stringify(input.project.metadata, null, 2)
    : '{}';
  const activeDesignSystem = input.activeDesignSystem
    ? [
        `- Active design system id: ${input.activeDesignSystem.id}`,
        `- Active design system title: ${input.activeDesignSystem.title}`,
      ]
    : ['- Active design system: (none)'];
  return [
    'Create this project as a complete HiDesign design system workspace.',
    '',
    'Autonomy requirement:',
    '- Do not ask setup or clarification questions during design-system generation.',
    '- Do not emit `<question-form>`, "Quick brief — 30 seconds", direction cards, choice cards, or any UI that waits for user input.',
    '- The source project already contains the evidence. Choose sensible defaults where details are missing and begin generating the design-system artifacts immediately.',
    '',
    'Source project handoff:',
    `- Source project id: ${input.project.id}`,
    `- Source project name: ${input.project.name}`,
    ...activeDesignSystem,
    '- Read `context/source-context.md` first. It lists the copied project files and original project metadata.',
    '- Treat every copied file, uploaded asset, reference image, browser snapshot, sketch, generated artifact, and context note in this workspace as design-system evidence.',
    '- Use the copied project outputs to infer real visual language, components, layout, interaction patterns, copy tone, tokens, typography, spacing, assets, and anti-patterns.',
    '- Do not create another project or another design-system id. Update this new design-system project in place.',
    '',
    'Source project metadata:',
    '```json',
    metadataJson,
    '```',
    '',
    'Visible copied files to inspect:',
    ...(visibleFiles.length > 0 ? visibleFiles : ['  - (none listed yet; rely on context/source-context.md after the copy finishes)']),
    input.projectFiles.length > visibleFiles.length
      ? `  - ...and ${input.projectFiles.length - visibleFiles.length} more files listed in context/source-context.md`
      : '',
    '',
    'Expected output:',
    '- A clear `DESIGN.md` with product context, visual foundations, color, type, spacing, layout, components, motion, voice, and anti-patterns.',
    '- A reusable package: `README.md`, `SKILL.md`, `colors_and_type.css`, provenance notes, `assets/`, `build/` when runtime icons exist, optional `fonts/`, focused `preview/` cards, preserved source examples, and `ui_kits/app/`.',
    '- Preserve real source assets when evidence provides them: logos, app icons, tray icons, avatars, wordmarks, imagery, and font files belong in `assets/`, `build/`, or `fonts/`, not only in prose.',
    '- Preserve high-signal source/component examples outside `context/` when copied files include substantial implementation or artifact code. Do not replace them with tiny stubs.',
    '- Split review previews into focused cards for colors, typography, spacing, radius/shadows, components, brand assets, and applied UI surfaces. Preview cards must visibly load preserved files when available.',
    '- Build `ui_kits/app/` as an applied interface kit that reflects the source project, with an index page and component files when the evidence supports them. Do not leave it as a generic static mock.',
    '- Keep `README.md`, `SKILL.md`, `DESIGN.md`, preview manifest text, and `ui_kits/app/README.md` synchronized with the final file structure.',
    '',
    'Completion gate:',
    '- Finish only after the project contains reviewable design-system artifacts and the right-side Design System tab can inspect them.',
    '- Before your final response, run `"$OD_NODE_BIN" "$OD_BIN" tools connectors design-system-package-audit --path . --fail-on-warnings`.',
    '- Fix every audit error and design-quality warning. If an issue cannot be fixed because source evidence is missing, explain that blocker instead of claiming the design system is ready.',
    '',
    'When finished, summarize the generated files and name the first previews reviewers should inspect.',
  ].filter(Boolean).join('\n');
}

function chatAttachmentsFromPreviewCommentImages(
  images: PreviewCommentAttachment[] | undefined,
): ChatAttachment[] {
  if (!Array.isArray(images)) return [];
  const seen = new Set<string>();
  const out: ChatAttachment[] = [];
  for (const image of images) {
    const path = image.path.trim();
    if (!path || seen.has(path)) continue;
    seen.add(path);
    out.push({
      path,
      name: image.name.trim() || path.split('/').pop() || path,
      kind: 'image',
    });
  }
  return out;
}

function mergeChatAttachments(...groups: ChatAttachment[][]): ChatAttachment[] {
  const seen = new Set<string>();
  const out: ChatAttachment[] = [];
  for (const group of groups) {
    for (const attachment of group) {
      const path = attachment.path.trim();
      if (!path || seen.has(path)) continue;
      seen.add(path);
      out.push({ ...attachment, path });
    }
  }
  return out;
}

function historyWithWorkspaceContext(
  history: ChatMessage[],
  messageId: string,
  context: ChatSendMeta['context'] | undefined,
): ChatMessage[] {
  const items = context?.workspaceItems ?? [];
  if (items.length === 0) return history;
  const block = [
    '',
    '',
    '<active-workspace-context>',
    'HiDesign selected or inferred these workspace contexts for this turn. Treat absolute paths as reference context unless the user explicitly asks to edit them.',
    ...items.map((item, index) => {
      const details = [
        item.path ? `path: ${item.path}` : null,
        item.absolutePath ? `absolute: ${item.absolutePath}` : null,
        item.url ? `url: ${item.url}` : null,
        item.title ? `title: ${item.title}` : null,
        item.tabId ? `tab: ${item.tabId}` : null,
      ].filter(Boolean).join(' | ');
      return `${index + 1}. ${item.kind}: ${item.label}${details ? ` | ${details}` : ''}`;
    }),
    '</active-workspace-context>',
  ].join('\n');
  return history.map((message) =>
    message.id === messageId && message.role === 'user'
      ? { ...message, content: `${message.content}${block}` }
      : message,
  );
}

function commentTaskQuery(attachment: ChatCommentAttachment): string {
  return (attachment.comment ?? '').trim();
}

function commentTaskContextAttachment(attachment: ChatCommentAttachment): ChatCommentAttachment {
  return {
    ...attachment,
    comment: '',
    commentContext: 'query',
  };
}

function designSystemNeedsWorkPrompt(
  sectionTitle: string,
  feedback: string,
  sectionFiles: string[],
): string {
  const fileList =
    sectionFiles.length > 0
      ? sectionFiles.map((name) => `- @${name}`).join('\n')
      : '- No generated files are registered for this section yet.';
  return (
    `Needs work on the design system section "${sectionTitle}".\n\n` +
    `User feedback:\n${feedback}\n\n` +
    `Relevant section files:\n${fileList}\n\n` +
    'Revise the design-system project files directly. Keep DESIGN.md, tokens, previews, UI kit examples, and assets consistent with the feedback. ' +
    'After editing, summarize what changed and which files should be reviewed again.'
  );
}

function readSavedChatPanelWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_CHAT_PANEL_WIDTH;
  try {
    const raw = window.localStorage.getItem(CHAT_PANEL_WIDTH_STORAGE_KEY);
    const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
    return Number.isFinite(parsed)
      ? clampPreferredChatPanelWidth(parsed)
      : DEFAULT_CHAT_PANEL_WIDTH;
  } catch {
    return DEFAULT_CHAT_PANEL_WIDTH;
  }
}

function saveChatPanelWidth(width: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      CHAT_PANEL_WIDTH_STORAGE_KEY,
      String(clampPreferredChatPanelWidth(width)),
    );
  } catch {
    // localStorage can be unavailable in hardened browser contexts.
  }
}

function autoSendFirstMessageKey(projectId: string): string {
  return `od:auto-send-first:${projectId}`;
}

function stableHandoffProjectDigest(projectId: string): string {
  // FNV-1a 64-bit keeps the daemon-facing id bounded while preserving a
  // deterministic identity across retries and ProjectView remounts.
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < projectId.length; index += 1) {
    hash ^= BigInt(projectId.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(36).padStart(13, '0');
}

function homeAutoSendIdentity(projectId: string): Pick<
  ProjectChatSendMeta,
  'assistantMessageId' | 'clientRequestId' | 'userMessageId'
> {
  const handoffId = `home-auto-send-${stableHandoffProjectDigest(projectId)}`;
  return {
    clientRequestId: handoffId,
    userMessageId: `${handoffId}-user`,
    assistantMessageId: `${handoffId}-assistant`,
  };
}

function autoSendPromptKey(projectId: string): string {
  return `od:auto-send-prompt:${projectId}`;
}

function autoSendAttachmentsKey(projectId: string): string {
  return `od:auto-send-attachments:${projectId}`;
}

function autoSendContextKey(projectId: string): string {
  return `od:auto-send-context:${projectId}`;
}

/** Exact workspace/member authority checked by the Home AMR preflight. */
function autoSendAmrGateWitnessKey(projectId: string): string {
  return `od:auto-send-amr-gate-witness:${projectId}`;
}

function legacyAutoSendAmrGateOkKey(projectId: string): string {
  return `od:auto-send-amr-gate-ok:${projectId}`;
}

function designSystemAuditAutoRepairKey(projectId: string): string {
  return `od:design-system-audit-auto-repair:${projectId}`;
}

function readAutoSendAttachments(projectId: string): ChatAttachment[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.sessionStorage.getItem(autoSendAttachmentsKey(projectId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isStoredChatAttachment);
  } catch {
    return [];
  }
}

function readAutoSendPrompt(projectId: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(autoSendPromptKey(projectId));
  } catch {
    return null;
  }
}

function readAutoSendContext(projectId: string): RunContextSelection | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(autoSendContextKey(projectId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return isStoredRunContextSelection(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readAutoSendAmrGateWitness(
  projectId: string,
): AmrBalanceGateScope | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const raw = window.sessionStorage.getItem(
      autoSendAmrGateWitnessKey(projectId),
    );
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as unknown;
    return isAmrBalanceGateScope(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function clearAutoSendSession(projectId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(autoSendFirstMessageKey(projectId));
    window.sessionStorage.removeItem(autoSendPromptKey(projectId));
    window.sessionStorage.removeItem(autoSendAttachmentsKey(projectId));
    window.sessionStorage.removeItem(autoSendContextKey(projectId));
    window.sessionStorage.removeItem(autoSendAmrGateWitnessKey(projectId));
    window.sessionStorage.removeItem(legacyAutoSendAmrGateOkKey(projectId));
  } catch {
    /* ignore */
  }
}

function markDesignSystemAuditAutoRepairEligible(projectId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(
      designSystemAuditAutoRepairKey(projectId),
      String(DESIGN_SYSTEM_AUDIT_AUTO_REPAIR_ATTEMPTS),
    );
  } catch {
    /* ignore */
  }
}

function consumeDesignSystemAuditAutoRepair(projectId: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const key = designSystemAuditAutoRepairKey(projectId);
    const raw = window.sessionStorage.getItem(key);
    const attemptsRemaining = raw ? Number.parseInt(raw, 10) : 0;
    if (!Number.isFinite(attemptsRemaining) || attemptsRemaining <= 0) {
      window.sessionStorage.removeItem(key);
      return false;
    }
    const nextAttemptsRemaining = attemptsRemaining - 1;
    if (nextAttemptsRemaining > 0) {
      window.sessionStorage.setItem(key, String(nextAttemptsRemaining));
    } else {
      window.sessionStorage.removeItem(key);
    }
    return true;
  } catch {
    return false;
  }
}

function clearDesignSystemAuditAutoRepair(projectId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(designSystemAuditAutoRepairKey(projectId));
  } catch {
    /* ignore */
  }
}

function isDesignSystemWorkspaceMetadata(metadata: ProjectMetadata | undefined): boolean {
  return metadata?.importedFrom === 'design-system';
}

function isStoredChatAttachment(value: unknown): value is ChatAttachment {
  if (value === null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.path === 'string' &&
    record.path.length > 0 &&
    typeof record.name === 'string' &&
    record.name.length > 0 &&
    (record.kind === 'image' || record.kind === 'file') &&
    (record.size === undefined || typeof record.size === 'number') &&
    (record.order === undefined || typeof record.order === 'number')
  );
}

function isStoredStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isStoredWorkspaceContextItem(value: unknown): value is WorkspaceContextItem {
  if (value === null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'string' &&
    record.id.length > 0 &&
    typeof record.kind === 'string' &&
    record.kind.length > 0 &&
    typeof record.label === 'string' &&
    record.label.length > 0 &&
    (record.tabId === undefined || typeof record.tabId === 'string') &&
    (record.path === undefined || typeof record.path === 'string') &&
    (record.absolutePath === undefined || typeof record.absolutePath === 'string') &&
    (record.url === undefined || typeof record.url === 'string') &&
    (record.title === undefined || typeof record.title === 'string')
  );
}

function isStoredRunContextSelection(value: unknown): value is RunContextSelection {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    (record.currentFile === undefined || typeof record.currentFile === 'string') &&
    (record.skillIds === undefined || isStoredStringArray(record.skillIds)) &&
    (record.pluginIds === undefined || isStoredStringArray(record.pluginIds)) &&
    (record.mcpServerIds === undefined || isStoredStringArray(record.mcpServerIds)) &&
    (record.connectorIds === undefined || isStoredStringArray(record.connectorIds)) &&
    (
      record.workspaceItems === undefined ||
      (Array.isArray(record.workspaceItems) &&
        record.workspaceItems.every(isStoredWorkspaceContextItem))
    )
  );
}

function fallbackDesignSystemSummaryForProject(
  project: Project,
  designSystemId: string | null,
): DesignSystemSummary | null {
  if (!designSystemId || !isDesignSystemProject(project)) return null;
  const metadata = project.metadata;
  const sourceUrl = metadata?.brandSourceUrl?.trim() || null;
  const title =
    metadata?.sourceFileName?.trim()
    || project.name.replace(/\s+Design System\s*$/i, '').trim()
    || project.name
    || 'Design system';
  return {
    id: designSystemId,
    title,
    category: 'Brands',
    summary: sourceUrl ? `Draft design system extracted from ${sourceUrl}.` : '',
    swatches: [],
    surface: 'web',
    source: 'user',
    status: 'draft',
    isEditable: true,
    projectId: project.id,
    ...(sourceUrl
      ? { provenance: { sourceUrls: [sourceUrl], sourceNotes: `Extracting from ${sourceUrl}` } }
      : {}),
  };
}

function isBrandStatusValue(value: unknown): value is BrandStatus {
  return value === 'extracting' || value === 'needs_input' || value === 'ready' || value === 'failed';
}

function brandExtractionAllowsEditing(status: BrandStatus | null): boolean {
  return status === 'ready' || status === 'failed';
}

function workspaceContextItemEqual(
  a: WorkspaceContextItem | null,
  b: WorkspaceContextItem | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.label === b.label &&
    (a.tabId ?? '') === (b.tabId ?? '') &&
    (a.path ?? '') === (b.path ?? '') &&
    (a.absolutePath ?? '') === (b.absolutePath ?? '') &&
    (a.url ?? '') === (b.url ?? '') &&
    (a.title ?? '') === (b.title ?? '')
  );
}

function workspaceContextItemsEqual(
  a: WorkspaceContextItem[],
  b: WorkspaceContextItem[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((item, index) => workspaceContextItemEqual(item, b[index] ?? null));
}

function appendLiveArtifactEventItem(
  prev: LiveArtifactEventItem[],
  event: LiveArtifactEventItem['event'],
): LiveArtifactEventItem[] {
  liveArtifactEventSequence += 1;
  const next = [...prev, { id: liveArtifactEventSequence, event }];
  return next.length > 50 ? next.slice(next.length - 50) : next;
}

export function projectSplitClassName(workspaceFocused: boolean): string {
  return workspaceFocused ? 'split split-focus' : 'split';
}

export function projectUsesPersonalWorkspacePresentation(
  scope: ProjectWorkspaceScope | null | undefined,
  isEffectiveOwner = false,
): boolean {
  // “Personal project” in this surface means a project created by the current
  // viewer. It may still live in a Team workspace after being shared, so
  // ownership is the primary presentation signal; unbound/personal scope keeps
  // legacy local projects on the same layout before ownership resolves.
  return isEffectiveOwner
    || scope?.kind === 'unbound'
    || Boolean(scope && 'visibility' in scope && scope.visibility === 'personal');
}

export function stickyPersonalProjectPresentation(
  previous: { projectId: string; personal: boolean } | null,
  projectId: string,
  candidate: boolean,
): { projectId: string; personal: boolean } {
  if (!previous || previous.projectId !== projectId) {
    return { projectId, personal: candidate };
  }
  if (previous.personal || !candidate) return previous;
  return { projectId, personal: true };
}

export function stickySharedProjectNotice(
  previous: {
    projectId: string;
    sharedNonOwner: boolean;
    ownerDisplayName: string | null;
  } | null,
  projectId: string,
  candidateSharedNonOwner: boolean,
  ownerDisplayName: string | null | undefined,
): {
  projectId: string;
  sharedNonOwner: boolean;
  ownerDisplayName: string | null;
} {
  const normalizedOwner = ownerDisplayName?.trim() || null;
  if (!previous || previous.projectId !== projectId) {
    return {
      projectId,
      sharedNonOwner: candidateSharedNonOwner,
      ownerDisplayName: candidateSharedNonOwner ? normalizedOwner : null,
    };
  }
  if (!previous.sharedNonOwner && candidateSharedNonOwner) {
    return {
      projectId,
      sharedNonOwner: true,
      ownerDisplayName: normalizedOwner,
    };
  }
  if (
    previous.sharedNonOwner
    && previous.ownerDisplayName === null
    && normalizedOwner !== null
  ) {
    return { ...previous, ownerDisplayName: normalizedOwner };
  }
  return previous;
}

export function projectRootLocationLabel(
  context: WorkspaceCollabContext | null | undefined,
  personalLabel: string,
  teamFallbackLabel: string,
  directoryItem?: WorkspaceDirectoryItem | null,
): string {
  if (
    context?.workspaceType !== 'team'
    || context.isDefaultTeam === true
    || directoryItem?.isDefaultTeam === true
  ) return personalLabel;
  const internalIds = new Set([
    context.workspaceId?.trim(),
    context.teamId?.trim(),
  ].filter(Boolean));
  const displayName = [directoryItem?.workspaceName, context.workspaceName, context.teamName]
    .map((name) => name?.trim() ?? '')
    .find((name) => name && !internalIds.has(name));
  return displayName || teamFallbackLabel;
}

export function projectWorkspaceNameFromDirectory(
  items: readonly WorkspaceDirectoryItem[],
  workspaceId: string,
): string | null {
  const item = items.find((candidate) => candidate.workspaceId === workspaceId);
  if (item?.isDefaultTeam === true) return null;
  const name = item?.workspaceName;
  return typeof name === 'string' && name.trim() && name.trim() !== workspaceId
    ? name.trim()
    : null;
}

export function projectFolderNameFromResponse(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const data = (value as { data?: unknown }).data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const name = (data as { folder_name?: unknown }).folder_name;
  return typeof name === 'string' && name.trim() ? name.trim() : null;
}

async function fetchProjectFolderName(
  folderId: string,
  context: WorkspaceCollabContext,
  isDefaultWorkspace: boolean,
  signal: AbortSignal,
): Promise<string | null> {
  const usePersonalFolderApi = context.workspaceType !== 'team' || isDefaultWorkspace;
  const url = !usePersonalFolderApi
    ? `/api/hdw/api/folder/detail?folder_id=${encodeURIComponent(folderId)}`
    : `/api/folders/${encodeURIComponent(folderId)}?workspace_id=${encodeURIComponent(context.workspaceId)}`;
  const requestContext = isDefaultWorkspace && context.isDefaultTeam !== true
    ? { ...context, isDefaultTeam: true }
    : context;
  const response = await fetch(url, {
    cache: 'no-store',
    headers: workspaceProjectHeaders(requestContext),
    signal,
  });
  if (!response.ok) return null;
  return projectFolderNameFromResponse(await response.json());
}

function useProjectLocationLabel(
  folderId: string | null,
  context: WorkspaceCollabContext | null,
  personalLabel: string,
  teamFallbackLabel: string,
): { locationLabel: string; workspaceName: string; irdmsProjectName?: string } {
  const workspaceLookupKey = context?.workspaceId.trim() || null;
  const [resolvedWorkspace, setResolvedWorkspace] = useState<{
    key: string;
    item: WorkspaceDirectoryItem;
  } | null>(null);
  useEffect(() => {
    if (!workspaceLookupKey) return;
    let cancelled = false;
    void readWorkspaceDirectoryForCurrentGeneration()
      .then((directory) => {
        const item = directory.items.find(
          (candidate) => candidate.workspaceId === workspaceLookupKey,
        );
        if (!cancelled && item) setResolvedWorkspace({ key: workspaceLookupKey, item });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [workspaceLookupKey]);
  const directoryItem = resolvedWorkspace?.key === workspaceLookupKey
    ? resolvedWorkspace.item
    : null;
  const rootLabel = projectRootLocationLabel(
    context,
    personalLabel,
    teamFallbackLabel,
    directoryItem,
  );
  const isDefaultWorkspace = context?.isDefaultTeam === true
    || directoryItem?.isDefaultTeam === true;
  const lookupKey = folderId && context
    ? `${workspaceIdentityCacheKey(context)}:${folderId}:${isDefaultWorkspace ? 'personal' : 'team'}`
    : null;
  const [resolvedFolder, setResolvedFolder] = useState<{
    key: string;
    name: string;
  } | null>(null);

  useEffect(() => {
    if (!folderId || !context || !lookupKey) return;
    const controller = new AbortController();
    void fetchProjectFolderName(folderId, context, isDefaultWorkspace, controller.signal)
      .then((name) => {
        if (!controller.signal.aborted && name) {
          setResolvedFolder({ key: lookupKey, name });
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [context, folderId, isDefaultWorkspace, lookupKey]);

  return {
    locationLabel: resolvedFolder?.key === lookupKey ? resolvedFolder.name : rootLabel,
    workspaceName: rootLabel,
    irdmsProjectName: irdmsPromptName(directoryItem ?? context),
  };
}

/**
 * Whether a project open should start with the chat pane collapsed (workspace
 * focus mode). Uses `useProjectCollab`'s confirmed shared-non-owner signal
 * (`isSharedNonOwner`) — not raw `isOwner` — so a catalog-confirmed owner whose
 * `/collab/status` payload is still missing `ownerMemberId` does not latch into
 * focus mode permanently (review: sticky apply ref).
 */
export function shouldDefaultCollapseChatForSharedNonOwner(collab: {
  enabled: boolean;
  isSharedNonOwner: boolean;
}): boolean {
  return collab.enabled && collab.isSharedNonOwner;
}

// React key for the on-screen question form. Deliberately does NOT include the
// form's parsed `id`: there is at most one (first) form per assistant message,
// so `${conversation}:${message}` is already a stable, unique identity for the
// occurrence. Folding the parsed id in would remount the panel mid-stream — the
// preview shows the `discovery` fallback until the body `id` streams in, and a
// form that emits answerable questions before its `id` would flip identity
// while the user is mid-answer, dropping their selections. A distinct later
// form lives in a different assistant message, so it still gets its own key
// (and replays the reveal) without relying on the id.
export function buildQuestionFormKey(
  conversationId: string | null,
  assistantMessageId: string | null,
  hasForm: boolean,
): string | null {
  return conversationId && assistantMessageId && hasForm
    ? `${conversationId}:${assistantMessageId}`
    : null;
}

type ProjectSplitStyle = CSSProperties & {
  '--project-chat-content-width': string;
  '--project-chat-panel-width'?: string;
  '--project-chat-handle-width'?: string;
  '--project-workspace-panel-track'?: string;
};

export function projectSplitStyle(
  workspaceFocused: boolean,
  chatPanelWidth: number,
  workspacePanelTrack: string,
): ProjectSplitStyle {
  // Keep the transcript at its expanded width while only the grid track
  // animates. Rewrapping long tool output into a near-zero track blocks layout.
  const contentWidth = { '--project-chat-content-width': `${chatPanelWidth}px` };
  if (workspaceFocused) return contentWidth;
  return {
    ...contentWidth,
    '--project-chat-panel-width': `${chatPanelWidth}px`,
    '--project-chat-handle-width': `${SPLIT_RESIZE_HANDLE_WIDTH}px`,
    '--project-workspace-panel-track': workspacePanelTrack,
  };
}

// Writes the two animatable width custom properties directly (see the
// `@property` registrations + `.split` / `.split.split-focus` transition
// rules in shell.css) instead of composing a `gridTemplateColumns` string —
// the grid layout is always driven by
// `var(--project-chat-panel-width) var(--project-chat-handle-width) var(--project-workspace-panel-track)`
// declared once on `.split`, so a plain custom-property write is all a
// collapse/expand or a live resize needs to animate or track the cursor.
function applySplitChatPanelWidth(
  split: HTMLDivElement | null,
  width: number,
  workspacePanelTrack: string,
  workspaceFocused: boolean,
): void {
  if (!split) return;
  split.style.setProperty('--project-chat-content-width', `${width}px`);
  if (workspaceFocused) {
    // Workspace-focused mode collapses the chat column through the
    // `.split-focus` CSS class alone (see `projectSplitStyle`, which
    // deliberately omits inline grid widths while focused). A resize firing
    // while focused still reaches this function via the ResizeObserver
    // effect below; without this guard it would write stale inline width
    // overrides back onto the element, which — as inline styles — outrank
    // the `.split-focus` class rule's `0px` values and reintroduce the
    // (hidden, so blank) chat column as dead space.
    split.style.removeProperty('--project-chat-panel-width');
    split.style.removeProperty('--project-chat-handle-width');
    split.style.removeProperty('--project-workspace-panel-track');
    return;
  }
  split.style.setProperty('--project-chat-panel-width', `${width}px`);
  split.style.setProperty('--project-chat-handle-width', `${SPLIT_RESIZE_HANDLE_WIDTH}px`);
  split.style.setProperty('--project-workspace-panel-track', workspacePanelTrack);
}

// The media model the user picked in the New Project → Media dialog, keyed by
// surface. For BYOK providers (AIHubMix) media is produced by the generate_*
// chat tools whose default model comes from the per-request byok*Model field —
// NOT the `od media generate` dispatcher — so without this seed the dialog pick
// is dropped and the conversation falls back to the Settings default. Returns
// undefined for non-media projects (and when the field is empty) so callers fall
// back to the Settings default exactly as before. The daemon re-validates the id
// against the active provider's registry, so a mismatched pick is safely ignored.
function projectMediaModelSeed(
  metadata: ProjectMetadata | null | undefined,
  surface: 'image' | 'video' | 'speech',
): string | undefined {
  if (!metadata) return undefined;
  if (surface === 'image' && metadata.kind === 'image') {
    return metadata.imageModel?.trim() || undefined;
  }
  if (surface === 'video' && metadata.kind === 'video') {
    return metadata.videoModel?.trim() || undefined;
  }
  if (surface === 'speech' && metadata.kind === 'audio' && metadata.audioKind === 'speech') {
    return metadata.audioModel?.trim() || undefined;
  }
  return undefined;
}

function projectMediaVoiceSeed(
  metadata: ProjectMetadata | null | undefined,
): string | undefined {
  if (metadata?.kind === 'audio' && metadata.audioKind === 'speech') {
    return metadata.voice?.trim() || undefined;
  }
  return undefined;
}

// Carry the creation-time model pick into the conversation ONLY when it belongs
// to the active BYOK provider. Guards against clobbering a user's Settings
// default with a model from a different provider — e.g. a SenseAudio user whose
// image project was created with the dialog's default `vela/gpt-image-2` keeps their
// configured SenseAudio model instead of being forced to the registry default.
// AIHubMix's live (`aihubmix-` prefixed) ids resolve via mediaModelProviderId
// without waiting on the async catalogue, so the AIHubMix path still seeds.
function byokModelSeedForProtocol(
  metadata: ProjectMetadata | null | undefined,
  surface: 'image' | 'video' | 'speech',
  protocol: string | undefined,
): string | undefined {
  const picked = projectMediaModelSeed(metadata, surface);
  if (!picked) return undefined;
  return mediaModelProviderId(picked) === protocol ? picked : undefined;
}

function firstNonBlank(...values: Array<string | null | undefined>): string {
  return values.find((value) => value?.trim())?.trim() ?? '';
}

function byokMediaDefaultsForRun(input: {
  imageModelOverride: string;
  videoModelOverride: string;
  speechModelOverride: string;
  speechVoiceOverride: string;
  config: Pick<AppConfig, 'byokImageModel' | 'byokVideoModel' | 'byokSpeechModel' | 'byokSpeechVoice'>;
  imageModelOptions: readonly { id: string }[];
  videoModelOptions: readonly { id: string }[];
  speechModelOptions: readonly { id: string }[];
}): ByokMediaDefaults {
  const imageModel = firstNonBlank(
    input.imageModelOverride,
    input.config.byokImageModel,
    input.imageModelOptions[0]?.id,
  );
  const videoModel = firstNonBlank(
    input.videoModelOverride,
    input.config.byokVideoModel,
    input.videoModelOptions[0]?.id,
  );
  const speechModel = firstNonBlank(
    input.speechModelOverride,
    input.config.byokSpeechModel,
    input.speechModelOptions[0]?.id,
  );
  const speechVoice = firstNonBlank(
    input.speechVoiceOverride,
    input.config.byokSpeechVoice,
  );
  return {
    ...(imageModel ? { imageModel } : {}),
    ...(videoModel ? { videoModel } : {}),
    ...(speechModel ? { speechModel } : {}),
    ...(speechVoice ? { speechVoice } : {}),
  };
}

function byokOpenCodeProviderFromConfig(
  config: AppConfig,
): ByokChatProviderConfig | undefined {
  if (!isOpenCodeByokChatProtocol(config.apiProtocol)) return undefined;
  const selectedProvider = selectedKnownProviderForConfig(config);
  const model = config.model.trim();
  if (
    (byokProviderRequiresApiKey(config.apiProtocol, selectedProvider, config.baseUrl)
      && !config.apiKey.trim())
    || !model
    || model.toLowerCase() === 'default'
    || (config.apiProtocol === 'azure' && !config.baseUrl.trim())
  ) {
    return undefined;
  }
  return {
    protocol: config.apiProtocol,
    apiKey: config.apiKey.trim(),
    baseUrl: config.baseUrl.trim(),
    model,
    ...(config.apiProtocol === 'azure' && config.apiVersion?.trim()
      ? { apiVersion: config.apiVersion.trim() }
      : {}),
    requiresApiKey: byokProviderRequiresApiKey(
      config.apiProtocol,
      selectedProvider,
      config.baseUrl,
    ),
  };
}

function selectedKnownProviderForConfig(config: AppConfig) {
  if (!config.apiProtocol) return undefined;
  return KNOWN_PROVIDERS.find(
    (provider) =>
      provider.protocol === config.apiProtocol
      && provider.baseUrl === config.baseUrl
      && (
        config.apiProviderBaseUrl == null
        || provider.baseUrl === config.apiProviderBaseUrl
      ),
  );
}

function configuredApiModelLabel(config: AppConfig): string {
  return apiProtocolModelLabel(
    config.apiProtocol,
    config.model,
    selectedKnownProviderForConfig(config)?.label,
  );
}

function isOpenCodeByokChatProtocol(
  protocol: AppConfig['apiProtocol'],
): protocol is ByokChatProtocol {
  return (
    protocol === 'anthropic' ||
    protocol === 'openai' ||
    protocol === 'azure' ||
    protocol === 'google' ||
    protocol === 'ollama' ||
    protocol === 'senseaudio' ||
    protocol === 'aihubmix'
  );
}

function projectEventToAgentEvent(evt: ProjectEvent): LiveArtifactEventItem['event'] | null {
  if (evt.type === 'file-changed') return null;
  if (evt.type === 'conversation-created' || evt.type === 'conversation-messages-changed') return null;
  // A preview refresh reopens or reloads the preview tab; it is never
  // artifact activity.
  if (evt.type === DEVELOPMENT_PREVIEW_REFRESH_EVENT) return null;
  // Write-access questions render their own card above the composer; they
  // are never artifact activity.
  if (
    evt.type === LINKED_DIR_ACCESS_REQUEST_EVENT ||
    evt.type === LINKED_DIR_ACCESS_REQUEST_RESOLVED_EVENT
  ) {
    return null;
  }
  // Collab realtime hop-2 invalidations are handled directly in
  // `handleProjectEvent` (they trigger targeted re-fetches, not artifact cards).
  if (
    evt.type === 'comment-changed' ||
    evt.type === 'presence-changed' ||
    evt.type === 'project-metadata-changed' ||
    evt.type === 'project-content-transfer-state'
  ) {
    return null;
  }
  if (evt.type === 'live_artifact') {
    return {
      kind: 'live_artifact',
      action: evt.action,
      projectId: evt.projectId,
      artifactId: evt.artifactId,
      title: evt.title,
      refreshStatus: evt.refreshStatus,
    };
  }
  return {
    kind: 'live_artifact_refresh',
    phase: evt.phase,
    projectId: evt.projectId,
    artifactId: evt.artifactId,
    refreshId: evt.refreshId,
    title: evt.title,
    refreshedSourceCount: evt.refreshedSourceCount,
    error: evt.error,
  };
}

function artifactWithHtml(
  artifact: Artifact | null,
  fallbackIdentifier: string,
  html: string,
): Artifact {
  return artifact
    ? { ...artifact, html }
    : {
        identifier: fallbackIdentifier,
        title: '',
        html,
      };
}

const SHARED_PROJECT_PLACEHOLDER_NAMES = ['共享任务', '共享项目'];

function hasUsableGitBinding(project: Project): boolean {
  const binding = project.metadata?.defaultGitBranch;
  return Boolean(
    binding?.repositoryUrl?.trim()
    && binding.branch?.trim(),
  );
}

function withGitBinding(
  project: Project,
  bindingProject: Project,
): Project {
  if (hasUsableGitBinding(project) || !hasUsableGitBinding(bindingProject)) {
    return project;
  }
  return {
    ...project,
    metadata: {
      ...project.metadata,
      kind: project.metadata?.kind ?? 'prototype',
      defaultGitBranch: bindingProject.metadata?.defaultGitBranch,
    },
  };
}

export type ProjectNameAuthorityResolution =
  | { kind: 'resolved'; name: string | null }
  | { kind: 'stale' };

/**
 * Reconcile the route/list snapshot with the daemon detail response.
 *
 * A shared-project placeholder is created locally with `updatedAt = now`, so
 * timestamp-only selection can make it look newer than the catalog row whose
 * real title the user already saw. Detail still owns newer project fields, but
 * it must never replace a meaningful catalog title with that transport
 * placeholder. An equal-timestamp detail must preserve the route snapshot:
 * opening a card can supply a newer display name without changing the local
 * record's timestamp. The project-id check also keeps a late response from a
 * previous route out of the next project.
 */
export function reconcileProjectDetail(
  project: Project,
  detail: Project | null,
  authoritativeProjectName?: string | null,
): Project {
  const authoritativeName = authoritativeProjectName?.trim() || null;
  const routedProject = authoritativeName
    ? { ...project, name: authoritativeName }
    : project;
  if (!detail || detail.id !== project.id) return routedProject;
  const routedWithDetailGitBinding = withGitBinding(routedProject, detail);
  if (detail.updatedAt <= project.updatedAt) {
    return routedWithDetailGitBinding;
  }
  const projectName = routedProject.name.trim();
  const detailName = detail.name.trim();
  if (
    SHARED_PROJECT_PLACEHOLDER_NAMES.includes(detailName)
    && projectName
    && !SHARED_PROJECT_PLACEHOLDER_NAMES.includes(projectName)
  ) {
    // The placeholder is an unmaterialized transport row, not a newer project
    // authority. Reject the whole row so its null skill/design metadata cannot
    // regress the catalog/local record along with its synthetic title.
    return routedWithDetailGitBinding;
  }
  const adopted = authoritativeName ? { ...detail, name: authoritativeName } : detail;
  return adopted;
}

function isConfirmedVueProject(project: Project): boolean {
  return project.metadata?.framework === 'vue'
    && project.metadata.vueArtifactCheck?.status === 'confirmed';
}

function projectRenameKey(project: Project, workspaceIdentity: string): string {
  return JSON.stringify([project.id, project.workspaceId ?? null, workspaceIdentity]);
}

const recentTaskWorkspaces = new Map<string, {
  files: ProjectFile[];
  tabs: OpenTabsState;
  conversationId: string | null;
  filesRefreshKey: number;
}>();

export function ProjectView({
  project,
  workspaceContextOverride,
  initialWorkspaceScope,
  initialProjectDetail,
  initialMaterializationPending = false,
  initialSharedWithMe = false,
  shouldRetainTaskPreview,
  initialDesignFilesCollapsed = false,
  initialWorkspaceLayout,
  onWorkspaceLayoutChange,
  projectAuthorizationKey = project.id,
  amrAuthRetryContinuation = null,
  onArmAmrAuthRetryContinuation,
  onConsumeAmrAuthRetryContinuation,
  onDiscardAmrAuthRetryContinuation,
  authoritativeProjectName,
  resolveAuthoritativeProjectName,
  routeFileName,
  routeConversationId = null,
  config: defaultConfig,
  agents,
  agentsLoading,
  restoredAgents,
  waitForModelCheck,
 skills,
  onSkillsRefresh,
 designTemplates,
 designSystems = [],
 daemonLive,
 onModeChange,
 onAgentChange,
 onAgentModelChange,
 providerModelsCache,
 onProviderModelsCacheChange,
 onApiProtocolChange,
 onApiModelChange,
  onNewConversationExecutionSelectionChange,
 onOpenSettings,
  onOpenAmrSettings,
  onOpenMcpSettings,
  onBrowsePlugins,
  onOpenConnectors,
  onBack,
  onClearPendingPrompt,
  onTouchProject,
  onProjectChange,
  onProjectRenameStarted,
  onProjectRenameSettled,
  onProjectsRefresh,
  onDeleteProject,
  onChangeDefaultDesignSystem,
  onDesignSystemsRefresh,
  onCreateDesignSystemFromProject,
  onDuplicateProject,
  onRunActivityChange,
}: Props) {
  const modelConnections = useModelConnections();
  const [localExecution, setLocalExecution] = useState<ConversationExecutionSelection | null>(null);
  const config = useMemo(
    () => configForExecution(defaultConfig, localExecution ?? defaultConfig.executionSelection, modelConnections),
    [defaultConfig, localExecution, modelConnections],
  );
  const usesByokOpenCode =
    (config.mode === 'api' && config.apiProtocol !== 'bedrock') ||
    (config.mode === 'daemon' && config.agentId === 'byok-opencode');
  const byokOpenCodeAgent = agents.find((agent) => agent.id === 'byok-opencode');
  const byokOpenCodeDetecting = usesByokOpenCode && agentsLoading === true && !byokOpenCodeAgent?.available;
  const executionDetecting = byokOpenCodeDetecting || Boolean(waitForModelCheck && config.mode === 'daemon');
  const { locale, t } = useI18n();
  const amrAuthRetryMountIdRef = useRef<string | null>(null);
  if (amrAuthRetryMountIdRef.current === null) {
    amrAuthRetryMountIdRef.current = randomUUID();
  }
  const activeAuthorizationLifetimeRef = useRef<string | null>(projectAuthorizationKey);
  useEffect(() => {
    activeAuthorizationLifetimeRef.current = projectAuthorizationKey;
    return () => {
      if (activeAuthorizationLifetimeRef.current === projectAuthorizationKey) {
        activeAuthorizationLifetimeRef.current = null;
      }
    };
  }, [projectAuthorizationKey]);
  const analytics = useAnalytics();
  const ambientWorkspaceContextState = useWorkspaceContext();
  const workspaceContextState = workspaceContextOverride !== undefined
    ? {
        context: workspaceContextOverride,
        loading: false,
        identityChangePending: false,
      }
    : ambientWorkspaceContextState;
  const { context: workspaceContext } = workspaceContextState;
  const projectWorkspaceScopeState = useProjectWorkspaceScope(
    project.id,
    workspaceContext,
    project.workspaceId,
    initialWorkspaceScope,
  );
  // The project's resolved scope when there is one. While that first read is
  // pending, the persisted project binding may witness the matching caller;
  // answered unavailable states deliberately do not borrow it.
  const resolvedProjectRunWorkspaceContext = runWorkspaceIdentity(
    projectWorkspaceScopeState,
    workspaceContext,
    project.workspaceId,
  );
  const personalAdoptionContext = runWorkspacePersonalAdoptionWitness(
    projectWorkspaceScopeState,
    workspaceContext,
    project.workspaceId,
  );
  // Scope revalidation returns a freshly decoded context object even when the
  // data-plane authority did not change. Project hydration is keyed to the
  // authority carried by resource requests, not that object's allocation:
  // replacing an equivalent object must not blank conversations, messages,
  // tabs, or files while the same project remains open.
  const projectRunAuthorityKey = workspaceIdentityCacheKey(
    resolvedProjectRunWorkspaceContext,
  );
  const amrAuthRetryPersonalAdoptionWitness:
    AmrAuthRetryPersonalAdoptionWitness | null = personalAdoptionContext
      ? {
          workspaceIdentityKey: workspaceIdentityCacheKey(personalAdoptionContext),
          workspaceId: personalAdoptionContext.workspaceId,
          workspaceMemberId: personalAdoptionContext.workspaceMemberId,
          workspaceType: 'personal',
          memberStatus: 'active',
        }
      : null;
  const canonicalProjectRunWorkspaceContextRef = useRef<{
    authorityKey: string;
    context: WorkspaceCollabContext | null;
  }>({
    authorityKey: projectRunAuthorityKey,
    context: resolvedProjectRunWorkspaceContext,
  });
  if (
    canonicalProjectRunWorkspaceContextRef.current.authorityKey
    !== projectRunAuthorityKey
  ) {
    canonicalProjectRunWorkspaceContextRef.current = {
      authorityKey: projectRunAuthorityKey,
      context: resolvedProjectRunWorkspaceContext,
    };
  }
  const projectRunWorkspaceContext =
    canonicalProjectRunWorkspaceContextRef.current.context;
  const projectResourceAuthority: ProjectResourceAuthority =
    projectWorkspaceScopeState.failure === 'forbidden'
    || projectWorkspaceScopeState.failure === 'unsupported'
      ? 'denied'
      : projectWorkspaceScopeState.scope?.kind === 'unbound'
        ? 'local'
        : projectRunWorkspaceContext
          ? 'workspace'
          : 'pending';
  const projectResourceAuthorityRef = useRef(projectResourceAuthority);
  projectResourceAuthorityRef.current = projectResourceAuthority;
  const projectRunWorkspaceContextRef = useRef(projectRunWorkspaceContext);
  projectRunWorkspaceContextRef.current = projectRunWorkspaceContext;
  useEffect(() => {
    void requestProjectCoverChecksIfNeeded(
      [{ id: project.id, metadata: project.metadata }],
      projectRunWorkspaceContext,
      { refreshVueClassification: true },
    ).catch(() => {});
  }, [project.id, project.metadata, projectRunWorkspaceContext]);
  const taskWorkspaceCacheKey = projectRunWorkspaceContext
    && projectRunWorkspaceContext.role !== 'guest'
    && !initialSharedWithMe
    ? JSON.stringify([currentWorkspaceAccountGeneration(), project.id, projectRunAuthorityKey]) : null;
  const [initialTaskWorkspace] = useState(() => {
    const cached = taskWorkspaceCacheKey && recentTaskWorkspaces.get(taskWorkspaceCacheKey);
    if (!cached || (routeFileName && !cached.files.some(file => file.name === routeFileName))) return null;
    return {
      ...cached,
      key: taskWorkspaceCacheKey,
      authorityKey: projectRunAuthorityKey,
      conversationId: !routeConversationId || cached.conversationId === routeConversationId
        ? cached.conversationId
        : null,
    };
  });
  // The AMR pre-run balance gate uses the project's resolved scope, or the one
  // narrow adoption witness returned above: an exact active Personal caller
  // for an explicitly unbound historical project. When no safe witness exists,
  // handleSend skips the local balance preflight and lets the daemon return its
  // explicit authorization/adoption decision. It must never inspect an
  // unrelated account wallet just because project scope is inconclusive.
  const projectRunBillingContext = projectWorkspaceContext(
    projectWorkspaceScopeState.scope,
  );
  // A pending first scope read may use the exact ambient caller only when
  // runWorkspaceIdentity has already proven it matches project.workspaceId.
  // That same safe witness is valid for the balance preflight. Settled
  // unavailable/forbidden states produce no run identity and therefore no
  // preflight context; they must never fall through to the Personal wallet.
  const projectRunPreflightContext =
    projectRunBillingContext ?? projectRunWorkspaceContext;
  const cloudModelSelected = config.mode === 'daemon' && config.agentId === 'amr';
  const projectRunRequiresWorkspaceScope = cloudModelSelected;
  // An HiDesign Cloud run needs a wallet, and the ONLY client-side veto is
  // "there is no billing principal at all". Either witness suffices: the
  // caller's own cloud identity, or a project scope that already names an
  // explicit personal/team principal.
  //
  // What this deliberately stops doing is requiring the PROJECT's membership
  // projection to resolve before a send. A transient directory failure says
  // nothing authoritative about access or billing: the daemon still forwards
  // the project's persisted Workspace id with the signed-in account, and Vela
  // makes the final membership/balance decision. It must not be converted to a
  // Personal run. A settled unbound historical project is also allowed to
  // reach the daemon: with an exact Personal witness it may be transactionally
  // adopted; with a Team/absent witness the daemon rejects it explicitly.
  // An explicit backend rejection is preferable to a client-side dead button
  // or a popup for the wrong wallet.
  //
  // Strictly a widening: every state this admits was previously blocked, and
  // nothing previously admitted becomes blocked.
  const projectRunHasBillableAmrPrincipal =
    !projectRunRequiresWorkspaceScope ||
    projectWorkspaceScopeState.scope?.kind === 'unbound' ||
    workspaceIdentityCanBillAmr(workspaceContextState) ||
    projectWorkspaceScopeAuthorizesAmr(projectWorkspaceScopeState.scope);
  // Onboarding first-generation funnel (spec §11.1). Consume the pending entry
  // (set by the Home recommendation) exactly once on mount; the refs guard the
  // two lifecycle events so each fires only for the genuine first send / first
  // successful generation of a recommendation-started project.
  const onboardingEntryInitRef = useRef(false);
  const onboardingEntryRef = useRef<OnboardingEntry | null>(null);
  // The prompt the recommendation prefilled into the composer. Prefer the seed
  // cached WITH the onboarding entry (it survives a reopen-before-send, whereas
  // `project.pendingPrompt` is wiped by `onClearPendingPrompt` on the first
  // mount); fall back to `pendingPrompt` for the very first mount / any project
  // without a cached seed. The first-prompt-sent funnel event compares the
  // actually-sent prompt against this seed so `has_prefilled_prompt` reflects
  // real behavior — the user is free to edit, clear, or replace the suggestion
  // before sending (spec §7.4 / §8.2).
  const onboardingSeedPromptRef = useRef('');
  if (!onboardingEntryInitRef.current) {
    onboardingEntryInitRef.current = true;
    onboardingEntryRef.current = consumeOnboardingEntryForProject(project.id);
    onboardingSeedPromptRef.current =
      onboardingEntryRef.current?.seedPrompt ?? (project.pendingPrompt ?? '').trim();
    // Pin the first-loop ledger for THIS project so later delivery taps (the
    // FileViewer share/export path) can close the loop by project id without
    // prop plumbing. Project-scoped, so an unrelated project's delivery never
    // closes this loop.
    if (onboardingEntryRef.current) beginFirstLoop(project.id, onboardingEntryRef.current);
  }
  // The once-per-project funnel guards live in the onboarding-entry module
  // (project-keyed), not mount-local refs: ProjectView remounts on every
  // leave/reopen, and the entry now survives those remounts via its cache, so a
  // mount-local guard would let the funnel events re-fire on a later
  // conversation/run of the same project.
  const iframeKeepAlivePool = useIframeKeepAlivePool();
  // A verified task-tab switch keeps the same account's file snapshot.
  // Other exits still end the preview lifetime, including authority remounts.
  useEffect(() => () => {
    // StrictMode replays passive effects while the same task is still mounted.
    if (splitRef.current?.isConnected || shouldRetainTaskPreview?.(project.id)) return;
    invalidateHtmlSourceSnapshotProject(project.id);
  }, [project.id, shouldRetainTaskPreview]);
  // Team collaboration: presence for a shared project. Dormant (no heartbeat,
  // renders nothing) unless the workspace context marks the viewer an active
  // team member — safe to mount unconditionally.
  const projectCollab = useProjectCollab(project?.id ?? null, {
    workspaceContext: projectRunWorkspaceContext,
    workspaceContextLoading: projectWorkspaceScopeState.loading,
    initialMaterializationPending,
    repositoryProject: Boolean(project?.metadata?.defaultGitBranch),
    presenceFilePath: project?.metadata?.entryFile ?? null,
  });
  // A Team-bound placeholder is safe to render and comment around, but its
  // empty tree is never a writer authority. Reuse the established viewer-only
  // gates for content/run/project mutations until the daemon's own status poll
  // proves first materialization finished. Keep the read-only ownership banner
  // keyed to `projectCollab.viewerOnly` below so an owner reinstall sees a
  // syncing project, not the misleading “shared by someone else” notice.
  const projectMutationReadOnly =
    projectCollab.viewerOnly || projectCollab.materializationPending;
  const projectReadOnlyPresentationRef = useRef<{
    projectId: string;
    readOnly: boolean;
  } | null>(null);
  projectReadOnlyPresentationRef.current = stableProjectReadOnlyPresentation(
    projectReadOnlyPresentationRef.current,
    project.id,
    projectCollab.writerAuthority,
    // Local/personal projects have no collab status poll to settle authority.
    // Only the resolved project scope may exempt them from the initial gate.
    !projectWorkspaceScopeState.loading
      && !projectMutationReadOnly
      && (projectWorkspaceScopeState.scope?.kind === 'unbound'
        || projectWorkspaceScopeState.scope?.kind === 'personal'),
  );
  const projectViewerOnlyPresentation = projectReadOnlyPresentationRef.current.readOnly;
  // Tab layout is private browser state for a read-only Team viewer. Keep its
  // identity-partitioned local cache working, but only let a positively proven
  // project writer update the daemon's shared project row. Personal and legacy
  // unbound projects retain their existing local-daemon persistence once the
  // daemon has settled that scope. The local project row is not an unbound
  // authority witness: it can lag a daemon-side Team binding.
  const resolvedProjectScope = projectWorkspaceScopeState.scope;
  const personalProjectCandidate = projectUsesPersonalWorkspacePresentation(
    resolvedProjectScope,
    projectCollab.isEffectiveOwner,
  );
  // `isEffectiveOwner` may briefly fall back to false while collab authority is
  // revalidated. That must not add/remove the 40px team dock row over and over,
  // which visibly makes the entire chat pane shrink/grow vertically. Ownership
  // does not transfer during one mounted project visit, so once this project is
  // confirmed to use the personal presentation, keep that presentation sticky
  // until the project id changes.
  const personalProjectPresentationRef = useRef<{
    projectId: string;
    personal: boolean;
  } | null>(null);
  personalProjectPresentationRef.current = stickyPersonalProjectPresentation(
    personalProjectPresentationRef.current,
    project.id,
    personalProjectCandidate,
  );
  const personalProject = personalProjectPresentationRef.current.personal;
  const projectTabsCanPersistToDaemon =
    resolvedProjectScope?.kind === 'unbound'
    || resolvedProjectScope?.kind === 'personal'
    || (
      resolvedProjectScope?.kind === 'team'
      && projectCollab.writerAuthority === 'allowed'
    );
  const projectTabsCanPersistToDaemonRef = useRef(
    projectTabsCanPersistToDaemon,
  );
  projectTabsCanPersistToDaemonRef.current = projectTabsCanPersistToDaemon;
  // Stable references (useCallback with empty deps inside useCollab) — safe
  // for the project-events handler's dependency array without re-subscribing.
  const {
    refreshPresence: collabRefreshPresence,
    checkStatusNow: collabCheckStatusNow,
  } = projectCollab;
  // Visible shared-project UX must use positive relationship evidence, not the
  // fail-closed `viewerOnly` gate. `viewerOnly` intentionally becomes true for
  // transient loading/unknown authority and is correct for mutation safety, but
  // using it for UI copy made this banner and the composer placeholder flash on
  // every background revalidation. Once this mounted project is positively
  // confirmed as someone else's shared project, keep the relationship sticky;
  // ownership does not transfer during one visit.
  const sharedProjectNoticeRef = useRef<{
    projectId: string;
    sharedNonOwner: boolean;
    ownerDisplayName: string | null;
  } | null>(null);
  sharedProjectNoticeRef.current = stickySharedProjectNotice(
    sharedProjectNoticeRef.current,
    project.id,
    projectCollab.isSharedNonOwner,
    projectCollab.ownerDisplayName,
  );
  const stableSharedProjectNotice = sharedProjectNoticeRef.current;
  const readonlyNoticeText = stableSharedProjectNotice.sharedNonOwner
    ? stableSharedProjectNotice.ownerDisplayName
      ? t('workspace.readonlyNoticeBy', {
          owner: stableSharedProjectNotice.ownerDisplayName,
        })
      : t('workspace.readonlyNotice')
    : undefined;
  // Team-share file-sync badge for the design-files tab bar + empty state
  // (recvqghymxqQQq). A member downloads (their local mirror trails the
  // published head); the owner uploads (a local edit hasn't published yet).
  // The two are mutually exclusive — a project has exactly one writer — so at
  // most one of these is ever true.
  const collabFileSyncBadge: 'downloading' | 'uploading' | null = projectCollab.downloadPending
    ? 'downloading'
    : projectCollab.enabled && projectCollab.isOwner && projectCollab.syncState === 'pending_upload'
      ? 'uploading'
      : null;
  const projectDetail = useProjectDetail(
    project.id,
    projectRunWorkspaceContext,
    project.workspaceId,
    initialProjectDetail,
  );
  const detailedProject = projectDetail.project?.id === project.id ? projectDetail.project : null;
  const currentProject = reconcileProjectDetail(
    project,
    detailedProject,
    authoritativeProjectName,
  );
  const { locationLabel: projectLocationLabel, workspaceName, irdmsProjectName } = useProjectLocationLabel(
    projectDetail.folderId,
    projectRunWorkspaceContext,
    t('workspaceSwitcher.draftsTooltip'),
    t('entry.navAllProjects'),
  );
  const taskTitleStatus = projectCollab.materializationPending
    ? t('designFiles.syncing')
    : projectMutationReadOnly ? t('workspace.readonlyNotice') : undefined;
  // Legacy bindings and metadata do not reactivate retired workflows.
  const projectDesignSystemId = null;
  const runtimeDesignSystemId = null;
  const projectIsDesignSystemProject = false;
  // Website-clone turns reproduce a whole multi-page site; auto-open should
  // land on the site entry (index.html), not the last-written subpage. See
  // `SelectAutoOpenOptions.preferSiteEntry`.
  const autoOpenArtifactOptions = {
    preferSiteEntry: currentProject.metadata?.intent === 'web-clone',
  };
  const designSystemBrandId = projectIsDesignSystemProject
    ? currentProject.metadata?.brandId?.trim() || null
    : null;
  const projectIsProgrammaticBrandExtraction = false;
  // P0 page_view page_name=chat_panel — fire once per project mount.
  // ProjectView outlives conversation switches (ChatPane is keyed by
  // activeConversationId so it remounts when the user switches chats,
  // but this component does not), so page_view stays a "chat-panel
  // entry" metric instead of becoming a "conversation switch" count.
  // Reviewer #2285 (mrcfps, 2026-05-20 04:08) flagged the previous
  // ChatComposer-level emit for skewing the funnel.
  const chatPanelPageViewFiredRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const trackedTimeoutsRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const timer of trackedTimeoutsRef.current) clearTimeout(timer);
      trackedTimeoutsRef.current.clear();
    };
  }, []);

  const scheduleProjectTimeout = useCallback((callback: () => void, delayMs: number) => {
    if (!mountedRef.current) return null;
    const timer = setTimeout(() => {
      trackedTimeoutsRef.current.delete(timer);
      if (!mountedRef.current) return;
      callback();
    }, delayMs);
    trackedTimeoutsRef.current.add(timer);
    return timer;
  }, []);

  const clearProjectTimeout = useCallback((timer: ReturnType<typeof setTimeout> | null) => {
    if (timer == null) return;
    clearTimeout(timer);
    trackedTimeoutsRef.current.delete(timer);
  }, []);

  useEffect(() => {
    if (chatPanelPageViewFiredRef.current === project.id) return;
    chatPanelPageViewFiredRef.current = project.id;
    trackPageView(analytics.track, { page_name: 'chat_panel' });
    // Onboarding's 4th step ("生成进度页") fires here, not in
    // `DesignSystemDetailView`: the Generate path navigates
    // straight to the project's chat_panel, not to the design
    // system detail surface. If an onboarding session id is still
    // in sessionStorage we stamp the funnel's last row here and
    // clear so any later DS visit doesn't inherit the attribution.
    // E2E (2026-05-21) confirmed this is the only path users
    // actually take — observed: page_view chat_panel fires, but
    // page_view design_system_project never did because that
    // route isn't visited from the embedded onboarding generate.
    const onboardingSessionId = peekOnboardingSessionId();
    if (onboardingSessionId) {
      trackPageView(analytics.track, {
        page_name: 'onboarding',
        area: 'generation_progress',
        step_index: 'progress',
        step_name: 'generation',
        onboarding_session_id: onboardingSessionId,
      });
      clearOnboardingSessionId();
    }
  }, [analytics.track, project.id]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const conversationsRef = useRef<Conversation[]>([]);
  const manuallyNamedConversationsRef = useRef(new Set<string>());
  const conversationTitleWritesRef = useRef(new Map<string, Promise<Conversation | null>>());
  const saveConversationTitle = useCallback((id: string, title: string) => {
    const writes = conversationTitleWritesRef.current;
    const previous = writes.get(id) ?? Promise.resolve();
    const write = previous.then(() => patchConversation(
      project.id, id, { title }, projectRunWorkspaceContext,
    ));
    writes.set(id, write);
    void write.then(() => {
      if (writes.get(id) === write) writes.delete(id);
    });
    return write;
  }, [project.id, projectRunWorkspaceContext]);
  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(
    initialTaskWorkspace?.conversationId ?? null,
  );
  const conversationReadKey = JSON.stringify([project.id, projectRunAuthorityKey]);
  const conversationsLoadedKeyRef = useRef<string | null>(null);
  const sharedTaskReplyReminders = useContext(TaskReplyRemindersContext);
  const [localTaskReplyReminders] = useState(createTaskReplyReminders);
  const taskReplyReminders = sharedTaskReplyReminders ?? localTaskReplyReminders;
  const getReplyReminders = useCallback(
    () => taskReplyReminders.snapshot(conversationReadKey),
    [conversationReadKey, taskReplyReminders],
  );
  const { unread: unreadConversationIds, completed: completedReplies } = useSyncExternalStore(
    taskReplyReminders.subscribe, getReplyReminders, getReplyReminders,
  );
  const displayedConversations = useMemo(() => conversations.map((conversation) => {
    const completed = completedReplies.get(conversation.id);
    if (!completed || !isActiveRunStatus(conversation.latestRun?.status)
      || (conversation.latestRun?.startedAt ?? 0) > (completed.latestRun.endedAt ?? completed.updatedAt)) {
      return conversation;
    }
    return {
      ...conversation,
      updatedAt: Math.max(conversation.updatedAt, completed.updatedAt),
      latestRun: completed.latestRun,
    };
  }), [completedReplies, conversations]);
  // Restore the composer for the last verified conversation immediately; the
  // send gate stays closed until the conversation list and messages settle.
  const restoringConversation = Boolean(
    initialTaskWorkspace?.conversationId
    && initialTaskWorkspace.conversationId === activeConversationId
    && initialTaskWorkspace.authorityKey === projectRunAuthorityKey
    && conversationsLoadedKeyRef.current !== conversationReadKey,
  );
  const activeConversationIdRef = useRef(activeConversationId);
  activeConversationIdRef.current = activeConversationId;
  // A start or restart in flight is polled faster, so the service card swaps
  // to the new preview URL without waiting out the idle interval.
  const previewStateRef = useRef<string | undefined>(undefined);
  const developerToolsStatusSnapshot = useDeveloperToolsStatus({
    projectId: project.id,
    conversationId: activeConversationId ?? '',
    workspaceContext: projectRunWorkspaceContext,
    active: Boolean(activeConversationId),
    interval: () => (
      previewStateRef.current === 'starting' || previewStateRef.current === 'stopping'
        ? 2_500
        : 10_000
    ),
  });
  const previewStatus = developerToolsStatusSnapshot.status?.preview ?? null;
  previewStateRef.current = previewStatus?.state;
  const previewServiceUrl = previewStatus
    && previewStatus.state === 'running'
    && previewStatus.url
    ? previewStatus.url
    : null;
  // The service card prefers a live frame while the service runs and shows
  // the cover otherwise, so it stays listed once this conversation has had a
  // service. A start/restart changes generation + instanceId, which remounts
  // the frame so the card refreshes by itself.
  const previewServiceGeneration = previewStatus?.generation ?? 0;
  const previewServiceInstanceId = previewStatus?.instanceId ?? '';
  const previewServiceKnown = Boolean(previewStatus)
    && (Boolean(previewStatus?.url) || previewServiceGeneration > 0 || previewStatus?.canRestart === true);
  const previewService = useMemo<PreviewServiceCardState | null>(() => (
    previewServiceKnown
      ? {
        url: previewServiceUrl,
        instanceKey: `${previewServiceGeneration}:${previewServiceInstanceId}`,
      }
      : null
  ), [
    previewServiceGeneration,
    previewServiceInstanceId,
    previewServiceKnown,
    previewServiceUrl,
  ]);
  const [pendingEmptyConversationSeed, setPendingEmptyConversationSeed] =
    useState<{ projectId: string; authorityKey: string } | null>(null);
  const activeConversation = useMemo(
    () => conversations.find((conversation) => conversation.id === activeConversationId) ?? null,
    [conversations, activeConversationId],
  );
  const conversationWriterAuthorized =
    resolvedProjectScope?.kind === 'personal'
    || resolvedProjectScope?.kind === 'unbound'
    || (resolvedProjectScope?.kind === 'team' && projectCollab.writerAuthority === 'allowed');
  const executionSaveQueue = useRef<Promise<unknown>>(Promise.resolve());
  useLayoutEffect(() => {
    setLocalExecution(activeConversation?.executionSelection ?? null);
  }, [activeConversationId, activeConversation?.executionSelection]);
  const saveConversationExecution = (cid: string, selection: ConversationExecutionSelection) => {
    // Publish a choice only after the shared HTTP endpoint confirms persistence.
    const saved = executionSaveQueue.current.then(async () => {
      const updated = await patchConversation(project.id, cid, { executionSelection: selection }, projectRunWorkspaceContext);
      if (!updated) throw new Error('Could not save conversation model');
      setConversations(current => current.map(c => c.id === cid ? { ...c, executionSelection: selection } : c));
      return true;
    }).catch(error => {
      console.error(error);
      notifyToast({ message: t('modelConnections.saveFailed'), tone: 'error' });
      return false;
    });
    executionSaveQueue.current = saved;
    return saved;
  };
  const initializedExecutionConversations = useRef(new Set<string>());
  useEffect(() => {
    if (!conversationWriterAuthorized) return;
    if (!activeConversation || activeConversation.executionSelection || initializedExecutionConversations.current.has(activeConversation.id)) return;
    if (!defaultConfig.executionSelection && !modelConnections.length) return;
    const selection = selectionForConfig(defaultConfig);
    if (!selection || (selection.kind === 'api' && !selection.model)) return;
    initializedExecutionConversations.current.add(activeConversation.id);
    void saveConversationExecution(activeConversation.id, selection);
  }, [activeConversation, modelConnections, defaultConfig, conversationWriterAuthorized]);
  const libraryTaskVisibility = resolvedProjectScope?.kind === 'team' ? resolvedProjectScope.visibility : undefined;
  const collabValue = useMemo<CollabContextValue>(
    () => ({
      ...projectCollab,
      taskVisibility: libraryTaskVisibility,
      workspaceContext: projectRunWorkspaceContext,
      workspaceContextLoading: projectWorkspaceScopeState.loading,
      projectResourceAuthority,
    }),
    [
      projectCollab,
      libraryTaskVisibility,
      projectRunWorkspaceContext,
      projectWorkspaceScopeState.loading,
      projectResourceAuthority,
    ],
  );
  // Older conversations may still persist a mode value. The mode feature has
  // been removed, so all active runs use the single conversation path.
  const activeSessionMode: ChatSessionMode = 'design';
  const [messagesConversationId, setMessagesConversationId] = useState<string | null>(null);
  const [failedMessagesConversationId, setFailedMessagesConversationId] = useState<string | null>(null);
  const [conversationLoadError, setConversationLoadError] = useState<string | null>(null);
  const conversationMaterializationRecoveryRef =
    useRef<ConversationMaterializationRecovery | null>(null);
  const conversationMaterializationGenerationControllerRef =
    useRef<ReturnType<typeof createConversationMaterializationGenerationController> | null>(null);
  const conversationMaterializationGenerationController =
    conversationMaterializationGenerationControllerRef.current
    ?? createConversationMaterializationGenerationController();
  conversationMaterializationGenerationControllerRef.current =
    conversationMaterializationGenerationController;
  const conversationMaterializationRecoveryInFlightRef =
    useRef<ConversationMaterializationRecovery | null>(null);
  const [messageLoadRetryNonce, setMessageLoadRetryNonce] = useState(0);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [forkingMessageId, setForkingMessageId] = useState<string | null>(null);
  const forkInFlightRef = useRef(false);
  const [activePluginActionPaths, setActivePluginActionPaths] = useState<Set<string>>(() => new Set());
  const [hiddenAssistantPluginActionPaths, setHiddenAssistantPluginActionPaths] = useState<Set<string>>(() => new Set());
  const [forceStreamingPluginMessageIds, setForceStreamingPluginMessageIds] = useState<Set<string>>(() => new Set());
  // Ephemeral, live-only accumulation of a tool call's streaming JSON input,
  // keyed by tool-use id (globally unique per run). Fed by `onToolInputDelta`
  // while the model is still emitting `input_json_delta`; dropped per-id once
  // the full `tool_use` lands and wiped when the run ends. Never persisted —
  // see daemon `daemonAgentPayloadToPersistedAgentEvent` (returns null).
  // `seq` records how many persisted events existed when the tool started
  // streaming, so the renderer can place the live card at the tool call's
  // position in the message (text before it = preamble, after it = hedging).
  const [liveToolInput, setLiveToolInput] = useState<Record<string, { name: string; text: string; seq: number }>>({});
  const [projectGitWorktreeInitialization, setProjectGitWorktreeInitialization] =
    useState<ProjectGitWorktreeInitializationState | null>(null);
  const clearProjectGitWorktreeInitialization = useCallback((runId?: string) => {
    setProjectGitWorktreeInitialization((current) => {
      if (!current || (runId && current.runId !== runId)) return current;
      return null;
    });
  }, []);
  const handleProjectGitWorktreeInitialization = useCallback((
    diagnostic: ProjectGitWorktreeInitializationDiagnostic,
    conversationId: string | null,
  ) => {
    if (!conversationId || diagnostic.projectId !== project.id) return;
    setProjectGitWorktreeInitialization((current) => {
      if (diagnostic.phase === 'started') {
        return {
          projectId: diagnostic.projectId,
          conversationId,
          runId: diagnostic.runId,
        };
      }
      if (current?.runId !== diagnostic.runId) return current;
      return null;
    });
  }, [project.id]);
  // Conversation and project switches replace the composer instance, but clear
  // the ephemeral marker as well so a later return never replays stale state.
  useEffect(() => {
    setProjectGitWorktreeInitialization((current) => (current ? null : current));
  }, [project.id, activeConversationId]);
  // True once the initial DB read for the active conversation has settled.
  // Auto-send gates on this so it can't fire before listMessages resolves and
  // race-clobber the freshly-pushed user + assistant placeholder. Without
  // this, the auto-send writes [user, assistant] into state, then the still
  // in-flight listMessages PUT response arrives, runs setMessages(list), and
  // wipes both — leaving the daemon's run with no client-side message to
  // attach the runId to.
  const [messagesInitialized, setMessagesInitialized] = useState(false);
  const [previewComments, setPreviewComments] = useState<PreviewComment[]>([]);
  // Every local comment commit invalidates older in-flight list reads. The
  // initial read and the SSE/poll refresher use the same generation as a
  // commit witness, so a slow response can never resurrect a locally deleted
  // comment or replace a newer add/status update.
  const previewCommentsGenerationRef = useRef(0);
  const commitPreviewComments = useCallback((next: SetStateAction<PreviewComment[]>) => {
    previewCommentsGenerationRef.current += 1;
    setPreviewComments(next);
  }, []);
  // Mirror so the send-now interrupt path can read the current statuses
  // synchronously without re-creating its callback on every comment change.
  const previewCommentsRef = useRef<PreviewComment[]>([]);
  useEffect(() => {
    previewCommentsRef.current = previewComments;
  }, [previewComments]);
  const [attachedComments, setAttachedComments] = useState<PreviewComment[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [streamingConversationId, setStreamingConversationId] = useState<string | null>(null);
  // Safety net: drop any live tool-input partials whose tool never produced a
  // full `tool_use` (run errored/canceled mid-call) once streaming settles.
  useEffect(() => {
    if (!streaming) setLiveToolInput((prev) => (Object.keys(prev).length ? {} : prev));
  }, [streaming]);
  const [paneError, setPaneError] = useState<{
    message: string;
    sourceAssistantId: string | null;
  } | null>(null);
  const error = paneError?.message ?? null;
  const errorSourceAssistantId = paneError?.sourceAssistantId ?? null;
  const setError = useCallback((next: SetStateAction<string | null>) => {
    setPaneError((current) => {
      const currentMessage = current?.message ?? null;
      const message = typeof next === 'function' ? next(currentMessage) : next;
      if (message == null) return null;
      return {
        message,
        sourceAssistantId:
          typeof next === 'function' && message === currentMessage
            ? current?.sourceAssistantId ?? null
            : null,
      };
    });
  }, []);
  const setRunError = useCallback((message: string, sourceAssistantId: string) => {
    setPaneError({ message, sourceAssistantId });
  }, []);
  const [artifact, setArtifact] = useState<Artifact | null>(null);
  const [filesRefresh, setFilesRefresh] = useState(initialTaskWorkspace?.filesRefreshKey ?? 0);
  const filesRefreshRequestKeyRef = useRef(filesRefresh);
  const bumpFilesRefresh = useCallback(() => {
    filesRefreshRequestKeyRef.current += 1;
    setFilesRefresh(filesRefreshRequestKeyRef.current);
  }, []);
  // True while a working-dir replace is reindexing the new folder. Surfaced
  // to the Design Files panel so the file list shows a loading state instead
  // of silently sitting on the old tree for the few seconds the scan takes.
  const [projectFilesSnapshot, setProjectFilesSnapshot] = useState<{
    files: ProjectFile[];
    refreshKey: number;
    generation: number;
    authorityKey: string;
  }>({
    files: initialTaskWorkspace?.files ?? [],
    refreshKey: filesRefresh,
    generation: 0,
    authorityKey: projectRunAuthorityKey,
  });
  const projectFiles = projectFilesSnapshot.files;
  const committedFilesRefreshKey = projectFilesSnapshot.refreshKey;
  const committedFilesGeneration = projectFilesSnapshot.generation;
  const [filesReadAuthorityKey, setFilesReadAuthorityKey] = useState<string | null>(initialTaskWorkspace?.authorityKey ?? null);
  const projectFilesGenerationRef = useRef(committedFilesGeneration);
  const committedFilesRefreshKeyRef = useRef(committedFilesRefreshKey);
  committedFilesRefreshKeyRef.current = committedFilesRefreshKey;
  const projectFilesRef = useRef<ProjectFile[]>(projectFiles);
  const projectFilesRequestSeqRef = useRef(0);
  const [liveArtifacts, setLiveArtifacts] = useState<LiveArtifactSummary[]>([]);
  const [liveArtifactEvents, setLiveArtifactEvents] = useState<LiveArtifactEventItem[]>([]);
  const initialLayout = initialWorkspaceLayout ?? {
    fullView: undefined,
    designFilesCollapsed: initialDesignFilesCollapsed,
  };
  const [layoutState, setLayoutState] = useState(() => ({ projectId: project.id, layout: initialLayout }));
  if (layoutState.projectId !== project.id) {
    setLayoutState({ projectId: project.id, layout: initialLayout });
  }
  const { layout } = layoutState;
  useLayoutEffect(() => {
    onWorkspaceLayoutChange?.(project.id, project.workspaceId ?? null, layout);
  }, [layout, onWorkspaceLayoutChange, project.id, project.workspaceId]);
  // Mutation safety and layout state intentionally have different thresholds.
  // `projectMutationReadOnly` fails closed during transient status/scope
  // revalidation, but using that transient bit to collapse the chat pane makes
  // every collab-client restart animate the left column closed and open again.
  // Only a positive writer denial may force the layout closed. Once denied for
  // this project, latch that decision for the visit so a later revalidation's
  // temporary `pending` state cannot expand the pane again.
  const [readOnlyFocusProjectId, setReadOnlyFocusProjectId] = useState<string | null>(null);
  const stableReadOnlyFocus = projectWorkspaceFocusIsForced(
    project.id,
    projectCollab.writerAuthority,
    readOnlyFocusProjectId,
  );
  // A shared task can be identified before the first collaboration response
  // whether opened from the project list or from a received share. Keep Chat
  // hidden during that first check, without restarting the layout on refresh.
  const initialWriterCheckRef = useRef({ projectId: project.id, settled: false });
  if (initialWriterCheckRef.current.projectId !== project.id) {
    initialWriterCheckRef.current = { projectId: project.id, settled: false };
  }
  if (projectCollab.writerAuthority !== 'pending') {
    initialWriterCheckRef.current.settled = true;
  }
  const taskVisibility = resolvedProjectScope && 'visibility' in resolvedProjectScope
    ? resolvedProjectScope.visibility
    : project.workspaceVisibility;
  const teamTask = taskVisibility === 'team' || (
    taskVisibility === undefined
    && projectRunWorkspaceContext?.workspaceType === 'team'
    && projectCollab.viewerOnly
  );
  const openingSharedPreview = !initialWriterCheckRef.current.settled && (
    initialSharedWithMe
    || projectCollab.isSharedNonOwner
    || (teamTask && !projectCollab.isEffectiveOwner)
  );
  const readOnlyPreview = stableReadOnlyFocus || openingSharedPreview;
  const standalonePreview = useContext(TaskPreviewTabContext)?.taskId === project.id;
  const workspaceFocused = standalonePreview || readOnlyPreview || layout.fullView === true;
  const designFilesCollapsed = layout.designFilesCollapsed && !workspaceFocused;
  const designFilesToggleFocusPending = useRef(false);
  const fullViewToggleFocusPending = useRef(false);
  const toggleDesignFiles = useCallback(() => {
    designFilesToggleFocusPending.current = true;
    setLayoutState(current => ({
      ...current,
      layout: { ...current.layout, designFilesCollapsed: !current.layout.designFilesCollapsed },
    }));
  }, []);
  const expandDesignFiles = useCallback(() => {
    setLayoutState(current => current.layout.designFilesCollapsed
      ? { ...current, layout: { ...current.layout, designFilesCollapsed: false } }
      : current);
  }, []);
  const setWorkspaceFocused = useCallback((next: boolean) => {
    if (stableReadOnlyFocus && !next) return;
    setLayoutState(current => current.layout.fullView === next
      ? current
      : { ...current, layout: { ...current.layout, fullView: next } });
  }, [stableReadOnlyFocus]);
  // Read by `renderPreferredChatPanelWidth` instead of closing over
  // `workspaceFocused` directly, so that callback's identity (and therefore
  // the ResizeObserver effect keyed on it, below) doesn't need to depend on
  // focus state — see the render-phase mirror below for why.
  const workspaceFocusedRef = useRef(workspaceFocused);
  // Keep this render-phase mirror synchronous with the state that determines
  // the committed `.split-focus` class. A child layout effect (and, in the
  // browser, ResizeObserver delivery before passive effects) can run before a
  // parent effect, so effect-based synchronization still exposes one stale
  // frame where the old three-column widths can be written back inline.
  workspaceFocusedRef.current = workspaceFocused;
  // Mirrors `workspaceFocused` but lags behind it while collapsing, so the
  // chat pane stays mounted/visible until the `.split` width transition
  // actually finishes — see the sync effect near the ResizeObserver below.
  const [chatSlotHidden, setChatSlotHidden] = useState(workspaceFocused);
  const hideChatSlot = readOnlyPreview || chatSlotHidden;
  const [chatTransitionSettled, setChatTransitionSettled] = useState(true);
  const previousChatFocusRef = useRef(workspaceFocused);
  const [commentInspectorActive, setCommentInspectorActive] = useState(false);
  const commentInspectorPortalId = useId();
  // Per-session override for the BYOK chat's generate_image tool. Seeded once
  // from the New Project → Media model pick (project.metadata.imageModel) — but
  // only when that pick belongs to the active BYOK provider (see
  // byokModelSeedForProtocol) — falling back to the Settings default
  // (config.byokImageModel) otherwise. Subsequent selections live only in this
  // component's state — page refresh / project switch resets to this seed.
  // Persistent defaults live in Settings → BYOK → Image generation model.
  const [byokImageModelOverride, setByokImageModelOverride] = useState<string>(
    () => byokModelSeedForProtocol(project.metadata, 'image', config.apiProtocol) ?? config.byokImageModel ?? '',
  );
  // Same per-session override for the BYOK chat's generate_video tool, seeded
  // from the project's videoModel pick (provider-gated), then Settings.
  const [byokVideoModelOverride, setByokVideoModelOverride] = useState<string>(
    () => byokModelSeedForProtocol(project.metadata, 'video', config.apiProtocol) ?? config.byokVideoModel ?? '',
  );
  // Same per-session overrides for the BYOK chat's generate_speech tool (model +
  // voice), seeded from the project's speech pick (provider-gated), then Settings.
  const [byokSpeechModelOverride, setByokSpeechModelOverride] = useState<string>(
    () => byokModelSeedForProtocol(project.metadata, 'speech', config.apiProtocol) ?? config.byokSpeechModel ?? '',
  );
  // Voice only carries when the speech model itself is carried (same provider),
  // so a cross-provider voice id never leaks into the request.
  const [byokSpeechVoiceOverride, setByokSpeechVoiceOverride] = useState<string>(
    () => (byokModelSeedForProtocol(project.metadata, 'speech', config.apiProtocol)
      ? projectMediaVoiceSeed(project.metadata)
      : undefined) ?? config.byokSpeechVoice ?? '',
  );
  // Live model option lists (same hooks the composer/Settings pickers use) so
  // the chat "default" (no explicit pick) resolves to the FIRST catalogue model
  // shown in the dropdown — not a hardcoded id. The daemon keeps its own
  // fallback for when the catalogue hasn't loaded.
  const byokImageModelOptionsPV = useByokImageModelOptions(config.apiProtocol);
  const byokVideoModelOptionsPV = useByokVideoModelOptions(config.apiProtocol);
  const byokSpeechModelOptionsPV = useByokSpeechModelOptions(config.apiProtocol);
  // PR #974 round 7 (mrcfps @ useDesignMdState.ts:131): counter that
  // bumps on file-changed SSE events, live_artifact* events, and the
  // chat streaming-completion edge so the staleness chip stays in sync
  // with the underlying mtimes / conversation updatedAt as the user
  // keeps working post-finalize. The hook treats it as a dep and
  // recomputes whenever it changes.
  const [designMdRefreshKey, setDesignMdRefreshKey] = useState(0);
  // ----- Continue in CLI / Finalize design package wiring (#451) -----
  // The toast surface is shared between Finalize errors and the
  // success/fallback toasts emitted from handleContinueInCli.
  const designMdState = useDesignMdState(
    project.id,
    designMdRefreshKey,
    projectRunWorkspaceContext,
  );
  const finalize = useFinalizeProject(project.id, projectRunWorkspaceContext);
  const terminalLauncher = useTerminalLaunch();
  const [projectActionsToast, setProjectActionsToast] = useState<{
    message: string;
    details: string | null;
    code?: string | null;
    tone?: 'default' | 'success' | 'error' | 'loading';
    ttlMs?: number;
    scope?: 'chat-pane';
  } | null>(null);
  // A Team publish that failed was rolled back to personal with sync_failed.
  // Never retry automatically: the user may be offline or the upstream may be
  // unavailable, and repeated publishes can interrupt other daemon work.
  const [teamSyncRetryBusy, setTeamSyncRetryBusy] = useState(false);
  const teamSyncRetryInFlightRef = useRef(false);
  const handleRetryTeamSync = async () => {
    if (!projectRunWorkspaceContext || teamSyncRetryInFlightRef.current) return;
    teamSyncRetryInFlightRef.current = true;
    setTeamSyncRetryBusy(true);
    try {
      await requestTeamProjectSync({
        projectId: project.id,
        workspaceContext: projectRunWorkspaceContext,
      });
      notifyTeamProjectsChanged();
      projectCollab.checkStatusNow();
    } catch (retryError) {
      console.warn('[ProjectView] failed to retry the Team publish', retryError);
      setProjectActionsToast({
        message: retryError instanceof Error ? retryError.message : String(retryError),
        details: null,
        tone: 'error',
        scope: 'chat-pane',
      });
    } finally {
      teamSyncRetryInFlightRef.current = false;
      setTeamSyncRetryBusy(false);
    }
  };
  const showTeamSyncRetryNotice = projectCollab.syncState === 'sync_failed' && projectCollab.isOwner;
  const {
    status: polledBrandExtractionStatus,
    ready: brandReady,
    browserAssist: brandBrowserAssist,
    dismissBrowserAssist: dismissBrandBrowserAssist,
  } = useBrandExtractionStatus(undefined);
  const currentBrandExtractionId = projectIsProgrammaticBrandExtraction
    ? currentProject.metadata?.brandId?.trim() || null
    : null;
  const [brandExtractionStatusOverride, setBrandExtractionStatusOverride] =
    useState<{ brandId: string; status: BrandStatus } | null>(null);
  useEffect(() => {
    if (!currentBrandExtractionId) {
      setBrandExtractionStatusOverride(null);
      return;
    }
    if (
      brandExtractionStatusOverride &&
      brandExtractionStatusOverride.brandId !== currentBrandExtractionId
    ) {
      setBrandExtractionStatusOverride(null);
      return;
    }
    if (
      brandExtractionStatusOverride &&
      brandExtractionStatusOverride.brandId === currentBrandExtractionId &&
      brandExtractionAllowsEditing(polledBrandExtractionStatus)
    ) {
      setBrandExtractionStatusOverride(null);
    }
  }, [brandExtractionStatusOverride, currentBrandExtractionId, polledBrandExtractionStatus]);
  const effectiveBrandExtractionStatus =
    brandExtractionStatusOverride?.brandId === currentBrandExtractionId
      ? brandExtractionStatusOverride.status
      : polledBrandExtractionStatus;
  const terminalBrandPreviewRefreshRef = useRef<string | null>(null);
  const pendingBrandDesignSystemOpenRef = useRef<string | null>(null);
  const handledBrandReadyDesignSystemRef = useRef<string | null>(null);
  const missingDesignSystemRefreshRef = useRef<string | null>(null);
  const autoOpenedBrandDesignSystemRef = useRef<string | null>(null);
  const brandEmptyTranscriptRetriesRef = useRef<Map<string, number>>(new Map());
  const [chatSeed, setChatSeed] = useState<{ id: string; value: string } | null>(null);
  // Conversations with a balance-gate check currently in flight. Ordinary
  // sends that arrive during the check queue; a developer-tools action takes
  // over the gate token so the older request cannot start a stale run later.
  const amrGateInFlightConversationsRef = useRef<Map<string, number>>(new Map());
  const amrGateGenerationRef = useRef(0);
  // Conversations whose queue auto-drain is paused because the balance gate
  // blocked a send. Without the pause, every unrelated re-run of the drain
  // effect would re-hit the wallet endpoint and re-pop the dialog. Lifted by
  // the next send that passes the gate.
  const amrGatePausedQueueConversationsRef = useRef<Set<string>>(new Set());
  const [autoAuditRepairSeed, setAutoAuditRepairSeed] =
    useState<{ id: string; value: string } | null>(null);
  const [chatPanelWidth, setChatPanelWidth] = useState(readSavedChatPanelWidth);
  const [chatPanelMaxWidth, setChatPanelMaxWidth] = useState(MAX_CHAT_PANEL_WIDTH);
  const [workspacePanelMinWidth, setWorkspacePanelMinWidth] = useState(MIN_WORKSPACE_PANEL_WIDTH);
  const workspacePanelMinWidthRef = useRef(workspacePanelMinWidth);
  const splitLayoutMeasuredRef = useRef(false);
  const [resizingChatPanel, setResizingChatPanel] = useState(false);
  const splitRef = useRef<HTMLDivElement | null>(null);
  const chatPanelWidthRef = useRef(chatPanelWidth);
  const preferredChatPanelWidthRef = useRef(chatPanelWidth);
  const resizeStartPreferredWidthRef = useRef(chatPanelWidth);
  const chatPanelMaxWidthRef = useRef(chatPanelMaxWidth);
  const resizeStateRef = useRef<{
    startClientX: number;
    startWidth: number;
    isRtl: boolean;
    hasMoved: boolean;
  } | null>(null);
  const pointerCleanupRef = useRef<(() => void) | null>(null);
  const pointerFrameRef = useRef<number | null>(null);
  const pendingPointerClientXRef = useRef<number | null>(null);
  // The persisted set of open tabs + active tab. Persisted via PUT on every
  // change; loaded once when the project mounts.
  const [openTabsState, setOpenTabsState] = useState<OpenTabsState>(() => {
    const saved = initialTaskWorkspace?.tabs ?? { tabs: [], active: null };
    const next = !initialTaskWorkspace || !routeFileName ? saved : {
      ...saved,
      tabs: saved.tabs.includes(routeFileName) ? saved.tabs : [...saved.tabs, routeFileName],
      active: routeFileName,
    };
    return reconcileDevelopmentPreviewCleanup(
      next,
      next.developmentPreviewCleanupAt ?? 0,
    );
  });
  const openTabsStateRef = useRef(openTabsState);
  openTabsStateRef.current = openTabsState;
  const developmentPreviewCleanupAtRef = useRef(
    openTabsState.developmentPreviewCleanupAt ?? 0,
  );
  developmentPreviewCleanupAtRef.current = Math.max(
    developmentPreviewCleanupAtRef.current,
    openTabsState.developmentPreviewCleanupAt ?? 0,
  );
  // Artifact context for the header actions (settings gear, handoff) that live
  // in this workspace's header alongside FileViewer's present/share/download.
  // Mirrors the artifact_id / artifact_kind that FileViewer attaches, derived
  // from the currently-active file tab, so all artifact_header analytics carry
  // the same dimensions. Undefined on non-file tabs (e.g. the file list).
  const headerArtifact = useMemo<{
    artifact_id?: string;
    artifact_kind?: TrackingArtifactKind;
  }>(() => {
    const activeName = openTabsState.active;
    const file = activeName
      ? projectFiles.find((entry) => entry.name === activeName) ?? null
      : null;
    if (!file) return {};
    return {
      artifact_id: anonymizeArtifactId({ projectId: project.id, fileName: file.name }),
      artifact_kind: artifactKindToTracking({ fileKind: file.kind ?? null }),
    };
  }, [openTabsState.active, projectFiles, project.id]);
  const routeFileNameRef = useRef(routeFileName);
  routeFileNameRef.current = routeFileName;
  const [activeWorkspaceContext, setActiveWorkspaceContext] =
    useState<WorkspaceContextItem | null>(null);
  const [workspaceContexts, setWorkspaceContexts] = useState<WorkspaceContextItem[]>([]);
  const [activeFileContextActivation, setActiveFileContextActivation] = useState<{ path: string; revision: number } | null>(null);
  const handleFileContextActivate = useCallback((path: string) => setActiveFileContextActivation(previous => ({ path, revision: (previous?.revision ?? 0) + 1 })), []);
  const tabsLoadedRef = useRef(initialTaskWorkspace !== null);
  const tabsEditedDuringHydrationRef = useRef<{
    state: OpenTabsState;
    closedIds: Set<string>;
  } | null>(null);
  const tabsHydratedFromSavedStateRef = useRef(initialTaskWorkspace?.tabs.hasSavedState === true);
  const [tabsHydratedAuthorityKey, setTabsHydratedAuthorityKey] = useState<string | null>(initialTaskWorkspace?.authorityKey ?? null);
  // A restored file cannot render until the first file list arrives. Mounting
  // FileWorkspace earlier makes its Design Files fallback visible in between.
  const workspaceRestoring = tabsHydratedAuthorityKey !== projectRunAuthorityKey
    || filesReadAuthorityKey !== projectRunAuthorityKey;
  const tabsHydratingRef = useRef(true);
  useLayoutEffect(() => {
    if (!taskWorkspaceCacheKey || workspaceRestoring || committedFilesGeneration === 0
      || projectFilesSnapshot.authorityKey !== projectRunAuthorityKey) return;
    const conversationId = conversationsLoadedKeyRef.current === conversationReadKey
      ? activeConversation?.id ?? null
      : recentTaskWorkspaces.get(taskWorkspaceCacheKey)?.conversationId ?? null;
    recentTaskWorkspaces.delete(taskWorkspaceCacheKey);
    recentTaskWorkspaces.set(taskWorkspaceCacheKey, {
      files: projectFilesSnapshot.files,
      tabs: { ...openTabsState, hasSavedState: tabsHydratedFromSavedStateRef.current },
      conversationId,
      filesRefreshKey: projectFilesSnapshot.refreshKey,
    });
    if (recentTaskWorkspaces.size > 5) recentTaskWorkspaces.delete(recentTaskWorkspaces.keys().next().value!);
  }, [
    taskWorkspaceCacheKey, workspaceRestoring, committedFilesGeneration, projectFilesSnapshot,
    projectRunAuthorityKey, openTabsState, conversationReadKey, activeConversation?.id,
  ]);
  const hasAppliedInitialPrimaryOpenRef = useRef(false);
  // Routed to FileWorkspace — bumped whenever the user clicks "open" on a
  // tool card, an attachment chip, or a produced-file chip in chat. We
  // include a nonce so re-clicking the same name after the user closed the
  // tab still focuses it.
  const [openRequest, setOpenRequest] = useState<WorkspaceOpenRequest | null>(null);
  const [browserOpenRequest, setBrowserOpenRequest] = useState<BrowserOpenRequest | null>(null);
  const [browserCloseRequest, setBrowserCloseRequest] = useState<BrowserCloseRequest | null>(null);
  const developmentPreviewTabOpen = openTabsState.browserTabs?.some(
    tab => tab.id === DEVELOPMENT_PREVIEW_TAB_ID,
  ) === true;
  const requestCloseDevelopmentPreview = useCallback(() => {
    setBrowserCloseRequest({ tabId: DEVELOPMENT_PREVIEW_TAB_ID, nonce: Date.now() });
  }, []);
  useDevelopmentPreviewTabAutoClose({
    projectId: project.id,
    conversationId: activeConversationId ?? '',
    workspaceContext: projectRunWorkspaceContext,
    snapshot: developerToolsStatusSnapshot,
    previewTabOpen: developmentPreviewTabOpen,
    onClose: requestCloseDevelopmentPreview,
  });
  // Drop a consumed close request so a later FileWorkspace remount cannot
  // replay it against a tab the user opened in between.
  useEffect(() => {
    if (developmentPreviewTabOpen) return;
    setBrowserCloseRequest(current => (current ? null : current));
  }, [developmentPreviewTabOpen]);
  // When a queued chat send starts processing, ask the workspace to flip the
  // deck preview to the slide its marked element lives on, so the user watches
  // the edit land in context instead of staying parked on slide 1.
  // FileWorkspace matches `name` against the open
  // file and FileViewer consumes each nonce once.
  const [slideNavRequest, setSlideNavRequest] = useState<
    { name: string; slideIndex: number; nonce: number } | null
  >(null);
  const abortRef = useRef<AbortController | null>(null);
  const cancelRef = useRef<AbortController | null>(null);
  // Runs explicitly superseded by a "send now" interrupt. Their abort
  // controller is recorded here synchronously — before handleStop() clears the
  // active refs — so the run's late terminal callbacks (which the daemon still
  // delivers for a canceled run) can be recognized as stale and skip every
  // current-run side effect, independent of abortRef churn. A WeakSet so a
  // finished run's controller is collected once nothing else references it.
  const supersededRunsRef = useRef<WeakSet<AbortController>>(new WeakSet());
  const streamingConversationIdRef = useRef<string | null>(null);
  const [queuedChatSends, setQueuedChatSends] = useState<QueuedChatSend[]>([]);
  const queuedChatSendsRef = useRef<QueuedChatSend[]>([]);
  // Keeps the auto-drain effect from starting an older queued turn while a
  // developer-tools request is between Stop and its own run handoff.
  const developmentSendInFlightRef = useRef(0);
  // A BYOK preflight can reject a send before any Run exists. Keep that
  // submission's task identity in memory so fixing Settings and resubmitting
  // the same draft completes the original task funnel instead of fabricating a
  // second task. AMR hard gates persist the full send in the queue separately.
  const blockedRunTaskRef = useRef<{
    conversationId: string;
    requestKey: string;
    taskAnalytics: ChatTaskExecutionAnalytics;
  } | null>(null);
  const sendTextBufferRef = useRef<BufferedTextUpdates | null>(null);
  const reattachTextBuffersRef = useRef<Set<BufferedTextUpdates>>(new Set());
  const reattachControllersRef = useRef<Map<string, AbortController>>(new Map());
  const reattachCancelControllersRef = useRef<Map<string, AbortController>>(new Map());
  const completedReattachRunsRef = useRef<Set<string>>(new Set());
  // A locally finished run briefly has terminal status before its async
  // project-file refresh attaches delivery evidence. Do not let that same
  // browser session reattach the run during this handoff; reattach remains
  // the recovery path after a reload, where this in-memory set is empty.
  const finalizingLocalRunIdsRef = useRef<Set<string>>(new Set());
  // Tracks transient null-status retry attempts per runId; bounded by
  // MAX_TRANSIENT_RETRIES so we never spin indefinitely on a persistently
  // missing run.
  const transientFailedRetriesRef = useRef<Map<string, number>>(new Map());
  // Tracks generic-disconnect retry attempts per runId independently of the
  // null-status path so the two transient error classes don't share one budget
  // and cause premature sealing when both fire on the same run.
  const genericDisconnectRetriesRef = useRef<Map<string, number>>(new Map());
  // Cooldown window for active generic-disconnect retries after the transient
  // budget is exhausted, so a flapping SSE endpoint does not trigger an
  // immediate reattach loop while the daemon still reports the run as active.
  const genericDisconnectBackoffUntilRef = useRef<Map<string, number>>(new Map());
  // Timer handles for pending transient-retry callbacks; cleared on cleanup.
  const transientRetryTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const [recoveryTick, setRecoveryTick] = useState(0);
  const recoveredArtifactMessagesRef = useRef<Set<string>>(new Set());
  const messagesRef = useRef<ChatMessage[]>([]);
  const startingQueuedChatSendIdRef = useRef<string | null>(null);
  const byokPermissionRetryRef = useRef<{
    conversationId: string;
    failedAssistant: ChatMessage;
  } | null>(null);
  const [queuedAutoStartTick, setQueuedAutoStartTick] = useState(0);
  // We auto-save the most recent artifact to the project folder. Track the
  // last name we persisted so re-renders during streaming don't spawn
  // duplicate writes.
  const savedArtifactRef = useRef<string | null>(null);
  // Track which conversation the current messages belong to, so we can
  // correctly gate new-conversation creation even during async loads.
  const messagesConversationIdRef = useRef<string | null>(null);
  const messagesAuthorityKeyRef = useRef<string | null>(null);
  const creatingConversationRef = useRef(false);
  // Last conversation id this view pushed into the URL. Lets the
  // route -> active-conversation sync tell a genuine external navigation
  // apart from the URL merely lagging a local conversation switch.
  const lastSyncedConversationIdRef = useRef<string | null>(null);
  // Live mirror of the currently-viewed project id. Used to bail out of
  // the conversation-created async refresh (#1361) if the user switches
  // projects while the refetch is in flight — the existing project-load
  // effects use the same kind of cancellation guard.
  const projectIdRef = useRef(project.id);
  useEffect(() => {
    projectIdRef.current = project.id;
  }, [project.id]);
  const projectRunAuthorityKeyRef = useRef(projectRunAuthorityKey);
  projectRunAuthorityKeyRef.current = projectRunAuthorityKey;
  // Live mirror of the full project prop, for async handlers whose useCallback
  // deps only track `project.id` (e.g. the project-events handler below):
  // comparing a re-fetched record against a stale closure copy would
  // mis-detect changes after a rename.
  const projectRef = useRef(project);
  useEffect(() => {
    projectRef.current = project;
  }, [project]);
  const projectRenameStatesRef = useRef<Map<string, {
    key: string;
    generation: number;
    confirmed: Project;
    pending: number;
    tail: Promise<void>;
  }>>(new Map());
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  useEffect(() => {
    setChatSeed(null);
    setAutoAuditRepairSeed(null);
    const restored = loadQueuedChatSends(project.id);
    queuedChatSendsRef.current = restored;
    setQueuedChatSends(restored);
  }, [project.id]);
  // Monotonic token bumped on every `conversation-created` refresh dispatch.
  // Two rapid events (e.g. concurrent routine runs against the same reused
  // project, #1502) can start overlapping `listConversations` calls; if the
  // later request resolves first with N+1 conversations and the earlier
  // request resolves afterwards with only N, an unconditional
  // `setConversations(list)` would drop the newest conversation. Each
  // dispatch captures the token at start; only the dispatch whose token
  // still equals `conversationsRefreshTokenRef.current` at await-return is
  // allowed to apply its result.
  const conversationsRefreshTokenRef = useRef(0);
  const [creatingConversation, setCreatingConversation] = useState(false);
  const currentConversationHasProgrammaticBrandExtractionRun = useMemo(
    () => messages.some((m) => isProgrammaticBrandExtractionStatusMessage(m, currentProject.metadata)),
    [messages, currentProject.metadata],
  );
  const currentConversationHasActiveRun = useMemo(
    () => messages.some((m) => m.role === 'assistant' && isActiveRunStatus(m.runStatus)),
    [messages],
  );
  const memoryExtractionRunActive = currentConversationHasActiveRun || streaming;
  useEffect(() => {
    onRunActivityChange?.(project.id, memoryExtractionRunActive);
  }, [memoryExtractionRunActive, onRunActivityChange, project.id]);
  useEffect(() => () => {
    onRunActivityChange?.(project.id, false);
  }, [onRunActivityChange, project.id]);
  const currentConversationHasRecoverableArtifact = useMemo(
    () => messages.some((message) => hasRecoverableArtifactMessage(message)),
    [messages],
  );
  const currentConversationLoading = restoringConversation || Boolean(
    activeConversationId
      && messagesConversationId !== activeConversationId
      && failedMessagesConversationId !== activeConversationId,
  );
  const currentConversationStreaming = streaming && streamingConversationId === activeConversationId;
  const currentConversationGitWorktreeInitializing = Boolean(
    projectGitWorktreeInitialization
      && projectGitWorktreeInitialization.projectId === project.id
      && projectGitWorktreeInitialization.conversationId === activeConversationId,
  );
  const gitRepositoryPreparing =
    currentConversationGitWorktreeInitializing
    || developerToolsStatusSnapshot.status?.capabilities?.checkoutPending === true;
  const fileSyncBadge: 'downloading' | 'uploading' | null = gitRepositoryPreparing
    ? 'downloading'
    : collabFileSyncBadge;
  const currentConversationControlStreaming =
    currentConversationStreaming || currentConversationHasProgrammaticBrandExtractionRun;
  const currentConversationBusy = currentConversationLoading
    || currentConversationStreaming
    || currentConversationHasActiveRun;
  const currentConversationAwaitingActiveRunAttach =
    currentConversationHasActiveRun
    && !currentConversationStreaming
    && !currentConversationHasProgrammaticBrandExtractionRun;
  const currentConversationSendDisabled = projectMutationReadOnly
    || byokOpenCodeDetecting
    || !projectRunHasBillableAmrPrincipal
    || currentConversationLoading
    || failedMessagesConversationId === activeConversationId
    || currentConversationAwaitingActiveRunAttach;
  const currentConversationActionDisabled = currentConversationBusy || currentConversationSendDisabled;
  const currentConversationQueueDisabled = projectMutationReadOnly
    || currentConversationLoading
    || failedMessagesConversationId === activeConversationId;

  const currentConversationQueuedItems = activeConversationId
    ? queuedChatSends
        .filter((item) => item.conversationId === activeConversationId && !item.meta?.linkedDirAccessRequestId)
        .map((item) => {
          const queuedItem = {
            id: item.id,
            prompt: item.prompt,
            attachments: item.attachments,
            commentAttachments: item.commentAttachments,
          };
          if (item.meta === undefined) return queuedItem;
          return { ...queuedItem, meta: item.meta };
        })
    : [];
  const newConversationDisabled = creatingConversation || projectMutationReadOnly;
  const activeCompletionNotificationRunsRef = useRef<Set<string>>(new Set());
  const completedNotificationRunsRef = useRef<Set<string>>(new Set());

  // Load conversations on project switch. If none exist (older projects
  // pre-conversations, or a freshly created one whose default seed got
  // dropped), create one on the fly.
  useEffect(() => {
    let cancelled = false;
    const revalidatingCurrentProject =
      conversationsLoadedKeyRef.current === conversationReadKey;
    const generation = conversationMaterializationGenerationController.begin();
    const requestWorkspaceContext = projectRunWorkspaceContextRef.current;
    conversationMaterializationRecoveryRef.current = null;
    setPendingEmptyConversationSeed(null);
    setConversationLoadError(null);
    setError(null);
    if (
      !revalidatingCurrentProject
      && !(
        initialTaskWorkspace?.conversationId
        && initialTaskWorkspace.authorityKey === projectRunAuthorityKey
        && initialTaskWorkspace.conversationId === activeConversationIdRef.current
      )
    ) {
      setConversations([]);
      setActiveConversationId(null);
      setMessagesConversationId(null);
      setFailedMessagesConversationId(null);
      setMessageLoadRetryNonce(0);
      setMessages([]);
      commitPreviewComments([]);
      setAttachedComments([]);
      setStreaming(false);
      streamingConversationIdRef.current = null;
      setStreamingConversationId(null);
      setArtifact(null);
      savedArtifactRef.current = null;
    }
    (async () => {
      try {
        const list = await listConversationsWithRetry(
          project.id,
          requestWorkspaceContext,
        );
        if (cancelled) return;
        conversationsLoadedKeyRef.current = conversationReadKey;
        if (list.length === 0) {
          // Conversation reads can settle before collaboration ownership. Keep
          // the empty result and let the effect below seed only after the
          // fail-closed viewer gate proves this caller may mutate. This avoids
          // both a member's POST -> 403 loop and reloading the whole transcript
          // when status later confirms an owner.
          setConversations([]);
          setActiveConversationId(null);
          setPendingEmptyConversationSeed({
            projectId: project.id,
            authorityKey: projectRunAuthorityKey,
          });
        } else {
          setPendingEmptyConversationSeed(null);
          setConversations(list);
          // Issue #1505: when the URL deep-links to a specific
          // conversation, prefer that one. Falls through to list[0]
          // when the routed id is null or no longer present (the
          // routine row may have been deleted between the route
          // landing and the conversation list loading).
          const routedMatch = routeConversationId
            ? list.find((c) => c.id === routeConversationId) ?? null
            : null;
          const retainedMatch = revalidatingCurrentProject
            ? list.find((c) => c.id === activeConversationIdRef.current) ?? null
            : null;
          setActiveConversationId(
            retainedMatch?.id ?? routedMatch?.id ?? list[0]!.id,
          );
        }
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : 'Could not load conversations for this project.';
        const materializationRecovery =
          err instanceof ProjectConversationsHttpError
          && err.status === 404
          && requestWorkspaceContext?.workspaceType === 'team'
            ? {
                projectId: project.id,
                authorityKey: projectRunAuthorityKey,
                generation,
                workspaceContext: requestWorkspaceContext,
                errorMessage: message,
              }
            : null;
        conversationMaterializationRecoveryRef.current = materializationRecovery;
        setPendingEmptyConversationSeed(null);
        const accessRevoked =
          err instanceof ProjectConversationsHttpError
          && (err.status === 401 || err.status === 403);
        if (!revalidatingCurrentProject || accessRevoked) {
          setConversations([]);
          setActiveConversationId(null);
        }
        setConversationLoadError(message);
        setError(message);
      }
    })();
    return () => {
      cancelled = true;
      conversationMaterializationGenerationController.invalidate(generation);
      if (
        conversationMaterializationRecoveryRef.current?.generation
        === generation
      ) {
        conversationMaterializationRecoveryRef.current = null;
      }
    };
  }, [
    commitPreviewComments,
    conversationMaterializationGenerationController,
    project.id,
    projectRunAuthorityKey,
  ]);

  const recoverMaterializedConversations = useCallback(async (
    signalProjectId: string,
    signalAuthorityKey: string,
  ) => {
    const recovery = conversationMaterializationRecoveryRef.current;
    if (!recovery) return;
    if (recovery.projectId !== signalProjectId) return;
    if (recovery.authorityKey !== signalAuthorityKey) return;
    if (!conversationMaterializationGenerationController.isCurrent(recovery.generation)) return;
    if (projectIdRef.current !== recovery.projectId) return;
    if (projectRunAuthorityKeyRef.current !== recovery.authorityKey) return;
    if (conversationMaterializationRecoveryInFlightRef.current === recovery) return;
    conversationMaterializationRecoveryInFlightRef.current = recovery;
    try {
      // Materialization completion is already our retry signal, so perform one
      // exact-scoped read here instead of extending the fixed initial retry
      // schedule. A still-early 404 leaves recovery armed for the next signal.
      const list = await listConversations(recovery.projectId, {
        throwOnError: true,
        workspaceContext: recovery.workspaceContext,
      });
      if (conversationMaterializationRecoveryRef.current !== recovery) return;
      if (!conversationMaterializationGenerationController.isCurrent(recovery.generation)) return;
      if (projectIdRef.current !== recovery.projectId) return;
      if (projectRunAuthorityKeyRef.current !== recovery.authorityKey) return;

      conversationMaterializationRecoveryRef.current = null;
      conversationsLoadedKeyRef.current = JSON.stringify([recovery.projectId, recovery.authorityKey]);
      setConversationLoadError(null);
      setError((current) => (
        current === recovery.errorMessage ? null : current
      ));
      if (list.length === 0) {
        setConversations([]);
        setActiveConversationId(null);
        setPendingEmptyConversationSeed({
          projectId: recovery.projectId,
          authorityKey: recovery.authorityKey,
        });
        return;
      }

      setPendingEmptyConversationSeed(null);
      setConversations(list);
      const routedMatch = routeConversationId
        ? list.find((candidate) => candidate.id === routeConversationId) ?? null
        : null;
      setActiveConversationId(routedMatch ? routedMatch.id : list[0]!.id);
    } catch (err) {
      if (conversationMaterializationRecoveryRef.current !== recovery) return;
      if (!conversationMaterializationGenerationController.isCurrent(recovery.generation)) return;
      if (projectIdRef.current !== recovery.projectId) return;
      if (projectRunAuthorityKeyRef.current !== recovery.authorityKey) return;
      if (
        err instanceof ProjectConversationsHttpError
        && err.status === 404
      ) {
        return;
      }
      // A completion signal exposed a settled non-404 failure. Stop treating
      // it as a materialization race and surface that exact response now; a
      // later project/authority load owns only any further retry.
      conversationMaterializationRecoveryRef.current = null;
      const message = err instanceof Error
        ? err.message
        : 'Could not load conversations for this project.';
      setConversationLoadError(message);
      setError((current) => reconcileConversationRecoveryGlobalError(
        current,
        recovery.errorMessage,
        message,
      ));
    } finally {
      if (conversationMaterializationRecoveryInFlightRef.current === recovery) {
        conversationMaterializationRecoveryInFlightRef.current = null;
      }
    }
  }, [
    conversationMaterializationGenerationController,
    routeConversationId,
  ]);

  const emptyConversationReadOnlySettled =
    pendingEmptyConversationSeed?.projectId === project.id
    && pendingEmptyConversationSeed.authorityKey === projectRunAuthorityKey
    && projectCollab.writerAuthority === 'denied';
  useEffect(() => {
    if (
      !pendingEmptyConversationSeed
      || pendingEmptyConversationSeed.projectId !== project.id
      || pendingEmptyConversationSeed.authorityKey !== projectRunAuthorityKey
      || !conversationWriterAuthorized
    ) {
      return;
    }
    let cancelled = false;
    const requestWorkspaceContext = projectRunWorkspaceContextRef.current;
    (async () => {
      try {
        const fresh = await createConversation(project.id, undefined, {
          workspaceContext: requestWorkspaceContext,
        });
        if (cancelled) return;
        if (!fresh) {
          throw new Error('Could not create a conversation for this project.');
        }
        setPendingEmptyConversationSeed(null);
        setConversations([fresh]);
        setActiveConversationId(fresh.id);
      } catch (err) {
        if (cancelled) return;
        const message =
          err instanceof Error
            ? err.message
            : 'Could not create a conversation for this project.';
        setPendingEmptyConversationSeed(null);
        setConversationLoadError(message);
        setError(message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    pendingEmptyConversationSeed,
    conversationWriterAuthorized,
    project.id,
    projectRunAuthorityKey,
  ]);

  // Issue #1505: when the URL changes the routed conversation id while
  // we are already inside the project (e.g. the user clicks "Open
  // project" on a different routine history row in the same project),
  // switch the active conversation without re-fetching the list.
  // Guards: only acts when the routed id is non-null AND present in
  // the already-loaded list, and only when it differs from the current
  // active id. Falls through to a no-op for stale / missing routes so
  // the default picker above keeps its result.
  useEffect(() => {
    if (!routeConversationId) {
      lastSeenRouteConversationIdRef.current = null;
      return;
    }
    if (conversations.length === 0) return;
    if (routeConversationId === activeConversationId) return;
    // When the route still points at the conversation this view last
    // pushed to the URL, the mismatch means a local switch (new
    // conversation, history pick) moved activeConversationId ahead and
    // the URL sync below has not caught up yet. Following the stale
    // route here would fight that sync and remount ChatPane in a loop,
    // so only react to a genuinely external navigation.
    if (routeConversationId === lastSyncedConversationIdRef.current) return;
    if (lastSeenRouteConversationIdRef.current === routeConversationId) return;
    const match = conversations.find((c) => c.id === routeConversationId);
    if (!match) return;
    lastSeenRouteConversationIdRef.current = routeConversationId;
    setActiveConversationId(routeConversationId);
  }, [routeConversationId, conversations, activeConversationId]);

  // A denied writer decision is latched for this visit, independently of
  // the user's saved tab layout.
  useEffect(() => {
    setReadOnlyFocusProjectId(null);
  }, [project.id]);

  useEffect(() => {
    if (projectCollab.writerAuthority !== 'denied') return;
    setReadOnlyFocusProjectId(project.id);
  }, [project.id, projectCollab.writerAuthority]);

  useEffect(() => {
    if (
      !shouldDefaultCollapseChatForSharedNonOwner({
        enabled: projectCollab.enabled,
        isSharedNonOwner: projectCollab.isSharedNonOwner,
      })
    ) {
      return;
    }
    setLayoutState(current => current.layout.fullView === undefined
      ? { ...current, layout: { ...current.layout, fullView: true } }
      : current);
  }, [project.id, projectCollab.enabled, projectCollab.isSharedNonOwner]);

  // Load messages whenever the active conversation changes. This happens
  // on project mount (after conversations load) and on user-triggered
  // conversation switches.
  useEffect(() => {
    if (!activeConversationId) {
      setMessages([]);
      setMessagesInitialized(false);
      commitPreviewComments([]);
      setAttachedComments([]);
      setMessagesConversationId(null);
      setFailedMessagesConversationId(null);
      messagesConversationIdRef.current = null;
      messagesAuthorityKeyRef.current = null;
      setStreaming(false);
      streamingConversationIdRef.current = null;
      setStreamingConversationId(null);
      return;
    }
    const reloadingCurrentConversation =
      messagesConversationIdRef.current === activeConversationId
      && projectResourceAuthorityRef.current !== 'denied';
    const liveReloadMessageIds = new Set<string>();
    if (
      messagesConversationIdRef.current === activeConversationId
      && streamingConversationIdRef.current === activeConversationId
      && abortRef.current !== null
      && cancelRef.current !== null
      && projectResourceAuthorityRef.current !== 'denied'
    ) {
      const currentMessages = messagesRef.current;
      let assistantIndex = -1;
      for (let index = currentMessages.length - 1; index >= 0; index -= 1) {
        const message = currentMessages[index];
        if (message?.role === 'assistant' && isActiveRunStatus(message.runStatus)) {
          liveReloadMessageIds.add(message.id);
          assistantIndex = index;
          break;
        }
      }
      for (let index = assistantIndex - 1; index >= 0; index -= 1) {
        const message = currentMessages[index];
        if (message?.role !== 'user') continue;
        liveReloadMessageIds.add(message.id);
        break;
      }
    }
    const preservingLiveConversation = liveReloadMessageIds.size > 0;
    // Only a genuine conversation load should re-enter the loading state. An
    // already-loaded conversation can be revalidated under a fresh permission/
    // lifecycle witness without hiding its transcript or flashing the Loading
    // skeleton. A real caller-identity change remounts ProjectView at App's
    // projectViewMountKey boundary, so keeping this mounted conversation visible
    // does not cross workspace/member identities.
    if (!reloadingCurrentConversation) setMessagesInitialized(false);
    let cancelled = false;
    const requestWorkspaceContext = projectRunWorkspaceContextRef.current;
    setFailedMessagesConversationId(null);
    if (!reloadingCurrentConversation && !preservingLiveConversation) {
      setMessagesConversationId(null);
      setStreaming(false);
      streamingConversationIdRef.current = null;
      setStreamingConversationId(null);
    }
    if (!reloadingCurrentConversation) {
      setMessages((current) =>
        preservingLiveConversation
          ? current.filter((message) => liveReloadMessageIds.has(message.id))
          : [],
      );
      commitPreviewComments([]);
      setAttachedComments([]);
      setArtifact(null);
      savedArtifactRef.current = null;
    }
    const commentsGeneration = previewCommentsGenerationRef.current;
    if (!reloadingCurrentConversation && !preservingLiveConversation) {
      messagesConversationIdRef.current = null;
      messagesAuthorityKeyRef.current = null;
    }
    (async () => {
      try {
        // Comments are an auxiliary overlay. A slow collaboration read must
        // not keep the persisted transcript (and every recovery action it
        // contains) behind ChatPane's Loading gate. Keep both reads under this
        // effect's project/conversation/authority lifetime, but settle them
        // independently.
        void fetchPreviewComments(
          project.id,
          activeConversationId,
          requestWorkspaceContext,
        ).then((comments) => {
          if (cancelled || previewCommentsGenerationRef.current !== commentsGeneration) return;
          setPreviewComments(comments);
        }).catch(() => {
          if (cancelled || previewCommentsGenerationRef.current !== commentsGeneration) return;
          if (!reloadingCurrentConversation) setPreviewComments([]);
        });
        const list = await listMessages(
          project.id,
          activeConversationId,
          requestWorkspaceContext,
        );
        if (cancelled) return;
        setMessages((current) =>
          preservingLiveConversation
            ? mergeServerMessagesIntoConversation(
                current.filter((message) => liveReloadMessageIds.has(message.id)),
                list,
              )
            : normalizeConversationMessageOrder(list),
        );
        setMessagesInitialized(true);
        setAttachedComments([]);
        setArtifact(null);
        setError(null);
        savedArtifactRef.current = null;
        messagesConversationIdRef.current = activeConversationId;
        messagesAuthorityKeyRef.current = projectRunAuthorityKey;
        setMessagesConversationId(activeConversationId);
        setFailedMessagesConversationId(null);
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : 'Could not load messages for this conversation.';
        const authoritativeReadDenied =
          err instanceof ProjectMessageListError
          && (err.status === 401 || err.status === 403 || err.status === 404);
        const mustRetireVisibleTranscript =
          !reloadingCurrentConversation || authoritativeReadDenied;

        if (mustRetireVisibleTranscript) {
          setMessages((current) =>
            preservingLiveConversation && !authoritativeReadDenied
              ? current.filter((item) => liveReloadMessageIds.has(item.id))
              : [],
          );
          commitPreviewComments([]);
          setAttachedComments([]);
          setArtifact(null);
          savedArtifactRef.current = null;
        }
        setError(message);
        if (mustRetireVisibleTranscript && !preservingLiveConversation) {
          messagesConversationIdRef.current = null;
          messagesAuthorityKeyRef.current = null;
          setMessagesConversationId(null);
        } else if (authoritativeReadDenied) {
          messagesConversationIdRef.current = null;
          messagesAuthorityKeyRef.current = null;
          setMessagesConversationId(null);
        }
        setFailedMessagesConversationId(activeConversationId);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    project.id,
    activeConversationId,
    commitPreviewComments,
    messageLoadRetryNonce,
    projectRunAuthorityKey,
  ]);

  useEffect(() => {
    if (!projectIsProgrammaticBrandExtraction) return undefined;
    if (!activeConversationId || !messagesInitialized || messages.length > 0) return undefined;
    if (streaming || currentConversationStreaming) return undefined;
    const key = `${project.id}:${activeConversationId}`;
    const retries = brandEmptyTranscriptRetriesRef.current.get(key) ?? 0;
    const delay = BRAND_EMPTY_TRANSCRIPT_RETRY_DELAYS_MS[retries];
    if (delay === undefined) return undefined;
    brandEmptyTranscriptRetriesRef.current.set(key, retries + 1);
    const timer = window.setTimeout(() => {
      void projectDetail.refresh();
      setMessageLoadRetryNonce((nonce) => nonce + 1);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [
    activeConversationId,
    currentConversationStreaming,
    messages.length,
    messagesInitialized,
    project.id,
    projectDetail.refresh,
    projectIsProgrammaticBrandExtraction,
    streaming,
  ]);

  useEffect(() => {
    return () => {
      sendTextBufferRef.current?.cancel();
      sendTextBufferRef.current = null;
      // Unmounts / conversation switches should only detach local stream
      // consumers. Aborting the daemon cancel controllers here turns routine
      // cleanup into an explicit POST /api/runs/:id/cancel, which can mark a
      // live run canceled even when the user never clicked Stop.
      abortRef.current?.abort();
      abortRef.current = null;
      cancelRef.current = null;
      for (const textBuffer of reattachTextBuffersRef.current) textBuffer.cancel();
      reattachTextBuffersRef.current.clear();
      for (const controller of reattachControllersRef.current.values()) {
        if (abortRef.current === controller) abortRef.current = null;
        controller.abort();
      }
      for (const controller of reattachCancelControllersRef.current.values()) {
        // Route changes should only detach the browser-side SSE listener.
        // Aborting this signal maps to POST /cancel, so leave the daemon run alive.
        if (cancelRef.current === controller) cancelRef.current = null;
      }
      reattachControllersRef.current.clear();
      reattachCancelControllersRef.current.clear();
    };
  }, [project.id, activeConversationId]);

  const cancelSendTextBuffer = useCallback((flushPending = false) => {
    if (flushPending) sendTextBufferRef.current?.flush();
    sendTextBufferRef.current?.cancel();
    sendTextBufferRef.current = null;
  }, []);

  const cancelReattachTextBuffers = useCallback((flushPending = false) => {
    for (const textBuffer of reattachTextBuffersRef.current) {
      if (flushPending) textBuffer.flush();
      textBuffer.cancel();
    }
    reattachTextBuffersRef.current.clear();
  }, []);

  const notifyCompletedRun = useCallback((last: ChatMessage) => {
    // Round 7 (mrcfps @ useDesignMdState.ts:131): a chat turn just
    // settled — conversation updatedAt almost certainly moved, so
    // recompute DESIGN.md staleness even when the turn produced no
    // file mutations or live artifacts.
    setDesignMdRefreshKey((n) => n + 1);

    const status =
      last.resultDeliveryState === 'no_result' ||
      last.resultDeliveryState === 'delivery_failed'
        ? 'failed'
        : last.runStatus;
    if (status !== 'succeeded' && status !== 'failed') return;

    dispatchWorkspaceProjectCompleted({ projectId: project.id, status, completedAt: last.endedAt });

    // A Git selection is activated during the run, but the project detail
    // snapshot was fetched before activation. Refresh it once the run settles
    // so the composer can expose the managed linked-branch actions.
    if (!isActiveProjectGitWorktreeState(
      currentProject.metadata?.defaultGitBranch?.worktreeState,
    )) {
      void projectDetail.refresh().catch(() => {});
    }

    const cfg = config.notifications ?? DEFAULT_NOTIFICATIONS;
    if (cfg.soundEnabled) {
      playSound(status === 'succeeded' ? cfg.successSoundId : cfg.failureSoundId);
    }

    if (cfg.desktopEnabled) {
      // System notifications are useful only when the task is not already in
      // front of the user. Sounds remain independent feedback for both states.
      const isHidden = typeof document !== 'undefined' && document.hidden;
      const isFocused = typeof document === 'undefined' ? true : document.hasFocus();
      if (isHidden || !isFocused) {
        const title = status === 'succeeded'
          ? t('notify.successTitle')
          : t('notify.failureTitle');
        const fallbackBody = status === 'succeeded'
          ? t('notify.successBody')
          : t('notify.failureBody');
        const trimmed = (last.content ?? '').trim();
        const body = trimmed ? trimmed.slice(0, 80) : fallbackBody;
        void showCompletionNotification({
          status,
          title,
          body,
          onClick: () => {
            if (typeof window !== 'undefined') window.focus();
          },
        });
      }
    }
  }, [
    config.notifications,
    currentProject.metadata?.defaultGitBranch?.worktreeState,
    project.id,
    projectDetail.refresh,
    t,
  ]);

  // Fire completion feedback from assistant run-status transitions rather than
  // from the local SSE listener state. A run can finish while its conversation
  // is detached; when the user returns, the terminal status should still produce
  // the one completion notification for runs this view previously saw active.
  useEffect(() => {
    const completedMessages: ChatMessage[] = [];
    for (const message of messages) {
      if (message.role !== 'assistant') continue;
      const keys = message.runId ? [message.runId, message.id] : [message.id];
      if (isActiveRunStatus(message.runStatus)) {
        for (const key of keys) activeCompletionNotificationRunsRef.current.add(key);
        continue;
      }
      if (message.runStatus !== 'succeeded' && message.runStatus !== 'failed') continue;
      if (message.runStatus === 'succeeded' && designDeliveryVerificationPending(message)) continue;
      if (!keys.some((key) => activeCompletionNotificationRunsRef.current.has(key))) continue;
      if (keys.some((key) => completedNotificationRunsRef.current.has(key))) continue;
      for (const key of keys) completedNotificationRunsRef.current.add(key);
      completedMessages.push(message);
    }

    for (const message of completedMessages) notifyCompletedRun(message);
  }, [messages, notifyCompletedRun]);

  // The current transcript can know about a run before the list does, or
  // settle sooner when the user returns before the next list refresh.
  const activeReply = useMemo(() => {
    if (!activeConversationId || messagesConversationId !== activeConversationId) return undefined;
    return [...messages].reverse().find(
      (message) => message.role === 'assistant' && message.runStatus,
    );
  }, [activeConversationId, messages, messagesConversationId]);
  useEffect(() => {
    if (!activeConversationId || !activeReply?.runStatus) return;
    const { runStatus, endedAt } = activeReply;
    const messageStartedAt = activeReply.startedAt ?? activeReply.createdAt;
    setConversations((current) => {
      const conversation = current.find((item) => item.id === activeConversationId);
      if (!conversation) return current;
      const previous = conversation.latestRun;
      const startedAt = messageStartedAt ?? previous?.startedAt ?? conversation.updatedAt;
      if ((runStatus === previous?.status && startedAt <= (previous?.startedAt ?? startedAt))
        || (endedAt ?? startedAt) < (previous?.startedAt ?? 0)
        || (isActiveRunStatus(runStatus) && isTerminalRunStatus(previous?.status)
          && startedAt <= (previous?.endedAt ?? previous?.startedAt ?? conversation.updatedAt))) {
        return current;
      }
      return current.map((item) => item === conversation ? {
        ...item,
        updatedAt: Math.max(item.updatedAt, endedAt ?? startedAt),
        latestRun: {
          status: runStatus,
          startedAt,
          endedAt,
          durationMs: endedAt !== undefined && messageStartedAt !== undefined
            ? Math.max(0, endedAt - messageStartedAt)
            : undefined,
        },
      } : item);
    });
  }, [activeConversationId, activeReply]);

  const activeReplyRunId = isActiveRunStatus(activeReply?.runStatus) ? activeReply?.runId : undefined;
  useEffect(() => {
    if (!daemonLive || conversationsLoadedKeyRef.current !== conversationReadKey) return;
    taskReplyReminders.observe(
      conversationReadKey, project.id, projectRunWorkspaceContext,
      activeConversationId, conversations, activeReplyRunId,
    );
  }, [
    activeConversationId, activeReplyRunId, conversationReadKey, conversations,
    daemonLive, project.id, projectRunWorkspaceContext, taskReplyReminders,
  ]);
  useEffect(() => () => {
    if (sharedTaskReplyReminders) sharedTaskReplyReminders.leave(conversationReadKey);
    else localTaskReplyReminders.clear();
  }, [conversationReadKey, localTaskReplyReminders, sharedTaskReplyReminders]);

  // Hydrate the open-tabs state once per project. After this initial
  // load, every mutation flows through saveTabsState() which keeps DB +
  // local state coherent.
  useEffect(() => {
    let cancelled = false;
    const requestWorkspaceContext = projectRunWorkspaceContextRef.current;
    tabsEditedDuringHydrationRef.current = null;
    tabsHydratingRef.current = true;
    if (!initialTaskWorkspace || initialTaskWorkspace.key !== taskWorkspaceCacheKey) {
      tabsLoadedRef.current = false;
      tabsHydratedFromSavedStateRef.current = false;
      hasAppliedInitialPrimaryOpenRef.current = false;
      setOpenTabsState({ tabs: [], active: null });
    }
    (async () => {
      const loadedState = await loadTabs(project.id, requestWorkspaceContext, {
        reconcileNewerCacheToDaemon: projectTabsCanPersistToDaemonRef.current,
      });
      if (cancelled) return;
      const state = reconcileDevelopmentPreviewCleanup(
        loadedState,
        developmentPreviewCleanupAtRef.current,
      );
      const pendingEdits = tabsEditedDuringHydrationRef.current;
      const routeActive = routeFileNameRef.current;
      let nextState = routeActive
        ? {
            ...state,
            tabs: state.tabs.includes(routeActive)
              ? state.tabs
              : [...state.tabs, routeActive],
            active: routeActive,
          }
        : state;
      if (pendingEdits) {
        // Files can be opened before the tabs read finishes. Restore the other
        // saved tabs around the live selection so the active viewer stays mounted.
        const { state: edited, closedIds } = pendingEdits;
        const editedTabs = new Set(edited.tabs);
        let editedIndex = 0;
        const restoredTabs = [...new Set(state.tabs)]
          .filter(tab => !closedIds.has(tab))
          .map(tab => editedTabs.has(tab) ? edited.tabs[editedIndex++]! : tab);
        const browserTabs = new Map(
          (state.browserTabs ?? [])
            .filter(tab => !closedIds.has(tab.id))
            .map(tab => [tab.id, tab]),
        );
        for (const tab of edited.browserTabs ?? []) browserTabs.set(tab.id, tab);
        nextState = {
          ...state,
          active: edited.active,
          tabs: [...restoredTabs, ...edited.tabs.slice(editedIndex)],
          ...(state.browserTabs || browserTabs.size > 0
            ? { browserTabs: [...browserTabs.values()] }
            : {}),
        };
      }
      const routeChangesSavedState = Boolean(
        routeActive
        && (
          state.active !== routeActive
          || !state.tabs.includes(routeActive)
        ),
      );
      nextState = reconcileDevelopmentPreviewCleanup(
        nextState,
        developmentPreviewCleanupAtRef.current,
      );
      if (pendingEdits || routeChangesSavedState) {
        nextState = cacheTabsLocally(
          project.id,
          nextState,
          requestWorkspaceContext,
        );
        if (projectTabsCanPersistToDaemonRef.current) {
          void persistTabsToDaemonNow(
            project.id,
            nextState,
            requestWorkspaceContext,
          );
        }
      }
      tabsHydratedFromSavedStateRef.current = pendingEdits !== null || state.hasSavedState === true;
      tabsEditedDuringHydrationRef.current = null;
      tabsHydratingRef.current = false;
      setOpenTabsState(nextState);
      tabsLoadedRef.current = true;
      setTabsHydratedAuthorityKey(projectRunAuthorityKey);
    })();
    return () => {
      cancelled = true;
    };
  }, [project.id, projectRunAuthorityKey, initialTaskWorkspace, taskWorkspaceCacheKey]);

  // Debounce the canonical (daemon + SQLite) tab-state write. The embedded
  // browser fans out url/title/favicon updates in bursts on a single page load
  // (did-navigate, did-navigate-in-page, page-title-updated, favicon), and each
  // used to be a localStorage write + HTTP PUT + SQLite UPDATE + re-render.
  // We keep React state and the local cache IMMEDIATE (so the UI and a reload
  // are never stale) and coalesce only the daemon PUT.
  const tabsDaemonSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDaemonTabsRef = useRef<{
    projectId: string;
    state: OpenTabsState;
    workspaceContext: WorkspaceCollabContext | null;
  } | null>(null);
  const flushTabsDaemonSave = useCallback(() => {
    if (tabsDaemonSaveTimerRef.current != null) {
      clearTimeout(tabsDaemonSaveTimerRef.current);
      tabsDaemonSaveTimerRef.current = null;
    }
    const pending = pendingDaemonTabsRef.current;
    pendingDaemonTabsRef.current = null;
    if (pending) {
      void persistTabsToDaemonNow(
        pending.projectId,
        pending.state,
        pending.workspaceContext,
      );
    }
  }, []);

  useEffect(() => subscribeDevelopmentPreviewCleanup(project.id, (cleanupAt) => {
    developmentPreviewCleanupAtRef.current = Math.max(
      developmentPreviewCleanupAtRef.current,
      cleanupAt,
    );
    if (tabsDaemonSaveTimerRef.current != null) {
      clearTimeout(tabsDaemonSaveTimerRef.current);
      tabsDaemonSaveTimerRef.current = null;
    }
    pendingDaemonTabsRef.current = null;
    tabsEditedDuringHydrationRef.current = null;
    const next = reconcileDevelopmentPreviewCleanup(
      openTabsStateRef.current,
      developmentPreviewCleanupAtRef.current,
    );
    openTabsStateRef.current = next;
    setOpenTabsState(next);
    for (const [key, cached] of recentTaskWorkspaces) {
      try {
        const parsedKey = JSON.parse(key) as unknown;
        if (!Array.isArray(parsedKey) || parsedKey[1] !== project.id) continue;
        recentTaskWorkspaces.set(key, {
          ...cached,
          tabs: reconcileDevelopmentPreviewCleanup(
            cached.tabs,
            developmentPreviewCleanupAtRef.current,
          ),
        });
      } catch {
        // Ignore a malformed cache key; it cannot be matched to this project.
      }
    }
  }), [project.id]);

  const persistTabsState = useCallback(
    (next: OpenTabsState) => {
      const previous = openTabsStateRef.current;
      const previousHadPreview = hasDevelopmentPreviewTab(previous);
      const nextHasPreview = hasDevelopmentPreviewTab(next);
      let enriched: OpenTabsState = next;
      if (nextHasPreview) {
        const inheritedOpenedAt = previousHadPreview
          ? previous.developmentPreviewOpenedAt
          : undefined;
        enriched = {
          ...next,
          developmentPreviewOpenedAt: next.developmentPreviewOpenedAt
            ?? (
              inheritedOpenedAt
              && inheritedOpenedAt > developmentPreviewCleanupAtRef.current
                ? inheritedOpenedAt
                : Math.max(Date.now(), developmentPreviewCleanupAtRef.current + 1)
            ),
        };
      } else if (previousHadPreview) {
        developmentPreviewCleanupAtRef.current = Math.max(
          developmentPreviewCleanupAtRef.current,
          Date.now(),
        );
        enriched = {
          ...next,
          developmentPreviewCleanupAt: developmentPreviewCleanupAtRef.current,
        };
      }
      if (developmentPreviewCleanupAtRef.current > 0) {
        enriched = reconcileDevelopmentPreviewCleanup(
          enriched,
          developmentPreviewCleanupAtRef.current,
        );
      }
      openTabsStateRef.current = enriched;
      setOpenTabsState(enriched);
      if (tabsHydratingRef.current) {
        const previous = tabsEditedDuringHydrationRef.current;
        const closedIds = previous?.closedIds ?? new Set<string>();
        if (previous) {
          const nextIds = new Set([...enriched.tabs, ...(enriched.browserTabs ?? []).map(tab => tab.id)]);
          const previousIds = [...previous.state.tabs, ...(previous.state.browserTabs ?? []).map(tab => tab.id)];
          for (const id of previousIds) {
            if (!nextIds.has(id)) closedIds.add(id);
          }
        }
        tabsEditedDuringHydrationRef.current = { state: enriched, closedIds };
      }
      if (!tabsLoadedRef.current) return;
      // Immediate, cheap, synchronous — keeps the cache canonical for reload.
      const stamped = cacheTabsLocally(
        project.id,
        enriched,
        projectRunWorkspaceContext,
      );
      if (!projectTabsCanPersistToDaemon) {
        if (tabsDaemonSaveTimerRef.current != null) {
          clearTimeout(tabsDaemonSaveTimerRef.current);
          tabsDaemonSaveTimerRef.current = null;
        }
        pendingDaemonTabsRef.current = null;
        return;
      }
      pendingDaemonTabsRef.current = {
        projectId: project.id,
        state: stamped,
        workspaceContext: projectRunWorkspaceContext,
      };
      if (tabsDaemonSaveTimerRef.current != null) {
        clearTimeout(tabsDaemonSaveTimerRef.current);
      }
      tabsDaemonSaveTimerRef.current = setTimeout(() => {
        tabsDaemonSaveTimerRef.current = null;
        const pending = pendingDaemonTabsRef.current;
        pendingDaemonTabsRef.current = null;
        if (pending) {
          void persistTabsToDaemonNow(
            pending.projectId,
            pending.state,
            pending.workspaceContext,
          );
        }
      }, TAB_PERSIST_DEBOUNCE_MS);
    },
    [
      project.id,
      projectRunWorkspaceContext,
      projectTabsCanPersistToDaemon,
    ],
  );

  // Revocation can arrive without another tab interaction. Discard a queued
  // write immediately instead of letting its old authority fire after the
  // project has become read-only.
  useEffect(() => {
    if (projectTabsCanPersistToDaemon) return;
    if (tabsDaemonSaveTimerRef.current != null) {
      clearTimeout(tabsDaemonSaveTimerRef.current);
      tabsDaemonSaveTimerRef.current = null;
    }
    pendingDaemonTabsRef.current = null;
  }, [projectTabsCanPersistToDaemon]);

  // Flush any pending tab write when the project changes or the view unmounts,
  // so a fast project switch / close doesn't leave the daemon a debounce behind.
  useEffect(
    () => flushTabsDaemonSave,
    [flushTabsDaemonSave, project.id],
  );

  const handleActiveWorkspaceContextChange = useCallback((next: WorkspaceContextItem | null) => {
    setActiveWorkspaceContext((current) =>
      workspaceContextItemEqual(current, next) ? current : next,
    );
  }, []);

  const handleWorkspaceContextsChange = useCallback((next: WorkspaceContextItem[]) => {
    // This runs in a post-commit effect inside FileWorkspace: on any tab
    // mutation the workspace-context set changes and this setState schedules a
    // SECOND full render of the entire ProjectView -> FileWorkspace ->
    // FileViewer tree, on top of the tab-state render that triggered it. The
    // result only feeds the composer's @-mention context picker, which never
    // needs to update in the same frame the user closes a tab. Marking it as a
    // transition lets the urgent tab-close render commit first (tab disappears
    // immediately) and defers this heavy second pass so it no longer stalls the
    // interaction.
    startTransition(() => {
      setWorkspaceContexts((current) =>
        workspaceContextItemsEqual(current, next) ? current : next,
      );
    });
  }, []);

  const refreshProjectFiles = useCallback(async (
    options?: { fresh?: boolean; reconcilePreview?: boolean },
    onAcceptedGeneration?: (generation: number) => void,
  ): Promise<ProjectFile[]> => {
    const requestSeq = ++projectFilesRequestSeqRef.current;
    const requestedRefreshKey = filesRefreshRequestKeyRef.current;
    let next: ProjectFile[];
    try {
      next = await fetchProjectFiles(project.id, {
        workspaceContext: projectRunWorkspaceContextRef.current,
        requireAuthoritative: true,
        ...(options?.fresh ? { fresh: true } : {}),
      });
    } catch {
      // A transport/HTTP failure is not an authoritative empty directory.
      // Keep the last accepted snapshot and generation, while preserving the
      // refresh helper's historical resolved-list contract for its callers.
      return projectFilesRef.current;
    } finally {
      if (requestSeq === projectFilesRequestSeqRef.current) {
        setFilesReadAuthorityKey(projectRunAuthorityKey);
      }
    }
    if (requestSeq === projectFilesRequestSeqRef.current) {
      const acceptedGeneration = projectFilesGenerationRef.current + 1;
      projectFilesGenerationRef.current = acceptedGeneration;
      let refreshKey = requestedRefreshKey;
      if (
        (options?.reconcilePreview || initialTaskWorkspace?.authorityKey === projectRunAuthorityKey)
        && requestedRefreshKey === committedFilesRefreshKeyRef.current
        && requestedRefreshKey === filesRefreshRequestKeyRef.current
      ) {
        const previous = new Map(projectFilesRef.current.map(file => [file.name, file]));
        if (next.length !== previous.size || next.some(file => {
          const saved = previous.get(file.name);
          return !saved || saved.mtime !== file.mtime || saved.size !== file.size;
        })) {
          refreshKey += 1;
          filesRefreshRequestKeyRef.current = refreshKey;
        }
      }
      projectFilesRef.current = next;
      // Commit the list and both observation witnesses atomically. A refresh
      // request must never publish a new key or generation alongside an older
      // file snapshot.
      setProjectFilesSnapshot({
        files: next,
        refreshKey,
        generation: acceptedGeneration,
        authorityKey: projectRunAuthorityKey,
      });
      onAcceptedGeneration?.(acceptedGeneration);
    }
    return next;
  }, [project.id, projectRunAuthorityKey, initialTaskWorkspace]);

  useEffect(() => {
    projectFilesRef.current = projectFiles;
  }, [projectFiles]);

  // Cache HTML file contents so the auto-open module check (issue #2744) does
  // not re-fetch unchanged entries on every Write. Keyed by file name with the
  // mtime stored alongside, so a rewrite REPLACES the file's single entry
  // rather than accreting a new key. Bounded by the project's HTML file count.
  const htmlContentCacheRef = useRef<Map<string, { mtime: number; text: string | null }>>(
    new Map(),
  );
  const readProjectHtml = useCallback(
    async (name: string): Promise<string | null> => {
      const file = projectFilesRef.current.find((entry) => entry.name === name);
      const mtime = file?.mtime ?? 0;
      const cached = htmlContentCacheRef.current.get(name);
      if (cached && cached.mtime === mtime) return cached.text;
      try {
        const text = await fetchProjectFileText(project.id, name, {
          workspaceContext: projectRunWorkspaceContextRef.current,
        });
        htmlContentCacheRef.current.set(name, { mtime, text });
        return text;
      } catch {
        htmlContentCacheRef.current.set(name, { mtime, text: null });
        return null;
      }
    },
    [project.id, projectRunAuthorityKey],
  );

  const refreshLiveArtifacts = useCallback(async (): Promise<LiveArtifactSummary[]> => {
    const next = await fetchLiveArtifacts(project.id, {
      workspaceContext: projectRunWorkspaceContextRef.current,
    });
    setLiveArtifacts(next);
    return next;
  }, [project.id, projectRunAuthorityKey]);

  const refreshWorkspaceItems = useCallback(async (
    options?: { freshProjectFiles?: boolean },
    onAcceptedFilesGeneration?: (generation: number) => void,
  ): Promise<ProjectFile[]> => {
    const [nextFiles] = await Promise.all([
      refreshProjectFiles({ fresh: options?.freshProjectFiles }, onAcceptedFilesGeneration),
      refreshLiveArtifacts(),
    ]);
    return nextFiles;
  }, [refreshLiveArtifacts, refreshProjectFiles]);

  const refreshFileWorkspace = useCallback(async (
    options?: { fresh?: boolean },
  ): Promise<FileRefreshResult> => {
    let acceptedGeneration: number | null = null;
    await refreshWorkspaceItems(
      { freshProjectFiles: options?.fresh },
      (generation) => { acceptedGeneration = generation; },
    );
    return { acceptedGeneration };
  }, [refreshWorkspaceItems]);

  const previousMaterializationDownloadRef = useRef<{
    projectId: string;
    authorityKey: string;
    pending: boolean;
  } | null>(null);
  useEffect(() => {
    const previous = previousMaterializationDownloadRef.current;
    const sameAuthority = previous?.projectId === project.id
      && previous.authorityKey === projectRunAuthorityKey;
    previousMaterializationDownloadRef.current = {
      projectId: project.id,
      authorityKey: projectRunAuthorityKey,
      pending: projectCollab.downloadPending,
    };
    if (
      !sameAuthority
      || !previous.pending
      || projectCollab.downloadPending
    ) {
      return;
    }

    // The first file read for a newly opened Team mirror can legitimately
    // observe the empty placeholder directory. Materialization replaces that
    // directory without producing a chokidar event for a stream that was not
    // connected yet, so settling the download is itself an authoritative file
    // invalidation. Fence the placeholder snapshot and fetch the exact scoped
    // directory now; otherwise the first view stays empty until it is reopened.
    invalidateProjectFilesCache(
      project.id,
      projectRunWorkspaceContextRef.current,
    );
    void refreshWorkspaceItems({ freshProjectFiles: true }).catch(() => {
      // Preserve the last accepted snapshot on a transient transport failure.
      // The project event stream and ordinary refresh paths remain retries.
    });
    void recoverMaterializedConversations(project.id, projectRunAuthorityKey);
  }, [
    project.id,
    projectRunAuthorityKey,
    projectCollab.downloadPending,
    recoverMaterializedConversations,
    refreshWorkspaceItems,
  ]);

  useEffect(() => {
    if (!currentBrandExtractionId) {
      terminalBrandPreviewRefreshRef.current = null;
      return;
    }
    if (!brandExtractionAllowsEditing(effectiveBrandExtractionStatus)) {
      terminalBrandPreviewRefreshRef.current = null;
      return;
    }
    const refreshKey = `${currentBrandExtractionId}:${effectiveBrandExtractionStatus}`;
    if (terminalBrandPreviewRefreshRef.current === refreshKey) return;
    terminalBrandPreviewRefreshRef.current = refreshKey;
    void refreshWorkspaceItems().catch(() => {});
    bumpFilesRefresh();
  }, [
    currentBrandExtractionId,
    effectiveBrandExtractionStatus,
    refreshWorkspaceItems,
  ]);

  useEffect(() => {
    if (!tabsLoadedRef.current) return;
    if (hasAppliedInitialPrimaryOpenRef.current) return;
    if (routeFileName) return;
    if (openTabsState.active || openTabsState.tabs.length > 0) {
      hasAppliedInitialPrimaryOpenRef.current = true;
      return;
    }
    if (tabsHydratedFromSavedStateRef.current) {
      hasAppliedInitialPrimaryOpenRef.current = true;
      return;
    }
    const primaryFile = selectPrimaryProjectFile(projectFiles);
    if (!primaryFile) return;
    hasAppliedInitialPrimaryOpenRef.current = true;
    persistTabsState({ tabs: [primaryFile.name], active: primaryFile.name });
  }, [openTabsState.active, openTabsState.tabs.length, persistTabsState, projectFiles, routeFileName]);

  const requestOpenDevelopmentPreview = useCallback((url: string) => {
    expandDesignFiles();
    setBrowserOpenRequest({ tabId: DEVELOPMENT_PREVIEW_TAB_ID, url, nonce: Date.now() });
  }, [expandDesignFiles]);
  // Fallback for a linked branch whose preview service does not hot-reload:
  // an open preview tab is reloaded in place and foregrounded, a closed one
  // is opened, so the latest source is on screen without a click.
  const requestRefreshDevelopmentPreview = useCallback((url: string) => {
    expandDesignFiles();
    setBrowserOpenRequest({
      tabId: DEVELOPMENT_PREVIEW_TAB_ID,
      url,
      nonce: Date.now(),
      refreshIfOpen: true,
    });
  }, [expandDesignFiles]);
  const captureDevelopmentPreviewCover = useCallback(() => {
    const conversationId = activeConversationIdRef.current;
    if (!conversationId) return;
    void requestDeveloperTools(
      project.id,
      conversationId,
      projectRunWorkspaceContext,
      { action: 'capture-cover' },
    ).catch(error => {
      console.warn('[preview] failed to refresh cover', error);
    });
  }, [project.id, projectRunWorkspaceContext]);
  // A start or restart brings a new service instance, so the stored cover is
  // stale. The card reports the moment its live frame really rendered, which is
  // when a fresh screenshot is worth taking; every instance is captured once.
  const previewCoverInstanceRef = useRef<string | null>(null);
  const capturePreviewCoverForInstance = useCallback((instanceKey: string) => {
    if (previewCoverInstanceRef.current === instanceKey) return;
    previewCoverInstanceRef.current = instanceKey;
    captureDevelopmentPreviewCover();
  }, [captureDevelopmentPreviewCover]);
  const requestOpenFile = useCallback((name: string) => {
    if (!name) return;
    expandDesignFiles();
    setOpenRequest({ name, nonce: Date.now() });
  }, [expandDesignFiles]);
  const requestOpenCompiledFile = useCallback(async (name: string) => {
    await refreshProjectFiles({ fresh: true, reconcilePreview: true });
    requestOpenFile(name);
  }, [refreshProjectFiles, requestOpenFile]);
  const focusDevelopmentResult = useCallback<FocusDevelopmentResult>((kind, target, conversationId) => {
    if (workspaceRestoring || activeConversationIdRef.current !== conversationId) return false;
    const name = kind === 'build' ? target : DEVELOPMENT_PREVIEW_TAB_ID;
    const isOpen = kind === 'build'
      ? openTabsState.tabs.includes(name)
      : openTabsState.browserTabs?.some(tab => tab.id === name && tab.url === normalizeBrowserAddress(target));
    if (!isOpen) return false;
    expandDesignFiles();
    setOpenRequest({ name, nonce: Date.now(), focusOnly: true });
    return true;
  }, [expandDesignFiles, openTabsState.browserTabs, openTabsState.tabs, workspaceRestoring]);

  useEffect(() => {
    const designSystemId = brandReady?.designSystemId;
    if (!designSystemId) return;
    if (handledBrandReadyDesignSystemRef.current === designSystemId) return;
    handledBrandReadyDesignSystemRef.current = designSystemId;
    pendingBrandDesignSystemOpenRef.current = designSystemId;
    void (async () => {
      try {
        await Promise.all([
          projectDetail.refresh(),
          Promise.resolve(onDesignSystemsRefresh?.()),
          refreshWorkspaceItems(),
        ]);
        onProjectsRefresh();
        if (activeConversationId) {
          setMessageLoadRetryNonce((nonce) => nonce + 1);
        }
      } catch (err) {
        handledBrandReadyDesignSystemRef.current = null;
        console.warn('[brand] failed to refresh ready design system state', err);
      }
    })();
  }, [
    activeConversationId,
    brandReady?.designSystemId,
    onDesignSystemsRefresh,
    onProjectsRefresh,
    projectDetail.refresh,
    refreshWorkspaceItems,
  ]);

  const persistArtifact = useCallback(
    async (
      art: Artifact,
      projectFilesSnapshot?: ProjectFile[],
      sourceText?: string,
      options: { pointerMinMtime?: number } = {},
    ) => {
      const persistedHtml = resolvePersistedArtifactHtml({
        artifactHtml: art.html,
        identifier: art.identifier,
        sourceText,
      });
      const artifactToPersist = persistedHtml === art.html ? art : { ...art, html: persistedHtml };
      const baseName = artifactBaseNameFor(art);
      const ext = artifactExtensionFor(art);
      const currentProjectFiles = projectFilesSnapshot ?? projectFilesRef.current;
      const existing = new Set(currentProjectFiles.map((f) => f.name));
      let fileName = `${baseName}${ext}`;
      // A non-empty identifier is stable artifact identity: when its canonical
      // filename already exists, update that file in place. Title- and
      // fallback-derived names still suffix collisions so new artifacts cannot
      // silently replace unrelated project files.
      const updatesExplicitlyIdentifiedFile =
        Boolean(art.identifier?.trim()) && existing.has(fileName);
      let collisionFileName = fileName;
      let n = 2;
      while (
        existing.has(collisionFileName) &&
        savedArtifactRef.current !== collisionFileName
      ) {
        collisionFileName = `${baseName}-${n}${ext}`;
        n += 1;
      }
      if (!updatesExplicitlyIdentifiedFile) fileName = collisionFileName;
      if (ext === '.html') {
        const pointerProjectFiles = filterProjectFilesByMinMtime(
          currentProjectFiles,
          options.pointerMinMtime,
        );
        const pointerTarget = resolveHtmlPointerArtifactTarget({
          content: artifactToPersist.html,
          candidateFileName: collisionFileName,
          projectFiles: pointerProjectFiles,
        });
        if (pointerTarget) {
          if (savedArtifactRef.current === pointerTarget) {
            return { ok: true as const, fileName: pointerTarget };
          }
          savedArtifactRef.current = pointerTarget;
          requestOpenFile(pointerTarget);
          return { ok: true as const, fileName: pointerTarget };
        }
      }
      // Pre-write structural gate for HTML artifacts (#50, #1143). Reject
      // bodies that obviously aren't a complete document — usually a one-line
      // prose summary the model emitted inside `<artifact type="text/html">`
      // when only Edit-tool changes happened this turn. Without this guard,
      // such content lands as a phantom HTML file in the project panel.
      if (ext === '.html') {
        const validation = validateHtmlArtifact(artifactToPersist.html);
        if (!validation.ok) {
          const message =
            `Refused to save artifact "${art.identifier || art.title || 'untitled'}": ` +
            validation.reason;
          setError(message);
          return { ok: false as const, error: message };
        }
      }
      if (savedArtifactRef.current === fileName) {
        return { ok: true as const, fileName };
      }
      const title = art.title || art.identifier || fileName;
      const metadata = {
        identifier: art.identifier,
        artifactType: art.artifactType,
        inferred: false,
      };
      const manifest =
        ext === '.html'
          ? createHtmlArtifactManifest({
              entry: fileName,
              title,
              sourceSkillId: project.skillId ?? undefined,
              designSystemId: projectDesignSystemId,
              metadata,
            })
          : inferLegacyManifest({
              entry: fileName,
              title,
              metadata: {
                ...metadata,
                sourceSkillId: project.skillId ?? undefined,
                designSystemId: projectDesignSystemId,
              },
            });
      const file = await writeProjectTextFile(project.id, fileName, artifactToPersist.html, {
        artifactManifest: manifest ?? undefined,
      }, projectRunWorkspaceContext);
      if (file) {
        savedArtifactRef.current = file.name;
        bumpFilesRefresh();
        // Surface the daemon's stub-guard warning when it fires in `warn`
        // mode (the default). Without this the warning would land in the
        // file metadata silently and the user would never see that the
        // model shipped a placeholder.
        if (file.stubGuardWarning) {
          setError(
            `Saved "${file.name}", but the model may have shipped a placeholder: ` +
              `${file.stubGuardWarning.message}`,
          );
        }
        // Auto-open the freshly-persisted artifact as a tab so the user
        // sees it without an extra click. The Write-tool path already does
        // this for tool-emitted files; this handles the artifact-tag path.
        requestOpenFile(file.name);
        // Best-effort: capture a PNG cover from the freshly-written HTML and
        // upload it so the project card shows a static preview. Also patch
        // the localStorage recently-opened store so the Home strip stays in
        // sync without waiting for a server re-fetch.
        if (ext === '.html') {
          void captureCoverForEditedHtml(
            project.id,
            artifactToPersist.html,
            file.name,
            projectRunWorkspaceContext
              ? { headers: workspaceProjectHeaders(projectRunWorkspaceContext) as Record<string, string> }
              : null,
          ).then((digest) => {
            if (digest) updateRecentlyOpenedProjectCover(project.id, digest);
          }).catch(() => {});
        }
        return { ok: true as const, fileName: file.name };
      } else {
        // writeProjectTextFile collapses all failure paths (non-OK HTTP
        // responses, network errors, and stub-guard 422s) to null — the
        // helper's return contract would need to be widened to distinguish
        // them, which is out of scope here.  Show a generic banner so the
        // failure is observable rather than silent; the daemon logs carry
        // the structured details for any specific error type.
        // Clear the saved-artifact ref so the user can retry.
        savedArtifactRef.current = '';
        const message =
          `Couldn't save artifact "${fileName}". The write failed — ` +
          'check the daemon logs for details.';
        setError(message);
        return { ok: false as const, error: message };
      }
    },
    [project.id, projectDesignSystemId, project.skillId, requestOpenFile, projectRunWorkspaceContext],
  );

  const artifactFromStandaloneHtml = useCallback(
    (sourceText: string): Artifact | null => artifactFromRecoverableSourceText(sourceText),
    [],
  );

  // Set of project file names that the chat surface uses to decide whether
  // a tool card's path is openable as a tab. Recomputed on every file-list
  // change; tool cards just read from the set.
  const projectFileNames = useMemo(
    () => new Set(projectFiles.map((f) => f.name)),
    [projectFiles],
  );
  // A previewable artifact exists once any HTML file has been produced. Gates
  // the one-time first-generation hint (spec §8.3); the hint component owns its
  // own once-ever "seen" budget.
  const hasPreviewableArtifact = useMemo(() => {
    for (const name of projectFileNames) {
      if (name.toLowerCase().endsWith('.html')) return true;
    }
    return false;
  }, [projectFileNames]);
  // First-loop ledger: the artifact reaching the preview is the 查看 step of the
  // loop (spec §8.3). Recorded once per project; a no-op for any project not
  // started from a recommendation.
  const firstLoopViewedRef = useRef(false);
  useEffect(() => {
    if (!hasPreviewableArtifact || firstLoopViewedRef.current) return;
    if (!onboardingEntryRef.current) return;
    firstLoopViewedRef.current = true;
    recordFirstLoopStep(analytics.track, 'artifact_viewed', project.id);
  }, [hasPreviewableArtifact, analytics.track, project.id]);
  const activeProjectFileName = useMemo(
    () => (
      openTabsState.active && projectFileNames.has(openTabsState.active)
        ? openTabsState.active
        : null
    ),
    [openTabsState.active, projectFileNames],
  );
  const activeProjectFile = useMemo(
    () => (
      activeProjectFileName
        ? projectFiles.find((file) => file.name === activeProjectFileName) ?? null
        : null
    ),
    [activeProjectFileName, projectFiles],
  );
  const agentsById = useMemo(
    () => new Map(agents.map((agent) => [agent.id, agent])),
    [agents],
  );

  // Keep the @-picker's source of truth fresh: every refreshSignal bump
  // (artifact saved, sketch saved, image uploaded) refetches; on first
  // mount we also do an initial pull so attachments staged before the
  // agent has written anything still see the user's pasted images.
  useEffect(() => {
    void refreshWorkspaceItems({
      freshProjectFiles: filesRefresh > committedFilesRefreshKeyRef.current,
    }).catch(() => {
      // The daemon probe can briefly lag behind a just-started local
      // runtime. Retry when daemonLive flips or the explicit refresh key
      // changes instead of leaving the project view in its empty shell.
    });
  }, [daemonLive, refreshWorkspaceItems, filesRefresh]);

  // Live-reload: when the daemon's chokidar watcher reports a file change,
  // bump filesRefresh so the file list refetches with new mtimes — which
  // propagates through to FileViewer iframes via PR #384's ?v=${mtime}
  // cache-bust, triggering an automatic preview reload without a click.
  //
  // Coalesce the refresh: agent rewrites surface to chokidar as an
  // `unlink` + `add` (+ later `change`) burst within a single tick (#2195).
  // Refreshing the file list on the intermediate `unlink` makes the open
  // tab's active file vanish for one frame before the `add` restores it,
  // and FileWorkspace's "tab no longer on disk" path then drops the user
  // out of their preview. A short trailing wait absorbs the burst; the
  // maxWait cap stops a sustained edit storm from starving the UI.
  const refreshFilesAndDesignMd = useCallback(() => {
    // A chokidar event is an authoritative invalidation, not merely a visual
    // refresh hint. Fence the exact project/Workspace file-list authority
    // before publishing the React refresh key: otherwise fetchProjectFiles
    // can return its short-lived settled cache (or an already-joined response
    // that was captured before this event) and leave the restored project on
    // the old file snapshot.
    invalidateProjectFilesCache(
      project.id,
      projectRunWorkspaceContextRef.current,
    );
    bumpFilesRefresh();
    // Round 7 (mrcfps): file mutations are the dominant staleness signal
    // post-finalize — bump the refresh key so DESIGN.md staleness
    // recomputes against the new mtimes.
    setDesignMdRefreshKey((n) => n + 1);
    // Team-share upload badge (recvqghymxqQQq): this fires on the SAME
    // chokidar-backed `file-changed` event the daemon's collab-publish-watcher
    // uses to flip `syncState` to 'pending_upload' (markLocalChangePending in
    // apps/daemon/src/collab/runtime.ts), and that state typically reverts to
    // 'synced' within one debounce window (~400ms) plus a publish — far
    // shorter than CollabClient's 5s status-poll cadence. Without checking
    // status right here, the owner's own tab almost never catches the
    // transient and the file-tab "uploading" icon never appears to change.
    // Mirrors the existing `project-metadata-changed` → `checkStatusNow()`
    // hub-push pattern below, just triggered by the LOCAL watcher instead.
    collabCheckStatusNow();
  }, [collabCheckStatusNow, project.id]);
 const coalescedFileChangedRefresh = useCoalescedCallback(
   refreshFilesAndDesignMd,
 { wait: 80, maxWait: 250 },
);
// Debounced cover regeneration: when the agent writes HTML files via the
// Write tool, the daemon's chokidar watcher fires `file-changed` SSE
// events. The artifact-persistence path (above) and the FileViewer manual
// save paths already trigger cover capture, but the Write-tool path does
// not. This coalesced callback batches multiple file changes and asks the
// daemon to regenerate the cover from the most recently changed HTML file.
const latestChangedHtmlFileRef = useRef<string | null>(null);
const refreshProjectCover = useCallback(() => {
  const ctx = projectRunWorkspaceContextRef.current;
  const fileName = latestChangedHtmlFileRef.current ?? undefined;
  void captureAndUploadCover(
    project.id,
    '',
    ctx ? { headers: workspaceProjectHeaders(ctx) as Record<string, string> } : null,
    fileName,
  ).then((digest) => {
    if (digest) updateRecentlyOpenedProjectCover(project.id, digest);
  }).catch(() => {});
}, [project.id]);
const coalescedCoverRefresh = useCoalescedCallback(
  refreshProjectCover,
  { wait: 2000, maxWait: 5000 },
);
// Collab realtime hop-2: poll-as-floor for the comment poll below. True while
  // the project events SSE (which now also carries `comment-changed`) is live;
  // the comment poll slows to a safety-net cadence while true and runs at full
  // ~5s cadence while false (SSE unavailable — packaged old shell / tests).
  const [projectEventsSseConnected, setProjectEventsSseConnected] = useState(false);
  // Ref to the (later-defined) comment refresher so the SSE handler above can
  // call it without a temporal-dead-zone reference.
  const refreshPreviewCommentsRef = useRef<(() => Promise<void>) | null>(null);
  const refreshConversationMessagesRef = useRef<((conversationId: string) => Promise<void>) | null>(null);
  const handleProjectEvent = useCallback((evt: ProjectEvent) => {
   if (evt.type === 'file-changed') {
     if (taskWorkspaceCacheKey) recentTaskWorkspaces.delete(taskWorkspaceCacheKey);
     invalidatePublishedReadonlyPreview(project.id);
     iframeKeepAlivePool.evictProject(project.id);
     invalidateHtmlSourceSnapshotProject(project.id);
     coalescedFileChangedRefresh();
     void recoverMaterializedConversations(project.id, projectRunAuthorityKey);
     if (evt.kind !== 'unlink' && /\.html?$/i.test(evt.path)) {
       latestChangedHtmlFileRef.current = evt.path;
       coalescedCoverRefresh();
     }
     return;
   }
    if (evt.type === DEVELOPMENT_PREVIEW_REFRESH_EVENT) {
      // Whoever changed the files (agent or user), a running linked-branch
      // preview must show the latest source: an open tab is reloaded and
      // foregrounded, a closed one is opened only for the conversation the
      // user is looking at, so a background conversation's preview cannot
      // steal the view. A workspace that is still restoring its tabs is
      // skipped: the next change re-signals once the tabs are settled.
      if (evt.projectId !== project.id || workspaceRestoring) return;
      const tabOpen = openTabsState.browserTabs?.some(tab => tab.id === DEVELOPMENT_PREVIEW_TAB_ID) ?? false;
      if (!tabOpen && activeConversationIdRef.current !== evt.conversationId) return;
      requestRefreshDevelopmentPreview(evt.url);
      return;
    }
    if (evt.type === 'conversation-messages-changed') {
      if (evt.projectId === project.id) void refreshConversationMessagesRef.current?.(evt.conversationId);
      return;
    }
    if (evt.type === 'comment-changed') {
      // Collab realtime hop-2 (reference path): the daemon merged a teammate's
      // comment change into local storage and pushed this thin signal. Re-fetch
      // the comment list so it appears without waiting for the fallback poll.
      // `refreshPreviewComments` is defined later in this component, so reach it
      // through a ref to avoid a temporal-dead-zone reference here.
      if (evt.projectId === project.id) void refreshPreviewCommentsRef.current?.();
      return;
    }
    if (evt.type === 'presence-changed') {
      // Hub push channel: a teammate joined/left. Refresh the roster now
      // instead of waiting for the next 10s heartbeat tick.
      if (evt.projectId === project.id) collabRefreshPresence();
      return;
    }
    if (evt.type === 'project-metadata-changed') {
      // Hub push channel: rename or a fresh content publish landed. Run one
      // status check now (drives the member auto-pull) instead of waiting for
      // the next 5s status tick.
      if (evt.projectId === project.id) {
        invalidateHtmlSourceSnapshotProject(project.id);
        collabCheckStatusNow();
        void recoverMaterializedConversations(project.id, projectRunAuthorityKey);
        // The daemon record is also the authority for the Git binding that
        // drives the composer's branch picker. Task-entry worktree activation
        // and the first repository initialization land after the route
        // bootstrap read, and the list-prop reconciliation below only
        // propagates rendered-field changes, so re-read the detail cache too.
        void projectDetail.refresh().catch(() => {});
        // The daemon also pushes this signal when a pull just swapped the
        // shared-project placeholder record for the real name
        // (registerPulledProject → notifyProjectMetadataChanged). App.tsx's
        // `projects` state never re-reads a project record on its own, so
        // without this refetch a member's sidebar/tab title stays on the
        // "共享项目" placeholder until a full page reload (recvqhwv6RPU1j).
        // Thin-event model: re-fetch the record, propagate up only when a
        // rendered field actually changed — an unconditional apply would
        // re-render the whole App on every content-publish nudge.
        const capturedProjectId = project.id;
        const capturedAuthorizationKey = projectAuthorizationKey;
        const capturedProjectWorkspaceContext = projectRunWorkspaceContext;
        void Promise.all([
          getProject(capturedProjectId, capturedProjectWorkspaceContext),
          resolveAuthoritativeProjectName
            ? resolveAuthoritativeProjectName(capturedProjectId, capturedAuthorizationKey)
            : Promise.resolve<ProjectNameAuthorityResolution>({
                kind: 'resolved',
                name: authoritativeProjectName ?? null,
              }),
        ]).then(([fresh, authorityResolution]) => {
          if (!fresh) return;
          if (authorityResolution.kind === 'stale') return;
          if (activeAuthorizationLifetimeRef.current !== capturedAuthorizationKey) return;
          // User switched projects while the fetch was in flight.
          if (projectIdRef.current !== capturedProjectId) return;
          const current = projectRef.current;
          const reconciled = reconcileProjectDetail(
            current,
            fresh,
            authorityResolution.name,
          );
          if (
            reconciled.name === current.name
            && reconciled.skillId === current.skillId
            && reconciled.designSystemId === current.designSystemId
            && isConfirmedVueProject(reconciled) === isConfirmedVueProject(current)
            && JSON.stringify(reconciled.metadata?.defaultGitBranch ?? null) === JSON.stringify(current.metadata?.defaultGitBranch ?? null)
            && JSON.stringify(reconciled.metadata?.linkedDirs ?? []) === JSON.stringify(current.metadata?.linkedDirs ?? [])
            && JSON.stringify(reconciled.metadata?.linkedWritableDirs ?? []) === JSON.stringify(current.metadata?.linkedWritableDirs ?? [])
          ) {
            return;
          }
          onProjectChange(reconciled);
        });
      }
      return;
    }
    if (evt.type === 'project-content-transfer-state') {
      if (evt.projectId === project.id) {
        // The daemon intentionally emits no transfer payload here. A project
        // id can be reused across workspace/owner/resource bindings, so direct
        // application could let scope A's idle hide scope B's download.
        // Re-read the exact-scoped status; CollabClient's request/tombstone
        // fences reject stale responses.
        collabCheckStatusNow();
      }
      return;
    }
    if (evt.type === 'conversation-created') {
      // A new conversation was inserted into this project by a path the
      // open project view can't observe through its own state (currently:
      // Routines "Run now" in reuse-an-existing-project mode, #1361).
      // Refetch the conversation list so the new entry becomes visible
      // without requiring the user to leave and re-enter the project.
      // Deliberately do NOT change the active conversation here — the
      // user keeps their current context. Auto-switch is a separate UX
      // decision tracked in #1361.
      if (evt.projectId !== project.id) return;
      const capturedProjectId = project.id;
      const myToken = ++conversationsRefreshTokenRef.current;
      void (async () => {
        try {
          const list = await listConversations(capturedProjectId, {
            workspaceContext: projectRunWorkspaceContext,
          });
          // Bail if the user switched projects while this request was in
          // flight (#1361 review, Codex P1). The captured project id is the
          // one we asked the daemon about; the live ref is the one the
          // user is looking at right now. If they don't match, applying
          // the list would overwrite the new project's sidebar with
          // stale data from the old one.
          if (projectIdRef.current !== capturedProjectId) return;
          // Bail if a newer conversation-created event already dispatched
          // its own refresh after us (#1361 review, lefarcen P2). With two
          // rapid events the later request may resolve first; if this
          // earlier request resolves afterwards it would drop the newer
          // conversation. Only the latest dispatch is allowed to apply.
          if (conversationsRefreshTokenRef.current !== myToken) return;
          setConversations(list);
        } catch {
          // Defensive: refresh failed (network blip, daemon gone). The
          // next project mount or another conversation-created event
          // will retry; no need to surface an error here.
        }
      })();
      return;
    }
    const agentEvent = projectEventToAgentEvent(evt);
    if (!agentEvent) return;
    setLiveArtifactEvents((prev) => appendLiveArtifactEventItem(prev, agentEvent));
    void refreshLiveArtifacts();
    onProjectsRefresh();
    // Live artifact events come from chat-turn-emitted artifacts; they
    // also imply the conversation transcript changed.
    setDesignMdRefreshKey((n) => n + 1);
  }, [
    authoritativeProjectName,
    coalescedFileChangedRefresh,
    collabCheckStatusNow,
    collabRefreshPresence,
    iframeKeepAlivePool,
    onProjectChange,
    onProjectsRefresh,
    refreshLiveArtifacts,
    requestRefreshDevelopmentPreview,
    recoverMaterializedConversations,
    resolveAuthoritativeProjectName,
    openTabsState.browserTabs,
    project.id,
    projectAuthorizationKey,
    projectDetail.refresh,
    projectRunAuthorityKey,
    projectRunWorkspaceContext,
    taskWorkspaceCacheKey,
    workspaceRestoring,
  ]);
  // A bound project must not open a headerless EventSource while its exact
  // authority is unresolved or forbidden: that request can only fail and the
  // EventSource reconnect loop would keep retrying a terminal response.
  // Anonymous/local unbound projects intentionally keep their legacy stream
  // after the daemon settles them as unbound. A missing local workspaceId is
  // not sufficient: that project row can lag a hidden daemon-side Team mirror.
  const projectEventsEnabled =
    daemonLive
    && projectWorkspaceScopeReady(projectWorkspaceScopeState.scope);
  const readyFileWatcherRef = useRef<{ projectId: string; authorityKey: string } | null>(null);
  useProjectFileEvents(project.id, projectEventsEnabled, handleProjectEvent, {
    onConnectedChange: setProjectEventsSseConnected,
    // Files or comments can change after their initial snapshots but before
    // SSE is listening. Reconcile both once the exact-scoped stream is ready:
    // for comments this also redeems a daemon-side dirty mark left by a hub
    // event that arrived in the pre-handshake gap.
    onReady: () => {
      const previousReady = readyFileWatcherRef.current;
      if (previousReady?.projectId !== project.id || previousReady.authorityKey !== projectRunAuthorityKey) {
        readyFileWatcherRef.current = { projectId: project.id, authorityKey: projectRunAuthorityKey };
        // Repository initialization can finish after the route bootstrap
        // detail read but before this stream is listening, so its metadata
        // event may fall into the handshake gap. Re-read the authoritative
        // detail once here; the guard above keeps reconnects from polling it.
        void projectDetail.refresh().catch(() => {});
        // The first handshake can race the initial file read. Reconcile
        // against the current directory without treating the handshake as a write.
        invalidateProjectFilesCache(project.id, projectRunWorkspaceContextRef.current);
        void refreshProjectFiles({
          fresh: true,
          reconcilePreview: committedFilesGeneration > 0 && projectFilesSnapshot.authorityKey === projectRunAuthorityKey,
        }).catch(() => {});
        void refreshLiveArtifacts().catch(() => {});
        setDesignMdRefreshKey(value => value + 1);
      } else if (initialTaskWorkspace?.authorityKey === projectRunAuthorityKey) {
        // Reconnecting the watcher does not itself change the restored files.
        // Only an accepted change in the file list advances the preview key.
        void refreshWorkspaceItems({ freshProjectFiles: true }).catch(() => {});
        setDesignMdRefreshKey(value => value + 1);
      } else {
        refreshFilesAndDesignMd();
      }
      void refreshPreviewCommentsRef.current?.();
    },
  }, projectRunWorkspaceContext);

  const activePromptContextSignature = useMemo(() => {
    const skill = project.skillId
      ? (skills.find((s) => s.id === project.skillId) ??
        designTemplates.find((s) => s.id === project.skillId))
      : null;
    const designSystem = projectDesignSystemId
      ? designSystems.find((d) => d.id === projectDesignSystemId)
      : null;
    return JSON.stringify({
      designSystem: designSystem
        ? {
            id: designSystem.id,
            title: designSystem.title,
            category: designSystem.category,
            summary: designSystem.summary,
            source: designSystem.source ?? null,
          }
        : null,
      skill: skill
        ? {
            id: skill.id,
            name: skill.name,
            description: skill.description,
            mode: skill.mode,
            source: skill.source ?? null,
            upstream: skill.upstream,
          }
        : null,
    });
  }, [designSystems, designTemplates, projectDesignSystemId, project.skillId, skills]);
  const previousPromptContextSignatureRef = useRef(activePromptContextSignature);
  useEffect(() => {
    if (previousPromptContextSignatureRef.current === activePromptContextSignature) return;
    previousPromptContextSignatureRef.current = activePromptContextSignature;
    iframeKeepAlivePool.evictMatching(entry => entry.projectId === project.id
      && !entry.fileName.includes(PUBLISHED_READONLY_PREVIEW_KEY), { includeActive: true });
  }, [activePromptContextSignature, iframeKeepAlivePool, project.id]);

  // When the URL points at a specific file, fire an open request so the
  // FileWorkspace promotes it to an active tab. We watch routeFileName
  // (the parsed segment) so back/forward navigation triggers the same path.
  // Restoring a file from the tab or syncing the workspace's own selection
  // to the URL keeps its saved pane collapsed.
  const restoredRouteFileRef = useRef(initialWorkspaceLayout?.designFilesCollapsed ? routeFileName : null);
  const lastSyncedRouteFileRef = useRef<string | null>(null);
  useEffect(() => {
    const restoringFile = routeFileName === restoredRouteFileRef.current;
    if (!restoringFile) restoredRouteFileRef.current = null;
    if (!routeFileName) return;
    if (!restoringFile && routeFileName !== lastSyncedRouteFileRef.current) expandDesignFiles();
    setOpenRequest({ name: routeFileName, nonce: Date.now() });
  }, [routeFileName, expandDesignFiles]);

  // Sync the URL when the active tab changes, so reload + share-link both
  // land back on the same view. Replace (not push) on tab activation so the
  // history stack doesn't fill with every tab click.
  // Composite sync key: tracks BOTH the active file target AND the active
  // conversation id, so a conversation-only change (e.g. `listConversations`
  // resolves after `loadTabs` hydrated the active tab, or the user picks a
  // different conversation under the same tab) still triggers the navigate
  // and pushes `/conversations/:cid` into the URL. Keying only on the file
  // target lost that update because the early-return saw `target` unchanged
  // and skipped the navigate (lefarcen P1 on PR #1508).
  const lastSyncedRouteKeyRef = useRef<string | null>(null);
  const lastSeenRouteConversationIdRef = useRef<string | null>(null);
  useEffect(() => {
    // The initial empty state must not erase a routed library file before tabs load.
    if (!tabsLoadedRef.current) return;
    const target = openTabsState.active && (
      openTabsState.tabs.includes(openTabsState.active)
      || projectFileNames.has(openTabsState.active)
      || isLiveArtifactTabId(openTabsState.active)
    )
      ? openTabsState.active
      : null;
    // A restarted/deep-linked project already carries its persisted
    // conversation in the route while the daemon's conversation list is still
    // hydrating. Preserve that authority until activeConversationId resolves;
    // otherwise this first tab-sync pass strips `/conversations/:cid` and the
    // subsequent list load can no longer select the requested conversation.
    const effectiveConversationId = activeConversationId ?? routeConversationId;
    const nextKey = `${effectiveConversationId ?? ''}:${target ?? ''}`;
    if (nextKey === lastSyncedRouteKeyRef.current) return;
    lastSyncedRouteKeyRef.current = nextKey;
    lastSyncedRouteFileRef.current = target;
    lastSyncedConversationIdRef.current = effectiveConversationId;
    // PerishCode + Codex P1 on PR #1508: the prior version of this
    // sync stripped any `/conversations/:cid` segment from the URL as
    // soon as a tab became active, which regressed the deep-link
    // behavior the parent commit was meant to add (reload / share
    // would fall back to `list[0]` instead of the routed run's
    // conversation). Thread the active conversation id so the URL
    // always reflects the conversation the project view is actually
    // showing, matching how `fileName` already tracks the active tab.
    navigate(
      {
        kind: 'project',
        projectId: project.id,
        conversationId: effectiveConversationId,
        fileName: target,
      },
      { replace: true },
    );
  }, [
    openTabsState.active,
    projectFileNames,
    project.id,
    activeConversationId,
    routeConversationId,
    tabsHydratedAuthorityKey,
  ]);

  const handleEnsureProject = useCallback(async (): Promise<string | null> => {
    return project.id;
  }, [project.id]);

  const persistMessage = useCallback(
    (m: ChatMessage, options?: SaveMessageOptions) => {
      if (!activeConversationId) return;
      // Source-level guard against the "Working 24m+ / Waiting for first
      // output" UI: never write a daemon assistant row that is still
      // queued/running but has no runId. Until POST /api/runs returns the
      // runId, the message is purely in-flight on the client; persisting it
      // here creates a row that nothing can ever reattach to (daemon never
      // saw the runId, client lost the response). Once onRunCreated assigns
      // a runId — or the run finishes terminally — this guard lets the row
      // through normally.
      if (isPhantomDaemonRunMessage(m)) return;
      void saveMessage(project.id, activeConversationId, m, {
        ...options,
        workspaceContext: projectRunWorkspaceContext,
      });
    },
    [project.id, activeConversationId, projectRunWorkspaceContext],
  );

  const persistMessageById = useCallback(
    (messageId: string, options?: SaveMessageOptions) => {
      if (!activeConversationId) return;
      setMessages((curr) => {
        const found = curr.find((m) => m.id === messageId);
        if (found && !isPhantomDaemonRunMessage(found)) {
          void saveMessage(project.id, activeConversationId, found, {
            ...options,
            workspaceContext: projectRunWorkspaceContext,
          });
        }
        return curr;
      });
    },
    [project.id, activeConversationId, projectRunWorkspaceContext],
  );

  const updateMessageById = useCallback(
    (
      messageId: string,
      updater: (message: ChatMessage) => ChatMessage,
      persist = false,
      persistOptions?: SaveMessageOptions,
    ) => {
      setMessages((curr) => {
        let saved: ChatMessage | null = null;
        const next = curr.map((m) => {
          if (m.id !== messageId) return m;
          const updated = updater(m);
          saved = updated;
          return updated;
        });
        // Same phantom guard as persistMessage: skip writes for a daemon
        // assistant row that is still in-flight (active runStatus, no runId).
        // The runId-arriving update from onRunCreated passes through because
        // the updater sets runId before this check runs.
        if (persist && saved && activeConversationId && !isPhantomDaemonRunMessage(saved)) {
          void saveMessage(project.id, activeConversationId, saved, {
            ...persistOptions,
            workspaceContext: projectRunWorkspaceContext,
          });
        }
        return next;
      });
    },
    [project.id, activeConversationId, projectRunWorkspaceContext],
  );

  const appendConversationMessage = useCallback(
    (
      conversationId: string,
      message: ChatMessage,
      options?: SaveMessageOptions,
      persist = true,
    ) => {
      if (
        activeConversationId === conversationId
        || messagesConversationIdRef.current === conversationId
      ) {
        setMessages((curr) => [...curr, message]);
      }
      if (persist) {
        void saveMessage(project.id, conversationId, message, {
          ...options,
          workspaceContext: projectRunWorkspaceContext,
        });
      }
    },
    [activeConversationId, project.id, projectRunWorkspaceContext],
  );

  // Identity for host-authored chat messages (the brand browser-assist prompt
  // below). Without it the message collapses to the generic "Assistant" label +
  // monogram; stamping the user's currently-selected design agent makes its
  // avatar and role name follow that selection (Claude by default), matching how
  // handleSend identifies a real turn.
  const selectedAssistantIdentity = useMemo<{
    agentId: string | undefined;
    agentName: string | undefined;
  }>(() => {
    if (config.mode === 'daemon') {
      const selectedAgent = config.agentId ? agentsById.get(config.agentId) : null;
      const selectedAgentChoice = config.agentId
        ? config.agentModels?.[config.agentId]
        : undefined;
      const effectiveChoice = effectiveAgentModelChoice(selectedAgent, selectedAgentChoice);
      return {
        agentId: config.agentId ?? undefined,
        agentName: agentModelDisplayName(
          config.agentId,
          selectedAgent?.name,
          effectiveChoice?.model,
        ),
      };
    }
    return {
      agentId: apiProtocolAgentId(config.apiProtocol),
      agentName: configuredApiModelLabel(config),
    };
  }, [config, agentsById]);

  // One-shot: when extraction is blocked by an anti-bot wall (or has stalled past
  // the timeout), drop the assist card into the conversation so the user can
  // clear the wall in the Browser tab and Confirm. Keyed per conversation+brand
  // so it can't double-post.
  const injectedAssistRef = useRef<string | null>(null);
  useEffect(() => {
    if (!brandBrowserAssist || !activeConversationId) return;
    if (messagesConversationId !== activeConversationId) return;
    const { brandId, sourceUrl, reason } = brandBrowserAssist;
    const dedupeKey = `${activeConversationId}:${brandId}`;
    if (injectedAssistRef.current === dedupeKey) return;
    injectedAssistRef.current = dedupeKey;
    if (conversationHasBrandBrowserAssist(messagesRef.current, brandId)) {
      dismissBrandBrowserAssist();
      return;
    }
    const payload = JSON.stringify({
      brandId,
      browserTabId: BRAND_BROWSER_TAB_ID,
      ...(sourceUrl ? { url: sourceUrl } : {}),
      reason,
    });
    const content = `${t('chat.brandBrowserAssistMessage')}\n\n<od-card type="brand-browser-assist">${payload}</od-card>`;
    appendConversationMessage(activeConversationId, {
      id: randomUUID(),
      role: 'assistant',
      agentId: selectedAssistantIdentity.agentId,
      agentName: selectedAssistantIdentity.agentName,
      content,
      events: [{ kind: 'text', text: content }],
      createdAt: Date.now(),
    });
    dismissBrandBrowserAssist();
  }, [
    brandBrowserAssist,
    activeConversationId,
    appendConversationMessage,
    dismissBrandBrowserAssist,
    messagesConversationId,
    selectedAssistantIdentity,
    t,
  ]);

  const replaceConversationMessage = useCallback(
    (
      conversationId: string,
      message: ChatMessage,
      options?: SaveMessageOptions,
      persist = true,
    ) => {
      if (
        activeConversationId === conversationId
        || messagesConversationIdRef.current === conversationId
      ) {
        setMessages((curr) => curr.map((item) => (item.id === message.id ? message : item)));
      }
      if (persist) {
        void saveMessage(project.id, conversationId, message, {
          ...options,
          workspaceContext: projectRunWorkspaceContext,
        });
      }
    },
    [activeConversationId, project.id, projectRunWorkspaceContext],
  );

  const refreshConversationMessagesFromServer = useCallback(
    async (conversationId: string) => {
      if (messagesConversationIdRef.current !== conversationId) return;
      try {
        const serverMessages = await listMessages(
          project.id,
          conversationId,
          projectRunWorkspaceContext,
        );
        if (messagesConversationIdRef.current !== conversationId) return;
        setMessages((current) => mergeServerMessagesIntoConversation(current, serverMessages));
        setMessagesInitialized(true);
        setMessagesConversationId(conversationId);
        setFailedMessagesConversationId(null);
      } catch (err) {
        console.warn('Failed to refresh conversation messages after run completion', err);
      }
    },
    [project.id, projectRunWorkspaceContext],
  );

  useEffect(() => {
    refreshConversationMessagesRef.current = refreshConversationMessagesFromServer;
    return () => {
      refreshConversationMessagesRef.current = null;
    };
  }, [refreshConversationMessagesFromServer]);

  const scheduleConversationMessageRefresh = useCallback(
    (conversationId: string) => {
      scheduleProjectTimeout(() => {
        void refreshConversationMessagesFromServer(conversationId);
      }, 150);
    },
    [refreshConversationMessagesFromServer, scheduleProjectTimeout],
  );

  // The programmatic brand-extraction transcript is a synthetic row the daemon
  // reconciles to a terminal state out of band (finalize success, the 30s
  // "needs a hand" checkpoint, or a user Stop) — there is no SSE run streaming
  // it. Poll the conversation while that row is still "running" so the terminal
  // flip shows up live instead of leaving an ever-climbing "Working" clock until
  // a manual reload. Self-cleans the moment the row settles or a live agent run
  // takes over (we never refresh on top of an active stream).
  const hasRunningBrandTranscriptRow = useMemo(
    () =>
      currentProject.metadata?.importedFrom === 'brand-extraction'
      && messages.some((m) => m.role === 'assistant' && m.runStatus === 'running'),
    [currentProject.metadata?.importedFrom, messages],
  );
  useEffect(() => {
    if (!hasRunningBrandTranscriptRow || streaming) return undefined;
    const conversationId = activeConversationId;
    if (!conversationId) return undefined;
    const timer = window.setInterval(() => {
      void refreshConversationMessagesFromServer(conversationId);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [
    hasRunningBrandTranscriptRow,
    streaming,
    activeConversationId,
    refreshConversationMessagesFromServer,
  ]);

  const markStreamingConversation = useCallback((conversationId: string) => {
    streamingConversationIdRef.current = conversationId;
    setStreaming(true);
    setStreamingConversationId(conversationId);
  }, []);

  const clearStreamingMarker = useCallback((conversationId?: string | null) => {
    const next = clearStreamingConversationMarker(
      streamingConversationIdRef.current,
      conversationId,
    );
    if (next === streamingConversationIdRef.current) return;
    streamingConversationIdRef.current = next;
    setStreamingConversationId(next);
    setStreaming(next !== null);
  }, []);

  const clearActiveRunRefs = useCallback((
    conversationId: string,
    controller: AbortController,
    cancelController: AbortController,
  ) => {
    if (!shouldClearActiveRunRefs(streamingConversationIdRef.current, conversationId)) {
      return false;
    }
    if (abortRef.current !== controller || cancelRef.current !== cancelController) {
      return false;
    }
    abortRef.current = null;
    cancelRef.current = null;
    return true;
  }, []);

  const clearCurrentRunStreamingMarker = useCallback((
    conversationId: string,
    controller: AbortController,
    cancelController: AbortController,
  ) => {
    if (!clearActiveRunRefs(conversationId, controller, cancelController)) return false;
    clearStreamingMarker(conversationId);
    return true;
  }, [clearActiveRunRefs, clearStreamingMarker]);

  const handleAssistantFeedback = useCallback(
    (assistantMessage: ChatMessage, change: ChatMessageFeedbackChange) => {
      const now = Date.now();
      updateMessageById(
        assistantMessage.id,
        (prev) =>
          change
            ? {
                ...prev,
                feedback: {
                  rating: change.rating,
                  reasonCodes: change.reasonCodes,
                  customReason: change.customReason,
                  reasonsSubmittedAt: change.reasonsSubmittedAt,
                  createdAt:
                    prev.feedback?.rating === change.rating
                      ? prev.feedback.createdAt
                      : now,
                  updatedAt: now,
                },
              }
            : {
                ...prev,
                feedback: undefined,
              },
        true,
      );
      // Forward affirmative ratings to the daemon → Langfuse `score-create`.
      // Clears (change=null) are skipped — Langfuse scores are append-only,
      // and the rating is also captured by the PostHog event so a clear is
      // recoverable downstream if we ever need it.
      const runId = assistantMessage.runId;
      if (change && runId && activeConversationId) {
        void reportChatRunFeedback({
          runId,
          rating: change.rating,
          reasonCodes: change.reasonCodes ?? [],
          hasCustomReason: !!change.customReason,
          customReason: normalizeCustomReason(change.customReason),
        }, projectRunWorkspaceContext);
      }
    },
    [updateMessageById, activeConversationId, projectRunWorkspaceContext],
  );

  // Preserve the structured code so the error card can offer the appropriate recovery action.
  const appendAssistantErrorEvent = useCallback(
    (
      messageId: string,
      message: string,
      code?: string,
      failure?: RunFailureClassificationFields,
    ) => {
      if (!message) return;
      updateMessageById(
        messageId,
        (prev) => appendErrorStatusEvent(prev, message, code, failure),
        true,
      );
    },
    [updateMessageById],
  );

  const refreshPreviewComments = useCallback(async (conversationId?: string) => {
    const requestedConversationId = conversationId ?? activeConversationId;
    if (!requestedConversationId) return;
    const commentsGeneration = ++previewCommentsGenerationRef.current;
    const next = await fetchPreviewComments(
      project.id,
      requestedConversationId,
      projectRunWorkspaceContext,
    );
    if (previewCommentsGenerationRef.current !== commentsGeneration) return;
    setPreviewComments(next);
    setAttachedComments((current) =>
      current
        .map((attached) => next.find((comment) => comment.id === attached.id))
        .filter((comment): comment is PreviewComment => Boolean(comment)),
    );
  }, [project.id, activeConversationId, projectRunWorkspaceContext]);

  // Expose the latest refresher to the SSE handler (defined earlier) so a
  // pushed `comment-changed` can re-fetch immediately.
  useEffect(() => {
    refreshPreviewCommentsRef.current = refreshPreviewComments;
    return () => {
      refreshPreviewCommentsRef.current = null;
    };
  }, [refreshPreviewComments]);

  // Cross-daemon comment sync: the daemon merges teammates' comments into the
  // local store on a background poll, but the web panel only shows what it last
  // fetched. Collab realtime hop-2 makes this SSE-first: the daemon pushes a thin
  // `comment-changed` on the project events stream when its poll merges a change,
  // and `handleProjectEvent` re-fetches on receipt. This poll is the FLOOR — it
  // slows to a safety-net cadence (30s) while the SSE is connected and runs at
  // the original ~5s cadence while the SSE is unavailable (packaged old shell /
  // tests), so a client whose stream never connects has zero regression.
  // Gated on `projectCollab.enabled` so a personal / off-team project never
  // polls. This only replaces the loaded comment LIST — the composer /
  // create-form drafts are separate local state, so an in-flight comment the
  // user is typing is never clobbered.
  useEffect(() => {
    if (!projectCollab.enabled || !activeConversationId) return undefined;
    const pollMs = projectEventsSseConnected ? 30_000 : 5_000;
    const interval = setInterval(() => {
      void refreshPreviewComments();
    }, pollMs);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshPreviewComments();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [projectCollab.enabled, activeConversationId, refreshPreviewComments, projectEventsSseConnected]);

  const savePreviewComment = useCallback(
    async (
      target: PreviewCommentTarget,
      note: string,
      attachAfterSave: boolean,
      commentId?: string,
      parentId?: string,
    ) => {
      const commentConversationId = activeConversationId ?? routeConversationId;
      if (!commentConversationId) {
        setProjectActionsToast({
          message: t('project.previewCommentSaveFailed'),
          details: null,
          tone: 'error',
          ttlMs: 5000,
        });
        return null;
      }
      if (projectCollab.materializationPending) return null;
      const saved = await upsertPreviewComment(
        project.id,
        commentConversationId,
        {
          ...(commentId ? { id: commentId } : {}),
          target,
          note,
          ...(parentId ? { parentId } : {}),
        },
        projectRunWorkspaceContext,
      );
      if (!saved) {
        // Do not fail silently (recvq5BVsolIxi follow-up): a missing/expired
        // workspace context 401s here with zero prior UI feedback, and the
        // popover otherwise just closes as if the comment had saved.
        setProjectActionsToast({
          message: t('project.previewCommentSaveFailed'),
          details: null,
          tone: 'error',
          ttlMs: 5000,
        });
        return null;
      }
      commitPreviewComments((current) => mergeSavedPreviewComment(current, saved));
      setAttachedComments((current) =>
        attachAfterSave ? mergeAttachedComments(current, saved) : current.map((comment) => comment.id === saved.id ? saved : comment),
      );
      // The POST echo gives the UI an immediate response; the list refresh
      // makes GET the final authority for denormalized fields such as
      // authorDisplayName and for comments persisted by another writer.
      await refreshPreviewComments(commentConversationId);
      return saved;
    },
    [
      project.id,
      activeConversationId,
      routeConversationId,
      commitPreviewComments,
      projectRunWorkspaceContext,
      refreshPreviewComments,
      t,
      projectCollab.materializationPending,
    ],
  );

  const replyPreviewComment = useCallback(
    async (comment: PreviewComment, replyText: string) => {
      const target: PreviewCommentTarget = {
        filePath: comment.filePath,
        elementId: comment.elementId,
        selector: comment.selector,
        label: comment.label,
        text: comment.text,
        position: comment.position,
        htmlHint: comment.htmlHint,
        style: comment.style,
        selectionKind: comment.selectionKind ?? 'element',
        memberCount: comment.memberCount,
        podMembers: comment.podMembers,
        ...(typeof comment.slideIndex === 'number' ? { slideIndex: comment.slideIndex } : {}),
        ...(typeof comment.anchoredVersion === 'number' ? { anchoredVersion: comment.anchoredVersion } : {}),
      };
      return savePreviewComment(target, replyText, false, undefined, comment.id);
    },
    [savePreviewComment],
  );

  const removePreviewComment = useCallback(
    async (commentId: string): Promise<boolean> => {
      const comment = previewCommentsRef.current.find((item) => item.id === commentId);
      if (!comment || !isPreviewCommentAuthor(
        comment,
        previewCommentAuthorId(projectRunWorkspaceContext, projectCollab.member?.memberId),
        projectCollab.enabled || projectRunWorkspaceContext?.isSharedSpace === true,
      )) return false;
      const commentConversationId = activeConversationId ?? routeConversationId;
      if (!commentConversationId) {
        setProjectActionsToast({
          message: t('project.previewCommentSaveFailed'),
          details: null,
          tone: 'error',
          ttlMs: 5000,
        });
        return false;
      }
      if (projectCollab.materializationPending) return false;
      const ok = await deletePreviewComment(
        project.id,
        commentConversationId,
        commentId,
        projectRunWorkspaceContext,
      );
      if (!ok) {
        setProjectActionsToast({
          message: t('project.previewCommentSaveFailed'),
          details: null,
          tone: 'error',
          ttlMs: 5000,
        });
        return false;
      }
      commitPreviewComments((current) => current.filter((comment) => comment.id !== commentId));
      setAttachedComments((current) => removeAttachedComment(current, commentId));
      return true;
    },
    [
      project.id,
      activeConversationId,
      routeConversationId,
      commitPreviewComments,
      projectRunWorkspaceContext,
      t,
      projectCollab.enabled,
      projectCollab.member?.memberId,
      projectCollab.materializationPending,
    ],
  );

  const changePreviewCommentStatus = useCallback(
    async (commentId: string, status: PreviewCommentStatus): Promise<void> => {
      const commentConversationId = activeConversationId ?? routeConversationId;
      if (!commentConversationId) return;
      if (projectCollab.materializationPending) return;
      commitPreviewComments((current) =>
        current.map((comment) =>
          comment.id === commentId ? { ...comment, status } : comment,
        ),
      );
      await patchPreviewCommentStatus(
        project.id,
        commentConversationId,
        commentId,
        status,
        projectRunWorkspaceContext,
      );
      void refreshPreviewComments();
    },
    [
      project.id,
      activeConversationId,
      routeConversationId,
      commitPreviewComments,
      refreshPreviewComments,
      projectRunWorkspaceContext,
      projectCollab.materializationPending,
    ],
  );

  /**
   * Persist a sidebar drag-reorder (recvq5BVsolIxi Phase 2). Applies the new
   * `sortKey` to local state FIRST (optimistic — the drag already showed the
   * new order instantly) so a slow PATCH never flashes the list back to its
   * old order, then reconciles with whatever the daemon actually persisted.
   * A failed PATCH leaves the optimistic order in place rather than
   * snapping back — the daemon call is a best-effort persistence layer for a
   * personal display preference, not content that must round-trip. Even so,
   * a failed persist gets a toast (recvq5BVsolIxi follow-up): the local
   * order still looks right until the next reload silently drops it, and the
   * user should have a chance to notice and retry before that happens.
   */
  const reorderPreviewComment = useCallback(
    async (commentId: string, sortKey: number) => {
      const commentConversationId = activeConversationId ?? routeConversationId;
      if (!commentConversationId) {
        setProjectActionsToast({
          message: t('project.previewCommentReorderFailed'),
          details: null,
          tone: 'error',
          ttlMs: 5000,
        });
        return;
      }
      if (projectCollab.materializationPending) return;
      commitPreviewComments((current) =>
        current.map((comment) => (comment.id === commentId ? { ...comment, sortKey } : comment)),
      );
      const saved = await patchPreviewCommentSortKey(
        project.id,
        commentConversationId,
        commentId,
        sortKey,
        projectRunWorkspaceContext,
      );
      if (saved) {
        commitPreviewComments((current) => mergeSavedPreviewComment(current, saved));
      } else {
        setProjectActionsToast({
          message: t('project.previewCommentReorderFailed'),
          details: null,
          tone: 'error',
          ttlMs: 5000,
        });
      }
    },
    [
      project.id,
      activeConversationId,
      routeConversationId,
      commitPreviewComments,
      projectRunWorkspaceContext,
      t,
      projectCollab.materializationPending,
    ],
  );

  const attachPreviewComment = useCallback((comment: PreviewComment) => {
    setAttachedComments((current) => mergeAttachedComments(current, comment));
  }, []);

  const detachPreviewComment = useCallback((commentId: string) => {
    setAttachedComments((current) => removeAttachedComment(current, commentId));
  }, []);

  const patchAttachedStatuses = useCallback(
    async (attachments: ChatCommentAttachment[], status: PreviewComment['status']) => {
      if (!activeConversationId || attachments.length === 0) return;
      const persistedAttachments = attachments.filter(
        (attachment) => attachment.source !== 'board-batch',
      );
      if (persistedAttachments.length === 0) return;
      commitPreviewComments((current) =>
        current.map((comment) =>
          persistedAttachments.some((attachment) => attachment.id === comment.id)
            ? { ...comment, status }
            : comment,
        ),
      );
      await Promise.all(
        persistedAttachments.map((attachment) =>
          patchPreviewCommentStatus(
            project.id,
            activeConversationId,
            attachment.id,
            status,
            projectRunWorkspaceContext,
          ),
        ),
      );
      void refreshPreviewComments();
    },
    [
      project.id,
      activeConversationId,
      commitPreviewComments,
      refreshPreviewComments,
      projectRunWorkspaceContext,
    ],
  );

  // Maximum number of times we will retry fetching a null status for a
  // spuriouslyFailedPending run before treating the absence as authoritative
  // completion.  Transient null-status retries are bounded; after
  // MAX_TRANSIENT_RETRIES we add to completedReattachRunsRef to avoid spinning.
  const MAX_TRANSIENT_RETRIES = 2;

  // Reset transient retry counts when the conversation or daemon connection
  // changes so stale counts from a previous session do not bleed in.  This
  // must be a separate effect keyed only on those two values; placing the
  // reset inside the reattach effect (which also depends on recoveryTick and
  // messages) would zero the counts every time the timer-driven recoveryTick
  // bumped, preventing attempts >= MAX_TRANSIENT_RETRIES from ever holding.
  useEffect(() => {
    transientFailedRetriesRef.current = new Map();
    genericDisconnectRetriesRef.current = new Map();
    genericDisconnectBackoffUntilRef.current = new Map();
  }, [activeConversationId, daemonLive]);

  useEffect(() => {
    // Local agents and BYOK models both run through /api/runs. Reattach from
    // the persisted run identity regardless of the currently selected mode.
    if (!daemonLive || !activeConversationId || streaming) return;
    let cancelled = false;
    const reattachConversationId = activeConversationId;

    const attachRecoverableRuns = async () => {
      const missingRunIdMessages = messages.filter((m) => {
        if (m.role !== 'assistant' || m.runId) return false;
        if (isProgrammaticBrandExtractionStatusMessage(m, currentProject.metadata)) return false;
        return isActiveRunStatus(m.runStatus);
      });
      const activeRuns = missingRunIdMessages.length > 0
        ? await listActiveChatRuns(
            project.id,
            reattachConversationId,
            projectRunWorkspaceContext,
          )
        : [];
      const historicalRuns = missingRunIdMessages.length > 0
        ? (await listProjectRuns(projectRunWorkspaceContext)).filter(
            (run) => run.projectId === project.id && run.conversationId === reattachConversationId,
          )
        : [];
      if (cancelled) return;
      const activeByMessage = new Map(
        activeRuns
          .filter((run) => run.assistantMessageId)
          .map((run) => [run.assistantMessageId!, run]),
      );
      const historicalByMessage = new Map(
        historicalRuns
          .filter((run) => run.assistantMessageId)
          .map((run) => [run.assistantMessageId!, run]),
      );

      for (const message of messages) {
        if (cancelled) return;
        if (message.role !== 'assistant') continue;

        // A message whose run_status was spuriously written as 'failed' before
        // the page reloaded (e.g. the SSE reconnect fallback fired while the
        // daemon run was still in flight) must still be reattached when the
        // actual daemon run succeeded.  Detect this by checking for a 'failed'
        // message that has a runId but no content and no produced files — the
        // daemon's authoritative status is fetched below and the message is
        // updated to reflect it.
        //
        // NOTE: `spuriouslyFailedPending` is kept separate from the other two
        // branches because the recovery action is gated on the fetched daemon
        // status; genuine failures (onError of a live stream) must not enter
        // the reattach path and must never have their persisted failure context
        // cleared or their resumable flag overwritten.
        const spuriouslyFailedPending =
          message.runStatus === 'failed' &&
          !!message.runId &&
          !message.content &&
          !(message.producedFiles?.length);
        const recoverableGenericDisconnectFailed =
          message.runStatus === 'failed' &&
          !!message.runId &&
          hasGenericDisconnectFailureEvent(message);
        const replayingTerminalRun =
          shouldReplayTerminalRunMessage(message) || spuriouslyFailedPending;
        const needsReplayForMessage =
          isActiveRunStatus(message.runStatus) ||
          replayingTerminalRun ||
          spuriouslyFailedPending ||
          recoverableGenericDisconnectFailed;
        // A predecessor can be persisted as physically succeeded immediately
        // before the logical task advances. Probe daemon task truth even when
        // this row otherwise looks terminal; completed task rows bail out
        // below without replaying their final Run again.
        const needsTaskProjectionProbe = Boolean(
          message.strategyTaskExecutionId
          && message.runId
          && message.runStatus === 'succeeded',
        );
        const needsFullReplay = needsReplayForMessage || needsTaskProjectionProbe;
        if (!needsFullReplay) continue;
        const fallbackRun = !message.runId
          ? activeByMessage.get(message.id) ?? historicalByMessage.get(message.id) ?? null
          : null;
        const runId = message.runId ?? fallbackRun?.id;
        // Self-heal phantom 'running' rows: when the message has no runId
        // and the daemon has no active run mapped to it, the original send
        // POST was lost (daemon restart mid-flight, the user navigated
        // away before /api/runs returned, or a network blip). Leaving the
        // message as 'running' is what produces the "Waiting for first
        // output — Working 24m+" UI the user reported. Mark it failed so
        // the composer is interactive again and the user can re-send.
        if (!runId) {
          if (isProgrammaticBrandExtractionStatusMessage(message, currentProject.metadata)) {
            continue;
          }
          updateMessageById(
            message.id,
            (prev) => ({
              ...prev,
              runStatus: 'failed',
              endedAt: prev.endedAt ?? Date.now(),
            }),
            true,
          );
          continue;
        }
        if (finalizingLocalRunIdsRef.current.has(runId)) continue;
        if (reattachControllersRef.current.has(runId)) continue;
        if (completedReattachRunsRef.current.has(runId)) continue;
        const genericDisconnectBackoffUntil =
          genericDisconnectBackoffUntilRef.current.get(runId) ?? 0;
        if (genericDisconnectBackoffUntil > Date.now()) continue;
        genericDisconnectBackoffUntilRef.current.delete(runId);

        if (fallbackRun && !message.runId) {
          updateMessageById(
            message.id,
            (prev) => ({ ...prev, runId, runStatus: fallbackRun.status }),
            true,
          );
        }

        const physicalStatus = fallbackRun
          ?? await fetchChatRunStatus(runId, projectRunWorkspaceContext);
        if (cancelled) return;
        if (!physicalStatus) {
          // `fetchChatRunStatus` returns null on ANY non-OK response or fetch
          // exception (providers/daemon.ts:686), not only when the daemon has
          // permanently forgotten the run.  For a spuriously-failed pending
          // message we must keep this path retryable: a transient network or
          // daemon hiccup during reload must not permanently suppress the
          // reattach attempt for the rest of the session.
          //
          // Transient null-status retries are bounded; after MAX_TRANSIENT_RETRIES
          // we treat the absence as authoritative completion to avoid spinning.
          // Timers are tracked in transientRetryTimersRef and cleared on cleanup.
          //
          // For other message states (phantom running rows with no runId),
          // fall through to the original mark-failed behaviour and seal the
          // runId so we don't loop indefinitely.
          if (spuriouslyFailedPending) {
            const attempts = transientFailedRetriesRef.current.get(runId) ?? 0;
            if (attempts >= MAX_TRANSIENT_RETRIES) {
              // Cap reached — treat as authoritative completion so we stop retrying.
              // Clear the Map entry so it doesn't accumulate stale entries.
              transientFailedRetriesRef.current.delete(runId);
              genericDisconnectRetriesRef.current.delete(runId);
              completedReattachRunsRef.current.add(runId);
            } else {
              transientFailedRetriesRef.current.set(runId, attempts + 1);
              const handle = setTimeout(() => {
                transientRetryTimersRef.current.delete(handle);
                setRecoveryTick((t) => t + 1);
              }, 3000);
              transientRetryTimersRef.current.add(handle);
            }
          } else {
            updateMessageById(
              message.id,
              (prev) => ({ ...prev, runStatus: 'failed', endedAt: prev.endedAt ?? Date.now() }),
              true,
            );
            completedReattachRunsRef.current.add(runId);
          }
          continue;
        }
        const projectedActiveRunId = physicalStatus.strategyTask?.activeRunId;
        const taskRunAdvanced = Boolean(
          projectedActiveRunId
          && projectedActiveRunId !== runId,
        );
        const reattachRunId = taskRunAdvanced && projectedActiveRunId
          ? projectedActiveRunId
          : runId;
        const projectedTaskStatus: ChatMessage['runStatus'] =
          physicalStatus.strategyTask?.terminal === true
            ? physicalStatus.strategyTask.outcome === 'canceled'
              ? 'canceled'
              : physicalStatus.strategyTask.outcome === 'blocked'
                ? 'failed'
                : 'succeeded'
            : 'running';
        // A crash may persist the predecessor Run after the daemon has already
        // advanced the logical task. Treat the daemon projection as the
        // subscription truth: the predecessor's physical `succeeded` status
        // is not the user task terminal state.
        const status = taskRunAdvanced
          ? {
              ...physicalStatus,
              id: reattachRunId,
              status: projectedTaskStatus,
            }
          : physicalStatus;
        if (
          taskRunAdvanced
          && (
            finalizingLocalRunIdsRef.current.has(reattachRunId)
            || reattachControllersRef.current.has(reattachRunId)
            || completedReattachRunsRef.current.has(reattachRunId)
          )
        ) {
          continue;
        }
        if (
          needsTaskProjectionProbe
          && !needsReplayForMessage
          && !taskRunAdvanced
          && (!status.strategyTask || status.strategyTask.terminal)
        ) {
          completedReattachRunsRef.current.add(runId);
          continue;
        }
        if (status.strategyTask?.taskExecutionId) {
          // A blocked verdict is stamped alongside the task handle so the
          // turn's question form stays terminated after a reload.
          const settledFields = strategySettledMessageFields(status.strategyTask);
          updateMessageById(
            message.id,
            (prev) => ({
              ...prev,
              strategyTaskExecutionId: status.strategyTask!.taskExecutionId,
              ...(settledFields ?? {}),
            }),
            true,
          );
        }
        // When the daemon authoritative status is 'failed', the run ended in a
        // genuine failure.  For spuriously-failed pending messages this means
        // the client-side heuristic was wrong — the daemon did not succeed.
        // Leave the message alone so its persisted error content/events/producedFiles
        // survive, but still apply the daemon's authoritative `resumable` flag so
        // ChatPane's Continue affordance reflects the daemon's view after a reload.
        if (spuriouslyFailedPending && status.status === 'failed') {
          if (typeof status.resumable !== 'undefined') {
            updateMessageById(
              message.id,
              (prev) => ({ ...prev, resumable: status.resumable }),
              true,
            );
          }
          // Clear stale retry count — this run is authoritatively done.
          transientFailedRetriesRef.current.delete(runId);
          genericDisconnectRetriesRef.current.delete(runId);
          genericDisconnectBackoffUntilRef.current.delete(runId);
          completedReattachRunsRef.current.add(runId);
          continue;
        }
        if (spuriouslyFailedPending && status.status === 'canceled') {
          setError(null);
          // Route through the shared invariant helper: `status` is already
          // terminal here, so this resolves to `status.updatedAt` directly.
          const endedAt = await resolveTerminalEndedAt(
            runId,
            status,
            projectRunWorkspaceContext,
          );
          updateMessageById(
            message.id,
            (prev) => ({
              ...prev,
              runStatus: 'canceled',
              endedAt,
              ...(status.resumable !== undefined ? { resumable: status.resumable } : {}),
            }),
            true,
          );
          transientFailedRetriesRef.current.delete(runId);
          genericDisconnectRetriesRef.current.delete(runId);
          genericDisconnectBackoffUntilRef.current.delete(runId);
          completedReattachRunsRef.current.add(runId);
          continue;
        }
        if (spuriouslyFailedPending && status.status === 'succeeded') {
          setError(null);
          transientFailedRetriesRef.current.delete(runId);
          genericDisconnectRetriesRef.current.delete(runId);
          genericDisconnectBackoffUntilRef.current.delete(runId);
        }
        if (!(spuriouslyFailedPending && status.status === 'succeeded')) {
          updateMessageById(
            message.id,
            (prev) => ({
              ...prev,
              runStatus: status.status,
              ...(status.resumable !== undefined ? { resumable: status.resumable } : {}),
            }),
            true,
          );
        }

        if (shouldReplayTerminalRunMessage(message) && !taskRunAdvanced) {
          const replayedContent = textContentFromAgentEvents(message.events);
          if (replayedContent.trim().length > 0) {
            const parser = createArtifactParser();
            let parsedArtifact: Artifact | null = null;
            let liveHtml = '';
            for (const ev of [...parser.feed(replayedContent), ...parser.flush()]) {
              if (ev.type === 'artifact:start') {
                liveHtml = '';
                parsedArtifact = {
                  identifier: ev.identifier,
                  artifactType: ev.artifactType,
                  title: ev.title,
                  html: '',
                };
                setArtifact(parsedArtifact);
              } else if (ev.type === 'artifact:chunk') {
                liveHtml += ev.delta;
                parsedArtifact = artifactWithHtml(parsedArtifact, ev.identifier, liveHtml);
                setArtifact((prev) =>
                  artifactWithHtml(prev, ev.identifier, liveHtml),
                );
              } else if (ev.type === 'artifact:end') {
                parsedArtifact = artifactWithHtml(parsedArtifact, ev.identifier, ev.fullContent);
                setArtifact((prev) =>
                  prev ? artifactWithHtml(prev, ev.identifier, ev.fullContent) : null,
                );
              }
            }

            // Legacy rows persisted before `endedAt` existed reach this
            // branch with no stored `endedAt` at all — fall back to the
            // daemon's authoritative terminal timestamp (already fetched
            // above as `status`) rather than the reload's wall-clock time.
            const legacyReplayEndedAt = await resolveTerminalEndedAt(
              runId,
              status,
              projectRunWorkspaceContext,
            );
            updateMessageById(
              message.id,
              (prev) => ({
                ...prev,
                content: replayedContent,
                runStatus: resolveSucceededRunStatus(prev.runStatus),
                endedAt: prev.endedAt ?? legacyReplayEndedAt,
              }),
              true,
              { telemetryFinalized: true },
            );

            let nextFiles = excludeGitInputs(await refreshProjectFiles(), status.gitInputPaths);
            const beforeFileNames = new Set(
              message.preTurnFileNames ?? nextFiles.map((f) => f.name),
            );
            const artifactToPersist = parsedArtifact?.html
              ? parsedArtifact
              : artifactFromStandaloneHtml(replayedContent);
            let recoveredExistingArtifact: ProjectFile | null = null;
            let artifactPersistenceSucceeded = false;
            let artifactPersistenceError: string | undefined;
            if (artifactToPersist?.html) {
              const producedBeforeFallback = computeProducedFiles(beforeFileNames, nextFiles) ?? [];
              const runStartedAt = status.createdAt || message.startedAt || message.createdAt;
              recoveredExistingArtifact =
                await findSameTurnWriteForRecoveredArtifact({
                  artifact: artifactToPersist,
                  sourceText: replayedContent,
                  producedFiles: producedBeforeFallback,
                  readProjectText: readProjectHtml,
                }) ??
                findExistingArtifactProjectFile(
                  artifactToPersist,
                  nextFiles,
                  { minMtime: runStartedAt },
                );
              if (recoveredExistingArtifact) {
                artifactPersistenceSucceeded = true;
                savedArtifactRef.current = recoveredExistingArtifact.name;
                requestOpenFile(recoveredExistingArtifact.name);
              } else {
                savedArtifactRef.current = null;
                const persistence = await persistArtifact(
                  artifactToPersist,
                  nextFiles,
                  replayedContent,
                  { pointerMinMtime: runStartedAt },
                );
                if (persistence.ok) artifactPersistenceSucceeded = true;
                else artifactPersistenceError = persistence.error;
                nextFiles = excludeGitInputs(await refreshProjectFiles(), status.gitInputPaths);
              }
            }
            const diff = computeProducedFiles(
              beforeFileNames,
              nextFiles,
              status.artifactPaths,
              project.id,
              projectDetail.resolvedDir,
            ) ?? [];
            const produced = mergeRecoveredArtifact(diff, recoveredExistingArtifact);
            const touchedFilePaths = extractTouchedFilePathsFromEvents(message.events);
            const traceObjectFiles = mergeRecoveredTraceObjectFile(
              computeTraceObjectFiles(
                beforeFileNames,
                nextFiles,
                [...touchedFilePaths, ...(status.artifactPaths ?? [])],
                project.id,
                projectDetail.resolvedDir,
              ) ?? [],
              recoveredExistingArtifact,
            );
            const producedArtifactToOpen = selectAutoOpenTurnArtifact(produced, nextFiles, {
              ...autoOpenArtifactOptions,
              turnStartedAt: status.createdAt || message.startedAt || message.createdAt || null,
              turnEndedAt: message.endedAt || legacyReplayEndedAt || null,
              agentTouchedFileNames: resolveAgentTouchedFileNames(
                [...touchedFilePaths, ...(status.artifactPaths ?? [])],
                nextFiles,
                project.id,
                projectDetail.resolvedDir,
              ),
            });
            if (producedArtifactToOpen) requestOpenFile(producedArtifactToOpen);
            const deliveryOutcome = resolveDesignDeliveryOutcome({
              sessionMode: message.sessionMode,
              runStatus: 'succeeded',
              content: replayedContent,
              events: message.events,
              producedFileCount: produced.length,
              traceObjectFileCount: traceObjectFiles.length,
              artifactCount: status.artifactCount,
              persistenceSucceeded: artifactPersistenceSucceeded,
              persistenceFailed: artifactPersistenceError !== undefined,
            });
            updateMessageById(
              message.id,
              (prev) =>
                applyDesignDeliveryOutcome(
                  {
                    ...prev,
                    content: replayedContent,
                    producedFiles: produced,
                    traceObjectFiles,
                  },
                  deliveryOutcome,
                  artifactPersistenceError,
                ),
              true,
              { telemetryFinalized: true },
            );
            if (deliveryOutcome === 'no_result' || deliveryOutcome === 'delivery_failed') {
              setError(artifactPersistenceError ?? DESIGN_RESULT_MISSING_DETAIL);
            }

            // Clear stale retry count for successfully recovered run.
            transientFailedRetriesRef.current.delete(runId);
            genericDisconnectRetriesRef.current.delete(runId);
            completedReattachRunsRef.current.add(runId);
            onProjectsRefresh();
            continue;
          }
        }

        const controller = new AbortController();
        const cancelController = new AbortController();
        const ownedReattachRunIds = new Set<string>();
        const claimReattachRun = (claimedRunId: string) => {
          ownedReattachRunIds.add(claimedRunId);
          reattachControllersRef.current.set(claimedRunId, controller);
          reattachCancelControllersRef.current.set(claimedRunId, cancelController);
        };
        const releaseReattachRuns = () => {
          for (const claimedRunId of ownedReattachRunIds) {
            if (reattachControllersRef.current.get(claimedRunId) === controller) {
              reattachControllersRef.current.delete(claimedRunId);
            }
            if (reattachCancelControllersRef.current.get(claimedRunId) === cancelController) {
              reattachCancelControllersRef.current.delete(claimedRunId);
            }
          }
        };
        const completeReattachRuns = () => {
          for (const claimedRunId of ownedReattachRunIds) {
            completedReattachRunsRef.current.add(claimedRunId);
          }
        };
        claimReattachRun(runId);
        claimReattachRun(reattachRunId);
        let activeReattachRunId = reattachRunId;
        if (taskRunAdvanced) {
          updateMessageById(
            message.id,
            (prev) => ({
              ...prev,
              runId: reattachRunId,
              runStatus: status.status,
              lastRunEventId: undefined,
              strategyTaskPrefixLength: message.content.length,
              strategyTaskPrefixEventCount: message.events?.length ?? 0,
              ...(status.strategyTask?.taskExecutionId
                ? { strategyTaskExecutionId: status.strategyTask.taskExecutionId }
                : {}),
            }),
            true,
          );
        }
        if (!isTerminalRunStatus(status.status)) {
          abortRef.current = controller;
          cancelRef.current = cancelController;
          markStreamingConversation(reattachConversationId);
        }
        // Only blank content/events/producedFiles when the daemon confirms the run
        // is still recoverable (queued/running/succeeded).  A genuinely failed run
        // already carries diagnostic information in `events`; clearing it before
        // re-running the reattach path would erase the error context and loop the
        // message through reattach even when the daemon still reports `failed`.
        const daemonStatusIsRecoverable =
          status.status === 'queued' ||
          status.status === 'running' ||
          status.status === 'succeeded';
        const taskPrefixLength = taskRunAdvanced
          ? message.content.length
          : Math.max(0, message.strategyTaskPrefixLength ?? 0);
        const taskPrefixEventCount = taskRunAdvanced
          ? message.events?.length ?? 0
          : Math.max(0, message.strategyTaskPrefixEventCount ?? 0);
        const preserveTaskPrefix = needsFullReplay && taskPrefixLength > 0;
        const preservedTaskPrefixContent = preserveTaskPrefix
          ? message.content.slice(0, taskPrefixLength)
          : '';
        const preservedTaskPrefixEvents = preserveTaskPrefix
          ? [...(message.events ?? []).slice(0, taskPrefixEventCount)]
          : [];
        if (needsFullReplay && daemonStatusIsRecoverable) {
          updateMessageById(
            message.id,
            // Clear endedAt only for spuriously-failed pending messages so the
            // replay finalizers stamp Date.now() on real completion instead of
            // preserving the SSE-disconnect timestamp that onError set when the
            // browser-side reconnect loop gave up.  Already-succeeded rows
            // reaching needsFullReplay via shouldReplayTerminalRunMessage must
            // keep their original terminal timestamp; resetting it here causes
            // prev.endedAt ?? Date.now() to re-stamp to reload time and drifts
            // persisted run durations forward.
            (prev) => ({
              ...prev,
              content: preservedTaskPrefixContent,
              events: preservedTaskPrefixEvents,
              producedFiles: undefined,
              ...(spuriouslyFailedPending ? { endedAt: undefined } : {}),
            }),
            true,
          );
          // When the failed-message recovery moves back to running/succeeded,
          // clear any stale "daemon stream disconnected" error banner that the
          // original onError path may have set, so the chat does not show a
          // stale error after the reattach succeeds.
          setError(null);
        }

        let persistTimer: ReturnType<typeof setTimeout> | null = null;
        const persistSoon = () => {
          if (persistTimer) return;
          persistTimer = scheduleProjectTimeout(() => {
            persistTimer = null;
            persistMessageById(message.id);
          }, 500);
        };
        const persistNow = (options?: SaveMessageOptions) => {
          if (persistTimer) {
            clearProjectTimeout(persistTimer);
            persistTimer = null;
          }
          textBuffer.flush();
          persistMessageById(message.id, options);
        };
        const parser = createArtifactParser();
        let parsedArtifact: Artifact | null = null;
        let liveHtml = '';
        let replayedContent = needsFullReplay
          ? preserveTaskPrefix
            ? preservedTaskPrefixContent
            : ''
          : message.content;
        let replayedEvents: AgentEvent[] = needsFullReplay
          ? preserveTaskPrefix
            ? preservedTaskPrefixEvents
            : []
          : [...(message.events ?? [])];
        let daemonArtifactCount = status.artifactCount;
        let latestReattachRunStatus: ChatMessage['runStatus'] = status.status;
        let authoritativeReattachArtifactPaths = status.artifactPaths;
        let reattachGitInputPaths = status.gitInputPaths;
        const applyContentDelta = (delta: string) => {
          for (const ev of parser.feed(delta)) {
            if (ev.type === 'artifact:start') {
              liveHtml = '';
              parsedArtifact = {
                identifier: ev.identifier,
                artifactType: ev.artifactType,
                title: ev.title,
                html: '',
              };
              setArtifact(parsedArtifact);
            } else if (ev.type === 'artifact:chunk') {
              liveHtml += ev.delta;
              parsedArtifact = parsedArtifact
                ? { ...parsedArtifact, html: liveHtml }
                : {
                    identifier: ev.identifier,
                    title: '',
                    html: liveHtml,
                  };
              setArtifact((prev) =>
                prev
                  ? { ...prev, html: liveHtml }
                  : {
                      identifier: ev.identifier,
                      title: '',
                      html: liveHtml,
                    },
              );
            } else if (ev.type === 'artifact:end') {
              parsedArtifact = parsedArtifact
                ? { ...parsedArtifact, html: ev.fullContent }
                : {
                    identifier: ev.identifier,
                    title: '',
                    html: ev.fullContent,
                  };
              setArtifact((prev) => (prev ? { ...prev, html: ev.fullContent } : null));
            }
          }
        };
        if (!needsFullReplay && message.content) {
          applyContentDelta(message.content);
        }
        const textBuffer = createBufferedTextUpdates({
          updateMessage: (updater) => updateMessageById(message.id, updater),
          persistSoon,
          flushAndPersistNow: () => persistNow({ keepalive: true }),
          onContentDelta: applyContentDelta,
        });
        reattachTextBuffersRef.current.add(textBuffer);
        const unregisterTextBuffer = () => {
          reattachTextBuffersRef.current.delete(textBuffer);
        };

        const shouldPublishRunFinishedEvent =
          isActiveRunStatus(message.runStatus)
          || isActiveRunStatus(status.status)
          || spuriouslyFailedPending
          || recoverableGenericDisconnectFailed;
        void reattachDaemonRun({
          agentId: message.agentId,
          runId: reattachRunId,
          projectId: project.id,
          conversationId: reattachConversationId,
          workspaceContext: projectRunWorkspaceContext,
          signal: controller.signal,
          cancelSignal: cancelController.signal,
          initialLastEventId:
            needsFullReplay || taskRunAdvanced ? null : message.lastRunEventId ?? null,
          publishRunFinishedEvent: shouldPublishRunFinishedEvent,
          onArtifactPaths: (paths, inputs) => {
            authoritativeReattachArtifactPaths = paths;
            reattachGitInputPaths = inputs;
          },
          onProjectGitWorktreeInitialization: (
            diagnostic: ProjectGitWorktreeInitializationDiagnostic,
          ) => {
            handleProjectGitWorktreeInitialization(
              diagnostic,
              reattachConversationId,
            );
          },
          onStrategyTaskSettled: (strategyTask) => {
            const settledFields = strategySettledMessageFields(strategyTask);
            if (!settledFields) return;
            updateMessageById(
              message.id,
              (prev) => ({ ...prev, ...settledFields }),
              true,
            );
          },
          onRunCreated: (nextRunId, strategyTask) => {
            activeReattachRunId = nextRunId;
            claimReattachRun(nextRunId);
            textBuffer.flush();
            updateMessageById(
              message.id,
              (prev) => ({
                ...prev,
                runId: nextRunId,
                runStatus: 'running',
                lastRunEventId: undefined,
                strategyTaskPrefixLength: replayedContent.length,
                strategyTaskPrefixEventCount: replayedEvents.length,
                ...(strategyTask?.taskExecutionId
                  ? { strategyTaskExecutionId: strategyTask.taskExecutionId }
                  : {}),
              }),
              true,
            );
          },
          handlers: {
            onDelta: (delta) => {
              // First payload from the resumed stream is real recovery — the daemon is
              // sending data, not just answering REST status probes.  Reset the
              // transient retry budgets so a future disconnect starts from zero, but
              // only on genuine stream progress (not on a status fetch or queued→running
              // transition). Terminal replay recovery is the exception: if a
              // replay-only reconnect delivers partial output and then disconnects
              // again, we must preserve the generic-disconnect retry budget long
              // enough to status-probe and force a clean full replay instead of
              // persisting that truncated transcript.
              transientFailedRetriesRef.current.delete(runId);
              if (!(replayingTerminalRun && !(message.producedFiles?.length))) {
                genericDisconnectRetriesRef.current.delete(runId);
              }
              genericDisconnectBackoffUntilRef.current.delete(runId);
              replayedContent += delta;
              textBuffer.appendContent(delta);
            },
            onAgentEvent: (ev) => {
              transientFailedRetriesRef.current.delete(runId);
              if (!(replayingTerminalRun && !(message.producedFiles?.length))) {
                genericDisconnectRetriesRef.current.delete(runId);
              }
              genericDisconnectBackoffUntilRef.current.delete(runId);
              replayedEvents = appendCoalescedAgentEvent(replayedEvents, ev);
              textBuffer.appendEvent(ev);
            },
            onArtifactCount: (count) => {
              daemonArtifactCount = count;
            },
            onDone: async () => {
              clearProjectGitWorktreeInitialization(activeReattachRunId);
              // A reattached run interrupted by a "send now" still receives a
              // late onDone from the daemon. Decide ownership first, then bail
              // BEFORE any current-run side effect (committing buffered text,
              // repainting the artifact preview via setArtifact, re-finalizing
              // the message) — only release this run's bookkeeping. See the
              // streamViaDaemon onDone for the ownership rationale.
              const runMayFinalize =
                !supersededRunsRef.current.has(controller);
              if (runMayFinalize) textBuffer.flush();
              textBuffer.cancel();
              unregisterTextBuffer();
              // Clear stale retry count for successfully recovered run.
              transientFailedRetriesRef.current.delete(runId);
              genericDisconnectRetriesRef.current.delete(runId);
              completeReattachRuns();
              releaseReattachRuns();
              clearCurrentRunStreamingMarker(reattachConversationId, controller, cancelController);
              // Clear any stale error banner set by the original onError path
              // (e.g. "daemon stream disconnected") so the chat does not show it
              // after the spuriously-failed message reattaches and succeeds.
              if (runMayFinalize && spuriouslyFailedPending) setError(null);
              if (!runMayFinalize) return;
              for (const ev of parser.flush()) {
                if (ev.type === 'artifact:end') {
                  parsedArtifact = parsedArtifact
                    ? { ...parsedArtifact, html: ev.fullContent }
                    : {
                        identifier: ev.identifier,
                        title: '',
                        html: ev.fullContent,
                      };
                  setArtifact((prev) => (prev ? { ...prev, html: ev.fullContent } : null));
                }
              }
              // `status` is the pre-reattach snapshot fetched before
              // reattachDaemonRun started — on a reload-while-running it is
              // still 'running' (a near-run-start heartbeat), not the
              // daemon's terminal time. Re-probe now, at the end of
              // recovery, for the authoritative terminal `updatedAt`.
              const endedAt = await resolveTerminalEndedAt(
                activeReattachRunId,
                activeReattachRunId === runId ? status : null,
                projectRunWorkspaceContext,
              );
              updateMessageById(
                message.id,
                (prev) => ({
                  ...prev,
                  content: needsFullReplay ? replayedContent : prev.content,
                  events: needsFullReplay ? replayedEvents : prev.events,
                  runStatus:
                    latestReattachRunStatus === 'canceled' ? 'canceled' : 'succeeded',
                  endedAt,
                }),
                true,
                latestReattachRunStatus === 'canceled'
                  ? { telemetryFinalized: true }
                  : undefined,
              );
              if (latestReattachRunStatus === 'canceled') return;
              void (async () => {
                const preTurn = message.preTurnFileNames;
                let nextFiles = excludeGitInputs(await refreshProjectFiles(), reattachGitInputPaths);
                let artifactPersistenceSucceeded = false;
                let artifactPersistenceError: string | undefined;
                // Use the turn-start snapshot when available so reload
                // recovers files produced before the artifact write too;
                // fall back to the current list for legacy messages.
                const beforeFileNames = new Set(preTurn ?? nextFiles.map((f) => f.name));
                let recoveredExistingArtifact: ProjectFile | null = null;
                const artifactToPersist = parsedArtifact?.html
                  ? parsedArtifact
                  : artifactFromStandaloneHtml(replayedContent);
                if (artifactToPersist?.html) {
                  const producedBeforeFallback = computeProducedFiles(beforeFileNames, nextFiles) ?? [];
                  const runStartedAt = status.createdAt || message.startedAt || message.createdAt;
                  recoveredExistingArtifact =
                    await findSameTurnWriteForRecoveredArtifact({
                      artifact: artifactToPersist,
                      sourceText: replayedContent,
                      producedFiles: producedBeforeFallback,
                      readProjectText: readProjectHtml,
                    }) ??
                    findExistingArtifactProjectFile(
                      artifactToPersist,
                      nextFiles,
                      { minMtime: runStartedAt },
                    );
                  if (recoveredExistingArtifact) {
                    artifactPersistenceSucceeded = true;
                    savedArtifactRef.current = recoveredExistingArtifact.name;
                    requestOpenFile(recoveredExistingArtifact.name);
                  } else {
                    savedArtifactRef.current = null;
                    const persistence = await persistArtifact(
                      artifactToPersist,
                      nextFiles,
                      replayedContent,
                      { pointerMinMtime: runStartedAt },
                    );
                    if (persistence.ok) artifactPersistenceSucceeded = true;
                    else artifactPersistenceError = persistence.error;
                    nextFiles = excludeGitInputs(await refreshProjectFiles(), reattachGitInputPaths);
                  }
                }
                const diff = computeProducedFiles(
                  beforeFileNames,
                  nextFiles,
                  authoritativeReattachArtifactPaths,
                  project.id,
                  projectDetail.resolvedDir,
                ) ?? [];
                const produced = mergeRecoveredArtifact(diff, recoveredExistingArtifact);
                const touchedFilePaths = extractTouchedFilePathsFromEvents(
                  needsFullReplay ? replayedEvents : message.events,
                );
                const traceObjectFiles = mergeRecoveredTraceObjectFile(
                  computeTraceObjectFiles(
                    beforeFileNames,
                    nextFiles,
                    [
                      ...touchedFilePaths,
                      ...(authoritativeReattachArtifactPaths ?? []),
                    ],
                    project.id,
                    projectDetail.resolvedDir,
                  ) ?? [],
                  recoveredExistingArtifact,
                );
                const producedArtifactToOpen = selectAutoOpenTurnArtifact(produced, nextFiles, {
                  ...autoOpenArtifactOptions,
                  turnStartedAt: status.createdAt || message.startedAt || message.createdAt || null,
                  turnEndedAt: endedAt ?? null,
                  agentTouchedFileNames: resolveAgentTouchedFileNames(
                    [
                      ...touchedFilePaths,
                      ...(authoritativeReattachArtifactPaths ?? []),
                    ],
                    nextFiles,
                    project.id,
                    projectDetail.resolvedDir,
                  ),
                });
                if (producedArtifactToOpen) requestOpenFile(producedArtifactToOpen);
                const deliveryContent = needsFullReplay ? replayedContent : message.content;
                const deliveryEvents = needsFullReplay ? replayedEvents : message.events;
                const deliveryOutcome = resolveDesignDeliveryOutcome({
                  sessionMode: message.sessionMode,
                  runStatus: 'succeeded',
                  content: deliveryContent,
                  events: deliveryEvents,
                  producedFileCount: produced.length,
                  traceObjectFileCount: traceObjectFiles.length,
                  artifactCount: daemonArtifactCount,
                  persistenceSucceeded: artifactPersistenceSucceeded,
                  persistenceFailed: artifactPersistenceError !== undefined,
                });
                updateMessageById(
                  message.id,
                  (prev) =>
                    applyDesignDeliveryOutcome(
                      {
                        ...prev,
                        content: deliveryContent,
                        events: deliveryEvents,
                        producedFiles: produced,
                        traceObjectFiles,
                      },
                      deliveryOutcome,
                      artifactPersistenceError,
                    ),
                  true,
                  { telemetryFinalized: true },
                );
                if (deliveryOutcome === 'no_result' || deliveryOutcome === 'delivery_failed') {
                  setError(artifactPersistenceError ?? DESIGN_RESULT_MISSING_DETAIL);
                }

              })();
              onProjectsRefresh();
            },
            onError: async (err) => {
              clearProjectGitWorktreeInitialization(activeReattachRunId);
              const errorCode = (err as Error & { code?: string }).code;
              const resumable = (err as Error & { resumable?: boolean }).resumable === true;
              let skipFinalPersistNow = false;
              let retryFullReplayAfterCleanup = false;
              const genericDisconnect = isGenericDaemonDisconnect(err);
              const failure = runFailureFieldsFromError(err);
              // A superseded reattached run must not paint a global failure
              // banner or re-finalize its message over the replacement run.
              const runMayFinalize =
                !supersededRunsRef.current.has(controller);
              textBuffer.flush();
              textBuffer.cancel();
              unregisterTextBuffer();
              if (runMayFinalize) {
                setRunError(err.message, message.id);
                appendAssistantErrorEvent(message.id, err.message, errorCode, failure);
                updateMessageById(
                  message.id,
                  (prev) => ({
                    ...prev,
                    runStatus: 'failed',
                    endedAt: prev.endedAt ?? Date.now(),
                    resumable,
                  }),
                  true,
                );
                if (!genericDisconnect && artifactFromRecoverableSourceText(replayedContent)) {
                  void (async () => {
                    if (recoveredArtifactMessagesRef.current.has(message.id)) return;
                    const latestRunStatus = await fetchChatRunStatus(
                      runId,
                      projectRunWorkspaceContext,
                    ).catch(() => null);
                    const artifactToPersist = parsedArtifact?.html
                      ? parsedArtifact
                      : artifactFromStandaloneHtml(replayedContent);
                    if (!artifactToPersist?.html) return;
                    const gitInputs = latestRunStatus?.gitInputPaths ?? reattachGitInputPaths;
                    let nextFiles = excludeGitInputs(await refreshProjectFiles(), gitInputs);
                    const beforeFileNames = new Set(
                      message.preTurnFileNames ?? nextFiles.map((f) => f.name),
                    );
                    const runStartedAt =
                      latestRunStatus?.createdAt || message.startedAt || message.createdAt;
                    const producedBeforeFallback = computeProducedFiles(beforeFileNames, nextFiles) ?? [];
                    let recoveredExistingArtifact =
                      await findSameTurnWriteForRecoveredArtifact({
                        artifact: artifactToPersist,
                        sourceText: replayedContent,
                        producedFiles: producedBeforeFallback,
                        readProjectText: readProjectHtml,
                      }) ??
                      findExistingArtifactProjectFile(
                        artifactToPersist,
                        nextFiles,
                        { minMtime: runStartedAt },
                      );
                    if (recoveredExistingArtifact) {
                      savedArtifactRef.current = recoveredExistingArtifact.name;
                      requestOpenFile(recoveredExistingArtifact.name);
                    } else {
                      savedArtifactRef.current = null;
                      await persistArtifact(
                        artifactToPersist,
                        nextFiles,
                        replayedContent,
                        { pointerMinMtime: runStartedAt },
                      );
                      nextFiles = excludeGitInputs(await refreshProjectFiles(), gitInputs);
                      recoveredExistingArtifact = findExistingArtifactProjectFile(
                        artifactToPersist,
                        nextFiles,
                        { minMtime: runStartedAt },
                      );
                    }
                    const diff = computeProducedFiles(beforeFileNames, nextFiles) ?? [];
                    const produced = mergeRecoveredArtifact(diff, recoveredExistingArtifact);
                    if (produced.length > 0) {
                      recoveredArtifactMessagesRef.current.add(message.id);
                    }
                    const producedArtifactToOpen = selectAutoOpenProducedArtifact(produced, autoOpenArtifactOptions);
                    if (producedArtifactToOpen) requestOpenFile(producedArtifactToOpen);
                    if (latestRunStatus?.status === 'succeeded') setError(null);
                    if (
                      shouldPublishRunFinishedEvent
                      && latestRunStatus?.status === 'succeeded'
                      && latestRunStatus.agentId === 'amr'
                      && typeof latestRunStatus.artifactCount === 'number'
                    ) {
                      publishDaemonRunFinishedEvent({
                        agentId: latestRunStatus.agentId,
                        runId,
                        projectId: project.id,
                        conversationId: reattachConversationId,
                        result: 'success',
                        artifactCount: latestRunStatus.artifactCount,
                      });
                    }
                    // Unlike the recoverArtifacts sibling below, this row's
                    // endedAt was already stamped synchronously above (~4041)
                    // at disconnect time — `prev.endedAt` is never null here,
                    // so a `prev.endedAt ?? ...` fallback would never fire.
                    // Overwrite it, but ONLY when the daemon just confirmed
                    // succeeded (the same condition gating the runStatus
                    // upgrade below) — `latestRunStatus` is already the fresh,
                    // confirmed-terminal probe from above, so its `updatedAt`
                    // is authoritative directly, with no extra re-probe.
                    // Otherwise this row is still not terminal and must keep
                    // its existing endedAt.
                    updateMessageById(
                      message.id,
                      (prev) => ({
                        ...prev,
                        content: replayedContent,
                        producedFiles: produced.length > 0 ? produced : prev.producedFiles,
                        resultDeliveryState:
                          produced.length > 0 ? 'delivered' : prev.resultDeliveryState,
                        runStatus: latestRunStatus?.status === 'succeeded' ? 'succeeded' : prev.runStatus,
                        endedAt:
                          latestRunStatus?.status === 'succeeded'
                            ? latestRunStatus.updatedAt
                            : prev.endedAt,
                      }),
                      true,
                      { telemetryFinalized: true },
                    );

                    onProjectsRefresh();
                  })();
                }
              }
              // Clear stale retry count for the run.  Generic disconnects
              // (browser SSE reconnect-budget exhaustion) are NOT authoritative
              // terminal failures — the daemon may still report the run as
              // queued/running/succeeded on the next attachRecoverableRuns tick.
              // Only seal completedReattachRunsRef for real terminal errors so
              // generic disconnects stay eligible for re-query.
              // Generic disconnects share the transient-retry budget with the
              // null-status path. Even once the generic-disconnect retry budget
              // is exhausted, we must not seal on a transient status-probe miss:
              // fetchChatRunStatus() returns null for any network/non-OK failure,
              // not only when the daemon has truly forgotten the run. Treat
              // null the same as an active retryable state and keep the row
              // eligible for future refresh/reattach. Only authoritative
              // terminal statuses seal completedReattachRunsRef.
              let shouldRefreshConversationAfterCleanup = true;
              let shouldRetryAfterControllerCleanup = false;
              if (genericDisconnect) {
                const attempts = (genericDisconnectRetriesRef.current.get(runId) ?? 0) + 1;
                if (attempts >= MAX_TRANSIENT_RETRIES) {
                  const backoffUntil = Date.now() + 3000;
                  genericDisconnectRetriesRef.current.set(runId, attempts);
                  genericDisconnectBackoffUntilRef.current.set(runId, backoffUntil);
                  // consumeDaemonRun invokes async error handlers without
                  // awaiting them. Clear the streaming marker before the status
                  // probe yields so the surrounding finally block cannot clear
                  // the refs first and strand the conversation in streaming.
                  clearCurrentRunStreamingMarker(
                    reattachConversationId,
                    controller,
                    cancelController,
                  );
                  const backoffTimer = scheduleProjectTimeout(() => {
                    genericDisconnectBackoffUntilRef.current.delete(runId);
                    shouldRetryAfterControllerCleanup = true;
                    setRecoveryTick((t) => t + 1);
                  }, 3000);
                  const latestRunStatus = await fetchChatRunStatus(
                    runId,
                    projectRunWorkspaceContext,
                  ).catch(() => null);
                  if (!latestRunStatus || isActiveRunStatus(latestRunStatus.status)) {
                    // If the backoff elapsed while this probe was still in
                    // flight, its recovery tick already ran while the run was
                    // still registered as reattaching. Re-run recovery after
                    // controller cleanup so the retry is not stranded until an
                    // unrelated state change.
                    shouldRefreshConversationAfterCleanup = false;
                  } else if (latestRunStatus.status === 'succeeded') {
                    if (
                      shouldPublishRunFinishedEvent
                      && latestRunStatus.agentId === 'amr'
                      && typeof latestRunStatus.artifactCount === 'number'
                    ) {
                      publishDaemonRunFinishedEvent({
                        agentId: latestRunStatus.agentId,
                        runId,
                        projectId: project.id,
                        conversationId: reattachConversationId,
                        result: 'success',
                        artifactCount: latestRunStatus.artifactCount,
                      });
                    }
                    clearProjectTimeout(backoffTimer);
                    setError(null);
                    // If the resumed stream already replayed some content/events
                    // before disconnecting again, finalizing this row as
                    // succeeded would persist a truncated transcript. Clear the
                    // partial local replay and trigger one immediate full replay
                    // from the daemon's terminal event log instead.
                    if (
                      needsFullReplay
                      && !(message.producedFiles?.length)
                      && (replayedContent.trim().length > 0 || replayedEvents.length > 0)
                    ) {
                      updateMessageById(
                        message.id,
                        (prev) => ({
                          ...removeErrorStatusEvent(prev, err.message, errorCode),
                          content: preservedTaskPrefixContent,
                          events: preservedTaskPrefixEvents,
                          // A non-empty prefix would otherwise make the
                          // terminal-replay heuristic treat this row as fully
                          // restored. Keep it recoverable until the active
                          // Run's complete visible suffix is replayed.
                          runStatus: preserveTaskPrefix ? 'running' : 'succeeded',
                          // Adopt the daemon's authoritative terminal timestamp rather
                          // than the stale disconnect-time stamp taken when the generic
                          // disconnect first fired.
                          endedAt: latestRunStatus.updatedAt,
                          ...(latestRunStatus.resumable !== undefined
                            ? { resumable: latestRunStatus.resumable }
                            : {}),
                        }),
                        true,
                        { telemetryFinalized: true },
                      );
                      retryFullReplayAfterCleanup = true;
                    } else {
                      updateMessageById(
                        message.id,
                        (prev) => ({
                          ...removeErrorStatusEvent(prev, err.message, errorCode),
                          runStatus: 'succeeded',
                          endedAt: latestRunStatus.updatedAt,
                          ...(latestRunStatus.resumable !== undefined
                            ? { resumable: latestRunStatus.resumable }
                            : {}),
                        }),
                        true,
                        { telemetryFinalized: true },
                      );
                    }
                    skipFinalPersistNow = true;
                    genericDisconnectRetriesRef.current.delete(runId);
                    genericDisconnectBackoffUntilRef.current.delete(runId);
                  } else {
                    clearProjectTimeout(backoffTimer);
                    if (latestRunStatus.status === 'canceled') setError(null);
                    updateMessageById(
                      message.id,
                      (prev) => ({
                        ...prev,
                        runStatus: latestRunStatus.status,
                        endedAt: latestRunStatus.updatedAt,
                        ...(latestRunStatus.resumable !== undefined
                          ? { resumable: latestRunStatus.resumable }
                          : {}),
                      }),
                      true,
                      { telemetryFinalized: true },
                    );
                    skipFinalPersistNow = true;
                    completeReattachRuns();
                    genericDisconnectRetriesRef.current.delete(runId);
                    genericDisconnectBackoffUntilRef.current.delete(runId);
                  }
                } else {
                  genericDisconnectRetriesRef.current.set(runId, attempts);
                }
              } else {
                transientFailedRetriesRef.current.delete(runId);
                genericDisconnectRetriesRef.current.delete(runId);
                genericDisconnectBackoffUntilRef.current.delete(runId);
                completeReattachRuns();
              }
              releaseReattachRuns();
              clearCurrentRunStreamingMarker(reattachConversationId, controller, cancelController);
              if (!skipFinalPersistNow) persistNow({ telemetryFinalized: true });
              if (shouldRetryAfterControllerCleanup && !shouldRefreshConversationAfterCleanup) {
                setRecoveryTick((t) => t + 1);
              }
              if (retryFullReplayAfterCleanup) setRecoveryTick((t) => t + 1);
              if (shouldRefreshConversationAfterCleanup) {
                scheduleConversationMessageRefresh(reattachConversationId);
              }
            },
          },
          onRunStatus: (runStatus) => {
            textBuffer.flush();
            updateMessageById(
              message.id,
              (prev) => ({
                ...prev,
                runStatus,
                endedAt: isTerminalRunStatus(runStatus) ? prev.endedAt ?? Date.now() : prev.endedAt,
              }),
              true,
            );
            latestReattachRunStatus = runStatus;
            if (runStatus === 'canceled') {
              textBuffer.cancel();
              unregisterTextBuffer();
              // Clear stale retry count for canceled run.
              transientFailedRetriesRef.current.delete(runId);
              genericDisconnectRetriesRef.current.delete(runId);
              genericDisconnectBackoffUntilRef.current.delete(runId);
              completeReattachRuns();
              releaseReattachRuns();
              clearCurrentRunStreamingMarker(reattachConversationId, controller, cancelController);
            }
            if (isTerminalRunStatus(runStatus)) {
              scheduleConversationMessageRefresh(reattachConversationId);
            }
          },
          onRunEventId: (lastRunEventId) => {
            textBuffer.flush();
            updateMessageById(message.id, (prev) => ({ ...prev, lastRunEventId }));
            persistSoon();
          },
        })
          .catch((err) => {
            // Skip AbortError (expected on interrupt) and any error from a run
            // that was tagged superseded by a send-now interrupt — it must not
            // surface a global failure over the replacement.
            const runMayFinalize =
              !supersededRunsRef.current.has(controller);
            if ((err as Error).name !== 'AbortError' && runMayFinalize) {
              const msg = err instanceof Error ? err.message : String(err);
              setRunError(msg, message.id);
              appendAssistantErrorEvent(message.id, msg);
              updateMessageById(
                message.id,
                (prev) => ({ ...prev, runStatus: 'failed', endedAt: prev.endedAt ?? Date.now() }),
                true,
                { telemetryFinalized: true },
              );
            }
          })
          .finally(() => {
            textBuffer.flush();
            textBuffer.cancel();
            unregisterTextBuffer();
            if (persistTimer) clearProjectTimeout(persistTimer);
            releaseReattachRuns();
            clearActiveRunRefs(reattachConversationId, controller, cancelController);
          });
      }
    };

    void attachRecoverableRuns();
    return () => {
      cancelled = true;
      // Clear any pending transient-retry timers so they don't fire after
      // unmount or after the effect re-enters for a different conversation.
      for (const handle of transientRetryTimersRef.current) {
        clearTimeout(handle);
      }
      transientRetryTimersRef.current = new Set();
    };
  }, [
    daemonLive,
    activeConversationId,
    currentProject.metadata,
    streaming,
    messages,
    project.id,
    updateMessageById,
    persistMessageById,

    markStreamingConversation,
    clearStreamingMarker,
    clearActiveRunRefs,
    clearCurrentRunStreamingMarker,
    clearProjectTimeout,
    refreshProjectFiles,
    readProjectHtml,
    persistArtifact,
    requestOpenFile,
    onProjectsRefresh,
    scheduleProjectTimeout,
    scheduleConversationMessageRefresh,
    recoveryTick,
  ]);

  useEffect(() => {
    if (!daemonLive || !activeConversationId) return;
    if (!currentConversationHasRecoverableArtifact) return;
    let cancelled = false;
    let recovering = false;

    const recoverArtifacts = async () => {
      if (recovering) return;
      recovering = true;
      try {
        const serverMessages = await listMessages(
          project.id,
          activeConversationId,
          projectRunWorkspaceContext,
        ).catch(() => null);
        if (cancelled) return;
        const recoveryMessages = serverMessages && serverMessages.length > 0
          ? serverMessages
          : messagesRef.current;
        for (const message of recoveryMessages) {
          if (cancelled) return;
          if (!hasRecoverableArtifactMessage(message)) continue;
          if (recoveredArtifactMessagesRef.current.has(message.id)) continue;
          const runId = message.runId;
          if (!runId) continue;

          const sourceText = message.content.trim().length > 0
            ? message.content
            : textContentFromAgentEvents(message.events);

          const parser = createArtifactParser();
          let parsedArtifact: Artifact | null = null;
          let liveHtml = '';
          for (const ev of [...parser.feed(sourceText), ...parser.flush()]) {
            if (ev.type === 'artifact:start') {
              liveHtml = '';
              parsedArtifact = {
                identifier: ev.identifier,
                artifactType: ev.artifactType,
                title: ev.title,
                html: '',
              };
              setArtifact(parsedArtifact);
            } else if (ev.type === 'artifact:chunk') {
              liveHtml += ev.delta;
              parsedArtifact = artifactWithHtml(parsedArtifact, ev.identifier, liveHtml);
              setArtifact((prev) =>
                artifactWithHtml(prev, ev.identifier, liveHtml),
              );
            } else if (ev.type === 'artifact:end') {
              parsedArtifact = artifactWithHtml(parsedArtifact, ev.identifier, ev.fullContent);
              setArtifact((prev) =>
                prev ? artifactWithHtml(prev, ev.identifier, ev.fullContent) : null,
              );
            }
          }

          const artifactToPersist = parsedArtifact?.html
            ? parsedArtifact
            : artifactFromStandaloneHtml(sourceText);
          if (!artifactToPersist?.html) continue;
          const latestRunStatus = await fetchChatRunStatus(
            runId,
            projectRunWorkspaceContext,
          ).catch(() => null);
          let nextFiles = excludeGitInputs(await refreshProjectFiles(), latestRunStatus?.gitInputPaths);
          if (cancelled) return;
          const beforeFileNames = new Set(
            message.preTurnFileNames ?? nextFiles.map((f) => f.name),
          );
          const runStartedAt =
            latestRunStatus?.createdAt || message.startedAt || message.createdAt;
          const producedBeforeFallback = computeProducedFiles(beforeFileNames, nextFiles) ?? [];
          let recoveredExistingArtifact =
            await findSameTurnWriteForRecoveredArtifact({
              artifact: artifactToPersist,
              sourceText,
              producedFiles: producedBeforeFallback,
              readProjectText: readProjectHtml,
            }) ??
            findExistingArtifactProjectFile(
              artifactToPersist,
              nextFiles,
              { minMtime: runStartedAt },
            );
          if (recoveredExistingArtifact) {
            savedArtifactRef.current = recoveredExistingArtifact.name;
            requestOpenFile(recoveredExistingArtifact.name);
          } else {
            savedArtifactRef.current = null;
            await persistArtifact(
              artifactToPersist,
              nextFiles,
              sourceText,
              { pointerMinMtime: runStartedAt },
            );
            nextFiles = excludeGitInputs(await refreshProjectFiles(), latestRunStatus?.gitInputPaths);
            recoveredExistingArtifact = findExistingArtifactProjectFile(
              artifactToPersist,
              nextFiles,
              { minMtime: runStartedAt },
            );
          }
          if (cancelled) return;
          const diff = computeProducedFiles(beforeFileNames, nextFiles) ?? [];
          const produced = mergeRecoveredArtifact(diff, recoveredExistingArtifact);
          if (produced.length === 0) {
            continue;
          }
          recoveredArtifactMessagesRef.current.add(message.id);
          const producedArtifactToOpen = selectAutoOpenProducedArtifact(produced, autoOpenArtifactOptions);
          if (producedArtifactToOpen) requestOpenFile(producedArtifactToOpen);
          // This message's persisted runStatus was already terminal (a
          // precondition of hasRecoverableArtifactMessage); when it has no
          // stored endedAt, fall back to the daemon's authoritative terminal
          // timestamp (already fetched above as latestRunStatus) instead of
          // this reload/poll's wall-clock time.
          const recoveredArtifactEndedAt = await resolveTerminalEndedAt(
            runId,
            latestRunStatus,
            projectRunWorkspaceContext,
          );
          updateMessageById(
            message.id,
            (prev) => ({
              ...prev,
              content: sourceText,
              producedFiles: produced,
              resultDeliveryState: 'delivered',
              runStatus:
                latestRunStatus?.status === 'succeeded'
                  ? 'succeeded'
                  : prev.runStatus,
              endedAt: prev.endedAt ?? recoveredArtifactEndedAt,
            }),
            true,
            { telemetryFinalized: true },
          );

          scheduleConversationMessageRefresh(activeConversationId);
          onProjectsRefresh();
        }
      } finally {
        recovering = false;
      }
    };

    void recoverArtifacts();
    const interval = window.setInterval(() => {
      void recoverArtifacts();
    }, 1000);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [
    daemonLive,
    activeConversationId,
    project.id,
    currentConversationHasRecoverableArtifact,
    artifactFromStandaloneHtml,
    refreshProjectFiles,
    persistArtifact,
    requestOpenFile,
    updateMessageById,

    scheduleConversationMessageRefresh,
    onProjectsRefresh,
  ]);

  const commitQueuedChatSends = useCallback((next: QueuedChatSend[]) => {
    queuedChatSendsRef.current = next;
    setQueuedChatSends(next);
    saveQueuedChatSends(project.id, next);
  }, [project.id]);

  const enqueueChatSend = useCallback((item: QueuedChatSend) => {
    if (queuedChatSendsRef.current.some((candidate) => candidate.id === item.id)) {
      return false;
    }
    const next = [...queuedChatSendsRef.current, item];
    commitQueuedChatSends(next);
    return true;
  }, [commitQueuedChatSends]);

  const removeQueuedChatSend = useCallback((id: string) => {
    const next = queuedChatSendsRef.current.filter((item) => item.id !== id);
    commitQueuedChatSends(next);
  }, [commitQueuedChatSends]);

  const updateQueuedChatSend = useCallback((id: string, update: QueuedChatSendUpdate) => {
    const next = queuedChatSendsRef.current.map((item) => {
      if (item.id !== id) return item;
      const meta = stripQueueOnlyFromMeta({ ...(item.meta ?? {}), ...(update.meta ?? {}) });
      const updated: QueuedChatSend = {
        ...item,
        prompt: update.prompt,
        attachments: update.attachments,
        commentAttachments: update.commentAttachments,
      };
      if (meta === undefined) delete updated.meta;
      else updated.meta = meta;
      return updated;
    });
    commitQueuedChatSends(next);
  }, [commitQueuedChatSends]);

  const prioritizeQueuedChatSend = useCallback((id: string) => {
    const item = queuedChatSendsRef.current.find((candidate) => candidate.id === id);
    if (!item) return;
    const next = [item, ...queuedChatSendsRef.current.filter((candidate) => candidate.id !== id)];
    commitQueuedChatSends(next);
  }, [commitQueuedChatSends]);

  const handleLinkedDirAccessResolved = useCallback((updated: Project, request: LinkedDirAccessDecision) => {
    if (updated.id !== project.id || request.projectId !== project.id) return;
    onProjectChange(updated);
    if (request.status !== 'approved' || request.source !== 'agent' || !request.conversationId) return;

    // The previous run may still be closing. The conversation queue starts
    // the continuation after it ends, and the new run reads the saved grant.
    const clientRequestId = `${LINKED_DIR_ACCESS_CONTINUATION_PREFIX}${request.requestId}`;
    const enqueued = enqueueChatSend({
      id: clientRequestId,
      conversationId: request.conversationId,
      prompt: '',
      attachments: [],
      commentAttachments: [],
      meta: {
        clientRequestId,
        assistantMessageId: `${clientRequestId}-assistant`,
        linkedDirAccessRequestId: request.requestId,
      },
      createdAt: Date.now(),
    });
    if (enqueued) prioritizeQueuedChatSend(clientRequestId);
  }, [enqueueChatSend, onProjectChange, prioritizeQueuedChatSend, project.id]);

  const reorderCurrentConversationQueuedChatSends = useCallback((orderedIds: string[]) => {
    if (!activeConversationId || orderedIds.length === 0) return;
    const order = new Map(orderedIds.map((id, index) => [id, index]));
    const current = queuedChatSendsRef.current;
    const isReorderable = (item: QueuedChatSend) =>
      item.conversationId === activeConversationId && !item.meta?.linkedDirAccessRequestId;
    const originalConversationItems = current.filter(isReorderable);
    const sortedConversationItems = [...originalConversationItems].sort((a, b) => {
      const aOrder = order.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const bOrder = order.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      return aOrder - bOrder;
    });
    if (
      sortedConversationItems.every((item, index) => item.id === originalConversationItems[index]?.id)
    ) {
      return;
    }
    let cursor = 0;
    const next = current.map((item) => {
      if (!isReorderable(item)) return item;
      return sortedConversationItems[cursor++] ?? item;
    });
    commitQueuedChatSends(next);
  }, [activeConversationId, commitQueuedChatSends]);

  const queueChatSendForCurrentConversation = useCallback((input: {
    attachments: ChatAttachment[];
    commentAttachments: ChatCommentAttachment[];
    conversationId: string;
    meta?: ProjectChatSendMeta;
    prompt: string;
  }) => {
    if (input.meta?.developmentAction) return false;
    const clientRequestId = input.meta?.clientRequestId ?? randomUUID();
    const queuedMeta = stripQueueOnlyFromMeta({
      ...(input.meta ?? {}),
      clientRequestId,
    });
    const enqueued = enqueueChatSend({
      id: clientRequestId,
      conversationId: input.conversationId,
      prompt: input.prompt,
      attachments: input.attachments,
      commentAttachments: input.commentAttachments,
      ...(queuedMeta === undefined ? {} : { meta: queuedMeta }),
      createdAt: Date.now(),
    });
    if (!enqueued) return false;
    if (input.commentAttachments.length > 0) {
      const reservedCommentIds = new Set(
        input.commentAttachments
          .filter((attachment) => attachment.source !== 'board-batch')
          .map((attachment) => attachment.id),
      );
      setAttachedComments((current) =>
        current.filter((comment) => !reservedCommentIds.has(comment.id)),
      );
      if (reservedCommentIds.size > 0) {
        commitPreviewComments((current) =>
          current.map((comment) =>
            reservedCommentIds.has(comment.id)
              ? { ...comment, status: 'applying' }
              : comment,
          ),
        );
        void Promise.all(
          Array.from(reservedCommentIds, (commentId) =>
            patchPreviewCommentStatus(
              project.id,
              input.conversationId,
              commentId,
              'applying',
              projectRunWorkspaceContext,
            ),
          ),
        ).catch(() => {});
      }
    }
    return true;
  }, [commitPreviewComments, enqueueChatSend, project.id, projectRunWorkspaceContext]);

  // Tag the active run before aborting it so late terminal callbacks cannot
  // overwrite the replacement run, then release preview comments that belonged
  // only to the interrupted turn.
  const supersedeActiveConversationRun = useCallback(() => {
    if (abortRef.current) supersededRunsRef.current.add(abortRef.current);
    for (const controller of reattachControllersRef.current.values()) {
      supersededRunsRef.current.add(controller);
    }
    const queuedCommentIds = new Set(
      queuedChatSendsRef.current.flatMap((send) =>
        send.commentAttachments.map((attachment) => attachment.id),
      ),
    );
    const stuckApplying = previewCommentsRef.current.filter(
      (comment) => comment.status === 'applying' && !queuedCommentIds.has(comment.id),
    );
    if (stuckApplying.length === 0) return;
    const resetIds = new Set(stuckApplying.map((comment) => comment.id));
    commitPreviewComments((current) =>
      current.map((comment) =>
        resetIds.has(comment.id) ? { ...comment, status: 'open' } : comment,
      ),
    );
    void Promise.all(
      stuckApplying.map((comment) =>
        patchPreviewCommentStatus(
          project.id,
          comment.conversationId,
          comment.id,
          'open',
          projectRunWorkspaceContext,
        ),
      ),
    ).catch(() => {});
  }, [commitPreviewComments, project.id, projectRunWorkspaceContext]);

  // Stop only the conversation run. Developer-tools preparation owns a
  // separate abort signal and must not be canceled by its own preemption.
  const stopActiveConversationRun = useCallback((
    baseMessages: ChatMessage[],
    stoppedAt = Date.now(),
  ): ChatMessage[] => {
    cancelSendTextBuffer(true);
    cancelReattachTextBuffers(true);
    cancelRef.current?.abort();
    cancelRef.current = null;
    for (const controller of reattachCancelControllersRef.current.values()) {
      controller.abort();
    }
    reattachCancelControllersRef.current.clear();
    abortRef.current?.abort();
    abortRef.current = null;
    for (const controller of reattachControllersRef.current.values()) {
      controller.abort();
    }
    reattachControllersRef.current.clear();
    setStreaming(false);
    streamingConversationIdRef.current = null;
    setStreamingConversationId(null);
    const { messages: next, finalized } = finalizeActiveAssistantMessagesOnStop(
      baseMessages,
      stoppedAt,
    );
    for (const message of finalized) {
      persistMessage(message, { telemetryFinalized: true });
    }
    messagesRef.current = next;
    setMessages(next);
    return next;
  }, [cancelReattachTextBuffers, cancelSendTextBuffer, persistMessage]);

  // The menu owns its preparations; the chat reaches them through this handle
  // so Stop and a new turn can retire a prompt that has not reached the agent.
  const developerToolsActivityRef = useRef<DeveloperToolsActivityHandle | null>(null);

  const handleSend = useCallback(
    async (
      prompt: string,
      attachments: ChatAttachment[],
      commentAttachments: ChatCommentAttachment[] = commentsToAttachments(attachedComments),
      meta?: ProjectChatSendMeta,
      baseMessages?: ChatMessage[],
    ) => {
      if (projectMutationReadOnly) return false;
      if (meta?.cancellationSignal?.aborted) return false;
      if (!activeConversationId) return false;
      if (messagesConversationIdRef.current !== activeConversationId) return false;
      if (executionDetecting && !meta?.queueOnly) return false;
      const linkedDirAccessRequestId = meta?.linkedDirAccessRequestId;
      if (linkedDirAccessRequestId && config.mode !== 'daemon' && !usesByokOpenCode) return false;
      const clientRequestId = meta?.clientRequestId ?? randomUUID();
      meta = {
        ...(meta ?? {}),
        clientRequestId,
      };
      const runSessionMode = meta?.sessionMode ?? activeSessionMode;
      const retryTarget = meta?.retryOfAssistantId
        ? resolveRetryTarget(messages, meta.retryOfAssistantId)
        : null;
      if (meta?.retryOfAssistantId && !retryTarget) return false;
      const blockedRequestKey = JSON.stringify([
        prompt,
        attachments.map((attachment) => [attachment.path, attachment.name]),
        commentAttachments.map((attachment) => attachment.id),
      ]);
      const pendingBlockedTask = blockedRunTaskRef.current;
      const resumesBlockedTask = !linkedDirAccessRequestId && !meta?.taskAnalytics
        && !retryTarget
        && pendingBlockedTask?.conversationId === activeConversationId
        && pendingBlockedTask.requestKey === blockedRequestKey;
      if (
        !linkedDirAccessRequestId
        && pendingBlockedTask?.conversationId === activeConversationId
        && pendingBlockedTask.requestKey !== blockedRequestKey
      ) {
        blockedRunTaskRef.current = null;
      }
      let taskAnalytics = meta?.taskAnalytics
        ?? (retryTarget
          ? buildRecoveryTaskAnalytics(
              messages,
              retryTarget.failedAssistant,
              'manual_retry',
            )
          : resumesBlockedTask
            ? pendingBlockedTask.taskAnalytics
          : buildInitialTaskAnalytics(randomUUID()));
      const runContext = meta?.context ?? retryTarget?.userMsg.runContext;
      let historyBase = retryTarget ? retryTarget.priorMessages : baseMessages ?? messages;
      if (
        !retryTarget &&
        !linkedDirAccessRequestId &&
        !prompt.trim() &&
        attachments.length === 0 &&
        commentAttachments.length === 0
      ) return false;
      // AMR must resolve this project's persisted billing principal before a
      // run can start. Local CLI and BYOK runtimes do not consume the Vela
      // wallet, so old daemons without this endpoint and directory outages
      // must not disable those runtimes.
      if (!projectRunHasBillableAmrPrincipal) return false;
      const effectiveAttachments = mergeChatAttachments(
        attachments,
        ...commentAttachments.map((attachment) =>
          chatAttachmentsFromPreviewCommentImages(attachment.imageAttachments),
        ),
      );
      const byokOpenCodeProvider = byokOpenCodeProviderFromConfig(config);
      if (usesByokOpenCode && !byokOpenCodeProvider) {
        const blockReason = byokPreflightBlockReason(config) ?? 'config_invalid';
        const recoveryActionInstanceId = `blocked:${taskAnalytics.taskExecutionId}`;
        const recoveryActionType: TrackingRunRecoveryActionType =
          blockReason === 'model_required' || blockReason === 'model_default'
            ? 'switch_model_retry'
            : blockReason === 'api_key_required' || blockReason === 'api_key_invalid'
              ? 'authorize_and_retry'
              : 'manual_retry';
        taskAnalytics = {
          ...taskAnalytics,
          recoveryActionType,
          recoveryActionInstanceId,
        };
        blockedRunTaskRef.current = {
          conversationId: activeConversationId,
          requestKey: blockedRequestKey,
          taskAnalytics,
        };
        trackByokPreflightBlocked(analytics.track, {
          source: 'run',
          reason: blockReason,
          provider_id: byokProtocolToTracking(config.apiProtocol) ?? 'unknown',
          active_execution_mode: executionModeToTracking(config.mode),
        });
        trackRunStartBlockedSurfaceView(analytics.track, {
          page_name: 'chat_panel',
          area: 'chat_composer',
          element: 'run_start_blocked',
          task_execution_id: taskAnalytics.taskExecutionId,
          recovery_action_instance_id: recoveryActionInstanceId,
          block_reason: blockReason,
          agent_provider_id: byokProtocolToTracking(config.apiProtocol) ?? 'unknown',
          model_id: config.model?.trim() || 'default',
        });
        setError(BYOK_PROVIDER_REQUIRED_MESSAGE);
        onOpenSettings('execution');
        return false;
      }
      if (!retryTarget && meta?.queueOnly) {
        queueChatSendForCurrentConversation({
          conversationId: activeConversationId,
          prompt,
          attachments: effectiveAttachments,
          commentAttachments,
          meta: { ...(meta ?? {}), sessionMode: runSessionMode, taskAnalytics },
        });
        // `true` means the send has been durably accepted by this view's
        // queue. Callers that own persisted annotations may only remove them
        // after this acknowledgement; preflight rejection remains `false`.
        return true;
      }
      if (currentConversationBusy) {
        if (meta?.developmentAction) {
          supersedeActiveConversationRun();
          historyBase = stopActiveConversationRun(historyBase);
        } else {
          queueChatSendForCurrentConversation({
            conversationId: activeConversationId,
            prompt,
            attachments: effectiveAttachments,
            commentAttachments,
            meta: { ...(meta ?? {}), sessionMode: runSessionMode, taskAnalytics },
          });
          return meta?.acceptQueuedSend === true;
        }
      }
      // HiDesign Cloud pre-run balance gate: a definitively insufficient
      // wallet blocks the run BEFORE any message is persisted or a daemon run
      // spawned, surfacing the subscription dialog instead of a mid-run
      // AMR_INSUFFICIENT_BALANCE failure. Sends the home submit already gated
      // (amrGatePrechecked) pass straight through — the user answered there.
      if (config.mode === 'daemon' && config.agentId === 'amr' && !meta?.amrGatePrechecked) {
        const gateConversationId = activeConversationId;
        const queueGateSend = (): boolean => {
          if (meta?.developmentAction) return false;
          if (!retryTarget && !meta?.queueDrain) {
            return queueChatSendForCurrentConversation({
              conversationId: gateConversationId,
              prompt,
              attachments: effectiveAttachments,
              commentAttachments,
              meta: { ...(meta ?? {}), sessionMode: runSessionMode, taskAnalytics },
            });
          }
          return false;
        };
        const acceptedQueuedSend = (queued: boolean): boolean => {
          return queued && meta?.acceptQueuedSend === true;
        };
        // The gate's await opens a window where the conversation is not yet
        // marked busy. Ordinary sends queue instead of racing a duplicate run;
        // developer-tools actions take over so they always run next.
        if (
          amrGateInFlightConversationsRef.current.has(gateConversationId)
          && !meta?.developmentAction
        ) {
          if (retryTarget) return false;
          return acceptedQueuedSend(queueGateSend());
        }
        const gateToken = ++amrGateGenerationRef.current;
        amrGateInFlightConversationsRef.current.set(gateConversationId, gateToken);
        try {
          // A persisted project Workspace is the spawn billing address even
          // when the local membership/scope read is temporarily unavailable.
          // In that state there is no trustworthy member-scoped wallet for a
          // client preflight, so defer authorization and billing to the daemon
          // and Vela backend. Passing `undefined` here would instead inspect
          // the Personal/account wallet and could block a valid Team run (or
          // present a Personal recharge prompt) before the backend sees the
          // project's persisted Workspace id. An unbound project uses an exact
          // Personal preflight only when runWorkspaceIdentity supplied the
          // active Personal adoption witness. Team/absent witnesses skip the
          // account preflight and let the daemon explicitly reject adoption.
          // A resolved Personal or Team scope keeps its exact member-scoped
          // preflight.
          const persistedWorkspaceId = project.workspaceId?.trim() ?? '';
          const deferAmrPreflightToDaemon =
            !projectRunPreflightContext
            && (
              persistedWorkspaceId.length > 0
              || projectWorkspaceScopeState.scope?.kind === 'unbound'
            );
          const amrModelId = effectiveAgentModelId(
            agentsById.get('amr'),
            config.agentModels?.amr,
          );
          const gate =
            deferAmrPreflightToDaemon
              ? { kind: 'allow' as const }
              : await checkAmrBalanceGate(
                  projectRunPreflightContext
                    ? {
                        workspaceType: projectRunPreflightContext.workspaceType,
                        workspaceId: projectRunPreflightContext.workspaceId,
                        workspaceMemberId:
                          projectRunPreflightContext.workspaceMemberId,
                      }
                    : undefined,
                  amrModelId,
                );
          // A blocked send parks in the conversation queue with its FULL
          // payload (prompt, attachments, comment context) — the composer
          // already cleared itself, and a text-only draft restore would
          // silently drop staged attachments. Retries keep their error card
          // and queue drains already have their queue item, so both skip the
          // re-queue. The pause keeps queued items from re-hitting the gate
          // (and re-popping a dialog) on every unrelated state change; any
          // later send that passes the gate lifts it, and a manual "run now"
          // on a queued item bypasses it deliberately.
          const parkBlockedSend = (): boolean => {
            const queued = queueGateSend();
            amrGatePausedQueueConversationsRef.current.add(gateConversationId);
            return queued;
          };
          // A newer developer-tools request may have replaced this token while
          // the balance check was in flight. Never let the stale request start
          // a run; an ordinary send keeps its payload in the queue instead.
          if (amrGateInFlightConversationsRef.current.get(gateConversationId) !== gateToken) {
            if (meta?.developmentAction) return false;
            return acceptedQueuedSend(queueGateSend());
          }
          // The await may have raced a conversation switch; re-run the entry
          // guard before touching any state so this stale closure can't write
          // the old conversation's messages into the now-visible view. The
          // composer has already cleared, so keep the full payload queued for
          // the original conversation instead of dropping it.
          if (messagesConversationIdRef.current !== activeConversationId) {
            return acceptedQueuedSend(queueGateSend());
          }
          if (gate.kind === 'hard') {
            const recoveryActionInstanceId = `blocked:${taskAnalytics.taskExecutionId}`;
            trackRunStartBlockedSurfaceView(analytics.track, {
              page_name: 'chat_panel',
              area: 'chat_composer',
              element: 'run_start_blocked',
              task_execution_id: taskAnalytics.taskExecutionId,
              recovery_action_instance_id: recoveryActionInstanceId,
              block_reason: gate.reason,
              agent_provider_id: 'amr',
              model_id: config.agentModels?.amr?.model?.trim() || 'default',
            });
            taskAnalytics = {
              ...taskAnalytics,
              recoveryActionType: 'manual_retry',
              recoveryActionInstanceId,
            };
            const message = gate.reason === 'signed_out'
              ? t('chat.amrBalanceGate.signedOutTitle')
              : t('chat.amrBalanceGate.message', { balance: gate.snapshot.balanceUsd ?? '0' });
            notifyToast({ message, tone: 'error' });
            return acceptedQueuedSend(parkBlockedSend());
          }
          if (gate.kind === 'unavailable') {
            return acceptedQueuedSend(parkBlockedSend());
          }
          amrGatePausedQueueConversationsRef.current.delete(gateConversationId);
        } finally {
          if (amrGateInFlightConversationsRef.current.get(gateConversationId) === gateToken) {
            amrGateInFlightConversationsRef.current.delete(gateConversationId);
          }
        }
      }
      if (resumesBlockedTask) blockedRunTaskRef.current = null;
      // First genuine send in a recommendation-started project — the
      // send-through half of the onboarding funnel. Fires once per project (the
      // guard is project-scoped so it survives ProjectView remounts), on the
      // first message of the conversation (not retries). Placed AFTER the
      // queue-only / busy / AMR balance gates above: those can abort the send
      // without creating a run, so emitting earlier would over-count blocked
      // attempts and then suppress the real retry via the once-only guard. By
      // here the send is committed to creating a run.
      // A genuinely new turn takes over from any developer-tool preparation
      // that is still waiting for its prompt. Development-tool prompts are
      // excluded: they own the preparation that produced them.
      if (!meta?.developmentAction) developerToolsActivityRef.current?.cancel();
      if (
        onboardingEntryRef.current &&
        !hasSentFirstOnboardingPrompt(project.id) &&
        !retryTarget &&
        !linkedDirAccessRequestId &&
        historyBase.length === 0
      ) {
        markFirstOnboardingPromptSent(project.id);
        const entry = onboardingEntryRef.current;
        trackOnboardingFirstPromptSent(analytics.track, {
          entry_source: entry.source,
          product_type: entry.productType,
          recommendation_id: entry.recommendationId,
          // True only when the user sent the prefilled suggestion unmodified;
          // an edited, cleared, replaced, or starter-swapped prompt (or an
          // attachments-only send) reports false so the send-through split
          // stays honest.
          has_prefilled_prompt: sentPrefilledPrompt(onboardingSeedPromptRef.current, prompt),
        });
        recordFirstLoopStep(analytics.track, 'prompt_sent', project.id);
      }
      if (!linkedDirAccessRequestId) setChatSeed(null);
      const runConversationId = activeConversationId;
      setError(null);
      const startedAt = Date.now();
      const userMsg: ChatMessage = retryTarget?.userMsg ?? {
        id: meta?.userMessageId ?? randomUUID(),
        role: 'user',
        content: prompt,
        ...(meta?.developmentAction ? { developmentAction: meta.developmentAction } : {}),
        ...(meta?.actionCard ? { actionCard: meta.actionCard } : {}),
        createdAt: startedAt,
        sessionMode: runSessionMode,
        taskAnalytics,
        ...(meta?.appliedPluginSnapshot
          ? { appliedPluginSnapshot: meta.appliedPluginSnapshot }
          : {}),
        ...(runContext ? { runContext } : {}),
        attachments: effectiveAttachments.length > 0 ? effectiveAttachments : undefined,
        commentAttachments: commentAttachments.length > 0 ? commentAttachments : undefined,
      };
      const runCommentAttachments = userMsg.commentAttachments ?? [];
      const runAttachments = mergeChatAttachments(
        userMsg.attachments ?? [],
        ...runCommentAttachments.map((attachment) =>
          chatAttachmentsFromPreviewCommentImages(attachment.imageAttachments),
        ),
      );
      const selectedAgent =
        config.mode === 'daemon' && config.agentId
          ? agentsById.get(config.agentId)
          : null;
      const selectedAgentChoice =
        config.mode === 'daemon' && config.agentId
          ? config.agentModels?.[config.agentId]
          : undefined;
      const effectiveSelectedAgentChoice = effectiveAgentModelChoice(
        selectedAgent,
        selectedAgentChoice,
      );
      const assistantAgentId =
        config.mode === 'daemon'
          ? config.agentId ?? undefined
          : apiProtocolAgentId(config.apiProtocol);
      const assistantAgentName =
        config.mode === 'daemon'
          ? agentModelDisplayName(
              config.agentId,
              selectedAgent?.name,
              effectiveSelectedAgentChoice?.model,
            )
          : configuredApiModelLabel(config);
      const projectSkill = projectSkillForTurn({
        skillId: project.skillId, mode: runSessionMode, isRetry: Boolean(retryTarget),
        history: historyBase, agentId: assistantAgentId, agentName: assistantAgentName,
      });
      const preTurnFileNames = [...new Set([
        ...projectFiles.map((file) => file.name),
        ...runAttachments.map((attachment) => attachment.path),
      ])];
      const assistantId = meta?.assistantMessageId ?? randomUUID();
      const assistantMsg: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        agentId: assistantAgentId,
        agentName: assistantAgentName,
        events: [],
        createdAt: startedAt,
        runStatus: config.mode === 'daemon' ? 'running' : undefined,
        startedAt,
        sessionMode: runSessionMode,
        taskAnalytics,
        preTurnFileNames,
      };
      let latestAssistantMsg: ChatMessage = assistantMsg;
      // Tracks the runId once POST /api/runs returns so that the live stream
      // onError handler can mark the run as completed in completedReattachRunsRef.
      // This prevents attachRecoverableRuns from attempting to reattach a run
      // that just failed in the current session (the daemon status fetch is only
      // needed on reload, not for runs that are already known to have failed).
      let currentRunId: string | undefined = undefined;
      let daemonArtifactCount: number | undefined;
      const nextHistory = retryTarget
        ? [...retryTarget.priorMessages, userMsg]
        : linkedDirAccessRequestId ? historyBase : [...historyBase, userMsg];
      const nextVisibleMessages = retryTarget
        ? [...nextHistory, ...retryTarget.preservedAttempts, assistantMsg]
        : [...nextHistory, assistantMsg];
      const userMessageCount = nextVisibleMessages.filter((message) => message.role === 'user').length;
      const updateConversationLatestRun = (
        status: NonNullable<ChatMessage['runStatus']>,
        endedAt?: number,
      ) => {
        setConversations((curr) =>
          curr.map((conversation) =>
            conversation.id === runConversationId
              ? {
                  ...conversation,
                  userMessageCount,
                  updatedAt: endedAt ?? startedAt,
                  latestRun: {
                    status,
                    startedAt,
                    ...(endedAt === undefined
                      ? {}
                      : {
                          endedAt,
                          durationMs: Math.max(0, endedAt - startedAt),
                        }),
                  },
                }
              : conversation,
          ),
        );
      };
      activeCompletionNotificationRunsRef.current.add(assistantId);
      setMessages(nextVisibleMessages);
      markStreamingConversation(runConversationId);
      updateConversationLatestRun(config.mode === 'daemon' ? 'running' : 'queued');
      setArtifact(null);
      savedArtifactRef.current = null;
      onTouchProject();
      if (!retryTarget && !linkedDirAccessRequestId) persistMessage(userMsg);
      // Intentionally do NOT persist `assistantMsg` here. In daemon mode it
      // starts as runStatus='running' with no runId, which the source-level
      // guard treats as a phantom — the first DB write happens inside
      // `onRunCreated` (below) once POST /api/runs returns a runId. In API
      // mode there is no runStatus, and the buffered text path will persist
      // as soon as the first delta lands.
      persistMessage(assistantMsg);
      if (runCommentAttachments.length > 0) {
        void patchAttachedStatuses(runCommentAttachments, 'applying');
        const consumedCommentIds = new Set(runCommentAttachments.map((attachment) => attachment.id));
        setAttachedComments((current) =>
          current.filter((comment) => !consumedCommentIds.has(comment.id)),
        );
      }
      const isFirstTurn = !retryTarget && !linkedDirAccessRequestId && historyBase.length === 0;
      const fallbackFirstTurnTitle = isDesignSystemWorkspacePrompt(prompt)
        ? DESIGN_SYSTEM_WORKSPACE_DISPLAY_TITLE
        : summarizeProjectNameFromPrompt(prompt) || prompt.slice(0, 60).trim();
      const fallbackProjectName = summarizeProjectNameFromPrompt(prompt);
      const renameKey = projectRenameKey(project, projectRunAuthorityKey);
      const applyAutomaticProjectName = (name: string, nameSource: 'prompt' | 'agent') => {
        const latestProject = projectRef.current;
        // A manual save starts before its optimistic name reaches projectRef.
        if (
          !name || name === latestProject.name ||
          projectRenameKey(latestProject, projectRunAuthorityKeyRef.current) !== renameKey ||
          projectRenameStatesRef.current.has(renameKey) ||
          (latestProject.name !== project.name && latestProject.name !== fallbackProjectName) ||
          !canAutoRenameProjectFromPrompt(latestProject, prompt)
        ) return;

        const metadata = latestProject.metadata
          ? { ...latestProject.metadata, nameSource }
          : undefined;
        onProjectChange({ ...latestProject, name, metadata, updatedAt: Date.now() });
        void patchProject(latestProject.id, { name, metadata }, projectRunWorkspaceContext);
      };
      // If this is the first turn, derive a working title from the prompt
      // so the conversation is identifiable in the dropdown without a
      // round-trip through the agent.
      const needsAutomaticConversationTitle = isFirstTurn
        && !manuallyNamedConversationsRef.current.has(runConversationId)
        && !conversationsRef.current.find((item) => item.id === runConversationId)?.title?.trim();
      if (isFirstTurn) {
        const title = fallbackFirstTurnTitle;
        if (title && needsAutomaticConversationTitle) {
          setConversations((curr) =>
            curr.map((c) =>
              c.id === runConversationId ? { ...c, title } : c,
            ),
          );
          void saveConversationTitle(runConversationId, title);
        }
        applyAutomaticProjectName(fallbackProjectName, 'prompt');
      }
      const canReplaceConversationTitle = (title: string | null | undefined) => {
        const trimmed = (title ?? '').trim();
        return (
          !trimmed ||
          trimmed === fallbackFirstTurnTitle ||
          trimmed === prompt.slice(0, 60).trim()
        );
      };
      const applyAgentGeneratedTitle = (rawTitle: string) => {
        if (!isFirstTurn) return;
        const agentTitle = rawTitle.trim();
        if (!agentTitle || isDesignSystemWorkspacePrompt(prompt)) return;
        const currentConversationTitle = conversationsRef.current.find(
          (conversation) => conversation.id === runConversationId,
        )?.title;
        if (
          needsAutomaticConversationTitle
          && !manuallyNamedConversationsRef.current.has(runConversationId)
          && canReplaceConversationTitle(currentConversationTitle)
        ) {
          setConversations((curr) =>
            curr.map((conversation) => {
              if (conversation.id !== runConversationId) return conversation;
              if (!canReplaceConversationTitle(conversation.title)) return conversation;
              return { ...conversation, title: agentTitle };
            }),
          );
          void saveConversationTitle(runConversationId, agentTitle);
        }
        applyAutomaticProjectName(agentTitle, 'agent');
      };

      // Snapshot the file list at turn-start so we can diff after the
      // agent finishes and surface anything new (e.g. a generated .pptx)
      // as download chips on the assistant message.
      const beforeFileNames = new Set(preTurnFileNames);
      // Pending Write/Edit tool invocations for this run: tool_use_id -> path.
      // Keeping this local prevents a superseded stream's late tool_result from
      // consuming a replacement run's colliding tool id.
      const pendingWrites = new Map<string, string>();
      const traceTouchedFilePaths = new Set<string>();
      // Per-write file-list reads are intentionally fire-and-forget so a file
      // can open while the run is still streaming. Once terminal completion
      // has selected a turn-level artifact, however, an older Write refresh
      // must not move focus again.
      let completionSelectedAutoOpen = false;
      const clearTraceTouchedFilePaths = () => {
        pendingWrites.clear();
        traceTouchedFilePaths.clear();
      };
      const provenTraceTouchedFiles = () => [...traceTouchedFilePaths]
        .map((touchedPath, index) => {
          const name = provenProjectRelativeToolPath(
            touchedPath,
            projectDetail.resolvedDir,
          );
          return name ? { name, path: name, mtime: index } : null;
        })
        .filter((file): file is { name: string; path: string; mtime: number } => file !== null);

      const parser = createArtifactParser();
      let parsedArtifact: Artifact | null = null;
      let liveHtml = '';
      let streamedText = '';

      const updateAssistant = (updater: (prev: ChatMessage) => ChatMessage) => {
        setMessages((curr) => {
          let found = false;
          const next = curr.map((m) => {
            if (m.id !== assistantId) return m;
            found = true;
            const updated = updater(m);
            latestAssistantMsg = updated;
            return updated;
          });
          if (found) return next;

          // A workspace-authority refresh can reload the same conversation
          // while POST /runs is retrying. That authoritative read may still
          // be empty and replace the Home handoff's client-owned user and
          // assistant placeholders. The stream remains attached, however, so
          // dropping later deltas here leaves a successful daemon run blank
          // until a tab switch or reload reads the persisted transcript.
          //
          // Restore only the two rows owned by the live controller for the
          // project and conversation still on screen. A revoked authority is
          // never allowed to resurrect them, and settled historical messages
          // keep the existing clear-on-authority-change behavior.
          if (
            abortRef.current !== controller
            || projectIdRef.current !== project.id
            || activeConversationIdRef.current !== runConversationId
            || projectResourceAuthorityRef.current === 'denied'
          ) {
            return curr;
          }
          const updated = updater(latestAssistantMsg);
          latestAssistantMsg = updated;
          const restoreUser = !linkedDirAccessRequestId && !curr.some((message) => message.id === userMsg.id);
          return [
            ...curr,
            ...(restoreUser ? [userMsg] : []),
            updated,
          ];
        });
      };
      let persistTimer: ReturnType<typeof setTimeout> | null = null;
      const persistAssistantSoon = () => {
        if (persistTimer) return;
        persistTimer = scheduleProjectTimeout(() => {
          persistTimer = null;
          persistMessageById(assistantId);
        }, 500);
      };
      const persistAssistantNowKeepalive = () => {
        if (persistTimer) {
          clearProjectTimeout(persistTimer);
          persistTimer = null;
        }
        persistMessageById(assistantId, { keepalive: true });
      };
      const pushEvent = (ev: AgentEvent) => {
        textBuffer.flush();
        updateAssistant((prev) => ({
          ...prev,
          events: appendCoalescedAgentEvent(prev.events ?? [], ev),
        }));
        if (ev.kind === 'live_artifact') {
          setLiveArtifactEvents((prev) => appendLiveArtifactEventItem(prev, ev));
          void refreshLiveArtifacts().then(() => {
            if (ev.action !== 'deleted') requestOpenFile(liveArtifactTabId(ev.artifactId));
          });
          onProjectsRefresh();
          return;
        }
        if (ev.kind === 'live_artifact_refresh') {
          setLiveArtifactEvents((prev) => appendLiveArtifactEventItem(prev, ev));
          void refreshLiveArtifacts();
          onProjectsRefresh();
          return;
        }
        persistAssistantSoon();
        persistAssistantSoon();
        // Track Write tool invocations so we can auto-open the destination
        // file the moment the agent finishes writing it. The file-creating
        // tools we care about: Write (new file), Edit (existing file —
        // surfacing the freshly-modified file is also useful).
        if (ev.kind === 'tool_use') {
          // The authoritative input has landed; drop the live partial so the
          // card renders from the parsed `tool_use.input` instead of the
          // mid-token JSON fragment.
          setLiveToolInput((prev) => {
            if (!(ev.id in prev)) return prev;
            const next = { ...prev };
            delete next[ev.id];
            return next;
          });
        }
        if (ev.kind === 'tool_use' && isFileWriteToolName(ev.name)) {
          const filePath = extractFileWriteToolPath(ev.input);
          if (typeof filePath === 'string' && filePath.length > 0) {
            // Preserve the full path so decideAutoOpenAfterWrite can do a
            // path-suffix match against the project's relative file paths.
            // Reducing to a basename here would lose the segment alignment
            // we need to disambiguate same-basename collisions across the
            // project tree and outside it.
            pendingWrites.set(ev.id, filePath);
          }
        }
        if (ev.kind === 'tool_result') {
          const filePath = pendingWrites.get(ev.toolUseId);
          if (filePath) {
            pendingWrites.delete(ev.toolUseId);
            if (!ev.isError) {
              traceTouchedFilePaths.add(filePath);
              // Absolute daemon tool paths can prove containment before the
              // asynchronous file-list refresh completes. Open the best
              // proven touched artifact immediately so a terminal status and
              // an external `/files` observer cannot outrun the workspace UI.
              const immediateFileName = provenProjectRelativeToolPath(
                filePath,
                projectDetail.resolvedDir,
              );
              const immediateTouchedFiles = provenTraceTouchedFiles();
              const immediateArtifact = selectAutoOpenProducedArtifact(
                immediateTouchedFiles,
                autoOpenArtifactOptions,
              );
              if (
                !completionSelectedAutoOpen
                && immediateFileName
                && immediateArtifact === immediateFileName
              ) {
                requestOpenFile(immediateFileName);
              }
              // Refresh first so FileWorkspace's file list (and the tab
              // body) sees the new content before we ask it to focus.
              // Only auto-open if the file actually landed in the project's
              // file list — otherwise an out-of-project Write (e.g. an
              // upstream repo edit) would spawn a permanent placeholder tab.
              void refreshProjectFiles().then(async (nextFiles) => {
                // A .jsx/.tsx loaded by a sibling HTML entry is a module of a
                // multi-file React prototype, not a standalone page — don't
                // strand the user on a dead-end preview tab. Issue #2744.
                const moduleFileNames = /\.(jsx|tsx)$/i.test(filePath)
                  ? await collectReferencedJsxNames(nextFiles, readProjectHtml)
                  : undefined;
                const decision = decideAutoOpenAfterWrite(filePath, nextFiles, {
                  moduleFileNames,
                });
                // Several Write refreshes can settle together after the UI
                // already renders the run as Done but before the stream's
                // onDone callback arrives. Rank every file touched so far and
                // let only the best artifact open; otherwise a trailing
                // support-file write (plan.md) immediately replaces the
                // generated deliverable (index.html).
                const bestTouchedArtifact = selectAutoOpenProducedArtifact(
                  provenTraceTouchedFiles(),
                  autoOpenArtifactOptions,
                ) ?? selectAutoOpenTurnArtifact([], nextFiles, {
                    ...autoOpenArtifactOptions,
                    turnStartedAt: startedAt,
                    agentTouchedFileNames: resolveAgentTouchedFileNames(
                      [...traceTouchedFilePaths],
                      nextFiles,
                      project.id,
                      projectDetail.resolvedDir,
                    ),
                  });
                if (
                  !completionSelectedAutoOpen
                  && bestTouchedArtifact === decision.fileName
                  && decision.shouldOpen
                  && decision.fileName
                ) {
                  requestOpenFile(decision.fileName);
                }
              }).catch(() => {
                // A failed background read is non-authoritative. Keep the
                // current file list and skip auto-open until a later event.
              });
            }
          }
        }
      };

      const applyContentDelta = (delta: string) => {
        for (const ev of parser.feed(delta)) {
          if (ev.type === 'artifact:start') {
            liveHtml = '';
            parsedArtifact = {
              identifier: ev.identifier,
              artifactType: ev.artifactType,
              title: ev.title,
              html: '',
            };
            setArtifact(parsedArtifact);
          } else if (ev.type === 'artifact:chunk') {
            liveHtml += ev.delta;
            parsedArtifact = parsedArtifact
              ? { ...parsedArtifact, html: liveHtml }
              : {
                  identifier: ev.identifier,
                  title: '',
                  html: liveHtml,
                };
            setArtifact((prev) =>
              prev
                ? { ...prev, html: liveHtml }
                : {
                    identifier: ev.identifier,
                    title: '',
                    html: liveHtml,
                  },
            );
          } else if (ev.type === 'artifact:end') {
            parsedArtifact = parsedArtifact
              ? { ...parsedArtifact, html: ev.fullContent }
              : {
                  identifier: ev.identifier,
                  title: '',
                  html: ev.fullContent,
                };
            setArtifact((prev) => (prev ? { ...prev, html: ev.fullContent } : null));
          }
        }
      };

      const textBuffer = createBufferedTextUpdates({
        updateMessage: updateAssistant,
        persistSoon: persistAssistantSoon,
        flushAndPersistNow: persistAssistantNowKeepalive,
        onContentDelta: applyContentDelta,
      });
      sendTextBufferRef.current = textBuffer;

      const controller = new AbortController();
      const cancelController = new AbortController();
      let authoritativeArtifactPaths: string[] | undefined;
      let gitInputPaths: string[] | undefined;
      abortRef.current = controller;
      cancelRef.current = cancelController;
      const handlers = {
        onDelta: (delta: string) => {
          // See reattach-path comment above for rationale.  PR #4651 round 9.
          if (currentRunId) {
            transientFailedRetriesRef.current.delete(currentRunId);
            genericDisconnectRetriesRef.current.delete(currentRunId);
            genericDisconnectBackoffUntilRef.current.delete(currentRunId);
          }
          streamedText += delta;
          textBuffer.appendContent(delta);
        },
        onAgentEvent: (ev: AgentEvent) => {
          if (currentRunId) {
            transientFailedRetriesRef.current.delete(currentRunId);
            genericDisconnectRetriesRef.current.delete(currentRunId);
            genericDisconnectBackoffUntilRef.current.delete(currentRunId);
          }
          if (ev.kind === 'conversation_title') {
            applyAgentGeneratedTitle(ev.title);
            return;
          }
          if (ev.kind === 'text') textBuffer.appendTextEvent(ev.text);
          else if (ev.kind === 'thinking') textBuffer.appendEvent(ev);
          else pushEvent(ev);
        },
        onArtifactCount: (count: number) => {
          daemonArtifactCount = count;
        },
        onToolInputDelta: (id: string, name: string, delta: string) => {
          setLiveToolInput((prev) => ({
            ...prev,
            [id]: {
              name,
              text: (prev[id]?.text ?? '') + delta,
              // Pin the tool's stream position the first time we see it: the
              // count of events already on the message is everything the model
              // emitted before the tool call (its preamble). Buffered text
              // (appendTextEvent) isn't flushed into `events` until the next
              // frame, so add 1 for any still-pending preamble chunk — it will
              // commit as one text event just before this tool's position.
              seq:
                prev[id]?.seq ??
                ((latestAssistantMsg.events?.length ?? 0) + (textBuffer.hasPendingText() ? 1 : 0)),
            },
          }));
        },
        onProjectGitWorktreeInitialization: (
          diagnostic: ProjectGitWorktreeInitializationDiagnostic,
        ) => {
          handleProjectGitWorktreeInitialization(diagnostic, runConversationId);
        },
        onDone: (fullText = '') => {
          clearProjectGitWorktreeInitialization(currentRunId);
          // The daemon delivers onDone even for a canceled run, so a run
          // superseded by a "send now" interrupt can still land here and must
          // not apply its completion side effects over the replacement. A run
          // may finalize unless it was tagged superseded at interrupt time
          // (recorded before handleStop cleared the refs), which is reliable
          // even before the replacement send attaches — unlike abortRef, whose
          // terminal onRunStatus / handleStop churn make it ambiguous here.
          const runMayFinalize =
            !supersededRunsRef.current.has(controller);
          if (!runMayFinalize) {
            textBuffer.cancel();
            cancelSendTextBuffer();
            clearTraceTouchedFilePaths();
            return;
          }
          textBuffer.flush();
          textBuffer.cancel();
          cancelSendTextBuffer();
          for (const ev of parser.flush()) {
            if (ev.type === 'artifact:end') {
              parsedArtifact = parsedArtifact
                ? { ...parsedArtifact, html: ev.fullContent }
                : {
                    identifier: ev.identifier,
                    title: '',
                    html: ev.fullContent,
                  };
              setArtifact((prev) => (prev ? { ...prev, html: ev.fullContent } : null));
            }
          }
          const emptyApiResponse =
            config.mode === 'api' &&
            !fullText.trim() &&
            !streamedText.trim() &&
            !liveHtml.trim();
          if (emptyApiResponse) {
            const endedAt = Date.now();
            const diagnostic = t('assistant.emptyResponseMessage');
            updateMessageById(
              assistantId,
              (prev) => ({
                ...prev,
                endedAt,
                runStatus: 'failed',
                events: [
                  ...(prev.events ?? []),
                  { kind: 'status', label: 'empty_response', detail: config.model },
                  { kind: 'text', text: diagnostic },
                ],
              }),
              true,
              { telemetryFinalized: true },
            );
            if (runCommentAttachments.length > 0) {
              void patchAttachedStatuses(runCommentAttachments, 'failed');
            }
            const ownsCurrentRun = clearCurrentRunStreamingMarker(
              runConversationId,
              controller,
              cancelController,
            );
            if (ownsCurrentRun) updateConversationLatestRun('failed', endedAt);
            void refreshProjectFiles().catch(() => {
              // Retain the last accepted file list while the daemon recovers.
            });
            onProjectsRefresh();
            clearTraceTouchedFilePaths();
            return;
          }
          const endedAt = Date.now();
          let finalRunStatus: ChatMessage['runStatus'] = 'succeeded';
          updateAssistant((prev) => {
            finalRunStatus = resolveSucceededRunStatus(prev.runStatus);
            return {
              ...prev,
              endedAt,
              runStatus: finalRunStatus,
            };
          });
          const finalizingRunId = currentRunId;
          if (finalizingRunId) finalizingLocalRunIdsRef.current.add(finalizingRunId);
          if (runCommentAttachments.length > 0) {
            void patchAttachedStatuses(runCommentAttachments, 'needs_review');
          }
          const ownsCurrentRun = clearCurrentRunStreamingMarker(
            runConversationId,
            controller,
            cancelController,
          );
          if (ownsCurrentRun) updateConversationLatestRun(finalRunStatus ?? 'succeeded', endedAt);
          // Refetch the file list directly (rather than just bumping the
          // refresh signal) so we can diff against the pre-turn snapshot
          // and attach the new files to the assistant message as download
          // chips.
          void (async () => {
            try {
              // A settled shared file-list read from before the daemon exit can
              // otherwise win the race with the file-change invalidation and
              // make this turn persist an empty producedFiles list. Completion
              // attribution needs a fresh post-run snapshot.
              let nextFiles = excludeGitInputs(await refreshProjectFiles({ fresh: true }), gitInputPaths);
              let artifactPersistenceSucceeded = false;
              let artifactPersistenceError: string | undefined;
              const finalText = streamedText || fullText;
              const artifactToPersist = parsedArtifact?.html
                ? parsedArtifact
                : artifactFromStandaloneHtml(finalText);
              if (artifactToPersist?.html) {
                const producedBeforeFallback = computeProducedFiles(beforeFileNames, nextFiles) ?? [];
                const sameTurnArtifactWrite =
                  await findSameTurnNonHtmlWriteForRecoveredArtifact({
                    artifact: artifactToPersist,
                    producedFiles: producedBeforeFallback,
                    readProjectText: readProjectHtml,
                  });
                const sameTurnHtmlWrite = sameTurnArtifactWrite
                  ? null
                  : await findSameTurnHtmlWriteForRecoveredArtifact({
                      artifactHtml: resolvePersistedArtifactHtml({
                        artifactHtml: artifactToPersist.html,
                        identifier: artifactToPersist.identifier,
                        sourceText: finalText,
                      }),
                      producedFiles: producedBeforeFallback,
                      readProjectHtml,
                    });
                const sameTurnWrite = sameTurnArtifactWrite ?? sameTurnHtmlWrite;
                if (sameTurnWrite) {
                  artifactPersistenceSucceeded = true;
                  savedArtifactRef.current = sameTurnWrite.name;
                  completionSelectedAutoOpen = true;
                  requestOpenFile(sameTurnWrite.name);
                } else {
                  const persistence = await persistArtifact(artifactToPersist, nextFiles, finalText);
                  if (persistence.ok) artifactPersistenceSucceeded = true;
                  else artifactPersistenceError = persistence.error;
                  nextFiles = excludeGitInputs(await refreshProjectFiles({ fresh: true }), gitInputPaths);
                }
              }
              const produced = computeProducedFiles(
                beforeFileNames,
                nextFiles,
                authoritativeArtifactPaths,
                project.id,
                projectDetail.resolvedDir,
              ) ?? [];
              // Completion half of the onboarding funnel: the first generation
              // in a recommendation-started project that actually produced a
              // previewable artifact. Gated on the same artifact-producing
              // condition as the first-artifact hint (a produced `.html`), so a
              // `succeeded` run that returned only text or a clarifying question
              // does NOT count. Fires once.
              if (
                ownsCurrentRun &&
                onboardingEntryRef.current &&
                !hasCompletedFirstOnboardingGeneration(project.id) &&
                finalRunStatus === 'succeeded' &&
                producedPreviewableArtifact(produced)
              ) {
                markFirstOnboardingGenerationCompleted(project.id);
                const entry = onboardingEntryRef.current;
                trackOnboardingFirstGenerationCompleted(analytics.track, {
                  entry_source: entry.source,
                  product_type: entry.productType,
                  recommendation_id: entry.recommendationId,
                });
                recordFirstLoopStep(analytics.track, 'generated', project.id);
              }
              const traceObjectFiles = computeTraceObjectFiles(
                beforeFileNames,
                nextFiles,
                [
                  ...traceTouchedFilePaths,
                  ...(authoritativeArtifactPaths ?? []),
                ],
                project.id,
                projectDetail.resolvedDir,
              ) ?? [];
              const turnArtifactToOpen = selectAutoOpenTurnArtifact(produced, nextFiles, {
                ...autoOpenArtifactOptions,
                turnStartedAt: startedAt,
                turnEndedAt: endedAt ?? null,
                agentTouchedFileNames: resolveAgentTouchedFileNames(
                  [
                    ...traceTouchedFilePaths,
                    ...(authoritativeArtifactPaths ?? []),
                  ],
                  nextFiles,
                  project.id,
                  projectDetail.resolvedDir,
                ),
              });
              const producedArtifactToOpen = selectAutoOpenProducedArtifact(
                [
                  ...excludeGitInputs(provenTraceTouchedFiles(), gitInputPaths),
                  ...(turnArtifactToOpen
                    ? [
                        nextFiles.find((file) => file.name === turnArtifactToOpen)
                          ?? { name: turnArtifactToOpen, path: turnArtifactToOpen },
                      ]
                    : []),
                ],
                autoOpenArtifactOptions,
              );
              if (producedArtifactToOpen) {
                completionSelectedAutoOpen = true;
                requestOpenFile(producedArtifactToOpen);
              }
              const deliveryCandidate: ChatMessage = {
                ...latestAssistantMsg,
                endedAt,
                runStatus: finalRunStatus,
                sessionMode: runSessionMode,
                producedFiles: produced,
                traceObjectFiles,
              };
              const deliveryOutcome = resolveDesignDeliveryOutcome({
                sessionMode: deliveryCandidate.sessionMode,
                runStatus: deliveryCandidate.runStatus,
                content: deliveryCandidate.content,
                events: deliveryCandidate.events,
                producedFileCount: produced.length,
                traceObjectFileCount: traceObjectFiles.length,
                artifactCount: daemonArtifactCount,
                persistenceSucceeded: artifactPersistenceSucceeded,
                persistenceFailed: artifactPersistenceError !== undefined,
              });
              const finalized = applyDesignDeliveryOutcome(
                deliveryCandidate,
                deliveryOutcome,
                artifactPersistenceError,
              );
              latestAssistantMsg = finalized;
              // Only the live completion path arms the experience survey. The
              // reattach and artifact-recovery paths below also settle on
              // `delivered`, but they do so while replaying a run that
              // finished before this page load — "how was that?" about work
              // the user cannot remember finishing is a worse question than
              // one not asked.
              if (deliveryOutcome === 'delivered') notifyArtifactDelivered();
              setMessages((curr) => {
                const updated = curr.map((m) =>
                  m.id === assistantId
                    ? finalized
                    : m,
                );
                persistMessage(finalized, { telemetryFinalized: true });
                return updated;
              });
              if (deliveryOutcome === 'no_result' || deliveryOutcome === 'delivery_failed') {
                setError(artifactPersistenceError ?? DESIGN_RESULT_MISSING_DETAIL);
                if (runCommentAttachments.length > 0) {
                  void patchAttachedStatuses(runCommentAttachments, 'failed');
                }
              }

            } finally {
              clearTraceTouchedFilePaths();
              if (finalizingRunId) finalizingLocalRunIdsRef.current.delete(finalizingRunId);
            }
          })();
          onProjectsRefresh();
        },
        onError: async (err: Error) => {
          clearProjectGitWorktreeInitialization(currentRunId);
          // Disconnect-time stamp, used as-is for non-generic-disconnect
          // failures. When the generic-disconnect retry-cap probe below
          // resolves a terminal daemon status, this is advanced to that
          // authoritative `updatedAt` so BOTH the assistant message row and
          // updateConversationLatestRun() (which drives the sidebar/dropdown
          // sort + duration) reflect the daemon's terminal time rather than
          // this stale pre-probe timestamp.
          let endedAt = Date.now();
          const errorCode = (err as Error & { code?: string }).code;
          const resumable = (err as Error & { resumable?: boolean }).resumable === true;
          let finalRunStatusAfterError: ChatMessage['runStatus'] = 'failed';
          let refreshConversationAfterError = false;
          // The final onError invocation whose retry-cap probe turns terminal
          // may arrive AFTER an earlier invocation already consumed
          // ownership via clearCurrentRunStreamingMarker (abortRef/cancelRef
          // are nulled out the first time, so a later call with the same
          // controller reads ownsCurrentRun as false). Track whether the
          // terminal-probe branches below already stamped the conversation
          // directly, so the unconditional call at the bottom does not need
          // (and must not double-apply) that same update.
          let conversationFinalizedInline = false;
          const failure = runFailureFieldsFromError(err);
          // A run superseded by a "send now" interrupt can still surface a
          // late disconnect error (e.g. a canceled stream that lost its
          // terminal SSE). It must not paint a global failure banner or
          // re-finalize its already-canceled assistant message once it was
          // tagged superseded. See the onDone above for the ownership rationale.
          const runMayFinalize =
            !supersededRunsRef.current.has(controller);
          textBuffer.flush();
          textBuffer.cancel();
          cancelSendTextBuffer();
          // The daemon refused a duplicate design-system enrichment because the
          // conversation already runs one (HTTP 409
          // DESIGN_SYSTEM_ENRICHMENT_IN_PROGRESS). The surviving run is the one
          // the user asked for, so this is not a failure worth a global banner;
          // only the duplicate turn itself records why it went nowhere.
          const duplicateEnrichmentRejected =
            errorCode === 'DESIGN_SYSTEM_ENRICHMENT_IN_PROGRESS';
          if (runMayFinalize) {
            if (!duplicateEnrichmentRejected) setRunError(err.message, assistantId);
            appendAssistantErrorEvent(assistantId, err.message, errorCode, failure);
            updateAssistant((prev) => ({
              ...prev,
              endedAt,
              runStatus: config.mode === 'api' || prev.runId || isActiveRunStatus(prev.runStatus)
                ? 'failed'
                : prev.runStatus,
              resumable,
            }));
            if (runCommentAttachments.length > 0) {
              void patchAttachedStatuses(runCommentAttachments, 'failed');
            }
          }
          // Mark the run as completed in the reattach registry so that
          // attachRecoverableRuns does not race it after streaming ends.
          // Without this guard, the spuriouslyFailedPending heuristic would
          // match a freshly-failed live run (no content, no producedFiles) and
          // attempt a daemon status fetch on a run the client already knows
          // failed — overwriting the assistant message's resumable flag with
          // the fetched status before the ChatPane has had a chance to render.
          //
          // EXCEPTION: the generic "daemon stream disconnected before run
          // completed" error is a browser-side SSE reconnect-budget exhaustion,
          // NOT an authoritative terminal failure.  The daemon may still report
          // the run as queued/running on the next tick, so we must leave the
          // runId eligible for attachRecoverableRuns to re-query.  Only seal
          // the registry entry on authoritative terminal failures (any error
          // that is NOT the generic disconnect message).
          // Generic disconnects share the transient-retry budget with the
          // reattach null-status path. As with the reattach path above, a null
          // status probe is not authoritative — it may be a transient fetch or
          // daemon hiccup — so keep the run eligible for future re-query unless
          // the daemon explicitly reports a terminal status.
          if (currentRunId) {
            if (isGenericDaemonDisconnect(err)) {
              const runIdForGenericDisconnect = currentRunId;
              const attempts =
                (genericDisconnectRetriesRef.current.get(runIdForGenericDisconnect) ?? 0) + 1;
              if (attempts >= MAX_TRANSIENT_RETRIES) {
                const backoffUntil = Date.now() + 3000;
                genericDisconnectRetriesRef.current.set(runIdForGenericDisconnect, attempts);
                genericDisconnectBackoffUntilRef.current.set(runIdForGenericDisconnect, backoffUntil);
                const backoffTimer = scheduleProjectTimeout(() => {
                  genericDisconnectBackoffUntilRef.current.delete(runIdForGenericDisconnect);
                  setRecoveryTick((t) => t + 1);
                }, 3000);
                const latestRunStatus = await fetchChatRunStatus(
                  runIdForGenericDisconnect,
                  projectRunWorkspaceContext,
                ).catch(() => null);
                if (latestRunStatus?.artifactPaths) {
                  authoritativeArtifactPaths = latestRunStatus.artifactPaths;
                  gitInputPaths = latestRunStatus.gitInputPaths;
                }
                if (!latestRunStatus || isActiveRunStatus(latestRunStatus.status)) {
                } else if (latestRunStatus.status === 'succeeded') {
                  if (
                    latestRunStatus.agentId === 'amr'
                    && typeof latestRunStatus.artifactCount === 'number'
                  ) {
                    publishDaemonRunFinishedEvent({
                      agentId: latestRunStatus.agentId,
                      runId: runIdForGenericDisconnect,
                      projectId: project.id,
                      conversationId: runConversationId,
                      result: 'success',
                      artifactCount: latestRunStatus.artifactCount,
                    });
                  }
                  clearProjectTimeout(backoffTimer);
                  // Advance the outer endedAt so updateConversationLatestRun()
                  // below adopts this same authoritative terminal timestamp,
                  // matching the message row's endedAt set further down.
                  endedAt = latestRunStatus.updatedAt;
                  if (runMayFinalize) {
                    setError(null);
                    updateAssistant((prev) => {
                      const recovered = removeErrorStatusEvent(prev, err.message, errorCode);
                      if (
                        !prev.producedFiles?.length
                        && (prev.content.trim().length > 0 || (prev.events?.length ?? 0) > 0)
                      ) {
                        return {
                          ...recovered,
                          content: '',
                          events: [],
                          // Adopt the daemon's authoritative terminal timestamp rather
                          // than the stale disconnect-time stamp taken when the generic
                          // disconnect first fired.
                          endedAt: latestRunStatus.updatedAt,
                          runStatus: 'succeeded',
                          ...(latestRunStatus.resumable !== undefined
                            ? { resumable: latestRunStatus.resumable }
                            : {}),
                        };
                      }
                      return {
                        ...recovered,
                        endedAt: latestRunStatus.updatedAt,
                        runStatus: 'succeeded',
                        ...(latestRunStatus.resumable !== undefined
                          ? { resumable: latestRunStatus.resumable }
                          : {}),
                      };
                    });
                    updateConversationLatestRun('succeeded', endedAt);
                    conversationFinalizedInline = true;
                  }
                  if (runCommentAttachments.length > 0) {
                    void patchAttachedStatuses(runCommentAttachments, 'needs_review');
                  }
                  finalRunStatusAfterError = 'succeeded';
                  refreshConversationAfterError = true;
                  genericDisconnectRetriesRef.current.delete(runIdForGenericDisconnect);
                  genericDisconnectBackoffUntilRef.current.delete(runIdForGenericDisconnect);
                } else {
                  clearProjectTimeout(backoffTimer);
                  // Same rationale as the succeeded branch above: keep the
                  // conversation-level stamp in step with the message row.
                  endedAt = latestRunStatus.updatedAt;
                  if (runMayFinalize) {
                    if (latestRunStatus.status === 'canceled') setError(null);
                    updateAssistant((prev) => ({
                      ...prev,
                      endedAt: latestRunStatus.updatedAt,
                      runStatus: latestRunStatus.status,
                      ...(latestRunStatus.resumable !== undefined
                        ? { resumable: latestRunStatus.resumable }
                        : {}),
                    }));
                    updateConversationLatestRun(latestRunStatus.status, endedAt);
                    conversationFinalizedInline = true;
                  }
                  finalRunStatusAfterError = latestRunStatus.status;
                  refreshConversationAfterError = true;
                  completedReattachRunsRef.current.add(runIdForGenericDisconnect);
                  genericDisconnectRetriesRef.current.delete(runIdForGenericDisconnect);
                  genericDisconnectBackoffUntilRef.current.delete(runIdForGenericDisconnect);
                }
              } else {
                genericDisconnectRetriesRef.current.set(runIdForGenericDisconnect, attempts);
              }
            } else {
              genericDisconnectRetriesRef.current.delete(currentRunId);
              genericDisconnectBackoffUntilRef.current.delete(currentRunId);
              completedReattachRunsRef.current.add(currentRunId);
            }
          }
          const ownsCurrentRun = clearCurrentRunStreamingMarker(
            runConversationId,
            controller,
            cancelController,
          );
          if (ownsCurrentRun && !conversationFinalizedInline) {
            updateConversationLatestRun(finalRunStatusAfterError, endedAt);
          }
          setMessages((curr) => {
            const finalized = curr.find((m) => m.id === assistantId);
            if (finalized) persistMessage(finalized, { telemetryFinalized: true });
            return curr;
          });
          if (refreshConversationAfterError) {
            scheduleConversationMessageRefresh(runConversationId);
          }
          const authoritativeTouchedPaths = [
            ...traceTouchedFilePaths,
            ...(authoritativeArtifactPaths ?? []),
          ];
          void (async () => {
            const nextFiles = excludeGitInputs(await refreshProjectFiles({ fresh: true }), gitInputPaths);
            if (authoritativeArtifactPaths === undefined) return;
            const produced = computeProducedFiles(
              beforeFileNames,
              nextFiles,
              authoritativeArtifactPaths,
              project.id,
              projectDetail.resolvedDir,
            ) ?? [];
            const traceObjectFiles = computeTraceObjectFiles(
              beforeFileNames,
              nextFiles,
              authoritativeTouchedPaths,
              project.id,
              projectDetail.resolvedDir,
            ) ?? [];
            updateMessageById(
              assistantId,
              (prev) => ({ ...prev, producedFiles: produced, traceObjectFiles }),
              true,
              { telemetryFinalized: true },
            );
          })().catch(() => {
            // Retain the last accepted file list while the daemon recovers.
          });
          clearTraceTouchedFilePaths();
        },
      };

      if (meta?.cancellationSignal?.aborted) return false;
      if (usesByokOpenCode && !byokOpenCodeAgent?.available) {
        handlers.onError(new Error(t(byokOpenCodeAgent
          ? 'chat.runError.byokRuntimeUnavailableMessage'
          : 'chat.runError.byokRuntimeUnverifiedMessage')));
        return true;
      }
      if (config.mode === 'daemon') {
        if (!config.agentId) {
          handlers.onError(new Error('Pick a local agent first (top bar).'));
          return true;
        }
        const choice = effectiveSelectedAgentChoice;
        const daemonByokOpenCode = config.agentId === 'byok-opencode';
        // v2 analytics: when the active project is a DS workspace
        // (created by `prepareCreatedDesignSystemProject`, identifiable
        // by `metadata.importedFrom === 'design-system'`), every run
        // started from this composer is a DS-variant run. Pass
        // analyticsHints so the daemon emits run_created /
        // run_finished under `page_name=design_system_project`,
        // `area=design_system_generation`, `project_kind=design_system`.
        // The first-ever message into a DS workspace is the auto-sent
        // generation kickoff (entry_from=`onboarding_design_system` is
        // the doc's name for "DS create flow handed off to the agent");
        // subsequent messages are review-driven regenerations
        // (`regenerate_from_review`). Use `messages.length === 0` —
        // truer than autoSendFirstMessageRef which races StrictMode
        // remounts + sessionStorage clears.
        const isDesignSystemWorkspaceProject =
          project.metadata?.importedFrom === 'design-system';
        const dsEntryFrom: 'onboarding_design_system' | 'regenerate_from_review' =
          messages.length === 0
            ? 'onboarding_design_system'
            : 'regenerate_from_review';
        const dsAnalyticsHints = isDesignSystemWorkspaceProject
          ? {
              entryFrom: dsEntryFrom,
              projectKind: 'design_system' as const,
              designSystemRunContext: {
                origin: 'manual_create' as const,
              },
            }
          : undefined;
        // A caller-supplied entry_from (e.g. 'resume_continue' from the
        // resumable-failure Continue action) overrides the DS default so the
        // run is attributed to the affordance that started it.
        //
        // Session-dimension hints are stamped on every real run creation (this
        // path only runs for non-queued sends): claim the next 0-based turn
        // index for this browser session, and flag whether the project already
        // had a generated artifact (project-scoped) so the run reads as an edit
        // rather than a first creation.
        const sessionTurn = claimRunTurnIndex();
        // Per-project run turn index (project-lifetime, localStorage-backed):
        // "within THIS project, which prompt / follow-up is this?". Sibling to
        // the session-wide `sessionTurn` above — claimed together per real run
        // so run_created / run_finished carry both the session-global and the
        // project-scoped sequence.
        const projectTurn = claimProjectTurnIndex(project.id);
        const hasExistingArtifact = projectFilesRef.current.some(
          (file) => Boolean(file.artifactManifest),
        );
        const runAnalyticsHints = {
          ...(dsAnalyticsHints ?? {}),
          ...(meta?.entryFrom ? { entryFrom: meta.entryFrom } : {}),
          ...(sessionTurn
            ? { turnIndex: sessionTurn.turnIndex, isFirstRun: sessionTurn.isFirstRun }
            : {}),
          ...(projectTurn ? { projectTurnIndex: projectTurn.projectTurnIndex } : {}),
          ...(meta?.dsEnrichment ? { dsEnrichment: true } : {}),
          hasExistingArtifact,
          runtimeType: daemonByokOpenCode
            ? ('byok' as const)
            : config.agentId === 'amr'
              ? ('amr_cloud' as const)
              : ('local_cli' as const),
          taskExecutionId: taskAnalytics.taskExecutionId,
          initialRunId: taskAnalytics.initialRunId,
          sourceRunId: taskAnalytics.sourceRunId,
          taskRunIndex: taskAnalytics.taskRunIndex,
          recoveryActionType: taskAnalytics.recoveryActionType,
          recoveryActionInstanceId: taskAnalytics.recoveryActionInstanceId,
        };
        void streamViaDaemon({
          executionSelection: localExecution ?? selectionForConfig(config),
          agentId: config.agentId,
          history: nextHistory,
          signal: controller.signal,
          cancelSignal: cancelController.signal,
          handlers,
          projectId: project.id,
          conversationId: runConversationId,
          userMessageId: linkedDirAccessRequestId ? null : userMsg.id,
          linkedDirAccessRequestId,
          developmentAction: userMsg.developmentAction,
          actionCard: userMsg.actionCard,
          assistantMessageId: assistantId,
          clientRequestId,
          ...projectSkill,
          skillIds: Array.isArray(meta?.skillIds) ? meta.skillIds : [],
          context: runContext,
          designSystemId: null,
          workspaceContext: projectRunWorkspaceContext,
          attachments: runAttachments.map((a) => a.path),
          commentAttachments: runCommentAttachments,
          sessionMode: runSessionMode,
          appliedPluginSnapshotId:
            meta?.appliedPluginSnapshotId ?? meta?.appliedPluginSnapshot?.snapshotId ?? null,
          research: meta?.research,
          mediaExecution: mediaExecutionPolicyForProjectMetadata(project.metadata),
          model: daemonByokOpenCode ? config.model : choice?.model ?? null,
          reasoning: daemonByokOpenCode ? null : choice?.reasoning ?? null,
          serviceTier: daemonByokOpenCode ? null : choice?.serviceTier ?? null,
          ...(daemonByokOpenCode && byokOpenCodeProvider
            ? { byokProvider: byokOpenCodeProvider }
            : {}),
          ...(daemonByokOpenCode
            ? {
                byokMediaDefaults: byokMediaDefaultsForRun({
                  imageModelOverride: byokImageModelOverride,
                  videoModelOverride: byokVideoModelOverride,
                  speechModelOverride: byokSpeechModelOverride,
                  speechVoiceOverride: byokSpeechVoiceOverride,
                  config,
                  imageModelOptions: byokImageModelOptionsPV,
                  videoModelOptions: byokVideoModelOptionsPV,
                  speechModelOptions: byokSpeechModelOptionsPV,
                }),
              }
            : {}),
          titleGeneration: isFirstTurn ? { enabled: true } : undefined,
          locale,
          ...(meta?.strategyTaskExecutionId
            ? { taskExecutionId: meta.strategyTaskExecutionId }
            : {}),
          ...(runAnalyticsHints ? { analyticsHints: runAnalyticsHints } : {}),
          onStrategyTaskSettled: (strategyTask) => {
            const settledFields = strategySettledMessageFields(strategyTask);
            if (!settledFields) return;
            latestAssistantMsg = { ...latestAssistantMsg, ...settledFields };
            updateMessageById(
              assistantId,
              (prev) => ({ ...prev, ...settledFields }),
              true,
            );
          },
          onRunCreated: (runId, strategyTask) => {
            // A successor boundary must include the final predecessor delta
            // and buffered text event even when the 250ms UI batch has not
            // fired yet.
            textBuffer.flush();
            const resolvedTaskAnalytics = {
              ...taskAnalytics,
              initialRunId: taskAnalytics.initialRunId ?? runId,
            };
            const strategyTaskExecutionId = strategyTask?.taskExecutionId
              ?? meta?.strategyTaskExecutionId;
            const isTaskSuccessor = Boolean(
              strategyTask
              && latestAssistantMsg.runId
              && latestAssistantMsg.runId !== runId,
            );
            const pinnedAssistant = {
              ...latestAssistantMsg,
              runId,
              runStatus: 'queued' as const,
              taskAnalytics: resolvedTaskAnalytics,
              ...(strategyTaskExecutionId ? { strategyTaskExecutionId } : {}),
              ...(isTaskSuccessor
                ? {
                    strategyTaskPrefixLength: latestAssistantMsg.content.length,
                    strategyTaskPrefixEventCount: latestAssistantMsg.events?.length ?? 0,
                  }
                : {}),
              lastRunEventId: undefined,
            };
            latestAssistantMsg = pinnedAssistant;
            currentRunId = runId;
            // The view may already be on a different project/conversation;
            // pin the daemon run to the original row so returning can reattach.
            void saveMessage(project.id, runConversationId, pinnedAssistant, {
              workspaceContext: projectRunWorkspaceContext,
            });
            updateMessageById(assistantId, (prev) => ({
              ...prev,
              runId,
              runStatus: 'queued',
              taskAnalytics: resolvedTaskAnalytics,
              ...(strategyTaskExecutionId ? { strategyTaskExecutionId } : {}),
              ...(isTaskSuccessor
                ? {
                    strategyTaskPrefixLength: prev.content.length,
                    strategyTaskPrefixEventCount: prev.events?.length ?? 0,
                  }
                : {}),
              lastRunEventId: undefined,
            }));
          },
          onArtifactPaths: (paths, inputs) => {
            authoritativeArtifactPaths = paths;
            gitInputPaths = inputs;
          },
          onRunStatus: (runStatus) => {
            const endedAt = isTerminalRunStatus(runStatus) ? Date.now() : undefined;
            const runMayFinalize =
              !supersededRunsRef.current.has(controller);
            updateMessageById(
              assistantId,
              (prev) => ({
                ...prev,
                runStatus,
                endedAt: endedAt === undefined ? prev.endedAt : prev.endedAt ?? endedAt,
              }),
              true,
              runStatus === 'canceled' ? { telemetryFinalized: true } : undefined,
            );
            if (!runMayFinalize) return;
            updateConversationLatestRun(runStatus, endedAt);
            if (isTerminalRunStatus(runStatus)) {
              clearCurrentRunStreamingMarker(runConversationId, controller, cancelController);
              scheduleConversationMessageRefresh(runConversationId);
              if (runStatus !== 'succeeded') clearTraceTouchedFilePaths();
            }
          },
          onRunEventId: (lastRunEventId) => {
            updateMessageById(assistantId, (prev) => ({ ...prev, lastRunEventId }));
            persistAssistantSoon();
          },
        });
        return true;
      } else {
        if (config.apiProtocol === 'bedrock') {
          handlers.onError(new Error(BEDROCK_BYOK_UNSUPPORTED_MESSAGE));
          return true;
        }
        // Mirror the daemon chat-route memory hook for BYOK chats. The
        // CLI path runs `extractFromMessage` BEFORE composing the prompt
        // (so an explicit "remember: X" / "我是 X" marker in this turn's
        // user message lands in memory in time for this turn's system
        // prompt), then queues `extractWithLLM` on child close (so the
        // small-model pass picks up implicit facts from the full
        // user+assistant exchange). BYOK chats never hit that route, so
        // we replicate both phases here against `/api/memory/extract`.
        // Without this, the Memory tab / model picker is a no-op for
        // BYOK users even though the UI saves model + index + entries
        // for that mode.
        const userText = (userMsg.content ?? '').trim();
        // Forward the per-call BYOK provider snapshot so "Same as chat"
        // memory extraction uses the same vendor, endpoint, key and model as
        // the run. The daemon consumes it for this request only.
        const byokChatProvider = byokOpenCodeProvider
          ? {
              connectionId: config.executionSelection?.kind === 'api' ? config.executionSelection.connectionId : undefined,
              provider: byokOpenCodeProvider.protocol,
              apiKey: byokOpenCodeProvider.apiKey,
              baseUrl: byokOpenCodeProvider.baseUrl,
              apiVersion: byokOpenCodeProvider.apiVersion,
              model: byokOpenCodeProvider.model,
            }
          : undefined;
        if (userText.length > 0) {
          try {
            await fetch('/api/memory/extract', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                userMessage: userText,
                projectId: project.id,
                conversationId: runConversationId,
                chatProvider: byokChatProvider,
              }),
            });
          } catch {
            // Best-effort: memory extraction must never block the
            // chat. The daemon's SSE bus will catch up the Memory tab
            // on the next event.
          }
        }
        pushEvent({ kind: 'status', label: 'requesting', detail: config.model });
        const byokOpenCodeHistory = await historyWithApiAttachmentContext(
          historyWithCommentAttachmentContext(
            historyWithWorkspaceContext(nextHistory, userMsg.id, runContext),
            userMsg.id,
          ),
          userMsg.id,
          project.id,
          projectFiles,
          {
            omitNativeImageAttachments: usesAnthropicProxy(config),
            workspaceContext: projectRunWorkspaceContext,
          },
        );
        // Session-dimension hints on the BYOK-OpenCode path too, so
        // run_created / run_finished carry the same session-global and
        // project-scoped run sequence on every runtime (cli / amr / byok).
        const byokSessionTurn = claimRunTurnIndex();
        const byokProjectTurn = claimProjectTurnIndex(project.id);
        const byokHasExistingArtifact = projectFilesRef.current.some(
          (file) => Boolean(file.artifactManifest),
        );
        void streamViaDaemon({
          executionSelection: localExecution ?? selectionForConfig(config),
          agentId: 'byok-opencode',
          history: byokOpenCodeHistory,
          currentPrompt: userMsg.content,
          signal: controller.signal,
          cancelSignal: cancelController.signal,
          handlers,
          projectId: project.id,
          conversationId: runConversationId,
          userMessageId: linkedDirAccessRequestId ? null : userMsg.id,
          linkedDirAccessRequestId,
          assistantMessageId: assistantId,
          clientRequestId,
          ...projectSkill,
          skillIds: Array.isArray(meta?.skillIds) ? meta.skillIds : [],
          context: runContext,
          designSystemId: null,
          workspaceContext: projectRunWorkspaceContext,
          attachments: runAttachments.map((a) => a.path),
          commentAttachments: runCommentAttachments,
          sessionMode: runSessionMode,
          appliedPluginSnapshotId:
            meta?.appliedPluginSnapshotId ?? meta?.appliedPluginSnapshot?.snapshotId ?? null,
          research: meta?.research,
          mediaExecution: mediaExecutionPolicyForProjectMetadata(project.metadata),
          model: config.model,
          reasoning: null,
          serviceTier: null,
          ...(byokOpenCodeProvider ? { byokProvider: byokOpenCodeProvider } : {}),
          byokMediaDefaults: byokMediaDefaultsForRun({
            imageModelOverride: byokImageModelOverride,
            videoModelOverride: byokVideoModelOverride,
            speechModelOverride: byokSpeechModelOverride,
            speechVoiceOverride: byokSpeechVoiceOverride,
            config,
            imageModelOptions: byokImageModelOptionsPV,
            videoModelOptions: byokVideoModelOptionsPV,
            speechModelOptions: byokSpeechModelOptionsPV,
          }),
          titleGeneration: isFirstTurn ? { enabled: true } : undefined,
          locale,
          ...(meta?.strategyTaskExecutionId
            ? { taskExecutionId: meta.strategyTaskExecutionId }
            : {}),
          analyticsHints: {
            ...(meta?.entryFrom ? { entryFrom: meta.entryFrom } : {}),
            ...(byokSessionTurn
              ? { turnIndex: byokSessionTurn.turnIndex, isFirstRun: byokSessionTurn.isFirstRun }
              : {}),
            ...(byokProjectTurn ? { projectTurnIndex: byokProjectTurn.projectTurnIndex } : {}),
            hasExistingArtifact: byokHasExistingArtifact,
            runtimeType: 'byok',
            taskExecutionId: taskAnalytics.taskExecutionId,
            initialRunId: taskAnalytics.initialRunId,
            sourceRunId: taskAnalytics.sourceRunId,
            taskRunIndex: taskAnalytics.taskRunIndex,
            recoveryActionType: taskAnalytics.recoveryActionType,
            recoveryActionInstanceId: taskAnalytics.recoveryActionInstanceId,
          },
          onRunCreated: (runId, strategyTask) => {
            textBuffer.flush();
            const resolvedTaskAnalytics = {
              ...taskAnalytics,
              initialRunId: taskAnalytics.initialRunId ?? runId,
            };
            const strategyTaskExecutionId = strategyTask?.taskExecutionId
              ?? meta?.strategyTaskExecutionId;
            const isTaskSuccessor = Boolean(
              strategyTask
              && latestAssistantMsg.runId
              && latestAssistantMsg.runId !== runId,
            );
            const pinnedAssistant = {
              ...latestAssistantMsg,
              runId,
              runStatus: 'queued' as const,
              taskAnalytics: resolvedTaskAnalytics,
              ...(strategyTaskExecutionId ? { strategyTaskExecutionId } : {}),
              ...(isTaskSuccessor
                ? {
                    strategyTaskPrefixLength: latestAssistantMsg.content.length,
                    strategyTaskPrefixEventCount: latestAssistantMsg.events?.length ?? 0,
                  }
                : {}),
              lastRunEventId: undefined,
            };
            latestAssistantMsg = pinnedAssistant;
            void saveMessage(project.id, runConversationId, pinnedAssistant, {
              workspaceContext: projectRunWorkspaceContext,
            });
            updateMessageById(assistantId, (prev) => ({
              ...prev,
              runId,
              runStatus: 'queued',
              taskAnalytics: resolvedTaskAnalytics,
              ...(strategyTaskExecutionId ? { strategyTaskExecutionId } : {}),
              ...(isTaskSuccessor
                ? {
                    strategyTaskPrefixLength: prev.content.length,
                    strategyTaskPrefixEventCount: prev.events?.length ?? 0,
                  }
                : {}),
              lastRunEventId: undefined,
            }));
          },
          onRunStatus: (runStatus) => {
            const endedAt = isTerminalRunStatus(runStatus) ? Date.now() : undefined;
            const runMayFinalize = !supersededRunsRef.current.has(controller);
            updateMessageById(
              assistantId,
              (prev) => ({
                ...prev,
                runStatus,
                endedAt: endedAt === undefined ? prev.endedAt : prev.endedAt ?? endedAt,
              }),
              true,
              runStatus === 'canceled' ? { telemetryFinalized: true } : undefined,
            );
            if (!runMayFinalize) return;
            updateConversationLatestRun(runStatus, endedAt);
            if (isTerminalRunStatus(runStatus)) {
              clearCurrentRunStreamingMarker(runConversationId, controller, cancelController);
              scheduleConversationMessageRefresh(runConversationId);
            }
          },
          onRunEventId: (lastRunEventId) => {
            updateMessageById(assistantId, (prev) => ({ ...prev, lastRunEventId }));
            persistAssistantSoon();
          },
        });
        return true;
      }
    },
    [
      attachedComments,
      activeConversationId,
      activeSessionMode,
      currentConversationBusy,
      queueChatSendForCurrentConversation,
      stopActiveConversationRun,
      supersedeActiveConversationRun,
      messages,
      config,
      locale,
      t,
      agentsById,
      usesByokOpenCode,
      byokOpenCodeAgent,
      executionDetecting,
      onTouchProject,
      project.id,
      project.workspaceId,
      projectDesignSystemId,
      runtimeDesignSystemId,
      project.name,
      projectFiles,
      refreshProjectFiles,
      refreshLiveArtifacts,
      readProjectHtml,
      requestOpenFile,
      persistMessage,
      persistMessageById,

      patchAttachedStatuses,
      updateMessageById,
      markStreamingConversation,
      clearStreamingMarker,
      clearCurrentRunStreamingMarker,
      clearProjectTimeout,
      scheduleConversationMessageRefresh,
      scheduleProjectTimeout,
      onProjectsRefresh,
      onProjectChange,
      onOpenSettings,
      byokImageModelOverride,
      byokVideoModelOverride,
      byokSpeechModelOverride,
      byokSpeechVoiceOverride,
      byokImageModelOptionsPV,
      byokVideoModelOptionsPV,
      byokSpeechModelOptionsPV,
      projectRunPreflightContext,
      projectRunAuthorityKey,
      projectRunWorkspaceContext,
      projectRunHasBillableAmrPrincipal,
      projectMutationReadOnly,
      projectWorkspaceScopeState.scope,
      saveConversationTitle,
    ],
  );

  const previewCommandRef = useRef<PreviewCommand>(null);
  const latestComposerSendRef = useRef({ config, handleSend });
  latestComposerSendRef.current = { config, handleSend };
  const handleComposerSend = useCallback(
    async (
      prompt: string,
      attachments: ChatAttachment[],
      commentAttachments: ChatCommentAttachment[],
      meta?: ChatSendMeta,
    ): Promise<ChatSendOutcome> => {
      if (byokOpenCodeDetecting && !meta?.queueOnly) return 'restore-draft';
      if (meta?.cancellationSignal?.aborted) return 'restore-draft';
      const isDevelopmentSend = Boolean(meta?.developmentAction);
      if (isDevelopmentSend) developmentSendInFlightRef.current += 1;
      try {
        // Only standalone submissions can be consumed by Developer tools. Keep
        // queued turns, explicit context and the menu's own AI handoff intact.
        if (!currentConversationActionDisabled && !meta?.queueOnly && !meta?.developmentAction
          && !meta?.actionCard && !meta?.research && !meta?.skillIds?.length
          && !meta?.appliedPluginSnapshot && !meta?.appliedPluginSnapshotId
          && !attachments.length && !commentAttachments.length
          && !meta?.context?.workspaceItems?.some(item => !workspaceContextItemEqual(item, activeWorkspaceContext))
          && !Object.keys(meta?.context ?? {}).some(key => key !== 'currentFile' && key !== 'workspaceItems')) {
          const preview = previewCommandRef.current?.(prompt);
          if (preview) return preview;
        }
        if (config.mode === 'daemon' && restoredAgents && waitForModelCheck && !meta?.queueOnly) {
          const checked = await waitForModelCheck();
          if (meta?.cancellationSignal?.aborted) return 'restore-draft';
          if (activeAuthorizationLifetimeRef.current !== projectAuthorizationKey
            || activeConversationIdRef.current !== activeConversationId) return 'restore-draft';
          const current = latestComposerSendRef.current;
          if (!checked || !isSameVerifiedCliModel(
            { config, agents: restoredAgents },
            { config: current.config, agents: checked.agents },
          )) {
            setError(t('chat.runError.modelUnavailableMessage'));
            return 'restore-draft';
          }
          const accepted = await current.handleSend(prompt, attachments, commentAttachments, {
            ...meta,
            acceptQueuedSend: true,
          });
          return accepted ? undefined : 'restore-draft';
        }
        if (isDevelopmentSend) {
          // Developer-tools actions take over the conversation: report the
          // real handoff outcome so the menu can restore its draft on
          // rejection, and keep auto-drain paused until the handoff settles.
          const current = latestComposerSendRef.current;
          const accepted = await current.handleSend(prompt, attachments, commentAttachments, meta);
          return accepted ? undefined : 'restore-draft';
        }
        void handleSend(prompt, attachments, commentAttachments, meta);
      } finally {
        if (isDevelopmentSend) {
          developmentSendInFlightRef.current = Math.max(
            0,
            developmentSendInFlightRef.current - 1,
          );
          if (developmentSendInFlightRef.current === 0) {
            scheduleProjectTimeout(
              () => setQueuedAutoStartTick((tick) => tick + 1),
              0,
            );
          }
        }
      }
    },
    [activeConversationId, activeWorkspaceContext, byokOpenCodeDetecting, config, currentConversationActionDisabled, handleSend, projectAuthorizationKey, restoredAgents, scheduleProjectTimeout, t, waitForModelCheck],
  );

  const handleDevelopmentPrompt = useCallback(
    (
      prompt: string,
      developmentAction: DevelopmentAction,
      cancellationSignal?: AbortSignal,
    ) => {
      setWorkspaceFocused(false);
      return handleComposerSend(prompt, [], [], { developmentAction, cancellationSignal });
    },
    [handleComposerSend],
  );

  // Preparing a developer-tools prompt (start preview / compile artifact) runs
  // before the agent is contacted. The chat stays locked from the click until
  // the prompt has really been sent, so an interleaved message cannot break the
  // ownership the daemon derives from the latest user turn.
  const [developmentPreparation, setDevelopmentPreparation] = useState<DevelopmentAction | null>(null);
  const developmentPreparationToken = useRef(0);
  const developmentPreparationCancelRef = useRef<(() => void) | null>(null);
  const beginDevelopmentPreparation = useCallback((action: DevelopmentAction, cancel: () => void) => {
    const token = ++developmentPreparationToken.current;
    developmentPreparationCancelRef.current = cancel;
    setDevelopmentPreparation(action);
    return () => {
      if (developmentPreparationToken.current !== token) return;
      // Composer unlocking is not preparation completion: after the prompt is
      // handed off, Stop must still be able to cancel the observed startup.
      setDevelopmentPreparation(null);
    };
  }, []);
  const cancelDevelopmentPreparation = useCallback(() => {
    developerToolsActivityRef.current?.cancel();
    developmentPreparationCancelRef.current?.();
    developmentPreparationCancelRef.current = null;
  }, []);

  // Cancel every in-flight run for the current conversation (the user's own
  // streaming turn plus any reattached runs), mark their assistant messages
  // canceled, and drop the streaming state. Defined here — ahead of the
  // queued-send handlers — because "send now" interrupts the active run to
  // make room for the prioritized send.
  const handleStop = useCallback(() => {
    const stoppedAt = Date.now();
    cancelDevelopmentPreparation();
    const programmaticBrandId = isProgrammaticBrandExtractionProject(currentProject.metadata)
      ? currentProject.metadata?.brandId?.trim() || ''
      : '';
    if (programmaticBrandId) {
      void Promise.resolve(cancelBrandExtraction(programmaticBrandId))
        .then((result) => {
          if (result.ok && isBrandStatusValue(result.status)) {
            setBrandExtractionStatusOverride({
              brandId: programmaticBrandId,
              status: result.status,
            });
          }
        })
        .finally(() => {
          void (async () => {
            await Promise.allSettled([
              projectDetail.refresh(),
              Promise.resolve(onProjectsRefresh()),
              Promise.resolve(onDesignSystemsRefresh?.()),
              refreshWorkspaceItems(),
            ]);
            bumpFilesRefresh();
            requestOpenFile(DESIGN_SYSTEM_TAB);
          })();
        });
    }
    stopActiveConversationRun(messagesRef.current, stoppedAt);
  }, [
    cancelDevelopmentPreparation,
    currentProject.metadata,
    onDesignSystemsRefresh,
    onProjectsRefresh,
    projectDetail.refresh,
    requestOpenFile,
    refreshWorkspaceItems,
    stopActiveConversationRun,
  ]);

  const stopDevelopmentConversation = useCallback((action: DevelopmentAction) => {
    if (messagesConversationIdRef.current !== activeConversationIdRef.current) return;
    const streamingHere = streamingConversationIdRef.current === activeConversationIdRef.current;
    if (!isActiveDevelopmentConversationAction(messagesRef.current, action, streamingHere)) return;
    handleStop();
  }, [handleStop]);

  // Flip the deck preview to the slide a queued send's marked element lives on
  // the moment that send starts processing. No-op for plain prompts or marks
  // without a slide index; FileWorkspace/FileViewer ignore it unless the named
  // file is the open deck.
  const armSlideNavForQueuedSend = useCallback((item: QueuedChatSend) => {
    const target = queuedSlideNavTarget(item.commentAttachments);
    if (!target) return;
    setSlideNavRequest({ name: target.filePath, slideIndex: target.slideIndex, nonce: Date.now() });
  }, []);

  const sendQueuedChatSendNow = useCallback((id: string) => {
    if (executionDetecting) return;
    const item = queuedChatSendsRef.current.find((candidate) => candidate.id === id);
    if (!item) return;
    if (currentConversationBusy) {
      // "Send now" while the agent is still working: the user has explicitly
      // chosen this turn over the in-flight one, so interrupt the running run
      // and move this item to the front. Stopping flips the conversation out
      // of its busy state, and the auto-start effect below then flushes the
      // now-first queued send — reusing the same path as a natural completion,
      // so runs never overlap.
      //
      // Record the runs we're superseding BEFORE handleStop() clears the active
      // refs. The daemon still delivers a late terminal callback for the
      // canceled run; tagging its controller here lets those callbacks be
      // recognized as stale and skip every current-run side effect, even if the
      // replacement send hasn't attached yet.
      if (abortRef.current) supersededRunsRef.current.add(abortRef.current);
      for (const controller of reattachControllersRef.current.values()) {
        supersededRunsRef.current.add(controller);
      }
      // The interrupted turn moved its preview-comment attachments to
      // 'applying' when it started; since we now suppress its terminal
      // callbacks, reset them to 'open' so they don't stay stuck mid-apply.
      // Reset ONLY the in-flight run's comments: queued sends (including the
      // one being prioritized) also hold their attachments in 'applying', and
      // those must stay reserved — the replacement run re-applies them. The
      // in-flight run's comments are exactly the 'applying' ones not owned by
      // any queued send.
      const queuedCommentIds = new Set(
        queuedChatSendsRef.current.flatMap((send) =>
          send.commentAttachments.map((attachment) => attachment.id),
        ),
      );
      const stuckApplying = previewCommentsRef.current.filter(
        (comment) => comment.status === 'applying' && !queuedCommentIds.has(comment.id),
      );
      if (stuckApplying.length > 0) {
        const resetIds = new Set(stuckApplying.map((comment) => comment.id));
        commitPreviewComments((current) =>
          current.map((comment) =>
            resetIds.has(comment.id) ? { ...comment, status: 'open' } : comment,
          ),
        );
        void Promise.all(
          stuckApplying.map((comment) =>
            patchPreviewCommentStatus(
              project.id,
              comment.conversationId,
              comment.id,
              'open',
              projectRunWorkspaceContext,
            ),
          ),
        ).catch(() => {});
      }
      prioritizeQueuedChatSend(id);
      handleStop();
      return;
    }
    void (async () => {
      armSlideNavForQueuedSend(item);
      const started = await handleSend(
        item.prompt,
        item.attachments,
        item.commentAttachments,
        { ...(item.meta ?? {}), queueDrain: true },
      );
      if (started) removeQueuedChatSend(id);
    })();
  }, [armSlideNavForQueuedSend, executionDetecting, commitPreviewComments, currentConversationBusy, handleSend, handleStop, prioritizeQueuedChatSend, project.id, removeQueuedChatSend, projectRunWorkspaceContext]);

  useEffect(() => {
    if (developmentSendInFlightRef.current > 0) return;
    if (currentConversationBusy) {
      startingQueuedChatSendIdRef.current = null;
      return;
    }
    if (executionDetecting || startingQueuedChatSendIdRef.current) return;
    if (!activeConversationId) return;
    if (messagesConversationIdRef.current !== activeConversationId) return;
    // Queue paused by the balance gate: don't re-drain (and re-pop the
    // dialog) on unrelated state churn while AMR is still the agent. The
    // manual "run now" path below bypasses this deliberately, and switching
    // agents makes the pause irrelevant.
    if (
      config.mode === 'daemon' &&
      config.agentId === 'amr' &&
      amrGatePausedQueueConversationsRef.current.has(activeConversationId)
    ) {
      return;
    }
    const next = queuedChatSendsRef.current.find(
      (item) => item.conversationId === activeConversationId,
    );
    if (!next) return;
    startingQueuedChatSendIdRef.current = next.id;
    armSlideNavForQueuedSend(next);
    void (async () => {
      const started = await handleSend(
        next.prompt,
        next.attachments,
        next.commentAttachments,
        { ...(next.meta ?? {}), queueDrain: true },
      );
      if (!started) {
        if (startingQueuedChatSendIdRef.current === next.id) {
          startingQueuedChatSendIdRef.current = null;
        }
        return;
      }
      removeQueuedChatSend(next.id);
      scheduleProjectTimeout(() => {
        if (startingQueuedChatSendIdRef.current !== next.id) return;
        startingQueuedChatSendIdRef.current = null;
        setQueuedAutoStartTick((tick) => tick + 1);
      }, 0);
    })();
  }, [
    activeConversationId,
    armSlideNavForQueuedSend,
    executionDetecting,
    config.mode,
    config.agentId,
    currentConversationBusy,
    queuedAutoStartTick,
    queuedChatSends,
    handleSend,
    removeQueuedChatSend,
    scheduleProjectTimeout,
  ]);

  const handleRetry = useCallback(
    (
      assistantMessage: ChatMessage,
      recoveryActionType: TrackingRunRecoveryActionType = 'manual_retry',
    ) => {
      if (currentConversationActionDisabled) return;
      void handleSend('', [], [], {
        retryOfAssistantId: assistantMessage.id,
        taskAnalytics: buildRecoveryTaskAnalytics(
          messages,
          assistantMessage,
          recoveryActionType,
        ),
      });
    },
    [currentConversationActionDisabled, handleSend, messages],
  );

  // "Continue" on a resumable failed run: send a fresh turn in the same
  // conversation. For a session-resuming runtime (Claude) the daemon persisted
  // the failed run's CLI session, so this turn resumes it (`--resume`) and the
  // agent continues from its committed work instead of restarting. Mirrors the
  // "Continue remaining tasks" affordance; unlike Retry it does not replay the
  // prior turn from scratch. Tagged `entryFrom: 'resume_continue'` so
  // run_created / run_finished can quantify how often resume fires and whether
  // it recovers (the whole point is to show the mechanism lowers failure rate).
  const handleResumeRun = useCallback(
    (assistantMessage: ChatMessage) => {
      if (currentConversationActionDisabled) return;
      void handleSend(RESUME_CONTINUE_PROMPT, [], [], {
        entryFrom: 'resume_continue',
        taskAnalytics: buildRecoveryTaskAnalytics(
          messages,
          assistantMessage,
          'resume_run',
        ),
      });
    },
    [currentConversationActionDisabled, handleSend, messages],
  );

  const handleSwitchToByokForPermissionRecovery = useCallback(
    (failedAssistant: ChatMessage) => {
      setError(null);
      if (byokPreflightBlockReason(config)) {
        onOpenSettings('execution');
        return;
      }
      if (!activeConversationId) return;
      byokPermissionRetryRef.current = {
        conversationId: activeConversationId,
        failedAssistant,
      };
      onModeChange('api');
    },
    [activeConversationId, config, onModeChange, onOpenSettings],
  );

  useEffect(() => {
    const pending = byokPermissionRetryRef.current;
    if (!pending || config.mode !== 'api') return;
    if (pending.conversationId !== activeConversationId) {
      byokPermissionRetryRef.current = null;
      return;
    }
    if (currentConversationActionDisabled) return;
    byokPermissionRetryRef.current = null;
    handleRetry(pending.failedAssistant, 'switch_runtime_retry');
  }, [
    activeConversationId,
    config.mode,
    currentConversationActionDisabled,
    handleRetry,
  ]);

  // Only a run that already used AMR can resume after AMR authorization.
  const handleAmrAuthorizationRetry = useCallback(
    (failedAssistant: ChatMessage) => {
      if (currentConversationActionDisabled || failedAssistant.agentId !== 'amr') return;
      if (
        activeConversationId
        && amrAuthRetryMountIdRef.current
        && onArmAmrAuthRetryContinuation
      ) {
        onArmAmrAuthRetryContinuation({
          projectId: project.id,
          conversationId: activeConversationId,
          assistantId: failedAssistant.id,
          workspaceIdentityKey: projectRunAuthorityKey,
          originMountId: amrAuthRetryMountIdRef.current,
        });
      }
      onModeChange('daemon');
      onAgentChange('amr');
      onOpenAmrSettings?.();
    },
    [
      activeConversationId,
      currentConversationActionDisabled,
      onAgentChange,
      onArmAmrAuthRetryContinuation,
      onModeChange,
      onOpenAmrSettings,
      project.id,
      projectRunAuthorityKey,
    ],
  );
  // PR #3157: Antigravity's `agy -p` cannot complete OAuth on its own,
  // so the auth banner offers a one-click "Sign in via terminal"
  // button that POSTs to the daemon. The daemon opens a system
  // Terminal running `agy` (osascript / x-terminal-emulator /
  // `cmd /c start`); the user finishes Google sign-in there and then
  // clicks Retry to redo the chat run. We don't auto-retry because
  // the OAuth completion happens externally with no reliable signal
  // back to the chat — the secondary Retry button on the same banner
  // covers the manual case.
  const handleLaunchAntigravityOauth = useCallback(async () => {
    try {
      const { launchAntigravityOauth } = await import('../providers/daemon');
      const result = await launchAntigravityOauth();
      if (!result.ok) {
        // Surface the daemon-side reason so the user knows whether
        // the spawn failed because of missing osascript / unsupported
        // platform / etc. instead of silently swallowing it.
        console.warn('[antigravity] oauth-launch failed:', result.error);
      }
    } catch (err) {
      console.warn('[antigravity] oauth-launch threw:', err);
    }
  }, []);
  useEffect(() => {
    if (!autoAuditRepairSeed) return;
    if (!activeConversationId) return;
    if (!messagesInitialized) return;
    if (currentConversationBusy) return;
    const repairText = autoAuditRepairSeed.value.trim();
    setAutoAuditRepairSeed(null);
    if (!repairText) return;
    void handleSend(repairText, [], []);
  }, [
    activeConversationId,
    autoAuditRepairSeed,
    currentConversationBusy,
    handleSend,
    messagesInitialized,
  ]);

  const htmlDelivery = useMemo(() => ({
    disabled: currentConversationQueueDisabled || developmentPreparation !== null,
    send: !activeConversationId || projectViewerOnlyPresentation || projectMutationReadOnly ? undefined
      : async (prompt: string, actionCard?: ChatActionCard) => {
        if (currentConversationQueueDisabled || developmentPreparation !== null) return false;
        const accepted = await handleSend(prompt, [], [], {
          queueOnly: true,
          ...(actionCard ? { actionCard } : {}),
        });
        if (accepted) setWorkspaceFocused(false);
        return accepted;
      },
  }), [activeConversationId, currentConversationQueueDisabled, developmentPreparation, handleSend,
    projectViewerOnlyPresentation, projectMutationReadOnly]);

  const handleSendBoardCommentAttachments = useCallback(
    async (
      commentAttachments: ChatCommentAttachment[],
    ): Promise<CommentSendResult> => {
      if (currentConversationQueueDisabled) {
        return { status: 'rejected', commentIds: [] };
      }
      if (commentAttachments.length === 0) {
        return { status: 'rejected', commentIds: [] };
      }
      setWorkspaceFocused(false);
      setCommentInspectorActive(false);
      const queuedCommentIds: string[] = [];
      for (const commentAttachment of commentAttachments) {
        const queued = await handleSend(
          commentTaskQuery(commentAttachment),
          chatAttachmentsFromPreviewCommentImages(commentAttachment.imageAttachments),
          [commentTaskContextAttachment(commentAttachment)],
          { queueOnly: true, entryFrom: 'comment' },
        );
        if (!queued) return { status: 'rejected', commentIds: queuedCommentIds };
        queuedCommentIds.push(commentAttachment.id);
      }
      notifyToast({ message: t('chat.comments.sentToast'), tone: 'success' });
      return { status: 'queued', commentIds: queuedCommentIds };
    },
    [handleSend, currentConversationQueueDisabled, t],
  );
  useEffect(() => {
    if (!activeConversationId || !messagesInitialized || !projectRunWorkspaceContext || projectWorkspaceScopeState.loading) return;
    const send = takeOverviewCommentSend(project.id, activeConversationId, projectRunWorkspaceContext);
    if (!send) return;
    if (projectViewerOnlyPresentation || currentConversationQueueDisabled) {
      send.finish({ status: 'rejected', commentIds: [] });
      return;
    }
    void handleSendBoardCommentAttachments(send.attachments).then(send.finish)
      .catch(() => send.finish({ status: 'rejected', commentIds: [] }));
  }, [
    activeConversationId, currentConversationQueueDisabled, handleSendBoardCommentAttachments,
    messagesInitialized, project.id, projectRunWorkspaceContext, projectViewerOnlyPresentation,
    projectWorkspaceScopeState.loading,
  ]);

  const commentQueueOnSend = currentConversationBusy && !currentConversationQueueDisabled;

  const canEditDevelopmentPreviewPage = useCallback(async (url: string) => {
    if (!activeConversationId || currentConversationQueueDisabled) return false;
    const target = new URL(url);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) return false;
    const { status } = await requestDeveloperTools(project.id, activeConversationId, projectRunWorkspaceContext);
    return activeConversationIdRef.current === activeConversationId
      && status.preview.state === 'running'
      && !!status.preview.url
      && new URL(status.preview.url).origin === target.origin;
  }, [activeConversationId, currentConversationQueueDisabled, project.id, projectRunWorkspaceContext]);

  const sendDevelopmentPreviewEdit = useCallback(async (
    url: string,
    target: BrowserElementSnapshot,
    instruction: string,
  ) => {
    if (!instruction.trim() || !await canEditDevelopmentPreviewPage(url)) return false;
    const page = new URL(url);
    // Preserve routes, including hash routers, without recording query parameters.
    const pageContext = `${page.origin}${page.pathname}${page.hash.split('?')[0]}`;
    const attachment: ChatCommentAttachment = {
      id: randomUUID(),
      order: 1,
      filePath: `browser:${pageContext}`,
      elementId: target.elementId.slice(0, 400),
      selector: target.selector.slice(0, 700),
      label: target.label.slice(0, 160),
      currentText: target.text.slice(0, 240),
      pagePosition: target.position,
      htmlHint: target.htmlHint.slice(0, 160),
      ...(target.style ? { style: target.style } : {}),
      selectionKind: 'element',
      comment: '',
      commentContext: 'query',
      source: 'board-batch',
    };
    const sent = await handleSend(`${instruction.trim()}\n\n${t('designBrowser.aiEdit.agentInstruction')}`, [], [attachment], { queueOnly: true });
    if (sent) setWorkspaceFocused(false);
    return sent;
  }, [canEditDevelopmentPreviewPage, handleSend, t]);

  const handleContinueRemainingTasks = useCallback(
    async (_assistantMessage: ChatMessage, todos: TodoItem[]) => {
      if (currentConversationActionDisabled || todos.length === 0) return false;
      const todoList = todos
        .map((todo, i) => `${i + 1}. ${todo.content}`)
        .join('\n');
      const prompt = t('assistant.continueRemainingPrompt', { todoList });
      return handleSend(prompt, [], []);
    },
    [currentConversationActionDisabled, handleSend, t],
  );

  const selectedPluginActionAgent =
    config.mode === 'daemon' && config.agentId
      ? agentsById.get(config.agentId)
      : null;
  const selectedPluginActionChoice =
    config.mode === 'daemon' && config.agentId
      ? config.agentModels?.[config.agentId]
      : undefined;
  const effectiveSelectedPluginActionChoice = effectiveAgentModelChoice(
    selectedPluginActionAgent,
    selectedPluginActionChoice,
  );
  const pluginWorkflowAgentName =
    config.mode === 'daemon'
      ? agentModelDisplayName(
          config.agentId,
          selectedPluginActionAgent?.name,
          effectiveSelectedPluginActionChoice?.model,
        )
      : configuredApiModelLabel(config);
  const handlePluginFolderAgentAction = useCallback(
    async (relativePath: string, action: PluginFolderAgentAction) => {
      if (currentConversationActionDisabled || !activeConversationId) return;
      const pluginWorkflowWorkspaceContext = projectRunWorkspaceContext;
      setHiddenAssistantPluginActionPaths((prev) => new Set(prev).add(relativePath));
      if (action === 'install') {
        setActivePluginActionPaths((prev) => new Set(prev).add(relativePath));
        let outcome;
        try {
          outcome = await installGeneratedPluginFolder(
            project.id,
            relativePath,
            pluginWorkflowWorkspaceContext,
          );
        } finally {
          setActivePluginActionPaths((prev) => {
            const next = new Set(prev);
            next.delete(relativePath);
            return next;
          });
          setHiddenAssistantPluginActionPaths((prev) => {
            const next = new Set(prev);
            next.delete(relativePath);
            return next;
          });
        }
        if (!outcome.ok) throw new Error(outcome.message);
        return { message: outcome.message };
      }
      const conversationId = activeConversationId;
      const shareAction = action === 'publish' ? 'publish-github' : action === 'publish-hdw' ? 'publish-hdw' : 'contribute-open-design';
      setActivePluginActionPaths((prev) => new Set(prev).add(relativePath));
      let taskStart;
      try {
        taskStart = await startGeneratedPluginShareTask(
          project.id,
          relativePath,
          shareAction,
          pluginWorkflowWorkspaceContext,
        );
      } catch (error) {
        setActivePluginActionPaths((prev) => {
          const next = new Set(prev);
          next.delete(relativePath);
          return next;
        });
        setHiddenAssistantPluginActionPaths((prev) => {
          const next = new Set(prev);
          next.delete(relativePath);
          return next;
        });
        throw error;
      }
      const startedAt = taskStart.startedAt;
      const messageId = randomUUID();
      const updateConversationLatestRun = (
        status: NonNullable<ChatMessage['runStatus']>,
        endedAt?: number,
      ) => {
        setConversations((curr) =>
          curr.map((conversation) =>
            conversation.id === conversationId
              ? {
                  ...conversation,
                  updatedAt: endedAt ?? startedAt,
                  latestRun: {
                    status,
                    startedAt,
                    ...(endedAt === undefined
                      ? {}
                      : {
                          endedAt,
                          durationMs: Math.max(0, endedAt - startedAt),
                        }),
                  },
                }
              : conversation,
          ),
        );
      };
      const progressMessage: ChatMessage = {
        id: messageId,
        role: 'assistant',
        content: pluginWorkflowStartContent(action, relativePath),
        agentName: pluginWorkflowAgentName,
        events: pluginWorkflowPlannedEvents(action, relativePath),
        createdAt: startedAt,
        startedAt,
        runStatus: 'running',
      };
      setForceStreamingPluginMessageIds((prev) => new Set(prev).add(messageId));
      appendConversationMessage(conversationId, progressMessage, undefined, false);
      updateConversationLatestRun('running');
      void (async () => {
        let since = 0;
        let liveEvents = [...pluginWorkflowPlannedEvents(action, relativePath)];
        let liveContent = pluginWorkflowStartContent(action, relativePath);
        while (true) {
          const snapshot = await waitGeneratedPluginShareTask(
            taskStart.taskId,
            since,
            25_000,
            pluginWorkflowWorkspaceContext,
          );
          since = snapshot.nextSince;
          if (snapshot.progress.length > 0) {
            const newTextEvents = snapshot.progress
              .map((line) => line.trim())
              .filter(Boolean)
              .map((line) => ({ kind: 'text' as const, text: `${line}\n` }));
            liveEvents = [
              ...liveEvents.filter((event, index) => !(index === liveEvents.length - 1 && event.kind === 'status' && event.label === 'working')),
              ...newTextEvents,
              { kind: 'status', label: 'working', detail: pluginWorkflowTitle(action) },
            ];
            liveContent = `${liveContent}\n\n${snapshot.progress.map((line) => line.trim()).filter(Boolean).join('\n')}`.trim();
            replaceConversationMessage(
              conversationId,
              {
                ...progressMessage,
                content: liveContent,
                events: liveEvents,
                runStatus: 'running',
              },
              undefined,
              false,
            );
          }
          if (snapshot.status === 'running' || snapshot.status === 'queued') continue;
          const endedAt = snapshot.endedAt ?? Date.now();
          setActivePluginActionPaths((prev) => {
            const next = new Set(prev);
            next.delete(relativePath);
            return next;
          });
          setHiddenAssistantPluginActionPaths((prev) => {
            const next = new Set(prev);
            next.delete(relativePath);
            return next;
          });
          if (snapshot.status === 'done' && snapshot.result) {
            setForceStreamingPluginMessageIds((prev) => {
              const next = new Set(prev);
              next.delete(messageId);
              return next;
            });
            replaceConversationMessage(
              conversationId,
              {
                ...progressMessage,
                content: pluginWorkflowSuccessContent(
                  action,
                  relativePath,
                  snapshot.result.message,
                  snapshot.result.url,
                  snapshot.result.log,
                ),
                events: pluginWorkflowResultEvents(
                  action,
                  relativePath,
                  snapshot.result.message,
                  snapshot.result.url,
                  snapshot.result.log,
                  true,
                  liveEvents,
                ),
                endedAt,
                runStatus: 'succeeded',
              },
              { telemetryFinalized: true },
            );
            updateConversationLatestRun('succeeded', endedAt);
            return;
          }
          const errorMessage = snapshot.error?.message || `${pluginWorkflowTitle(action)} failed.`;
          setForceStreamingPluginMessageIds((prev) => {
            const next = new Set(prev);
            next.delete(messageId);
            return next;
          });
          replaceConversationMessage(
            conversationId,
            {
              ...progressMessage,
              content: pluginWorkflowFailureContent(
                action,
                relativePath,
                errorMessage,
                snapshot.error?.log,
              ),
              events: pluginWorkflowResultEvents(
                action,
                relativePath,
                errorMessage,
                undefined,
                snapshot.error?.log,
                false,
                liveEvents,
              ),
              endedAt,
              runStatus: 'failed',
            },
            { telemetryFinalized: true },
          );
          updateConversationLatestRun('failed', endedAt);
          return;
        }
      })().catch((err) => {
        const endedAt = Date.now();
        setForceStreamingPluginMessageIds((prev) => {
          const next = new Set(prev);
          next.delete(messageId);
          return next;
        });
        setActivePluginActionPaths((prev) => {
          const next = new Set(prev);
          next.delete(relativePath);
          return next;
        });
        setHiddenAssistantPluginActionPaths((prev) => {
          const next = new Set(prev);
          next.delete(relativePath);
          return next;
        });
        replaceConversationMessage(
          conversationId,
          {
            ...progressMessage,
            content: pluginWorkflowFailureContent(
              action,
              relativePath,
              err instanceof Error ? err.message : String(err),
            ),
            events: pluginWorkflowResultEvents(
              action,
              relativePath,
              err instanceof Error ? err.message : String(err),
              undefined,
              [],
              false,
            ),
            endedAt,
            runStatus: 'failed',
          },
          { telemetryFinalized: true },
        );
        updateConversationLatestRun('failed', endedAt);
      });
      return;
    },
    [
      activeConversationId,
      appendConversationMessage,
      currentConversationActionDisabled,
      pluginWorkflowAgentName,
      project.id,
      projectRunWorkspaceContext,
      replaceConversationMessage,
    ],
  );

  const sentDesignSystemReviewTaskKeysRef = useRef<Set<string>>(new Set());
  const persistDesignSystemReviewEntry = useCallback((
    sectionTitle: string,
    entry: DesignSystemReviewEntry,
  ) => {
    const baseMetadata: ProjectMetadata = {
      kind: project.metadata?.kind ?? 'other',
      ...project.metadata,
    };
    const metadata: ProjectMetadata = {
      ...baseMetadata,
      designSystemReview: {
        ...(baseMetadata.designSystemReview ?? {}),
        [sectionTitle]: entry,
      },
    };
    onProjectChange({ ...project, metadata });
    void patchProject(project.id, { metadata }, projectRunWorkspaceContext);
  }, [onProjectChange, project, projectRunWorkspaceContext]);

  const sendDesignSystemFeedback = useCallback((
    sectionTitle: string,
    feedback: string,
    sectionFiles: string[],
  ): DesignSystemReviewAgentTask | void => {
    const cleanFeedback = feedback.trim();
    if (!cleanFeedback) return;
    const prompt = designSystemNeedsWorkPrompt(sectionTitle, cleanFeedback, sectionFiles);
    const queuedAt = new Date().toISOString();
    if (!activeConversationId || !messagesInitialized || currentConversationActionDisabled) {
      return {
        status: 'queued',
        prompt,
        queuedAt,
      };
    }
    const task: DesignSystemReviewAgentTask = {
      status: 'sent',
      prompt,
      queuedAt,
      sentAt: queuedAt,
    };
    sentDesignSystemReviewTaskKeysRef.current.add(`${sectionTitle}:${queuedAt}`);
    void handleSend(prompt, designSystemFeedbackAttachments(projectFiles, sectionFiles), []);
    return task;
  }, [
    activeConversationId,
    currentConversationActionDisabled,
    handleSend,
    messagesInitialized,
    projectFiles,
  ]);
  const persistDesignSystemReviewDecision = useCallback((
    sectionTitle: string,
    decision: DesignSystemReviewEntry['decision'],
    details?: DesignSystemReviewDetails,
  ) => {
    const entry: DesignSystemReviewEntry = {
      decision,
      updatedAt: new Date().toISOString(),
    };
    if (details?.feedback) entry.feedback = details.feedback;
    if (details?.files) entry.files = details.files;
    if (details?.agentTask) entry.agentTask = details.agentTask;
    persistDesignSystemReviewEntry(sectionTitle, entry);
  }, [persistDesignSystemReviewEntry]);
  useEffect(() => {
    if (!activeConversationId || !messagesInitialized || currentConversationActionDisabled) return;
    const queued = Object.entries(project.metadata?.designSystemReview ?? {}).find(
      ([, entry]) =>
        entry.decision === 'needs-work'
        && Boolean(entry.feedback?.trim())
        && entry.agentTask?.status === 'queued',
    );
    if (!queued) return;
    const [sectionTitle, entry] = queued;
    const task = entry.agentTask;
    if (!task) return;
    const taskKey = `${sectionTitle}:${task.queuedAt}`;
    if (sentDesignSystemReviewTaskKeysRef.current.has(taskKey)) return;
    sentDesignSystemReviewTaskKeysRef.current.add(taskKey);
    const sectionFiles = entry.files ?? [];
    const prompt = task.prompt || designSystemNeedsWorkPrompt(
      sectionTitle,
      entry.feedback ?? '',
      sectionFiles,
    );
    const sentAt = new Date().toISOString();
    persistDesignSystemReviewEntry(sectionTitle, {
      ...entry,
      agentTask: {
        ...task,
        status: 'sent',
        prompt,
        sentAt,
      },
    });
    void handleSend(prompt, designSystemFeedbackAttachments(projectFiles, sectionFiles), []);
  }, [
    activeConversationId,
    currentConversationActionDisabled,
    handleSend,
    messagesInitialized,
    persistDesignSystemReviewEntry,
    project.metadata?.designSystemReview,
    projectFiles,
  ]);

  const handleNativeCommandComplete = useCallback((conversationId: string, message: ChatMessage) => {
    if (messagesConversationIdRef.current !== conversationId) return;
    setMessages((current) => current.some((m) => m.id === message.id) ? current : [...current, message]);
    setError(null);
  }, []);

  const handleNewConversation = useCallback(async () => {
    if (projectMutationReadOnly) return;
    if (creatingConversationRef.current) return;
    // Only block if we're sure the current conversation is empty:
    // messages must be loaded AND match the active conversation.
    if (
      messagesConversationIdRef.current === activeConversationId &&
      messages.length === 0
    ) {
      return;
    }
    creatingConversationRef.current = true;
    setCreatingConversation(true);
    setConversationLoadError(null);
    try {
      const fresh = await createConversation(project.id, undefined, {
        workspaceContext: projectRunWorkspaceContext,
      });
      if (!fresh) throw new Error('Could not create a conversation for this project.');
      // Eagerly clear messages and update ref so rapid clicks don't create
      // duplicate empty conversations before the effect resolves.
      setMessages([]);
      commitPreviewComments([]);
      setAttachedComments([]);
      setArtifact(null);
      savedArtifactRef.current = null;
      setStreaming(false);
      streamingConversationIdRef.current = null;
      setStreamingConversationId(null);
      setMessagesConversationId(null);
      messagesConversationIdRef.current = fresh.id;
      messagesAuthorityKeyRef.current = projectRunAuthorityKey;
      setConversations((curr) => [fresh, ...curr]);
      setActiveConversationId(fresh.id);
      // Push the new conversation id into the URL synchronously so the
      // route-sync effect sees a matching `routeConversationId` before
      // it can revert `activeConversationId`. Without this, the route-sync
      // effect can fight the conversation switch, preventing users from
      // switching back to older conversations after creating a new one.
      navigate(
        {
          kind: 'project',
          projectId: project.id,
          conversationId: fresh.id,
          fileName: openTabsState.active ?? null,
        },
        { replace: true },
      );
      setError(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not create a conversation for this project.';
      setConversationLoadError(message);
      setError(message);
    } finally {
      creatingConversationRef.current = false;
      setCreatingConversation(false);
    }
  }, [
    project.id,
    activeConversationId,
    commitPreviewComments,
    messages.length,
    navigate,
    openTabsState.active,
    projectRunWorkspaceContext,
    projectRunAuthorityKey,
    projectMutationReadOnly,
  ]);

  const handleSelectConversation = useCallback((id: string) => {
    if (id === activeConversationId && failedMessagesConversationId !== id) return;
    setMessages([]);
    commitPreviewComments([]);
    setAttachedComments([]);
    setArtifact(null);
    setStreaming(false);
    streamingConversationIdRef.current = null;
    setStreamingConversationId(null);
    setMessagesConversationId(null);
    setFailedMessagesConversationId(null);
    setConversationLoadError(null);
    messagesConversationIdRef.current = null;
    messagesAuthorityKeyRef.current = null;
    setActiveConversationId(id);
    // Push the new conversation id into the URL synchronously so the
    // route-sync effect at L512 sees a matching `routeConversationId`
    // before it can find the previous conversation in the list and
    // revert `activeConversationId` to it. Without this, the same
    // effect that fights handleNewConversation also fights chat
    // switching, ping-ponging until React's nested-update guard fires.
    navigate(
      {
        kind: 'project',
        projectId: project.id,
        conversationId: id,
        fileName: openTabsState.active ?? null,
      },
      { replace: true },
    );
    setMessageLoadRetryNonce((nonce) => nonce + 1);
  }, [activeConversationId, commitPreviewComments, failedMessagesConversationId, project.id, openTabsState.active]);

  const handleDeleteConversation = useCallback(
    async (id: string) => {
      if (projectMutationReadOnly) return;
      const ok = await deleteConversationApi(
        project.id,
        id,
        projectRunWorkspaceContext,
      );
      if (!ok) return;
      // The deleted conversation may have owned an unanswered
      // `<question-form>`, which the daemon counts toward the project's
      // `needsInput` flag in `/api/projects`. Home cards render that
      // flag from the cached projects payload, so without refreshing
      // it here the `Needs input` badge survives the deletion until
      // the next manual reload.
      onProjectsRefresh();
      setConversations((curr) => {
        const next = curr.filter((c) => c.id !== id);
        if (next.length === 0) {
          // Re-seed so the project always has at least one conversation
          // to write into.
          void createConversation(project.id, undefined, {
            workspaceContext: projectRunWorkspaceContext,
          }).then((fresh) => {
            if (fresh) {
              setConversations([fresh]);
              setActiveConversationId(fresh.id);
            }
          });
        } else if (id === activeConversationId) {
          setActiveConversationId(next[0]!.id);
        }
        return next;
      });
    },
    [
      project.id,
      activeConversationId,
      onProjectsRefresh,
      projectRunWorkspaceContext,
      projectMutationReadOnly,
    ],
  );

  const handleRenameConversation = useCallback(
    async (id: string, title: string) => {
      const trimmed = title.trim();
      if (projectMutationReadOnly || !trimmed) return false;
      manuallyNamedConversationsRef.current.add(id);
      const saved = await saveConversationTitle(id, trimmed);
      if (projectIdRef.current !== project.id || projectRunAuthorityKeyRef.current !== projectRunAuthorityKey) {
        return false;
      }
      if (!saved) {
        notifyToast({ message: t('chat.renameConversationFailed'), tone: 'error' });
        return false;
      }
      setConversations((curr) =>
        curr.map((c) => c.id === id ? {
          ...c,
          title: saved.title,
          updatedAt: Math.max(c.updatedAt, saved.updatedAt),
        } : c),
      );
      return true;
    },
    [project.id, projectMutationReadOnly, projectRunAuthorityKey, saveConversationTitle, t],
  );

  const handleForkFromMessage = useCallback(
    async (assistantMessage: ChatMessage) => {
      if (!activeConversationId || forkInFlightRef.current || projectMutationReadOnly) return;
      const requestId = analytics.newRequestId();
      const startedAt = Date.now();
      const forkIndex = messages.findIndex((message) => message.id === assistantMessage.id);
      const forkContext = {
        page_name: 'chat_panel' as const,
        area: 'chat_panel' as const,
        element: 'assistant_fork_button' as const,
        action: 'fork_conversation' as const,
        project_id: project.id,
        project_kind: projectKindFromMetadataToTracking(project.metadata),
        conversation_id: activeConversationId,
        assistant_message_id: assistantMessage.id,
        source_run_id: assistantMessage.runId ?? null,
        source_agent_id: assistantMessage.agentId ?? 'unknown',
        agent_provider_id: runAgentProviderId(assistantMessage.agentId ?? 'unknown'),
        session_mode: sessionModeToTracking(activeSessionMode),
        fork_point: conversationForkPoint(messages, assistantMessage.id, forkIndex),
        seed_message_count: forkIndex < 0 ? null : forkIndex + 1,
        conversation_message_count: messages.length,
        messages_after_fork_count: forkIndex < 0 ? null : messages.length - forkIndex - 1,
      };
      trackConversationForkClick(analytics.track, forkContext, { requestId });
      forkInFlightRef.current = true;
      setForkingMessageId(assistantMessage.id);
      setConversationLoadError(null);
      let emptyResponse = false;
      try {
        const sourceTitle = activeConversation?.title?.trim();
        const forkTitle = sourceTitle
          ? t('chat.forkedConversationTitle', { title: sourceTitle })
          : undefined;
        const forkFallbackPredecessorMessageId = forkIndex < 0
          ? undefined
          : (messages[forkIndex - 1]?.id ?? null);
        const fresh = await createConversation(project.id, forkTitle, {
          seedFromConversationId: activeConversationId,
          forkAfterMessageId: assistantMessage.id,
          sessionMode: activeSessionMode,
          forkFallbackMessage:
            forkFallbackPredecessorMessageId === undefined ? undefined : assistantMessage,
          forkFallbackPredecessorMessageId,
          workspaceContext: projectRunWorkspaceContext,
          throwOnError: true,
        });
        if (!fresh) {
          emptyResponse = true;
          throw new Error(t('chat.forkConversationFailed'));
        }
        trackConversationForkResult(
          analytics.track,
          {
            ...forkContext,
            target_conversation_id: fresh.id,
            result: 'success',
            duration_ms: Math.max(0, Date.now() - startedAt),
          },
          { requestId },
        );
        setMessages([]);
        commitPreviewComments([]);
        setAttachedComments([]);
        setArtifact(null);
        setStreaming(false);
        streamingConversationIdRef.current = null;
        setStreamingConversationId(null);
        setMessagesConversationId(null);
        messagesConversationIdRef.current = null;
        messagesAuthorityKeyRef.current = null;
        setFailedMessagesConversationId(null);
        setConversations((curr) => [fresh, ...curr.filter((c) => c.id !== fresh.id)]);
        setActiveConversationId(fresh.id);
        navigate(
          {
            kind: 'project',
            projectId: project.id,
            conversationId: fresh.id,
            fileName: openTabsState.active ?? null,
          },
          { replace: true },
        );
        onProjectsRefresh();
        setError(null);
      } catch (err) {
        trackConversationForkResult(
          analytics.track,
          {
            ...forkContext,
            target_conversation_id: null,
            result: 'failed',
            error_code: emptyResponse ? 'empty_response' : conversationForkErrorCode(err),
            duration_ms: Math.max(0, Date.now() - startedAt),
          },
          { requestId },
        );
        const message = err instanceof Error ? err.message : t('chat.forkConversationFailed');
        setConversationLoadError(message);
        setError(message);
      } finally {
        forkInFlightRef.current = false;
        setForkingMessageId(null);
      }
    },
    [
      activeConversationId,
      activeConversation?.title,
      activeSessionMode,
      analytics,
      commitPreviewComments,
      messages,
      navigate,
      onProjectsRefresh,
      openTabsState.active,
      project.id,
      project.metadata,
      projectMutationReadOnly,
      t,
    ],
  );

  const handleProjectRename = useCallback(
    (newName: string) => {
      if (projectMutationReadOnly) return;
      const trimmed = newName.trim();
      if (!trimmed || trimmed === currentProject.name) return;
      const previousName = project.name;
      const renameContext = projectRunWorkspaceContextRef.current;
      const renameWorkspaceIdentity = workspaceIdentityCacheKey(renameContext);
      const renameKey = projectRenameKey(project, renameWorkspaceIdentity);
      let renameState = projectRenameStatesRef.current.get(renameKey);
      if (!renameState || renameState.pending === 0) {
        renameState = {
          key: renameKey,
          generation: 0,
          confirmed: project,
          pending: 0,
          tail: Promise.resolve(),
        };
        projectRenameStatesRef.current.set(renameKey, renameState);
      }
      const renameGeneration = ++renameState.generation;
      renameState.pending += 1;
      const metadata = project.metadata
        ? { ...project.metadata, nameSource: 'user' as const }
        : undefined;
      const updated: Project = {
        ...project,
        name: trimmed,
        ...(metadata ? { metadata } : {}),
        updatedAt: Date.now(),
      };
      const renameFenceToken = onProjectRenameStarted?.(updated) ?? null;
      onProjectChange(updated);
      const runRename = async () => {
        const persisted = await patchProject(project.id, {
          name: trimmed,
          ...(metadata ? { metadata } : {}),
        }, renameContext);
        if (persisted) renameState.confirmed = persisted;
        const isLatestQueuedRename =
          projectRenameStatesRef.current.get(renameKey) !== renameState
          ? false
          : renameState.generation === renameGeneration;
        if (!isLatestQueuedRename) return;
        const settledProject = persisted ?? renameState.confirmed;
        onProjectRenameSettled?.(renameFenceToken, settledProject);
        if (
          projectRef.current.id !== project.id
          || workspaceIdentityCacheKey(projectRunWorkspaceContextRef.current)
            !== renameWorkspaceIdentity
          || (
            projectRef.current.name !== previousName
            && projectRef.current.name !== trimmed
          )
        ) return;
        if (!persisted) {
          if (projectRef.current.name === trimmed) {
            const rollback = {
              ...projectRef.current,
              name: renameState.confirmed.name,
              metadata: renameState.confirmed.metadata,
              updatedAt: renameState.confirmed.updatedAt,
            };
            onProjectChange(rollback);
            try {
              await onProjectsRefresh();
            } catch {
              // The rollback is already projected locally. A later list read
              // closes the stale-request fence if this refresh is unavailable.
            }
          }
          return;
        }
        const confirmed = {
          ...projectRef.current,
          name: persisted.name,
          metadata: persisted.metadata,
          updatedAt: persisted.updatedAt,
        };
        onProjectChange(confirmed);
        try {
          await onProjectsRefresh();
        } catch {
          // The rename is already persisted. Existing list retry/reconnect
          // paths will reconcile a transient projection refresh failure.
        }
      };
      const queued = renameState.tail.then(runRename, runRename);
      renameState.tail = queued.then(
        () => undefined,
        () => undefined,
      ).finally(() => {
        renameState.pending -= 1;
        if (
          renameState.pending === 0
          && projectRenameStatesRef.current.get(renameKey) === renameState
        ) {
          projectRenameStatesRef.current.delete(renameKey);
        }
      });
    },
    [
      currentProject.name,
      onProjectChange,
      onProjectRenameSettled,
      onProjectRenameStarted,
      onProjectsRefresh,
      project,
      projectMutationReadOnly,
    ],
  );

  const activeConversationChatState = useMemo(
    () =>
      activeConversationId
        ? {
	            conversationId: activeConversationId,
	            messages,
	            messagesConversationId,
	            streaming: currentConversationControlStreaming,
	            loading: currentConversationLoading,
	            sendDisabled: currentConversationSendDisabled,
            queuedItems: currentConversationQueuedItems,
            error: conversationLoadError ?? error,
            errorSourceAssistantId:
              conversationLoadError ? null : errorSourceAssistantId,
            onNativeCommandComplete: handleNativeCommandComplete,
            onSend: handleComposerSend,
            onRetry: handleRetry,
            onStop: handleStop,
            onRemoveQueuedSend: removeQueuedChatSend,
            onUpdateQueuedSend: updateQueuedChatSend,
            onReorderQueuedSends: reorderCurrentConversationQueuedChatSends,
            onSendQueuedNow: sendQueuedChatSendNow,
            onAssistantFeedback: handleAssistantFeedback,
          }
        : undefined,
    [
      activeConversationId,
      conversationLoadError,
      currentConversationActionDisabled,
	      currentConversationQueuedItems,
	      currentConversationSendDisabled,
	      currentConversationLoading,
	      currentConversationControlStreaming,
      error,
      errorSourceAssistantId,
      handleAssistantFeedback,
      handleRetry,
      handleComposerSend,
      handleNativeCommandComplete,
      handleStop,
      messages,
      messagesConversationId,
      removeQueuedChatSend,
      reorderCurrentConversationQueuedChatSends,
      sendQueuedChatSendNow,
      updateQueuedChatSend,
    ],
  );

  const designSystemProject = useMemo(() => {
    if (!projectIsDesignSystemProject || !projectDesignSystemId) return null;
    return designSystems.find((d) => d.id === projectDesignSystemId)
      ?? fallbackDesignSystemSummaryForProject(currentProject, projectDesignSystemId);
  }, [
    currentProject,
    designSystems,
    projectDesignSystemId,
    projectIsDesignSystemProject,
  ]);
  const designSystemProjectFromRegistry = useMemo(() => {
    if (!projectIsDesignSystemProject || !projectDesignSystemId) return null;
    return designSystems.find((d) => d.id === projectDesignSystemId) ?? null;
  }, [designSystems, projectDesignSystemId, projectIsDesignSystemProject]);
  // recvqb6mfyqXLD: `designSystemProject.teamSynced`/`canMutate` come off the
  // exact same `GET /api/design-systems` list this project's design-system
  // tab already reads (via the `designSystems` prop) — this is a genuinely
  // separate signal from `projectCollab.viewerOnly` above. Team-sharing a
  // design system does NOT also register its backing project with the
  // project-level collab/hub (`/api/projects/:id/collab/status` stays
  // `local_only` for a teammate's synced copy), so `viewerOnly` alone never
  // catches this: a plain member opening a teammate's team-synced design
  // system through this in-project tab (reachable once `DesignSystemFlow`'s
  // `ensureUserDesignSystemWorkspaceProject` materializes a local project for
  // it) used to see a fully-live Publish toggle, DESIGN.md editor, and the
  // logo/image/color edit + delete-project affordances below with no
  // ownership check at all. `canMutate` mirrors the daemon's own
  // `canMutateUserDesignSystem` PATCH/DELETE verdict, so this stays in
  // lockstep with whatever the backend actually allows; `undefined` (not
  // `teamSynced`, i.e. the caller's own system or a built-in preset) reads as
  // editable, matching every other consumer of this field.
  const designSystemEditable =
    !projectCollab.materializationPending &&
    designSystemProject?.canMutate !== false &&
    (
      !projectIsProgrammaticBrandExtraction ||
      brandExtractionAllowsEditing(effectiveBrandExtractionStatus) ||
      Boolean(brandReady)
    );
  // The brand-extraction-only half of the formula above, kept separate from
  // ownership: FileWorkspace's "Extracting design system…" status pill must
  // key off whether generation is genuinely still running, not off whether
  // the caller happens to own the (possibly fully-published) design system —
  // conflating the two would show a non-owner "still extracting" over a
  // finished, published teammate's system just because they cannot manage it.
  const designSystemExtractionInProgress =
    projectIsProgrammaticBrandExtraction &&
    !brandExtractionAllowsEditing(effectiveBrandExtractionStatus) &&
    !brandReady;
  useEffect(() => {
    if (!projectIsDesignSystemProject || !projectDesignSystemId) {
      missingDesignSystemRefreshRef.current = null;
      return;
    }
    if (designSystemProjectFromRegistry) {
      missingDesignSystemRefreshRef.current = null;
      return;
    }
    if (missingDesignSystemRefreshRef.current === projectDesignSystemId) return;
    missingDesignSystemRefreshRef.current = projectDesignSystemId;
    void Promise.resolve(onDesignSystemsRefresh?.()).catch((err) => {
      missingDesignSystemRefreshRef.current = null;
      console.warn('[design-system] failed to refresh missing project design system', err);
    });
  }, [
    designSystemProjectFromRegistry,
    onDesignSystemsRefresh,
    projectDesignSystemId,
    projectIsDesignSystemProject,
  ]);
  useEffect(() => {
    const pending = pendingBrandDesignSystemOpenRef.current;
    if (!pending || designSystemProject?.id !== pending) return;
    pendingBrandDesignSystemOpenRef.current = null;
    requestOpenFile(DESIGN_SYSTEM_TAB);
  }, [designSystemProject?.id, requestOpenFile]);
  useEffect(() => {
    if (!projectIsProgrammaticBrandExtraction || !designSystemProject?.id) {
      autoOpenedBrandDesignSystemRef.current = null;
      return;
    }
    if (autoOpenedBrandDesignSystemRef.current === designSystemProject.id) return;
    if (!tabsLoadedRef.current) return;
    if (routeFileName) {
      autoOpenedBrandDesignSystemRef.current = designSystemProject.id;
      return;
    }
    if (openTabsState.active || openTabsState.tabs.length > 0) {
      autoOpenedBrandDesignSystemRef.current = designSystemProject.id;
      return;
    }
    if (tabsHydratedFromSavedStateRef.current) {
      autoOpenedBrandDesignSystemRef.current = designSystemProject.id;
      return;
    }
    autoOpenedBrandDesignSystemRef.current = designSystemProject.id;
    requestOpenFile(DESIGN_SYSTEM_TAB);
  }, [
    designSystemProject?.id,
    openTabsState.active,
    openTabsState.tabs.length,
    projectIsProgrammaticBrandExtraction,
    requestOpenFile,
    routeFileName,
    tabsHydratedAuthorityKey,
  ]);
  const designSystemActivityEvents = useMemo(
    () => designSystemProject ? latestDesignSystemActivityEvents(messages) : [],
    [designSystemProject, messages],
  );
  const connectRepoNeeded = useMemo(
    () => designSystemNeedsRepoConnect(designSystemProject, projectFiles.map((file) => file.name)),
    [designSystemProject, projectFiles],
  );
  // Only the connect-repo CTA copy depends on this (connect vs re-import), so
  // resolve it lazily and only while the CTA is actually showing. Tri-state:
  // `undefined` means the status fetch has not resolved yet, which keeps the
  // CTA neutral and disabled so a fast click can't fire the wrong action.
  const [githubConnected, setGithubConnected] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    if (!connectRepoNeeded) {
      setGithubConnected(undefined);
      return;
    }
    let aborted = false;
    const controller = new AbortController();
    const refresh = () => {
      void fetchConnectorStatuses({ signal: controller.signal }).then((statuses) => {
        if (!aborted) setGithubConnected(statuses.github?.status === 'connected');
      });
    };
    refresh();
    // Connecting GitHub happens in the Connectors dialog or an external OAuth
    // window, neither of which changes connectRepoNeeded. Re-check on focus so
    // the CTA flips from "Connect GitHub" to "Import repo" when the user returns.
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      aborted = true;
      controller.abort();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [connectRepoNeeded]);

  // Signal that pushes a draft into the chat composer (the "Import repo" CTA).
  const [composerDraftSignal, setComposerDraftSignal] = useState<ComposerDraftSignal>();
  // One handler for both the review banner and the chat CTA. When GitHub is
  // not connected it opens Connectors; once connected it prefills the composer
  // with the import instruction so the user can review and send it.
  const handleConnectRepo = useCallback(() => {
    // Status not resolved yet; the CTA is disabled in this window, but guard
    // anyway so a stray call can't route a connected account to Connectors.
    if (githubConnected === undefined) return;
    if (githubConnected) {
      setComposerDraftSignal({
        text: buildRepoImportPrompt(designSystemProject, projectFiles.map((file) => file.name)),
        nonce: Date.now(),
      });
    } else {
      onOpenSettings('composio');
    }
  }, [githubConnected, onOpenSettings, designSystemProject, projectFiles]);

  const handleBrowserUsePrompt = useCallback((text: string) => {
    setWorkspaceFocused(false);
    setComposerDraftSignal({
      text,
      nonce: Date.now(),
    });
  }, []);

  const handleAppendEditPrompt = useCallback((text: string, actionCard?: ChatActionCard) => {
    if (!activeConversationId || activeConversationId !== activeConversationIdRef.current) return;
    setWorkspaceFocused(false);
    const nonce = Date.now();
    setComposerDraftSignal({ text, nonce, conversationId: activeConversationId, append: true,
      ...(actionCard ? { actionCard } : {}),
      onApplied: () => setComposerDraftSignal(current => current?.nonce === nonce ? undefined : current) });
  }, [activeConversationId, setWorkspaceFocused]);

  const isDeck = useMemo(
    () =>
      (skills.find((s) => s.id === project.skillId) ??
        designTemplates.find((s) => s.id === project.skillId))?.mode === 'deck',
    [skills, designTemplates, project.skillId],
  );
  useLayoutEffect(() => {
    if (!designFilesToggleFocusPending.current) return;
    designFilesToggleFocusPending.current = false;
    splitRef.current?.querySelector<HTMLButtonElement>(
      '[data-testid="design-files-toggle"]',
    )?.focus({ preventScroll: true });
  }, [designFilesCollapsed]);
  useLayoutEffect(() => {
    if (!fullViewToggleFocusPending.current) return;
    fullViewToggleFocusPending.current = false;
    splitRef.current?.querySelector<HTMLButtonElement>(
      workspaceFocused
        ? '[data-testid="workspace-focus-toggle"]'
        : '[data-testid="design-files-full-view-toggle"]',
    )?.focus({ preventScroll: true });
  }, [workspaceFocused]);
  const designFilesToggle = !workspaceFocused && !projectViewerOnlyPresentation ? (
    <>
      {!designFilesCollapsed && <WorkspaceFullViewToggle onToggle={() => {
        fullViewToggleFocusPending.current = true;
        setWorkspaceFocused(true);
      }} />}
      <DesignFilesToggle collapsed={designFilesCollapsed} onToggle={toggleDesignFiles} />
    </>
  ) : null;
  const chatResizeLabel = t('project.resizeChatPanel');
  const workspacePanelTrack =
    workspacePanelMinWidth === 0
      ? 'minmax(0, 1fr)'
      : `minmax(${workspacePanelMinWidth}px, 1fr)`;
  // The comment panel floats over the workspace now, so opening it must not
  // touch the split at all: the chat column keeps the width the user set.
  // (It used to take over this column at COMMENT_INSPECTOR_PANEL_WIDTH.)
  const splitLeftPanelWidth = chatPanelWidthRef.current;
  const chatPanelAriaMinWidth = Math.min(MIN_CHAT_PANEL_WIDTH, chatPanelMaxWidth);
  const projectActionsToastInChatPane =
    projectActionsToast?.scope === 'chat-pane' &&
    !workspaceFocused &&
    !commentInspectorActive &&
    Boolean(activeConversationId || conversationLoadError);
  const projectActionsToastNode = projectActionsToast ? (
    <Toast
      message={projectActionsToast.message}
      details={projectActionsToast.details}
      code={projectActionsToast.code}
      tone={projectActionsToast.tone}
      ttlMs={projectActionsToast.ttlMs}
      onDismiss={() => setProjectActionsToast(null)}
    />
  ) : null;

  const renderPreferredChatPanelWidth = useCallback((
    preferredWidth: number,
    maxWidth = chatPanelMaxWidthRef.current,
    options: { commitState?: boolean } = {},
  ): number => {
    const next = clampChatPanelWidth(preferredWidth, maxWidth);
    chatPanelWidthRef.current = next;
    applySplitChatPanelWidth(splitRef.current, next, workspacePanelTrack, workspaceFocusedRef.current);
    if (options.commitState !== false) setChatPanelWidth(next);
    return next;
  }, [workspacePanelTrack]);
  // Deliberately excludes `workspaceFocused`: the ResizeObserver effect below
  // is keyed on this callback's identity, and recreating the observer on
  // every focus toggle forced a synchronous `clientWidth` reflow + style
  // rewrite in the same commit as the collapse/expand — a second, more
  // subtle jitter source layered on top of the grid hard-cut this file's
  // change fixes. `workspaceFocusedRef` (kept fresh during render) gives the callback
  // body the current value without making it a dependency.

  const applyChatPanelWidth = useCallback((
    width: number,
    options: { commitState?: boolean } = {},
  ): number => {
    const nextPreferred = clampPreferredChatPanelWidth(
      clampChatPanelWidth(width, chatPanelMaxWidthRef.current),
    );
    preferredChatPanelWidthRef.current = nextPreferred;
    return renderPreferredChatPanelWidth(nextPreferred, chatPanelMaxWidthRef.current, options);
  }, [renderPreferredChatPanelWidth]);

  const finishChatPanelResize = useCallback((saveFinalWidth = true) => {
    pointerCleanupRef.current?.();
    pointerCleanupRef.current = null;
    if (pointerFrameRef.current !== null) {
      cancelAnimationFrame(pointerFrameRef.current);
      pointerFrameRef.current = null;
    }
    pendingPointerClientXRef.current = null;
    resizeStateRef.current = null;
    setResizingChatPanel(false);
    if (saveFinalWidth) {
      const finalWidth = renderPreferredChatPanelWidth(preferredChatPanelWidthRef.current);
      saveChatPanelWidth(finalWidth);
    }
  }, [renderPreferredChatPanelWidth]);

  // `chatPanelWidthRef` and the `--project-chat-panel-width` DOM write are
  // already kept in sync by `renderPreferredChatPanelWidth` (which sets the
  // ref and calls `applySplitChatPanelWidth` in the same statement, right
  // before `setChatPanelWidth`). A mirroring effect keyed on `chatPanelWidth`
  // would just replay that identical write a tick later — dropped as
  // redundant. `projectSplitStyle` (the JSX `style` prop below) is the only
  // other writer, and it already re-renders whenever `chatPanelWidth` changes.

  useEffect(() => {
    chatPanelMaxWidthRef.current = chatPanelMaxWidth;
  }, [chatPanelMaxWidth]);

  useLayoutEffect(() => {
    const split = splitRef.current;
    if (!split) return undefined;

    const updateAllowedWidth = () => {
      const splitWidth = split.clientWidth;
      if (!Number.isFinite(splitWidth) || splitWidth <= 0) return;

      const nextWorkspaceMin = splitLayoutMeasuredRef.current
        ? stableWorkspacePanelMinWidthForSplit(
            splitWidth,
            workspacePanelMinWidthRef.current,
          )
        : workspacePanelMinWidthForSplit(splitWidth);
      splitLayoutMeasuredRef.current = true;
      const viewportAwareMax = Math.max(
        0,
        Math.min(
          MAX_CHAT_PANEL_WIDTH,
          Math.floor(splitWidth - SPLIT_RESIZE_HANDLE_WIDTH - nextWorkspaceMin),
        ),
      );

      if (workspacePanelMinWidthRef.current !== nextWorkspaceMin) {
        workspacePanelMinWidthRef.current = nextWorkspaceMin;
        setWorkspacePanelMinWidth(nextWorkspaceMin);
      }
      if (chatPanelMaxWidthRef.current !== viewportAwareMax) {
        chatPanelMaxWidthRef.current = viewportAwareMax;
        setChatPanelMaxWidth(viewportAwareMax);
      }

      const nextChatWidth = clampChatPanelWidth(
        preferredChatPanelWidthRef.current,
        viewportAwareMax,
      );
      if (chatPanelWidthRef.current !== nextChatWidth) {
        renderPreferredChatPanelWidth(
          preferredChatPanelWidthRef.current,
          viewportAwareMax,
        );
      }
    };

    updateAllowedWidth();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateAllowedWidth);
      observer.observe(split);
      return () => observer.disconnect();
    }

    window.addEventListener('resize', updateAllowedWidth);
    return () => window.removeEventListener('resize', updateAllowedWidth);
  }, [renderPreferredChatPanelWidth]);

  useEffect(() => () => finishChatPanelResize(false), [finishChatPanelResize]);

  // The chat slot stays in grid flow even after the collapse finishes. Using
  // the native `hidden` attribute here removes the first grid item with
  // `display: none`, which shifts FileWorkspace into the zero-width handle
  // track and leaves the full-width workspace track empty. The settled class
  // below only hides the collapsed chat visually, preserving all three grid
  // item positions. Expanding removes it immediately so the content is
  // visible while the chat column grows back in.
  useLayoutEffect(() => {
    if (previousChatFocusRef.current === workspaceFocused) return undefined;
    previousChatFocusRef.current = workspaceFocused;
    // The composer is portaled to body and cannot inherit the slot's clip.
    // Hide it throughout both directions, then reveal it at the settled size.
    setChatTransitionSettled(false);
    if (!workspaceFocused) setChatSlotHidden(false);
    const split = splitRef.current;
    if (!split) {
      setChatSlotHidden(workspaceFocused);
      setChatTransitionSettled(true);
      return undefined;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      setChatSlotHidden(workspaceFocused);
      setChatTransitionSettled(true);
    };
    const handleTransitionEnd = (event: TransitionEvent) => {
      if (event.target !== split) return;
      if (
        event.propertyName !== '--project-chat-panel-width'
        && event.propertyName !== '--project-chat-handle-width'
      ) {
        return;
      }
      finish();
    };
    split.addEventListener('transitionend', handleTransitionEnd);
    // Collapse is 140ms and expand is 200ms. The fallback margin covers
    // `prefers-reduced-motion` (duration collapses to ~0 globally,
    // which some engines never fire a `transitionend` for) and any
    // already-collapsed-width edge case where the property never changes.
    const fallback = window.setTimeout(finish, workspaceFocused ? 220 : 280);
    return () => {
      split.removeEventListener('transitionend', handleTransitionEnd);
      window.clearTimeout(fallback);
    };
  }, [workspaceFocused]);

  const handleChatResizePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const split = splitRef.current;
    if (!split) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    pointerCleanupRef.current?.();
    setResizingChatPanel(true);
    resizeStartPreferredWidthRef.current = preferredChatPanelWidthRef.current;

    const updateWidthFromClientX = (clientX: number) => {
      const state = resizeStateRef.current;
      if (!state) return;
      const delta = clientX - state.startClientX;
      if (delta === 0 && !state.hasMoved) return;
      state.hasMoved = true;
      const rawWidth = state.startWidth + (state.isRtl ? -delta : delta);
      applyChatPanelWidth(rawWidth, { commitState: false });
    };

    const flushPendingPointerMove = () => {
      if (pointerFrameRef.current !== null) {
        cancelAnimationFrame(pointerFrameRef.current);
        pointerFrameRef.current = null;
      }
      const clientX = pendingPointerClientXRef.current;
      pendingPointerClientXRef.current = null;
      if (clientX !== null) updateWidthFromClientX(clientX);
    };

    resizeStateRef.current = {
      startClientX: event.clientX,
      startWidth: chatPanelWidthRef.current,
      isRtl: window.getComputedStyle(split).direction === 'rtl',
      hasMoved: false,
    };

    const handlePointerMove = (moveEvent: PointerEvent) => {
      pendingPointerClientXRef.current = moveEvent.clientX;
      if (pointerFrameRef.current !== null) return;
      pointerFrameRef.current = requestAnimationFrame(() => {
        pointerFrameRef.current = null;
        flushPendingPointerMove();
      });
    };
    const handlePointerEnd = () => {
      flushPendingPointerMove();
      finishChatPanelResize(true);
    };
    const handlePointerCancel = () => {
      flushPendingPointerMove();
      preferredChatPanelWidthRef.current = resizeStartPreferredWidthRef.current;
      renderPreferredChatPanelWidth(resizeStartPreferredWidthRef.current);
      finishChatPanelResize(false);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerEnd);
      window.removeEventListener('pointercancel', handlePointerCancel);
      window.removeEventListener('blur', handlePointerCancel);
    };

    pointerCleanupRef.current = cleanup;
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerEnd);
    window.addEventListener('pointercancel', handlePointerCancel);
    window.addEventListener('blur', handlePointerCancel);
  }, [applyChatPanelWidth, finishChatPanelResize, renderPreferredChatPanelWidth]);

  const handleChatResizeBlur = useCallback(() => {
    if (!pointerCleanupRef.current) return;
    preferredChatPanelWidthRef.current = resizeStartPreferredWidthRef.current;
    renderPreferredChatPanelWidth(resizeStartPreferredWidthRef.current);
    finishChatPanelResize(false);
  }, [finishChatPanelResize, renderPreferredChatPanelWidth]);

  const handleChatResizeKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    let nextWidth: number | null = null;
    const split = splitRef.current;
    const isRtl = split ? window.getComputedStyle(split).direction === 'rtl' : false;
    if (event.key === 'ArrowLeft') {
      nextWidth = chatPanelWidthRef.current + (isRtl ? 1 : -1) * CHAT_PANEL_KEYBOARD_STEP;
    } else if (event.key === 'ArrowRight') {
      nextWidth = chatPanelWidthRef.current + (isRtl ? -1 : 1) * CHAT_PANEL_KEYBOARD_STEP;
    } else if (event.key === 'Home') {
      nextWidth = MIN_CHAT_PANEL_WIDTH;
    } else if (event.key === 'End') {
      nextWidth = chatPanelMaxWidthRef.current;
    }
    if (nextWidth === null) return;
    event.preventDefault();
    const next = applyChatPanelWidth(nextWidth);
    saveChatPanelWidth(next);
  }, [applyChatPanelWidth]);

  // Hand the pending prompt to ChatPane exactly once per project. The local
  // project-scoped snapshot survives the conversation-id remount, while the
  // persisted pendingPrompt is cleared so refreshes and later entries do not
  // re-seed the composer.
  //
  // PluginLoopHome auto-send case: when the project was created with
  // `autoSendFirstMessage`, app.tsx left a sessionStorage flag telling us
  // to fire the prompt as a real user message immediately. We must NOT
  // seed initialDraft in that case — otherwise the textarea echoes the
  // prompt while it is also streaming as the first user message. The ref
  // captures the prompt independently so downstream effects can still
  // dispatch the auto-send without going through initialDraft.
  const autoSendSeedRef = useRef<string | null>(null);
  const autoSendAttachmentsRef = useRef<ChatAttachment[] | null>(null);
  const autoSendContextRef = useRef<RunContextSelection | null>(null);
  const autoSendFirstMessageRef = useRef(false);
  const autoSendAmrGateWitnessRef = useRef<AmrBalanceGateScope | undefined>(
    undefined,
  );
  if (autoSendSeedRef.current === null) {
    let isAutoSend = false;
    let amrGateWitness: AmrBalanceGateScope | undefined;
    try {
      isAutoSend = Boolean(
        window.sessionStorage.getItem(autoSendFirstMessageKey(project.id)),
      );
      amrGateWitness = readAutoSendAmrGateWitness(project.id);
    } catch {
      /* sessionStorage may be unavailable; treat as manual flow. */
    }
    autoSendFirstMessageRef.current = isAutoSend;
    autoSendAmrGateWitnessRef.current = isAutoSend
      ? amrGateWitness
      : undefined;
    autoSendSeedRef.current = isAutoSend
      ? (readAutoSendPrompt(project.id) ?? project.pendingPrompt ?? '')
      : '';
    autoSendAttachmentsRef.current = isAutoSend ? readAutoSendAttachments(project.id) : [];
    autoSendContextRef.current = isAutoSend ? readAutoSendContext(project.id) : null;
  }
  const initialWorkspaceContexts = autoSendContextRef.current?.workspaceItems ?? [];
  const brandEnrichmentEligibleForProject =
    config.mode === 'daemon' &&
    projectIsProgrammaticBrandExtraction &&
    !autoSendFirstMessageRef.current;
  const [initialDraft, setInitialDraft] = useState<
    { projectId: string; value: string } | undefined
  >(
    autoSendSeedRef.current || !project.pendingPrompt
      ? undefined
      : { projectId: project.id, value: project.pendingPrompt },
  );
  useEffect(() => {
    const pendingPrompt = project.pendingPrompt;
    if (!pendingPrompt) return;
    if (autoSendFirstMessageRef.current) {
      autoSendSeedRef.current = pendingPrompt;
      onClearPendingPrompt();
      return;
    }
    setInitialDraft((current) =>
      current?.projectId === project.id
        ? current
        : { projectId: project.id, value: pendingPrompt },
    );
    onClearPendingPrompt();
  }, [project.id, project.pendingPrompt, onClearPendingPrompt]);
  const chatInitialDraft =
    chatSeed?.value ??
    (
      brandEnrichmentEligibleForProject
        ? undefined
        : (initialDraft?.projectId === project.id ? initialDraft.value : undefined)
    );
  // Home → Studio handoff confirmation (spec §11.1 onboarding_prompt_prefilled):
  // the recommendation's first request actually reached this composer. Fires
  // once, only for recommendation-started projects that arrived with a seed.
  const onboardingPrefilledFiredRef = useRef(false);
  useEffect(() => {
    const entry = onboardingEntryRef.current;
    if (!entry || onboardingPrefilledFiredRef.current) return;
    if (typeof chatInitialDraft !== 'string' || chatInitialDraft.trim().length === 0) return;
    onboardingPrefilledFiredRef.current = true;
    trackOnboardingPromptPrefilled(analytics.track, {
      entry_source: entry.source,
      product_type: entry.productType,
      recommendation_id: entry.recommendationId,
      ...(entry.role ? { role: entry.role } : {}),
      ...(entry.useCases && entry.useCases.length > 0 ? { use_cases: entry.useCases } : {}),
    });
  }, [chatInitialDraft, analytics.track]);
  const [projectDuplicateStarting, setProjectDuplicateStarting] = useState(false);
  const handleDuplicateProject = useCallback(() => {
    if (projectDuplicateStarting || !onDuplicateProject) return;
    setProjectDuplicateStarting(true);
    void Promise.resolve(onDuplicateProject(currentProject.id, {}))
      .then(() => notifyToast({ message: t('feedback.copiedProject'), tone: 'success' }))
      .catch((err) => {
        notifyToast({ message: userFacingError(err, t, 'feedback.copyFailed'), tone: 'error' });
      })
      .finally(() => {
        setProjectDuplicateStarting(false);
      });
  }, [
    currentProject.id,
    onDuplicateProject,
    projectDuplicateStarting,
    t,
  ]);

  // Continue in CLI / Finalize design package handlers + keyboard
  // shortcut wiring. Close to the JSX so the data flow is easy to
  // trace from the toolbar back to its sources.
  const handleFinalize = useCallback(() => {
    const request = buildFinalizeRequest(config);
    if (!request) {
      setProjectActionsToast(buildFinalizeCredentialsMissingToast(config));
      return;
    }
    void finalize.trigger(request).then((result) => {
      if (result) void designMdState.refresh();
    });
  }, [finalize, config, designMdState]);

  const handleCancelFinalize = useCallback(() => {
    finalize.cancel();
  }, [finalize]);

  const handleContinueInCli = useCallback(async () => {
    const projectDir = projectDetail.resolvedDir;
    if (!projectDir) {
      setProjectActionsToast({
        message: 'Working directory unavailable. Update the daemon to enable Continue in CLI.',
        details: null,
      });
      return;
    }
    const prompt = buildClipboardPrompt({
      project: { id: project.id, name: project.name },
      designMdState: {
        generatedAt: designMdState.generatedAt,
        transcriptMessageCount: designMdState.transcriptMessageCount,
        designSystemId: designMdState.designSystemId,
        currentArtifact: designMdState.currentArtifact,
      },
      projectDir,
    });
    const copied = await copyToClipboard(prompt);
    if (!copied) {
      // Clipboard write failed in both the canonical and execCommand
      // fallback paths (locked clipboard / insecure context). Surface
      // the prompt body in the toast so the user can manually
      // select-and-copy. Do not open the folder — the user has nothing
      // to paste yet.
      setProjectActionsToast({
        message: 'Clipboard unavailable. Copy this prompt manually, then run `claude` at the working directory.',
        details: `Working directory: ${projectDir}`,
        code: prompt,
      });
      return;
    }
    const launched = await terminalLauncher.open(project.id);
    setProjectActionsToast(buildContinueInCliToast(projectDir, launched));
  }, [
    project.id,
    project.name,
    projectDetail.resolvedDir,
    designMdState.generatedAt,
    designMdState.transcriptMessageCount,
    designMdState.designSystemId,
    designMdState.currentArtifact,
    terminalLauncher,
  ]);

  // Defensive: if the conversation already has messages once they
  // hydrate, the pendingPrompt that seeded the composer is stale (the
  // user sent it earlier but onClearPendingPrompt did not get a chance
  // to patch the server before the page reloaded). Drop the seed so the
  // textarea does not echo a prompt the user already submitted.
  useEffect(() => {
    if (initialDraft && messages.length > 0) {
      setInitialDraft(undefined);
    }
  }, [initialDraft, messages.length]);

  // §8.4 — when the project was created with a plugin pinned (the
  // PluginLoopHome → POST /api/projects path), fetch the immutable
  // snapshot once so ChatPane can render the active plugin as a
  // context chip on user messages instead of re-rendering the inline
  // plugin rail. Re-fetches when the pinned id changes; cancelled if
  // the project switches away mid-flight to avoid setState-on-unmount.
  const [activePluginSnapshot, setActivePluginSnapshot] =
    useState<AppliedPluginSnapshot | null>(null);
  useEffect(() => {
    const snapshotId = project.appliedPluginSnapshotId;
    if (!snapshotId) {
      setActivePluginSnapshot(null);
      return;
    }
    let cancelled = false;
    void fetchAppliedPluginSnapshot(snapshotId).then((snap) => {
      if (cancelled) return;
      setActivePluginSnapshot(snap);
    });
    return () => {
      cancelled = true;
    };
  }, [project.appliedPluginSnapshotId]);
  const handleOpenContextPluginDetails = useCallback((pluginId: string) => {
    if (pluginId.trim()) navigate({ kind: 'marketplace-detail', pluginId: pluginId.trim() });
  }, []);
  // Lift finalize errors into the shared project-actions toast so the
  // user sees both the daemon's category message and any upstream
  // detail (per #450 verification commitment).
  useEffect(() => {
    if (finalize.error) {
      setProjectActionsToast({
        message: finalize.error.message,
        details: finalize.error.details,
      });
    }
  }, [finalize.error]);

  // ⌘+Shift+K (mac) / Ctrl+Shift+K (others) → Continue in CLI. Mirrors
  // the capture-phase, platform-gated pattern from FileWorkspace's
  // Quick Switcher shortcut. ⌘+Shift+K is free (⌘+P is the only
  // existing primary-modifier shortcut on this surface).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const primary = isMacPlatform() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (primary && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        if (e.isComposing) return;
        if (!designMdState.exists) return;
        e.preventDefault();
        void handleContinueInCli();
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [designMdState.exists, handleContinueInCli]);

  // PluginLoopHome auto-send: when the user submits on Home, app.tsx
  // sets `sessionStorage['od:auto-send-first:<projectId>']` and routes
  // through createProject. Once the conversation id resolves and the
  // composer is mounted, fire handleSend(pendingPrompt) exactly once so
  // the user lands inside a running pipeline without an extra click.
  // We gate on `messages.length === 0` so a refresh after the run is
  // mid-flight never double-fires; the sessionStorage flag is cleared
  // immediately after the first dispatch.
  const autoSentRef = useRef(false);
  const autoSendInFlightRef = useRef(false);
  useEffect(() => {
    if (autoSentRef.current) return;
    if (autoSendInFlightRef.current) return;
    if (!activeConversationId) return;
    // `messagesInitialized` is React state, while the conversation ownership
    // guard used by handleSend is a ref. Require both to agree before consuming
    // the one-shot handoff: during a project/context transition there can be a
    // render where the state is ready but the ref has already been invalidated
    // for a fresh scoped reload.
    if (messagesConversationIdRef.current !== activeConversationId) return;
    if (!projectRunHasBillableAmrPrincipal) return;
    // Wait for the initial listMessages DB read to land. Without this gate
    // the auto-send fires before the in-flight DB response, which then
    // arrives with `setMessages([])` and wipes the freshly-pushed user +
    // assistant placeholder out of React state — leaving the daemon's run
    // with no in-memory message to attach the runId to.
    if (!messagesInitialized) return;
    if (streaming) return;
    if (projectIsProgrammaticBrandExtraction) {
      clearAutoSendSession(project.id);
      autoSendAttachmentsRef.current = [];
      autoSentRef.current = true;
      return;
    }
    if (executionDetecting || messages.length > 0) return;
    let flag: string | null = null;
    try {
      flag = window.sessionStorage.getItem(autoSendFirstMessageKey(project.id));
    } catch {
      flag = null;
    }
    if (!flag) return;
    // Prefer the seed captured at mount (autoSendSeedRef) — it survives
    // even after onClearPendingPrompt wipes project.pendingPrompt on the
    // server. Fall back to the live values for any edge case where the
    // ref was not populated (e.g. sessionStorage error path).
    const seed = (
      autoSendSeedRef.current ||
      (initialDraft?.projectId === project.id ? initialDraft.value : '') ||
      project.pendingPrompt ||
      ''
    ).trim();
    const attachments = autoSendAttachmentsRef.current ?? [];
    const context = autoSendContextRef.current ?? readAutoSendContext(project.id);
    if (!seed && attachments.length === 0) {
      return;
    }
    const autoSendGateStillMatches =
      autoSendAmrGateWitnessRef.current !== undefined &&
      amrBalanceGateScopesMatch(
        autoSendAmrGateWitnessRef.current,
        amrBalanceGateScopeForWorkspaceContext(projectRunPreflightContext),
      );
    autoSendInFlightRef.current = true;
    void handleSend(seed, attachments, [], {
        ...(context ? { context } : {}),
        ...homeAutoSendIdentity(project.id),
        acceptQueuedSend: true,
        // Only reuse Home's decision for the exact persisted project scope.
        // A workspace/member mismatch falls through to handleSend's normal gate.
        ...(autoSendGateStillMatches ? { amrGatePrechecked: true } : {}),
      })
      .then((accepted) => {
        if (!accepted) {
          // The handoff was not accepted (for example a transient project
          // scope/conversation transition or a recoverable preflight block).
          // Keep every session value intact; a later dependency change can
          // retry the exact same prompt and attachments.
          autoSendInFlightRef.current = false;
          return;
        }
        autoSentRef.current = true;
        if (isDesignSystemWorkspaceMetadata(project.metadata)) {
          markDesignSystemAuditAutoRepairEligible(project.id);
        }
        clearAutoSendSession(project.id);
        autoSendAttachmentsRef.current = [];
        autoSendInFlightRef.current = false;
      })
      .catch(() => {
        // `handleSend` normally reports a rejected preflight as `false`, but
        // transport/provider setup may still throw. Preserve the handoff for a
        // later retry instead of silently consuming the user's first prompt.
        autoSendInFlightRef.current = false;
      });
  }, [
    activeConversationId,
    messagesInitialized,
    executionDetecting,
    streaming,
    messages.length,
    project.id,
    projectIsProgrammaticBrandExtraction,
    project.metadata,
    initialDraft,
    project.pendingPrompt,
    projectRunHasBillableAmrPrincipal,
    projectRunBillingContext,
    projectRunPreflightContext,
    handleSend,
  ]);

  // Wire the Critique Theater drop-in mount into the project workspace.
  // The hook reads the M1 Settings toggle out of the existing
  // `open-design:config` localStorage blob and stays in sync with the
  // platform `storage` event (cross-tab) plus the same-tab
  // `open-design:critique-theater-toggle` CustomEvent. The mount itself
  // returns `null` until the daemon emits a `critique.run_started` for
  // the active project, so the visual surface is unchanged for users
  // who have not opted in. The daemon-side gate
  // (`isCritiqueEnabled(...)` in `apps/daemon/src/server.ts`) is the
  // authority for whether a run is actually wired through the critique
  // pipeline; this hook only governs whether the web layer renders the
  // resulting SSE stream.
  const critiqueTheaterEnabled = useCritiqueTheaterEnabled();

  const changeConversationExecution = (selection: ConversationExecutionSelection) => {
    if (!activeConversation) return;
    const { id, latestRun, messageCount } = activeConversation;
    const transcriptLoaded = messagesConversationId === id;
    const isNewConversation = !latestRun && !messageCount &&
      streamingConversationIdRef.current !== id &&
      (transcriptLoaded ? messages.length === 0 : messageCount === 0);
    initializedExecutionConversations.current.add(id);
    const saved = saveConversationExecution(id, selection);
    if (isNewConversation) onNewConversationExecutionSelectionChange?.(selection, saved);
  };

  // CLI / agent selector lives below the chat conversation (composer footer),
  // not in the top-right header.
  const executionControls = (
    <div className="home-hero__execution-switcher">
      <InlineModelSwitcher
        compact
        onExecutionSelectionChange={changeConversationExecution}
        agentsLoading={agentsLoading}
        config={config}
        agents={restoredAgents ?? agents}
        providerModelsCache={providerModelsCache}
        onProviderModelsCacheChange={onProviderModelsCacheChange}
        daemonLive={daemonLive}
        onModeChange={onModeChange}
        onOpen={() => {
          trackComposerBarClick(analytics.track, {
            page_name: 'chat_panel',
            area: 'chat_composer',
            element: 'agent_selector_open',
            ...(project?.id ? { project_id: project.id } : {}),
          });
        }}
        onAgentChange={(id) => {
          trackComposerBarClick(analytics.track, {
            page_name: 'chat_panel',
            area: 'chat_composer',
            element: 'agent_select',
            agent_id: id,
            ...(project?.id ? { project_id: project.id } : {}),
          });
          onAgentChange(id);
        }}
        onAgentModelChange={(agentId, choice) => {
          trackComposerBarClick(analytics.track, {
            page_name: 'chat_panel',
            area: 'chat_composer',
            element: 'agent_model_select',
            agent_id: agentId,
            ...(choice?.model ? { model_id: choice.model } : {}),
            ...(project?.id ? { project_id: project.id } : {}),
          });
          onAgentModelChange(agentId, choice);
        }}
        onApiProtocolChange={(protocol) => {
          trackComposerBarClick(analytics.track, {
            page_name: 'chat_panel',
            area: 'chat_composer',
            element: 'agent_model_select',
            ...(project?.id ? { project_id: project.id } : {}),
          });
          onApiProtocolChange?.(protocol);
        }}
        onApiModelChange={(model) => {
          trackComposerBarClick(analytics.track, {
            page_name: 'chat_panel',
            area: 'chat_composer',
            element: 'agent_model_select',
            model_id: model,
            ...(project?.id ? { project_id: project.id } : {}),
          });
          onApiModelChange?.(model);
        }}
        onOpenSettings={onOpenSettings}
        analyticsPageName="chat_panel"
        projectWorkspaceScope={projectWorkspaceScopeState}
      />
    </div>
  );

  // The `.app` shell belongs to the caller, not to this component. App.tsx
  // renders the same `div.app` around both this view and
  // ProjectCreationPendingView so React reconciles one element across the
  // hand-off. Owning the shell here would make each view mount its own
  // element and replay the `.app` entrance animation, which reads as the
  // project frame flashing twice on the way in from Home.
  return (
    <CommunityModelContext.Provider value={{
      conversationId: activeConversationId ?? undefined,
      executionSelection: localExecution ?? selectionForConfig(config),
    }}>
    <CollabProvider value={collabValue}>
      <CritiqueTheaterMount
        projectId={project.id}
        enabled={critiqueTheaterEnabled}
        workspaceContext={projectRunWorkspaceContext}
      />
      {/* ProjectActionsToolbar removed per 00efdcba — hide finalize-design
          toolbar from project header. Restore from cf1cd9bb if product
          wants the Finalize + Continue-in-CLI buttons back in the chrome. */}
      <div
        ref={splitRef}
        className={[
          projectSplitClassName(workspaceFocused),
          splitStyles.contentFrame,
          designFilesCollapsed ? splitStyles.designFilesCollapsed : '',
          resizingChatPanel && !workspaceFocused ? 'is-resizing-chat' : '',
          personalProject ? 'is-personal-project' : '',
        ].filter(Boolean).join(' ')}
        style={projectSplitStyle(workspaceFocused, splitLeftPanelWidth, workspacePanelTrack)}
      >
        <div
          className={[
            'split-chat-slot',
            splitStyles.chatSlot,
            hideChatSlot ? 'split-chat-slot-hidden' : '',
          ].filter(Boolean).join(' ')}
          aria-hidden={hideChatSlot || undefined}
        >
          {activeConversationId || conversationLoadError || emptyConversationReadOnlySettled ? (
            <ChatPane
              taskName={currentProject.name}
              irdmsProjectName={irdmsProjectName}
              workspaceName={workspaceName}
              centered={designFilesCollapsed}
              composerVisible={!workspaceFocused && chatTransitionSettled}
              // The conversation id is part of the key so switching conversations
              // resets internal scroll/draft state inside ChatPane and ChatComposer.
              key={`${project.id}:${activeConversationId ?? 'conversation-unavailable'}:${chatSeed?.id ?? 'ready'}`}
              messages={messages}
              streaming={currentConversationControlStreaming}
              gitWorktreeInitializing={currentConversationGitWorktreeInitializing}
              liveToolInput={liveToolInput}
              loading={currentConversationLoading}
              // A read-only viewer of a team-shared project cannot drive artifact
              // changes through chat (comments go through the separate overlay).
              sendDisabled={currentConversationSendDisabled || projectMutationReadOnly || developmentPreparation !== null}
              viewerOnly={projectViewerOnlyPresentation}
              inputDisabled={projectCollab.materializationPending}
              composerStatus={developmentPreparation ? t(`developerTools.preparing.${developmentPreparation}`) : undefined}
              composerPlaceholder={
                readonlyNoticeText
                  ?? (projectCollab.materializationPending ? t('designFiles.syncing') : undefined)
                  ?? (byokOpenCodeDetecting ? t('chat.byokRuntimeChecking') : undefined)
              }
              queuedItems={currentConversationQueuedItems}
              error={conversationLoadError ?? error}
              errorSourceAssistantId={
                conversationLoadError ? null : errorSourceAssistantId
              }
              projectId={project.id}
              projectKindForTracking={projectKindFromMetadataToTracking(currentProject.metadata)}
              projectMetadataLoading={projectDetail.loading}
              projectFiles={projectFiles}
              onProjectFilesChange={() => refreshProjectFiles({ fresh: true }).then(() => undefined)}
              activeProjectFileName={activeProjectFileName}
              projectFileNames={projectFileNames}
              projectResolvedDir={projectDetail.resolvedDir}
             skills={skills}
              onSkillsRefresh={onSkillsRefresh}
             onEnsureProject={handleEnsureProject}
              previewComments={previewComments}
              attachedComments={attachedComments}
              onAttachComment={attachPreviewComment}
              onDetachComment={detachPreviewComment}
              onDeleteComment={(commentId) => void removePreviewComment(commentId)}
              onSend={handleComposerSend}
              onRetry={handleRetry}
              amrAuthRetryContinuation={amrAuthRetryContinuation}
              amrAuthRetryMountId={amrAuthRetryMountIdRef.current}
              amrAuthRetryWorkspaceIdentityKey={projectRunAuthorityKey}
              amrAuthRetryPersonalAdoptionWitness={amrAuthRetryPersonalAdoptionWitness}
              onArmAmrAuthRetryContinuation={onArmAmrAuthRetryContinuation}
              onConsumeAmrAuthRetryContinuation={onConsumeAmrAuthRetryContinuation}
              onDiscardAmrAuthRetryContinuation={onDiscardAmrAuthRetryContinuation}
              onResumeRun={handleResumeRun}
              onStop={handleStop}
              onRemoveQueuedSend={removeQueuedChatSend}
              onUpdateQueuedSend={updateQueuedChatSend}
              onReorderQueuedSends={reorderCurrentConversationQueuedChatSends}
              onSendQueuedNow={sendQueuedChatSendNow}
              onRequestOpenFile={requestOpenFile}
              onRequestOpenPreview={requestOpenDevelopmentPreview}
              onRequestOpenCompiledFile={requestOpenCompiledFile}
              onFocusDevelopmentResult={focusDevelopmentResult}
              onRequestPluginDetails={handleOpenContextPluginDetails}
              onRequestPluginFolderAgentAction={handlePluginFolderAgentAction}
              activePluginActionPaths={activePluginActionPaths}
              hiddenPluginActionPaths={hiddenAssistantPluginActionPaths}
              forceStreamingMessageIds={forceStreamingPluginMessageIds}
              initialDraft={chatInitialDraft}
              onboardingStarterPath={onboardingEntryRef.current?.productType ?? null}
              questionFormSubmitDisabled={currentConversationActionDisabled}
              onSubmitQuestionForm={async (text, attachments = [], context, sourceAssistantMessageId) => {
                if (currentConversationActionDisabled) return false;
                let sourceAssistant = sourceAssistantMessageId
                  ? messages.find((message) => message.id === sourceAssistantMessageId)
                  : undefined;
                const strategyTaskExecutionId = await resolveQuestionFormStrategyTaskExecutionId({
                  ...(sourceAssistant?.strategyTaskExecutionId
                    ? { persistedTaskExecutionId: sourceAssistant.strategyTaskExecutionId }
                    : {}),
                  ...(sourceAssistant?.runId ? { sourceRunId: sourceAssistant.runId } : {}),
                  fetchRunStatus: (runId) => fetchChatRunStatus(
                    runId,
                    projectRunWorkspaceContext,
                  ),
                });
                if (sourceAssistant && strategyTaskExecutionId) {
                  sourceAssistant = {
                    ...sourceAssistant,
                    strategyTaskExecutionId,
                  };
                }
                const questionTaskAnalytics = sourceAssistant
                  ? buildRecoveryTaskAnalytics(
                      messages,
                      sourceAssistant,
                      'question_answer',
                    )
                  : undefined;
                if (sourceAssistant && questionTaskAnalytics) {
                  trackRunRecoveryActionClick(analytics.track, {
                    page_name: 'chat_panel',
                    area: 'chat_panel',
                    element: 'run_recovery_action',
                    task_execution_id: questionTaskAnalytics.taskExecutionId,
                    recovery_action_instance_id:
                      questionTaskAnalytics.recoveryActionInstanceId!,
                    recovery_action_type: 'question_answer',
                    ...(questionTaskAnalytics.sourceRunId
                      ? { source_run_id: questionTaskAnalytics.sourceRunId }
                      : {}),
                    ...(sourceAssistant.agentId
                      ? { source_agent_provider_id: runAgentProviderId(sourceAssistant.agentId) }
                      : {}),
                  });
                }
                return handleSend(text, attachments, [], {
                  entryFrom: 'question_answer',
                  ...(context ? { context } : {}),
                  ...(questionTaskAnalytics
                    ? { taskAnalytics: questionTaskAnalytics }
                    : {}),
                  ...(strategyTaskExecutionId
                    ? { strategyTaskExecutionId }
                    : {}),
                });
              }}
              onContinueRemainingTasks={handleContinueRemainingTasks}
              onAssistantFeedback={handleAssistantFeedback}
              onForkFromMessage={
                projectMutationReadOnly ? undefined : handleForkFromMessage
              }
              forkingMessageId={forkingMessageId}
              onNativeCommandComplete={handleNativeCommandComplete}
              onNewConversation={handleNewConversation}
              newConversationDisabled={newConversationDisabled}
              conversations={displayedConversations}
              activeConversationId={activeConversationId}
              messagesConversationId={messagesConversationId}
              unreadConversationIds={unreadConversationIds}
              onSelectConversation={handleSelectConversation}
              onRenameConversation={projectMutationReadOnly ? undefined : handleRenameConversation}
              onDeleteConversation={projectMutationReadOnly ? undefined : handleDeleteConversation}
              config={config}
              onOpenSettings={onOpenSettings}
              showByokRecoveryAction={
                config.mode === 'api' &&
                daemonLive &&
                (
                  !config.apiKey.trim() ||
                  !config.baseUrl.trim() ||
                  !config.model.trim()
                )
              }
              onSwitchToLocalCli={() => {
                setError(null);
                onModeChange('daemon');
              }}
              showByokPermissionRecoveryAction={
                config.mode === 'daemon' && daemonLive
              }
              onSwitchToByokForPermissionRecovery={handleSwitchToByokForPermissionRecovery}
              onLaunchAntigravityOauth={handleLaunchAntigravityOauth}
              onOpenMcpSettings={onOpenMcpSettings}
              onBrowsePlugins={onBrowsePlugins}
              onOpenConnectors={onOpenConnectors}
              connectRepoNeeded={connectRepoNeeded}
              githubConnected={githubConnected}
              onConnectRepo={handleConnectRepo}
              chatLogTray={
                projectActionsToastInChatPane ? (
                  <div className="project-actions-toast-anchor">
                    {projectActionsToastNode}
                  </div>
                ) : null
              }
              composerDraftSignal={composerDraftSignal}
              researchAvailable={config.mode === 'daemon'}
              byokApiProtocol={config.apiProtocol}
              byokImageModel={byokImageModelOverride}
              onChangeByokImageModel={setByokImageModelOverride}
              byokVideoModel={byokVideoModelOverride}
              onChangeByokVideoModel={setByokVideoModelOverride}
              byokSpeechModel={byokSpeechModelOverride}
              onChangeByokSpeechModel={setByokSpeechModelOverride}
              byokSpeechVoice={byokSpeechVoiceOverride}
              onChangeByokSpeechVoice={setByokSpeechVoiceOverride}
              projectMetadata={currentProject.metadata}
              onProjectMetadataChange={onProjectChange}
              onLinkedDirAccessResolved={handleLinkedDirAccessResolved}
              activeWorkspaceContext={activeWorkspaceContext}
              activeFileContextActivation={activeFileContextActivation}
              initialWorkspaceContexts={initialWorkspaceContexts}
              workspaceContexts={workspaceContexts}
              currentSkillId={project.skillId}
              onProjectSkillChange={(skillId) => {
                onProjectChange({ ...project, skillId });
              }}
              activePluginSnapshot={activePluginSnapshot}
              onShowToast={(message) => {
                setProjectActionsToast({ message, details: null });
              }}
              designFilesControl={designFilesCollapsed ? designFilesToggle : null}
              backLabel={t('project.backToProjects')}
              topNotice={showTeamSyncRetryNotice ? {
                message: t('chat.projectSyncFailed'),
                actionLabel: t('chat.projectSyncRetry'),
                busy: teamSyncRetryBusy,
                onAction: () => void handleRetryTeamSync(),
              } : undefined}
              composerFooterAccessory={executionControls}
              composerWorkingDirRowAccessory={
                activeConversationId ? (
                  <DeveloperToolsMenu
                    previewCommandRef={previewCommandRef}
                    activityRef={developerToolsActivityRef}
                    key={`${project.id}:${activeConversationId}:${projectRunAuthorityKey}`}
                    taskId={project.id}
                    conversationId={activeConversationId}
                    assumedCapabilities={currentProject.metadata?.framework === 'vue'}
                    fileNames={projectFilesSnapshot.authorityKey === projectRunAuthorityKey ? projectFileNames : undefined}
                    readProjectText={readProjectHtml}
                    refreshKey={JSON.stringify([
                      committedFilesRefreshKey,
                      project.metadata?.defaultGitBranch,
                    ])}
                    workspaceContext={projectRunWorkspaceContext}
                    disabled={projectMutationReadOnly}
                    aiDisabled={currentConversationSendDisabled}
                    streaming={currentConversationControlStreaming}
                    onPrompt={handleDevelopmentPrompt}
                    onPrepare={beginDevelopmentPreparation}
                    onStopDevelopmentConversation={stopDevelopmentConversation}
                    onOpenPreview={requestOpenDevelopmentPreview}
                    onOpenBuild={requestOpenCompiledFile}
                    onError={message => setProjectActionsToast({
                      message,
                      details: null,
                      tone: 'error',
                      scope: 'chat-pane',
                    })}
                  />
                ) : null
              }
              projectHeader={(
                <TaskHeaderTitle
                  key={project.id}
                  location={projectLocationLabel}
                  name={currentProject.name}
                  designFilesCollapsed={designFilesCollapsed}
                  readOnly={projectMutationReadOnly === true}
                  status={taskTitleStatus}
                  onRename={handleProjectRename}
                />
              )}
            />
          ) : (
            <div className="pane" data-testid="chat-pane-loading">
              <CenteredLoader />
            </div>
          )}
        </div>
        {/* The comment panel is a floating card over the workspace in EVERY
            state (per product: 任何状态下评论卡片都在这个位置). It used to dock
            inside the chat column, which put it in a different place —  and
            made it invisible in full-screen preview, where that column is
            hidden. Keep the empty host mounted so FileViewer can resolve its
            portal before opening; `:empty` hides all chrome and hit testing
            until the localized comment panel is portaled in. Exactly one
            element ever carries `commentInspectorPortalId`. */}
        <div
          id={commentInspectorPortalId}
          className="comment-float-host"
          data-testid="comment-float-host"
        />
        {!workspaceFocused && !designFilesCollapsed ? (
          <div
            className="split-resize-handle"
            role="separator"
            aria-orientation="vertical"
            aria-label={chatResizeLabel}
            aria-valuemin={chatPanelAriaMinWidth}
            aria-valuemax={chatPanelMaxWidth}
            aria-valuenow={chatPanelWidth}
            tabIndex={0}
            title={chatResizeLabel}
            onPointerDown={handleChatResizePointerDown}
            onKeyDown={handleChatResizeKeyDown}
            onBlur={handleChatResizeBlur}
          />
        ) : null}
        {workspaceRestoring ? (
          !designFilesCollapsed && (
            <div className="workspace">
              <div className="ws-tabs-shell" aria-hidden="true" />
              <div className={`viewer-toolbar ${viewerToolbarStyles.restoring}`} aria-hidden="true" data-testid="workspace-restoring-toolbar" />
              <div className="viewer-body">
                <div className="artifact-preview-first-load" aria-busy="true">
                  <CenteredLoader label={t('fileViewer.loading')} />
                </div>
              </div>
            </div>
          )
        ) : <FileWorkspace
          collapsed={designFilesCollapsed}
          designFilesControl={!designFilesCollapsed ? designFilesToggle : null}
          projectId={project.id}
          projectName={currentProject.name}
          irdmsProjectName={irdmsProjectName}
          projectFramework={currentProject.metadata?.framework ?? null}
          gitBranch={currentProject.metadata?.defaultGitBranch}
          viewerOnly={projectViewerOnlyPresentation}
          mutationBlocked={projectMutationReadOnly}
          materializationPending={projectCollab.materializationPending}
          readonlyNotice={readonlyNoticeText}
          downloadFailed={projectCollab.downloadFailed}
          onRetryDownload={projectCollab.retryDownload}
          fileSyncBadge={fileSyncBadge}
          collabFileSyncBadge={collabFileSyncBadge}
          projectKind={projectKindFromMetadataToTracking(currentProject.metadata) ?? 'prototype'}
          rootDirName={(() => {
            const baseDir = currentProject.metadata?.baseDir;
            return typeof baseDir === 'string'
              ? baseDir.split(/[/\\]/).filter(Boolean).pop()
              : undefined;
          })()}
          previewServiceUrl={previewServiceUrl}
          previewService={previewService}
          onOpenPreviewService={requestOpenDevelopmentPreview}
          onCapturePreviewCover={captureDevelopmentPreviewCover}
          onPreviewServiceFrameReady={capturePreviewCoverForInstance}
          reloading={false}
          resolvedDir={projectDetail.resolvedDir}
          files={projectFiles}
          previewProjectFiles={
            committedFilesGeneration > 0 && projectFilesSnapshot.authorityKey === projectRunAuthorityKey
              ? projectFiles
              : undefined
          }
          liveArtifacts={liveArtifacts}
          filesRefreshKey={committedFilesRefreshKey}
          filesGeneration={committedFilesGeneration}
          onRefreshFiles={refreshFileWorkspace}
          isDeck={isDeck}
          streaming={currentConversationActionDisabled}
          previewRunActive={currentConversationStreaming || currentConversationHasActiveRun}
          commentQueueOnSend={commentQueueOnSend}
          commentSendDisabled={currentConversationQueueDisabled}
          openRequest={openRequest}
          browserOpenRequest={browserOpenRequest}
          browserCloseRequest={browserCloseRequest}
          pinnedBrowserTabId={projectIsProgrammaticBrandExtraction ? BRAND_BROWSER_TAB_ID : null}
          slideNavRequest={slideNavRequest}
          liveArtifactEvents={liveArtifactEvents}
          designSystemActivityEvents={designSystemActivityEvents}
          tabsState={openTabsState}
          onTabsStateChange={persistTabsState}
          previewComments={previewComments}
          onSavePreviewComment={savePreviewComment}
          onReplyPreviewComment={replyPreviewComment}
          onRemovePreviewComment={removePreviewComment}
          onChangeCommentStatus={changePreviewCommentStatus}
          onReorderPreviewComment={reorderPreviewComment}
          onSendBoardCommentAttachments={
            projectViewerOnlyPresentation || projectMutationReadOnly ? undefined : handleSendBoardCommentAttachments
          }
          onBrandExtractionStopRequest={projectIsProgrammaticBrandExtraction ? handleStop : undefined}
          htmlDelivery={htmlDelivery}
          onRequestBrowserUsePrompt={handleBrowserUsePrompt}
          onAppendEditPrompt={!activeConversationId || projectViewerOnlyPresentation || projectMutationReadOnly ? undefined : handleAppendEditPrompt}
          onDevelopmentPrompt={handleDevelopmentPrompt}
          onDevelopmentError={message => setProjectActionsToast({
            message,
            details: null,
            tone: 'error',
            scope: 'chat-pane',
          })}
          developmentPreviewEditing={{
            disabled: currentConversationQueueDisabled,
            canEditPage: canEditDevelopmentPreviewPage,
            send: sendDevelopmentPreviewEdit,
          }}
          onPluginFolderAgentAction={handlePluginFolderAgentAction}
          activePluginActionPaths={activePluginActionPaths}
          focusMode={workspaceFocused}
          onFocusModeChange={next => {
            fullViewToggleFocusPending.current = true;
            setWorkspaceFocused(next);
          }}
          personalProject={personalProject}
          designSystemProject={designSystemProject}
          designSystemBrandId={designSystemBrandId}
          designSystemEditable={designSystemEditable}
          designSystemExtractionInProgress={designSystemExtractionInProgress}
          defaultDesignSystemId={config.designSystemId}
          onDuplicateProject={onDuplicateProject ? handleDuplicateProject : undefined}
          duplicateProjectBusy={projectDuplicateStarting}
          onDesignSystemNeedsWork={sendDesignSystemFeedback}
          designSystemReview={currentProject.metadata?.designSystemReview}
          onDesignSystemReviewDecision={persistDesignSystemReviewDecision}
          onConnectRepo={handleConnectRepo}
          githubConnected={githubConnected}
          commentPortalId={commentInspectorPortalId}
          onCommentModeChange={setCommentInspectorActive}
          chatConfig={config}
          chatAgentsById={agentsById}
          handoffAgents={agents}
          handoffArtifactId={headerArtifact.artifact_id}
          handoffArtifactKind={headerArtifact.artifact_kind}
          metricsConsent={config.telemetry?.metrics === true}
          installationId={config.installationId}
          chatLocale={locale}
          conversations={displayedConversations}
          activeConversationId={activeConversationId}
          unreadConversationIds={unreadConversationIds}
          onSelectConversation={handleSelectConversation}
          onDeleteConversation={projectMutationReadOnly ? undefined : handleDeleteConversation}
          onRenameConversation={projectMutationReadOnly ? undefined : handleRenameConversation}
          onNewConversation={handleNewConversation}
          activeConversationChat={activeConversationChatState}
          onActiveContextChange={handleActiveWorkspaceContextChange}
          onFileContextActivate={handleFileContextActivate}
          onWorkspaceContextsChange={handleWorkspaceContextsChange}
          messages={messages}
          artifactHtml={artifact?.html}
          conversationError={error}
          onAuthorizeAndRetry={handleAmrAuthorizationRetry}
          onLaunchTerminalAuth={handleLaunchAntigravityOauth}
          conversationId={activeConversationId}
        />}
      </div>
      {/* One-time first-generation hint (spec §8.3) is scoped to the new-user
          onboarding handoff: only projects started from the Home recommendation
          carry a consumed `onboardingEntryRef`. Without this gate the hint
          would surface for any returning user opening an existing HTML project
          and burn its once-ever localStorage budget outside the intended flow. */}
      {onboardingEntryRef.current && hasPreviewableArtifact && !currentConversationStreaming ? (
        <FirstArtifactHint />
      ) : null}
      <AnimatePresence>
        {projectActionsToast && !projectActionsToastInChatPane ? projectActionsToastNode : null}
      </AnimatePresence>
    </CollabProvider>
    </CommunityModelContext.Provider>
  );
}

function artifactExtensionFor(art: Artifact): '.html' | '.jsx' | '.tsx' | '.css' | '.svg' | '.md' {
  const type = (art.artifactType || '').toLowerCase();
  const identifier = (art.identifier || '').toLowerCase();
  if (type.includes('tsx') || identifier.endsWith('.tsx')) return '.tsx';
  if (type.includes('jsx') || type.includes('react') || identifier.endsWith('.jsx')) {
    return '.jsx';
  }
  if (type.includes('css') || identifier.endsWith('.css')) return '.css';
  if (type.includes('svg') || identifier.endsWith('.svg')) return '.svg';
  if (type.includes('markdown') || type === 'md' || identifier.endsWith('.md')) {
    return '.md';
  }
  return '.html';
}

function conversationHasBrandBrowserAssist(messages: ChatMessage[], brandId: string): boolean {
  const brandNeedle = `"brandId":"${escapeJsonNeedle(brandId)}"`;
  return messages.some((message) =>
    message.role === 'assistant' &&
    message.content.includes('<od-card type="brand-browser-assist"') &&
    message.content.includes(brandNeedle),
  );
}

function escapeJsonNeedle(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function artifactBaseNameFor(art: Artifact): string {
  return (
    (art.identifier || art.title || 'artifact')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'artifact'
  );
}

function artifactFileNamePattern(baseName: string, ext: string): RegExp {
  const escapedBaseName = baseName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedExt = ext.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escapedBaseName}(?:-\\d+)?${escapedExt}$`);
}

export function findExistingArtifactProjectFile(
  art: Artifact,
  projectFiles: ProjectFile[],
  options: { minMtime?: number } = {},
): ProjectFile | null {
  const ext = artifactExtensionFor(art);
  const baseName = artifactBaseNameFor(art);
  const candidateFileName = `${baseName}${ext}`;
  const currentRunFiles = filterProjectFilesByMinMtime(projectFiles, options.minMtime);

  if (ext === '.html') {
    const pointerTarget = resolveHtmlPointerArtifactTarget({
      content: art.html,
      candidateFileName,
      projectFiles: currentRunFiles,
    });
    const pointerFile = pointerTarget
      ? currentRunFiles.find((file) => file.name === pointerTarget || file.path === pointerTarget)
      : null;
    if (pointerFile) return pointerFile;
  }

  const identifier = art.identifier || '';
  if (identifier) {
    const manifestMatches = currentRunFiles
      .filter((file) => file.artifactManifest?.metadata?.identifier === identifier)
      .sort((a, b) => b.mtime - a.mtime);
    if (manifestMatches[0]) return manifestMatches[0];
  }

  if (ext === '.html') {
    const exactNameMatch = currentRunFiles.find((file) => file.name === candidateFileName);
    if (exactNameMatch) return exactNameMatch;
  }
  return null;
}

export function findExistingNonHtmlArtifactProjectFile(
  art: Artifact,
  projectFiles: ProjectFile[],
  options: { minMtime?: number } = {},
): ProjectFile | null {
  if (artifactExtensionFor(art) === '.html') return null;
  return findExistingArtifactProjectFile(art, projectFiles, options);
}

export async function findSameTurnNonHtmlWriteForRecoveredArtifact({
  artifact,
  producedFiles,
  readProjectText,
}: {
  artifact: Artifact;
  producedFiles: readonly ProjectFile[];
  readProjectText: (name: string) => Promise<string | null>;
}): Promise<ProjectFile | null> {
  const ext = artifactExtensionFor(artifact);
  if (ext === '.html') return null;

  const baseName = artifactBaseNameFor(artifact);
  const candidateFileName = `${baseName}${ext}`;
  const namePattern = artifactFileNamePattern(baseName, ext);
  const identifier = artifact.identifier || '';
  const candidates = producedFiles
    .filter((file) => {
      if (identifier && file.artifactManifest?.metadata?.identifier === identifier) {
        return file.name.toLowerCase().endsWith(ext);
      }
      return file.name === candidateFileName || namePattern.test(file.name);
    })
    .sort((a, b) => b.mtime - a.mtime);

  const expected = normalizeProjectTextForArtifactComparison(artifact.html);
  for (const file of candidates) {
    const text = await readProjectText(file.name);
    if (text === null) continue;
    const actual = normalizeProjectTextForArtifactComparison(text);
    if (actual === expected) return file;
  }
  return null;
}

async function findSameTurnWriteForRecoveredArtifact({
  artifact,
  sourceText,
  producedFiles,
  readProjectText,
}: {
  artifact: Artifact;
  sourceText: string;
  producedFiles: readonly ProjectFile[];
  readProjectText: (name: string) => Promise<string | null>;
}): Promise<ProjectFile | null> {
  const nonHtmlWrite = await findSameTurnNonHtmlWriteForRecoveredArtifact({
    artifact,
    producedFiles,
    readProjectText,
  });
  if (nonHtmlWrite || artifactExtensionFor(artifact) !== '.html') return nonHtmlWrite;
  return findSameTurnHtmlWriteForRecoveredArtifact({
    artifactHtml: resolvePersistedArtifactHtml({
      artifactHtml: artifact.html,
      identifier: artifact.identifier,
      sourceText,
    }),
    producedFiles,
    readProjectHtml: readProjectText,
  });
}

function normalizeProjectTextForArtifactComparison(value: string | null | undefined): string {
  return String(value || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
}

function filterProjectFilesByMinMtime(
  projectFiles: readonly ProjectFile[],
  minMtime?: number,
): ProjectFile[] {
  return typeof minMtime === 'number' && Number.isFinite(minMtime)
    ? projectFiles.filter((file) => file.mtime >= minMtime)
    : [...projectFiles];
}

export function selectPrimaryProjectFile(files: ProjectFile[]): ProjectFile | null {
  const candidates = files
    .filter(
      (file) => !isProcessArtifactFile(file.name)
        && isProjectHtmlFile(file),
    )
    .map((file) => ({ file, rank: primaryProjectFileRank(file) }))
    .filter((candidate) => Number.isFinite(candidate.rank));
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.rank - b.rank || b.file.mtime - a.file.mtime);
  return candidates[0]?.file ?? null;
}

function isProcessArtifactFile(name: string): boolean {
  const base = name.split('/').pop()?.toLowerCase() ?? name.toLowerCase();
  return (
    base === 'critique.json'
    || base.endsWith('.log')
    || base.endsWith('.meta.json')
    || base.endsWith('.artifact.json')
    || base.endsWith('.map')
  );
}

function primaryProjectFileRank(file: ProjectFile): number {
  if (!isProjectHtmlFile(file)) return Number.POSITIVE_INFINITY;
  if (manifestDeclaresPrimary(file)) return 0;
  if (file.artifactManifest && file.artifactManifest.metadata?.inferred !== true) return 1;
  return 2;
}

function manifestDeclaresPrimary(file: ProjectFile): boolean {
  const manifest = file.artifactManifest;
  if (!manifest) return false;
  if (primaryValueTargetsFile(manifest.primary, file.name)) return true;
  const metadata = manifest.metadata;
  if (!metadata || typeof metadata !== 'object') return false;
  if (primaryValueTargetsFile(metadata.primary, file.name)) return true;
  const outputs = metadata.outputs;
  if (outputs && typeof outputs === 'object' && !Array.isArray(outputs)) {
    return primaryValueTargetsFile(
      (outputs as { primary?: unknown }).primary,
      file.name,
    );
  }
  return false;
}

function primaryValueTargetsFile(value: unknown, fileName: string): boolean {
  if (value === true) return true;
  if (typeof value !== 'string') return false;
  return normalizeProjectFileName(value) === normalizeProjectFileName(fileName);
}

function normalizeProjectFileName(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase();
}

function assistantAgentDisplayName(
  agentId: string | null,
  fallbackName?: string,
): string | undefined {
  return agentDisplayName(agentId, fallbackName) ?? undefined;
}

function isTerminalRunStatus(status: ChatMessage['runStatus']): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'canceled';
}

function isActiveRunStatus(status: ChatMessage['runStatus']): boolean {
  return status === 'queued' || status === 'running';
}

/**
 * Whether the conversation's latest user turn is still an active run of the
 * given development action. A later user turn owns the conversation and must
 * not be interrupted by a developer-tools Stop that started an earlier turn.
 */
export function isActiveDevelopmentConversationAction(
  messages: readonly ChatMessage[],
  action: DevelopmentAction,
  streaming = false,
): boolean {
  let lastUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === 'user') {
      lastUserIndex = index;
      break;
    }
  }
  if (lastUserIndex < 0 || messages[lastUserIndex]?.developmentAction !== action) return false;
  let lastAssistant: ChatMessage | undefined;
  for (let index = lastUserIndex + 1; index < messages.length; index += 1) {
    const message = messages[index];
    if (message?.role === 'assistant') lastAssistant = message;
  }
  if (!lastAssistant) return false;
  return isActiveRunStatus(lastAssistant.runStatus)
    || (streaming && lastAssistant.runStatus === undefined && lastAssistant.endedAt === undefined);
}

/** A daemon run-status snapshot, as returned by `fetchChatRunStatus`/`listActiveChatRuns`. */
type RunStatusSnapshot = Awaited<ReturnType<typeof fetchChatRunStatus>>;

/**
 * Resolves the authoritative `endedAt` for a terminal-recovery branch.
 *
 * Invariant: every terminal-recovery branch (reload reattach, generic
 * disconnect retry-cap probe, stale/legacy row replay) must stamp `endedAt`
 * from an authoritative TERMINAL `updatedAt` — a status snapshot whose
 * `status` is terminal (succeeded/canceled/failed), observed at the END of
 * recovery — never from a pre-reattach/heartbeat snapshot or a stale
 * disconnect-time value.
 *
 * `candidate` is whatever status snapshot the caller already has in hand
 * (e.g. fetched before `reattachDaemonRun` started, which may still read
 * 'running'/'queued' if the daemon only finished afterward). When it is
 * already terminal, its `updatedAt` IS the authoritative value and is
 * returned with no extra round trip. When it is missing or still active, a
 * fresh probe is taken via `fetchChatRunStatus` — the daemon may have
 * finished in the interim — and used if terminal. If the fresh probe is
 * also unavailable or non-terminal, `Date.now()` is the last-resort
 * fallback so `endedAt` is never left unset.
 */
async function resolveTerminalEndedAt(
  runId: string,
  candidate: RunStatusSnapshot | null | undefined,
  workspaceContext?: WorkspaceCollabContext | null,
): Promise<number> {
  if (candidate && !isActiveRunStatus(candidate.status)) {
    return candidate.updatedAt;
  }
  const probed = await fetchChatRunStatus(runId, workspaceContext).catch(() => null);
  if (probed && !isActiveRunStatus(probed.status)) {
    return probed.updatedAt;
  }
  return Date.now();
}

function isProgrammaticBrandExtractionStatusMessage(
  message: ChatMessage,
  metadata: ProjectMetadata | null | undefined,
): boolean {
  if (!isProgrammaticBrandExtractionProject(metadata)) return false;
  if (message.role !== 'assistant' || message.runId) return false;
  if (!isActiveRunStatus(message.runStatus)) return false;
  const text = `${message.content}\n${textContentFromAgentEvents(message.events)}`;
  return (
    text.includes('Programmatic design-system extraction started') ||
    text.includes('程序化设计系统抽取') ||
    text.includes('程式化設計系統抽取')
  );
}

export function hasRecoverableArtifactMessage(message: ChatMessage): boolean {
  if (message.role !== 'assistant') return false;
  if (!message.runId) return false;
  if (!isTerminalRunStatus(message.runStatus)) return false;
  if (message.producedFiles?.length) return false;
  const sourceText = message.content.trim().length > 0
    ? message.content
    : textContentFromAgentEvents(message.events);
  return artifactFromRecoverableSourceText(sourceText) !== null;
}

function artifactFromRecoverableSourceText(sourceText: string): Artifact | null {
  const parser = createArtifactParser();
  let parsedArtifact: Artifact | null = null;
  let liveHtml = '';
  for (const ev of [...parser.feed(sourceText), ...parser.flush()]) {
    if (ev.type === 'artifact:start') {
      liveHtml = '';
      parsedArtifact = {
        identifier: ev.identifier,
        artifactType: ev.artifactType,
        title: ev.title,
        html: '',
      };
    } else if (ev.type === 'artifact:chunk') {
      liveHtml += ev.delta;
      parsedArtifact = artifactWithHtml(parsedArtifact, ev.identifier, liveHtml);
    } else if (ev.type === 'artifact:end') {
      parsedArtifact = artifactWithHtml(parsedArtifact, ev.identifier, ev.fullContent);
    }
  }
  if (parsedArtifact?.html) return parsedArtifact;

  const html = recoverStandaloneHtmlDocument(sourceText)
    ?? recoverHtmlDocumentFromMarkdownFence(sourceText);
  if (!html) return null;
  return {
    identifier: 'response',
    artifactType: 'text/html',
    title: 'Response',
    html,
  };
}

export function shouldReplayTerminalRunMessage(message: ChatMessage): boolean {
  if (message.role !== 'assistant') return false;
  if (!message.runId) return false;
  if (message.runStatus !== 'succeeded') return false;
  // A daemon can persist terminal success before the browser finishes its
  // project-file refresh. Reattach once even when prose already exists so the
  // delivery invariant can confirm a file or downgrade the turn after reload.
  if (designDeliveryVerificationPending(message)) {
    // #6505: a historical succeeded Design row whose delivery metadata never
    // materialized must not be replayed/reattached on every reload. Bound
    // reconciliation to a short window after the run's terminal time; past it,
    // the row renders as a terminal outcome instead of looping through replay.
    if (designDeliveryReconciliationStale(message)) return false;
    return true;
  }
  if (message.content.trim().length > 0) return false;
  if (
    message.startedAt == null
    && !message.preTurnFileNames?.length
    && textContentFromAgentEvents(message.events).trim().length === 0
  ) {
    return false;
  }
  return !(message.producedFiles?.length);
}

function textContentFromAgentEvents(events?: AgentEvent[]): string {
  return (events ?? [])
    .filter((event): event is Extract<AgentEvent, { kind: 'text' }> => event.kind === 'text')
    .map((event) => event.text)
    .join('');
}

const QUEUED_CHAT_SENDS_STORAGE_VERSION = 1;
const LINKED_DIR_ACCESS_CONTINUATION_PREFIX = 'linked-dir-access-';

function queuedChatSendsStorageKey(projectId: string): string {
  return `od:chat-queued-sends:${projectId}:v${QUEUED_CHAT_SENDS_STORAGE_VERSION}`;
}

function loadQueuedChatSends(projectId: string): QueuedChatSend[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(queuedChatSendsStorageKey(projectId));
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    const seenIds = new Set<string>();
    return parsed
      .filter(isQueuedChatSend)
      .filter((item) => {
        if (seenIds.has(item.id)) return false;
        seenIds.add(item.id);
        return true;
      })
      .slice(0, 100)
      .map((item) => {
        if (!item.id.startsWith(LINKED_DIR_ACCESS_CONTINUATION_PREFIX)
          || item.meta?.clientRequestId !== item.id
          || item.meta.linkedDirAccessRequestId) return item;
        return {
          ...item,
          prompt: '',
          meta: {
            ...item.meta,
            assistantMessageId: `${item.id}-assistant`,
            linkedDirAccessRequestId: item.id.slice(LINKED_DIR_ACCESS_CONTINUATION_PREFIX.length),
          },
        };
      });
  } catch {
    return [];
  }
}

function saveQueuedChatSends(projectId: string, items: QueuedChatSend[]): void {
  if (typeof window === 'undefined') return;
  try {
    const key = queuedChatSendsStorageKey(projectId);
    if (items.length === 0) {
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(key, JSON.stringify(items.slice(0, 100)));
  } catch {
    // Ignore private-mode/quota failures. The in-memory queue still works.
  }
}

function isQueuedChatSend(value: unknown): value is QueuedChatSend {
  if (typeof value !== 'object' || value == null || Array.isArray(value)) return false;
  const record = value as Partial<QueuedChatSend>;
  return (
    typeof record.id === 'string' &&
    typeof record.conversationId === 'string' &&
    typeof record.prompt === 'string' &&
    Array.isArray(record.attachments) &&
    Array.isArray(record.commentAttachments) &&
    typeof record.createdAt === 'number'
  );
}

function stripQueueOnlyFromMeta(
  meta: ProjectChatSendMeta | ChatSendMeta | undefined,
): ProjectChatSendMeta | undefined {
  if (!meta) return undefined;
  const {
    queueOnly: _queueOnly,
    acceptQueuedSend: _acceptQueuedSend,
    ...rest
  } = meta as ProjectChatSendMeta;
  return Object.keys(rest).length > 0 ? rest : undefined;
}

export interface RetryTarget {
  failedAssistant: ChatMessage;
  userMsg: ChatMessage;
  priorMessages: ChatMessage[];
  preservedAttempts: ChatMessage[];
}

export function resolveRetryTarget(
  messages: ChatMessage[],
  failedAssistantId: string,
): RetryTarget | null {
  const failedIndex = messages.findIndex(
    (message) =>
      message.id === failedAssistantId &&
      message.role === 'assistant' &&
      isRetryableAssistantTerminalFailure(message),
  );
  if (failedIndex <= 0 || failedIndex !== messages.length - 1) return null;

  let userIndex = failedIndex - 1;
  while (
    userIndex >= 0 &&
    messages[userIndex]?.role === 'assistant' &&
    isRetryableAssistantTerminalFailure(messages[userIndex]!)
  ) {
    userIndex -= 1;
  }

  const userMsg = messages[userIndex];
  const failedAssistant = messages[failedIndex];
  if (!userMsg || userMsg.role !== 'user' || !failedAssistant) return null;

  return {
    failedAssistant,
    userMsg,
    priorMessages: messages.slice(0, userIndex),
    preservedAttempts: messages.slice(userIndex + 1, failedIndex + 1),
  };
}

function latestDesignSystemActivityEvents(messages: ChatMessage[]): AgentEvent[] {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role !== 'assistant') continue;
    if ((message.events?.length ?? 0) > 0) return message.events ?? [];
    if (isActiveRunStatus(message.runStatus)) return [];
  }
  return [];
}

function pluginWorkflowTitle(action: PluginFolderAgentAction): string {
  return action === 'publish' ? 'Publish repo' : 'HiDesign PR';
}

function pluginWorkflowCliCommand(action: PluginFolderAgentAction, relativePath: string): string {
  return action === 'publish'
    ? `od plugin publish-repo ${relativePath}`
    : `od plugin open-design-pr ${relativePath}`;
}

function pluginWorkflowPlannedSteps(action: PluginFolderAgentAction): string[] {
  if (action === 'publish') {
    return [
      'Resolve GitHub owner and validate plugin metadata',
      'Create or update the GitHub repository',
      'Push plugin files and tags',
      'Return the repository URL',
    ];
  }
  return [
    'Ensure the HiDesign fork exists',
    'Clone the fork and prepare a branch',
    'Copy the plugin into plugins/community',
    'Push the branch and open the PR form',
  ];
}

function pluginWorkflowPlannedEvents(action: PluginFolderAgentAction, relativePath: string): AgentEvent[] {
  return [
    { kind: 'text', text: `${pluginWorkflowStartContent(action, relativePath)}\n\n` },
    { kind: 'status', label: 'working', detail: pluginWorkflowTitle(action) },
  ];
}

function pluginWorkflowResultEvents(
  action: PluginFolderAgentAction,
  relativePath: string,
  message: string,
  url: string | undefined,
  log: string[] | undefined,
  ok: boolean,
  existingEvents?: AgentEvent[],
): AgentEvent[] {
  const summary = ok
    ? pluginWorkflowSuccessContent(action, relativePath, message, url, log)
    : pluginWorkflowFailureContent(action, relativePath, message, log);
  const baseEvents = (existingEvents ?? []).filter(
    (event) => !(event.kind === 'status' && event.label === 'working'),
  );
  return [
    ...baseEvents,
    { kind: 'text', text: `${summary}\n\n` },
    {
      kind: 'status',
      label: ok ? 'done' : 'failed',
      detail: ok ? 'CLI command finished' : 'CLI command failed',
    },
  ];
}

function pluginWorkflowStartContent(action: PluginFolderAgentAction, relativePath: string): string {
  const title = pluginWorkflowTitle(action);
  const command = pluginWorkflowCliCommand(action, relativePath);
  const steps = pluginWorkflowPlannedSteps(action).map((step) => `- ${step}`).join('\n');
  return `${title} started.\n\n\`\`\`bash\n${command}\n\`\`\`\n\nPlanned steps:\n${steps}`;
}

function pluginWorkflowSuccessContent(
  action: PluginFolderAgentAction,
  relativePath: string,
  message: string,
  url?: string,
  log?: string[],
): string {
  const summary = stripTrailingUrl(message, url) || `${pluginWorkflowTitle(action)} completed for \`${relativePath}\`.`;
  const lines = (log ?? []).map((line) => line.trim()).filter(Boolean).slice(0, 5);
  const command = pluginWorkflowCliCommand(action, relativePath);
  const details = lines.length > 0
    ? `\n\nCLI output:\n${lines.map((line) => `- \`${truncatePluginWorkflowLine(line)}\``).join('\n')}`
    : '';
  const link = url ? `\n\nLink: [${url}](${url})` : '';
  return `${summary}\n\n\`\`\`bash\n${command}\n\`\`\`${link}${details}`;
}

function pluginWorkflowFailureContent(
  action: PluginFolderAgentAction,
  relativePath: string,
  message: string,
  log?: string[],
): string {
  const lines = (log ?? []).map((line) => line.trim()).filter(Boolean).slice(0, 5);
  const command = pluginWorkflowCliCommand(action, relativePath);
  const details = lines.length > 0
    ? `\n\nCLI output:\n${lines.map((line) => `- \`${truncatePluginWorkflowLine(line)}\``).join('\n')}`
    : '';
  return `${pluginWorkflowTitle(action)} failed.\n\n\`\`\`bash\n${command}\n\`\`\`\n\n${message}${details}`;
}

function truncatePluginWorkflowLine(line: string): string {
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

function stripTrailingUrl(message: string, url?: string): string {
  const text = message.trim();
  const link = url?.trim();
  if (!link) return text;
  return text.replace(new RegExp(`\\s*${escapeRegExp(link)}\\s*$`), '').trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// A daemon assistant message that is "queued/running" but has no runId yet
// is in-flight on the client: POST /api/runs has not returned. Persisting it
// in this state creates a phantom DB row that the reattach loop can never
// recover (the daemon either never saw the request or the response was lost),
// which is what produced the "Working 24m+" stuck UI. Treat the in-flight
// window as ephemeral and only write to DB once a runId pins the row to a
// real daemon run — or once the run reaches a terminal state.
function isPhantomDaemonRunMessage(m: ChatMessage): boolean {
  return (
    m.role === 'assistant' &&
    isActiveRunStatus(m.runStatus) &&
    !m.runId
  );
}

function isStoppableAssistantMessage(message: ChatMessage): boolean {
  if (message.role !== 'assistant') return false;
  if (isActiveRunStatus(message.runStatus)) return true;
  return message.runStatus === undefined && message.endedAt === undefined && message.startedAt !== undefined;
}

export function resolveSucceededRunStatus(status: ChatMessage['runStatus']): ChatMessage['runStatus'] {
  return status === 'failed' || status === 'canceled' ? status : 'succeeded';
}

const DESIGN_RESULT_MISSING_DETAIL =
  'The design run finished without producing a deliverable project file.';
const DESIGN_RESULT_DELIVERY_FAILED_DETAIL =
  'The design result was generated, but HiDesign could not save it to the project.';

function applyDesignDeliveryOutcome(
  message: ChatMessage,
  outcome: DesignDeliveryOutcome,
  persistenceError?: string,
): ChatMessage {
  if (outcome === 'delivered') {
    return { ...message, resultDeliveryState: 'delivered' };
  }
  if (outcome !== 'no_result' && outcome !== 'delivery_failed') return message;
  const detail =
    outcome === 'delivery_failed'
      ? persistenceError || DESIGN_RESULT_DELIVERY_FAILED_DETAIL
      : DESIGN_RESULT_MISSING_DETAIL;
  const failed = {
    ...message,
    resultDeliveryState: outcome,
    resumable: false,
  };
  return appendErrorStatusEvent(
    failed,
    detail,
    'ARTIFACT_NOT_FOUND',
  );
}

export function excludeGitInputs<File extends { name: string }>(files: File[], gitInputPaths?: readonly string[]): File[] {
  if (!gitInputPaths?.length) return files;
  const inputs = new Set(gitInputPaths);
  return files.filter((file) => !inputs.has(file.name));
}

export function computeProducedFiles(
  beforeNames: ReadonlySet<string> | readonly string[] | undefined,
  next: readonly ProjectFile[],
  authoritativePaths?: readonly string[],
  projectId?: string,
  projectRoot?: string | null,
): ProjectFile[] | undefined {
  const beforeSet = beforeNames
    ? beforeNames instanceof Set
      ? beforeNames
      : new Set(beforeNames)
    : null;
  if (authoritativePaths !== undefined) {
    const byName = new Map<string, ProjectFile>();
    // The daemon's authoritative list intentionally covers user-facing
    // artifacts and render dependencies, not every file an agent can create
    // (for example plugin manifests and Markdown). Preserve all files that are
    // provably new from the turn baseline, then use authoritative paths to add
    // modified existing artifacts without attributing untouched inputs.
    if (beforeSet) {
      for (const file of next) {
        if (!beforeSet.has(file.name)) byName.set(file.name, file);
      }
    }
    for (const rawPath of authoritativePaths) {
      const file = findTouchedProjectFile(rawPath, next, projectId, projectRoot);
      if (file) byName.set(file.name, file);
    }
    return filterImplicitProducedFiles([...byName.values()]);
  }
  if (!beforeSet) return undefined;
  return filterImplicitProducedFiles(next.filter((f) => !beforeSet.has(f.name)));
}

export function computeTraceObjectFiles(
  beforeNames: ReadonlySet<string> | readonly string[] | undefined,
  next: readonly ProjectFile[],
  touchedPaths: Iterable<string> = [],
  projectId?: string,
  projectRoot?: string | null,
): ProjectFile[] | undefined {
  if (!beforeNames) return undefined;
  const set = beforeNames instanceof Set ? beforeNames : new Set(beforeNames);
  const byName = new Map<string, ProjectFile>();
  for (const file of filterImplicitProducedFiles(next.filter((f) => !set.has(f.name)))) {
    byName.set(file.name, { ...file, traceObjectReason: 'new' });
  }
  for (const rawPath of touchedPaths) {
    const file = findTouchedProjectFile(rawPath, next, projectId, projectRoot);
    if (!file) continue;
    byName.set(file.name, {
      ...file,
      traceObjectReason: set.has(file.name) ? 'modified' : 'new',
    });
  }
  return [...byName.values()];
}

function findTouchedProjectFile(
  rawPath: string,
  files: readonly ProjectFile[],
  projectId?: string,
  projectRoot?: string | null,
): ProjectFile | null {
  const slashed = rawPath.replace(/\\/g, '/');
  // Lexically resolve `.`/`..` first: a path whose `..` climbs above its own
  // anchor can never be proven to stay anywhere, so it is rejected outright —
  // before any suffix matching could pair it with an in-project file.
  const segments = lexicallyNormalizePathSegments(slashed);
  if (!segments || segments.length === 0) return null;
  let normalized = segments.join('/');
  // A managed-project alias (`…/projects/<projectId>/…`) identifies the file's
  // project-relative form regardless of where the alias mount lives, so it is
  // trusted as-is; containment below only anchors paths without that marker.
  const managedProjectRelativePath = relativePathFromManagedProjectAlias(normalized, projectId);
  if (!managedProjectRelativePath && isAbsoluteToolPath(slashed)) {
    const rootSegments = projectRoot
      ? lexicallyNormalizePathSegments(projectRoot.replace(/\\/g, '/'))
      : null;
    if (rootSegments && rootSegments.length > 0) {
      // An absolute tool path is only trusted when it provably lives under
      // the project root: require the root's segments as a prefix and match
      // on the remaining project-relative form (/workspace/index.html →
      // index.html). Out-of-root paths (including `..` escapes that resolve
      // outside the root) are rejected here rather than falling through to
      // suffix matching, where /tmp/site/index.html could otherwise pick the
      // project's own index.html.
      if (segments.length <= rootSegments.length) return null;
      for (let i = 0; i < rootSegments.length; i += 1) {
        if (segments[i] !== rootSegments[i]) return null;
      }
      normalized = segments.slice(rootSegments.length).join('/');
    }
    // Without a usable root there is no anchor to judge containment against;
    // keep the legacy suffix behavior below.
  }
  const comparablePaths = managedProjectRelativePath
    ? [normalized, managedProjectRelativePath]
    : [normalized];
  const hasPathSeparator = comparablePaths.every((candidate) => candidate.includes('/'));
  const basename = normalized.split('/').pop() ?? normalized;
  const normalizedFiles = files.map((file) => ({
    file,
    candidates: [
      normalizeComparableFilePath(file.path ?? ''),
      normalizeComparableFilePath(file.name),
    ].filter(Boolean),
  }));

  const matches = (predicate: (candidate: string) => boolean): ProjectFile[] => {
    const matched: ProjectFile[] = [];
    for (const { file, candidates } of normalizedFiles) {
      if (candidates.some(predicate)) matched.push(file);
    }
    return matched;
  };

  const exact = matches((candidate) => comparablePaths.includes(candidate));
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) return null;

  const suffix = matches((candidate) =>
    candidate.includes('/') &&
    comparablePaths.some((comparablePath) =>
      candidate.endsWith(`/${comparablePath}`) || comparablePath.endsWith(`/${candidate}`),
    ),
  );
  if (suffix.length === 1) return suffix[0]!;
  if (suffix.length > 1) return null;

  if (hasPathSeparator) return null;

  const basenameMatches = normalizedFiles.filter(({ candidates }) =>
    candidates.some((candidate) => candidate.split('/').pop() === basename),
  );
  return basenameMatches.length === 1 ? basenameMatches[0]!.file : null;
}

// Return a project-relative tool path only when an absolute Write/Edit path
// can be proven to live under the resolved project root. This runs before the
// refreshed inventory is available, so aliases, relative paths, and paths with
// only a matching `projects/<id>` suffix must wait for that later authoritative
// match instead of creating a persistent placeholder tab.
function provenProjectRelativeToolPath(
  rawPath: string,
  projectRoot?: string | null,
): string | null {
  const slashed = rawPath.replace(/\\/g, '/');
  if (!isAbsoluteToolPath(slashed) || !projectRoot) return null;
  const segments = lexicallyNormalizePathSegments(slashed);
  if (!segments || segments.length === 0) return null;
  const rootSegments = lexicallyNormalizePathSegments(projectRoot.replace(/\\/g, '/'));
  if (!rootSegments || segments.length <= rootSegments.length) return null;
  for (let index = 0; index < rootSegments.length; index += 1) {
    if (segments[index] !== rootSegments[index]) return null;
  }
  return segments.slice(rootSegments.length).join('/') || null;
}

function relativePathFromManagedProjectAlias(
  normalizedPath: string,
  projectId: string | undefined,
): string | null {
  const normalizedProjectId = normalizeComparableFilePath(projectId ?? '');
  if (!normalizedProjectId || normalizedProjectId.includes('/')) return null;
  const marker = `projects/${normalizedProjectId}/`;
  const markerIndex = normalizedPath.lastIndexOf(marker);
  if (markerIndex < 0 || (markerIndex > 0 && normalizedPath[markerIndex - 1] !== '/')) return null;
  return normalizedPath.slice(markerIndex + marker.length) || null;
}

function normalizeComparableFilePath(value: string): string {
  return value
    .replace(/\\/g, '/')
    .split('/')
    .filter((part) => part && part !== '.')
    .join('/');
}

// Lexically resolve `.`/`..` segments. Returns null when a `..` climbs above
// the path's own anchor — such a path cannot be proven to resolve anywhere.
function lexicallyNormalizePathSegments(path: string): string[] | null {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out;
}

function isAbsoluteToolPath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:\//.test(path);
}

// Resolve the agent's raw Write/Edit tool paths (absolute or partial) to
// project file NAMES for selectAutoOpenTurnArtifact's touched-file
// restriction. Paths that do not resolve to a project file (out-of-project
// writes) are dropped; ambiguous matches resolve to null inside
// findTouchedProjectFile and are dropped the same way.
export function resolveAgentTouchedFileNames(
  touchedPaths: Iterable<string>,
  files: readonly ProjectFile[],
  projectId?: string,
  projectRoot?: string | null,
): Set<string> {
  const names = new Set<string>();
  for (const rawPath of touchedPaths) {
    const file = findTouchedProjectFile(rawPath, files, projectId, projectRoot);
    if (file) names.add(file.name);
  }
  return names;
}

// Reattach with a recovered (on-disk) artifact must still include any
// other files the turn produced before the artifact write — replacing
// the diff with a single file was the regression noted on PR #2383.
export function mergeRecoveredArtifact(
  diff: readonly ProjectFile[],
  recovered: ProjectFile | null,
): ProjectFile[] {
  if (!recovered) return [...diff];
  if (diff.some((f) => f.name === recovered.name)) return [...diff];
  return [...diff, recovered];
}

export async function findSameTurnHtmlWriteForRecoveredArtifact({
  artifactHtml,
  producedFiles,
  readProjectHtml,
}: {
  artifactHtml: string;
  producedFiles: readonly ProjectFile[];
  readProjectHtml: (name: string) => Promise<string | null>;
}): Promise<ProjectFile | null> {
  const recovered = normalizeHtmlForRecoveredArtifactComparison(artifactHtml);
  if (!recovered) return null;
  const candidates = producedFiles.filter(isProjectHtmlFile);
  if (candidates.length === 0) return null;
  const contents = await Promise.all(candidates.map((file) => readProjectHtml(file.name)));
  const normalized = contents.map(normalizeHtmlForRecoveredArtifactComparison);
  // Bind only on an exact normalized-content match. This is inherently
  // agent-agnostic (#4308): whenever a filesystem-backed CLI writes an HTML
  // file and echoes the same document as an artifact, the normalized contents
  // are equal and we suppress the duplicate — no Claude-specific gate needed.
  //
  // We deliberately do NOT bind on a content *mismatch*. A differing same-turn
  // HTML file is a genuinely different document and must persist on its own.
  // A blind single-file bind also mis-fired across queued runs: the pre-turn
  // file snapshot for a queued run can predate the previous run's persist, so
  // computeProducedFiles() reports that earlier artifact as "produced this
  // turn" and we'd bind the echo to the wrong, unrelated file.
  const exact = candidates.find((_file, i) => normalized[i] === recovered);
  return exact ?? null;
}

function normalizeHtmlForRecoveredArtifactComparison(value: string | null | undefined): string {
  return String(value || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim();
}

export function mergeRecoveredTraceObjectFile(
  files: readonly ProjectFile[],
  recovered: ProjectFile | null,
): ProjectFile[] {
  const out = [...files];
  if (!recovered) return out;
  const existing = out.findIndex((file) => file.name === recovered.name);
  const tagged = { ...recovered, traceObjectReason: 'recovered' as const };
  if (existing >= 0) {
    out[existing] = { ...out[existing]!, traceObjectReason: out[existing]!.traceObjectReason ?? 'recovered' };
    return out;
  }
  return [...out, tagged];
}

export function extractTouchedFilePathsFromEvents(events: ChatMessage['events']): string[] {
  if (!Array.isArray(events)) return [];
  const pending = new Map<string, string>();
  const touched: string[] = [];
  for (const event of events) {
    if (!event || typeof event !== 'object') continue;
    const rec = event as Record<string, unknown>;
    if (rec.kind === 'tool_use' && isFileWriteToolName(rec.name)) {
      const filePath = extractFileWriteToolPath(rec.input);
      if (typeof rec.id === 'string' && typeof filePath === 'string' && filePath) {
        pending.set(rec.id, filePath);
      }
    }
    if (rec.kind === 'tool_result') {
      const toolUseId = typeof rec.toolUseId === 'string'
        ? rec.toolUseId
        : typeof rec.tool_use_id === 'string'
          ? rec.tool_use_id
          : '';
      const filePath = pending.get(toolUseId);
      if (!filePath) continue;
      pending.delete(toolUseId);
      if (rec.isError !== true) touched.push(filePath);
    }
  }
  return touched;
}

function isFileWriteToolName(value: unknown): boolean {
  return (
    value === 'Write'
    || value === 'write'
    || value === 'create_file'
    || value === 'Edit'
    || value === 'str_replace_edit'
    || value === 'MultiEdit'
    || value === 'multi_edit'
  );
}

function extractFileWriteToolPath(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const rec = input as Record<string, unknown>;
  const filePath = rec.file_path ?? rec.filePath ?? rec.path;
  return typeof filePath === 'string' && filePath ? filePath : null;
}

export function clearStreamingConversationMarker(
  currentConversationId: string | null,
  completedConversationId?: string | null,
): string | null {
  if (
    completedConversationId !== undefined
    && completedConversationId !== null
    && currentConversationId !== completedConversationId
  ) {
    return currentConversationId;
  }
  return null;
}

export function shouldClearActiveRunRefs(
  currentConversationId: string | null,
  completedConversationId: string,
): boolean {
  return currentConversationId === completedConversationId;
}

export function finalizeActiveAssistantMessagesOnStop(
  messages: ChatMessage[],
  stoppedAt: number,
): { messages: ChatMessage[]; finalized: ChatMessage[] } {
  const finalized: ChatMessage[] = [];
  const next = messages.map((message) => {
    if (!isStoppableAssistantMessage(message)) {
      return message;
    }
    const updated = {
      ...message,
      runStatus: 'canceled' as const,
      endedAt: message.endedAt ?? stoppedAt,
    };
    finalized.push(updated);
    return updated;
  });
  return { messages: next, finalized };
}

type BufferedTextUpdates = ReturnType<typeof createBufferedTextUpdates>;

export function createBufferedTextUpdates({
  updateMessage,
  persistSoon,
  flushAndPersistNow,
  onContentDelta,
}: {
  updateMessage: (updater: (prev: ChatMessage) => ChatMessage) => void;
  persistSoon: () => void;
  // Synchronous flush + persist with a transport that survives page
  // unload (PUT with keepalive). Invoked by the pagehide handler so the
  // last buffered chunk isn't lost when the user reloads mid-stream.
  flushAndPersistNow?: () => void;
  onContentDelta?: (delta: string) => void;
}) {
  let pendingContentDelta = '';
  let pendingTextEventDelta = '';
  let pendingThinkingEventDelta = '';
  let flushFrame: number | null = null;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let flushing = false;
  let needsFlush = false;
  const hasDocument = typeof document !== 'undefined';
  const hasWindow = typeof window !== 'undefined';

  const cancelScheduledFlush = () => {
    if (flushFrame !== null) {
      cancelAnimationFrame(flushFrame);
      flushFrame = null;
    }
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  };

  const flush = () => {
    if (disposed) return;
    if (flushing) {
      needsFlush = true;
      return;
    }
    cancelScheduledFlush();
    if (
      !pendingContentDelta
      && !pendingTextEventDelta
      && !pendingThinkingEventDelta
      && !needsFlush
    ) return;
    flushing = true;
    needsFlush = false;
    const contentDelta = pendingContentDelta;
    const textEventDelta = pendingTextEventDelta;
    const thinkingEventDelta = pendingThinkingEventDelta;
    pendingContentDelta = '';
    pendingTextEventDelta = '';
    pendingThinkingEventDelta = '';
    try {
      updateMessage((prev) => ({
        ...prev,
        content: prev.content + contentDelta,
        events: appendBufferedAgentDeltas(
          prev.events ?? [],
          textEventDelta,
          thinkingEventDelta,
        ),
      }));
      persistSoon();
      if (contentDelta) onContentDelta?.(contentDelta);
    } finally {
      flushing = false;
    }
    if (pendingContentDelta || pendingTextEventDelta || pendingThinkingEventDelta || needsFlush) {
      needsFlush = false;
      scheduleFlush();
    }
  };

  const scheduleFlush = () => {
    if (disposed || flushFrame !== null || flushTimer !== null) return;
    flushFrame = requestAnimationFrame(() => {
      flushFrame = null;
      flush();
    });
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flush();
    }, 250);
  };

  const appendContent = (delta: string) => {
    if (disposed) return;
    pendingContentDelta += delta;
    needsFlush = true;
    scheduleFlush();
  };

  const appendTextEvent = (delta: string) => {
    if (disposed) return;
    if (pendingThinkingEventDelta) flush();
    pendingTextEventDelta += delta;
    needsFlush = true;
    scheduleFlush();
  };

  const appendEvent = (ev: AgentEvent) => {
    if (disposed) return;
    if (ev.kind === 'text') {
      appendTextEvent(ev.text);
      return;
    }
    if (ev.kind === 'thinking') {
      if (pendingTextEventDelta) flush();
      pendingThinkingEventDelta += ev.text;
      needsFlush = true;
      scheduleFlush();
      return;
    }
    flush();
    updateMessage((prev) => ({
      ...prev,
      events: appendCoalescedAgentEvent(prev.events ?? [], ev),
    }));
    persistSoon();
  };

  const cancel = () => {
    disposed = true;
    cancelScheduledFlush();
    pendingContentDelta = '';
    pendingTextEventDelta = '';
    pendingThinkingEventDelta = '';
    needsFlush = false;
    if (hasDocument) {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (hasWindow) {
      window.removeEventListener('pagehide', onPageHide);
    }
  };

  function onVisibilityChange() {
    if (document.visibilityState === 'hidden') {
      flush();
    }
  }

  function onPageHide() {
    flush();
    // persistSoon's 500ms debounce never fires once the document tears
    // down, so synchronously PUT with keepalive instead.
    flushAndPersistNow?.();
  }

  if (hasDocument) {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (hasWindow) {
    window.addEventListener('pagehide', onPageHide);
  }

  // True when text has been appended but not yet flushed into a `text` event.
  // Callers that need the soon-to-be-committed event count (e.g. pinning a live
  // tool's stream position) add 1 for this still-buffered preamble.
  const hasPendingText = () => pendingTextEventDelta.length > 0;

  return { appendContent, appendTextEvent, appendEvent, flush, cancel, hasPendingText };
}

function appendCoalescedAgentEvent(events: AgentEvent[], event: AgentEvent): AgentEvent[] {
  const last = events[events.length - 1];
  if (
    (event.kind === 'text' || event.kind === 'thinking')
    && last?.kind === event.kind
  ) {
    return [
      ...events.slice(0, -1),
      { ...last, text: last.text + event.text },
    ];
  }
  return [...events, event];
}

function appendBufferedAgentDeltas(
  events: AgentEvent[],
  textDelta: string,
  thinkingDelta: string,
): AgentEvent[] {
  let next = events;
  if (textDelta) next = appendCoalescedAgentEvent(next, { kind: 'text', text: textDelta });
  if (thinkingDelta) {
    next = appendCoalescedAgentEvent(next, { kind: 'thinking', text: thinkingDelta });
  }
  return next;
}
