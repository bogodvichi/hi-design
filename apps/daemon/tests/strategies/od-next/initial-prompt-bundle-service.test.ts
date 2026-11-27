import { afterAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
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

const temporaryRoots: string[] = [];

afterAll(() => {
  for (const root of temporaryRoots) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('OD Next initial prompt bundle service', () => {
  it('preserves the task worktree context and injects the development contract into the request bundle', async () => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'od-next-git-hint-'));
    temporaryRoots.push(dataRoot);
    const projectId = 'project-1';
    const repositoryUrl = path.join(dataRoot, 'fixture-repository');
    const branch = 'release/1.2';
    execFileSync('git', ['init', '-b', branch, repositoryUrl], { windowsHide: true });
    execFileSync('git', ['-c', 'user.name=Test User', '-c', 'user.email=test@example.com',
      'commit', '--allow-empty', '-m', 'Fixture'], { cwd: repositoryUrl, windowsHide: true });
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
    });

    const prepared = await service({
      meta: {
        agentId: 'hint-agent',
        message: 'Use the pinned repository branch.',
        projectId,
        conversationId: 'conversation-1',
        appliedPluginSnapshotId: 'snapshot-1',
        context: null,
      },
      frozenSkillPackage: createEmptyFrozenSkillPackage(),
      taskInputSnapshot: snapshotDescriptor,
    });

    expect(prepared.text).not.toContain('Pinned Git workspace (hidden project rule):');
    expect(prepared.text).toContain('Platform preview and compiled delivery contract');
    expect(prepared.text).toContain('attach-preview');
    expect(prepared.text).toContain('begin-build');
    expect(prepared.text).toContain('Your current working directory is the task repository root for project "project-1".');
    expect(prepared.text).not.toContain(JSON.stringify(
      path.join(dataRoot, 'gitlabs', 'e356d5ed-1c14-4bc6-a755-30e090d96ea5'),
    ));
  });
});
