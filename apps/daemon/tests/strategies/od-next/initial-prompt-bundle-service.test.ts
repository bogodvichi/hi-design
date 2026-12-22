import { describe, expect, it, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';

import {
  DEVELOPMENT_PREVIEW_TAB_ID,
  OD_NEXT_BUNDLE_ECHO_GUARD_V2,
  type OdNextPromptBundleHeadV2,
  type OdNextPromptBundleRecipeIdentityV2,
} from '@open-design/contracts';
import type { ProjectMetadata } from '@open-design/contracts';

import { createOdNextInitialPromptBundleService } from '../../../src/strategies/od-next/initial-prompt-bundle-service.js';
import { createEmptyFrozenSkillPackage } from '../../../src/strategies/od-next/frozen-skill-package.js';
import type { RuntimeAgentDef } from '../../../src/runtimes/types.js';

vi.mock('../../../src/strategies/od-next/task-input-snapshot.js', () => ({
  loadOdNextTaskInputSnapshot: () => ({
    taskConfigText: '{"task":"configuration"}',
    requestInputText: '{"request":"input"}',
    taskType: 'prototype',
    attachmentFactsText: '',
    workspaceInputFactsText: '',
    attachmentReferences: [],
    attachmentPaths: [],
    imagePaths: [],
    snapshotDir: '',
    files: [],
  }),
}));

vi.mock('../../../src/git-workspace.js', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('../../../src/git-workspace.js')
  >();
  return {
    ...actual,
    ensureProjectGitRuntimeCheckout: vi.fn(async (input: {
      onReady?: (runnerRoot: string, taskRoot: string) => Promise<void>;
    }) => {
      await input.onReady?.('/mock-git-runtime', '/mock-task');
      return '/mock-git-runtime';
    }),
    prepareProjectGitWorktree: vi.fn(
      async (): Promise<PrepareProjectGitWorktreeResult> => ({
        gitDir: '/mock-task/.git',
        worktreeRoot: '/mock-task',
        targetDir: '/mock-task',
        branch: 'release/1.2',
        selectedBranch: 'release/1.2',
        worktreeCreated: true,
      }),
    ),
  };
});

import {
  ensureProjectGitRuntimeCheckout,
  prepareProjectGitWorktree,
  type PrepareProjectGitWorktreeResult,
} from '../../../src/git-workspace.js';

const mockedEnsureProjectGitRuntimeCheckout = vi.mocked(ensureProjectGitRuntimeCheckout);
const mockedPrepareProjectGitWorktree = vi.mocked(prepareProjectGitWorktree);

describe('OD Next initial prompt bundle service', () => {
  it('preserves the task worktree context and injects the development contract into the request bundle', async () => {
    const dataRoot = os.tmpdir();
    const projectId = 'project-1';
    const repositoryUrl = 'https://gitlab.example.com/team/server.git';
    const branch = 'release/1.2';
    const metadata = {
      kind: 'prototype',
      defaultGitBranch: {
        repositoryUrl,
        branch,
        gitRefId: 'e356d5ed-1c14-4bc6-a755-30e090d96ea5',
      },
    } as ProjectMetadata;
    const snapshotDescriptor = {
      taskExecutionId: 'hint-task',
      snapshotDir: '',
      manifestSha256: '0'.repeat(64),
    };
    const agentDef = {
      id: 'hint-agent',
      name: 'Hint agent',
      bin: 'hint-agent',
      versionArgs: ['--version'],
      fallbackModels: [],
      buildArgs: () => [],
      streamFormat: 'plain',
    } as RuntimeAgentDef;
    const recipeIdentity: OdNextPromptBundleRecipeIdentityV2 = {
      recipe: 'od-next-plan-build-v2',
      strategyId: 'od-next-strategy',
      strategyVersion: '2.0.0',
      appliedSnapshot: 'snapshot-1',
      taskProfileVersion: '2.0.0',
    };
    const bundleHead: OdNextPromptBundleHeadV2 = {
      coreSystemPrompt: {
        executionBoundary: 'execution boundary',
        nativeExecution: { profile: 'filesystem', body: 'native execution' },
        discoveryAndPlanningSurface: 'planning surface',
        coreStrategy: 'core strategy',
        outputContract: 'output contract',
        echoGuard: OD_NEXT_BUNDLE_ECHO_GUARD_V2,
      },
      sessionSkills: {
        generalOrchestrationSkill: {
          skillName: 'od-next-orchestration',
          body: 'orchestration',
        },
        taskTypeSkill: { skillName: 'prototype', body: 'prototype skill' },
      },
      activeStages: [
        { name: 'production', atoms: [{ name: 'deliver' }] },
      ],
    };
    const db = {
      transaction: (work: () => unknown) => ({ immediate: work }),
      prepare: () => ({
        run: () => ({ changes: 1 }),
        get: () => ({
          id: projectId,
          name: 'Pinned project',
          metadataJson: JSON.stringify(metadata),
          createdAt: 1,
          updatedAt: 1,
        }),
      }),
    } as never;
    const releaseGitRuntimeRoot = vi.fn(async () => undefined);
    const syncGitRuntime = vi.fn(async () => undefined);
    const gitRuntimeMirror = {
      syncNow: vi.fn(async () => undefined),
      suspend: vi.fn(async () => undefined),
      resume: vi.fn(async () => undefined),
    };
    const service = createOdNextInitialPromptBundleService({
      db,
      projectsDir: dataRoot,
      runtimeDataDir: dataRoot,
      daemonUrl: 'http://127.0.0.1:1',
      sandboxEnabled: true,
      getAgentDef: () => agentDef,
      createAgentRuntimeToolPrompt: () => '',
      composeDaemonSystemPrompt: async () => ({
        prompt: '',
        odNextBundleHead: bundleHead,
        odNextRecipeIdentity: recipeIdentity,
        odNextStableContextPrompt: '',
      }),
      releaseGitRuntimeRoot,
      syncGitRuntime,
      gitRuntimeMirror,
    });

    const prepared = await service({
      meta: {
        agentId: 'hint-agent',
        message: 'Fix the login page on the pinned repository branch.',
        developmentAction: 'build',
        sessionMode: 'design',
        projectId,
        conversationId: 'conversation-1',
        appliedPluginSnapshotId: 'snapshot-1',
        context: null,
      },
      frozenSkillPackage: createEmptyFrozenSkillPackage(),
      taskInputSnapshot: snapshotDescriptor,
    });

    expect(prepared.text).not.toContain('Pinned Git workspace (hidden project rule):');
    expect(prepared.text).toContain('prompt-preview');
    expect(prepared.text).toContain('same build attempt and build ID workflow');
    expect(prepared.text).toContain('prompt-build');
    expect(prepared.text).not.toContain('begin-build');
    expect(prepared.text).toContain('Your current working directory is the task repository root for project "project-1".');
    expect(prepared.text).toContain('Offline HTML deliverables outside the task directory');
    expect(prepared.text).not.toContain(JSON.stringify(
      path.join(dataRoot, 'gitlabs', 'e356d5ed-1c14-4bc6-a755-30e090d96ea5'),
    ));
    expect(mockedPrepareProjectGitWorktree).toHaveBeenCalledWith(expect.objectContaining({
      projectId,
      projectsRoot: dataRoot,
      preserveExistingFiles: true,
    }));
    expect(mockedEnsureProjectGitRuntimeCheckout).toHaveBeenCalledWith(expect.objectContaining({
      projectId,
      projectsRoot: dataRoot,
      dataDir: dataRoot,
      refreshToOrigin: true,
      mirror: gitRuntimeMirror,
      onReady: expect.any(Function),
      onStale: expect.any(Function),
    }));
    expect(syncGitRuntime).toHaveBeenCalledWith('/mock-task', '/mock-git-runtime');
    expect(releaseGitRuntimeRoot).not.toHaveBeenCalled();

    mockedPrepareProjectGitWorktree.mockClear();
    mockedEnsureProjectGitRuntimeCheckout.mockClear();
    const resumedEdit = await service({
      meta: {
        agentId: 'hint-agent',
        message: '继续修改',
        currentPrompt: '继续修改',
        projectId,
        conversationId: 'conversation-1',
        appliedPluginSnapshotId: 'snapshot-1',
        context: { workspaceItems: [{
          id: 'preview', kind: 'browser', label: '工程预览',
          tabId: DEVELOPMENT_PREVIEW_TAB_ID, url: 'http://127.0.0.1:5173/',
        }] },
      },
      frozenSkillPackage: createEmptyFrozenSkillPackage(),
      taskInputSnapshot: snapshotDescriptor,
    });

    expect(mockedPrepareProjectGitWorktree).toHaveBeenCalledOnce();
    expect(mockedEnsureProjectGitRuntimeCheckout).not.toHaveBeenCalled();
    expect(resumedEdit.text).toContain('Managed Git workspace rule');

    mockedPrepareProjectGitWorktree.mockClear();
    mockedEnsureProjectGitRuntimeCheckout.mockClear();
    const conversational = await service({
      meta: {
        agentId: 'hint-agent',
        message: '你好',
        sessionMode: 'plan',
        projectId,
        conversationId: 'conversation-1',
        appliedPluginSnapshotId: 'snapshot-1',
        context: null,
      },
      frozenSkillPackage: createEmptyFrozenSkillPackage(),
      taskInputSnapshot: snapshotDescriptor,
    });

    expect(mockedPrepareProjectGitWorktree).not.toHaveBeenCalled();
    expect(mockedEnsureProjectGitRuntimeCheckout).not.toHaveBeenCalled();
    expect(conversational.text).toContain('Managed Git binding rule');
    expect(conversational.text).toContain('This request is conversation-only');
    expect(conversational.text).not.toContain('Managed Git workspace rule');
  });

  it('keeps worktree preparation independent from a failed preview runner checkout', async () => {
    const dataRoot = os.tmpdir();
    const projectId = 'project-runner-failure';
    const metadata = {
      kind: 'prototype',
      defaultGitBranch: {
        repositoryUrl: 'https://gitlab.example.com/team/server.git',
        branch: 'release/1.2',
      },
    } as ProjectMetadata;
    const db = {
      transaction: (work: () => unknown) => ({ immediate: work }),
      prepare: () => ({
        run: () => ({ changes: 1 }),
        get: () => ({
          id: projectId,
          name: 'Runner failure project',
          metadataJson: JSON.stringify(metadata),
          createdAt: 1,
          updatedAt: 1,
        }),
      }),
    } as never;
    const service = createOdNextInitialPromptBundleService({
      db,
      projectsDir: dataRoot,
      runtimeDataDir: dataRoot,
      daemonUrl: 'http://127.0.0.1:1',
      sandboxEnabled: true,
      getAgentDef: () => ({
        id: 'hint-agent',
        name: 'Hint agent',
        bin: 'hint-agent',
        versionArgs: ['--version'],
        fallbackModels: [],
        buildArgs: () => [],
        streamFormat: 'plain',
      } as RuntimeAgentDef),
      createAgentRuntimeToolPrompt: () => '',
      composeDaemonSystemPrompt: async () => ({ prompt: '' }),
    });
    mockedPrepareProjectGitWorktree.mockClear();
    mockedEnsureProjectGitRuntimeCheckout.mockClear();
    mockedEnsureProjectGitRuntimeCheckout.mockRejectedValueOnce(
      new Error('runner checkout failed'),
    );

    await expect(service({
      meta: {
        agentId: 'hint-agent',
        message: '修改登录页源码',
        developmentAction: 'preview',
        sessionMode: 'design',
        projectId,
        conversationId: 'conversation-runner-failure',
        context: null,
      },
      frozenSkillPackage: createEmptyFrozenSkillPackage(),
      taskInputSnapshot: {
        taskExecutionId: 'runner-failure-task',
        snapshotDir: '',
        manifestSha256: '0'.repeat(64),
      },
    })).rejects.toThrow('runner checkout failed');

    expect(mockedPrepareProjectGitWorktree).toHaveBeenCalledOnce();
    expect(mockedEnsureProjectGitRuntimeCheckout).toHaveBeenCalledOnce();
  });
});
