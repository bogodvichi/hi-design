import { afterAll, describe, expect, it, vi } from 'vitest';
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
  it('injects the pinned Git workspace rule into the request run context', async () => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'od-next-git-hint-'));
    temporaryRoots.push(dataRoot);
    const projectId = 'project-1';
    const metadata = {
      kind: 'prototype',
      defaultGitBranch: {
        repositoryUrl: 'https://example.com/team/repo.git',
        branch: 'release/1.2',
        gitRefId: '42',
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
      prepare: () => ({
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
        appliedPluginSnapshotId: 'snapshot-1',
        context: null,
      },
      frozenSkillPackage: createEmptyFrozenSkillPackage(),
      taskInputSnapshot: snapshotDescriptor,
    });

    expect(prepared.text).toContain('Pinned Git workspace (hidden project rule):');
    expect(prepared.text).toContain('release/1.2');
    expect(prepared.text).toContain(JSON.stringify(
      path.join(dataRoot, 'gitlabs', '42'),
    ));
    expect(prepared.text).toContain('highest-priority repository context');
    expect(prepared.text).toMatch(
      /<run_context>[\s\S]*Pinned Git workspace \(hidden project rule\):[\s\S]*<\/run_context>/,
    );
  });
});
