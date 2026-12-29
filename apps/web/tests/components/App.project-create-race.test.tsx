// @vitest-environment jsdom

vi.mock('../../src/auth/LoginGate', async () => ({
  ...await import('../helpers/auth-gate'),
  useAuth: vi.fn(),
}));

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import {
  buildWorkspacePermissions,
  type ConversationExecutionSelection,
  type WorkspaceCollabContext,
} from '@open-design/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../../src/App';
import type { EntryView } from '../../src/components/EntryView';
import { useAuth } from '../../src/auth/LoginGate';
import { notifyAmrLoginStatusChanged } from '../../src/components/amrLoginPolling';
import type {
  ProjectNameAuthorityResolution,
  ProjectRenameFenceToken,
} from '../../src/components/ProjectView';
import type { AgentInfo, AppConfig, Project } from '../../src/types';
import {
  fetchComposioConfigFromDaemon,
  fetchDaemonConfig,
  loadConfig,
  mergeDaemonConfig,
  saveConfig,
  syncComposioConfigToDaemon,
  syncConfigToDaemon,
} from '../../src/state/config';
import {
  daemonIsLive,
  fetchAgentsStream,
  fetchAppVersionInfo,
  fetchDesignSystems,
  fetchDesignTemplates,
  fetchPromptTemplates,
  fetchSkills,
  replaceProjectWorkingDir,
  uploadProjectFiles,
} from '../../src/providers/registry';
import {
  createDesignSystemProjectFromProject,
  createProject,
  createPluginShareProject,
  deleteProject,
  duplicateProject,
  getProject,
  invalidatePluginCatalogCache,
  listProjects,
  listTemplates,
  patchProject,
} from '../../src/state/projects';
import {
  WORKSPACE_CONTEXT_REFRESH_EVENT,
  notifyWorkspaceContextRefresh,
  notifyTeamProjectsChanged,
  resetTeamProjectsCache,
  resetWorkspaceContextCache,
  currentWorkspaceAccountGeneration,
  workspaceIdentityCacheKey,
} from '../../src/collab/useWorkspaceContext';
import { resetCoalescedGet } from '../../src/lib/coalesced-get';
import {
  projectDisplaySnapshotKey,
  readProjectDisplaySnapshot,
  resetProjectDisplaySnapshots,
  writeProjectDisplaySnapshot,
} from '../../src/state/project-display-cache';
import type { AmrAuthRetryContinuation } from '../../src/runtime/amr-auth-retry-continuation';
import type { VelaLoginStatus } from '../../src/providers/daemon';
import { workspaceDirectoryFixture } from '../helpers/workspace-context';
import { recordRecentlyOpenedProject } from '../../src/lib/recently-opened-projects';

const workspaceInvalidationHarness = vi.hoisted(() => ({
  handlers: [] as Array<Record<string, (payload: any) => void>>,
  onActive: [] as Array<() => void>,
}));

const iframePoolHarness = vi.hoisted(() => ({
  evictMatching: vi.fn(),
  evictProject: vi.fn(),
}));

const projectViewRenameFenceHarness = vi.hoisted(() => ({
  token: null as ProjectRenameFenceToken | null,
}));

const workspaceTabsHarness = vi.hoisted(() => ({
  projectIds: new Set<string>(),
}));

const captureHomeModelChange = vi.fn((_change?: (selection: ConversationExecutionSelection) => void) => null);
const captureFolderCopy = vi.fn((_copy: ComponentProps<typeof EntryView>['onCopyProject']) => null);
const captureProjectModelChange = vi.fn((_change?: (
  selection: ConversationExecutionSelection,
  saved: Promise<boolean>,
) => void) => null);

vi.mock('../../src/collab/workspace-events', () => ({
  useWorkspaceInvalidation: vi.fn((
    handlers: Record<string, (payload: any) => void>,
    options?: { onActive?: () => void },
  ) => {
    workspaceInvalidationHarness.handlers.push(handlers);
    if (options?.onActive) workspaceInvalidationHarness.onActive.push(options.onActive);
    return { connected: false };
  }),
}));

vi.mock('../../src/components/IframeKeepAlivePool', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/components/IframeKeepAlivePool')>()),
  useIframeKeepAlivePool: () => ({
    attach: vi.fn(),
    release: vi.fn(),
    evict: vi.fn(),
    evictProject: iframePoolHarness.evictProject,
    evictMatching: iframePoolHarness.evictMatching,
    subscribe: vi.fn(() => () => {}),
    revision: vi.fn(() => 0),
  }),
}));

vi.mock('../../src/components/EntryView', () => ({
  EntryView: ({
    active = true,
    onCreateProject,
    onCreatePluginShareProject,
    onDeleteProject,
    onDuplicateProject,
    onCopyProject,
    onOpenProject,
    onRenameProject,
    onOpenSettings,
    onRefreshAgents,
    onExecutionSelectionChange,
    agents,
    config,
    amrLoggedIn,
    projects,
    projectsLoading,
  }: {
    active?: boolean;
    onCreateProject: (input: unknown) => boolean | Promise<boolean>;
    onCreatePluginShareProject: (
      pluginId: string,
      action: 'publish-github' | 'contribute-open-design',
    ) => Promise<unknown>;
    onDeleteProject: (id: string) => void;
    onOpenProject: (
      id: string,
      fileName?: string,
      projectTitleHint?: {
        authoritative: boolean;
        name: string;
        workspaceId: string | null;
        workspaceMemberId: string | null;
        workspaceContext?: WorkspaceCollabContext;
        homeWorkspaceId?: string;
        sharedWithMe?: boolean;
      },
    ) => Promise<boolean> | boolean | void;
    onRenameProject?: (
      id: string,
      name: string,
      source?: { project: Project; workspaceContext: WorkspaceCollabContext | null },
    ) => Promise<void> | void;
    onOpenSettings: () => void;
    onRefreshAgents: () => void | Promise<void>;
    onExecutionSelectionChange?: (selection: ConversationExecutionSelection) => void;
    agents: AgentInfo[];
    config: AppConfig;
    amrLoggedIn?: boolean | null;
    projects: Project[];
    projectsLoading?: boolean;
    onCopyProject?: ComponentProps<typeof EntryView>['onCopyProject'];
    onDuplicateProject?: (
      sourceProjectId: string,
      input: {
        name?: string;
        sourceWorkspaceId?: string;
        targetWorkspaceId?: string;
        targetFolderId?: string | null;
      },
    ) => Promise<void> | void;
  }) => (
    <main hidden={!active}>
      {captureHomeModelChange(onExecutionSelectionChange)}
      {captureFolderCopy(onCopyProject)}
      <div data-testid="entry-home-surface" />
      <div data-testid="amr-login-status">{String(amrLoggedIn)}</div>
      <div data-testid="entry-projects-loading">{String(Boolean(projectsLoading))}</div>
      <button
        type="button"
        onClick={() => {
          void Promise.resolve(onCreateProject({
            name: 'Fresh project',
            skillId: null,
            designSystemId: null,
            metadata: { kind: 'prototype' },
          })).catch(() => {});
        }}
      >
        Create project
      </button>
      {[false, true].map((autoSendFirstMessage) => (
        <button
          key={String(autoSendFirstMessage)}
          type="button"
          onClick={() => void onCreateProject({
            name: 'Team project',
            skillId: null,
            designSystemId: null,
            targetWorkspaceId: 'ws-target',
            targetFolderId: 'team-folder',
            pendingFiles: [new File(['brief'], 'brief.txt', { type: 'text/plain' })],
            ...(autoSendFirstMessage ? {
              autoSendFirstMessage,
              pendingPrompt: 'Build a team page',
              pendingLibraryFiles: {
                workspaceId: 'ws-target',
                items: [{ id: 'research', name: 'Research.md', kind: 'document', size: 7 }],
              },
            } : {}),
          })}
        >
          {autoSendFirstMessage ? 'Create prompted team project' : 'Create team project'}
        </button>
      ))}
      <button
        type="button"
        onClick={() => {
          void Promise.resolve(onCreateProject({
            name: 'Prompted project',
            skillId: null,
            designSystemId: null,
            pendingPrompt: 'Build the retained artifact prompt',
            pendingFiles: [new File(['brief'], 'brief.txt', { type: 'text/plain' })],
            autoSendFirstMessage: true,
            metadata: { kind: 'prototype' },
          })).catch(() => {});
        }}
      >
        Create prompted project
      </button>
      <button
        type="button"
        onClick={() => void onCreatePluginShareProject(
          'plugin-source',
          'publish-github',
        )}
      >
        Create plugin share project
      </button>
      <button
        type="button"
        onClick={() =>
          onCreateProject({
            name: 'Dir project',
            skillId: null,
            designSystemId: null,
            metadata: { kind: 'prototype', userWorkingDir: '/Users/me/external' },
            userWorkingDirToken: 'wd-token',
            pendingFiles: [new File(['hi'], 'note.txt', { type: 'text/plain' })],
          })
        }
      >
        Create project with working dir
      </button>
      <button
        type="button"
        onClick={() =>
          onCreateProject({
            name: 'Context dir project',
            skillId: null,
            designSystemId: null,
            metadata: { kind: 'prototype', linkedDirs: ['/Users/me/existing'] },
            linkedDirs: ['/Users/me/reference', ' /Users/me/reference ', '/Users/me/local-code'],
          })
        }
      >
        Create project with context dirs
      </button>
      <button
        type="button"
        onClick={() => void onCreateProject({
          name: 'Inspect the linked folder',
          skillId: null,
          designSystemId: null,
          pendingPrompt: 'Inspect the linked folder',
          autoSendFirstMessage: true,
          conversationMode: 'design',
          metadata: {
            kind: 'prototype',
            nameSource: 'prompt',
            linkedDirs: ['/Users/me/local-code'],
          },
        })}
      >
        Create Home task with a linked folder
      </button>
      <button type="button" onClick={() => void onRefreshAgents()}>
        Refresh agents
      </button>
      <button type="button" onClick={onOpenSettings}>
        Open settings from home
      </button>
      <button type="button" onClick={() => void onOpenProject('project-missing')}>
        Open missing project
      </button>
      <button type="button" onClick={() => void onOpenProject('project-moved-recent')}>
        Open moved recent task
      </button>
      <button type="button" onClick={() => void onOpenProject('project-received')}>
        Open received project from history
      </button>
      {['ws-1', 'ws-source'].map((homeWorkspaceId) => (
        <button
          key={homeWorkspaceId}
          type="button"
          onClick={() => void onOpenProject('project-received', undefined, {
            authoritative: true,
            name: 'Received project',
            workspaceId: 'ws-1',
            workspaceMemberId: 'wm-1',
            homeWorkspaceId,
            sharedWithMe: true,
          })}
        >
          Open received project from {homeWorkspaceId}
        </button>
      ))}
      <button
        type="button"
        onClick={() => projects[0] && void onRenameProject?.(projects[0].id, 'Rename A')}
      >
        Rename first project A
      </button>
      <button
        type="button"
        onClick={() => projects[0] && void onRenameProject?.(projects[0].id, 'Rename B')}
      >
        Rename first project B
      </button>
      <button
        type="button"
        onClick={() =>
          void onOpenProject('project-shared', undefined, {
            authoritative: true,
            name: 'Catalog authority',
            workspaceId: 'ws-1',
            workspaceMemberId: 'wm-1',
          })
        }
      >
        Open catalog project
      </button>
      <button
        type="button"
        onClick={() =>
          void onOpenProject('project-shared', undefined, {
            authoritative: true,
            name: 'New card authority',
            workspaceId: 'ws-1',
            workspaceMemberId: 'wm-1',
          })
        }
      >
        Open updated catalog project
      </button>
      <button
        type="button"
        onClick={() =>
          void onOpenProject('project-own', undefined, {
            authoritative: false,
            name: 'Own local project',
            workspaceId: 'ws-1',
            workspaceMemberId: 'wm-1',
          })
        }
      >
        Open own unbound project
      </button>
      <button
        type="button"
        onClick={() => {
          const sourceContext = workspaceContext('ws-source', 'wm-source');
          void onOpenProject('project-source', undefined, {
            authoritative: false,
            name: 'Renamed in source collection',
            workspaceId: sourceContext.workspaceId,
            workspaceMemberId: sourceContext.workspaceMemberId,
            workspaceContext: sourceContext,
          });
        }}
      >
        Open project from source collection
      </button>
      <button
        type="button"
        onClick={() => {
          const sourceContext = workspaceContext('ws-source', 'wm-source');
          void onRenameProject?.('project-source', 'Renamed in source collection', {
            project: {
              ...existingProject,
              id: 'project-source',
              name: 'Old source name',
              workspaceId: sourceContext.workspaceId,
            },
            workspaceContext: sourceContext,
          });
        }}
      >
        Rename project from source collection
      </button>
      <button
        type="button"
        onClick={() =>
          void onOpenProject('project-same', undefined, {
            authoritative: true,
            name: 'Workspace A catalog',
            workspaceId: 'ws-a',
            workspaceMemberId: 'member-ws-a',
          })
        }
      >
        Open workspace A project
      </button>
      <button
        type="button"
        onClick={() =>
          void onOpenProject('project-same', undefined, {
            authoritative: false,
            name: 'Workspace A stale own title',
            workspaceId: 'ws-a',
            workspaceMemberId: 'member-ws-a',
          })
        }
      >
        Open stale own workspace A project
      </button>
      <div data-testid="entry-default-agent">{config.agentId ?? 'none'}</div>
      <div data-testid="entry-agent-list">
        {agents.map((agent) => (
          <span key={agent.id} data-testid={`entry-agent-${agent.id}`}>
            {agent.name}
          </span>
        ))}
      </div>
      {projects.map((project) => (
        <div key={project.id} data-testid={`entry-project-${project.id}`}>
          <span>{project.name}</span>
          <span data-testid={`entry-project-workspace-${project.id}`}>
            {project.workspaceId ?? 'unbound'}:{project.workspaceVisibility ?? 'unbound'}
          </span>
          <button type="button" onClick={() => onOpenProject(project.id)}>
            Open {project.name}
          </button>
          <button type="button" onClick={() => void onDeleteProject(project.id)}>
            Delete {project.name}
          </button>
          <button
            type="button"
            onClick={() => void Promise.resolve(onDuplicateProject?.(project.id, {
              name: 'Scoped duplicate',
              sourceWorkspaceId: project.workspaceId ?? 'ws-source',
              targetWorkspaceId: 'ws-target',
              targetFolderId: 'team-folder',
            })).catch(() => {})}
          >
            Duplicate first project to team
          </button>
        </div>
      ))}
    </main>
  ),
}));

vi.mock('../../src/components/ProjectView', () => ({
  ProjectView: ({
    onBack,
    onCreateProjectFromDesignSystem,
    onDuplicateProject,
    onProjectsRefresh,
    onProjectChange,
    onProjectRenameStarted,
    onProjectRenameSettled,
    project,
    routeConversationId,
    authoritativeProjectName,
    projectAuthorizationKey,
    resolveAuthoritativeProjectName,
    amrAuthRetryContinuation,
    onArmAmrAuthRetryContinuation,
    onConsumeAmrAuthRetryContinuation,
    onOpenAmrSettings,
    onOpenSettings,
    onNewConversationExecutionSelectionChange,
    workspaceContextOverride,
    initialSharedWithMe,
    initialDesignFilesCollapsed,
  }: {
    onBack: () => void;
    onCreateProjectFromDesignSystem?: (designSystemId: string, title: string) => Promise<void> | void;
    onDuplicateProject?: (
      sourceProjectId: string,
      input?: {
        name?: string;
        targetWorkspaceId?: string;
        targetFolderId?: string | null;
      },
    ) => Promise<void> | void;
    onProjectsRefresh: () => Promise<void>;
    onProjectChange: (project: Project) => void;
    onProjectRenameStarted?: (project: Project) => ProjectRenameFenceToken | null;
    onProjectRenameSettled?: (
      token: ProjectRenameFenceToken | null,
      project: Project,
    ) => void;
    project: Project;
    routeConversationId?: string | null;
    authoritativeProjectName?: string;
    projectAuthorizationKey?: string;
    resolveAuthoritativeProjectName?: (
      projectId: string,
      expectedAuthorizationKey: string,
    ) => Promise<ProjectNameAuthorityResolution>;
    amrAuthRetryContinuation?: AmrAuthRetryContinuation | null;
    onArmAmrAuthRetryContinuation?: (
      continuation: Omit<AmrAuthRetryContinuation, 'accountIdAtArm' | 'createdAtMs'>,
    ) => void;
    onConsumeAmrAuthRetryContinuation?: (
      continuation: AmrAuthRetryContinuation,
    ) => boolean;
    onOpenAmrSettings?: () => void;
    onOpenSettings?: () => void;
    onNewConversationExecutionSelectionChange?: (
      selection: ConversationExecutionSelection,
      saved: Promise<boolean>,
    ) => void;
    workspaceContextOverride?: WorkspaceCollabContext | null;
    initialSharedWithMe?: boolean;
    initialDesignFilesCollapsed?: boolean;
  }) => (
    <main data-testid="project-view">
      {captureProjectModelChange(onNewConversationExecutionSelectionChange)}
      <span data-testid="project-title">{project.name}</span>
      <span data-testid="project-linked-dirs">{project.metadata?.linkedDirs?.join(',')}</span>
      <span data-testid="project-authoritative-title">{authoritativeProjectName ?? 'none'}</span>
      <span data-testid="project-workspace-id">{project.workspaceId ?? 'unbound'}</span>
      <span data-testid="project-initial-design-files-collapsed">{String(initialDesignFilesCollapsed === true)}</span>
      <span data-testid="project-initial-shared-with-me">{String(initialSharedWithMe === true)}</span>
      <span data-testid="project-route-workspace-context">
        {workspaceContextOverride
          ? `${workspaceContextOverride.workspaceId}:${workspaceContextOverride.workspaceMemberId}`
          : 'none'}
      </span>
      <span data-testid="project-route-conversation">{routeConversationId ?? 'none'}</span>
      <span data-testid="project-auth-continuation">
        {amrAuthRetryContinuation?.assistantId ?? 'none'}
      </span>
      <button type="button" onClick={onBack}>
        Back to tasks
      </button>
      <button
        type="button"
        onClick={() => void onDuplicateProject?.(project.id, {
          name: 'Scoped duplicate',
          targetWorkspaceId: project.workspaceId ?? 'ws-source',
          targetFolderId: 'folder-1',
        })}
      >
        Duplicate project
      </button>
      <button type="button" onClick={onOpenSettings}>
        Open settings from project
      </button>
      <button type="button" onClick={() => void onProjectsRefresh()}>
        Refresh projects
      </button>
      <button
        type="button"
        onClick={() => {
          const optimistic = {
            ...project,
            name: 'After local rename',
            updatedAt: project.updatedAt + 1,
          };
          projectViewRenameFenceHarness.token = onProjectRenameStarted?.(optimistic) ?? null;
          onProjectChange(optimistic);
        }}
      >
        Rename current project
      </button>
      <button
        type="button"
        onClick={() => onProjectChange({
          ...project,
          name: 'Remote rename',
          updatedAt: project.updatedAt + 1,
        })}
      >
        Apply remote project rename
      </button>
      <button
        type="button"
        onClick={() => onProjectRenameSettled?.(projectViewRenameFenceHarness.token, project)}
      >
        Settle current project rename
      </button>
      {onCreateProjectFromDesignSystem ? (
        <button
          type="button"
          onClick={() => void onCreateProjectFromDesignSystem('slack', 'Slack')}
        >
          Create design from design system
        </button>
      ) : null}
      <button
        type="button"
        onClick={() =>
          void resolveAuthoritativeProjectName?.(
            project.id,
            projectAuthorizationKey ?? project.id,
          )
        }
      >
        Refresh catalog title
      </button>
      <button
        type="button"
        onClick={() => onArmAmrAuthRetryContinuation?.({
          projectId: project.id,
          conversationId: routeConversationId ?? 'conv-auth',
          assistantId: 'assistant-auth-failure',
          originMountId: 'origin-mount',
          workspaceIdentityKey: workspaceIdentityCacheKey(workspaceContextOverride),
        })}
      >
        Arm auth continuation
      </button>
      <button
        type="button"
        onClick={() => {
          onArmAmrAuthRetryContinuation?.({
            projectId: project.id,
            conversationId: routeConversationId ?? 'conv-auth',
            assistantId: 'assistant-auth-failure',
            originMountId: 'origin-mount',
            workspaceIdentityKey: workspaceIdentityCacheKey(workspaceContextOverride),
          });
          onOpenAmrSettings?.();
        }}
      >
        Authorize in settings
      </button>
      <button
        type="button"
        disabled={!amrAuthRetryContinuation}
        onClick={() => {
          if (amrAuthRetryContinuation) {
            onConsumeAmrAuthRetryContinuation?.(amrAuthRetryContinuation);
          }
        }}
      >
        Consume auth continuation
      </button>
    </main>
  ),
}));

vi.mock('../../src/components/WorkspaceTabsBar', () => ({
  WorkspaceTabsBar: ({
    activeProjectWorkspaceId,
    projects,
  }: {
    activeProjectWorkspaceId?: string | null;
    projects: Project[];
  }) => (
    <>
      <span data-testid="workspace-tabs-active-project-workspace">
        {activeProjectWorkspaceId === undefined
          ? 'unresolved'
          : activeProjectWorkspaceId ?? 'personal'}
      </span>
      {projects.map((project) => (
        <span key={project.id} data-testid={`workspace-tab-name-${project.id}`}>
          {project.name}
        </span>
      ))}
    </>
  ),
  openWorkspaceTab: (route: { kind: string; projectId?: string }) => {
    if (route.kind === 'project' && route.projectId) {
      workspaceTabsHarness.projectIds.add(route.projectId);
    }
  },
  removeWorkspaceProjectTabs: (projectId: string) => {
    workspaceTabsHarness.projectIds.delete(projectId);
  },
}));

vi.mock('../../src/components/SettingsDialog', () => ({
  SettingsDialog: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="settings-surface">
      <button type="button" onClick={onClose}>
        Close settings
      </button>
    </div>
  ),
  switchApiProtocolConfig: (config: AppConfig) => config,
  updateCurrentApiProtocolConfig: (config: AppConfig) => config,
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
    fetchDesignTemplates: vi.fn(),
    fetchPromptTemplates: vi.fn(),
    fetchSkills: vi.fn(),
    replaceProjectWorkingDir: vi.fn(),
    uploadProjectFiles: vi.fn(),
  };
});

vi.mock('../../src/state/projects', async () => {
  const actual = await vi.importActual<typeof import('../../src/state/projects')>(
    '../../src/state/projects',
  );
  return {
    ...actual,
    createDesignSystemProjectFromProject: vi.fn(),
    createProject: vi.fn(),
    createPluginShareProject: vi.fn(),
    deleteProject: vi.fn(),
    duplicateProject: vi.fn(),
    getProject: vi.fn(),
    invalidatePluginCatalogCache: vi.fn(actual.invalidatePluginCatalogCache),
    listProjects: vi.fn(),
    listTemplates: vi.fn(),
    patchProject: vi.fn(),
  };
});

vi.mock('../../src/state/config', async () => {
  const actual = await vi.importActual<typeof import('../../src/state/config')>(
    '../../src/state/config',
  );
  return {
    ...actual,
    fetchDaemonConfig: vi.fn().mockResolvedValue({}),
    fetchComposioConfigFromDaemon: vi.fn().mockResolvedValue(null),
    loadConfig: vi.fn(),
    mergeDaemonConfig: vi.fn(),
    saveConfig: vi.fn(),
    syncComposioConfigToDaemon: vi.fn().mockResolvedValue(true),
    syncConfigToDaemon: vi.fn().mockResolvedValue(undefined),
  };
});

const mockedDaemonIsLive = vi.mocked(daemonIsLive);
const mockedFetchAgentsStream = vi.mocked(fetchAgentsStream);
const mockedFetchAppVersionInfo = vi.mocked(fetchAppVersionInfo);
const mockedFetchDesignSystems = vi.mocked(fetchDesignSystems);
const mockedFetchDesignTemplates = vi.mocked(fetchDesignTemplates);
const mockedFetchPromptTemplates = vi.mocked(fetchPromptTemplates);
const mockedFetchSkills = vi.mocked(fetchSkills);
const mockedUploadProjectFiles = vi.mocked(uploadProjectFiles);
const mockedReplaceProjectWorkingDir = vi.mocked(replaceProjectWorkingDir);
const mockedCreateDesignSystemProjectFromProject = vi.mocked(createDesignSystemProjectFromProject);
const mockedCreateProject = vi.mocked(createProject);
const mockedCreatePluginShareProject = vi.mocked(createPluginShareProject);
const mockedDeleteProject = vi.mocked(deleteProject);
const mockedDuplicateProject = vi.mocked(duplicateProject);
const mockedGetProject = vi.mocked(getProject);
const mockedInvalidatePluginCatalogCache = vi.mocked(invalidatePluginCatalogCache);
const mockedListProjects = vi.mocked(listProjects);
const mockedListTemplates = vi.mocked(listTemplates);
const mockedPatchProject = vi.mocked(patchProject);
const mockedFetchDaemonConfig = vi.mocked(fetchDaemonConfig);
const mockedFetchComposioConfigFromDaemon = vi.mocked(fetchComposioConfigFromDaemon);
const mockedLoadConfig = vi.mocked(loadConfig);
const mockedMergeDaemonConfig = vi.mocked(mergeDaemonConfig);
const mockedSaveConfig = vi.mocked(saveConfig);
const mockedSyncComposioConfigToDaemon = vi.mocked(syncComposioConfigToDaemon);
const mockedSyncConfigToDaemon = vi.mocked(syncConfigToDaemon);

const baseConfig: AppConfig = {
  mode: 'daemon',
  apiKey: '',
  apiProtocol: 'anthropic',
  apiVersion: '',
  baseUrl: 'https://api.anthropic.com',
  model: 'claude-sonnet-4-5',
  apiProviderBaseUrl: 'https://api.anthropic.com',
  apiProtocolConfigs: {},
  agentId: 'codex',
  skillId: null,
  designSystemId: null,
  onboardingCompleted: true,
  privacyDecisionAt: 1778244000000,
  mediaProviders: {},
  composio: {},
  agentModels: {},
  agentCliEnv: {},
};

const freshProject: Project = {
  id: 'project-new',
  name: 'Fresh project',
  skillId: null,
  designSystemId: null,
  createdAt: 1778244000000,
  updatedAt: 1778244000000,
  metadata: { kind: 'prototype' },
};

const existingProject: Project = {
  ownerDisplayName: 'Test project owner',
  id: 'project-existing',
  name: 'Existing project',
  skillId: null,
  designSystemId: null,
  createdAt: 1778243000000,
  updatedAt: 1778243000000,
  metadata: { kind: 'prototype' },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function workspaceContextPayload(
  workspaceId: string,
  workspaceMemberId: string,
) {
  return { context: workspaceContext(workspaceId, workspaceMemberId) };
}

function workspaceContext(
  workspaceId: string,
  workspaceMemberId: string,
) {
  return {
    workspaceId,
    workspaceName: workspaceId,
    workspaceType: 'team' as const,
    workspaceMemberId,
    role: 'member' as const,
    memberStatus: 'active' as const,
    lifecycleState: 'active' as const,
    billingState: 'active' as const,
    planId: null,
    providerMode: 'platform_credits' as const,
    seatSummary: {
      seatLimit: 5,
      usedSeats: 1,
      availableSeats: 4,
      isSeatFull: false,
    },
    permissions: buildWorkspacePermissions({
      role: 'member',
      lifecycleState: 'active',
    }),
    displayName: workspaceId,
  };
}

function stubWorkspaceContext(
  workspaceId: string,
  workspaceMemberId: string,
) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      return {
        ok: true,
        json: async () =>
          pathname.endsWith('/auth/valid')
            ? { ok: true, username: 'test-user', userInfo: {} }
            : pathname.endsWith('/workspace/directory')
            ? workspaceDirectoryFixture([workspaceContext(workspaceId, workspaceMemberId)])
            : pathname.endsWith('/workspace/context')
              ? workspaceContextPayload(workspaceId, workspaceMemberId)
              : {},
      } as Response;
    }),
  );
}

describe('App project creation routing', () => {
  let accountSequence = 0;
  const mockedUseAuth = vi.mocked(useAuth);
  beforeEach(() => {
    // App keeps a per-account model catalogue for sign-out/sign-in recovery.
    // Give each race test a distinct account so that module-level state cannot
    // seed the next test's initial model selection.
    mockedUseAuth.mockReturnValue({
      username: `project-race-account-${++accountSequence}`,
      userInfo: null,
      lanzAccount: null,
    });
    // Clear queued one-shot responses as well as call counts between races.
    [
      mockedDaemonIsLive,
      mockedFetchAgentsStream,
      mockedFetchAppVersionInfo,
      mockedFetchDesignSystems,
      mockedFetchDesignTemplates,
      mockedFetchPromptTemplates,
      mockedFetchSkills,
      mockedUploadProjectFiles,
      mockedReplaceProjectWorkingDir,
      mockedCreateDesignSystemProjectFromProject,
      mockedCreateProject,
      mockedCreatePluginShareProject,
      mockedDeleteProject,
      mockedDuplicateProject,
      mockedGetProject,
      mockedListProjects,
      mockedListTemplates,
      mockedPatchProject,
      mockedFetchDaemonConfig,
      mockedFetchComposioConfigFromDaemon,
      mockedLoadConfig,
      mockedMergeDaemonConfig,
      mockedSaveConfig,
      mockedSyncComposioConfigToDaemon,
      mockedSyncConfigToDaemon,
    ].forEach((mock) => mock.mockReset());
    mockedSyncConfigToDaemon.mockResolvedValue(undefined);
    mockedSyncComposioConfigToDaemon.mockResolvedValue(true);
    mockedListProjects.mockResolvedValue([]);
    resetCoalescedGet();
    resetWorkspaceContextCache();
    resetTeamProjectsCache();
    resetProjectDisplaySnapshots();
    workspaceInvalidationHarness.handlers.length = 0;
    workspaceInvalidationHarness.onActive.length = 0;
    projectViewRenameFenceHarness.token = null;
    workspaceTabsHarness.projectIds.clear();
    window.localStorage.removeItem('od:home-folder-context');
    window.history.replaceState(null, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
    mockedDaemonIsLive.mockResolvedValue(true);
    mockedFetchAgentsStream.mockResolvedValue([]);
    mockedFetchSkills.mockResolvedValue([]);
    mockedFetchDesignTemplates.mockResolvedValue([]);
    mockedFetchDesignSystems.mockResolvedValue([]);
    mockedFetchPromptTemplates.mockResolvedValue([]);
    mockedFetchAppVersionInfo.mockResolvedValue(null);
    mockedListTemplates.mockResolvedValue([]);
    mockedFetchDaemonConfig.mockResolvedValue({});
    mockedFetchComposioConfigFromDaemon.mockResolvedValue(null);
    mockedMergeDaemonConfig.mockImplementation((local) => local);
    mockedLoadConfig.mockReturnValue({ ...baseConfig });
    mockedUploadProjectFiles.mockResolvedValue({ uploaded: [], failed: [] });
    mockedCreateProject.mockResolvedValue({
      project: freshProject,
      conversationId: 'conv-new',
    });
    mockedCreateDesignSystemProjectFromProject.mockResolvedValue({
      project: {
        ...freshProject,
        id: 'project-design-system',
        name: 'Derived design system',
      },
      conversationId: 'conv-design-system',
      designSystemId: 'derived-design-system',
      copiedFiles: [],
    });
    mockedCreatePluginShareProject.mockResolvedValue({
      ok: true,
      project: {
        ...freshProject,
        id: 'project-plugin-share',
        name: 'Plugin share project',
        pendingPrompt: 'Publish the retained plugin share prompt',
      },
      conversationId: 'conv-plugin-share',
      actionPluginId: 'od-plugin-publish-github',
      sourcePluginId: 'plugin-source',
      stagedPath: 'plugin-source',
      prompt: 'Publish the retained plugin share prompt',
      message: 'Prepared',
    });
    mockedDeleteProject.mockResolvedValue(true);
    mockedDuplicateProject.mockResolvedValue({
      project: {
        ...freshProject,
        id: 'project-duplicate',
        name: 'Scoped duplicate',
      },
      conversationId: 'conv-duplicate',
      copiedFiles: [],
    });
    mockedGetProject.mockResolvedValue(null);
    mockedPatchProject.mockResolvedValue(freshProject);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({}),
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    resetWorkspaceContextCache();
    resetTeamProjectsCache();
    resetProjectDisplaySnapshots();
    resetCoalescedGet();
    window.localStorage.removeItem('od:home-folder-context');
    workspaceInvalidationHarness.handlers.length = 0;
    workspaceInvalidationHarness.onActive.length = 0;
  });

  it.each([
    { autoSend: false, referenceOk: true },
    { autoSend: true, referenceOk: true },
    { autoSend: true, referenceOk: false },
  ])('opens a newly moved team project with the destination workspace identity (%j)', async ({ autoSend, referenceOk }) => {
    const source = { ...workspaceContext('ws-source', 'wm-source'), workspaceType: 'personal' as const };
    const target = workspaceContext('ws-target', 'wm-target');
    let created = { ...freshProject, workspaceId: source.workspaceId };
    mockedCreateProject.mockImplementation(async (input) => {
      created = { ...created, id: input.id ?? created.id };
      return { project: created, conversationId: 'conv-new' };
    });
    const moveRequests: RequestInit[] = [];
    const referenceRequests: RequestInit[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      if (pathname === `/api/projects/${created.id}/library-references`) {
        expect(moveRequests).toHaveLength(1);
        referenceRequests.push(init!);
        return Response.json({
          references: referenceOk ? [{ materialId: 'research', name: 'Research.md', path: 'Research.md' }] : [],
          results: [{ id: 'research', ok: referenceOk }],
        });
      }
      if (pathname.endsWith('/move')) {
        moveRequests.push(init!);
        return new Response(JSON.stringify({ project: {
          id: created.id,
          workspaceId: target.workspaceId,
          visibility: 'team',
          createdByWorkspaceMemberId: target.workspaceMemberId,
          // The summary wrapper is authoritative even when the nested row is stale.
          project: created,
        } }));
      }
      return new Response(JSON.stringify(
        pathname.endsWith('/workspace/directory')
          ? { ...workspaceDirectoryFixture([source, target]), activeWorkspaceId: source.workspaceId }
          : pathname.endsWith('/workspace/context') ? { context: source } : {},
      ));
    }));

    render(<App />);
    await waitFor(() => expect(mockedListProjects).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceContext: expect.objectContaining({ workspaceId: source.workspaceId }) }),
    ));
    fireEvent.click(await screen.findByRole('button', {
      name: autoSend ? 'Create prompted team project' : 'Create team project',
    }));

    await screen.findByTestId('project-view');
    expect(moveRequests).toHaveLength(1);
    expect(new Headers(moveRequests[0]!.headers).get('x-od-workspace-id')).toBe(source.workspaceId);
    expect(screen.getByTestId('project-workspace-id').textContent).toBe(target.workspaceId);
    expect(screen.getByTestId('project-route-workspace-context').textContent).toBe('ws-target:wm-target');
    expect(mockedUploadProjectFiles).toHaveBeenCalledWith(
      created.id, expect.any(Array), undefined,
      expect.objectContaining({ workspaceId: target.workspaceId, workspaceMemberId: target.workspaceMemberId }),
    );
    expect(referenceRequests).toHaveLength(autoSend ? 1 : 0);
    if (autoSend) {
      const request = referenceRequests[0]!;
      expect(new Headers(request.headers).get('x-od-workspace-member-id')).toBe(target.workspaceMemberId);
      expect(JSON.parse(String(request.body))).toEqual({ workspaceId: target.workspaceId, itemIds: ['research'] });
      const autoSendMarker = window.sessionStorage.getItem(`od:auto-send-first:${created.id}`);
      if (referenceOk) {
        expect(autoSendMarker).toBe('1');
        expect(JSON.parse(window.sessionStorage.getItem(`od:auto-send-attachments:${created.id}`)!)).toEqual([
          { name: 'Research.md', path: 'Research.md', kind: 'file', size: 7 },
        ]);
      } else {
        expect(autoSendMarker).toBeNull();
        expect(await screen.findByText(/Research\.md/)).toBeInTheDocument();
      }
    }
  });

  it('activates the selected team workspace for new-task creation', async () => {
    const personal = {
      ...workspaceContext('ws-personal', 'wm-personal'),
      workspaceType: 'personal' as const,
      isDefaultTeam: true,
    };
    const target = workspaceContext('ws-target', 'wm-target');
    const directory = workspaceDirectoryFixture([personal, target]);
    directory.items![0] = {
      ...directory.items![0]!,
      isDefaultTeam: true,
    };
    let activeContext: WorkspaceCollabContext = personal;
    const activeRequests: Array<Record<string, unknown>> = [];

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      if (pathname === '/api/workspace/active' && init?.method === 'PUT') {
        activeRequests.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        activeContext = target;
        return Response.json({ context: target });
      }
      if (pathname.endsWith('/auth/valid')) {
        return Response.json({ ok: true, username: 'test-user', userInfo: {} });
      }
      if (pathname.endsWith('/workspace/directory')) {
        return Response.json({
          ...directory,
          activeWorkspaceId: personal.workspaceId,
        });
      }
      if (pathname.endsWith('/workspace/context')) {
        return Response.json({ context: activeContext });
      }
      return Response.json({});
    }));
    mockedCreateProject.mockImplementation(async (input) => ({
      project: {
        ...freshProject,
        workspaceId: input.workspaceContext?.workspaceId,
      },
      conversationId: 'conv-new',
    }));

    window.localStorage.setItem(
      'od:home-folder-context',
      JSON.stringify({ workspaceId: target.workspaceId }),
    );
    const path = '/new-task/' + encodeURIComponent('/personal-all');
    window.history.replaceState(null, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));

    render(<App />);

    await waitFor(() => expect(activeRequests).toContainEqual({
      workspaceId: target.workspaceId,
      workspaceMemberId: target.workspaceMemberId,
    }));
    await waitFor(() => expect(mockedListProjects).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceContext: expect.objectContaining({
          workspaceId: target.workspaceId,
          workspaceMemberId: target.workspaceMemberId,
        }),
      }),
    ));

    fireEvent.click(await screen.findByRole('button', { name: 'Create project' }));

    await waitFor(() => expect(mockedCreateProject).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceContext: expect.objectContaining({
          workspaceId: target.workspaceId,
          workspaceMemberId: target.workspaceMemberId,
        }),
      }),
    ));
  });

  it('keeps the new task in the Team space when the team move fails before sending', async () => {
    const source = {
      ...workspaceContext('ws-source', 'wm-source'),
      workspaceType: 'personal' as const,
    };
    const target = workspaceContext('ws-target', 'wm-target');
    let createdId = '';
    const requestPaths: string[] = [];
    const referenceRequests: RequestInit[] = [];

    mockedCreateProject.mockImplementation(async (input) => {
      createdId = input.id ?? 'project-new';
      return {
        project: {
          ...freshProject,
          id: createdId,
          workspaceId: source.workspaceId,
        },
        conversationId: 'conv-new',
      };
    });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      requestPaths.push(pathname);
      if (pathname.endsWith('/move')) {
        return Response.json({
          error: {
            code: 'UPSTREAM_UNAVAILABLE',
            message: 'move denied',
            details: {
              movedProject: { id: createdId },
            },
          },
        }, { status: 503 });
      }
      if (pathname.endsWith('/library-references')) {
        referenceRequests.push(init!);
        return Response.json({ references: [], results: [] });
      }
      if (pathname.endsWith('/auth/valid')) {
        return Response.json({ ok: true, username: 'test-user', userInfo: {} });
      }
      if (pathname.endsWith('/workspace/directory')) {
        return Response.json({
          ...workspaceDirectoryFixture([source, target]),
          activeWorkspaceId: source.workspaceId,
        });
      }
      if (pathname.endsWith('/workspace/context')) {
        return Response.json({ context: source });
      }
      return Response.json({});
    }));

    render(<App />);
    await waitFor(() => expect(mockedListProjects).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceContext: expect.objectContaining({
          workspaceId: source.workspaceId,
        }),
      }),
    ));

    fireEvent.click(screen.getByRole('button', { name: 'Create prompted team project' }));

    // The daemon rolled the binding back to personal, but the task stays in
    // the Team space with its first prompt intact: no local delete, and the
    // project view opens so the user can retry the sync manually.
    await screen.findByTestId('project-view');
    expect(mockedDeleteProject).not.toHaveBeenCalled();
    expect(screen.queryByText(/Couldn't move the new task into the selected project/)).toBeNull();
    expect(screen.getByTestId('project-workspace-id').textContent).toBe(target.workspaceId);
    expect(screen.getByTestId('project-route-workspace-context').textContent).toBe('ws-target:wm-target');
    expect(workspaceTabsHarness.projectIds.has(createdId)).toBe(true);
    expect(mockedUploadProjectFiles).toHaveBeenCalledWith(
      createdId, expect.any(Array), undefined,
      expect.objectContaining({ workspaceId: target.workspaceId, workspaceMemberId: target.workspaceMemberId }),
    );
    expect(referenceRequests).toHaveLength(1);
    expect(new Headers(referenceRequests[0]!.headers).get('x-od-workspace-id')).toBe(target.workspaceId);
    expect(window.sessionStorage.getItem(`od:auto-send-first:${createdId}`)).toBe('1');
    expect(window.sessionStorage.getItem(`od:auto-send-prompt:${createdId}`)).toBe('Build a team page');
  });

  it.each(['team', 'personal'] as const)(
    'only reports a completed team folder copy when the returned visibility is team (%s)',
    async (visibility) => {
      const source = workspaceContext('ws-source', 'wm-source');
      const duplicate = {
        ...freshProject,
        id: 'project-duplicate',
        name: 'Folder copy',
        workspaceId: source.workspaceId,
        workspaceVisibility: visibility,
      };
      mockedDuplicateProject.mockResolvedValueOnce({
        project: duplicate,
        conversationId: 'conv-duplicate',
        copiedFiles: [],
      });
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
        const pathname = new URL(String(input), 'http://d.local').pathname;
        if (pathname.endsWith('/workspace/directory')) return Response.json(workspaceDirectoryFixture([source]));
        if (pathname.endsWith('/workspace/context')) return Response.json({ context: source });
        return Response.json({});
      }));
      render(<App />);
      await screen.findByTestId('entry-home-surface');
      const copy = captureFolderCopy.mock.lastCall![0]!;
      const outcome = vi.fn();
      await act(async () => {
        await Promise.resolve(copy('source-project', {
          sourceWorkspaceId: source.workspaceId,
          targetWorkspaceId: source.workspaceId,
          targetFolderId: 'team-folder',
        })).then(() => outcome('success'), (error) => outcome(error));
      });
      expect(mockedDuplicateProject).toHaveBeenCalledWith(
        'source-project',
        { visibility: 'team', targetFolderId: 'team-folder' },
        expect.objectContaining({ workspaceId: source.workspaceId }),
      );
      expect(outcome).toHaveBeenCalledWith(visibility === 'team'
        ? 'success'
        : expect.objectContaining({ code: 'UPSTREAM_UNAVAILABLE' }));
      expect(mockedDeleteProject).not.toHaveBeenCalled();
      expect(screen.getByTestId('entry-project-workspace-project-duplicate').textContent).toBe(
        `${source.workspaceId}:${visibility}`,
      );
    },
  );

  it('keeps a duplicate when its target-workspace move is retryable', async () => {
    const source = workspaceContext('ws-source', 'wm-source');
    const sourceProject = {
      ...existingProject,
      id: 'project-source',
      name: 'Source project',
      workspaceId: source.workspaceId,
    };
    const duplicate = {
      ...freshProject,
      id: 'project-duplicate',
      name: 'Scoped duplicate',
      workspaceId: source.workspaceId,
    };
    mockedListProjects.mockResolvedValue([sourceProject]);
    mockedDuplicateProject.mockResolvedValueOnce({
      project: duplicate,
      conversationId: 'conv-duplicate',
      copiedFiles: [],
    });
    const moveRequests: RequestInit[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      if (pathname.endsWith('/move')) {
        moveRequests.push(init!);
        return Response.json({
          error: {
            code: 'UPSTREAM_UNAVAILABLE',
            message: 'team synchronization is temporarily unavailable',
          },
        }, { status: 503 });
      }
      if (pathname.endsWith('/auth/valid')) {
        return Response.json({ ok: true, username: 'test-user', userInfo: {} });
      }
      if (pathname.endsWith('/workspace/directory')) {
        return Response.json({
          ...workspaceDirectoryFixture([source]),
          activeWorkspaceId: source.workspaceId,
        });
      }
      if (pathname.endsWith('/workspace/context')) {
        return Response.json({ context: source });
      }
      return Response.json({});
    }));

    render(<App />);
    await waitFor(() => expect(mockedListProjects).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceContext: expect.objectContaining({ workspaceId: source.workspaceId }),
      }),
    ));

    fireEvent.click(await screen.findByRole('button', { name: 'Duplicate first project to team' }));

    await waitFor(() => expect(moveRequests).toHaveLength(1));
    expect(new Headers(moveRequests[0]!.headers).get('x-od-workspace-id')).toBe(source.workspaceId);
    expect(JSON.parse(String(moveRequests[0]!.body))).toEqual({
      visibility: 'team',
      targetWorkspaceId: 'ws-target',
      targetFolderId: 'team-folder',
    });
    expect(mockedDeleteProject).not.toHaveBeenCalled();
    expect(screen.getByTestId('entry-project-workspace-project-duplicate').textContent).toBe(
      `${source.workspaceId}:personal`,
    );
    await waitFor(() => expect(screen.getByTestId('entry-project-project-duplicate')).toBeTruthy());
    expect(screen.getByTestId('entry-project-project-source')).toBeTruthy();
  });

  it('deletes a duplicate when its target-workspace move fails deterministically', async () => {
    const source = workspaceContext('ws-source', 'wm-source');
    const sourceProject = {
      ...existingProject,
      id: 'project-source',
      name: 'Source project',
      workspaceId: source.workspaceId,
    };
    const duplicate = {
      ...freshProject,
      id: 'project-duplicate',
      name: 'Scoped duplicate',
      workspaceId: source.workspaceId,
    };
    mockedListProjects.mockResolvedValue([sourceProject]);
    mockedDuplicateProject.mockResolvedValueOnce({
      project: duplicate,
      conversationId: 'conv-duplicate',
      copiedFiles: [],
    });
    const moveRequests: RequestInit[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      if (pathname.endsWith('/move')) {
        moveRequests.push(init!);
        return Response.json({
          error: {
            code: 'TEAM_PROJECT_OWNER_CONFLICT',
            message: 'another member already owns the team binding',
          },
        }, { status: 409 });
      }
      if (pathname.endsWith('/auth/valid')) {
        return Response.json({ ok: true, username: 'test-user', userInfo: {} });
      }
      if (pathname.endsWith('/workspace/directory')) {
        return Response.json({
          ...workspaceDirectoryFixture([source]),
          activeWorkspaceId: source.workspaceId,
        });
      }
      if (pathname.endsWith('/workspace/context')) {
        return Response.json({ context: source });
      }
      return Response.json({});
    }));

    render(<App />);
    await waitFor(() => expect(mockedListProjects).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceContext: expect.objectContaining({ workspaceId: source.workspaceId }),
      }),
    ));

    fireEvent.click(await screen.findByRole('button', { name: 'Duplicate first project to team' }));

    await waitFor(() => expect(moveRequests).toHaveLength(1));
    await waitFor(() => expect(mockedDeleteProject).toHaveBeenCalledWith(
      duplicate.id,
      expect.objectContaining({ workspaceId: source.workspaceId }),
    ));
  });

  it('activates the task draft surface without creating a persisted task', async () => {
    const path = '/new-task/' + encodeURIComponent('/personal-all');
    window.history.replaceState(null, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('entry-home-surface').closest('main')?.hidden).toBe(false));
    expect(window.location.pathname).toBe(path);
    expect(mockedCreateProject).not.toHaveBeenCalled();
    expect(screen.queryByTestId('project-view')).toBeNull();
  });

  it('refreshes Skills and Plugins while ignoring retired design-system events', async () => {
    const context = workspaceContext('ws-resources', 'wm-resources');
    stubWorkspaceContext(context.workspaceId, context.workspaceMemberId);
    mockedListProjects.mockResolvedValue([]);
    const pluginChanged = vi.fn();
    window.addEventListener('open-design:plugins-changed', pluginChanged);

    render(<App />);
    await waitFor(() => {
      expect(mockedFetchSkills).toHaveBeenCalled();
      expect(mockedFetchDesignSystems).not.toHaveBeenCalled();
    });
    mockedFetchSkills.mockClear();
    mockedFetchDesignTemplates.mockClear();
    mockedFetchDesignSystems.mockClear();
    mockedInvalidatePluginCatalogCache.mockClear();

    const currentHandlers = () => [...workspaceInvalidationHarness.handlers]
      .reverse()
      .find((handlers) => handlers['team-resources-changed'])!;

    act(() => currentHandlers()['team-resources-changed']?.({
      type: 'team-resources-changed',
      resourceKind: 'skill',
      resourceId: 'skill-1',
    }));
    await waitFor(() => expect(mockedFetchSkills).toHaveBeenCalledTimes(1));
    expect(mockedFetchDesignTemplates).toHaveBeenCalledTimes(1);
    expect(mockedFetchDesignSystems).not.toHaveBeenCalled();
    expect(mockedInvalidatePluginCatalogCache).not.toHaveBeenCalled();

    act(() => currentHandlers()['team-resources-changed']?.({
      type: 'team-resources-changed',
      resourceKind: 'design_system',
      resourceId: 'system-1',
    }));
    expect(mockedFetchDesignSystems).not.toHaveBeenCalled();

    expect(mockedFetchSkills).toHaveBeenCalledTimes(1);

    act(() => currentHandlers()['team-resources-changed']?.({
      type: 'team-resources-changed',
      resourceKind: 'plugin',
      resourceId: 'plugin-1',
    }));
    expect(mockedInvalidatePluginCatalogCache).toHaveBeenCalledWith({
      workspaceContext: expect.objectContaining({
        workspaceId: context.workspaceId,
        workspaceMemberId: context.workspaceMemberId,
      }),
      accountGeneration: currentWorkspaceAccountGeneration(),
    });
    expect(pluginChanged).toHaveBeenCalledTimes(1);

    // The shell closes missed-event gaps for its two global registries. It must
    // not broadcast a fake plugin mutation or evict project previews.
    const onActive = workspaceInvalidationHarness.onActive.at(-1);
    expect(onActive).toBeTypeOf('function');
    mockedFetchSkills.mockClear();
    mockedFetchDesignSystems.mockClear();
    mockedInvalidatePluginCatalogCache.mockClear();
    pluginChanged.mockClear();
    iframePoolHarness.evictMatching.mockClear();
    act(() => onActive?.());
    await waitFor(() => {
      expect(mockedFetchSkills).toHaveBeenCalledTimes(1);
      expect(mockedFetchDesignSystems).not.toHaveBeenCalled();
    });
    expect(mockedInvalidatePluginCatalogCache).not.toHaveBeenCalled();
    expect(pluginChanged).not.toHaveBeenCalled();
    expect(iframePoolHarness.evictMatching).not.toHaveBeenCalled();
    window.removeEventListener('open-design:plugins-changed', pluginChanged);
  });

  it('supersedes the Team fallback snapshot when SSE opens, then refreshes once on later focus', async () => {
    const context = workspaceContext('ws-initial-catch-up', 'wm-initial-catch-up');
    stubWorkspaceContext(context.workspaceId, context.workspaceMemberId);
    mockedListProjects.mockResolvedValue([]);
    const skillsFirst = deferred<Awaited<ReturnType<typeof fetchSkills>>>();
    const systemsFirst = deferred<Awaited<ReturnType<typeof fetchDesignSystems>>>();
    mockedFetchSkills.mockImplementation((issued) => issued?.workspaceId === context.workspaceId
      ? skillsFirst.promise : Promise.resolve([]));
    const scopedSkillReads = () => mockedFetchSkills.mock.calls.filter(
      ([issued]) => issued?.workspaceId === context.workspaceId,
    );
    mockedFetchDesignSystems.mockImplementation((issuedContext) => {
      if (issuedContext?.workspaceId === context.workspaceId) return systemsFirst.promise;
      return Promise.resolve([]);
    });

    render(<App />);
    await waitFor(() => {
      expect(scopedSkillReads().length).toBeGreaterThan(0);
      expect(mockedFetchDesignSystems).not.toHaveBeenCalled();
    });

    const skillsAtBoot = scopedSkillReads().length;
    const systemsAtBoot = mockedFetchDesignSystems.mock.calls.filter(
      ([issued]) => issued?.workspaceId === context.workspaceId,
    ).length;
    const onActive = workspaceInvalidationHarness.onActive.at(-1);
    act(() => onActive?.());
    await waitFor(() => expect(scopedSkillReads()).toHaveLength(skillsAtBoot + 1));
    expect(mockedFetchDesignSystems.mock.calls.filter(
      ([issued]) => issued?.workspaceId === context.workspaceId,
    )).toHaveLength(0);

    skillsFirst.resolve([]);
    systemsFirst.resolve([]);
    await act(async () => Promise.all([skillsFirst.promise, systemsFirst.promise]));
    mockedFetchSkills.mockResolvedValue([]);
    mockedFetchDesignSystems.mockResolvedValue([]);
    act(() => onActive?.());
    await waitFor(() => expect(scopedSkillReads()).toHaveLength(skillsAtBoot + 2));
    expect(mockedFetchDesignSystems.mock.calls.filter(
      ([issued]) => issued?.workspaceId === context.workspaceId,
    )).toHaveLength(0);
  });

  it('auto-picks the first available agent in registry order after streamed probes settle', async () => {
    const codexAgent: AgentInfo = {
      id: 'codex',
      name: 'Codex CLI',
      bin: 'codex',
      available: true,
      version: '0.80.0',
      models: [{ id: 'default', label: 'Default' }],
    };
    const claudeAgent: AgentInfo = {
      id: 'claude',
      name: 'Claude Code',
      bin: 'claude',
      available: true,
      version: '1.0.0',
      models: [{ id: 'default', label: 'Default' }],
    };
    mockedLoadConfig.mockReturnValue({ ...baseConfig, agentId: null });
    mockedListProjects.mockResolvedValue([]);
    mockedFetchAgentsStream.mockImplementation(async ({ onAgent }) => {
      onAgent(codexAgent);
      onAgent(claudeAgent);
      return [codexAgent, claudeAgent];
    });

    render(<App />);

    await waitFor(() => expect(screen.getByTestId('entry-default-agent')).toHaveTextContent('claude'));
    expect(mockedSaveConfig).not.toHaveBeenCalledWith(
      expect.objectContaining({ agentId: expect.any(String) }),
    );
    expect(mockedSyncConfigToDaemon).not.toHaveBeenCalledWith(
      expect.objectContaining({ agentId: expect.any(String) }),
    );
  });

  it('ignores stale streamed writes from an older bootstrap after a newer rescan', async () => {
    const staleCodexAgent: AgentInfo = {
      id: 'codex',
      name: 'Stale Codex CLI',
      bin: 'codex',
      available: false,
      version: null,
      models: [],
    };
    const refreshedCodexAgent: AgentInfo = {
      id: 'codex',
      name: 'Fresh Codex CLI',
      bin: 'codex',
      available: true,
      version: '0.80.0',
      models: [{ id: 'default', label: 'Default' }],
    };
    const staleBootstrap = deferred<AgentInfo[]>();
    let emitStaleAgent: ((agent: AgentInfo) => void) | null = null;
    mockedFetchAgentsStream
      .mockImplementationOnce(({ onAgent }) => {
        emitStaleAgent = onAgent;
        return staleBootstrap.promise;
      })
      .mockImplementationOnce(async ({ onAgent }) => {
        onAgent(refreshedCodexAgent);
        return [refreshedCodexAgent];
      });
    mockedListProjects.mockResolvedValue([]);

    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Refresh agents' }));

    await waitFor(() => {
      expect(screen.getByTestId('entry-agent-codex').textContent).toBe(
        'Fresh Codex CLI',
      );
    });

    await act(async () => {
      emitStaleAgent?.(staleCodexAgent);
      staleBootstrap.resolve([staleCodexAgent]);
      await staleBootstrap.promise;
    });

    expect(screen.getByTestId('entry-agent-codex').textContent).toBe(
      'Fresh Codex CLI',
    );
  });

  it('does not auto-pick from a partial rescan when an older bootstrap settles', async () => {
    const codexAgent: AgentInfo = {
      id: 'codex',
      name: 'Codex CLI',
      bin: 'codex',
      available: true,
      version: '0.80.0',
      models: [{ id: 'default', label: 'Default' }],
    };
    const claudeAgent: AgentInfo = {
      id: 'claude',
      name: 'Claude Code',
      bin: 'claude',
      available: true,
      version: '1.0.0',
      models: [{ id: 'default', label: 'Default' }],
    };
    const staleBootstrap = deferred<AgentInfo[]>();
    const rescan = deferred<AgentInfo[]>();
    mockedLoadConfig.mockReturnValue({ ...baseConfig, agentId: null });
    mockedListProjects.mockResolvedValue([]);
    mockedFetchAgentsStream
      .mockReturnValueOnce(staleBootstrap.promise)
      .mockImplementationOnce(({ onAgent }) => {
        onAgent(codexAgent);
        return rescan.promise;
      });

    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Refresh agents' }));

    await waitFor(() => {
      expect(screen.getByTestId('entry-agent-codex').textContent).toBe(
        'Codex CLI',
      );
    });
    expect(screen.getByTestId('entry-default-agent')).toHaveTextContent('none');

    await act(async () => {
      staleBootstrap.resolve([]);
      await staleBootstrap.promise;
    });
    expect(screen.getByTestId('entry-default-agent')).toHaveTextContent('none');
    await act(async () => {
      rescan.resolve([codexAgent, claudeAgent]);
      await rescan.promise;
    });

    expect(screen.getByTestId('entry-default-agent')).toHaveTextContent('claude');
  });

  it('keeps auto-pick gated while rescanning from an empty agent state', async () => {
    const codexAgent: AgentInfo = {
      id: 'codex',
      name: 'Codex CLI',
      bin: 'codex',
      available: true,
      version: '0.80.0',
      models: [{ id: 'default', label: 'Default' }],
    };
    const claudeAgent: AgentInfo = {
      id: 'claude',
      name: 'Claude Code',
      bin: 'claude',
      available: true,
      version: '1.0.0',
      models: [{ id: 'default', label: 'Default' }],
    };
    const initialProbe = deferred<AgentInfo[]>();
    const rescan = deferred<AgentInfo[]>();
    mockedLoadConfig.mockReturnValue({ ...baseConfig, agentId: null });
    mockedListProjects.mockResolvedValue([]);
    mockedFetchAgentsStream
      .mockReturnValueOnce(initialProbe.promise)
      .mockImplementationOnce(({ onAgent }) => {
        onAgent(codexAgent);
        return rescan.promise;
      });

    render(<App />);

    await waitFor(() => {
      expect(mockedFetchAgentsStream).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      initialProbe.resolve([]);
      await initialProbe.promise;
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Refresh agents' }));

    await waitFor(() => {
      expect(screen.getByTestId('entry-agent-codex').textContent).toBe(
        'Codex CLI',
      );
    });
    expect(screen.getByTestId('entry-default-agent')).toHaveTextContent('none');

    await act(async () => {
      rescan.resolve([codexAgent, claudeAgent]);
      await rescan.promise;
    });

    expect(screen.getByTestId('entry-default-agent')).toHaveTextContent('claude');
  });

  it('keeps a newly created project open when the initial project list resolves stale', async () => {
    const bootstrapProjects = deferred<Project[]>();
    mockedListProjects
      .mockReturnValueOnce(bootstrapProjects.promise)
      .mockResolvedValue([]);

    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Create project' }));

    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe('Fresh project');
    });
    expect(window.location.pathname).toBe('/projects/project-new');
    expect(screen.getByTestId('project-initial-design-files-collapsed').textContent).toBe('true');

    await act(async () => {
      bootstrapProjects.resolve([]);
      await bootstrapProjects.promise;
    });

    expect(screen.getByTestId('project-title').textContent).toBe('Fresh project');
    expect(window.location.pathname).toBe('/projects/project-new');
    mockedListProjects.mockResolvedValue([freshProject]);
    fireEvent.click(screen.getByRole('button', { name: 'Back to tasks' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open Fresh project' }));
    await screen.findByTestId('project-view');
    expect(screen.getByTestId('project-initial-design-files-collapsed').textContent).toBe('false');
  });

  it('remembers a project draft model and protects a newer Home choice from a late save', async () => {
    const selection = (model: string): ConversationExecutionSelection => ({ kind: 'cli', agentId: 'codex', model });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create project' }));
    await screen.findByTestId('project-view');
    const chooseProjectModel = captureProjectModelChange.mock.lastCall?.[0];
    expect(chooseProjectModel).toBeTypeOf('function');

    const pending = deferred<boolean>();
    act(() => chooseProjectModel!(selection('project-model'), pending.promise));
    expect(mockedSaveConfig.mock.lastCall?.[0].executionSelection).toBeUndefined();
    await act(async () => { pending.resolve(true); await pending.promise; });
    expect(mockedSaveConfig.mock.lastCall?.[0].executionSelection).toEqual(selection('project-model'));

    const slow = deferred<boolean>();
    act(() => chooseProjectModel!(selection('slow-model'), slow.promise));
    fireEvent.click(screen.getByRole('button', { name: 'Back to tasks' }));
    await screen.findByRole('button', { name: 'Create project' });
    act(() => captureHomeModelChange.mock.lastCall?.[0]?.(selection('home-model')));
    await act(async () => { slow.resolve(true); await slow.promise; });
    expect(mockedSaveConfig.mock.lastCall?.[0].executionSelection).toEqual(selection('home-model'));
  });

  it('stores the Home auto-send prompt outside the project projection before a refresh can drop it', async () => {
    mockedListProjects.mockResolvedValue([]);
    mockedCreateProject.mockResolvedValue({
      project: { ...freshProject, name: 'Prompted project' },
      conversationId: 'conv-new',
    });

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create prompted project' }));

    await screen.findByTestId('project-view');
    expect(window.sessionStorage.getItem('od:auto-send-first:project-new')).toBe('1');
    expect(window.sessionStorage.getItem('od:auto-send-prompt:project-new')).toBe(
      'Build the retained artifact prompt',
    );
  });

  it('enters the project preparing surface before Home project creation settles', async () => {
    mockedListProjects.mockResolvedValue([]);
    const creation = deferred<{
      project: Project;
      conversationId: string;
    }>();
    let requestedProjectId: string | undefined;
    mockedCreateProject.mockImplementation((input) => {
      requestedProjectId = (input as typeof input & { id?: string }).id;
      return creation.promise;
    });

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create prompted project' }));

    await screen.findByTestId('project-creation-pending-view');
    expect(requestedProjectId).toBeTruthy();
    expect(window.location.pathname).toBe(`/projects/${requestedProjectId}`);
    expect(screen.getByText('Build the retained artifact prompt')).toBeTruthy();
    expect(screen.getByText('Preparing...')).toBeTruthy();
    expect(screen.getByTestId('project-creation-pending-view').querySelector('.workspace')).toBeNull();
    expect(screen.getByTestId('entry-home-surface').closest('[hidden]')).not.toBeNull();
    expect(screen.queryByTestId('project-view')).toBeNull();

    creation.resolve({
      project: {
        ...freshProject,
        id: requestedProjectId!,
        name: 'Prompted project',
        pendingPrompt: 'Build the retained artifact prompt',
      },
      conversationId: 'conv-new',
    });

    await screen.findByTestId('project-view');
    expect(screen.getByTestId('project-initial-design-files-collapsed').textContent).toBe('true');
    expect(window.location.pathname).toBe(`/projects/${requestedProjectId}`);
  });

  it('rolls a failed optimistic Home creation back to the preserved Home surface', async () => {
    mockedListProjects.mockResolvedValue([]);
    const creation = deferred<{
      project: Project;
      conversationId: string;
    }>();
    let requestedProjectId: string | undefined;
    mockedCreateProject.mockImplementation((input) => {
      requestedProjectId = (input as typeof input & { id?: string }).id;
      return creation.promise;
    });

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create prompted project' }));
    await screen.findByTestId('project-creation-pending-view');
    expect(workspaceTabsHarness.projectIds.has(requestedProjectId!)).toBe(true);

    creation.reject(new Error('Could not create project'));

    await screen.findByTestId('entry-home-surface');
    expect(window.location.pathname).toBe('/home');
    expect(screen.queryByTestId('project-creation-pending-view')).toBeNull();
    expect(screen.queryByTestId(`entry-project-${requestedProjectId}`)).toBeNull();
    expect(workspaceTabsHarness.projectIds.has(requestedProjectId!)).toBe(false);
    expect(screen.getByRole('alert').textContent).toContain('Could not create project');
  });

  it('releases a persisted project when attachment setup fails after creation', async () => {
    mockedListProjects.mockResolvedValue([]);
    mockedUploadProjectFiles.mockRejectedValue(new Error('Attachment upload failed'));
    const creation = deferred<{
      project: Project;
      conversationId: string;
    }>();
    let requestedProjectId: string | undefined;
    mockedCreateProject.mockImplementation((input) => {
      requestedProjectId = (input as typeof input & { id?: string }).id;
      return creation.promise;
    });

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create prompted project' }));
    await screen.findByTestId('project-creation-pending-view');

    creation.resolve({
      project: {
        ...freshProject,
        id: requestedProjectId!,
        name: 'Persisted prompted project',
        pendingPrompt: 'Build the retained artifact prompt',
      },
      conversationId: 'conv-new',
    });

    await screen.findByTestId('project-view');
    expect(screen.getByTestId('project-title').textContent).toBe('Persisted prompted project');
    expect(window.location.pathname).toBe(`/projects/${requestedProjectId}`);
    expect(screen.queryByTestId('project-creation-pending-view')).toBeNull();
    expect(workspaceTabsHarness.projectIds.has(requestedProjectId!)).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('Attachment upload failed');
  });

  it('stores the plugin-share prompt before its prepared project projection can refresh', async () => {
    mockedListProjects.mockResolvedValue([]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create plugin share project' }));

    await waitFor(() => expect(mockedCreatePluginShareProject).toHaveBeenCalled());
    await screen.findByTestId('project-view');
    expect(window.sessionStorage.getItem('od:auto-send-first:project-plugin-share')).toBe('1');
    expect(window.sessionStorage.getItem('od:auto-send-prompt:project-plugin-share')).toBe(
      'Publish the retained plugin share prompt',
    );
  });

  it.each([
    ['Local CLI', { ...baseConfig, mode: 'daemon' as const, agentId: 'codex' }],
    ['BYOK', { ...baseConfig, mode: 'api' as const, agentId: 'amr' }],
  ])(
    'lets %s create an unscoped project without waiting for AMR identity discovery',
    async (_label, executionConfig) => {
      mockedLoadConfig.mockReturnValue(executionConfig);
      mockedListProjects.mockResolvedValue([]);
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const pathname = new URL(String(input), 'http://d.local').pathname;
          if (pathname.endsWith('/integrations/vela/status')) {
            return new Promise<Response>(() => {});
          }
          if (pathname.endsWith('/workspace/directory')) {
            return new Promise<Response>(() => {});
          }
          return new Response('{}', {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }),
      );

      render(<App />);
      await screen.findByText('null', { selector: '[data-testid="amr-login-status"]' });
      fireEvent.click(await screen.findByRole('button', { name: 'Create project' }));

      await waitFor(() => {
        expect(mockedCreateProject).toHaveBeenCalledWith(
          expect.objectContaining({ workspaceContext: null }),
        );
      });
      expect(screen.getByTestId('project-title').textContent).toBe('Fresh project');
    },
  );

  it('does not wait for directory identity while the richer Workspace context is still loading', async () => {
    const context = workspaceContext('ws-cold-create', 'wm-cold-create');
    const richContextRead = deferred<Response>();
    mockedLoadConfig.mockReturnValue({
      ...baseConfig,
      mode: 'daemon',
      agentId: 'amr',
    });
    mockedListProjects.mockResolvedValue([]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const pathname = new URL(String(input), 'http://d.local').pathname;
        if (pathname.endsWith('/integrations/vela/status')) {
          return new Response(JSON.stringify({
            loggedIn: true,
            profile: 'default',
            user: { id: 'account-team-member' },
            configPath: '/test/vela.json',
          }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (pathname.endsWith('/workspace/directory')) {
          return new Response(
            JSON.stringify(workspaceDirectoryFixture([context])),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (pathname.endsWith('/workspace/context')) return richContextRead.promise;
        return new Response('{}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    render(<App />);
    await screen.findByText('true', { selector: '[data-testid="amr-login-status"]' });
    fireEvent.click(await screen.findByRole('button', { name: 'Create project' }));

    await waitFor(() => {
      expect(mockedCreateProject).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceContext: null,
        }),
      );
    });
  });

  it.each([
    ['Local CLI', 'loading', { ...baseConfig, mode: 'daemon' as const, agentId: 'codex' }],
    ['BYOK', 'unavailable', { ...baseConfig, mode: 'api' as const, agentId: 'amr' }],
  ])(
    'lets %s create locally for a signed-in account while Team workspace discovery is %s',
    async (_label, discoveryState, executionConfig) => {
      mockedLoadConfig.mockReturnValue(executionConfig);
      mockedListProjects.mockResolvedValue([]);
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const pathname = new URL(String(input), 'http://d.local').pathname;
          if (pathname.endsWith('/integrations/vela/status')) {
            return new Response(JSON.stringify({
              loggedIn: true,
              profile: 'default',
              user: { id: 'account-team-member' },
              configPath: '/test/vela.json',
            }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (pathname.endsWith('/workspace/directory')) {
            if (discoveryState === 'loading') return new Promise<Response>(() => {});
            return new Response('{}', { status: 503 });
          }
          return new Response('{}', {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }),
      );

      render(<App />);
      await screen.findByText('true', { selector: '[data-testid="amr-login-status"]' });
      fireEvent.click(await screen.findByRole('button', { name: 'Create project' }));

      await waitFor(() => {
        expect(mockedCreateProject).toHaveBeenCalledWith(
          expect.objectContaining({ workspaceContext: null }),
        );
      });
      expect(screen.getByTestId('project-title').textContent).toBe('Fresh project');
    },
  );

  it('allows an unbound local AMR project while workspace discovery is loading', async () => {
    mockedLoadConfig.mockReturnValue({
      ...baseConfig,
      mode: 'daemon',
      agentId: 'amr',
    });
    mockedListProjects.mockResolvedValue([]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const pathname = new URL(String(input), 'http://d.local').pathname;
        if (pathname.endsWith('/integrations/vela/status')) {
          return new Response(JSON.stringify({
            loggedIn: false,
            profile: 'default',
            user: null,
            configPath: '/test/vela.json',
          }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (pathname.endsWith('/workspace/directory')) {
          return new Promise<Response>(() => {});
        }
        return new Response('{}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    render(<App />);
    await screen.findByText('false', { selector: '[data-testid="amr-login-status"]' });
    fireEvent.click(await screen.findByRole('button', { name: 'Create project' }));

    await waitFor(() => {
      expect(mockedCreateProject).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceContext: null }),
      );
    });
  });

  it('does not expose "create with this design system" as a generation entry', async () => {
    mockedListProjects.mockResolvedValue([existingProject]);

    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Open Existing project' }));
    await screen.findByTestId('project-view');
    expect(screen.queryByRole('button', { name: 'Create design from design system' })).toBeNull();
    expect(mockedCreateProject).not.toHaveBeenCalled();
  });

  it('duplicates from the source project persisted Workspace instead of the ambient shell Workspace', async () => {
    const sourceProject = { ...existingProject, workspaceId: 'ws-source' };
    window.history.replaceState(null, '', `/projects/${sourceProject.id}`);
    mockedListProjects.mockResolvedValue([sourceProject]);
    const requestPaths: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const pathname = new URL(String(input), 'http://d.local').pathname;
        requestPaths.push(pathname);
        return {
          ok: true,
          json: async () =>
            pathname.endsWith('/workspace/directory')
              ? workspaceDirectoryFixture([
                  workspaceContext('ws-source', 'member-source'),
                  workspaceContext('ws-ambient', 'member-ambient'),
                ])
              : pathname.endsWith('/workspace/context')
                ? workspaceContextPayload('ws-ambient', 'member-ambient')
                : {},
        } as Response;
      }),
    );

    render(<App />);
    await screen.findByTestId('project-view');
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate project' }));

    await waitFor(() => {
      expect(mockedDuplicateProject).toHaveBeenCalledWith(
        sourceProject.id,
        {
          name: 'Scoped duplicate',
          visibility: 'team',
          targetFolderId: 'folder-1',
        },
        expect.objectContaining({
          workspaceId: 'ws-source',
          workspaceMemberId: 'member-source',
        }),
      );
    });
    expect(requestPaths.some((pathname) => pathname.endsWith('/move'))).toBe(false);
  });

  it('keeps a newly created project open when a post-create refresh resolves stale', async () => {
    const bootstrapProjects = deferred<Project[]>();
    const staleRefreshProjects = deferred<Project[]>();
    mockedListProjects
      .mockReturnValueOnce(bootstrapProjects.promise)
      .mockReturnValueOnce(staleRefreshProjects.promise)
      .mockResolvedValue([]);

    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Create project' }));

    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe('Fresh project');
    });
    expect(window.location.pathname).toBe('/projects/project-new');

    fireEvent.click(screen.getByRole('button', { name: 'Refresh projects' }));

    await act(async () => {
      staleRefreshProjects.resolve([]);
      await staleRefreshProjects.promise;
    });

    expect(screen.getByTestId('project-title').textContent).toBe('Fresh project');
    expect(window.location.pathname).toBe('/projects/project-new');

    await act(async () => {
      bootstrapProjects.resolve([]);
      await bootstrapProjects.promise;
    });

    expect(screen.getByTestId('project-title').textContent).toBe('Fresh project');
    expect(window.location.pathname).toBe('/projects/project-new');
  });

  it('ignores an older stale project list after a newer response confirms the local project', async () => {
    const bootstrapProjects = deferred<Project[]>();
    const refreshedProjects = deferred<Project[]>();
    mockedListProjects
      .mockReturnValueOnce(bootstrapProjects.promise)
      .mockReturnValueOnce(refreshedProjects.promise)
      .mockResolvedValue([]);

    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Create project' }));

    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe('Fresh project');
    });
    expect(window.location.pathname).toBe('/projects/project-new');

    fireEvent.click(screen.getByRole('button', { name: 'Refresh projects' }));

    await act(async () => {
      refreshedProjects.resolve([freshProject]);
      await refreshedProjects.promise;
    });

    expect(screen.getByTestId('project-title').textContent).toBe('Fresh project');
    expect(window.location.pathname).toBe('/projects/project-new');

    await act(async () => {
      bootstrapProjects.resolve([]);
      await bootstrapProjects.promise;
    });

    expect(screen.getByTestId('project-title').textContent).toBe('Fresh project');
    expect(window.location.pathname).toBe('/projects/project-new');
  });

  it('does not revive nonlocal projects from an older list after a newer empty refresh', async () => {
    const bootstrapProjects = deferred<Project[]>();
    const createRefreshProjects = deferred<Project[]>();
    mockedListProjects
      .mockReturnValueOnce(bootstrapProjects.promise)
      .mockReturnValueOnce(createRefreshProjects.promise)
      .mockResolvedValue([]);

    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Create project' }));

    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe('Fresh project');
    });
    expect(window.location.pathname).toBe('/projects/project-new');

    fireEvent.click(screen.getByRole('button', { name: 'Refresh projects' }));
    expect(mockedListProjects).toHaveBeenCalledTimes(2);

    await act(async () => {
      createRefreshProjects.resolve([]);
      await createRefreshProjects.promise;
    });

    expect(screen.getByTestId('project-title').textContent).toBe('Fresh project');
    expect(window.location.pathname).toBe('/projects/project-new');

    await act(async () => {
      bootstrapProjects.resolve([existingProject]);
      await bootstrapProjects.promise;
    });

    expect(screen.getByTestId('project-title').textContent).toBe('Fresh project');
    expect(window.location.pathname).toBe('/projects/project-new');

    fireEvent.click(screen.getByRole('button', { name: 'Back to tasks' }));

    await waitFor(() => {
      expect(screen.getByTestId('entry-home-surface')).toBeTruthy();
      expect(screen.getByTestId('entry-project-project-new').textContent).toContain(
        'Fresh project',
      );
    });
    expect(window.location.pathname).toBe('/home');
    expect(screen.queryByTestId('entry-project-project-existing')).toBeNull();
  });

  it('removes a locally deleted project from workspace tabs and ignores a stale list', async () => {
    const initialProjects = deferred<Project[]>();
    const staleRefreshProjects = deferred<Project[]>();
    mockedListProjects
      .mockReturnValueOnce(initialProjects.promise)
      .mockReturnValueOnce(staleRefreshProjects.promise)
      .mockResolvedValue([]);

    render(<App />);

    await act(async () => {
      initialProjects.resolve([freshProject]);
      await initialProjects.promise;
    });

    expect(screen.getByTestId('entry-project-project-new').textContent).toContain(
      'Fresh project',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Open Fresh project' }));

    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe('Fresh project');
    });
    workspaceTabsHarness.projectIds.add('project-new');
    expect(workspaceTabsHarness.projectIds.has('project-new')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Refresh projects' }));
    expect(mockedListProjects).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'Back to tasks' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Fresh project' }));

    await waitFor(() => {
      expect(mockedDeleteProject).toHaveBeenCalledWith('project-new', null);
      expect(screen.queryByTestId('entry-project-project-new')).toBeNull();
      expect(workspaceTabsHarness.projectIds.has('project-new')).toBe(false);
    });

    await act(async () => {
      staleRefreshProjects.resolve([freshProject]);
      await staleRefreshProjects.promise;
    });

    expect(screen.queryByTestId('entry-project-project-new')).toBeNull();
  });

  it.each([
    { snapshot: 'empty', rows: () => [] },
    {
      snapshot: 'the created task with its catalog title',
      rows: (created: Project) => [{
        ...created,
        name: 'Task title from the project list',
        updatedAt: created.updatedAt + 1,
      }],
    },
    {
      snapshot: 'the created task alongside an unrelated task',
      rows: (created: Project) => [created, existingProject],
    },
  ])('keeps the Home task with a linked folder when the startup list returns $snapshot', async ({ rows }) => {
    const bootstrapProjects = deferred<Project[]>();
    mockedListProjects.mockReturnValueOnce(bootstrapProjects.promise).mockResolvedValue([]);
    const creation = deferred<Awaited<ReturnType<typeof createProject>>>();
    mockedCreateProject.mockReturnValueOnce(creation.promise);

    render(<App />);

    await waitFor(() => expect(mockedListProjects).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Create Home task with a linked folder' }));
    await screen.findByTestId('project-creation-pending-view');

    const request = mockedCreateProject.mock.lastCall?.[0];
    expect(request).toMatchObject({
      id: expect.any(String),
      pendingPrompt: 'Inspect the linked folder',
      conversationMode: 'design',
    });
    expect(request?.metadata).toEqual({
      kind: 'prototype',
      nameSource: 'prompt',
      linkedDirs: ['/Users/me/local-code'],
    });
    const created: Project = {
      ...freshProject,
      id: request!.id!,
      name: 'Task created with a linked folder',
      metadata: request?.metadata,
    };
    expect(window.location.pathname).toBe(`/projects/${created.id}`);

    await act(async () => {
      creation.resolve({ project: created, conversationId: 'conv-new' });
      await creation.promise;
    });
    await screen.findByTestId('project-view');

    // Let a newer list refresh settle before the original startup request returns.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Refresh projects' }));
    });
    expect(mockedListProjects).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('project-title')).toHaveTextContent(created.name);

    const startupRows = rows(created);
    await act(async () => {
      bootstrapProjects.resolve(startupRows);
      await bootstrapProjects.promise;
    });

    expect(window.location.pathname).toBe(`/projects/${created.id}`);
    const listedTask = startupRows.find((project) => project.id === created.id);
    expect(screen.getByTestId('project-title')).toHaveTextContent(listedTask?.name ?? created.name);
    expect(screen.getByTestId('project-linked-dirs')).toHaveTextContent('/Users/me/local-code');
    expect(screen.getAllByTestId(`entry-project-${created.id}`)).toHaveLength(1);
    expect(screen.queryByTestId(`entry-project-${existingProject.id}`)).toBeNull();
    expect(mockedCreateProject).toHaveBeenCalledOnce();
    expect(mockedReplaceProjectWorkingDir).not.toHaveBeenCalled();
  });

  it('switches to the picked working dir before uploading staged Home attachments', async () => {
    // Regression for the "picked working dir + staged attachment" case:
    // replaceProjectWorkingDir flips metadata.baseDir to the external folder,
    // so it must run BEFORE uploadProjectFiles — otherwise the staged files
    // land in the temporary managed .od/projects/<id> root and vanish once the
    // working dir flips. Asserting the call order locks the ordering in.
    mockedListProjects.mockResolvedValue([]);
    mockedReplaceProjectWorkingDir.mockResolvedValue(undefined as never);
    stubWorkspaceContext('ws-create', 'wm-create');
    const createContext = workspaceContextPayload('ws-create', 'wm-create').context;

    render(<App />);
    await waitFor(() => {
      expect(
        vi.mocked(fetch).mock.calls.some(([input]) =>
          String(input).includes('/api/workspace/context')),
      ).toBe(true);
    });

    fireEvent.click(
      await screen.findByRole('button', { name: 'Create project with working dir' }),
    );

    await waitFor(() => {
      expect(mockedReplaceProjectWorkingDir).toHaveBeenCalledTimes(1);
      expect(mockedUploadProjectFiles).toHaveBeenCalledTimes(1);
    });

    expect(mockedReplaceProjectWorkingDir).toHaveBeenCalledWith(
      'project-new',
      '/Users/me/external',
      'wd-token',
      createContext,
    );
    // Both target the same project id, and the working-dir handoff is ordered
    // strictly before the upload so the files land in the final tree.
    expect(mockedUploadProjectFiles.mock.calls[0]?.[0]).toBe('project-new');
    expect(mockedUploadProjectFiles.mock.calls[0]?.[3]).toEqual(createContext);
    const replaceOrder = mockedReplaceProjectWorkingDir.mock.invocationCallOrder[0]!;
    const uploadOrder = mockedUploadProjectFiles.mock.invocationCallOrder[0]!;
    expect(replaceOrder).toBeLessThan(uploadOrder);
  });

  it('persists Home context linked dirs into the project create metadata', async () => {
    mockedListProjects.mockResolvedValue([]);

    render(<App />);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Create project with context dirs' }),
    );

    await waitFor(() => {
      expect(mockedCreateProject).toHaveBeenCalled();
    });
    expect(mockedCreateProject.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        metadata: expect.objectContaining({
          linkedDirs: [
            '/Users/me/existing',
            '/Users/me/reference',
            '/Users/me/local-code',
          ],
        }),
      }),
    );
  });

  it('short-circuits the upload + auto-send when the working-dir handoff fails', async () => {
    // Regression for the swallowed-failure case: the desktop working-dir token
    // has a ~60s TTL, so a slow user (or any rejected POST) makes
    // replaceProjectWorkingDir throw AFTER the project already exists. The old
    // code only logged a warning and then uploaded the staged attachments into
    // the managed root while the user believed their chosen folder was applied.
    // The fix surfaces a create-time error toast AND aborts the rest of the
    // submit path so the first run cannot proceed on a tree the user did not
    // choose.
    mockedListProjects.mockResolvedValue([]);
    mockedReplaceProjectWorkingDir.mockRejectedValue(
      new Error('working-dir token expired'),
    );

    render(<App />);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Create project with working dir' }),
    );

    await waitFor(() => {
      expect(screen.getByText(/Couldn't apply the chosen folder/i)).toBeTruthy();
    });
    expect(mockedReplaceProjectWorkingDir).toHaveBeenCalledTimes(1);
    // The handoff failed, so the staged attachments must NOT be uploaded into
    // the managed `.od/projects/<id>` root the user did not pick.
    expect(mockedUploadProjectFiles).not.toHaveBeenCalled();
  });

  it('surfaces a toast instead of silently bouncing when opening a missing project', async () => {
    mockedListProjects.mockResolvedValue([]);
    mockedGetProject.mockResolvedValue(null);

    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Open missing project' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(
        'This task has been deleted or no longer exists.',
      );
    });
    expect(window.location.pathname).toBe('/');
    expect(screen.queryByTestId('project-view')).toBeNull();
  });

  it('opens a recently moved task through its persisted Workspace binding', async () => {
    localStorage.removeItem('od:recently-opened-projects');
    stubWorkspaceContext('ws-1', 'wm-1');
    const source = {
      ...workspaceContext('ws-1', 'wm-1'),
      workspaceType: 'personal' as const,
    };
    const target = workspaceContext('ws-target', 'wm-target');
    const moved: Project = {
      ...existingProject,
      id: 'project-moved-recent',
      name: 'Moved task',
      workspaceId: target.workspaceId,
    };
    const staleRecent: Project = {
      ...moved,
      workspaceId: source.workspaceId,
    };
    recordRecentlyOpenedProject(staleRecent);

    const baseFetch = globalThis.fetch;
    const scopeRequests: RequestInit[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      if (pathname.endsWith('/workspace/directory')) {
        return Response.json({
          ...workspaceDirectoryFixture([source, target]),
          activeWorkspaceId: source.workspaceId,
        });
      }
      if (pathname.endsWith('/workspace/context')) {
        return Response.json({ context: source });
      }
      if (pathname.endsWith('/workspace/projects/team')) {
        return Response.json({ projects: [] });
      }
      if (pathname === `/api/projects/${moved.id}/workspace-scope`) {
        scopeRequests.push(init!);
        return Response.json({ scope: {
          kind: 'team',
          projectId: moved.id,
          workspaceId: target.workspaceId,
          visibility: 'team',
          context: target,
        } });
      }
      if (pathname === `/api/projects/${moved.id}`) {
        return Response.json({ project: moved, resolvedDir: null, folderId: null });
      }
      return baseFetch(input, init);
    }));
    mockedListProjects.mockReset().mockResolvedValue([]);
    mockedGetProject.mockReset().mockResolvedValue(null);

    try {
      render(<App />);
      await waitFor(() => expect(
        screen.getByTestId('entry-projects-loading').textContent,
      ).toBe('false'));
      fireEvent.click(screen.getByRole('button', { name: 'Open moved recent task' }));

      await screen.findByTestId('project-view');
      expect(screen.getByTestId('project-title').textContent).toBe(moved.name);
      expect(screen.getByTestId('project-workspace-id').textContent).toBe(target.workspaceId);
      expect(screen.getByTestId('project-route-workspace-context').textContent)
        .toBe(`${target.workspaceId}:${target.workspaceMemberId}`);
      expect(window.location.pathname).toBe(`/projects/${moved.id}`);
      expect(screen.queryByRole('alert')).toBeNull();
      // Headerless scope discovers the binding; the repeated scoped request and
      // project GET prove the exact target Workspace authority.
      expect(scopeRequests.length).toBeGreaterThanOrEqual(2);
      expect(new Headers(scopeRequests[1]!.headers).get('x-od-workspace-id')).toBe(target.workspaceId);
      const recent = JSON.parse(localStorage.getItem('od:recently-opened-projects') ?? '[]')
        .find((entry: { id: string }) => entry.id === moved.id);
      expect(recent.workspaceId).toBe(target.workspaceId);
    } finally {
      localStorage.removeItem('od:recently-opened-projects');
    }
  });

  it('opens a local project before the owner catalog responds, then backfills recent metadata', async () => {
    // Own bootstrap reads so pending one-shot mocks from other cases cannot
    // block this timing spec before it reaches the project opener.
    mockedFetchSkills.mockReset().mockResolvedValue([]);
    mockedFetchAgentsStream.mockReset().mockResolvedValue([]);
    mockedGetProject.mockReset().mockResolvedValue(null);
    stubWorkspaceContext('ws-1', 'wm-1');
    const baseFetch = globalThis.fetch;
    const catalog = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      if (pathname.endsWith('/workspace/projects/team')) return catalog.promise;
      return baseFetch(input, init);
    }));
    const project: Project = {
      id: 'project-fast-open', name: 'Fast project', workspaceId: 'ws-1',
      skillId: null, designSystemId: null, createdAt: 20, updatedAt: 20,
    };
    mockedListProjects.mockReset().mockResolvedValue([project]);
    render(<App />);
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Open Fast project' }));
      await waitFor(() => expect(screen.getByTestId('project-title').textContent).toBe('Fast project'));
      expect(window.location.pathname).toBe('/projects/project-fast-open');
    } finally {
      await act(async () => catalog.resolve(new Response(JSON.stringify({ projects: [{
        projectId: project.id, name: project.name, ownerDisplayName: 'Project creator', ownerMemberId: 'wm-creator',
      }] }), { headers: { 'Content-Type': 'application/json' } })));
    }
    await waitFor(() => {
      const entries = JSON.parse(localStorage.getItem('od:recently-opened-projects') ?? '[]');
      expect(entries.find((entry: { id: string }) => entry.id === project.id)?.ownerDisplayName).toBe('Project creator');
    });
  });

  it.each([
    { homeWorkspaceId: 'ws-1', homeMembership: true, fromRecent: false },
    { homeWorkspaceId: 'ws-source', homeMembership: true, fromRecent: false },
    { homeWorkspaceId: 'ws-source', homeMembership: false, fromRecent: false },
    { homeWorkspaceId: 'ws-1', homeMembership: true, fromRecent: true },
  ])('pulls a first-open received project outside the team catalog ($homeWorkspaceId, member=$homeMembership, recent=$fromRecent)', async ({ homeWorkspaceId, homeMembership, fromRecent }) => {
    localStorage.removeItem('od:recently-opened-projects');
    stubWorkspaceContext('ws-1', 'wm-1');
    const baseFetch = globalThis.fetch;
    const directoryContexts = [workspaceContext('ws-1', 'wm-1')];
    if (homeWorkspaceId !== 'ws-1' && homeMembership) {
      directoryContexts.push(workspaceContext(homeWorkspaceId, 'wm-source'));
    }
    const received: Project = {
      ...existingProject,
      id: 'project-received',
      name: 'Received project',
      workspaceId: homeWorkspaceId,
      createdByWorkspaceMemberId: 'wm-owner',
    };
    let pulled = false;
    const pullRequests: RequestInit[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      if (pathname.endsWith('/workspace/directory')) {
        return Response.json(workspaceDirectoryFixture(directoryContexts));
      }
      if (pathname.endsWith('/workspace/projects/shared-with-me')) {
        return Response.json({ projects: [{ projectId: received.id, homeWorkspaceId }] });
      }
      if (pathname.endsWith('/workspace/projects/team')) {
        return Response.json({ projects: [] });
      }
      if (pathname === `/api/projects/${received.id}/workspace-scope`) {
        return Response.json({ scope: {
          kind: 'team', projectId: received.id, workspaceId: homeWorkspaceId,
          visibility: 'team', context: workspaceContext(homeWorkspaceId, homeWorkspaceId === 'ws-1' ? 'wm-1' : 'wm-source'),
        } });
      }
      if (pathname === `/api/projects/${received.id}`) {
        return Response.json({ project: received }, { status: pulled ? 200 : 404 });
      }
      if (pathname === `/api/projects/${received.id}/collab/pull` && init?.method === 'POST') {
        pullRequests.push(init);
        pulled = true;
        return Response.json({ ok: true, version: 1 });
      }
      return baseFetch(input, init);
    }));
    mockedGetProject.mockReset().mockImplementation(async () => pulled ? received : null);
    mockedListProjects.mockReset().mockResolvedValue([]);

    try {
      if (fromRecent) recordRecentlyOpenedProject(received, { sharedWithMe: true });
      render(<App />);
      await waitFor(() => expect(screen.getByTestId('entry-projects-loading').textContent).toBe('false'));
      fireEvent.click(screen.getByRole('button', {
        name: `Open received project from ${fromRecent ? 'history' : homeWorkspaceId}`,
      }));

      await waitFor(() => expect(pullRequests).toHaveLength(1));
      await waitFor(() => expect(screen.getByTestId('project-title').textContent).toBe(received.name));
      expect(screen.getByTestId('project-workspace-id').textContent).toBe(homeWorkspaceId);
      expect(screen.getByTestId('project-initial-shared-with-me').textContent).toBe('true');
      expect(window.location.pathname).toBe(`/projects/${received.id}`);
      const pullHeaders = new Headers(pullRequests[0]!.headers);
      expect(pullHeaders.get('x-od-workspace-id')).toBe(homeMembership ? homeWorkspaceId : 'ws-1');
      expect(pullHeaders.get('x-od-workspace-member-id')).toBe(homeMembership && homeWorkspaceId !== 'ws-1' ? 'wm-source' : 'wm-1');
    } finally {
      localStorage.removeItem('od:recently-opened-projects');
    }
  });

  it('rejects a revoked received-project card before pulling', async () => {
    localStorage.removeItem('od:recently-opened-projects');
    stubWorkspaceContext('ws-1', 'wm-1');
    const baseFetch = globalThis.fetch;
    const pullRequests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      if (pathname.endsWith('/workspace/projects/shared-with-me')) {
        return Response.json({ projects: [] });
      }
      if (pathname.endsWith('/collab/pull')) pullRequests.push(pathname);
      if (pathname.startsWith('/api/projects/project-received')) {
        return Response.json({ error: 'FORBIDDEN' }, { status: 403 });
      }
      return baseFetch(input, init);
    }));
    mockedListProjects.mockReset().mockResolvedValue([]);
    mockedGetProject.mockReset().mockResolvedValue(null);

    render(<App />);
    await waitFor(() => expect(screen.getByTestId('entry-projects-loading').textContent).toBe('false'));
    fireEvent.click(screen.getByRole('button', { name: 'Open received project from ws-1' }));

    await waitFor(() => expect(iframePoolHarness.evictProject).toHaveBeenCalledWith(
      'project-received', { includeActive: true },
    ));
    await waitFor(() => expect(screen.queryByTestId('project-view')).toBeNull());
    expect(pullRequests).toEqual([]);
  });

  it('renders the catalog title on the first project frame instead of the local placeholder', async () => {
    stubWorkspaceContext('ws-1', 'wm-1');
    mockedListProjects.mockResolvedValue([{
      id: 'project-shared',
      name: '共享项目',
      skillId: null,
      designSystemId: null,
      workspaceId: 'ws-1',
      createdAt: 20,
      updatedAt: 20,
    }]);

    render(<App />);

    await screen.findByTestId('entry-project-project-shared');
    fireEvent.click(await screen.findByRole('button', { name: 'Open catalog project' }));

    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe('Catalog authority');
    });
    expect(window.location.pathname).toBe('/projects/project-shared');
    expect(screen.getByTestId('project-initial-design-files-collapsed').textContent).toBe('false');
    // The project opens from the local row; only its background cover refresh reads GET.
    expect(mockedGetProject).toHaveBeenCalledTimes(1);
  });

  it('retains the exact card-opening context while the ambient workspace revalidates', async () => {
    const workspaceProject: Project = {
      id: 'project-opening-witness',
      name: 'Workspace project',
      skillId: null,
      designSystemId: null,
      workspaceId: 'ws-1',
      createdAt: 20,
      updatedAt: 20,
    };
    const pendingDirectory = new Promise<Response>(() => {});
    let blockDirectory = false;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      if (pathname.endsWith('/workspace/directory')) {
        if (blockDirectory) return pendingDirectory;
        return new Response(JSON.stringify(
          workspaceDirectoryFixture([workspaceContext('ws-1', 'wm-1')]),
        ), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (pathname.endsWith('/workspace/context')) {
        return new Response(JSON.stringify(workspaceContextPayload('ws-1', 'wm-1')), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }));
    mockedListProjects.mockResolvedValue([workspaceProject]);

    render(<App />);

    await screen.findByTestId(`entry-project-${workspaceProject.id}`);
    fireEvent.click(screen.getByRole('button', { name: `Open ${workspaceProject.name}` }));
    await waitFor(() => {
      expect(screen.getByTestId('project-route-workspace-context').textContent).toBe(
        'ws-1:wm-1',
      );
    });

    blockDirectory = true;
    await act(async () => {
      window.dispatchEvent(new Event(WORKSPACE_CONTEXT_REFRESH_EVENT));
      await Promise.resolve();
    });

    expect(window.location.pathname).toBe(`/projects/${workspaceProject.id}`);
    expect(screen.getByTestId('project-route-workspace-context').textContent).toBe(
      'ws-1:wm-1',
    );
  });

  it('uses a title hint only after loading the workspace-bound local row', async () => {
    stubWorkspaceContext('ws-1', 'wm-1');
    mockedListProjects.mockResolvedValue([]);
    mockedGetProject.mockResolvedValueOnce({
      id: 'project-shared',
      name: '共享项目',
      skillId: null,
      designSystemId: null,
      workspaceId: 'ws-1',
      createdAt: 20,
      updatedAt: 20,
    });

    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Open catalog project' }));

    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe('Catalog authority');
      expect(screen.getByTestId('project-workspace-id').textContent).toBe('ws-1');
    });
    expect(mockedGetProject).toHaveBeenCalledWith(
      'project-shared',
      workspaceContext('ws-1', 'wm-1'),
    );
  });

  it('keeps the original local-open behavior for an own unbound legacy project', async () => {
    stubWorkspaceContext('ws-1', 'wm-1');
    mockedListProjects.mockResolvedValue([{
      id: 'project-own',
      name: 'Legacy local name',
      skillId: null,
      designSystemId: null,
      createdAt: 20,
      updatedAt: 20,
    }]);

    render(<App />);

    await screen.findByTestId('entry-project-project-own');
    fireEvent.click(screen.getByRole('button', { name: 'Open own unbound project' }));

    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe('Own local project');
      expect(screen.getByTestId('project-workspace-id').textContent).toBe('unbound');
    });
    // The project opens from the local row; only its background cover refresh reads GET.
    expect(mockedGetProject).toHaveBeenCalledTimes(1);
  });

  it('opens a collection project with its source Workspace when the ambient context is stale', async () => {
    stubWorkspaceContext('ws-personal', 'wm-personal');
    const sourceContext = workspaceContext('ws-source', 'wm-source');
    const sourceProject: Project = {
      ...existingProject,
      id: 'project-source',
      name: 'Renamed in source collection',
      workspaceId: sourceContext.workspaceId,
    };
    mockedListProjects.mockResolvedValue([]);
    mockedGetProject.mockResolvedValue(sourceProject);

    render(<App />);
    fireEvent.click(await screen.findByRole(
      'button',
      { name: 'Open project from source collection' },
    ));

    await waitFor(() => {
      expect(mockedGetProject).toHaveBeenCalledWith('project-source', sourceContext);
      expect(screen.getByTestId('project-title').textContent).toBe(
        'Renamed in source collection',
      );
      expect(screen.getByTestId('project-route-workspace-context').textContent).toBe(
        'ws-source:wm-source',
      );
    });
  });

  it('refreshes both active task titles from its team catalog while another Workspace is selected', async () => {
    const ambient = workspaceContext('ws-personal', 'wm-personal');
    const source = workspaceContext('ws-source', 'wm-source');
    const project = {
      ...existingProject,
      id: 'project-source',
      name: 'Renamed in source collection',
      workspaceId: source.workspaceId,
    };
    let catalog = {
      projectId: project.id,
      ownerMemberId: source.workspaceMemberId,
      name: project.name,
      updatedAt: project.updatedAt,
    };
    mockedListProjects.mockResolvedValue([]);
    mockedGetProject.mockResolvedValue(project);
    const fetchCatalog = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      if (pathname.endsWith('/workspace/directory')) {
        return Response.json(workspaceDirectoryFixture([ambient, source]));
      }
      if (pathname.endsWith('/workspace/context')) {
        return Response.json(workspaceContextPayload(ambient.workspaceId, ambient.workspaceMemberId));
      }
      if (pathname.endsWith('/workspace/projects/team')) {
        const workspaceId = new Headers(init?.headers).get('x-od-workspace-id');
        return Response.json({ projects: workspaceId === source.workspaceId ? [catalog] : [] });
      }
      return Response.json({});
    });
    vi.stubGlobal('fetch', fetchCatalog);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open project from source collection' }));
    await waitFor(() => {
      expect(screen.getByTestId('project-route-workspace-context')).toHaveTextContent('ws-source:wm-source');
      expect(screen.getByTestId('workspace-tab-name-project-source')).toHaveTextContent(project.name);
    });

    catalog = { ...catalog, name: 'Renamed on another client', updatedAt: project.updatedAt + 1 };
    act(() => notifyTeamProjectsChanged({ kind: 'metadata', projectId: project.id }));

    await waitFor(() => {
      expect(screen.getByTestId('workspace-tab-name-project-source')).toHaveTextContent(catalog.name);
      expect(screen.getByTestId('project-authoritative-title')).toHaveTextContent(catalog.name);
    });
    expect(mockedListProjects).toHaveBeenCalledWith(expect.objectContaining({ workspaceContext: ambient }));
  });

  it('renames a collection project with its source Workspace when it is absent from the ambient list', async () => {
    stubWorkspaceContext('ws-personal', 'wm-personal');
    const sourceContext = workspaceContext('ws-source', 'wm-source');
    mockedListProjects.mockResolvedValue([]);
    mockedPatchProject.mockResolvedValue({
      ...existingProject,
      id: 'project-source',
      name: 'Renamed in source collection',
      workspaceId: sourceContext.workspaceId,
    });

    render(<App />);
    fireEvent.click(await screen.findByRole(
      'button',
      { name: 'Rename project from source collection' },
    ));

    await waitFor(() => expect(mockedPatchProject).toHaveBeenCalledWith(
      'project-source',
      { name: 'Renamed in source collection' },
      sourceContext,
      { throwOnError: true },
    ));
  });

  it('rejects an authoritative card whose workspace/member scope is already stale', async () => {
    let activeWorkspaceId = 'ws-a';
    mockedListProjects.mockResolvedValue([]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const pathname = new URL(String(input), 'http://d.local').pathname;
        return {
          ok: true,
          json: async () =>
            pathname.endsWith('/workspace/directory')
              ? workspaceDirectoryFixture([
                  workspaceContext('ws-a', 'member-ws-a'),
                  workspaceContext('ws-b', 'member-ws-b'),
                ])
              : pathname.endsWith('/workspace/context')
                ? workspaceContextPayload(
                    activeWorkspaceId,
                    `member-${activeWorkspaceId}`,
                  )
                : {},
        } as Response;
      }),
    );

    render(<App />);
    await waitFor(() => {
      expect(mockedListProjects.mock.calls.some(
        ([options]) => options?.workspaceContext?.workspaceId === 'ws-a',
      )).toBe(true);
    });

    activeWorkspaceId = 'ws-b';
    notifyWorkspaceContextRefresh({
      context: workspaceContext('ws-b', 'member-ws-b'),
    });
    await waitFor(() => {
      expect(mockedListProjects.mock.calls.some(
        ([options]) => options?.workspaceContext?.workspaceId === 'ws-b',
      )).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Open workspace A project' }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockedGetProject).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/');
    expect(screen.queryByTestId('project-view')).toBeNull();
  });

  it('rejects an authoritative card from a previous member in the same workspace', async () => {
    let activeWorkspaceMemberId = 'member-ws-a';
    mockedListProjects.mockResolvedValue([]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      return {
        ok: true,
        json: async () =>
          pathname.endsWith('/workspace/directory')
            ? workspaceDirectoryFixture([
                workspaceContext('ws-a', activeWorkspaceMemberId),
              ])
            : pathname.endsWith('/workspace/context')
              ? workspaceContextPayload('ws-a', activeWorkspaceMemberId)
              : {},
      } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([input]) =>
        new URL(String(input), 'http://d.local').pathname.endsWith('/workspace/context'),
      ).length).toBeGreaterThanOrEqual(1);
    });

    activeWorkspaceMemberId = 'replacement-member';
    act(() => {
      notifyWorkspaceContextRefresh({
        context: workspaceContext('ws-a', activeWorkspaceMemberId),
      });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Open workspace A project' }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockedGetProject).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/');
    expect(screen.queryByTestId('project-view')).toBeNull();
  });

  it('ignores a stale non-authoritative title while opening the current bound row', async () => {
    stubWorkspaceContext('ws-b', 'member-ws-b');
    mockedListProjects.mockResolvedValue([{
      id: 'project-same',
      name: 'Workspace B current title',
      skillId: null,
      designSystemId: null,
      workspaceId: 'ws-b',
      createdAt: 30,
      updatedAt: 30,
    }]);

    render(<App />);
    await screen.findByTestId('entry-project-project-same');
    fireEvent.click(screen.getByRole(
      'button',
      { name: 'Open stale own workspace A project' },
    ));

    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe(
        'Workspace B current title',
      );
      expect(screen.getByTestId('project-workspace-id').textContent).toBe('ws-b');
    });
    // The project opens from the local row; only its background cover refresh reads GET.
    expect(mockedGetProject).toHaveBeenCalledTimes(1);
  });

  it('does not open a project bound to another workspace through a non-hint path', async () => {
    stubWorkspaceContext('ws-b', 'member-ws-b');
    const workspaceAProject: Project = {
      id: 'project-bound-a',
      name: 'Workspace A local',
      skillId: null,
      designSystemId: null,
      workspaceId: 'ws-a',
      createdAt: 20,
      updatedAt: 20,
    };
    mockedListProjects.mockResolvedValue([workspaceAProject]);
    mockedGetProject.mockResolvedValue(null);

    render(<App />);
    fireEvent.click(await screen.findByRole(
      'button',
      { name: 'Open Workspace A local' },
    ));

    await waitFor(() => {
      expect(mockedGetProject).toHaveBeenCalledWith(
        'project-bound-a',
        workspaceContext('ws-b', 'member-ws-b'),
      );
    });
    expect(window.location.pathname).toBe('/');
    expect(screen.queryByTestId('project-view')).toBeNull();
  });

  it('waits for exact current Workspace authority before opening a boot-visible bound project', async () => {
    const directoryResponse = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const pathname = new URL(String(input), 'http://d.local').pathname;
        if (pathname.endsWith('/workspace/directory')) return directoryResponse.promise;
        return Promise.resolve({
          ok: true,
          json: async () => pathname.endsWith('/workspace/context')
            ? workspaceContextPayload('ws-1', 'wm-1')
            : {},
        } as Response);
      }),
    );
    mockedListProjects.mockResolvedValue([{
      ...existingProject,
      workspaceId: 'ws-1',
    }]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Existing project' }));

    await act(async () => {
      await Promise.resolve();
    });
    expect(mockedGetProject).not.toHaveBeenCalled();
    expect(screen.getByTestId('workspace-tabs-active-project-workspace').textContent).toBe(
      'unresolved',
    );

    await act(async () => {
      directoryResponse.resolve({
        ok: true,
        json: async () => workspaceDirectoryFixture([
          workspaceContext('ws-1', 'wm-1'),
        ]),
      } as Response);
      await directoryResponse.promise;
    });

    await waitFor(() => {
      expect(screen.getByTestId('workspace-tabs-active-project-workspace').textContent).toBe(
        'ws-1',
      );
    });
    expect(mockedGetProject).toHaveBeenCalledTimes(1);
  });

  it('opens a known unbound local project without waiting for cloud Workspace discovery', async () => {
    const directoryResponse = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const pathname = new URL(String(input), 'http://d.local').pathname;
        if (pathname.endsWith('/workspace/directory')) return directoryResponse.promise;
        return Promise.resolve({
          ok: true,
          json: async () => ({}),
        } as Response);
      }),
    );
    mockedListProjects.mockResolvedValue([existingProject]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Existing project' }));

    await screen.findByTestId('project-view');
    // The project opens from the local row; only its background cover refresh reads GET.
    expect(mockedGetProject).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('project-workspace-id').textContent).toBe('unbound');
  });

  it('cancels a pending boot-card open when the selected Workspace changes', async () => {
    const directoryResponse = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const pathname = new URL(String(input), 'http://d.local').pathname;
        if (pathname.endsWith('/workspace/directory')) return directoryResponse.promise;
        return Promise.resolve({
          ok: true,
          json: async () => ({}),
        } as Response);
      }),
    );
    mockedListProjects.mockResolvedValue([{
      ...existingProject,
      workspaceId: 'ws-a',
    }]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Existing project' }));
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      notifyWorkspaceContextRefresh({
        context: workspaceContext('ws-b', 'wm-b'),
      });
    });
    await act(async () => {
      directoryResponse.resolve({
        ok: true,
        json: async () => workspaceDirectoryFixture([
          workspaceContext('ws-a', 'wm-a'),
        ]),
      } as Response);
      await directoryResponse.promise;
      await Promise.resolve();
    });

    expect(mockedGetProject).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/');
    expect(screen.queryByTestId('project-view')).toBeNull();
  });

  it('does not let an async open from workspace A navigate or overwrite same-id workspace B', async () => {
    let activeWorkspaceId = 'ws-a';
    const delayedAProject = deferred<Project | null>();
    mockedGetProject.mockReturnValueOnce(delayedAProject.promise);
    mockedListProjects.mockImplementation(async (options) => {
      const workspaceId = options?.workspaceContext?.workspaceId;
      if (workspaceId === 'ws-b') {
        return [{
          id: 'project-same',
          name: 'Workspace B local',
          skillId: null,
          designSystemId: null,
          workspaceId: 'ws-b',
          createdAt: 30,
          updatedAt: 30,
        }];
      }
      return [];
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const pathname = new URL(String(input), 'http://d.local').pathname;
        if (pathname.endsWith('/workspace/directory')) {
          return {
            ok: true,
            json: async () => workspaceDirectoryFixture([
              workspaceContext('ws-a', 'member-ws-a'),
              workspaceContext('ws-b', 'member-ws-b'),
            ]),
          } as Response;
        }
        if (pathname.endsWith('/workspace/context')) {
          return {
            ok: true,
            json: async () => workspaceContextPayload(
              activeWorkspaceId,
              `member-${activeWorkspaceId}`,
            ),
          } as Response;
        }
        return {
          ok: true,
          json: async () => ({}),
        } as Response;
      }),
    );

    render(<App />);
    await waitFor(() => {
      expect(mockedListProjects.mock.calls.some(
        ([options]) => options?.workspaceContext?.workspaceId === 'ws-a',
      )).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Open workspace A project' }));
    activeWorkspaceId = 'ws-b';
    notifyWorkspaceContextRefresh({
      context: workspaceContext('ws-b', 'member-ws-b'),
    });
    await screen.findByTestId('entry-project-project-same');

    delayedAProject.resolve({
      id: 'project-same',
      name: 'Workspace A stale',
      skillId: null,
      designSystemId: null,
      workspaceId: 'ws-a',
      createdAt: 20,
      updatedAt: 20,
    });
    await act(async () => {
      await delayedAProject.promise;
      await Promise.resolve();
    });

    expect(window.location.pathname).toBe('/');
    expect(screen.queryByTestId('project-view')).toBeNull();
    expect(screen.getByTestId('entry-project-project-same').textContent).toContain(
      'Workspace B local',
    );
  });

  it('rejects a delayed same-id open after workspace A to B to A returns to the same key', async () => {
    let activeWorkspaceId = 'ws-a';
    const delayedAProject = deferred<Project | null>();
    mockedGetProject.mockReturnValueOnce(delayedAProject.promise);
    mockedListProjects.mockResolvedValue([]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const pathname = new URL(String(input), 'http://d.local').pathname;
        if (pathname.endsWith('/workspace/directory')) {
          return {
            ok: true,
            json: async () => workspaceDirectoryFixture([
              workspaceContext('ws-a', 'member-ws-a'),
              workspaceContext('ws-b', 'member-ws-b'),
            ]),
          } as Response;
        }
        return {
          ok: true,
          json: async () =>
            pathname.endsWith('/workspace/context')
              ? workspaceContextPayload(
                  activeWorkspaceId,
                  `member-${activeWorkspaceId}`,
                )
              : {},
        } as Response;
      }),
    );

    render(<App />);
    await waitFor(() => {
      expect(mockedListProjects.mock.calls.some(
        ([options]) => options?.workspaceContext?.workspaceId === 'ws-a',
      )).toBe(true);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open workspace A project' }));

    activeWorkspaceId = 'ws-b';
    notifyWorkspaceContextRefresh({
      context: workspaceContext('ws-b', 'member-ws-b'),
    });
    await waitFor(() => {
      expect(mockedListProjects.mock.calls.some(
        ([options]) => options?.workspaceContext?.workspaceId === 'ws-b',
      )).toBe(true);
    });

    activeWorkspaceId = 'ws-a';
    act(() => {
      notifyWorkspaceContextRefresh({
        context: workspaceContext('ws-a', 'member-ws-a'),
      });
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    delayedAProject.resolve({
      id: 'project-same',
      name: 'Workspace A stale result',
      skillId: null,
      designSystemId: null,
      workspaceId: 'ws-a',
      createdAt: 20,
      updatedAt: 20,
    });
    await act(async () => {
      await delayedAProject.promise;
      await Promise.resolve();
    });

    expect(window.location.pathname).toBe('/');
    expect(screen.queryByTestId('project-view')).toBeNull();
  });

  it('does not let an older catalog read roll back a newer card title', async () => {
    let projectListReads = 0;
    mockedListProjects.mockImplementation(async () => {
      const name = projectListReads === 0 ? '共享项目' : 'New card authority';
      projectListReads += 1;
      return [{
        id: 'project-shared',
        name,
        skillId: null,
        designSystemId: null,
        workspaceId: 'ws-1',
        createdAt: 20,
        updatedAt: 20,
      }];
    });
    const olderCatalog = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const pathname = new URL(String(input), 'http://d.local').pathname;
        if (pathname.endsWith('/workspace/directory')) {
          return {
            ok: true,
            json: async () => workspaceDirectoryFixture([
              workspaceContext('ws-1', 'wm-1'),
            ]),
          } as Response;
        }
        if (pathname.endsWith('/workspace/context')) {
          return {
            ok: true,
            json: async () => workspaceContextPayload('ws-1', 'wm-1'),
          } as Response;
        }
        if (pathname.endsWith('/workspace/projects/team')) {
          return olderCatalog.promise;
        }
        return {
          ok: true,
          json: async () => ({}),
        } as Response;
      }),
    );

    render(<App />);
    await screen.findByTestId('entry-project-project-shared');
    fireEvent.click(screen.getByRole('button', { name: 'Open catalog project' }));
    await screen.findByTestId('project-view');

    fireEvent.click(screen.getByRole('button', { name: 'Refresh catalog title' }));
    const listReadsBeforeBack = mockedListProjects.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Back to tasks' }));
    await waitFor(() => {
      expect(mockedListProjects.mock.calls.length).toBeGreaterThan(listReadsBeforeBack);
    });
    fireEvent.click(await screen.findByRole(
      'button',
      { name: 'Open updated catalog project' },
    ));
    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe('New card authority');
    });

    olderCatalog.resolve({
      ok: true,
      json: async () => ({
        projects: [{
          projectId: 'project-shared',
          ownerMemberId: 'owner',
          sharedAt: '2026-07-27T00:00:00.000Z',
          name: 'Old catalog title',
        }],
      }),
    } as Response);
    await act(async () => {
      await olderCatalog.promise;
      await Promise.resolve();
    });

    expect(screen.getByTestId('project-title').textContent).toBe('New card authority');
    expect(screen.getByTestId('project-authoritative-title').textContent).toBe(
      'New card authority',
    );
  });

  it('rejects an out-of-order older catalog response after a newer rename wins', async () => {
    mockedListProjects.mockResolvedValue([{
      id: 'project-shared',
      name: '共享项目',
      ownerDisplayName: 'Test project owner',
      skillId: null,
      designSystemId: null,
      workspaceId: 'ws-1',
      createdAt: 20,
      updatedAt: 20,
    }]);
    const olderCatalog = deferred<Response>();
    const newerCatalog = deferred<Response>();
    let catalogReads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const pathname = new URL(String(input), 'http://d.local').pathname;
        if (pathname.endsWith('/workspace/directory')) {
          return {
            ok: true,
            json: async () => workspaceDirectoryFixture([
              workspaceContext('ws-1', 'wm-1'),
            ]),
          } as Response;
        }
        if (pathname.endsWith('/workspace/context')) {
          return {
            ok: true,
            json: async () => workspaceContextPayload('ws-1', 'wm-1'),
          } as Response;
        }
        if (pathname.endsWith('/workspace/projects/team')) {
          catalogReads += 1;
          return catalogReads === 1 ? olderCatalog.promise : newerCatalog.promise;
        }
        return {
          ok: true,
          json: async () => ({}),
        } as Response;
      }),
    );

    render(<App />);
    await screen.findByTestId('entry-project-project-shared');
    fireEvent.click(screen.getByRole('button', { name: 'Open catalog project' }));
    await screen.findByTestId('project-view');

    const refresh = screen.getByRole('button', { name: 'Refresh catalog title' });
    fireEvent.click(refresh);
    fireEvent.click(refresh);
    await waitFor(() => expect(catalogReads).toBe(2));

    newerCatalog.resolve({
      ok: true,
      json: async () => ({
        projects: [{
          projectId: 'project-shared',
          ownerMemberId: 'owner',
          sharedAt: '2026-07-27T00:00:00.000Z',
          name: 'New catalog rename',
        }],
      }),
    } as Response);
    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe('New catalog rename');
    });

    olderCatalog.resolve({
      ok: true,
      json: async () => ({
        projects: [{
          projectId: 'project-shared',
          ownerMemberId: 'owner',
          sharedAt: '2026-07-27T00:00:00.000Z',
          name: 'Old catalog title',
        }],
      }),
    } as Response);
    await act(async () => {
      await olderCatalog.promise;
      await Promise.resolve();
    });
    expect(screen.getByTestId('project-title').textContent).toBe('New catalog rename');
  });

  it('patches recent projects and the workspace tab from an exact remote rename signal', async () => {
    const sharedProject: Project = {
      ...existingProject,
      id: 'project-shared',
      name: 'Before rename',
      workspaceId: 'ws-1',
    };
    mockedListProjects.mockResolvedValue([sharedProject]);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      if (pathname.endsWith('/workspace/directory')) {
        return new Response(JSON.stringify(workspaceDirectoryFixture([
          workspaceContext('ws-1', 'wm-viewer'),
        ])), { status: 200 });
      }
      if (pathname.endsWith('/workspace/context')) {
        return new Response(JSON.stringify(
          workspaceContextPayload('ws-1', 'wm-viewer'),
        ), { status: 200 });
      }
      if (pathname.endsWith('/workspace/projects/team')) {
        return new Response(JSON.stringify({
          projects: [{
            projectId: sharedProject.id,
            ownerMemberId: 'wm-owner',
            name: 'After rename',
          }],
        }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    }));

    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId('entry-project-project-shared').textContent).toContain(
        'Before rename',
      );
      expect(screen.getByTestId('workspace-tab-name-project-shared').textContent).toBe(
        'Before rename',
      );
    });

    const metadataHandler = workspaceInvalidationHarness.handlers
      .map((handlers) => handlers['team-projects-changed'])
      .find((handler) => typeof handler === 'function');
    expect(metadataHandler).toBeTypeOf('function');
    act(() => metadataHandler!({
      type: 'team-projects-changed',
      projectId: sharedProject.id,
      kind: 'metadata',
    }));

    await waitFor(() => {
      expect(screen.getByTestId('entry-project-project-shared').textContent).toContain(
        'After rename',
      );
      expect(screen.getByTestId('workspace-tab-name-project-shared').textContent).toBe(
        'After rename',
      );
    });
  });

  it('silently reconciles the active project list after a remote share or move', async () => {
    const beforeMove: Project = {
      ...existingProject,
      id: 'project-before-move',
      name: 'Before remote move',
      workspaceId: 'ws-1',
    };
    const afterMove: Project = {
      ...existingProject,
      id: 'project-after-move',
      name: 'After remote move',
      workspaceId: 'ws-1',
    };
    const refreshed = deferred<Project[]>();
    let reads = 0;
    let catalogInvalidated = false;
    mockedListProjects.mockImplementation(async () => {
      reads += 1;
      return catalogInvalidated ? refreshed.promise : [beforeMove];
    });
    stubWorkspaceContext('ws-1', 'wm-viewer');

    render(<App />);
    await screen.findByTestId(`entry-project-${beforeMove.id}`);
    expect(screen.getByTestId('entry-projects-loading').textContent).toBe('false');
    await act(async () => {
      await Promise.resolve();
    });
    const readsBeforeInvalidation = reads;

    const catalogHandler = workspaceInvalidationHarness.handlers
      .map((handlers) => handlers['team-projects-changed'])
      .find((handler) => typeof handler === 'function');
    expect(catalogHandler).toBeTypeOf('function');
    act(() => {
      catalogInvalidated = true;
      catalogHandler!({
        type: 'team-projects-changed',
        projectId: beforeMove.id,
        kind: 'catalog',
      });
    });

    await waitFor(() => expect(reads).toBe(readsBeforeInvalidation + 1));
    // A stale-while-revalidate refresh must not replace usable rows with a
    // full-page loader while the exact Workspace identity is unchanged.
    expect(screen.getByTestId(`entry-project-${beforeMove.id}`)).toBeTruthy();
    expect(screen.getByTestId('entry-projects-loading').textContent).toBe('false');

    await act(async () => {
      refreshed.resolve([afterMove]);
      await refreshed.promise;
    });
    await waitFor(() => {
      expect(screen.queryByTestId(`entry-project-${beforeMove.id}`)).toBeNull();
      expect(screen.getByTestId(`entry-project-${afterMove.id}`)).toBeTruthy();
    });
  });

  it('keeps current, recent, and tab projections on the newest targeted rename response', async () => {
    const sharedProject: Project = {
      ...existingProject,
      id: 'project-shared',
      name: 'Before rename',
      workspaceId: 'ws-1',
    };
    mockedListProjects.mockResolvedValue([sharedProject]);
    const olderMetadataRefresh = deferred<Response>();
    const newerMetadataRefresh = deferred<Response>();
    let catalogReads = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const pathname = new URL(String(input), 'http://d.local').pathname;
      if (pathname.endsWith('/workspace/directory')) {
        return new Response(JSON.stringify(workspaceDirectoryFixture([
          workspaceContext('ws-1', 'wm-viewer'),
        ])), { status: 200 });
      }
      if (pathname.endsWith('/workspace/context')) {
        return new Response(JSON.stringify(
          workspaceContextPayload('ws-1', 'wm-viewer'),
        ), { status: 200 });
      }
      if (pathname.endsWith('/workspace/projects/team')) {
        catalogReads += 1;
        if (catalogReads === 1) {
          return new Response(JSON.stringify({ projects: [{
            projectId: sharedProject.id,
            ownerMemberId: 'wm-owner',
            name: 'Before rename',
          }] }), { status: 200 });
        }
        return catalogReads === 2
          ? olderMetadataRefresh.promise
          : newerMetadataRefresh.promise;
      }
      return new Response('{}', { status: 200 });
    }));

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Before rename' }));
    await screen.findByTestId('project-view');
    await waitFor(() => expect(catalogReads).toBe(1));

    const metadataHandler = workspaceInvalidationHarness.handlers
      .map((handlers) => handlers['team-projects-changed'])
      .find((handler) => typeof handler === 'function');
    expect(metadataHandler).toBeTypeOf('function');
    act(() => {
      metadataHandler!({
        type: 'team-projects-changed',
        projectId: sharedProject.id,
        kind: 'metadata',
      });
      metadataHandler!({
        type: 'team-projects-changed',
        projectId: sharedProject.id,
        kind: 'metadata',
      });
    });

    await waitFor(() => expect(catalogReads).toBe(3));
    newerMetadataRefresh.resolve(new Response(JSON.stringify({
      projects: [{
        projectId: sharedProject.id,
        ownerMemberId: 'wm-owner',
        name: 'Newest rename',
        updatedAt: 3,
      }],
    }), { status: 200 }));
    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe('Newest rename');
      expect(screen.getByTestId('workspace-tab-name-project-shared').textContent).toBe(
        'Newest rename',
      );
    });

    olderMetadataRefresh.resolve(new Response(JSON.stringify({
      projects: [{
        projectId: sharedProject.id,
        ownerMemberId: 'wm-owner',
        name: 'Older rename',
        updatedAt: 2,
      }],
    }), { status: 200 }));
    await act(async () => {
      await olderMetadataRefresh.promise;
      await Promise.resolve();
    });
    expect(screen.getByTestId('project-title').textContent).toBe('Newest rename');
    expect(screen.getByTestId('workspace-tab-name-project-shared').textContent).toBe(
      'Newest rename',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Back to tasks' }));
    await waitFor(() => {
      expect(screen.getByTestId('entry-project-project-shared').textContent).toContain(
        'Newest rename',
      );
    });
  });

  it('projects a current-view rename into the tab and recent list immediately', async () => {
    mockedListProjects.mockResolvedValue([existingProject]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Existing project' }));
    await screen.findByTestId('project-view');

    fireEvent.click(screen.getByRole('button', { name: 'Rename current project' }));
    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe('After local rename');
      expect(screen.getByTestId('workspace-tab-name-project-existing').textContent).toBe(
        'After local rename',
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Back to tasks' }));
    await waitFor(() => {
      expect(screen.getByTestId('entry-project-project-existing').textContent).toContain(
        'After local rename',
      );
    });
  });

  it('does not mistake an authoritative remote title update for a local rename fence', async () => {
    mockedListProjects
      .mockResolvedValueOnce([existingProject])
      .mockResolvedValue([{ ...existingProject, name: 'Newer server authority' }]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Existing project' }));
    await screen.findByTestId('project-view');

    fireEvent.click(screen.getByRole('button', { name: 'Apply remote project rename' }));
    expect(screen.getByTestId('project-title').textContent).toBe('Remote rename');

    fireEvent.click(screen.getByRole('button', { name: 'Refresh projects' }));
    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe('Newer server authority');
      expect(screen.getByTestId('workspace-tab-name-project-existing').textContent).toBe(
        'Newer server authority',
      );
    });
  });

  it('releases a settled local rename fence to a newer authoritative server title', async () => {
    mockedListProjects
      .mockResolvedValueOnce([existingProject])
      .mockResolvedValue([{ ...existingProject, name: 'Other tab rename' }]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Existing project' }));
    await screen.findByTestId('project-view');

    fireEvent.click(screen.getByRole('button', { name: 'Rename current project' }));
    expect(screen.getByTestId('project-title').textContent).toBe('After local rename');
    fireEvent.click(screen.getByRole('button', { name: 'Settle current project rename' }));

    fireEvent.click(screen.getByRole('button', { name: 'Refresh projects' }));
    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe('Other tab rename');
      expect(screen.getByTestId('workspace-tab-name-project-existing').textContent).toBe(
        'Other tab rename',
      );
    });
  });

  it('does not let a pre-rename list response roll back the project title or tab', async () => {
    const staleList = deferred<Project[]>();
    mockedListProjects
      .mockResolvedValueOnce([existingProject])
      .mockImplementationOnce(() => staleList.promise)
      .mockResolvedValue([{ ...existingProject, name: 'After local rename' }]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Existing project' }));
    await screen.findByTestId('project-view');
    fireEvent.click(screen.getByRole('button', { name: 'Rename current project' }));
    expect(screen.getByTestId('project-title').textContent).toBe('After local rename');

    fireEvent.click(screen.getByRole('button', { name: 'Refresh projects' }));
    await waitFor(() => expect(mockedListProjects).toHaveBeenCalledTimes(2));
    await act(async () => {
      staleList.resolve([existingProject]);
      await staleList.promise;
    });

    expect(screen.getByTestId('project-title').textContent).toBe('After local rename');
    expect(screen.getByTestId('workspace-tab-name-project-existing').textContent).toBe(
      'After local rename',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Refresh projects' }));
    await waitFor(() => expect(mockedListProjects).toHaveBeenCalledTimes(3));
    fireEvent.click(screen.getByRole('button', { name: 'Back to tasks' }));
    await waitFor(() => {
      expect(screen.getByTestId('entry-project-project-existing').textContent).toContain(
        'After local rename',
      );
    });
  });

  it('keeps a saved rename successful when refreshing the list fails', async () => {
    mockedListProjects.mockResolvedValue([existingProject]);
    mockedPatchProject.mockResolvedValueOnce({ ...existingProject, name: 'Rename A' });
    render(<App />);
    await screen.findByTestId('entry-project-project-existing');
    mockedListProjects.mockRejectedValueOnce(new Error('list refresh unavailable'));
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Rename first project A' }));
      await waitFor(() => {
        expect(screen.getByTestId('entry-project-project-existing').textContent).toContain('Rename A');
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
          type: 'od:operation-toast', detail: expect.objectContaining({ tone: 'success' }),
        }));
      });
      await act(async () => Promise.resolve());
      expect(dispatch.mock.calls.filter(([event]) => event.type === 'od:operation-toast')
        .map(([event]) => (event as CustomEvent).detail.tone)).toEqual(['success']);
    } finally { dispatch.mockRestore(); }
  });

  it('rolls back a refused rename and shows the preserved permission error', async () => {
    mockedListProjects.mockResolvedValue([existingProject]);
    mockedPatchProject.mockRejectedValueOnce(Object.assign(new Error('workspace project write is not allowed'), {
      code: 'WORKSPACE_PROJECT_PERMISSION_DENIED', status: 403,
    }));
    render(<App />);
    await screen.findByTestId('entry-project-project-existing');
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Rename first project A' }));
      await waitFor(() => {
        expect(screen.getByTestId('entry-project-project-existing').textContent).toContain('Existing project');
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
          type: 'od:operation-toast', detail: expect.objectContaining({ tone: 'error', message: expect.stringMatching(/access.*project/i) }),
        }));
      });
    } finally { dispatch.mockRestore(); }
  });

  it('serializes list renames and rolls repeated failures back to the confirmed name', async () => {
    const firstPatch = deferred<Project | null>();
    const secondPatch = deferred<Project | null>();
    mockedListProjects.mockResolvedValue([existingProject]);
    mockedPatchProject
      .mockImplementationOnce(() => firstPatch.promise)
      .mockImplementationOnce(() => secondPatch.promise);

    render(<App />);
    await screen.findByTestId('entry-project-project-existing');
    fireEvent.click(screen.getByRole('button', { name: 'Rename first project A' }));
    await waitFor(() => expect(mockedPatchProject).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Rename first project B' }));
    await act(async () => Promise.resolve());
    expect(mockedPatchProject).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('entry-project-project-existing').textContent).toContain('Rename B');

    await act(async () => {
      firstPatch.resolve(null);
      await firstPatch.promise;
    });
    await waitFor(() => expect(mockedPatchProject).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('entry-project-project-existing').textContent).toContain('Rename B');

    await act(async () => {
      secondPatch.resolve(null);
      await secondPatch.promise;
    });
    await waitFor(() => {
      expect(screen.getByTestId('entry-project-project-existing').textContent).toContain(
        'Existing project',
      );
    });
  });

  it.each([
    [true, 'Newer Workspace A authority'],
    [false, 'Workspace A project'],
  ])(
    'settles a captured Workspace rename fence after switching away (success=%s)',
    async (succeeds, expectedName) => {
      const workspaceA = workspaceContext('ws-a', 'wm-a');
      const workspaceB = workspaceContext('ws-b', 'wm-b');
      const projectA: Project = {
        ...existingProject,
        id: 'project-a',
        name: 'Workspace A project',
        workspaceId: workspaceA.workspaceId,
      };
      const projectB: Project = {
        ...existingProject,
        id: 'project-b',
        name: 'Workspace B project',
        workspaceId: workspaceB.workspaceId,
      };
      const patch = deferred<Project | null>();
      let workspaceAAuthority = projectA;
      mockedPatchProject.mockImplementationOnce(() => patch.promise);
      mockedListProjects.mockImplementation(async (options) =>
        options?.workspaceContext?.workspaceId === workspaceB.workspaceId
          ? [projectB]
          : [workspaceAAuthority]);
      stubWorkspaceContext(workspaceA.workspaceId, workspaceA.workspaceMemberId);

      render(<App />);
      await screen.findByTestId('entry-project-project-a');
      fireEvent.click(screen.getByRole('button', { name: 'Rename first project A' }));
      await waitFor(() => expect(mockedPatchProject).toHaveBeenCalledTimes(1));

      act(() => notifyWorkspaceContextRefresh({ context: workspaceB }));
      await screen.findByTestId('entry-project-project-b');

      const persisted = succeeds
        ? { ...projectA, name: 'Rename A', updatedAt: projectA.updatedAt + 1 }
        : null;
      workspaceAAuthority = succeeds
        ? { ...projectA, name: 'Newer Workspace A authority', updatedAt: projectA.updatedAt + 2 }
        : projectA;
      await act(async () => {
        patch.resolve(persisted);
        await patch.promise;
      });

      act(() => notifyWorkspaceContextRefresh({ context: workspaceA }));
      await waitFor(() => {
        expect(screen.getByTestId('entry-project-project-a').textContent).toContain(expectedName);
      });
    },
  );

  it('keeps a newly created renamed project when the project route restores an older all snapshot', async () => {
    const context = workspaceContext('ws-1', 'wm-1');
    const olderProjects: Project[] = [
      {
        ...existingProject,
        id: 'project-old-a',
        name: 'Untitled A',
        workspaceId: context.workspaceId,
      },
      {
        ...existingProject,
        id: 'project-old-b',
        name: 'Untitled B',
        workspaceId: context.workspaceId,
      },
    ];
    const createdProject: Project = {
      ...freshProject,
      workspaceId: context.workspaceId,
    };
    mockedListProjects.mockResolvedValue(olderProjects);
    mockedCreateProject.mockResolvedValue({
      project: createdProject,
      conversationId: 'conv-new',
    });
    stubWorkspaceContext(context.workspaceId, context.workspaceMemberId);

    render(<App />);
    await screen.findByTestId('entry-project-project-old-a');

    // Project routes use the `all` projection. Reproduce the real browser
    // state where that projection predates the create performed on Home's
    // `recent` projection.
    writeProjectDisplaySnapshot({
      accountGeneration: currentWorkspaceAccountGeneration(),
      context,
      view: 'all',
    }, olderProjects);

    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    await screen.findByTestId('project-view');
    fireEvent.click(screen.getByRole('button', { name: 'Rename current project' }));
    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe('After local rename');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Back to tasks' }));
    await screen.findByTestId('entry-home-surface');
    expect(screen.getByTestId('entry-project-project-new').textContent).toContain(
      'After local rename',
    );
  });

  it('does not preserve a pending Workspace A project into Workspace B display snapshots', async () => {
    const workspaceA = workspaceContext('ws-a', 'wm-a');
    const workspaceB = workspaceContext('ws-b', 'wm-b');
    const workspaceAProject: Project = {
      ...freshProject,
      workspaceId: workspaceA.workspaceId,
    };
    const workspaceBProject: Project = {
      ...existingProject,
      id: 'project-workspace-b',
      name: 'Workspace B project',
      workspaceId: workspaceB.workspaceId,
    };
    mockedCreateProject.mockResolvedValue({
      project: workspaceAProject,
      conversationId: 'conv-new',
    });
    mockedListProjects.mockImplementation(async (options) =>
      options?.workspaceContext?.workspaceId === workspaceB.workspaceId
        ? [workspaceBProject]
        : []);
    stubWorkspaceContext(workspaceA.workspaceId, workspaceA.workspaceMemberId);

    render(<App />);
    await waitFor(() => expect(mockedListProjects).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    await screen.findByTestId('project-view');

    const accountGeneration = currentWorkspaceAccountGeneration();
    for (const view of ['recent', 'all'] as const) {
      writeProjectDisplaySnapshot({
        accountGeneration,
        context: workspaceB,
        view,
      }, [workspaceBProject]);
    }
    act(() => notifyWorkspaceContextRefresh({ context: workspaceB }));
    await waitFor(() => {
      expect(mockedListProjects.mock.calls.some(
        ([options]) => options?.workspaceContext?.workspaceId === workspaceB.workspaceId,
      )).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Back to tasks' }));
    await screen.findByTestId('entry-project-project-workspace-b');
    expect(screen.queryByTestId('entry-project-project-new')).toBeNull();
  });

  it('does not preserve a pending project across an account generation boundary', async () => {
    const context = workspaceContext('ws-1', 'wm-1');
    const createdProject: Project = {
      ...freshProject,
      workspaceId: context.workspaceId,
    };
    mockedListProjects.mockResolvedValue([]);
    mockedCreateProject.mockResolvedValue({
      project: createdProject,
      conversationId: 'conv-new',
    });
    stubWorkspaceContext(context.workspaceId, context.workspaceMemberId);

    render(<App />);
    await waitFor(() => expect(mockedListProjects).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    await screen.findByTestId('project-view');

    const previousGeneration = currentWorkspaceAccountGeneration();
    act(() => notifyWorkspaceContextRefresh());
    await waitFor(() => {
      expect(currentWorkspaceAccountGeneration()).toBeGreaterThan(previousGeneration);
    });
    const nextGeneration = currentWorkspaceAccountGeneration();

    await waitFor(() => {
      expect(readProjectDisplaySnapshot(projectDisplaySnapshotKey({
        accountGeneration: nextGeneration,
        context,
        view: 'all',
      }))?.projects.some((project) => project.id === createdProject.id)).toBe(false);
    });
  });

  it('projects a current-view rename into inactive Personal and Team snapshots', async () => {
    const context = workspaceContext('ws-1', 'wm-1');
    const scopedProject = {
      ...existingProject,
      workspaceId: context.workspaceId,
    };
    mockedListProjects.mockResolvedValue([scopedProject]);
    stubWorkspaceContext(context.workspaceId, context.workspaceMemberId);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Existing project' }));
    await screen.findByTestId('project-view');

    const accountGeneration = currentWorkspaceAccountGeneration();
    for (const view of ['drafts', 'team'] as const) {
      writeProjectDisplaySnapshot({ accountGeneration, context, view }, [scopedProject]);
    }

    fireEvent.click(screen.getByRole('button', { name: 'Rename current project' }));
    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe('After local rename');
    });

    for (const view of ['drafts', 'team'] as const) {
      expect(readProjectDisplaySnapshot(projectDisplaySnapshotKey({
        accountGeneration,
        context,
        view,
      }))).toMatchObject({
        projects: [{ id: scopedProject.id, name: 'After local rename' }],
        dirty: true,
      });
    }
  });

  it('keeps the other-owner catalog title in tabs after a stale local list refresh and project switch', async () => {
    window.history.replaceState(null, '', '/projects/project-shared');
    mockedListProjects.mockResolvedValue([{
      id: 'project-shared',
      name: '共享项目',
      skillId: null,
      designSystemId: null,
      workspaceId: 'ws-1',
      createdAt: 20,
      updatedAt: 999,
    }]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const pathname = new URL(String(input), 'http://d.local').pathname;
        if (pathname.endsWith('/workspace/directory')) {
          return {
            ok: true,
            json: async () => workspaceDirectoryFixture([
              workspaceContext('ws-1', 'wm-1'),
            ]),
          } as Response;
        }
        if (pathname.endsWith('/workspace/context')) {
          return {
            ok: true,
            json: async () => workspaceContextPayload('ws-1', 'wm-1'),
          } as Response;
        }
        if (pathname.endsWith('/workspace/projects/team')) {
          return {
            ok: true,
            json: async () => ({
              projects: [{
                projectId: 'project-shared',
                ownerMemberId: 'wm-owner',
                sharedAt: '2026-07-27T00:00:00.000Z',
                name: 'Catalog rename',
                updatedAt: 42,
              }],
            }),
          } as Response;
        }
        return {
          ok: true,
          json: async () => ({}),
        } as Response;
      }),
    );

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('project-title').textContent).toBe('Catalog rename');
      expect(screen.getByTestId('project-authoritative-title').textContent).toBe('Catalog rename');
      expect(screen.getByTestId('project-workspace-id').textContent).toBe('ws-1');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Refresh projects' }));
    await waitFor(() => {
      expect(screen.getByTestId('workspace-tab-name-project-shared').textContent).toBe('Catalog rename');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Back to tasks' }));
    await screen.findByTestId('entry-home-surface');
    expect(screen.getByTestId('workspace-tab-name-project-shared').textContent).toBe('Catalog rename');
  });

  it('passes the active project persisted Workspace to the tab switch guard', async () => {
    stubWorkspaceContext('ws-1', 'wm-1');
    mockedListProjects.mockResolvedValue([{
      ...existingProject,
      workspaceId: 'ws-1',
    }]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Existing project' }));

    await waitFor(() => {
      expect(screen.getByTestId('workspace-tabs-active-project-workspace').textContent).toBe(
        'ws-1',
      );
    });
  });

  it('owns one AMR auth continuation above ProjectView and clears it after consume, cancel, or route exit', async () => {
    stubWorkspaceContext('ws-1', 'wm-1');
    mockedListProjects.mockResolvedValue([{
      ...existingProject,
      workspaceId: 'ws-1',
    }]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Existing project' }));
    await screen.findByTestId('project-view');

    fireEvent.click(screen.getByRole('button', { name: 'Arm auth continuation' }));
    await waitFor(() => {
      expect(screen.getByTestId('project-auth-continuation').textContent).toBe(
        'assistant-auth-failure',
      );
    });

    const refreshedIdentity = deferred<void>();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const pathname = new URL(String(input), 'http://d.local').pathname;
        if (
          pathname.endsWith('/workspace/directory')
          || pathname.endsWith('/workspace/context')
        ) {
          await refreshedIdentity.promise;
        }
        return {
          ok: true,
          json: async () =>
            pathname.endsWith('/workspace/directory')
              ? workspaceDirectoryFixture([workspaceContext('ws-1', 'wm-1')])
              : pathname.endsWith('/workspace/context')
                ? workspaceContextPayload('ws-1', 'wm-1')
                : {},
        } as Response;
      }),
    );
    act(() => notifyWorkspaceContextRefresh());
    await waitFor(() => expect(screen.queryByTestId('project-view')).toBeNull());
    await act(async () => {
      refreshedIdentity.resolve();
      await refreshedIdentity.promise;
    });
    await waitFor(() => {
      expect(screen.getByTestId('project-auth-continuation').textContent).toBe(
        'assistant-auth-failure',
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Consume auth continuation' }));
    await waitFor(() => {
      expect(screen.getByTestId('project-auth-continuation').textContent).toBe('none');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Arm auth continuation' }));
    await waitFor(() => {
      expect(screen.getByTestId('project-auth-continuation').textContent).toBe(
        'assistant-auth-failure',
      );
    });
    act(() => notifyAmrLoginStatusChanged('login-canceled'));
    await waitFor(() => {
      expect(screen.getByTestId('project-auth-continuation').textContent).toBe('none');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Arm auth continuation' }));
    await waitFor(() => {
      expect(screen.getByTestId('project-auth-continuation').textContent).toBe(
        'assistant-auth-failure',
      );
    });
    fireEvent.click(screen.getByRole('button', { name: 'Back to tasks' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open Existing project' }));
    await waitFor(() => {
      expect(screen.getByTestId('project-auth-continuation').textContent).toBe('none');
    });
  });

  it('preserves an exact retry through Settings and returns to its project after sign-in', async () => {
    mockedListProjects.mockResolvedValue([{
      ...existingProject,
      workspaceId: 'ws-1',
    }]);
    let loginStatus: VelaLoginStatus = {
      loggedIn: false,
      profile: 'test',
      user: null,
      configPath: '',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const pathname = new URL(String(input), 'http://d.local').pathname;
        return {
          ok: true,
          json: async () =>
            pathname.endsWith('/workspace/directory')
              ? workspaceDirectoryFixture([workspaceContext('ws-1', 'wm-1')])
              : pathname.endsWith('/workspace/context')
                ? workspaceContextPayload('ws-1', 'wm-1')
                : pathname.endsWith('/integrations/vela/status')
                  ? loginStatus
                  : {},
        } as Response;
      }),
    );

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Existing project' }));
    await screen.findByTestId('project-view');

    fireEvent.click(screen.getByRole('button', { name: 'Authorize in settings' }));
    await screen.findByTestId('settings-surface');
    expect(window.location.pathname).toBe('/settings');

    loginStatus = {
      loggedIn: true,
      profile: 'test',
      user: { id: 'account-a', email: 'account-a@example.com', plan: 'free' },
      configPath: '',
    };
    act(() => notifyAmrLoginStatusChanged());

    await waitFor(() => {
      expect(window.location.pathname).toBe('/projects/project-existing/conversations/conv-auth');
      expect(screen.getByTestId('project-auth-continuation').textContent).toBe(
        'assistant-auth-failure',
      );
    });
  });

  it('returns from full-page Settings to the exact project conversation and file route', async () => {
    window.history.replaceState(
      null,
      '',
      '/projects/project-existing/conversations/conv-exact/files/nested%2Fartifact.html',
    );
    stubWorkspaceContext('ws-1', 'wm-1');
    mockedListProjects.mockResolvedValue([{
      ...existingProject,
      workspaceId: 'ws-1',
    }]);

    render(<App />);
    await screen.findByTestId('project-view');

    fireEvent.click(screen.getByRole('button', { name: 'Open settings from project' }));
    await screen.findByTestId('settings-surface');
    expect(window.location.pathname).toBe('/settings');

    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));

    await waitFor(() => {
      expect(window.location.pathname).toBe(
        '/projects/project-existing/conversations/conv-exact/files/nested/artifact.html',
      );
      expect(screen.getByTestId('project-route-conversation').textContent).toBe('conv-exact');
    });
  });

  it('returns home when full-page Settings was opened from home', async () => {
    mockedListProjects.mockResolvedValue([]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open settings from home' }));
    await screen.findByTestId('settings-surface');

    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));

    await waitFor(() => {
      expect(window.location.pathname).toBe('/home');
      expect(screen.getByTestId('entry-home-surface')).toBeTruthy();
    });
  });

  it('fails closed instead of reopening a project after the Settings workspace changes', async () => {
    window.history.replaceState(
      null,
      '',
      '/projects/project-existing/conversations/conv-exact',
    );
    mockedListProjects.mockResolvedValue([{
      ...existingProject,
      workspaceId: 'ws-1',
    }]);
    const loginStatus: VelaLoginStatus = {
      loggedIn: true,
      profile: 'test',
      user: { id: 'account-a', email: 'account-a@example.com', plan: 'free' },
      configPath: '',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const pathname = new URL(String(input), 'http://d.local').pathname;
        return {
          ok: true,
          json: async () =>
            pathname.endsWith('/workspace/directory')
              ? workspaceDirectoryFixture([
                  workspaceContext('ws-1', 'wm-1'),
                  workspaceContext('ws-2', 'wm-2'),
                ])
              : pathname.endsWith('/workspace/context')
                ? workspaceContextPayload('ws-1', 'wm-1')
                : pathname.endsWith('/integrations/vela/status')
                  ? loginStatus
                  : {},
        } as Response;
      }),
    );

    render(<App />);
    await screen.findByTestId('project-view');
    fireEvent.click(screen.getByRole('button', { name: 'Open settings from project' }));
    await screen.findByTestId('settings-surface');

    act(() => {
      notifyWorkspaceContextRefresh({
        context: workspaceContext('ws-2', 'wm-2'),
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));

    await waitFor(() => {
      expect(window.location.pathname).toBe('/home');
      expect(screen.getByTestId('entry-home-surface')).toBeTruthy();
    });
  });

});
