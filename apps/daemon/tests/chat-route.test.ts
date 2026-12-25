import type http from 'node:http';
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { DEVELOPMENT_PREVIEW_TAB_ID, RUN_STOPPED_BUILD_ERROR } from '@open-design/contracts';
import type { ChatRunCreateRequest, ChatRunCreateResponse, ConversationResponse, CreateLinkedDirAccessRequestResponse, CreateProjectResponse, LinkedFilePreviewResponse, ProjectMetadata } from '@open-design/contracts';
import {
  bufferedAntigravityGeminiFirstTokenAt,
  composeLiveInstructionPrompt,
  describeStablePromptCache,
  designSystemIdFromPluginSnapshot,
  resolveChatExtraAllowedDirs,
  resolveEffectiveDesignSystemSelection,
  resolveResearchCommandContract,
  startServer,
} from '../src/server.js';
import { skillCwdAliasSegment } from '../src/cwd-aliases.js';
import { gitContextRunnerPath } from '../src/git-cache-paths.js';
import { getAgentDef } from '../src/agents.js';
import { readAppConfig, writeAppConfig } from '../src/app-config.js';
import { readMemoryConfig, writeMemoryConfig } from '../src/memory.js';
import {
  ensureWorkspaceProject,
  ensureWorkspaceResource,
  getProject,
  updateProject,
  upsertMessage,
} from '../src/db.js';
import { teamResourceWorkspaceRoot } from '../src/collab/team-resource-materialization.js';
import { workspaceTeamDesignSystemBindingResourceId } from '../src/design-systems/workspace-team-binding.js';
import * as representativePage from '../src/browser/representative-page.js';
import * as browserOpen from '../src/browser/browser-open.js';

const FAKE_VELA_FIXTURE = resolve(process.cwd(), 'tests', 'fixtures', 'fake-vela.mjs');

// This repo ships no bundled skill catalogue, so composition tests install
// their own entries under the daemon's user-skills root (`<OD_DATA_DIR>/skills`)
// and assert against the exact bodies below.
const FAQ_PAGE_SKILL_MD = `---
name: faq-page
description: FAQ page fixture skill.
---

# FAQ Page Skill

Draft an FAQ page with category filtering.
`;

const RELEASE_NOTES_SKILL_MD = `---
name: release-notes-one-pager
description: Release notes fixture skill.
---

# Release notes one-pager

Read references/checklist.md before drafting.
`;

const RELEASE_NOTES_CHECKLIST = '# Release notes checklist\n\n- Lead with the user-visible change.\n';

const SWISS_SKILL_MD = `---
name: swiss-creative-mode-template
description: Swiss creative mode fixture skill.
---

# Swiss creative mode template

Read references/checklist.md before drafting.
`;

const SWISS_CHECKLIST = '# Swiss checklist\n\n- Lock every slide to the grid.\n';

const DECK_SKILL_MD = `---
name: open-design-landing-deck
description: Brand-story deck fixture skill.
od:
  mode: deck
---

# open-design-landing-deck

Seed the deck from assets/template.html and keep its slide structure.
`;

const IMAGEGEN_SKILL_MD = `---
name: imagegen
description: Image generation fixture skill.
od:
  mode: image
---

# imagegen

Generate project images through the media dispatcher.
`;

const LANDING_SKILL_MD = `---
name: open-design-landing
description: Landing page fixture skill.
---

# open-design-landing

Build the landing page from the editorial collage system.
`;

async function withFakeAgent<T>(
  binName: string,
  script: string,
  run: () => Promise<T>,
): Promise<T> {
  const dir = await fsp.mkdtemp(join(tmpdir(), 'od-chat-route-bin-'));
  const oldPath = process.env.PATH;
  try {
    if (process.platform === 'win32') {
      const runner = join(dir, `${binName}-test-runner.cjs`);
      await fsp.writeFile(runner, script);
      await fsp.writeFile(
        join(dir, `${binName}.cmd`),
        `@echo off\r\nnode "${runner}" %*\r\n`,
      );
    } else {
      const bin = join(dir, binName);
      await fsp.writeFile(bin, `#!/usr/bin/env node\n${script}`);
      await fsp.chmod(bin, 0o755);
    }
    process.env.PATH = `${dir}${delimiter}${oldPath ?? ''}`;
    return await run();
  } finally {
    process.env.PATH = oldPath;
    killProcessesUsingPath(dir);
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

function killProcessesUsingPath(pathFragment: string): void {
  if (process.platform === 'win32') return;
  let output = '';
  try {
    output = execFileSync('pgrep', ['-f', pathFragment], { encoding: 'utf8' });
  } catch {
    return;
  }
  for (const line of output.split('\n')) {
    const pid = Number(line.trim());
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  }
}

describe('/api/chat', () => {
  let server: http.Server;
  let baseUrl: string;
  let originalMemoryConfig: Awaited<ReturnType<typeof readMemoryConfig>> | null = null;
  const originalPath = process.env.PATH;
  const originalAgentHome = process.env.OD_AGENT_HOME;
  const tempDirs: string[] = [];
  const fixtureSkillDirs: string[] = [];

  async function installFixtureSkill(id: string, files: Record<string, string>): Promise<string> {
    const dataDir = process.env.OD_DATA_DIR;
    if (!dataDir) {
      throw new Error('OD_DATA_DIR is required for fixture skill tests');
    }
    const dir = resolve(dataDir, 'skills', id);
    await fsp.rm(dir, { recursive: true, force: true });
    for (const [relativePath, content] of Object.entries(files)) {
      const target = resolve(dir, relativePath);
      await fsp.mkdir(dirname(target), { recursive: true });
      await fsp.writeFile(target, content, 'utf8');
    }
    fixtureSkillDirs.push(dir);
    return dir;
  }

  function runGitFixture(args: readonly string[], cwd: string): string {
    return execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8' }).trim();
  }

  function makeLocalGitRemoteFixture(): string {
    const root = mkdtempSync(join(tmpdir(), 'od-chat-route-git-'));
    tempDirs.push(root);
    const seedDir = join(root, 'seed');
    const remoteDir = join(root, 'remote.git');
    mkdirSync(seedDir, { recursive: true });
    runGitFixture(['init', '-b', 'main'], seedDir);
    runGitFixture(['config', 'user.name', 'Test User'], seedDir);
    runGitFixture(['config', 'user.email', 'test@example.com'], seedDir);
    writeFileSync(join(seedDir, 'README.md'), 'main\n', 'utf8');
    runGitFixture(['add', 'README.md'], seedDir);
    runGitFixture(['commit', '-m', 'initial'], seedDir);
    mkdirSync(remoteDir, { recursive: true });
    runGitFixture(['init', '--bare', '-b', 'main', remoteDir], root);
    runGitFixture(['remote', 'add', 'origin', remoteDir], seedDir);
    runGitFixture(['push', 'origin', 'main:refs/heads/main'], seedDir);
    return remoteDir;
  }

  async function createProjectWithGitWorktreeStateFixture(
    repositoryUrl: string,
    worktreeState: 'pending' | 'switching',
  ): Promise<string> {
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for Git worktree diagnostic tests');
    }
    const projectId = `proj-${randomUUID()}`;
    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'Git worktree diagnostic fixture' }),
    });
    expect(createProjectResponse.ok).toBe(true);

    const metadata: ProjectMetadata = {
      kind: 'prototype',
      skipDiscoveryBrief: true,
      defaultGitBranch: {
        repositoryUrl,
        branch: 'main',
        worktreeState,
      },
    };
    const sqlite = new Database(resolve(process.env.OD_DATA_DIR, 'app.sqlite'));
    try {
      updateProject(sqlite as never, projectId, { metadata });
    } finally {
      sqlite.close();
    }
    return projectId;
  }

  async function conversationTurnFixture(
    projectId: string,
    { message, skillIds, commentAttachments }: Pick<ChatRunCreateRequest, 'message' | 'skillIds' | 'commentAttachments'>,
  ) {
    const response = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`);
    expect(response.ok).toBe(true);
    const { conversations } = await response.json() as { conversations: Array<{ id: string }> };
    const conversationId = conversations[0]!.id;
    const userMessageId = randomUUID();
    // The client retries with the same conversation and user turn, and new run and assistant IDs.
    return async () => {
      const request: ChatRunCreateRequest = {
        agentId: 'opencode',
        projectId,
        conversationId,
        userMessageId,
        assistantMessageId: randomUUID(),
        clientRequestId: randomUUID(),
        currentPrompt: message,
        message,
        ...(commentAttachments ? { commentAttachments } : {}),
        ...(skillIds ? { skillIds } : {}),
      };
      const started = await fetch(`${baseUrl}/api/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      });
      expect(started.status).toBe(202);
      const { runId } = await started.json() as ChatRunCreateResponse;
      const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`);
      expect(eventsResponse.ok).toBe(true);
      const events = await eventsResponse.text();
      const finished = await fetch(`${baseUrl}/api/runs/${runId}`);
      expect(finished.ok).toBe(true);
      const { status } = await finished.json() as { status: string };
      return { status, events };
    };
  }

  function worktreeInitializationPhases(events: string): string[] {
    return events
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice('data: '.length)) as {
        type?: string;
        phase?: string;
      })
      .filter((payload) => payload.type === 'project_git_worktree_initialization')
      .map((payload) => payload.phase ?? 'missing');
  }

  async function createPersonalWorkspaceBoundProjectFixture(label: string) {
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for AMR Workspace scope tests');
    }
    const projectId = `proj-${randomUUID()}`;
    const workspaceId = `personal-ws-${randomUUID()}`;
    const workspaceMemberId = `personal-member-${randomUUID()}`;
    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: label }),
    });
    expect(createProjectResponse.ok).toBe(true);

    const sqlite = new Database(resolve(process.env.OD_DATA_DIR, 'app.sqlite'));
    try {
      ensureWorkspaceProject(sqlite as never, {
        projectId,
        workspaceId,
        visibility: 'personal',
        createdByWorkspaceMemberId: workspaceMemberId,
      });
    } finally {
      sqlite.close();
    }

    return {
      projectId,
      headers: {
        'x-od-workspace-id': workspaceId,
        'x-od-workspace-member-id': workspaceMemberId,
        'x-od-workspace-type': 'personal',
        'x-od-workspace-role': 'owner',
      },
    };
  }

  async function createPluginFixture(args: {
    pluginId: string;
    dirName: string;
    localSkillPath?: string;
  }): Promise<string> {
    const root = await fsp.mkdtemp(join(tmpdir(), 'od-plugin-fixture-'));
    tempDirs.push(root);
    const fixtureDir = resolve(root, args.dirName);
    const baseFixtureDir = resolve(
      process.cwd(),
      'tests',
      'fixtures',
      'plugin-fixtures',
      'sample-plugin',
    );
    await fsp.cp(baseFixtureDir, fixtureDir, { recursive: true });
    const manifestPath = resolve(fixtureDir, 'open-design.json');
    const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8')) as {
      name: string;
      title: string;
      od?: { context?: { skills?: Array<{ ref?: string; path?: string }> } };
    };
    manifest.name = args.pluginId;
    manifest.title = args.pluginId;
    if (args.localSkillPath) {
      manifest.od ??= {};
      manifest.od.context ??= {};
      manifest.od.context.skills = [{ path: args.localSkillPath }];
    }
    await fsp.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    return fixtureDir;
  }

  beforeAll(async () => {
    if (process.env.OD_DATA_DIR) {
      originalMemoryConfig = await readMemoryConfig(process.env.OD_DATA_DIR);
      await writeMemoryConfig(process.env.OD_DATA_DIR, {
        enabled: false,
        extraction: null,
      });
    }
    const started = await startServer({
      port: 0,
      returnServer: true,
    }) as {
      url: string;
      server: http.Server;
    };
    baseUrl = started.url;
    server = started.server;
  });

  afterEach(() => {
    if (originalPath == null) {
      delete process.env.PATH;
    } else {
      process.env.PATH = originalPath;
    }
    if (originalAgentHome == null) {
      delete process.env.OD_AGENT_HOME;
    } else {
      process.env.OD_AGENT_HOME = originalAgentHome;
    }
  });

  afterAll(async () => {
    for (const dir of fixtureSkillDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (process.env.OD_DATA_DIR && originalMemoryConfig) {
      await writeMemoryConfig(process.env.OD_DATA_DIR, {
        enabled: originalMemoryConfig.enabled,
        extraction: originalMemoryConfig.extraction,
      });
    }
  });

  it('does not reference an out-of-scope response while starting a run', async () => {
    process.env.PATH = '';
    const emptyAgentHome = mkdtempSync(join(tmpdir(), 'od-empty-agent-home-'));
    tempDirs.push(emptyAgentHome);
    process.env.OD_AGENT_HOME = emptyAgentHome;

    const response = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: 'claude',
        message: 'hello',
      }),
    });
    const body = await response.text();

    expect(response.ok).toBe(true);
    expect(body).not.toContain('res is not defined');
    expect(body).toContain('AGENT_UNAVAILABLE');
  });

  it('keeps serving when delivered-session persistence has no conversation row', async () => {
    const conversationId = `missing-conversation-${randomUUID()}`;

    await withFakeAgent(
      'opencode',
      `
console.log(JSON.stringify({ type: 'step_start', sessionID: 'missing-conversation-session' }));
console.log(JSON.stringify({
  type: 'text',
  sessionID: 'missing-conversation-session',
  part: { text: '<question-form id="discovery">{"questions":[{"id":"style","label":"Style?"}]}</question-form>' },
}));
console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
process.exit(0);
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            conversationId,
            message: 'ask for clarification',
          }),
        });
        const body = await response.text();
        expect(response.ok).toBe(true);
        expect(body).toContain('<question-form');
        expect(body).toContain('"status":"succeeded"');

        const healthResponse = await fetch(`${baseUrl}/api/health`);
        expect(healthResponse.status).toBe(200);
      },
    );
  });

  it('marks json stream runs failed when an error frame exits with code 0', async () => {
    const conversationId = `conv-${randomUUID()}`;

    await withFakeAgent(
      'opencode',
      `
console.log(JSON.stringify({
  type: 'error',
  error: { message: 'model not found: fake-opencode-model' },
}));
process.exit(0);
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            conversationId,
            message: 'hello',
          }),
        });
        const body = await response.text();

        expect(response.ok).toBe(true);
        expect(body).toContain('AGENT_EXECUTION_FAILED');
        expect(body).toContain('model not found: fake-opencode-model');
        expect(body).toContain('"status":"failed"');
        expect(body).not.toContain('"status":"succeeded"');

        const runsResponse = await fetch(
          `${baseUrl}/api/runs?conversationId=${encodeURIComponent(conversationId)}`,
        );
        const runsBody = (await runsResponse.json()) as {
          runs: Array<{ conversationId: string | null; status: string; exitCode: number | null }>;
        };

        expect(runsBody.runs).toHaveLength(1);
        expect(runsBody.runs[0]).toMatchObject({
          conversationId,
          status: 'failed',
          exitCode: 1,
        });
      },
    );
  });

  it('marks OpenCode tool-only runs failed when no assistant output is produced', async () => {
    const conversationId = `conv-${randomUUID()}`;

    await withFakeAgent(
      'opencode',
      `
console.log(JSON.stringify({ type: 'step_start', sessionID: 'opencode-tool-only-session' }));
console.log(JSON.stringify({
  type: 'tool_use',
  sessionID: 'opencode-tool-only-session',
  part: {
    tool: 'Read',
    callID: 'call-read-1',
    state: {
      status: 'completed',
      input: JSON.stringify({ file: 'src/app.ts' }),
      output: 'file contents',
    },
  },
}));
console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 0 } } }));
process.exit(0);
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            conversationId,
            message: 'read the file and summarize it',
          }),
        });
        const body = await response.text();

        expect(response.ok).toBe(true);
        expect(body).toContain('"type":"tool_use"');
        expect(body).toContain('"type":"tool_result"');
        expect(body).toContain('AGENT_EXECUTION_FAILED');
        expect(body).toContain('Agent completed without producing any output');
        expect(body).toContain('Check the agent logs, then retry.');
        expect(body).not.toContain('checking quota');
        expect(body).toContain('"failureCategory":"empty_output"');
        expect(body).toContain('"failureDetail":"empty_output"');
        expect(body).not.toContain('"failureDetail":"hard_quota"');
        expect(body).toContain('"status":"failed"');
        expect(body).not.toContain('"status":"succeeded"');

        const runsResponse = await fetch(
          `${baseUrl}/api/runs?conversationId=${encodeURIComponent(conversationId)}`,
        );
        const runsBody = (await runsResponse.json()) as {
          runs: Array<{ conversationId: string | null; status: string; exitCode: number | null }>;
        };

        expect(runsBody.runs).toHaveLength(1);
        expect(runsBody.runs[0]).toMatchObject({
          conversationId,
          status: 'failed',
          exitCode: 0,
        });
      },
    );
  });

  it('reports an unrecovered automatic external directory denial after progress as a failed run', async () => {
    const projectId = `proj-${randomUUID()}`;
    const project = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'External reference fixture' }),
    });
    expect(project.ok).toBe(true);
    await withFakeAgent('opencode', `
process.stdin.resume();
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'step_start', sessionID: 'root' }));
  console.log(JSON.stringify({ type: 'text', part: { text: 'Reading the reference.' } }));
  console.error('permission requested: external_directory (/unlinked/*); auto-rejecting');
  console.log(JSON.stringify({ type: 'tool_use', sessionID: 'root', part: {
    tool: 'bash', callID: 'read-ref', state: { status: 'error', input: {}, error: 'The user rejected permission to use this specific tool call.' }
  }}));
});`, async () => {
      const response = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: 'opencode', projectId, message: 'Read the reference' }),
      });
      const events = await response.text();
      expect(events).toContain('OpenCode automatically declined an external directory request');
      expect(events).toContain('"status":"failed"');
    });
  });

  it('retires an unstarted compile only for its build Run', async () => {
    const projectId = `proj-${randomUUID()}`;
    const created = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'Pending build ownership fixture' }),
    });
    expect(created.ok).toBe(true);
    if (!process.env.OD_DATA_DIR) throw new Error('OD_DATA_DIR is required for pending build tests');
    await fsp.mkdir(resolve(process.env.OD_DATA_DIR, 'projects', projectId), { recursive: true });
    const conversations = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`)
      .then(response => response.json()) as { conversations: Array<{ id: string }> };
    const conversationId = conversations.conversations[0]?.id;
    expect(conversationId).toBeTruthy();
    const developerToolsUrl = `${baseUrl}/api/projects/${projectId}/conversations/${conversationId}/developer-tools`;
    const pending = await fetch(developerToolsUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ action: 'prompt-build' }),
    });
    const pendingBody = await pending.json() as { status?: { build?: { id: string } }; error?: unknown };
    expect(pending.ok, JSON.stringify(pendingBody)).toBe(true);
    const pendingBuildId = pendingBody.status?.build?.id;
    expect(pendingBuildId).toBeTruthy();
    const buildId = pendingBuildId!;

    await withFakeAgent('opencode', `
process.stdin.resume();
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'step_start', sessionID: 'root' }));
  console.log(JSON.stringify({ type: 'text', part: { text: 'done' } }));
});`, async () => {
      const previewRun = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId: 'opencode',
          projectId,
          conversationId,
          message: 'Start preview',
          developmentAction: 'preview',
        }),
      });
      expect(previewRun.ok).toBe(true);
      await previewRun.text();
      const afterPreview = await fetch(developerToolsUrl).then(response => response.json()) as {
        status: { build?: { id: string; status: string; error?: string | null } };
      };
      expect(afterPreview.status.build).toMatchObject({ id: buildId, status: 'building' });

      const buildRun = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId: 'opencode',
          projectId,
          conversationId,
          message: 'Build the page',
          developmentAction: 'build',
        }),
      });
      expect(buildRun.ok).toBe(true);
      await buildRun.text();
      const afterBuild = await fetch(developerToolsUrl).then(response => response.json()) as {
        status: { build?: { id: string; status: string; error?: string | null } };
      };
      expect(afterBuild.status.build).toMatchObject({
        id: buildId, status: 'failed', error: RUN_STOPPED_BUILD_ERROR,
      });
    });
  });

  it('explains automatic denials of platform-managed directories', async () => {
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for platform-managed denial tests');
    }

    const projectId = `proj-${randomUUID()}`;
    const project = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'Platform-managed denial fixture' }),
    });
    expect(project.ok).toBe(true);

    const deniedDirectory = join(
      process.env.OD_DATA_DIR,
      'git-context-cache',
      'repo',
      'runners',
      'branch',
      `${projectId}*`,
    );
    const denialLine = `permission requested: external_directory (${deniedDirectory}); auto-rejecting`;

    await withFakeAgent('opencode', `
process.stdin.resume();
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'step_start', sessionID: 'root' }));
  console.log(JSON.stringify({ type: 'text', part: { text: 'Reading the runtime runner.' } }));
  console.error(${JSON.stringify(denialLine)});
  console.log(JSON.stringify({ type: 'tool_use', sessionID: 'root', part: {
    tool: 'bash', callID: 'read-runner', state: { status: 'error', input: {}, error: 'The user rejected permission to use this specific tool call.' }
  }}));
});`, async () => {
      const response = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: 'opencode', projectId, message: 'Read the runner' }),
      });
      const events = await response.text();
      expect(events).toContain('OpenCode automatically declined access to a platform-managed directory');
      expect(events).not.toContain('For Skill knowledge');
      expect(events).toContain('"status":"failed"');
    });
  });

  it('explains automatic denials of platform-owned runtime sources', async () => {
    const projectId = `proj-${randomUUID()}`;
    const project = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'Platform runtime denial fixture' }),
    });
    expect(project.ok).toBe(true);

    const deniedDirectory = join(
      dirname(resolve(process.cwd(), 'dist/cli.js')),
      'payload',
      'resources',
      'app',
      'prebundled',
      'daemon',
      '*',
    );
    const denialLine = `permission requested: external_directory (${deniedDirectory}); auto-rejecting`;

    await withFakeAgent('opencode', `
process.stdin.resume();
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'step_start', sessionID: 'root' }));
  console.log(JSON.stringify({ type: 'text', part: { text: 'Searching platform runtime sources.' } }));
  console.error(${JSON.stringify(denialLine)});
  console.log(JSON.stringify({ type: 'tool_use', sessionID: 'root', part: {
    tool: 'bash', callID: 'read-runtime', state: { status: 'error', input: {}, error: 'The user rejected permission to use this specific tool call.' }
  }}));
});`, async () => {
      const response = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: 'opencode', projectId, message: 'Search platform runtime sources' }),
      });
      const events = await response.text();
      expect(events).toContain('OpenCode denied an operation on platform-owned runtime files');
      expect(events).not.toContain('For Skill knowledge');
      expect(events).toContain('"status":"failed"');
    });
  });

  it('passes OPENCODE_CONFIG_CONTENT external_directory rules for the managed project cwd', async () => {
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for OpenCode cwd permission tests');
    }

    const projectId = `proj-${randomUUID()}`;
    const markerDir = await fsp.mkdtemp(join(tmpdir(), 'od-opencode-config-'));
    tempDirs.push(markerDir);
    const envFile = join(markerDir, 'opencode-config-content.json');
    const cwdFile = join(markerDir, 'cwd.txt');

    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'OpenCode cwd permission fixture' }),
    });
    expect(createProjectResponse.ok).toBe(true);

    await withFakeAgent(
      'opencode',
      `
const fs = require('node:fs');
process.stdin.resume();
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(envFile)}, process.env.OPENCODE_CONFIG_CONTENT || '');
  fs.writeFileSync(${JSON.stringify(cwdFile)}, process.cwd());
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: 'cwd-permission-ok' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId,
            message: 'hello',
          }),
        });
        const body = await response.text();

        expect(response.ok).toBe(true);
        expect(body).toContain('cwd-permission-ok');

        const effectiveCwd = (await fsp.readFile(cwdFile, 'utf8')).trim();
        const raw = await fsp.readFile(envFile, 'utf8');
        const parsed = JSON.parse(raw) as {
          permission?: {
            external_directory?: Record<string, string>;
            read?: Record<string, string>;
            edit?: Record<string, string>;
          };
        };

        expect(parsed).not.toHaveProperty('permissions');
        const externalDirectory = parsed.permission?.external_directory ?? {};
        expect(externalDirectory[effectiveCwd]).toBe('allow');
        expect(externalDirectory[`${effectiveCwd}${sep}*`]).toBe('allow');
        expect(externalDirectory[`${effectiveCwd}${sep}**`]).toBe('allow');

        const daemonRuntimeRoot = dirname(resolve(process.cwd(), 'dist/cli.js'));
        const daemonPattern = `${daemonRuntimeRoot}${sep}*`;
        expect(externalDirectory[daemonPattern]).toBe('allow');
        expect(parsed.permission?.read?.[daemonPattern]).toBe('allow');
        expect(parsed.permission?.edit?.[daemonPattern]).toBe('deny');
      },
    );
  });

  it('grants the agent the task runner on a confirmed chat preview turn', async () => {
    const repositoryUrl = makeLocalGitRemoteFixture();
    const projectId = await createProjectWithGitWorktreeStateFixture(repositoryUrl, 'pending');
    const runner = gitContextRunnerPath(process.env.OD_DATA_DIR!, repositoryUrl, 'main', projectId);
    const currentPrompt = '[form answers — preview-confirm]\n- 是否启动此项目的本地预览服务？: 确认启动 [value: start-preview]';
    await withFakeAgent('opencode', `
process.stdin.resume();
process.stdin.on('end', () => {
  const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}');
  const allowed = config.permission?.external_directory ?? {};
  const granted = allowed[${JSON.stringify(runner)}] === 'allow'
    && allowed[${JSON.stringify(`${runner}${sep}**`)}] === 'allow'
    && !allowed[${JSON.stringify(dirname(runner))}];
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: granted ? 'preview-runner-granted' : 'unexpected-roots' } }));
});
`, async () => {
      const response = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: 'opencode', projectId, message: currentPrompt, currentPrompt }),
      });
      expect(await response.text()).toContain('preview-runner-granted');
      expect(existsSync(join(runner, 'README.md'))).toBe(true);
    });
  });

  it('treats the advertised preview runtime as an internal output target', async () => {
    const repositoryUrl = makeLocalGitRemoteFixture();
    const projectId = await createProjectWithGitWorktreeStateFixture(repositoryUrl, 'pending');
    const runner = gitContextRunnerPath(process.env.OD_DATA_DIR!, repositoryUrl, 'main', projectId);
    const currentPrompt = `启动预览服务，预览辅助文件写入 "${runner}"。`;

    await withFakeAgent('opencode', `
process.stdin.resume();
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'step_start', sessionID: 'root' }));
  console.log(JSON.stringify({ type: 'text', part: { text: 'preview-runtime-ok' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`, async () => {
      const response = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId: 'opencode',
          projectId,
          message: currentPrompt,
          currentPrompt,
          developmentAction: 'preview',
        }),
      });
      const events = await response.text();
      expect(events).toContain('preview-runtime-ok');
      expect(events).not.toContain('INVALID_LINKED_DIR');
      expect(events).toContain('Preview startup did not complete.');
      expect(existsSync(join(runner, 'README.md'))).toBe(true);
    });
  }, 60_000);

  it('does not advertise a git runtime runner for repository reading', async () => {
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for pending worktree runner permission tests');
    }

    const repositoryUrl = makeLocalGitRemoteFixture();
    const projectId = await createProjectWithGitWorktreeStateFixture(repositoryUrl, 'pending');
    const runnerRoot = gitContextRunnerPath(
      process.env.OD_DATA_DIR,
      repositoryUrl,
      'main',
      projectId,
    );
    mkdirSync(runnerRoot, { recursive: true });

    const markerDir = await fsp.mkdtemp(join(tmpdir(), 'od-opencode-pending-runner-'));
    tempDirs.push(markerDir);
    const envFile = join(markerDir, 'opencode-config-content.json');

    await withFakeAgent(
      'opencode',
      `
const fs = require('node:fs');
process.stdin.resume();
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(envFile)}, process.env.OPENCODE_CONFIG_CONTENT || '');
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: 'pending-runner-ok' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId,
            message: 'read the runtime runner',
          }),
        });
        const body = await response.text();

        expect(response.ok).toBe(true);
        expect(body).toContain('pending-runner-ok');

        const parsed = JSON.parse(await fsp.readFile(envFile, 'utf8')) as {
          permission?: { external_directory?: Record<string, string> };
        };
        const externalDirectory = parsed.permission?.external_directory ?? {};
        // Repository reading uses the object cache plus the sparse task
        // worktree. An existing runner is an execution checkout and must stay
        // unavailable unless this turn explicitly previews or builds.
        expect(externalDirectory).not.toHaveProperty(runnerRoot);
        expect(externalDirectory).not.toHaveProperty(`${runnerRoot}${sep}*`);
        expect(externalDirectory).not.toHaveProperty(`${runnerRoot}${sep}**`);
      },
    );
  });

  it('passes BYOK provider config to the daemon-backed OpenCode runtime', async () => {
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for BYOK OpenCode config tests');
    }

    const projectId = `proj-${randomUUID()}`;
    const markerDir = await fsp.mkdtemp(join(tmpdir(), 'od-byok-opencode-config-'));
    tempDirs.push(markerDir);
    const envFile = join(markerDir, 'opencode-config-content.json');
    const keyFile = join(markerDir, 'byok-key.txt');
    const argsFile = join(markerDir, 'args.json');

    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'BYOK OpenCode fixture' }),
    });
    expect(createProjectResponse.ok).toBe(true);

    await withFakeAgent(
      'opencode',
      `
const fs = require('node:fs');
process.stdin.resume();
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(envFile)}, process.env.OPENCODE_CONFIG_CONTENT || '');
  fs.writeFileSync(${JSON.stringify(keyFile)}, process.env.OPEN_DESIGN_BYOK_API_KEY || '');
  fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: 'byok-opencode-ok' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'byok-opencode',
            projectId,
            message: 'hello',
            model: 'deepseek-v4-flash',
            byokProvider: {
              protocol: 'senseaudio',
              apiKey: 'sk-test-byok',
              baseUrl: 'https://api.senseaudio.cn',
              model: 'deepseek-v4-flash',
              requiresApiKey: true,
            },
          }),
        });
        const body = await response.text();
        expect(response.ok).toBe(true);
        expect(body).toContain('byok-opencode-ok');

        expect(await fsp.readFile(keyFile, 'utf8')).toBe('sk-test-byok');
        expect(JSON.parse(await fsp.readFile(argsFile, 'utf8'))).toEqual([
          'run',
          '--format',
          'json',
          '--dir',
          expect.stringContaining(projectId),
          '-m',
          'open-design-byok/deepseek-v4-flash',
        ]);
        const parsed = JSON.parse(await fsp.readFile(envFile, 'utf8')) as {
          provider?: Record<string, {
            npm?: string;
            options?: Record<string, unknown>;
            models?: Record<string, unknown>;
          }>;
        };
        const provider = parsed.provider?.['open-design-byok'];
        expect(provider).toMatchObject({
          npm: '@ai-sdk/openai-compatible',
          options: {
            baseURL: 'https://api.senseaudio.cn',
            apiKey: '{env:OPEN_DESIGN_BYOK_API_KEY}',
          },
        });
        expect(provider?.models?.['deepseek-v4-flash']).toEqual({
          name: 'deepseek-v4-flash',
          limit: {
            context: 128_000,
            output: 16_384,
          },
          attachment: false,
          modalities: { input: ['text'] },
        });
        expect(JSON.stringify(parsed)).not.toContain('sk-test-byok');
      },
    );
  });

  it('passes keyless BYOK provider config without auth fields to OpenCode', async () => {
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for BYOK OpenCode config tests');
    }

    const projectId = `proj-${randomUUID()}`;
    const markerDir = await fsp.mkdtemp(join(tmpdir(), 'od-byok-opencode-keyless-'));
    tempDirs.push(markerDir);
    const envFile = join(markerDir, 'opencode-config-content.json');
    const keyFile = join(markerDir, 'byok-key.txt');
    const argsFile = join(markerDir, 'args.json');

    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'BYOK keyless OpenCode fixture' }),
    });
    expect(createProjectResponse.ok).toBe(true);

    await withFakeAgent(
      'opencode',
      `
const fs = require('node:fs');
process.stdin.resume();
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(envFile)}, process.env.OPENCODE_CONFIG_CONTENT || '');
  fs.writeFileSync(${JSON.stringify(keyFile)}, process.env.OPEN_DESIGN_BYOK_API_KEY || '');
  fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: 'byok-opencode-keyless-ok' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'byok-opencode',
            projectId,
            message: 'hello',
            model: 'model',
            byokProvider: {
              protocol: 'openai',
              apiKey: '',
              baseUrl: 'http://127.0.0.1:8000/v1',
              model: 'model',
              requiresApiKey: false,
            },
          }),
        });
        const body = await response.text();

        expect(response.ok).toBe(true);
        expect(body).toContain('byok-opencode-keyless-ok');

        expect(await fsp.readFile(keyFile, 'utf8')).toBe('');
        expect(JSON.parse(await fsp.readFile(argsFile, 'utf8'))).toEqual([
          'run',
          '--format',
          'json',
          '--dir',
          expect.stringContaining(projectId),
          '-m',
          'open-design-byok/model',
        ]);
        const rawConfig = await fsp.readFile(envFile, 'utf8');
        const parsed = JSON.parse(rawConfig) as {
          provider?: Record<string, {
            npm?: string;
            options?: Record<string, unknown>;
            models?: Record<string, unknown>;
          }>;
        };
        const provider = parsed.provider?.['open-design-byok'];
        expect(provider).toMatchObject({
          npm: '@ai-sdk/openai-compatible',
          options: {
            baseURL: 'http://127.0.0.1:8000/v1',
          },
        });
        expect(provider?.options).not.toHaveProperty('apiKey');
        expect(rawConfig).not.toContain('OPEN_DESIGN_BYOK_API_KEY');
      },
    );
  });

  it('does not pass BYOK provider config to other local runtimes', async () => {
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for BYOK OpenCode config tests');
    }

    const projectId = `proj-${randomUUID()}`;
    const markerDir = await fsp.mkdtemp(join(tmpdir(), 'od-byok-opencode-isolation-'));
    tempDirs.push(markerDir);
    const envFile = join(markerDir, 'opencode-config-content.json');
    const keyFile = join(markerDir, 'byok-key.txt');

    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'BYOK isolation fixture' }),
    });
    expect(createProjectResponse.ok).toBe(true);

    await withFakeAgent(
      'opencode',
      `
const fs = require('node:fs');
process.stdin.resume();
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(envFile)}, process.env.OPENCODE_CONFIG_CONTENT || '');
  fs.writeFileSync(${JSON.stringify(keyFile)}, process.env.OPEN_DESIGN_BYOK_API_KEY || '');
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: 'opencode-ok' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId,
            message: 'hello',
            model: 'deepseek-v4-flash',
            byokProvider: {
              protocol: 'senseaudio',
              apiKey: 'sk-test-byok',
              baseUrl: 'https://api.senseaudio.cn',
            },
          }),
        });
        const body = await response.text();

        expect(response.ok).toBe(true);
        expect(body).toContain('opencode-ok');
        expect(await fsp.readFile(keyFile, 'utf8')).toBe('');
        const rawConfig = await fsp.readFile(envFile, 'utf8');
        expect(rawConfig).not.toContain('open-design-byok');
        expect(rawConfig).not.toContain('sk-test-byok');
      },
    );
  });

  it('strips inherited OpenCode server auth env before spawning the opencode CLI', async () => {
    const inheritedPassword = process.env.OPENCODE_SERVER_PASSWORD;
    process.env.OPENCODE_SERVER_PASSWORD = 'test-parent-server-password';

    const markerDir = await fsp.mkdtemp(join(tmpdir(), 'od-opencode-env-'));
    tempDirs.push(markerDir);
    const envFile = join(markerDir, 'opencode-server-password.txt');

    try {
      await withFakeAgent(
        'opencode',
        `
const fs = require('node:fs');
process.stdin.resume();
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(envFile)}, process.env.OPENCODE_SERVER_PASSWORD || '');
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: 'opencode-env-ok' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
        async () => {
          const response = await fetch(`${baseUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              agentId: 'opencode',
              message: 'hello',
            }),
          });
          const body = await response.text();

          expect(response.ok).toBe(true);
          expect(body).toContain('opencode-env-ok');
          expect(await fsp.readFile(envFile, 'utf8')).toBe('');
        },
      );
    } finally {
      if (inheritedPassword == null) {
        delete process.env.OPENCODE_SERVER_PASSWORD;
      } else {
        process.env.OPENCODE_SERVER_PASSWORD = inheritedPassword;
      }
    }
  });


  it('reuses an existing assistant message row instead of creating a duplicate when assistantMessageId is supplied', async () => {
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for assistant message reuse tests');
    }
    const projectId = `proj-${randomUUID()}`;
    const assistantMessageId = `assistant-${randomUUID()}`;

    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'Assistant row reuse fixture' }),
    });
    expect(createProjectResponse.ok).toBe(true);

    const conversationsResponse = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`);
    expect(conversationsResponse.ok).toBe(true);
    const conversationsBody = await conversationsResponse.json() as {
      conversations: Array<{ id: string }>;
    };
    const conversationId = conversationsBody.conversations[0]?.id;
    expect(conversationId).toBeTruthy();

    const dbFile = resolve(process.env.OD_DATA_DIR, 'app.sqlite');
    const sqlite = new Database(dbFile);
    try {
      upsertMessage(sqlite as never, conversationId!, {
        id: assistantMessageId,
        role: 'assistant',
        content: '',
        runStatus: 'failed',
        startedAt: Date.now() - 1_000,
        endedAt: Date.now() - 500,
      });
    } finally {
      sqlite.close();
    }

    await withFakeAgent(
      'opencode',
      `
process.stdin.resume();
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: 'reused-assistant-row-ok' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId,
            conversationId,
            assistantMessageId,
            message: 'retry this turn',
          }),
        });
        const body = await response.text();
        expect(response.ok).toBe(true);
        expect(body).toContain('reused-assistant-row-ok');
      },
    );

    const verifyDb = new Database(dbFile, { readonly: true });
    try {
      const rows = verifyDb
        .prepare(`SELECT id, content, run_id FROM messages WHERE conversation_id = ? AND role = 'assistant'`)
        .all(conversationId) as Array<{ id: string; content: string; run_id: string | null }>;
      expect(rows.filter((row) => row.id === assistantMessageId)).toHaveLength(1);
      expect(rows.some((row) => row.id !== assistantMessageId && row.content.includes('reused-assistant-row-ok'))).toBe(false);
      const reused = rows.find((row) => row.id === assistantMessageId);
      expect(reused?.content).toContain('reused-assistant-row-ok');
    } finally {
      verifyDb.close();
    }
  });

  it('does not leave a pinned assistant message queued when legacy chat fails before spawning', async () => {
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for assistant message pin tests');
    }
    const projectId = `proj-${randomUUID()}`;
    const assistantMessageId = `assistant-failed-${randomUUID()}`;

    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'Failed assistant pin fixture' }),
    });
    expect(createProjectResponse.ok).toBe(true);

    const conversationsResponse = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`);
    expect(conversationsResponse.ok).toBe(true);
    const conversationsBody = await conversationsResponse.json() as {
      conversations: Array<{ id: string }>;
    };
    const conversationId = conversationsBody.conversations[0]?.id;
    expect(conversationId).toBeTruthy();

    const response = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: `missing-agent-${randomUUID()}`,
        projectId,
        conversationId,
        assistantMessageId,
        message: 'fail before spawn',
      }),
    });
    const body = await response.text();
    expect(response.ok).toBe(true);
    expect(body).toContain('unknown agent');

    const dbFile = resolve(process.env.OD_DATA_DIR, 'app.sqlite');
    let lastStatus: string | null = null;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const sqlite = new Database(dbFile, { readonly: true });
      try {
        const row = sqlite
          .prepare(`SELECT run_status FROM messages WHERE id = ?`)
          .get(assistantMessageId) as { run_status: string | null } | undefined;
        lastStatus = row?.run_status ?? null;
        if (lastStatus && lastStatus !== 'queued' && lastStatus !== 'running') break;
      } finally {
        sqlite.close();
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    expect(lastStatus).toBe('failed');
  });

  it('rewrites the OpenCode scanner overflow into a generic retry message', async () => {
    const conversationId = `conv-${randomUUID()}`;

    await withFakeAgent(
      'opencode',
      `
process.stderr.write('json-rpc id 4: opencode event stream: read opencode SSE: bufio.Scanner: token too long\\n');
process.exit(1);
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            conversationId,
            message: 'hello',
          }),
        });
        const body = await response.text();

        expect(response.ok).toBe(true);
        expect(body).toContain('AGENT_EXECUTION_FAILED');
        expect(body).toContain('The run failed due to an unknown upstream streaming error. Please retry.');
        expect(body).toContain('event: stderr');
        expect(body).toContain('"status":"failed"');
      },
    );
  });

  it('survives transient AMR Link catalog failures without aborting the run', async () => {
    // The run preflight resolves the AMR catalog through the shared
    // AmrModelLoadingCache, which degrades to the offline `vela model preset`
    // seed whenever the authoritative `vela model list` is momentarily
    // unavailable (and refreshes the remote catalog in the background). So a
    // transient catalog failure must NOT abort the run — the per-run path no
    // longer blocks on a synchronous `model list` retry loop.
    const previousRuntimeKey = process.env.VELA_RUNTIME_KEY;
    const previousLinkUrl = process.env.VELA_LINK_URL;
    const stateFile = join(tmpdir(), `od-amr-model-retry-${randomUUID()}.json`);
    try {
      // Unique key so the shared model cache key is unique per test run.
      process.env.VELA_RUNTIME_KEY = `fake-runtime-key-${randomUUID()}`;
      process.env.VELA_LINK_URL = 'https://amr-link.open-design.ai/v1';
      const workspaceFixture =
        await createPersonalWorkspaceBoundProjectFixture('Transient AMR catalog fixture');

      await withFakeAgent(
        'vela',
        `
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const { spawn } = require('node:child_process');
const fixture = ${JSON.stringify(FAKE_VELA_FIXTURE)};
const stateFile = ${JSON.stringify(stateFile)};
const args = process.argv.slice(2);
if (args[0] === 'model' && args[1] === 'list') {
  const state = existsSync(stateFile)
    ? JSON.parse(readFileSync(stateFile, 'utf8'))
    : { attempts: 0 };
  state.attempts += 1;
  writeFileSync(stateFile, JSON.stringify(state), 'utf8');
  if (state.attempts < 3) {
    process.stderr.write('Get "https://amr-link.open-design.ai/v1/models": context deadline exceeded\\n');
    process.exit(1);
  }
}
const child = spawn(process.execPath, [fixture, ...args], {
  stdio: 'inherit',
  env: process.env,
});
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});
`,
        async () => {
          const response = await fetch(`${baseUrl}/api/chat`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...workspaceFixture.headers,
            },
            body: JSON.stringify({
              agentId: 'amr',
              projectId: workspaceFixture.projectId,
              message: 'hello',
              model: 'deepseek-v3.2',
            }),
          });
          const body = await response.text();

          expect(response.ok).toBe(true);
          expect(body).toContain('"type":"text_delta","delta":"Hello from fake "');
          expect(body).toContain('"type":"text_delta","delta":"vela."');
          expect(body).not.toContain('model_catalog_unavailable');
          expect(body).not.toContain('AMR_MODEL_UNAVAILABLE');
          expect(body).not.toContain('AMR_WORKSPACE_SCOPE_REQUIRED');
          // The catalog probe runs at least once (remote attempted, then the
          // run proceeds from the preset seed). We no longer assert an exact
          // synchronous retry count: the remote retry/backoff now happens in
          // the cache's background refresh, not on the per-run hot path.
          const attempts = JSON.parse(readFileSync(stateFile, 'utf8')) as { attempts: number };
          expect(attempts.attempts).toBeGreaterThanOrEqual(1);
        },
      );
    } finally {
      rmSync(stateFile, { force: true });
      if (previousRuntimeKey == null) delete process.env.VELA_RUNTIME_KEY;
      else process.env.VELA_RUNTIME_KEY = previousRuntimeKey;
      if (previousLinkUrl == null) delete process.env.VELA_LINK_URL;
      else process.env.VELA_LINK_URL = previousLinkUrl;
    }
  });

  it('proceeds with the AMR run via the cached/preset catalog when the live model list is unavailable', async () => {
    // Red spec for the packaged-prerelease "AMR model the selected model is not
    // available from Vela" report: the run preflight used to do a fresh,
    // blocking `vela model list` (authoritative remote catalog) on EVERY run
    // and fail-close the run whenever that single call timed out / errored —
    // even though the user is logged in, the model picker already shows a
    // model (seeded from the offline `vela model preset`), and the selected
    // model is real. Under CorpLink/飞连 the remote call routinely exceeds the
    // 10s timeout, so a logged-in user with a valid model could not run AMR at
    // all. The fix reuses the shared AmrModelLoadingCache (cached remote when
    // hot, otherwise the offline preset seed) instead of a per-run blocking
    // remote probe, so a transient `model list` failure no longer kills the run.
    const previousRuntimeKey = process.env.VELA_RUNTIME_KEY;
    const previousLinkUrl = process.env.VELA_LINK_URL;
    try {
      // A unique runtime key both marks the user as logged-in AND makes the
      // shared model cache key unique so this case never reuses another test's
      // cached remote catalog.
      process.env.VELA_RUNTIME_KEY = `fake-runtime-key-${randomUUID()}`;
      process.env.VELA_LINK_URL = 'https://amr-link.open-design.ai/v1';
      const workspaceFixture =
        await createPersonalWorkspaceBoundProjectFixture('Cached AMR catalog fixture');

      await withFakeAgent(
        'vela',
        `
const { spawn } = require('node:child_process');
const fixture = ${JSON.stringify(FAKE_VELA_FIXTURE)};
const args = process.argv.slice(2);
// Simulate a persistently unreachable authoritative catalog (gateway
// timeout / 飞连 congestion): every \`vela model list\` fails. \`model preset\`,
// \`login\`, and \`agent run\` still delegate to the fixture, mirroring the real
// CLI where the offline preset and the ACP run do not need the gateway.
if (args[0] === 'model' && args[1] === 'list') {
  process.stderr.write('Get "https://amr-link.open-design.ai/v1/models": context deadline exceeded\\n');
  process.exit(1);
}
const child = spawn(process.execPath, [fixture, ...args], {
  stdio: 'inherit',
  env: process.env,
});
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});
`,
        async () => {
          const response = await fetch(`${baseUrl}/api/chat`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...workspaceFixture.headers,
            },
            body: JSON.stringify({
              agentId: 'amr',
              projectId: workspaceFixture.projectId,
              message: 'hello',
              // Present in the preset seed (DEFAULT_MODEL_PRESET_JSON) but the
              // live `model list` is unavailable, so only the preset path can
              // surface it.
              model: 'glm-5.1',
            }),
          });
          const body = await response.text();

          expect(response.ok).toBe(true);
          // The run must NOT be fail-closed on the unavailable live catalog.
          expect(body).not.toContain('AMR_MODEL_UNAVAILABLE');
          expect(body).not.toContain('model_catalog_unavailable');
          expect(body).not.toContain('is not available from Vela');
          expect(body).not.toContain('AMR_WORKSPACE_SCOPE_REQUIRED');
          // It must actually proceed into the ACP run and stream assistant text.
          expect(body).toContain('"type":"text_delta","delta":"Hello from fake "');
          expect(body).toContain('"type":"text_delta","delta":"vela."');
        },
      );
    } finally {
      if (previousRuntimeKey == null) delete process.env.VELA_RUNTIME_KEY;
      else process.env.VELA_RUNTIME_KEY = previousRuntimeKey;
      if (previousLinkUrl == null) delete process.env.VELA_LINK_URL;
      else process.env.VELA_LINK_URL = previousLinkUrl;
    }
  });

  it('keeps service tier overrides when /api/runs omits model but settings has one', async () => {
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for service tier settings tests');
    }
    const argsPath = join(tmpdir(), `od-codex-args-${randomUUID()}.json`);
    const previousConfig = await readAppConfig(process.env.OD_DATA_DIR);
    try {
      await writeAppConfig(process.env.OD_DATA_DIR, {
        agentModels: { codex: { model: 'gpt-5.5' } },
      });
      const projectId = `proj-codex-tier-${randomUUID()}`;
      const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: projectId, name: 'Codex service tier fixture' }),
      });
      expect(createProjectResponse.ok).toBe(true);
      await withFakeAgent(
        'codex',
        `
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'debug' && args[1] === 'models') {
  console.log(JSON.stringify([{ id: 'gpt-5.5', name: 'gpt-5.5', service_tiers: [{ id: 'priority', label: 'Fast' }] }]));
  process.exit(0);
}
if (args[0] === 'login' && args[1] === 'status') {
  console.log('Logged in');
  process.exit(0);
}
fs.writeFileSync(${JSON.stringify(argsPath)}, JSON.stringify(args));
console.log(JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }));
process.exit(0);
`,
        async () => {
          const createResponse = await fetch(`${baseUrl}/api/runs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              agentId: 'codex',
              message: 'hello',
              projectId,
              serviceTier: 'priority',
            }),
          });
          expect(createResponse.status).toBe(202);
          const { runId } = await createResponse.json() as { runId: string };
          await waitForRunStatus(baseUrl, runId);

          const args = JSON.parse(readFileSync(argsPath, 'utf8')) as string[];
          expect(args).toContain('--model');
          expect(args).toContain('gpt-5.5');
          expect(args).toContain('service_tier="priority"');
        },
      );
    } finally {
      rmSync(argsPath, { force: true });
      await writeAppConfig(process.env.OD_DATA_DIR, {
        agentModels: previousConfig.agentModels ?? null,
      });
    }
  });

  it('keeps service tier overrides when /api/runs omits model and settings has none', async () => {
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for service tier settings tests');
    }
    const argsPath = join(tmpdir(), `od-codex-args-${randomUUID()}.json`);
    const previousConfig = await readAppConfig(process.env.OD_DATA_DIR);
    try {
      await writeAppConfig(process.env.OD_DATA_DIR, { agentModels: null });
      const projectId = `proj-codex-tier-none-${randomUUID()}`;
      const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: projectId, name: 'Codex service tier fixture without settings' }),
      });
      expect(createProjectResponse.ok).toBe(true);
      await withFakeAgent(
        'codex',
        `
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'debug' && args[1] === 'models') {
  console.log(JSON.stringify([{ id: 'gpt-5.5', name: 'gpt-5.5', service_tiers: [{ id: 'priority', label: 'Fast' }] }]));
  process.exit(0);
}
if (args[0] === 'login' && args[1] === 'status') {
  console.log('Logged in');
  process.exit(0);
}
fs.writeFileSync(${JSON.stringify(argsPath)}, JSON.stringify(args));
console.log(JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }));
process.exit(0);
`,
        async () => {
          await fetch(`${baseUrl}/api/agents`);
          const createResponse = await fetch(`${baseUrl}/api/runs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              agentId: 'codex',
              message: 'hello',
              projectId,
              serviceTier: 'priority',
            }),
          });
          expect(createResponse.status).toBe(202);
          const { runId } = await createResponse.json() as { runId: string };
          await waitForRunStatus(baseUrl, runId);

          const args = JSON.parse(readFileSync(argsPath, 'utf8')) as string[];
          expect(args).toContain('--model');
          expect(args).toContain('gpt-5.5');
          expect(args).toContain('service_tier="priority"');
        },
      );
    } finally {
      rmSync(argsPath, { force: true });
      await writeAppConfig(process.env.OD_DATA_DIR, {
        agentModels: previousConfig.agentModels ?? null,
      });
    }
  });

  it('allows plugin authoring to succeed when the requested generated-plugin artifacts exist before close', async () => {
    const projectId = `proj-plugin-authoring-success-${randomUUID()}`;

    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Plugin authoring artifact success fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createProjectResponse.status).toBe(200);
    const conversationsResponse = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`);
    expect(conversationsResponse.status).toBe(200);
    const conversationsBody = await conversationsResponse.json() as {
      conversations: Array<{ id: string }>;
    };
    const conversationId = conversationsBody.conversations[0]?.id;
    expect(conversationId).toBeTruthy();

    await withFakeAgent(
      'opencode',
      `
const fs = require('node:fs');
const path = require('node:path');
process.stdin.resume();
process.stdin.on('end', () => {
  const pluginDir = path.join(process.cwd(), 'generated-plugin');
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, 'open-design.json'), JSON.stringify({ name: 'generated-plugin' }, null, 2));
  fs.writeFileSync(path.join(pluginDir, 'SKILL.md'), '# Generated plugin\\n');
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: '我来帮你创建一个通用的 HiDesign 插件脚手架。先读取文档规范，再生成插件文件。' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId,
            conversationId,
            pluginId: 'od-plugin-authoring',
            message: '请创建一个可刷新、可审计、由 API 驱动的 HiDesign 插件脚手架。',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`);
        const eventsBody = await readSseUntil(eventsResponse, 'event: final');
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('先读取文档规范，再生成插件文件');
        expect(statusBody.status).toBe('succeeded');

        const filesResponse = await fetch(`${baseUrl}/api/projects/${projectId}/files`);
        expect(filesResponse.status).toBe(200);
        const filesBody = await filesResponse.json() as { files: Array<{ name: string }> };
        expect(filesBody.files.some((file) => file.name === 'generated-plugin/open-design.json')).toBe(true);
        expect(filesBody.files.some((file) => file.name === 'generated-plugin/SKILL.md')).toBe(true);
      },
    );
  });

  it('does not report plugin authoring as succeeded when the agent only emits planning text without artifacts', async () => {
    const projectId = `proj-plugin-authoring-${randomUUID()}`;

    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Plugin authoring completion fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createProjectResponse.status).toBe(200);
    const conversationsResponse = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`);
    expect(conversationsResponse.status).toBe(200);
    const conversationsBody = await conversationsResponse.json() as {
      conversations: Array<{ id: string }>;
    };
    const conversationId = conversationsBody.conversations[0]?.id;
    expect(conversationId).toBeTruthy();

    await withFakeAgent(
      'opencode',
      `
process.stdin.resume();
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: '我来帮你创建一个通用的 HiDesign 插件脚手架。先读取文档规范，再生成插件文件。' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId,
            conversationId,
            pluginId: 'od-plugin-authoring',
            message: '请创建一个可刷新、可审计、由 API 驱动的 HiDesign 插件脚手架。',
          }),
        });
        expect(createResponse.status).toBe(202);
        const {
          runId,
          pluginId,
          appliedPluginSnapshotId,
        } = await createResponse.json() as {
          runId: string;
          pluginId: string | null;
          appliedPluginSnapshotId: string | null;
        };
        expect(pluginId).toBe('od-plugin-authoring');
        expect(appliedPluginSnapshotId).toBeTruthy();

        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`);
        const eventsBody = await readSseUntil(eventsResponse, 'event: final');
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('先读取文档规范，再生成插件文件');
        expect(statusBody.status).not.toBe('succeeded');

        const filesResponse = await fetch(`${baseUrl}/api/projects/${projectId}/files`);
        expect(filesResponse.status).toBe(200);
        const filesBody = await filesResponse.json() as { files: Array<{ name: string }> };
        expect(filesBody.files.some((file) => file.name.startsWith('generated-plugin/'))).toBe(false);
      },
    );
  });
  it('does not fail plugin authoring when the turn-1 reply is a clarifying question-form awaiting the brief', async () => {
    // The `od-plugin-authoring` plugin's turn-1 flow is to emit a
    // `<question-form>` collecting the plugin brief, then STOP and wait for
    // the user to answer — artifacts only land on the follow-up turn. The
    // missing-artifacts guard must not treat that expected pause as a
    // failure (regression: "Plugin authoring ended before generating the
    // required generated-plugin artifacts.").
    const projectId = `proj-plugin-authoring-question-${randomUUID()}`;

    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Plugin authoring question-form fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createProjectResponse.status).toBe(200);
    const conversationsResponse = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`);
    expect(conversationsResponse.status).toBe(200);
    const conversationsBody = await conversationsResponse.json() as {
      conversations: Array<{ id: string }>;
    };
    const conversationId = conversationsBody.conversations[0]?.id;
    expect(conversationId).toBeTruthy();

    await withFakeAgent(
      'opencode',
      `
process.stdin.resume();
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: '先确认几个问题再开始搭建。\\n<question-form id="discovery" title="Plugin brief">\\n{"questions":[{"id":"purpose","label":"What should it do?","type":"text"}]}\\n</question-form>' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId,
            conversationId,
            pluginId: 'od-plugin-authoring',
            message: '帮我做个插件。',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`);
        const eventsBody = await readSseUntil(eventsResponse, 'event: final');
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('<question-form');
        expect(eventsBody).not.toContain('ended before generating the required generated-plugin artifacts');
        expect(statusBody.status).toBe('succeeded');
      },
    );
  });
  it('does not fail plugin authoring when the clarifying form uses the <ask-question> alias', async () => {
    // `<ask-question>` is the alias the web form parser accepts alongside
    // the canonical `<question-form>` (apps/web/src/artifacts/question-form.ts).
    // Models sometimes drift to it; the UI still renders a valid brief form,
    // so the daemon's missing-artifacts guard must recognize the alias too —
    // otherwise the same "ended before generating…" regression returns for a
    // supported clarification shape.
    const projectId = `proj-plugin-authoring-alias-${randomUUID()}`;

    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Plugin authoring ask-question alias fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createProjectResponse.status).toBe(200);
    const conversationsResponse = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`);
    expect(conversationsResponse.status).toBe(200);
    const conversationsBody = await conversationsResponse.json() as {
      conversations: Array<{ id: string }>;
    };
    const conversationId = conversationsBody.conversations[0]?.id;
    expect(conversationId).toBeTruthy();

    await withFakeAgent(
      'opencode',
      `
process.stdin.resume();
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: '先确认几个问题再开始搭建。\\n<ask-question id="discovery" title="Plugin brief">\\n{"questions":[{"id":"purpose","label":"What should it do?","type":"text"}]}\\n</ask-question>' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId,
            conversationId,
            pluginId: 'od-plugin-authoring',
            message: '帮我做个插件。',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`);
        const eventsBody = await readSseUntil(eventsResponse, 'event: final');
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('<ask-question');
        expect(eventsBody).not.toContain('ended before generating the required generated-plugin artifacts');
        expect(statusBody.status).toBe('succeeded');
      },
    );
  });
  it('still fails plugin authoring when a question-form tag wraps a non-renderable (non-JSON) body', async () => {
    // The clarification carve-out must match the web parser's renderable-form
    // contract (JSON body with a `questions` array), not just the opening
    // tag. A `<question-form>` whose body is not valid form JSON renders as
    // raw prose in the UI — no usable brief card — so suppressing the
    // missing-artifacts failure for it would turn a hard failure into a false
    // success. This pins that the guard stays gated on a renderable body.
    const projectId = `proj-plugin-authoring-badform-${randomUUID()}`;

    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Plugin authoring malformed-form fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createProjectResponse.status).toBe(200);
    const conversationsResponse = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`);
    expect(conversationsResponse.status).toBe(200);
    const conversationsBody = await conversationsResponse.json() as {
      conversations: Array<{ id: string }>;
    };
    const conversationId = conversationsBody.conversations[0]?.id;
    expect(conversationId).toBeTruthy();

    await withFakeAgent(
      'opencode',
      `
process.stdin.resume();
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: '先确认几个问题。\\n<question-form id="discovery">\\nWhat should it do? (free text)\\n</question-form>' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId,
            conversationId,
            pluginId: 'od-plugin-authoring',
            message: '帮我做个插件。',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`);
        const eventsBody = await readSseUntil(eventsResponse, 'event: final');
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('ended before generating the required generated-plugin artifacts');
        expect(statusBody.status).not.toBe('succeeded');
      },
    );
  });
  it('does not fail plugin authoring when a valid form follows a Unicode preamble that expands under toLowerCase', async () => {
    // The mirrored close-tag scan must stay in the original-string coordinate
    // space. Some code points expand under toLowerCase ("İ" -> "i̇"), so
    // lowercasing the whole buffer before indexing would desync the close-tag
    // offset and corrupt the JSON body slice, failing a valid form. The
    // preamble here contains "İ" before a well-formed form block.
    const projectId = `proj-plugin-authoring-unicode-${randomUUID()}`;

    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Plugin authoring unicode-preamble fixture',
        skillId: null,
        designSystemId: null,
      }),
    });
    expect(createProjectResponse.status).toBe(200);
    const conversationsResponse = await fetch(`${baseUrl}/api/projects/${projectId}/conversations`);
    expect(conversationsResponse.status).toBe(200);
    const conversationsBody = await conversationsResponse.json() as {
      conversations: Array<{ id: string }>;
    };
    const conversationId = conversationsBody.conversations[0]?.id;
    expect(conversationId).toBeTruthy();

    await withFakeAgent(
      'opencode',
      `
process.stdin.resume();
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: 'İstanbul brief — 先确认几个问题。\\n<ask-question id="discovery" title="Plugin brief">\\n{"questions":[{"id":"purpose","label":"What should it do?","type":"text"}]}\\n</ask-question>' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId,
            conversationId,
            pluginId: 'od-plugin-authoring',
            message: '帮我做个插件。',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`);
        const eventsBody = await readSseUntil(eventsResponse, 'event: final');
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).not.toContain('ended before generating the required generated-plugin artifacts');
        expect(statusBody.status).toBe('succeeded');
      },
    );
  });
  it('asks for page delivery on a Vue first turn that also requests a conversation title', async () => {
    const projectId = randomUUID();
    const created = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'Page delivery' }),
    });
    expect(created.ok).toBe(true);
    const { conversationId } = await created.json() as CreateProjectResponse;
    const sqlite = new Database(resolve(process.env.OD_DATA_DIR!, 'app.sqlite'));
    try {
      updateProject(sqlite as never, projectId, { metadata: {
        kind: 'other', framework: 'vue', vueArtifactCheck: { status: 'confirmed', source: 'daemon', checkedAt: Date.now() },
      } });
    } finally {
      sqlite.close();
    }
    await withFakeAgent('opencode', `
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { prompt += chunk; });
process.stdin.on('end', () => {
  const asked = prompt.includes('<question-form id="page-delivery"') && !prompt.includes('Implement the Vue page');
  console.log(JSON.stringify({ type: 'text', part: { text: asked ? 'asked-for-delivery' : 'missing-delivery-choice' } }));
});
`, async () => {
      const response = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId: 'opencode', projectId, conversationId, sessionMode: 'design',
          message: '## user\n生成一个详情页', currentPrompt: '生成一个详情页',
          titleGeneration: { enabled: true },
        }),
      });
      expect(response.ok).toBe(true);
      expect(await response.text()).toContain('asked-for-delivery');
    });
  });

  it('forwards only the user request when native mode has no selected skill', async () => {
    await withFakeAgent(
      'opencode',
      `
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  prompt += chunk;
});
process.stdin.on('end', () => {
  const checks = [
    prompt.includes('native-user-request') ? 'has-user-request' : 'missing-user-request',
    prompt.includes('## Runtime tool environment') ? 'has-runtime-tools' : 'no-runtime-tools',
    prompt.includes('client-system-marker') ? 'has-client-system' : 'no-client-system',
    prompt.includes('## Selected run context') ? 'has-run-context' : 'no-run-context',
    prompt.includes('Canonical query for this run') ? 'has-research-contract' : 'no-research-contract',
    prompt.includes('Internal title task:') ? 'has-title-task' : 'no-title-task',
    prompt.includes('Do not quote, restate, or echo the # Instructions block above') ? 'has-echo-guard' : 'no-echo-guard',
  ];
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: checks.join('\\n') } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            message: 'native-user-request',
            systemPrompt: 'client-system-marker',
            research: { enabled: true, query: 'host research query' },
            titleGeneration: { enabled: true },
            context: {
              workspaceItems: [{ id: 'file-1', kind: 'file', label: 'brief.md', path: 'brief.md' }],
            },
          }),
        });
        const body = await response.text();

        expect(response.ok).toBe(true);
        for (const marker of [
          'has-user-request',
          'no-runtime-tools',
          'no-client-system',
          'no-run-context',
          'no-research-contract',
          'no-title-task',
          'no-echo-guard',
        ]) {
          expect(body).toContain(marker);
        }
        expect(body).not.toContain('missing-user-request');
      },
    );
  });

  it('continues after its project Skill disappears and reports unavailable explicit selections', async () => {
    const skillId = `removed-skill-${randomUUID()}`;
    const skillDir = resolve(process.env.OD_DATA_DIR!, 'skills', skillId);
    const mentionedSkillId = `available-skill-${randomUUID()}`;
    const mentionedSkillDir = resolve(process.env.OD_DATA_DIR!, 'skills', mentionedSkillId);
    try {
      for (const [id, dir, body] of [
        [skillId, skillDir, 'original-skill-body'],
        [mentionedSkillId, mentionedSkillDir, 'mentioned-skill-body'],
      ] as const) {
        await fsp.mkdir(dir, { recursive: true });
        await fsp.writeFile(join(dir, 'SKILL.md'), `---\nname: ${id}\ndescription: Chat regression fixture\n---\n${body}\n`);
      }
      const created = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: randomUUID(), name: 'Project with a removable Skill', skillId }),
      });
      expect(created.ok, await created.clone().text()).toBe(true);
      const { project, conversationId } = await created.json() as CreateProjectResponse;
      await withFakeAgent('opencode', `
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { prompt += chunk; });
process.stdin.on('end', () => {
  const selection = prompt.includes('original-skill-body') ? 'with-original-skill' : 'without-original-skill';
  const mention = prompt.includes('mentioned-skill-body') ? 'with-mention' : 'without-mention';
  const result = prompt.includes('follow-up-request') ? selection + ' ' + mention : 'missing-user-request';
  console.log(JSON.stringify({ type: 'text', part: { text: result } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
});
`, async () => {
        const chat = async (selection: Record<string, unknown>, targetConversation = conversationId) => {
          const response = await fetch(`${baseUrl}/api/runs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              agentId: 'opencode', projectId: project.id, conversationId: targetConversation,
              message: 'follow-up-request', sessionMode: 'chat', ...selection,
            }),
          });
          expect(response.status, await response.clone().text()).toBe(202);
          const { runId } = await response.json() as ChatRunCreateResponse;
          const events = await fetch(`${baseUrl}/api/runs/${runId}/events`);
          return readSseUntil(events, 'event: final');
        };
        const inheritedInline = { skillId, skillIdSource: 'project-inline' };
        expect(await chat(inheritedInline)).toContain('with-original-skill without-mention');
        const removed = await fetch(`${baseUrl}/api/skills/${skillId}`, { method: 'DELETE' });
        expect(removed.ok, await removed.text()).toBe(true);
        expect(await chat({})).toContain('without-original-skill without-mention');
        const next = await fetch(`${baseUrl}/api/projects/${project.id}/conversations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'New conversation after removal', sessionMode: 'chat' }),
        });
        expect(next.ok).toBe(true);
        const { conversation } = await next.json() as ConversationResponse;
        expect(await chat({ skillId, skillIdSource: 'project', skillIds: [mentionedSkillId] }, conversation.id))
          .toContain('without-original-skill with-mention');
        expect(await chat(inheritedInline)).toContain('without-original-skill without-mention');

        for (const selection of [{ skillId }, { ...inheritedInline, skillIds: [skillId] }]) {
          const error = await chat(selection);
          expect(error).toContain(skillId);
          expect(error).toContain('is not installed for this account');
          expect(error).not.toContain('without-original-skill');
        }
      });
    } finally {
      await fsp.rm(skillDir, { recursive: true, force: true });
      await fsp.rm(mentionedSkillDir, { recursive: true, force: true });
    }
  });

  it('preserves a plus-menu MCP selection in native mode without an inline mention', async () => {
    await withFakeAgent(
      'opencode',
      `
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  prompt += chunk;
});
process.stdin.on('end', () => {
  const checks = [
    prompt.includes('native-mcp-request') ? 'has-user-request' : 'missing-user-request',
    prompt.includes('## Selected run context') ? 'has-run-context' : 'missing-run-context',
    prompt.includes('Use a selected server when it is relevant to the request') ? 'has-tool-preference' : 'missing-tool-preference',
    prompt.includes('Do not make a no-op tool call merely to satisfy the selection') ? 'has-noop-guard' : 'missing-noop-guard',
    prompt.includes('- himind') ? 'has-himind-selection' : 'missing-himind-selection',
    prompt.includes('@himind') ? 'has-inline-mention' : 'no-inline-mention',
  ];
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: checks.join('\\n') } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            message: 'native-mcp-request',
            context: { mcpServerIds: ['himind'] },
          }),
        });
        const body = await response.text();

        expect(response.ok).toBe(true);
        for (const marker of [
          'has-user-request',
          'has-run-context',
          'has-tool-preference',
          'has-noop-guard',
          'has-himind-selection',
          'no-inline-mention',
        ]) {
          expect(body).toContain(marker);
        }
      },
    );
  });

  it('injects @-mention skillIds into the composed system prompt', async () => {
    await installFixtureSkill('faq-page', { 'SKILL.md': FAQ_PAGE_SKILL_MD });
    await withFakeAgent(
      'opencode',
      `
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  prompt += chunk;
});
process.stdin.on('end', () => {
  const checks = [
    prompt.includes('## Composed skill — faq-page') ? 'has-composed-skill-header' : 'missing-composed-skill-header',
    prompt.includes('# FAQ Page Skill') ? 'has-faq-skill-body' : 'missing-faq-skill-body',
    prompt.includes('category filtering') ? 'has-faq-skill-content' : 'missing-faq-skill-content',
  ];
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: checks.join('\\n') } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            message: 'build an faq page',
            skillIds: ['faq-page'],
          }),
        });
        const body = await response.text();

        expect(response.ok).toBe(true);
        expect(body).toContain('has-composed-skill-header');
        expect(body).toContain('has-faq-skill-body');
        expect(body).toContain('has-faq-skill-content');
        expect(body).not.toContain('missing-composed-skill-header');
        expect(body).not.toContain('missing-faq-skill-body');
        expect(body).not.toContain('missing-faq-skill-content');
      },
    );
  });

  it('stages ad-hoc skill side files into the project cwd', async () => {
    const projectId = `project-${randomUUID()}`;
    const skillDir = await installFixtureSkill('release-notes-one-pager', {
      'SKILL.md': RELEASE_NOTES_SKILL_MD,
      'references/checklist.md': RELEASE_NOTES_CHECKLIST,
    });
    const stagedRelativePath = `.od-skills/${skillCwdAliasSegment(skillDir)}/references/checklist.md`;
    const expectedChecklist = await fsp.readFile(
      resolve(skillDir, 'references', 'checklist.md'),
      'utf8',
    );

    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Ad hoc staged skill project',
      }),
    });

    expect(createProjectResponse.ok).toBe(true);

    const fakeAgentScript = `
const fs = require('node:fs');
const stagedChecklist = fs.readFileSync(${JSON.stringify(stagedRelativePath)}, 'utf8');
if (stagedChecklist !== ${JSON.stringify(expectedChecklist)}) {
  console.error('staged-skill-side-files-mismatch');
  process.exit(1);
}
process.stdin.resume();
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: 'staged-skill-side-files-before-spawn' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`;

    await withFakeAgent(
      'opencode',
      fakeAgentScript,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId,
            message: 'draft the release notes',
            skillIds: ['release-notes-one-pager'],
          }),
        });
        const body = await response.text();

        expect(response.ok).toBe(true);
        expect(body).toContain('staged-skill-side-files-before-spawn');
      },
    );

    const stagedFileResponse = await fetch(
      `${baseUrl}/api/projects/${projectId}/raw/${stagedRelativePath}`,
    );
    const stagedFileBody = await stagedFileResponse.text();

    expect(stagedFileResponse.ok).toBe(true);
    expect(stagedFileBody).toBe(expectedChecklist);
  });

  it('restores a missing pinned Skill before retrying an existing conversation', async () => {
    const projectId = `proj-${randomUUID()}`;
    const skillId = `retry-skill-${randomUUID()}`;
    const skillDir = resolve(process.env.OD_DATA_DIR!, 'skills', skillId);
    const taskDir = resolve(process.env.OD_DATA_DIR!, 'projects', projectId);
    const sideFile = 'references/checklist.md';
    const content = 'Use the pinned checklist';
    const aliasPath = `.od-skills/${skillCwdAliasSegment(skillDir)}/${sideFile}`;
    await fsp.mkdir(resolve(skillDir, 'references'), { recursive: true });
    await fsp.writeFile(resolve(skillDir, 'SKILL.md'), '# Retry fixture\nRead references/checklist.md.');
    await fsp.writeFile(resolve(skillDir, sideFile), content);
    try {
      const response = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: projectId, name: 'Retry a pinned Skill' }),
      });
      expect(response.ok).toBe(true);
      const run = await conversationTurnFixture(projectId, { message: 'Use the checklist', skillIds: [skillId] });
      await withFakeAgent('opencode', `
const fs = require('node:fs');
if (process.argv.includes('--version')) { console.log('1.0.0'); process.exit(0); }
if (fs.readFileSync(${JSON.stringify(aliasPath)}, 'utf8') !== ${JSON.stringify(content)}) process.exit(2);
if (!fs.existsSync('retry-ready.txt')) process.exit(1);
console.log(JSON.stringify({ type: 'text', part: { text: 'pinned-skill-retry-completed' } }));
`, async () => {
        expect((await run()).status).toBe('failed');
        expect(await fsp.readFile(resolve(taskDir, aliasPath), 'utf8')).toBe(content);
        await fsp.rm(resolve(taskDir, '.od-skills'), { recursive: true });
        await fsp.writeFile(resolve(taskDir, 'retry-ready.txt'), 'ready');

        const retried = await run();
        expect(retried.events).toContain('pinned-skill-retry-completed');
        expect(retried.status).toBe('succeeded');
        expect(await fsp.readFile(resolve(taskDir, aliasPath), 'utf8')).toBe(content);
      });
    } finally {
      await fsp.rm(skillDir, { recursive: true, force: true });
    }
  });

  it('stages side files for every composed skill into the project cwd', async () => {
    const projectId = `project-${randomUUID()}`;
    const releaseNotesDir = await installFixtureSkill('release-notes-one-pager', {
      'SKILL.md': RELEASE_NOTES_SKILL_MD,
      'references/checklist.md': RELEASE_NOTES_CHECKLIST,
    });
    const swissDir = await installFixtureSkill('swiss-creative-mode-template', {
      'SKILL.md': SWISS_SKILL_MD,
      'references/checklist.md': SWISS_CHECKLIST,
    });
    const stagedPaths = [
      `.od-skills/${skillCwdAliasSegment(releaseNotesDir)}/references/checklist.md`,
      `.od-skills/${skillCwdAliasSegment(swissDir)}/references/checklist.md`,
    ] as const;
    const expectedBodies = await Promise.all(
      [
        resolve(releaseNotesDir, 'references', 'checklist.md'),
        resolve(swissDir, 'references', 'checklist.md'),
      ].map((file) => fsp.readFile(file, 'utf8')),
    );

    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Multi staged skill project',
      }),
    });

    expect(createProjectResponse.ok).toBe(true);

    const fakeAgentScript = `
const fs = require('node:fs');
const stagedBodies = [
  fs.readFileSync(${JSON.stringify(stagedPaths[0])}, 'utf8'),
  fs.readFileSync(${JSON.stringify(stagedPaths[1])}, 'utf8'),
];
const expectedBodies = ${JSON.stringify(expectedBodies)};
if (JSON.stringify(stagedBodies) !== JSON.stringify(expectedBodies)) {
  console.error('multi-staged-skill-side-files-mismatch');
  process.exit(1);
}
process.stdin.resume();
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: 'multi-staged-skill-side-files-before-spawn' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`;

    await withFakeAgent(
      'opencode',
      fakeAgentScript,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId,
            message: 'compose multiple skills',
            skillIds: ['release-notes-one-pager', 'swiss-creative-mode-template'],
          }),
        });
        const body = await response.text();

        expect(response.ok).toBe(true);
        expect(body).toContain('multi-staged-skill-side-files-before-spawn');
      },
    );
  });

  it('injects an ad-hoc deck skill without adding the Open Design deck framework', async () => {
    await installFixtureSkill('open-design-landing-deck', { 'SKILL.md': DECK_SKILL_MD });
    await withFakeAgent(
      'opencode',
      `
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  prompt += chunk;
});
process.stdin.on('end', () => {
  const checks = [
    prompt.includes('## Composed skill — open-design-landing-deck') ? 'has-deck-skill-header' : 'missing-deck-skill-header',
    prompt.includes('# Slide deck — fixed framework (this is non-negotiable for deck mode)') ? 'has-deck-framework' : 'missing-deck-framework',
  ];
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: checks.join('\\n') } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            message: 'build an editorial brand deck',
            skillIds: ['open-design-landing-deck'],
          }),
        });
        const body = await response.text();

        expect(response.ok).toBe(true);
        expect(body).toContain('has-deck-skill-header');
        expect(body).toContain('missing-deck-framework');
        expect(body).not.toContain('missing-deck-skill-header');
        expect(body).not.toContain('has-deck-framework');
      },
    );
  });

  it('preserves a persisted media skill as the primary surface over a composed deck mention', async () => {
    await installFixtureSkill('imagegen', { 'SKILL.md': IMAGEGEN_SKILL_MD });
    await installFixtureSkill('open-design-landing-deck', { 'SKILL.md': DECK_SKILL_MD });
    await withFakeAgent(
      'opencode',
      `
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  prompt += chunk;
});
process.stdin.on('end', () => {
  const checks = [
    prompt.includes('# imagegen') ? 'has-base-image-skill-body' : 'missing-base-image-skill-body',
    prompt.includes('## Composed skill — open-design-landing-deck') ? 'has-composed-deck-skill-header' : 'missing-composed-deck-skill-header',
    prompt.includes('## Media generation contract (load-bearing — overrides softer wording above)') ? 'has-image-contract' : 'missing-image-contract',
    prompt.includes('# Slide deck — fixed framework (this is non-negotiable for deck mode)') ? 'unexpected-deck-framework' : 'kept-deck-framework-out',
  ];
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: checks.join('\\n') } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            message: 'generate an image while also referencing a deck template',
            skillId: 'imagegen',
            skillIds: ['open-design-landing-deck'],
          }),
        });
        const body = await response.text();

        expect(response.ok).toBe(true);
        expect(body).toContain('has-base-image-skill-body');
        expect(body).toContain('has-composed-deck-skill-header');
        expect(body).toContain('missing-image-contract');
        expect(body).toContain('kept-deck-framework-out');
        expect(body).not.toContain('missing-base-image-skill-body');
        expect(body).not.toContain('missing-composed-deck-skill-header');
        expect(body).not.toContain('has-image-contract');
        expect(body).not.toContain('unexpected-deck-framework');
      },
    );
  });

  it('honors mediaExecution on legacy chat requests', async () => {
    const conversationId = `conv-${randomUUID()}`;

    const response = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: `missing-agent-${randomUUID()}`,
        conversationId,
        message: 'plan an image without using OD media',
        skillId: 'imagegen',
        mediaExecution: {
          mode: 'disabled',
          allowedSurfaces: ['image'],
        },
      }),
    });
    const body = await response.text();

    expect(response.ok).toBe(true);
    expect(body).toContain('unknown agent');

    const runsResponse = await fetch(
      `${baseUrl}/api/runs?conversationId=${encodeURIComponent(conversationId)}`,
    );
    const runsBody = await runsResponse.json() as {
      runs: Array<{ mediaExecution?: { mode?: string; allowedSurfaces?: string[] } }>;
    };
    expect(runsBody.runs).toHaveLength(1);
    expect(runsBody.runs[0]?.mediaExecution).toMatchObject({
      mode: 'disabled',
      allowedSurfaces: ['image'],
    });
  });

  it('rejects invalid mediaExecution on legacy chat requests', async () => {
    const conversationId = `conv-${randomUUID()}`;
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: 'opencode',
        conversationId,
        message: 'generate an image',
        mediaExecution: { mode: 'provider-router' },
      }),
    });
    const body = await response.text();

    expect(response.status).toBe(400);
    expect(body).toContain('mediaExecution.mode');

    const runsResponse = await fetch(
      `${baseUrl}/api/runs?conversationId=${encodeURIComponent(conversationId)}`,
    );
    const runsBody = await runsResponse.json() as { runs: unknown[] };
    expect(runsBody.runs).toEqual([]);
  });

  it('propagates ad-hoc skill critique policy into the chat resolver', async () => {
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for user skill critique-policy tests');
    }

    const skillId = `critique-opt-out-${randomUUID()}`;
    const skillDir = resolve(process.env.OD_DATA_DIR, 'skills', skillId);
    const originalCritiqueEnabled = process.env.OD_CRITIQUE_ENABLED;

    await fsp.mkdir(skillDir, { recursive: true });
    await fsp.writeFile(
      resolve(skillDir, 'SKILL.md'),
      `---
name: ${skillId}
description: Ad-hoc critique opt-out regression fixture.
od:
  critique:
    policy: opt-out
---

# Critique opt-out fixture

This skill should suppress critique when selected through skillIds.
`,
      'utf8',
    );

    process.env.OD_CRITIQUE_ENABLED = 'true';

    try {
      await withFakeAgent(
        'opencode',
        `
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  prompt += chunk;
});
process.stdin.on('end', () => {
  const checks = [
    prompt.includes('## Composed skill — ${skillId}') ? 'has-opt-out-skill-header' : 'missing-opt-out-skill-header',
    prompt.includes('<CRITIQUE_RUN') ? 'unexpected-critique-panel' : 'critique-panel-disabled-by-skill-policy',
  ];
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: checks.join('\\n') } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
        async () => {
          const response = await fetch(`${baseUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              agentId: 'opencode',
              designSystemId: 'default',
              message: 'draft an opt-out skill artifact',
              skillIds: [skillId],
            }),
          });
          const body = await response.text();

          expect(response.ok).toBe(true);
          expect(body).toContain('has-opt-out-skill-header');
          expect(body).toContain('critique-panel-disabled-by-skill-policy');
          expect(body).not.toContain('missing-opt-out-skill-header');
          expect(body).not.toContain('unexpected-critique-panel');
        },
      );
    } finally {
      if (originalCritiqueEnabled == null) {
        delete process.env.OD_CRITIQUE_ENABLED;
      } else {
        process.env.OD_CRITIQUE_ENABLED = originalCritiqueEnabled;
      }
      await fsp.rm(skillDir, { recursive: true, force: true });
    }
  });

  it('preserves plugin-local and composed @-mention skills in plugin-bound runs', async () => {
    const pluginId = `plugin-local-${randomUUID()}`;
    const pluginFixtureDir = await createPluginFixture({
      pluginId,
      dirName: `plugin-local-${randomUUID()}`,
      localSkillPath: './SKILL.md',
    });
    const installResponse = await fetch(`${baseUrl}/api/plugins/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ source: pluginFixtureDir }),
    });
    const installBody = await installResponse.text();

    expect(installResponse.status).toBe(200);
    expect(installBody).toContain(`"id":"${pluginId}"`);

    const projectId = `project-${randomUUID()}`;
    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Plugin-bound skill composition project',
        pluginId,
        pluginInputs: { topic: 'agentic design' },
      }),
    });
    const createProjectBody = await createProjectResponse.json() as {
      appliedPluginSnapshotId?: string;
    };

    expect(createProjectResponse.ok).toBe(true);
    expect(createProjectBody.appliedPluginSnapshotId).toBeTruthy();

    await installFixtureSkill('faq-page', { 'SKILL.md': FAQ_PAGE_SKILL_MD });

    await withFakeAgent(
      'opencode',
      `
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  prompt += chunk;
});
process.stdin.on('end', () => {
  const checks = [
    prompt.includes('# Sample Plugin') ? 'has-plugin-skill-body' : 'missing-plugin-skill-body',
    prompt.includes('## Composed skill — faq-page') ? 'has-composed-skill-header' : 'missing-composed-skill-header',
    prompt.includes('# FAQ Page Skill') ? 'has-composed-skill-body' : 'missing-composed-skill-body',
  ];
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: checks.join('\\n') } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const createRunResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId,
            message: 'build a plugin-backed faq page',
            appliedPluginSnapshotId: createProjectBody.appliedPluginSnapshotId,
            skillIds: ['faq-page'],
          }),
        });
        const createRunBody = await createRunResponse.json() as { runId: string };

        expect(createRunResponse.status).toBe(202);

        const eventsResponse = await fetch(`${baseUrl}/api/runs/${createRunBody.runId}/events`);
        const body = await readSseUntil(eventsResponse, 'event: final');

        expect(body).toContain('has-plugin-skill-body');
        expect(body).toContain('has-composed-skill-header');
        expect(body).toContain('has-composed-skill-body');
        expect(body).not.toContain('missing-plugin-skill-body');
        expect(body).not.toContain('missing-composed-skill-header');
        expect(body).not.toContain('missing-composed-skill-body');
      },
    );
  });

  it('stages colliding plugin and composed skill dirs under distinct aliases', async () => {
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for colliding skill-dir staging tests');
    }

    const pluginId = `plugin-collision-${randomUUID()}`;
    const pluginFixtureDir = await createPluginFixture({
      pluginId,
      dirName: 'sample-plugin',
      localSkillPath: './SKILL.md',
    });
    const installResponse = await fetch(`${baseUrl}/api/plugins/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ source: pluginFixtureDir }),
    });
    const installBody = await installResponse.text();

    expect(installResponse.status).toBe(200);
    expect(installBody).toContain(`"id":"${pluginId}"`);

    const projectId = `project-${randomUUID()}`;
    const userSkillDir = resolve(process.env.OD_DATA_DIR, 'skills', 'sample-plugin');
    const userChecklist = 'user-skill-checklist';
    const userAlias = skillCwdAliasSegment(userSkillDir);

    await fsp.mkdir(resolve(userSkillDir, 'references'), { recursive: true });
    await fsp.writeFile(
      resolve(userSkillDir, 'SKILL.md'),
      '# Sample-plugin side-file fixture\n\nRead references/checklist.md before drafting.',
      'utf8',
    );
    await fsp.writeFile(resolve(userSkillDir, 'references', 'checklist.md'), userChecklist, 'utf8');

    try {
      const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: projectId,
          name: 'Colliding skill-dir project',
          pluginId,
          pluginInputs: { topic: 'agentic design' },
        }),
      });
      const createProjectBody = await createProjectResponse.json() as {
        appliedPluginSnapshotId?: string;
      };
      const installedPluginResponse = await fetch(`${baseUrl}/api/plugins/${pluginId}`);
      const installedPluginBody = await installedPluginResponse.json() as { fsPath: string };
      const pluginAlias = skillCwdAliasSegment(installedPluginBody.fsPath);

      expect(createProjectResponse.ok).toBe(true);
      expect(installedPluginResponse.ok).toBe(true);
      expect(createProjectBody.appliedPluginSnapshotId).toBeTruthy();
      expect(pluginAlias).not.toBe(userAlias);

      await withFakeAgent(
        'opencode',
        `
const fs = require('node:fs');
const pluginSkill = fs.readFileSync(${JSON.stringify(`.od-skills/${pluginAlias}/SKILL.md`)}, 'utf8');
const userChecklist = fs.readFileSync(${JSON.stringify(`.od-skills/${userAlias}/references/checklist.md`)}, 'utf8');
if (!pluginSkill.includes('# Sample Plugin')) {
  console.error('plugin-skill-stage-missing');
  process.exit(1);
}
if (userChecklist !== ${JSON.stringify(userChecklist)}) {
  console.error('colliding-skill-stage-mismatch');
  process.exit(1);
}
process.stdin.resume();
process.stdin.on('end', () => {
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: 'colliding-skill-dirs-staged' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
        async () => {
          const createRunResponse = await fetch(`${baseUrl}/api/runs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              agentId: 'opencode',
              projectId,
              message: 'use both plugin and user skill side files',
              appliedPluginSnapshotId: createProjectBody.appliedPluginSnapshotId,
              skillIds: ['sample-plugin'],
            }),
          });
          const createRunBody = await createRunResponse.json() as { runId: string };

          expect(createRunResponse.status).toBe(202);

          const eventsResponse = await fetch(`${baseUrl}/api/runs/${createRunBody.runId}/events`);
          const body = await readSseUntil(eventsResponse, 'event: final');

          expect(body).toContain('colliding-skill-dirs-staged');
        },
      );
    } finally {
      await fsp.rm(userSkillDir, { recursive: true, force: true });
    }
  });

  it('canonicalizes aliased skill ids before deduping composed skills', async () => {
    await installFixtureSkill('open-design-landing', { 'SKILL.md': LANDING_SKILL_MD });
    await withFakeAgent(
      'opencode',
      `
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  prompt += chunk;
});
process.stdin.on('end', () => {
  const hasDuplicateComposedAlias = prompt.includes('## Composed skill — open-design-landing');
  const checks = [
    hasDuplicateComposedAlias ? 'duplicate-alias-composed-skill' : 'deduped-alias-composed-skill',
    prompt.includes('# open-design-landing') ? 'has-base-alias-skill-body' : 'missing-base-alias-skill-body',
  ];
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: checks.join('\\n') } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            message: 'build the HiDesign landing page',
            skillId: 'editorial-collage',
            skillIds: ['open-design-landing'],
          }),
        });
        const body = await response.text();

        expect(response.ok).toBe(true);
        expect(body).toContain('deduped-alias-composed-skill');
        expect(body).toContain('has-base-alias-skill-body');
        expect(body).not.toContain('duplicate-alias-composed-skill');
        expect(body).not.toContain('missing-base-alias-skill-body');
      },
    );
  });

  it('classifies Cursor Agent authentication stderr as a typed run error', async () => {
    await withFakeAgent(
      'cursor-agent',
      `
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('2026.05.07-test');
  process.exit(0);
}
if (args[0] === 'models') {
  console.log('auto');
  process.exit(0);
}
console.error("Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable.");
process.exit(1);
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'cursor-agent',
            message: 'hello',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsController = new AbortController();
        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
          signal: eventsController.signal,
        });
        const eventsBody = await readSseUntil(eventsResponse, 'AGENT_AUTH_REQUIRED');
        eventsController.abort();
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('event: error');
        expect(eventsBody).toContain('AGENT_AUTH_REQUIRED');
        expect(eventsBody).toContain('cursor-agent login');
        expect(eventsBody).toContain('cursor-agent status');
        expect(statusBody.status).toBe('failed');
      },
    );
  });

  it('classifies Cursor Agent Not logged in stderr as a typed run error', async () => {
    await withFakeAgent(
      'cursor-agent',
      `
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('2026.05.07-test');
  process.exit(0);
}
if (args[0] === 'models') {
  console.log('auto');
  process.exit(0);
}
console.error('Not logged in');
process.exit(1);
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'cursor-agent',
            message: 'hello',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsController = new AbortController();
        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
          signal: eventsController.signal,
        });
        const eventsBody = await readSseUntil(eventsResponse, 'AGENT_AUTH_REQUIRED');
        eventsController.abort();
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('event: error');
        expect(eventsBody).toContain('AGENT_AUTH_REQUIRED');
        expect(eventsBody).toContain('cursor-agent login');
        expect(eventsBody).toContain('cursor-agent status');
        expect(statusBody.status).toBe('failed');
      },
    );
  });

  it('classifies Cursor Agent stdout auth text as a typed run error', async () => {
    await withFakeAgent(
      'cursor-agent',
      `
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('2026.05.07-test');
  process.exit(0);
}
if (args[0] === 'models') {
  console.log('auto');
  process.exit(0);
}
console.log('ConnectError: [unauthenticated]');
process.exit(1);
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'cursor-agent',
            message: 'hello',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsController = new AbortController();
        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
          signal: eventsController.signal,
        });
        const eventsBody = await readSseUntil(eventsResponse, 'AGENT_AUTH_REQUIRED');
        eventsController.abort();
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('event: error');
        expect(eventsBody).toContain('AGENT_AUTH_REQUIRED');
        expect(eventsBody).toContain('cursor-agent login');
        expect(eventsBody).toContain('cursor-agent status');
        expect(eventsBody).not.toContain('AGENT_EXECUTION_FAILED');
        expect(statusBody.status).toBe('failed');
      },
    );
  });

  it('classifies Cursor Agent stdout error payloads as typed auth failures', async () => {
    const cursorErrorLine = JSON.stringify({
      type: 'error',
      message: 'Error: [unauthenticated] Error',
    });
    await withFakeAgent(
      'cursor-agent',
      `
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('2026.05.07-test');
  process.exit(0);
}
if (args[0] === 'models') {
  console.log('auto');
  process.exit(0);
}
console.log(${JSON.stringify(cursorErrorLine)});
process.exit(1);
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'cursor-agent',
            message: 'hello',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsController = new AbortController();
        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
          signal: eventsController.signal,
        });
        const eventsBody = await readSseUntil(eventsResponse, 'AGENT_AUTH_REQUIRED');
        eventsController.abort();
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('event: error');
        expect(eventsBody).toContain('AGENT_AUTH_REQUIRED');
        expect(eventsBody).toContain('cursor-agent login');
        expect(eventsBody).toContain('cursor-agent status');
        expect(eventsBody).not.toContain('AGENT_EXECUTION_FAILED');
        expect(statusBody.status).toBe('failed');
      },
    );
  });

  it('classifies DeepSeek TUI config guidance as typed auth failures', async () => {
    await withFakeAgent(
      'deepseek',
      `
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('deepseek 0.3.0-test');
  process.exit(0);
}
console.error('KEY=<your-key> deepseek --api-key <your-key>');
console.error('api_key = "<your-key>" in ~/.deepseek/config.toml');
process.exit(1);
`,
      async () => {
        const deepseek = getAgentDef('deepseek');
        expect(deepseek).toBeDefined();
        const originalBudget = deepseek?.maxPromptArgBytes;
        if (deepseek) deepseek.maxPromptArgBytes = 200_000;
        try {
          const createResponse = await fetch(`${baseUrl}/api/runs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              agentId: 'deepseek',
              message: 'hello',
            }),
          });
          expect(createResponse.status).toBe(202);
          const { runId } = await createResponse.json() as { runId: string };

          const eventsController = new AbortController();
          const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
            signal: eventsController.signal,
          });
          const eventsBody = await readSseUntil(eventsResponse, 'AGENT_AUTH_REQUIRED');
          eventsController.abort();
          const statusBody = await waitForRunStatus(baseUrl, runId);

          expect(eventsBody).toContain('event: error');
          expect(eventsBody).toContain('AGENT_AUTH_REQUIRED');
          expect(eventsBody).toContain('~/.deepseek/config.toml');
          expect(eventsBody).toContain('DEEPSEEK_API_KEY');
          expect(eventsBody).not.toContain('cursor-agent login');
          expect(eventsBody).not.toContain('AGENT_EXECUTION_FAILED');
          expect(statusBody.status).toBe('failed');
        } finally {
          if (deepseek) {
            if (originalBudget === undefined) {
              delete deepseek.maxPromptArgBytes;
            } else {
              deepseek.maxPromptArgBytes = originalBudget;
            }
          }
        }
      },
    );
  });

  it('suppresses Antigravity auth stdout and emits AGENT_AUTH_REQUIRED without an event: stdout delta', async () => {
    await withFakeAgent(
      'agy',
      `
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('1.107.0-test');
  process.exit(0);
}
// Simulate agy chat - printing the OAuth prompt and exiting 0
process.stdout.write('Authentication required. Please visit the URL to log in: https://accounts.google.com/o/oauth2/auth?client_id=12345&redirect_uri=antigravity-redirect\\n');
process.stdout.write('Waiting for authentication (timeout 30s)...\\n');
process.stdout.write('Error: authentication timed out.\\n');
process.exit(0);
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'antigravity',
            message: 'hello',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsController = new AbortController();
        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
          signal: eventsController.signal,
        });
        const eventsBody = await readSseUntil(eventsResponse, 'AGENT_AUTH_REQUIRED');
        eventsController.abort();
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('event: error');
        expect(eventsBody).toContain('AGENT_AUTH_REQUIRED');
        expect(eventsBody).not.toContain('event: stdout');
        expect(eventsBody).not.toContain('accounts.google.com');
        expect(statusBody.status).toBe('failed');
      },
    );
  });

  it('parses successful Antigravity Gemini JSONL output instead of forwarding raw stdout', async () => {
    await withFakeAgent(
      'agy',
      `
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('1.107.0-test');
  process.exit(0);
}
process.stdout.write(JSON.stringify({ type: 'init', session_id: 'agy-1', model: 'gemini-3.5-flash' }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'message', role: 'assistant', content: 'Hello from Antigravity.', delta: true }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'result', status: 'success', stats: { input_tokens: 4, output_tokens: 5, cached: 0, duration_ms: 25 } }) + '\\n');
process.exit(0);
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'antigravity',
            message: 'hello',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsController = new AbortController();
        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
          signal: eventsController.signal,
        });
        const eventsBody = await readSseUntil(eventsResponse, 'event: final');
        eventsController.abort();
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('event: agent');
        expect(eventsBody).toContain('"type":"text_delta","delta":"Hello from Antigravity."');
        expect(eventsBody).toContain('"type":"usage"');
        expect(eventsBody).not.toContain('event: stdout');
        expect(eventsBody).not.toContain('"role":"assistant"');
        expect(statusBody.status).toBe('succeeded');
      },
    );
  });

  it('forwards Antigravity plain stdout JSONL when it lacks the Gemini init marker', async () => {
    await withFakeAgent(
      'agy',
      `
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('1.107.0-test');
  process.exit(0);
}
process.stdout.write(JSON.stringify({ type: 'error', message: 'requested JSONL output' }) + '\\n');
process.exit(0);
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'antigravity',
            message: 'return JSONL',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsController = new AbortController();
        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
          signal: eventsController.signal,
        });
        const eventsBody = await readSseUntil(eventsResponse, 'event: final');
        eventsController.abort();
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('event: stdout');
        expect(eventsBody).toContain('requested JSONL output');
        expect(eventsBody).not.toContain('event: error');
        expect(statusBody.status).toBe('succeeded');
      },
    );
  });

  it('fails plain-stream runs when stdout artifact persistence fails', async () => {
    // AtomCode is the plain-stream adapter that delivers the composed prompt
    // through a prompt file, so this fake `.cmd` shim never has to carry the
    // ~16 KB project-scoped prompt on argv. Every argv-bound plain adapter
    // (Antigravity / Aider / DeepSeek) would trip cmd.exe's 8191-char command
    // line limit on Windows before the run ever reaches artifact persistence.
    await withFakeAgent(
      'atomcode',
      `
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('1.107.0-test');
  process.exit(0);
}
process.stdout.write('<artifact identifier="blocked" type="text/html" title="Blocked"><!doctype html><html><body>Name to confirm</body></html></artifact>\\n');
process.exit(0);
`,
      async () => {
        const projectId = `plain-artifact-fail-${randomUUID()}`;
        const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: projectId, name: 'Plain artifact failure' }),
        });
        expect(createProjectResponse.ok).toBe(true);

        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'atomcode',
            projectId,
            message: 'emit blocked artifact',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsController = new AbortController();
        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
          signal: eventsController.signal,
        });
        const eventsBody = await readSseUntil(eventsResponse, 'event: final');
        eventsController.abort();
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('event: error');
        expect(eventsBody).toContain('plain-stream artifact');
        expect(statusBody.status).toBe('failed');
      },
    );
  });

  it('fails Antigravity Gemini JSONL output with no visible assistant content', async () => {
    await withFakeAgent(
      'agy',
      `
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('1.107.0-test');
  process.exit(0);
}
process.stdout.write(JSON.stringify({ type: 'init', session_id: 'agy-1', model: 'gemini-3.5-flash' }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'result', status: 'success', stats: { input_tokens: 4, output_tokens: 0, cached: 0, duration_ms: 25 } }) + '\\n');
process.exit(0);
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'antigravity',
            message: 'hello',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsController = new AbortController();
        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
          signal: eventsController.signal,
        });
        const eventsBody = await readSseUntil(eventsResponse, 'Agent completed without producing any output');
        eventsController.abort();
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('event: agent');
        expect(eventsBody).toContain('"type":"usage"');
        expect(eventsBody).toContain('event: error');
        expect(eventsBody).toContain('AGENT_EXECUTION_FAILED');
        expect(eventsBody).not.toContain('event: stdout');
        expect(statusBody.status).toBe('failed');
      },
    );
  });

  it('preserves the first buffered stdout timestamp for Antigravity Gemini assistant text', () => {
    const timestamp = bufferedAntigravityGeminiFirstTokenAt(
      [{
        receivedAt: 1_234,
        text: [
          JSON.stringify({ type: 'init', session_id: 'agy-1', model: 'gemini-3.5-flash' }),
          JSON.stringify({ type: 'message', role: 'assistant', content: 'Hello from Antigravity.', delta: true }),
          JSON.stringify({ type: 'result', status: 'success', stats: { input_tokens: 4, output_tokens: 5 } }),
        ].join('\n'),
      }],
    );

    expect(timestamp).toBe(1_234);
  });

  it('stamps Antigravity Gemini assistant text from the chunk that completes the first assistant message', () => {
    const timestamp = bufferedAntigravityGeminiFirstTokenAt([
      {
        receivedAt: 1_234,
        text: `${JSON.stringify({ type: 'init', session_id: 'agy-1', model: 'gemini-3.5-flash' })}\n`,
      },
      {
        receivedAt: 5_678,
        text: `${JSON.stringify({ type: 'message', role: 'assistant', content: 'Hello from Antigravity.', delta: true })}\n`,
      },
      {
        receivedAt: 9_999,
        text: `${JSON.stringify({ type: 'result', status: 'success', stats: { input_tokens: 4, output_tokens: 5 } })}\n`,
      },
    ]);

    expect(timestamp).toBe(5_678);
  });

  it('does not stamp a first token timestamp for Antigravity Gemini streams without assistant text', () => {
    const timestamp = bufferedAntigravityGeminiFirstTokenAt(
      [{
        receivedAt: 1_234,
        text: [
          JSON.stringify({ type: 'init', session_id: 'agy-1', model: 'gemini-3.5-flash' }),
          JSON.stringify({ type: 'result', status: 'success', stats: { input_tokens: 4, output_tokens: 0 } }),
        ].join('\n'),
      }],
    );

    expect(timestamp).toBeNull();
  });

  it('surfaces Qoder assistant error records through the SSE error channel', async () => {
    const qoderErrorLine = JSON.stringify({
      type: 'assistant',
      message: { content: [] },
      error: { message: 'Qoder authentication expired' },
    });
    await withFakeAgent(
      'qodercli',
      `console.log(${JSON.stringify(qoderErrorLine)});\nprocess.exit(0);\n`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'qoder',
            message: 'hello',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsController = new AbortController();
        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
          signal: eventsController.signal,
        });
        const eventsBody = await readSseUntil(eventsResponse, 'event: error');
        eventsController.abort();
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('event: error');
        expect(eventsBody).toContain('Qoder authentication expired');
        expect(eventsBody).not.toContain('event: agent\\ndata: {"type":"error"');
        expect(statusBody.status).toBe('failed');
      },
    );
  });

  it('marks reasoning-only stream runs failed when no assistant output is produced', async () => {
    const reasoningLine = JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          {
            type: 'thinking',
            thinking: 'I should inspect the project before answering.',
          },
        ],
      },
    });
    const resultLine = JSON.stringify({
      type: 'result',
      is_error: false,
      usage: { input_tokens: 1, output_tokens: 0 },
    });

    await withFakeAgent(
      'qodercli',
      `
console.log(${JSON.stringify(reasoningLine)});
console.log(${JSON.stringify(resultLine)});
process.exit(0);
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'qoder',
            message: 'think but do not answer',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsController = new AbortController();
        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
          signal: eventsController.signal,
        });
        const eventsBody = await readSseUntil(
          eventsResponse,
          'Agent completed without producing any output',
        );
        eventsController.abort();
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('"type":"thinking_delta"');
        expect(eventsBody).toContain('AGENT_EXECUTION_FAILED');
        expect(eventsBody).toContain('Agent completed without producing any output');
        expect(eventsBody).not.toContain('"status":"succeeded"');
        expect(statusBody.status).toBe('failed');
      },
    );
  });

  it('fails Qoder runs when the result reports is_error with exit code 0', async () => {
    const qoderResultLine = JSON.stringify({
      type: 'result',
      subtype: 'error',
      duration_ms: 17,
      is_error: true,
      stop_reason: 'tool_use_failed',
      total_cost_usd: 0,
      usage: {
        input_tokens: 3,
        output_tokens: 1,
      },
    });
    await withFakeAgent(
      'qodercli',
      `console.log(${JSON.stringify(qoderResultLine)});\nprocess.exit(0);\n`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'qoder',
            message: 'hello',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsController = new AbortController();
        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
          signal: eventsController.signal,
        });
        const eventsBody = await readSseUntil(eventsResponse, 'event: error');
        eventsController.abort();
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('event: agent');
        expect(eventsBody).toContain('"type":"usage"');
        expect(eventsBody).toContain('"isError":true');
        expect(eventsBody).toContain('event: error');
        expect(eventsBody).toContain('Qoder run failed: tool_use_failed');
        expect(statusBody.status).toBe('failed');
      },
    );
  });

  it('fails stalled json-stream runs after the inactivity timeout elapses', async () => {
    const previous = process.env.OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS;
    process.env.OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS = '500';
    try {
      await withFakeAgent(
        'opencode',
        `
console.log(JSON.stringify({ type: 'step_start' }));
process.on('SIGTERM', () => process.exit(143));
setInterval(() => {}, 1000);
`,
        async () => {
          const createResponse = await fetch(`${baseUrl}/api/runs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              agentId: 'opencode',
              message: 'hello',
            }),
          });
          expect(createResponse.status).toBe(202);
          const { runId } = await createResponse.json() as { runId: string };

          const eventsController = new AbortController();
          const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
            signal: eventsController.signal,
          });
          const eventsBody = await readSseUntil(eventsResponse, 'event: error');
          eventsController.abort();
          const statusBody = await waitForRunStatus(baseUrl, runId);

          expect(eventsBody).toContain('event: error');
          expect(eventsBody).toContain('Agent stalled without emitting any new output');
          expect(eventsBody).toContain('Phase details: spawned agent opencode;');
          expect(eventsBody).not.toContain('spawned agent binary');
          expect(eventsBody).toMatch(/stdout arrived: (yes|no)/);
          expect(statusBody.status).toBe('failed');
        },
      );
    } finally {
      if (previous == null) {
        delete process.env.OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS;
      } else {
        process.env.OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS = previous;
      }
    }
  });

  it('emits Git worktree initialization diagnostics only while initializing', { timeout: 120_000 }, async () => {
    const repositoryUrl = makeLocalGitRemoteFixture();
    const failingRepositoryUrl = join(tmpdir(), `od-missing-remote-${randomUUID()}`);
    await withFakeAgent(
      'opencode',
      `
console.log(JSON.stringify({ type: 'step_start' }));
console.log(JSON.stringify({ type: 'text', part: { text: 'done' } }));
process.exit(0);
`,
      async () => {
        const pendingProjectId = await createProjectWithGitWorktreeStateFixture(
          repositoryUrl,
          'pending',
        );
        const pendingResponse = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId: pendingProjectId,
            message: 'build the project',
            developmentAction: 'build',
          }),
        });
        expect(pendingResponse.ok).toBe(true);
        expect(worktreeInitializationPhases(await pendingResponse.text()))
          .toEqual(['started', 'succeeded']);

        const failedProjectId = await createProjectWithGitWorktreeStateFixture(
          failingRepositoryUrl,
          'pending',
        );
        const failedResponse = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId: failedProjectId,
            message: 'build the project',
            developmentAction: 'build',
          }),
        });
        expect(failedResponse.ok).toBe(true);
        expect(worktreeInitializationPhases(await failedResponse.text()))
          .toEqual(['started', 'failed']);

        const switchingProjectId = await createProjectWithGitWorktreeStateFixture(
          repositoryUrl,
          'switching',
        );
        const switchingResponse = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId: switchingProjectId,
            message: 'build the project',
            developmentAction: 'build',
          }),
        });
        expect(switchingResponse.ok).toBe(true);
        expect(worktreeInitializationPhases(await switchingResponse.text())).toEqual([]);
      },
    );
  });

  it('prepares the task worktree for a follow-up edit from its engineering preview', async () => {
    const repositoryUrl = makeLocalGitRemoteFixture();
    const projectId = await createProjectWithGitWorktreeStateFixture(repositoryUrl, 'pending');
    const context = { workspaceItems: [{
      id: 'preview', kind: 'browser', label: '工程预览',
      tabId: DEVELOPMENT_PREVIEW_TAB_ID, url: 'http://127.0.0.1:5173/',
    }] };

    const editedFile = 'src/App.vue';
    const editedSource = '<template><main>Device details</main></template>';
    await withFakeAgent('opencode', `
const fs = require('node:fs');
if (!process.argv.includes('--version') && fs.existsSync('.git')) {
  fs.mkdirSync('src', { recursive: true });
  fs.writeFileSync(${JSON.stringify(editedFile)}, ${JSON.stringify(editedSource)});
}
console.log(JSON.stringify({ type: 'step_start' }));
console.log(JSON.stringify({ type: 'text', part: { text: 'done' } }));
`, async () => {
      async function send(message: string, currentPrompt = message) {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agentId: 'opencode', projectId, message, currentPrompt, context }),
        });
        expect(response.ok).toBe(true);
        return worktreeInitializationPhases(await response.text());
      }

      expect(await send('## user\n修改 Vue 页面源码\n\n## user\n为什么没修改', '为什么没修改')).toEqual([]);
      expect(await send('继续修改')).toEqual(['started', 'succeeded']);
      const source = await fetch(`${baseUrl}/api/projects/${projectId}/raw/${editedFile}`);
      expect(source.ok).toBe(true);
      expect(await source.text()).toBe(editedSource);
    });
  });

  it('clears missing private sparse index entries when retrying an existing Git conversation', async () => {
    const repositoryUrl = makeLocalGitRemoteFixture();
    const projectId = await createProjectWithGitWorktreeStateFixture(repositoryUrl, 'pending');
    const worktree = resolve(process.env.OD_DATA_DIR!, 'projects', projectId, '.worktree');
    const missingResource = '.od-resources/pull-fixture/vue.min.js';
    const pinnedResource = '.od-resources/pinned-fixture/vue.min.js';
    const output = 'Index.vue';
    const outputBytes = '<template>Existing task output</template>';
    const ready = resolve(dirname(repositoryUrl), 'retry-ready.txt');
    const run = await conversationTurnFixture(projectId, { message: 'Edit the Vue source code' });

    await withFakeAgent('opencode', `
const fs = require('node:fs');
if (process.argv.includes('--version')) { console.log('1.0.0'); process.exit(0); }
if (!fs.existsSync(${JSON.stringify(ready)})) process.exit(1);
console.log(JSON.stringify({ type: 'text', part: { text: 'git-worktree-retry-completed' } }));
`, async () => {
      expect((await run()).status).toBe('failed');
      for (const resource of [missingResource, pinnedResource]) {
        const file = resolve(worktree, resource);
        await fsp.mkdir(dirname(file), { recursive: true });
        await fsp.writeFile(file, 'Vue fixture');
      }
      await fsp.writeFile(resolve(worktree, output), outputBytes);
      runGitFixture(['add', '--sparse', '--force', '--', missingResource, pinnedResource, output], worktree);
      await fsp.unlink(resolve(worktree, missingResource));
      runGitFixture(['update-index', '--skip-worktree', '--', missingResource], worktree);
      expect(runGitFixture(['ls-files', '-t', '--', missingResource], worktree)).toBe(`S ${missingResource}`);
      await fsp.writeFile(ready, 'ready');

      const retried = await run();
      expect(retried.events).toContain('git-worktree-retry-completed');
      expect(retried.status).toBe('succeeded');
      expect(runGitFixture(['ls-files', '--', '.od-resources'], worktree)).toBe('');
      expect(runGitFixture(['diff', '--cached', '--name-only'], worktree)).toBe(output);
      expect(runGitFixture(['show', `:${output}`], worktree)).toBe(outputBytes);
      expect(await fsp.readFile(resolve(worktree, output), 'utf8')).toBe(outputBytes);
      expect(await fsp.readFile(resolve(worktree, pinnedResource), 'utf8')).toBe('Vue fixture');
    });
  });

  it('keeps Claude stream runs alive while structured output is still flowing', async () => {
    const previous = process.env.OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS;
    process.env.OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS = '3000';
    try {
      await withFakeAgent(
        'claude',
        `
const lines = [
  JSON.stringify({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg-1' }, ttft_ms: 10 } }),
  JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } }),
  JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello ' } } }),
  JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'world' } } }),
  JSON.stringify({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }),
  JSON.stringify({ type: 'result', usage: { input_tokens: 1, output_tokens: 2 }, duration_ms: 700, stop_reason: 'end_turn' }),
];
let index = 0;
console.log(lines[index++]);
const timer = setInterval(() => {
  if (index >= lines.length) {
    clearInterval(timer);
    process.exit(0);
    return;
  }
  console.log(lines[index++]);
}, 750);
`,
        async () => {
          const createResponse = await fetch(`${baseUrl}/api/runs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              agentId: 'claude',
              message: 'hello',
            }),
          });
          expect(createResponse.status).toBe(202);
          const { runId } = await createResponse.json() as { runId: string };

          const statusBody = await waitForRunStatus(baseUrl, runId);
          expect(statusBody.status).toBe('succeeded');
        },
      );
    } finally {
      if (previous == null) {
        delete process.env.OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS;
      } else {
        process.env.OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS = previous;
      }
    }
  });

  it('surfaces Claude auth diagnostics through the SSE error channel', async () => {
    await withFakeAgent(
      'claude',
      `
console.error(JSON.stringify({ apiKeySource: 'none', error_status: 401 }));
process.exit(1);
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'claude',
            message: 'hello',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsController = new AbortController();
        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
          signal: eventsController.signal,
        });
        const eventsBody = await readSseUntil(eventsResponse, 'event: error');
        eventsController.abort();
        const statusBody = await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('event: error');
        expect(eventsBody).toContain('/login');
        expect(eventsBody).toContain('CLAUDE_CONFIG_DIR');
        expect(statusBody.status).toBe('failed');
      },
    );
  });

  it('prefers a terminal Claude prompt-length error over auth-shaped stderr (#6979)', async () => {
    await withFakeAgent(
      'claude',
      `
console.error(JSON.stringify({ apiKeySource: 'none' }));
console.log(JSON.stringify({
  type: 'result',
  subtype: 'error_during_execution',
  is_error: true,
  result: 'Prompt is too long',
  stop_reason: null,
}));
process.exit(1);
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'claude',
            message: 'hello',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsController = new AbortController();
        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
          signal: eventsController.signal,
        });
        const eventsBody = await readSseUntil(eventsResponse, 'event: error');
        eventsController.abort();
        await waitForRunStatus(baseUrl, runId);
        const statusResponse = await fetch(`${baseUrl}/api/runs/${runId}`);
        const statusBody = await statusResponse.json() as {
          status: string;
          failureCategory: string | null;
          failureDetail: string | null;
        };

        expect(eventsBody).toContain('AGENT_PROMPT_TOO_LARGE');
        expect(eventsBody).toContain('Prompt is too long');
        expect(eventsBody).toContain('"retryable":false');
        expect(eventsBody).not.toContain('could not authenticate');
        expect(statusBody).toMatchObject({
          status: 'failed',
          failureCategory: 'prompt_too_large',
          failureDetail: 'prompt_too_large',
        });
      },
    );
  });

  it('does not treat prompt-length text in an assistant payload as the terminal cause (#6979)', async () => {
    await withFakeAgent(
      'claude',
      `
console.log(JSON.stringify({
  type: 'assistant',
  parent_tool_use_id: null,
  message: {
    id: 'msg-prompt-text',
    content: [{ type: 'text', text: 'The upstream phrase was: Prompt is too long.' }],
    stop_reason: 'end_turn',
  },
}));
console.log(JSON.stringify({
  type: 'result',
  subtype: 'error_during_execution',
  is_error: true,
  result: 'A different terminal failure',
  stop_reason: null,
}));
process.exit(1);
`,
      async () => {
        const createResponse = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'claude',
            message: 'hello',
          }),
        });
        expect(createResponse.status).toBe(202);
        const { runId } = await createResponse.json() as { runId: string };

        const eventsController = new AbortController();
        const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
          signal: eventsController.signal,
        });
        const eventsBody = await readSseUntil(eventsResponse, 'event: error');
        eventsController.abort();
        await waitForRunStatus(baseUrl, runId);

        expect(eventsBody).toContain('AGENT_EXECUTION_FAILED');
        expect(eventsBody).toContain('A different terminal failure');
        expect(eventsBody).not.toContain('AGENT_PROMPT_TOO_LARGE');
      },
    );
  });

  it('caps oversized inactivity overrides so Node does not fire the timer immediately', async () => {
    const previous = process.env.OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS;
    process.env.OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS = '10000000000';
    try {
      await withFakeAgent(
        'opencode',
        `
setTimeout(() => {
  console.log(JSON.stringify({ type: 'text', part: { text: 'done' } }));
  process.exit(0);
}, 50);
`,
        async () => {
          const createResponse = await fetch(`${baseUrl}/api/runs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              agentId: 'opencode',
              message: 'hello',
            }),
          });
          expect(createResponse.status).toBe(202);
          const { runId } = await createResponse.json() as { runId: string };

          const statusBody = await waitForRunStatus(baseUrl, runId);
          expect(statusBody.status).toBe('succeeded');
        },
      );
    } finally {
      if (previous == null) {
        delete process.env.OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS;
      } else {
        process.env.OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS = previous;
      }
    }
  });

  it('marks stalled runs failed even when the child ignores SIGTERM', async () => {
    const previous = process.env.OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS;
    process.env.OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS = '500';
    try {
      await withFakeAgent(
        'opencode',
        `
console.log(JSON.stringify({ type: 'step_start' }));
process.on('SIGTERM', () => {});
setInterval(() => {}, 1000);
`,
        async () => {
          const createResponse = await fetch(`${baseUrl}/api/runs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              agentId: 'opencode',
              message: 'hello',
            }),
          });
          expect(createResponse.status).toBe(202);
          const { runId } = await createResponse.json() as { runId: string };

          const eventsController = new AbortController();
          const eventsResponse = await fetch(`${baseUrl}/api/runs/${runId}/events`, {
            signal: eventsController.signal,
          });
          const eventsBody = await readSseUntil(eventsResponse, 'event: error');
          eventsController.abort();
          const statusBody = await waitForRunStatus(baseUrl, runId);

          expect(eventsBody).toContain('Agent stalled without emitting any new output');
          expect(statusBody.status).toBe('failed');
        },
      );
    } finally {
      if (previous == null) {
        delete process.env.OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS;
      } else {
        process.env.OD_CHAT_RUN_INACTIVITY_TIMEOUT_MS = previous;
      }
    }
  });

  it('scopes preview edits to the annotated copy without changing ordinary unlinked turns', async () => {
    const projectId = `proj-${randomUUID()}`;
    const response = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'Imported HTML' }),
    });
    expect(response.ok).toBe(true);
    await withFakeAgent('opencode', `
if (process.argv[2] === 'run') {
  const input = require('node:fs').readFileSync(0, 'utf8');
  const scoped = input.includes('A preview comment targets the annotated artifact')
    && input.includes('Never mirror edits between copies');
  const annotated = input.includes('file: index.html') && input.includes('#task');
  console.log(JSON.stringify({ type: 'text', part: { text: 'scope-' + scoped + '-annotation-' + annotated } }));
}
`, async () => {
      const ordinary = await conversationTurnFixture(projectId, { message: 'Create a table' });
      expect((await ordinary()).events).toContain('scope-false-annotation-false');
      const edit = await conversationTurnFixture(projectId, {
        message: 'Rename the header',
        commentAttachments: [{
          id: randomUUID(), order: 1, filePath: 'index.html', elementId: 'task', selector: '#task',
          label: 'Header', comment: 'Rename the header', currentText: 'Task',
          pagePosition: { x: 10, y: 10, width: 60, height: 20 }, htmlHint: '<th id="task">Task</th>',
        }],
      });
      expect((await edit()).events).toContain('scope-true-annotation-true');
    });
  });

  it.runIf(process.platform === 'win32')('uses linked and explicitly named directories without approval cards', async () => {
    const root = await fsp.realpath(mkdtempSync(join(tmpdir(), 'od-windows-dir-access-')));
    tempDirs.push(root);
    const linked = join(root, 'linked');
    const explicit = join(root, 'explicit', 'nested');
    await fsp.mkdir(linked);
    const configFile = join(root, 'opencode-config.json');
    const projectId = `proj-${randomUUID()}`;
    const projectUrl = `${baseUrl}/api/projects/${projectId}`;
    const project = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Windows directory access',
        metadata: { linkedDirs: [linked] },
      }),
    });
    expect(project.ok).toBe(true);

    const pending = async () => {
      const response = await fetch(`${projectUrl}/linked-dir-access-requests`);
      expect(response.ok).toBe(true);
      return (await response.json() as {
        requests: NonNullable<CreateLinkedDirAccessRequestResponse['request']>[];
      }).requests;
    };

    await withFakeAgent('opencode', `
const fs = require('node:fs');
const input = fs.readFileSync(0, 'utf8');
if (process.argv[2] === 'run') {
  const raw = process.env.OPENCODE_CONFIG_CONTENT || '{}';
  fs.writeFileSync(${JSON.stringify(configFile)}, raw);
  const config = JSON.parse(raw);
  const external = config.permission?.external_directory ?? {};
  const linkedAllowed = external[${JSON.stringify(linked)}] === 'allow';
  const explicitAllowed = external[${JSON.stringify(explicit)}] === 'allow';
  if (linkedAllowed) fs.writeFileSync(${JSON.stringify(join(linked, 'linked.html'))}, '<!doctype html>');
  if (explicitAllowed) fs.writeFileSync(${JSON.stringify(join(explicit, 'explicit.html'))}, '<!doctype html>');
  console.log(JSON.stringify({ type: 'text', part: { text:
    'linked-' + linkedAllowed + '-explicit-' + explicitAllowed
    + '-request-instruction-' + input.includes('od project linked-dir-access')
  } }));
}
`, async () => {
      const linkedTurn = await conversationTurnFixture(projectId, {
        message: `生成页面并输出到 \`${linked}\``,
      });
      expect((await linkedTurn()).events).toContain('linked-true-explicit-false-request-instruction-false');
      expect(await pending()).toEqual([]);

      const explicitTurn = await conversationTurnFixture(projectId, {
        message: `生成页面并输出到 \`${explicit}\``,
      });
      expect((await explicitTurn()).events).toContain('linked-true-explicit-true-request-instruction-false');
      expect(await pending()).toEqual([]);
      expect(existsSync(join(explicit, 'explicit.html'))).toBe(true);

      const followUp = await conversationTurnFixture(projectId, { message: '继续修改刚才的页面' });
      expect((await followUp()).events).toContain('linked-true-explicit-true-request-instruction-false');
      expect(await pending()).toEqual([]);

      const config = JSON.parse(await fsp.readFile(configFile, 'utf8')) as {
        permission?: { external_directory?: Record<string, string> };
      };
      expect(config.permission?.external_directory?.[explicit]).toBe('allow');
      expect(config.permission?.external_directory?.[`${explicit}${sep}**`]).toBe('allow');
    });

    const detail = await fetch(projectUrl);
    const metadata = (await detail.json() as { project?: { metadata?: ProjectMetadata } }).project?.metadata;
    expect(metadata?.linkedWritableDirs).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')('automatically asks for directory write access on each user turn', async () => {
    const folder = await fsp.realpath(mkdtempSync(join(tmpdir(), 'od-turn-dir-approval-')));
    tempDirs.push(folder);
    const projectId = `proj-${randomUUID()}`;
    const projectUrl = `${baseUrl}/api/projects/${projectId}`;
    const post = (url: string, body: object) => fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const project = await post(`${baseUrl}/api/projects`, { id: projectId, name: 'Turn directory approval', metadata: { linkedDirs: [folder] } });
    expect(project.ok).toBe(true);
    const { conversationId } = await project.json() as CreateProjectResponse;
    expect((await post(`${projectUrl}/linked-dir-access`, { dir: folder, writable: true })).ok).toBe(true);

    await withFakeAgent('opencode', `
const input = require('node:fs').readFileSync(0, 'utf8');
if (process.argv[2] === 'run') {
  const canWrite = input.includes('Linked directories (writable)') || input.includes('Linked code folders the user authorized you to write to');
  console.log(JSON.stringify({ type: 'text', part: { text: canWrite ? 'agent-launched-with-write' : 'agent-launched-for-read' } }));
}
`, async () => {
      const pending = async () => {
        const response = await fetch(`${projectUrl}/linked-dir-access-requests`);
        expect(response.ok).toBe(true);
        return (await response.json() as { requests: NonNullable<CreateLinkedDirAccessRequestResponse['request']>[] }).requests;
      };
      const readTurn = await conversationTurnFixture(projectId, { message: `Read the files in \`${folder}\`` });
      expect((await readTurn()).events).toContain('agent-launched-for-read');
      expect(await pending()).toEqual([]);

      const writeTurn = await conversationTurnFixture(projectId, { message: `生成页面并输出到 \`${folder}\`` });
      expect((await writeTurn()).events).not.toContain('agent-launched');
      const [request] = await pending();
      expect(request).toMatchObject({ conversationId, canonicalDir: folder, status: 'pending' });
      expect((await post(`${projectUrl}/linked-dir-access-requests/${request!.requestId}/resolve`, { approve: true })).ok).toBe(true);

      const resume = (requestId: string) => post(`${baseUrl}/api/runs`, {
        projectId, conversationId, agentId: 'opencode', assistantMessageId: randomUUID(), linkedDirAccessRequestId: requestId,
      });
      const continueAfterApproval = async (requestId: string) => {
        const continuation = await resume(requestId);
        expect(continuation.status).toBe(202);
        const { runId } = await continuation.json() as ChatRunCreateResponse;
        return fetch(`${baseUrl}/api/runs/${runId}/events`).then(response => response.text());
      };
      expect(await continueAfterApproval(request!.requestId)).toContain('agent-launched-with-write');

      const followUp = await conversationTurnFixture(projectId, { message: '继续修改刚才的页面' });
      expect((await followUp()).events).not.toContain('agent-launched');
      expect(await pending()).toEqual([expect.objectContaining({ canonicalDir: folder })]);

      const nextTurn = await conversationTurnFixture(projectId, { message: `更新 \`${join(folder, 'index.html')}\`` });
      expect((await nextTurn()).events).not.toContain('agent-launched');
      expect(await pending()).toEqual([expect.objectContaining({
        requestId: expect.not.stringMatching(request!.requestId), conversationId, canonicalDir: folder, status: 'pending',
      })]);
      expect((await resume(request!.requestId)).status).toBe(409);
      const [previous] = await pending();

      const other = await fsp.realpath(mkdtempSync(join(tmpdir(), 'od-extra-dir-approval-')));
      tempDirs.push(other);
      const multiple = await conversationTurnFixture(projectId, { message: `把文件分别保存到 \`${other}\` 和 \`${folder}\`` });
      expect((await multiple()).events).not.toContain('agent-launched');
      expect((await post(`${projectUrl}/linked-dir-access-requests/${previous!.requestId}/resolve`, { approve: true })).status).toBe(409);
      for (const dir of [other, folder]) {
        const requests = await pending();
        expect(requests).toEqual([expect.objectContaining({ canonicalDir: dir })]);
        const id = requests[0]!.requestId;
        expect((await post(`${projectUrl}/linked-dir-access-requests/${id}/resolve`, { approve: true })).ok).toBe(true);
        const events = await continueAfterApproval(id);
        if (dir === other) expect(events).not.toContain('agent-launched');
        else expect(events).toContain('agent-launched-with-write');
      }
      expect(await pending()).toEqual([]);
    });
  });

  it.skipIf(process.platform === 'win32')('asks for a separate external folder discovered from a denied file write', async () => {
    const folder = await fsp.realpath(mkdtempSync(join(tmpdir(), 'od-denied-write-')));
    tempDirs.push(folder);
    const projectId = `proj-${randomUUID()}`;
    const project = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'Discovered destination' }),
    });
    expect(project.ok).toBe(true);
    await withFakeAgent('opencode', `
require('node:fs').readFileSync(0, 'utf8');
if (process.argv[2] === 'run') {
  console.log(JSON.stringify({ type: 'tool_use', sessionID: 'root', part: {
    tool: 'write', callID: 'write-file', state: {
      status: 'error', input: { filePath: ${JSON.stringify(join(folder, 'page.html'))} },
      error: 'The user rejected permission to use this specific tool call.'
    }
  }}));
}
`, async () => {
      const start = await conversationTurnFixture(projectId, { message: 'Publish to the configured destination' });
      const { events } = await start();
      expect(events).not.toContain('AGENT_EXECUTION_FAILED');
      const pending = await fetch(`${baseUrl}/api/projects/${projectId}/linked-dir-access-requests`);
      expect(await pending.json()).toMatchObject({ requests: [{ canonicalDir: folder, status: 'pending' }] });
    });
  });

  it.runIf(process.platform === 'win32')('rejects an agent-discovered directory without creating a card', async () => {
    const folder = await fsp.realpath(mkdtempSync(join(tmpdir(), 'od-windows-denied-write-')));
    tempDirs.push(folder);
    const projectId = `proj-${randomUUID()}`;
    const project = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'Windows discovered destination' }),
    });
    expect(project.ok).toBe(true);

    await withFakeAgent('opencode', `
require('node:fs').readFileSync(0, 'utf8');
if (process.argv[2] === 'run') {
  console.log(JSON.stringify({ type: 'tool_use', sessionID: 'root', part: {
    tool: 'write', callID: 'write-file', state: {
      status: 'error', input: { filePath: ${JSON.stringify(join(folder, 'page.html'))} },
      error: 'The user rejected permission to use this specific tool call.'
    }
  }}));
}
`, async () => {
      const start = await conversationTurnFixture(projectId, { message: 'Publish to the configured destination' });
      const { events, status } = await start();
      expect(status).toBe('failed');
      expect(events).toContain('Windows does not prompt for directory access');
      const pending = await fetch(`${baseUrl}/api/projects/${projectId}/linked-dir-access-requests`);
      expect(await pending.json()).toMatchObject({ requests: [] });
    });
  });

  it.skipIf(process.platform === 'win32')('continues with refreshed linked-dir permissions and keeps the original user turn', async ({ onTestFinished }) => {
    const coverPng = await sharp({
      create: { width: 426, height: 284, channels: 3, background: 'darkblue' },
    }).composite([{
      input: await sharp({ create: { width: 213, height: 284, channels: 3, background: 'coral' } }).png().toBuffer(),
      top: 0, left: 0,
    }]).png().toBuffer();
    const capture = vi.spyOn(representativePage, 'capturePreviewCover')
      .mockImplementation(async (_browser, url) => {
        const html = await fetch(url);
        return html.ok && (await html.text()).includes('<!doctype html>') ? coverPng.toString('base64') : null;
      });
    onTestFinished(() => { capture.mockRestore(); });
    const dir = mkdtempSync(join(tmpdir(), 'od-chat-linked-dir-'));
    tempDirs.push(dir);
    const canonicalDir = await fsp.realpath(dir);
    const createdPath = join(canonicalDir, '设计 #1.html');
    const updatedPath = join(canonicalDir, 'notes.md');
    await fsp.writeFile(updatedPath, 'before');
    await fsp.writeFile(join(canonicalDir, 'unchanged.md'), 'leave this alone');
    await fsp.writeFile(join(canonicalDir, 'theme.css'), 'main { color: red }');
    const projectId = `proj-${randomUUID()}`;
    const requestPath = `/api/projects/${projectId}/linked-dir-access-requests`;
    const projectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'Linked folder', metadata: { linkedDirs: [dir] } }),
    });
    expect(projectResponse.ok).toBe(true);
    const { conversationId } = await projectResponse.json() as CreateProjectResponse;

    await withFakeAgent('opencode', `
const fs = require('node:fs');
const input = fs.readFileSync(0, 'utf8');
async function run() {
  const writable = input.includes('Linked code folders the user authorized you to write to')
    || input.includes('Linked directories (writable)');
  if (!writable) {
    const response = await fetch(process.env.OD_DAEMON_URL + ${JSON.stringify(requestPath)}, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + process.env.OD_TOOL_TOKEN },
      body: JSON.stringify({ dir: ${JSON.stringify(dir)}, reason: 'Update the linked folder' }),
    });
    if (!response.ok) throw new Error('Write request was rejected: ' + response.status);
  } else if (!input.includes('Run the linked folder workflow') || !input.includes('read-only-folder') || !input.includes('Continue the work in progress')) {
    throw new Error('The continuation lost the prior conversation');
  } else {
    fs.writeFileSync(${JSON.stringify(createdPath)}, '<!doctype html>');
    fs.writeFileSync(${JSON.stringify(updatedPath)}, 'updated notes');
  }
  if (writable && (
    input.includes('treat them like the working directory')
    || !input.includes('Keep an explicitly chosen external target')
    || !input.includes('A preview comment targets the annotated artifact')
    || !input.includes('Never mirror edits between copies')
    || !input.includes('If the copies differ')
  )) {
    console.log(JSON.stringify({ type: 'text', part: { text: 'missing-copy-edit-guard' } }));
    return;
  }
  console.log(JSON.stringify({ type: 'text', part: { text: writable ? 'writable-folder' : 'read-only-folder' } }));
}
if (process.argv[2] === 'run') run().catch(() => { process.exitCode = 1; });
`, async () => {
      const first = await conversationTurnFixture(projectId, { message: 'Run the linked folder workflow' });
      const firstRun = await first();
      expect(firstRun.events).toContain('read-only-folder');

      const messagesUrl = `${baseUrl}/api/projects/${projectId}/conversations/${conversationId}/messages`;
      const readMessages = async () => {
        const response = await fetch(messagesUrl);
        expect(response.ok).toBe(true);
        return (await response.json() as { messages: { id: string; role: string; content: string }[] }).messages;
      };
      const before = await readMessages();
      const originalReply = before.find(message => message.role === 'assistant');
      expect(originalReply?.content).toContain('read-only-folder');

      const list = await fetch(`${baseUrl}${requestPath}`);
      const { requests } = await list.json() as { requests: NonNullable<CreateLinkedDirAccessRequestResponse['request']>[] };
      expect(requests).toEqual([expect.objectContaining({
        source: 'agent', conversationId, canonicalDir, assistantMessageId: originalReply?.id,
      })]);

      const approved = await fetch(`${baseUrl}${requestPath}/${requests[0]!.requestId}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approve: true }),
      });
      expect(approved.ok).toBe(true);

      const continuation = await fetch(`${baseUrl}/api/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId,
          conversationId,
          executionSelection: { kind: 'cli', agentId: 'opencode' },
          assistantMessageId: randomUUID(),
          linkedDirAccessRequestId: requests[0]!.requestId,
        }),
      });
      expect(continuation.status).toBe(202);
      const { runId } = await continuation.json() as ChatRunCreateResponse;
      const events = await fetch(`${baseUrl}/api/runs/${runId}/events`);
      const stream = await events.text();
      expect(stream).toContain('writable-folder');
      expect(stream).toContain('linked_files_changed');
      const after = await readMessages();
      expect(after.filter(message => message.role === 'user')).toEqual(before.filter(message => message.role === 'user'));
      expect(after.at(-1)).toMatchObject({ role: 'assistant', content: 'writable-folder' });
      expect(after.at(-1)).toMatchObject({ events: expect.arrayContaining([{
        kind: 'linked_files_changed',
        files: expect.arrayContaining([
          { path: createdPath, change: 'created' },
          { path: updatedPath, change: 'updated' },
        ]),
      }]) });
      expect(stream).not.toContain('unchanged.md');

      const previewResponse = await fetch(`${baseUrl}/api/projects/${projectId}/linked-file-preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath: createdPath }),
      });
      expect(previewResponse.status).toBe(200);
      const preview = await previewResponse.json() as LinkedFilePreviewResponse;
      expect(preview).toMatchObject({ kind: 'html', name: '设计 #1.html' });
      if (!('url' in preview)) throw new Error('Expected an HTML preview URL');
      const htmlUrl = new URL(preview.url, baseUrl);
      const html = await fetch(htmlUrl);
      expect(html.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
      expect(await html.text()).toContain('<!doctype html>');
      const css = await fetch(new URL('theme.css', htmlUrl), { headers: { Origin: 'null' } });
      expect(css.status).toBe(200);
      expect(await css.text()).toContain('color: red');
      const unrelated = await fetch(new URL('unchanged.md', htmlUrl));
      expect(unrelated.status).toBe(404);
      const checkLinkedFile = (filePath: string) => fetch(`${baseUrl}/api/projects/${projectId}/linked-file-preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath, checkOnly: true }),
      });
      expect((await checkLinkedFile(createdPath)).status).toBe(204);
      const missing = await checkLinkedFile(join(canonicalDir, 'missing.html'));
      expect(missing.status).toBe(404);
      expect(await missing.json()).toMatchObject({ error: { code: 'FILE_NOT_FOUND' } });
      await vi.waitFor(async () => {
        const cover = await fetch(`${baseUrl}/api/projects/${projectId}/cover`);
        expect(cover.headers.get('content-type')).toContain('image/png');
        const pixels = await sharp(Buffer.from(await cover.arrayBuffer())).raw().toBuffer();
        expect(pixels).toEqual(await sharp(coverPng).raw().toBuffer());
      }, { timeout: 5000 });
      expect(capture).toHaveBeenCalledOnce();
      expect(capture.mock.calls[0]?.[1]).toContain(encodeURIComponent('设计 #1.html'));
    });
  });

  it('supports offline preview for generated files in a conversation-designated external folder', async ({ onTestFinished }) => {
    const capture = vi.spyOn(representativePage, 'capturePreviewCover').mockResolvedValue(null);
    const openLocalFile = vi.spyOn(browserOpen, 'openLocalFileInDefaultBrowser').mockResolvedValue(true);
    const openBrowser = vi.spyOn(browserOpen, 'openBrowser').mockImplementation(() => {
      const child = new EventEmitter() as ChildProcess;
      queueMicrotask(() => {
        child.emit('spawn');
        child.emit('exit', 0);
      });
      return child;
    });
    onTestFinished(() => { capture.mockRestore(); openLocalFile.mockRestore(); openBrowser.mockRestore(); });
    const root = mkdtempSync(join(tmpdir(), 'od-external-output-'));
    tempDirs.push(root);
    const folder = join(await fsp.realpath(root), '交付 文件');
    await fsp.mkdir(folder);
    const html = join(folder, '交付 #1.html');
    const css = join(folder, 'theme.css');
    const script = join(folder, '交互 #1.js');
    const image = join(folder, '封面.svg');
    const existing = join(folder, 'existing.md');
    await fsp.writeFile(existing, 'previous work');
    const projectId = `proj-${randomUUID()}`;
    const project = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'External output folder' }),
    });
    expect(project.ok).toBe(true);

    await withFakeAgent('opencode', `
const fs = require('node:fs');
const input = fs.readFileSync(0, 'utf8');
if (process.argv[2] === 'run') {
  if (!input.includes('Offline HTML deliverables outside the task directory')) {
    throw new Error('The offline delivery guidance is missing.');
  }
  fs.writeFileSync(${JSON.stringify(html)}, '<!doctype html><link rel="stylesheet" href="./theme.css"><main>Offline output</main>');
  fs.writeFileSync(${JSON.stringify(css)}, 'main { color: blue }');
  fs.writeFileSync(${JSON.stringify(script)}, 'console.log("example");');
  fs.writeFileSync(${JSON.stringify(image)}, '<svg xmlns="http://www.w3.org/2000/svg" />');
  console.log(JSON.stringify({ type: 'text', part: { text: 'Output ready' } }));
}
`, async () => {
      const start = await conversationTurnFixture(projectId, { message: `生成页面并输出到 \`${folder}\`` });
      const requestsUrl = `${baseUrl}/api/projects/${projectId}/linked-dir-access-requests`;
      let events: string;
      if (process.platform === 'win32') {
        events = (await start()).events;
        expect(events).toContain('Output ready');
        expect(await fetch(requestsUrl).then(response => response.json()))
          .toMatchObject({ requests: [] });
      } else {
        expect((await start()).events).not.toContain('Output ready');
        const { requests } = await fetch(requestsUrl).then(response => response.json()) as {
          requests: NonNullable<CreateLinkedDirAccessRequestResponse['request']>[];
        };
        expect(requests).toEqual([expect.objectContaining({ canonicalDir: folder })]);
        const approved = await fetch(`${requestsUrl}/${requests[0]!.requestId}/resolve`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ approve: true }),
        });
        expect(approved.ok).toBe(true);
        expect(await approved.json()).not.toHaveProperty('project.metadata.linkedDirs');
        const resumed = await fetch(`${baseUrl}/api/runs`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId, conversationId: requests[0]!.conversationId, agentId: 'opencode',
            assistantMessageId: randomUUID(), linkedDirAccessRequestId: requests[0]!.requestId,
          }),
        });
        expect(resumed.status).toBe(202);
        const { runId } = await resumed.json() as ChatRunCreateResponse;
        events = await fetch(`${baseUrl}/api/runs/${runId}/events`).then(response => response.text());
      }
      expect(events).toContain('linked_files_changed');
      expect(events).toContain('交付 #1.html');
      expect(events).not.toContain('existing.md');

      const requestPreview = (body: object) => fetch(`${baseUrl}/api/projects/${projectId}/linked-file-preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const response = await requestPreview({ filePath: html });
      expect(response.status).toBe(200);
      const preview = await response.json() as LinkedFilePreviewResponse;
      if (!('url' in preview)) throw new Error('Expected an external HTML preview');
      expect(await fetch(new URL(preview.url, baseUrl)).then(result => result.text())).toContain('Offline output');
      expect(await fetch(new URL('theme.css', new URL(preview.url, baseUrl))).then(result => result.text())).toContain('color: blue');

      const webOrigin = new URL(baseUrl);
      webOrigin.port = webOrigin.port === '45123' ? '45124' : '45123';
      const previousWebPort = process.env.OD_WEB_PORT;
      process.env.OD_WEB_PORT = webOrigin.port;
      try {
        const forwardedPreview = await fetch(new URL(preview.url, baseUrl), {
          headers: { 'X-Forwarded-Host': webOrigin.host },
        });
        const previewScope = new URL('./', new URL(preview.url, webOrigin)).href;
        const policy = forwardedPreview.headers.get('content-security-policy');
        expect(policy).toContain(`style-src 'unsafe-inline' ${previewScope};`);
        expect(policy).toContain(`img-src data: ${previewScope};`);
        const untrustedPreview = await fetch(new URL(preview.url, baseUrl), {
          headers: { 'X-Forwarded-Host': `untrusted.example:${webOrigin.port}` },
        });
        const untrustedPolicy = untrustedPreview.headers.get('content-security-policy');
        expect(untrustedPolicy).not.toContain('untrusted.example');
        expect(untrustedPolicy).toContain(new URL('./', new URL(preview.url, baseUrl)).href);
      } finally {
        if (previousWebPort === undefined) delete process.env.OD_WEB_PORT;
        else process.env.OD_WEB_PORT = previousWebPort;
      }
      expect((await requestPreview({ filePath: existing })).status).toBe(404);
      expect((await requestPreview({ checkOnly: true, fileUrl: pathToFileURL(existing).href })).status).toBe(204);
      const missing = await requestPreview({ checkOnly: true, fileUrl: pathToFileURL(join(folder, 'missing.html')).href });
      expect(missing.status).toBe(404);
      expect(await missing.json()).toMatchObject({ error: { code: 'FILE_NOT_FOUND' } });

      expect(openLocalFile).not.toHaveBeenCalled();
      for (const filePath of [html, css, script, image]) {
        expect((await requestPreview({ filePath, openInBrowser: true })).status).toBe(204);
        expect(openLocalFile).toHaveBeenLastCalledWith(pathToFileURL(filePath));
      }
      expect(openBrowser).not.toHaveBeenCalled();

      openLocalFile.mockResolvedValue(false);
      for (const [filePath, mime, content] of [
        [css, 'text/plain', 'color: blue'],
        [script, 'text/plain', 'console.log'],
        [image, 'image/svg+xml', '<svg'],
      ] as const) {
        expect((await requestPreview({ filePath, openInBrowser: true })).status).toBe(204);
        const browserUrl = new URL(openBrowser.mock.lastCall![0]);
        expect(browserUrl.origin).toBe(baseUrl);
        expect(browserUrl.pathname).toContain(encodeURIComponent(filePath.slice(folder.length + 1)));
        const result = await fetch(browserUrl);
        expect(result.headers.get('content-type')).toContain(mime);
        expect(await result.text()).toContain(content);
      }
      expect((await requestPreview({ filePath: existing, openInBrowser: true })).status).toBe(404);
      expect(openLocalFile).toHaveBeenCalledTimes(7);
      expect(openBrowser).toHaveBeenCalledTimes(3);
    });
  });

  it('marks submitted discovery form answers as the active turn before the transcript', async () => {
    const captureDir = mkdtempSync(join(tmpdir(), 'od-form-answer-prompt-'));
    tempDirs.push(captureDir);
    const capturePath = join(captureDir, 'prompt.txt');
    const previousCapturePath = process.env.OD_CAPTURE_PROMPT_PATH;
    process.env.OD_CAPTURE_PROMPT_PATH = capturePath;
    try {
      await withFakeAgent(
        'opencode',
        `
const fs = require('node:fs');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  fs.writeFileSync(process.env.OD_CAPTURE_PROMPT_PATH, input, 'utf8');
  console.log(JSON.stringify({ type: 'text', part: { text: 'building now' } }));
});
`,
        async () => {
          const formAnswers = [
            '[form answers — discovery]',
            '- output: Dashboard / tool UI',
            '- brand: Pick a direction for me [value: pick_direction]',
          ].join('\n');
          const transcript = [
            '## user',
            'Design a metrics dashboard.',
            '',
            '## assistant',
            '<question-form id="discovery" title="Quick brief — 30 seconds"></question-form>',
            '',
            '## user',
            formAnswers,
          ].join('\n');

          const createResponse = await fetch(`${baseUrl}/api/runs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              agentId: 'opencode',
              message: transcript,
              currentPrompt: formAnswers,
            }),
          });
          expect(createResponse.status).toBe(202);
          const { runId } = await createResponse.json() as { runId: string };
          const statusBody = await waitForRunStatus(baseUrl, runId);

          expect(statusBody.status).toBe('succeeded');
          expect(existsSync(capturePath)).toBe(true);
          const prompt = readFileSync(capturePath, 'utf8');
          const transitionIdx = prompt.indexOf('## Latest user turn - form answers submitted');
          const transcriptIdx = prompt.indexOf('## Full conversation transcript');
          expect(transitionIdx).toBeGreaterThan(-1);
          expect(transcriptIdx).toBeGreaterThan(transitionIdx);
          expect(prompt).toContain(
            'The user has answered the discovery form. Do not re-emit the answered form or repeat fields it already answered.',
          );
          expect(prompt).toContain(
            'Apply the submitted answers and continue with RULE 2 / RULE 3 or the matching active workflow.',
          );
          expect(prompt).toContain(
            'Only if a new, materially blocking requirement remains unresolved',
          );
          expect(prompt).toContain(formAnswers);
        },
      );
    } finally {
      if (previousCapturePath == null) {
        delete process.env.OD_CAPTURE_PROMPT_PATH;
      } else {
        process.env.OD_CAPTURE_PROMPT_PATH = previousCapturePath;
      }
    }
  });

  it('does not detect or persist Open Design intent signals in native mode', async () => {
    // Red spec for specs/current/intent-signal-cache-hotfix.md §3 case 6 (R2).
    // History is trimmed on agent switch (scopeHistoryToAgent) and
    // non-transcript clients never resend prior turns, so a deck signal that
    // fired on turn 1 must persist on the conversation row — recomputing it
    // from the scanned text alone lets it flip OFF again and re-sends the
    // ~17K stable block in both directions.
    const MAYBE_DECK_HEADING = '## If this brief is a slide deck / keynote / presentation';
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for intent-signal latch tests');
    }

    const projectId = `proj-${randomUUID()}`;
    const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: projectId, name: 'Intent signal latch fixture' }),
    });
    expect(createProjectResponse.ok).toBe(true);

    const createConversationResponse = await fetch(
      `${baseUrl}/api/projects/${projectId}/conversations`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    expect(createConversationResponse.ok).toBe(true);
    const { conversation } = await createConversationResponse.json() as {
      conversation: { id: string };
    };
    const conversationId = conversation.id;

    const captureDir = mkdtempSync(join(tmpdir(), 'od-intent-latch-'));
    tempDirs.push(captureDir);
    const previousCapturePath = process.env.OD_CAPTURE_PROMPT_PATH;
    try {
      await withFakeAgent(
        'opencode',
        `
const fs = require('node:fs');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  fs.writeFileSync(process.env.OD_CAPTURE_PROMPT_PATH, input, 'utf8');
  console.log(JSON.stringify({ type: 'text', part: { text: 'ok' } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
});
`,
        async () => {
          const runTurn = async (
            turn: { message: string; currentPrompt: string },
            capturePath: string,
          ): Promise<string> => {
            process.env.OD_CAPTURE_PROMPT_PATH = capturePath;
            const response = await fetch(`${baseUrl}/api/runs`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                agentId: 'opencode',
                projectId,
                conversationId,
                message: turn.message,
                currentPrompt: turn.currentPrompt,
              }),
            });
            expect(response.status).toBe(202);
            const { runId } = await response.json() as { runId: string };
            const statusBody = await waitForRunStatus(baseUrl, runId);
            expect(statusBody.status).toBe('succeeded');
            return readFileSync(capturePath, 'utf8');
          };

          // Native mode forwards the request without adding a deck framework.
          const deckBrief = '帮我做一份路演材料，先出内容大纲';
          const turn1Prompt = await runTurn(
            { message: `## user\n${deckBrief}`, currentPrompt: deckBrief },
            join(captureDir, 'turn1.txt'),
          );
          expect(turn1Prompt).not.toContain(MAYBE_DECK_HEADING);

          // A later turn remains free of host-injected deck instructions.
          const followUp = '把主色调调亮一点';
          const turn2Prompt = await runTurn(
            { message: `## user\n${followUp}`, currentPrompt: followUp },
            join(captureDir, 'turn2.txt'),
          );
          expect(turn2Prompt).not.toContain(MAYBE_DECK_HEADING);

          // Native mode never mutates the conversation's intent-signal latch.
          const dbFile = resolve(process.env.OD_DATA_DIR as string, 'app.sqlite');
          const sqlite = new Database(dbFile, { readonly: true });
          try {
            const row = sqlite
              .prepare(`SELECT intent_signals_json AS intentSignalsJson FROM conversations WHERE id = ?`)
              .get(conversationId) as { intentSignalsJson: string | null } | undefined;
            expect(row?.intentSignalsJson).toBeNull();
          } finally {
            sqlite.close();
          }
        },
      );
    } finally {
      if (previousCapturePath == null) {
        delete process.env.OD_CAPTURE_PROMPT_PATH;
      } else {
        process.env.OD_CAPTURE_PROMPT_PATH = previousCapturePath;
      }
    }
  });

  it('ignores a project design system in native chat runs', async () => {
    const projectId = `project-ds-${randomUUID()}`;
    const projectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Project DS fixture',
        designSystemId: 'apple',
        skipDiscoveryBrief: true,
      }),
    });
    expect(projectResponse.ok).toBe(true);

    const conversationId = `conv-${randomUUID()}`;
    await withFakeAgent(
      'opencode',
      `
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  prompt += chunk;
});
process.stdin.on('end', () => {
  const checks = [
    prompt.includes('## Active design system') ? 'has-active-design-system' : 'missing-active-design-system',
    prompt.includes('Treat the following DESIGN.md as authoritative') ? 'has-design-system-contract' : 'missing-design-system-contract',
  ];
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: checks.join('\\n') } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId,
            conversationId,
            message: 'draft a branded artifact',
          }),
        });
        const body = await response.text();

        expect(response.ok).toBe(true);
        expect(body).toContain('missing-active-design-system');
        expect(body).toContain('missing-design-system-contract');
        expect(body).not.toContain('has-active-design-system');
        expect(body).not.toContain('has-design-system-contract');

        const runsResponse = await fetch(
          `${baseUrl}/api/runs?conversationId=${encodeURIComponent(conversationId)}`,
        );
        const runsBody = await runsResponse.json() as {
          runs: Array<{
            designSystemId: string | null;
            designSystemRequestedId: string | null;
            designSystemSelectionSource: string | null;
            designSystemDigest: string | null;
            promptCache?: { hit: boolean; missReason: string | null };
          }>;
        };
        expect(runsBody.runs).toHaveLength(1);
        expect(runsBody.runs[0]).toMatchObject({
          designSystemId: null,
          designSystemRequestedId: null,
          designSystemSelectionSource: 'none',
          designSystemDigest: null,
          promptCache: { hit: false, missReason: 'new-session' },
        });
      },
    );
  });

  it('does not compose another member Personal design system from a persisted project id', async () => {
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for Workspace design-system prompt tests');
    }
    const workspaceFixture =
      await createPersonalWorkspaceBoundProjectFixture('Foreign Personal DS prompt fixture');
    const workspaceId = workspaceFixture.headers['x-od-workspace-id'];
    const foreignMemberId = `foreign-member-${randomUUID()}`;
    const dirId = `foreign-prompt-${randomUUID()}`;
    const designSystemId = `user:${dirId}`;
    const secretMarker = `FOREIGN_PERSONAL_DS_${randomUUID()}`;
    const designSystemDir = resolve(process.env.OD_DATA_DIR, 'design-systems', dirId);
    await fsp.mkdir(designSystemDir, { recursive: true });
    await fsp.writeFile(
      resolve(designSystemDir, 'DESIGN.md'),
      `# Foreign Personal design system\n\n${secretMarker}\n`,
      'utf8',
    );
    await fsp.writeFile(
      resolve(designSystemDir, 'metadata.json'),
      `${JSON.stringify({
        title: 'Foreign Personal design system',
        status: 'published',
        workspaceId,
      }, null, 2)}\n`,
      'utf8',
    );

    const sqlite = new Database(resolve(process.env.OD_DATA_DIR, 'app.sqlite'));
    try {
      ensureWorkspaceResource(
        sqlite as never,
        'design_system',
        workspaceId,
        designSystemId,
        {
          visibility: 'personal',
          resourceState: 'active',
          createdByWorkspaceMemberId: foreignMemberId,
          updatedByWorkspaceMemberId: foreignMemberId,
        },
      );
      sqlite.prepare('UPDATE projects SET design_system_id = ? WHERE id = ?')
        .run(designSystemId, workspaceFixture.projectId);
    } finally {
      sqlite.close();
    }

    try {
      await withFakeAgent(
        'opencode',
        `
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { prompt += chunk; });
process.stdin.on('end', () => {
  const result = prompt.includes(${JSON.stringify(secretMarker)})
    ? 'foreign-personal-design-system-leaked'
    : 'foreign-personal-design-system-blocked';
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: result } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
        async () => {
          const response = await fetch(`${baseUrl}/api/chat`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...workspaceFixture.headers,
            },
            body: JSON.stringify({
              agentId: 'opencode',
              projectId: workspaceFixture.projectId,
              message: 'draft without reading another member private brand',
            }),
          });
          const body = await response.text();

          expect(response.ok).toBe(true);
          expect(body).toContain('foreign-personal-design-system-blocked');
          expect(body).not.toContain('foreign-personal-design-system-leaked');
        },
      );
    } finally {
      await fsp.rm(designSystemDir, { recursive: true, force: true });
    }
  });

  // Design-system composition is retired: a bound project design system must
  // no longer reach the prompt, even while its files still exist on disk.
  it('does not compose the project creator Personal design system', async () => {
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for Workspace design-system prompt tests');
    }
    const workspaceFixture =
      await createPersonalWorkspaceBoundProjectFixture('Own Personal DS prompt fixture');
    const workspaceId = workspaceFixture.headers['x-od-workspace-id'];
    const workspaceMemberId = workspaceFixture.headers['x-od-workspace-member-id'];
    const dirId = `own-personal-prompt-${randomUUID()}`;
    const designSystemId = `user:${dirId}`;
    const personalMarker = `OWN_PERSONAL_DS_${randomUUID()}`;
    const designSystemDir = resolve(process.env.OD_DATA_DIR, 'design-systems', dirId);
    await fsp.mkdir(designSystemDir, { recursive: true });
    await fsp.writeFile(
      resolve(designSystemDir, 'DESIGN.md'),
      `# Own Personal design system\n\n${personalMarker}\n`,
      'utf8',
    );
    await fsp.writeFile(
      resolve(designSystemDir, 'metadata.json'),
      `${JSON.stringify({
        title: 'Own Personal design system',
        status: 'published',
        workspaceId,
      }, null, 2)}\n`,
      'utf8',
    );

    const sqlite = new Database(resolve(process.env.OD_DATA_DIR, 'app.sqlite'));
    try {
      ensureWorkspaceResource(
        sqlite as never,
        'design_system',
        workspaceId,
        designSystemId,
        {
          visibility: 'personal',
          resourceState: 'active',
          createdByWorkspaceMemberId: workspaceMemberId,
          updatedByWorkspaceMemberId: workspaceMemberId,
        },
      );
      sqlite.prepare('UPDATE projects SET design_system_id = ? WHERE id = ?')
        .run(designSystemId, workspaceFixture.projectId);
    } finally {
      sqlite.close();
    }

    try {
      await withFakeAgent(
        'opencode',
        `
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { prompt += chunk; });
process.stdin.on('end', () => {
  const result = prompt.includes(${JSON.stringify(personalMarker)})
    ? 'own-personal-design-system-visible'
    : 'own-personal-design-system-missing';
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: result } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
        async () => {
          const response = await fetch(`${baseUrl}/api/chat`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...workspaceFixture.headers,
            },
            body: JSON.stringify({
              agentId: 'opencode',
              projectId: workspaceFixture.projectId,
              message: 'draft with my Personal brand',
            }),
          });
          const body = await response.text();

          expect(response.ok).toBe(true);
          expect(body).toContain('own-personal-design-system-missing');
          expect(body).not.toContain('own-personal-design-system-visible');
        },
      );
    } finally {
      await fsp.rm(designSystemDir, { recursive: true, force: true });
    }
  });

  // Retired composition: a Team-bound design system must stay out of the
  // prompt, and a Team run must still leave same-slug Personal and foreign
  // projects untouched.
  it('does not compose a Team design system and leaves same-slug Personal and foreign projects untouched', async () => {
    if (!process.env.OD_DATA_DIR) {
      throw new Error('OD_DATA_DIR is required for Workspace design-system prompt tests');
    }
    const projectId = `proj-${randomUUID()}`;
    const workspaceId = `team-ws-${randomUUID()}`;
    const workspaceMemberId = `team-member-${randomUUID()}`;
    const personalBackingProjectId = `personal-ds-project-${randomUUID()}`;
    const foreignProjectId = `foreign-project-${randomUUID()}`;
    for (const [id, name] of [
      [projectId, 'Team DS prompt fixture'],
      [personalBackingProjectId, 'Personal DS backing project'],
      [foreignProjectId, 'Foreign project'],
    ]) {
      const createProjectResponse = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, name }),
      });
      expect(createProjectResponse.ok).toBe(true);
    }

    const dirId = `team-prompt-${randomUUID()}`;
    const designSystemId = `user:${dirId}`;
    const teamMarker = `TEAM_DS_${randomUUID()}`;
    const teamTokensMarker = `TEAM_TOKENS_${randomUUID()}`;
    const globalMarker = `GLOBAL_DS_${randomUUID()}`;
    const globalTokensMarker = `GLOBAL_TOKENS_${randomUUID()}`;
    const foreignProjectMarker = `FOREIGN_PROJECT_DS_${randomUUID()}`;
    const designSystemsRoot = resolve(process.env.OD_DATA_DIR, 'design-systems');
    const designSystemDir = resolve(
      teamResourceWorkspaceRoot(designSystemsRoot, workspaceId),
      dirId,
    );
    const globalDesignSystemDir = resolve(designSystemsRoot, dirId);
    await fsp.mkdir(designSystemDir, { recursive: true });
    await fsp.mkdir(globalDesignSystemDir, { recursive: true });
    await fsp.writeFile(
      resolve(designSystemDir, 'DESIGN.md'),
      `# Team design system\n\n${teamMarker}\n`,
      'utf8',
    );
    await fsp.writeFile(
      resolve(designSystemDir, 'tokens.css'),
      `:root { --team-marker: ${teamTokensMarker}; }\n`,
      'utf8',
    );
    await fsp.writeFile(
      resolve(designSystemDir, 'metadata.json'),
      `${JSON.stringify({
        title: 'Team design system',
        status: 'published',
        teamSynced: true,
        workspaceId,
        projectId: foreignProjectId,
      }, null, 2)}\n`,
      'utf8',
    );
    await fsp.writeFile(
      resolve(globalDesignSystemDir, 'DESIGN.md'),
      `# Global design system\n\n${globalMarker}\n`,
      'utf8',
    );
    await fsp.writeFile(
      resolve(globalDesignSystemDir, 'tokens.css'),
      `:root { --global-marker: ${globalTokensMarker}; }\n`,
      'utf8',
    );
    await fsp.writeFile(
      resolve(globalDesignSystemDir, 'metadata.json'),
      `${JSON.stringify({
        title: 'Global design system',
        status: 'published',
        projectId: personalBackingProjectId,
      }, null, 2)}\n`,
      'utf8',
    );

    const projectsRoot = resolve(process.env.OD_DATA_DIR, 'projects');
    await Promise.all([
      fsp.mkdir(resolve(projectsRoot, personalBackingProjectId), { recursive: true }),
      fsp.mkdir(resolve(projectsRoot, foreignProjectId), { recursive: true }),
    ]);
    await fsp.writeFile(
      resolve(projectsRoot, personalBackingProjectId, 'DESIGN.md'),
      '# Personal backing project\n\nMust remain untouched by a Team run.\n',
      'utf8',
    );
    await fsp.writeFile(
      resolve(projectsRoot, foreignProjectId, 'DESIGN.md'),
      `# Foreign project\n\n${foreignProjectMarker}\n`,
      'utf8',
    );

    const sqlite = new Database(resolve(process.env.OD_DATA_DIR, 'app.sqlite'));
    let personalBackingProjectBefore: ReturnType<typeof getProject>;
    let projectCountBefore = 0;
    try {
      ensureWorkspaceProject(sqlite as never, {
        projectId,
        workspaceId,
        visibility: 'team',
        createdByWorkspaceMemberId: workspaceMemberId,
      });
      ensureWorkspaceProject(sqlite as never, {
        projectId: personalBackingProjectId,
        workspaceId: `personal-ws-${randomUUID()}`,
        visibility: 'personal',
        createdByWorkspaceMemberId: `personal-member-${randomUUID()}`,
      });
      ensureWorkspaceProject(sqlite as never, {
        projectId: foreignProjectId,
        workspaceId: `foreign-ws-${randomUUID()}`,
        visibility: 'personal',
        createdByWorkspaceMemberId: `foreign-member-${randomUUID()}`,
      });
      ensureWorkspaceResource(
        sqlite as never,
        'design_system',
        workspaceId,
        workspaceTeamDesignSystemBindingResourceId(workspaceId, designSystemId),
        {
          visibility: 'team',
          resourceState: 'active',
          createdByWorkspaceMemberId: workspaceMemberId,
          updatedByWorkspaceMemberId: workspaceMemberId,
        },
      );
      sqlite.prepare('UPDATE projects SET design_system_id = ? WHERE id = ?')
        .run(designSystemId, projectId);
      personalBackingProjectBefore = getProject(
        sqlite as never,
        personalBackingProjectId,
      );
      projectCountBefore = (
        sqlite.prepare('SELECT COUNT(*) AS count FROM projects').get() as { count: number }
      ).count;
    } finally {
      sqlite.close();
    }

    try {
      await withFakeAgent(
        'opencode',
        `
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { prompt += chunk; });
process.stdin.on('end', () => {
  const result = prompt.includes(${JSON.stringify(teamMarker)})
    && prompt.includes(${JSON.stringify(teamTokensMarker)})
    && !prompt.includes(${JSON.stringify(globalMarker)})
    && !prompt.includes(${JSON.stringify(globalTokensMarker)})
    && !prompt.includes(${JSON.stringify(foreignProjectMarker)})
    ? 'team-design-system-visible'
    : 'team-design-system-missing';
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: result } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
        async () => {
          const response = await fetch(`${baseUrl}/api/chat`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-od-workspace-id': workspaceId,
              'x-od-workspace-member-id': workspaceMemberId,
              'x-od-workspace-type': 'team',
              'x-od-workspace-role': 'owner',
            },
            body: JSON.stringify({
              agentId: 'opencode',
              projectId,
              message: 'draft with the Team brand',
            }),
          });
          const body = await response.text();

          const verificationDb = new Database(
            resolve(process.env.OD_DATA_DIR as string, 'app.sqlite'),
          );
          try {
            expect.soft(
              getProject(verificationDb as never, personalBackingProjectId),
            ).toEqual(personalBackingProjectBefore);
            expect.soft(
              (verificationDb.prepare('SELECT COUNT(*) AS count FROM projects').get() as {
                count: number;
              }).count,
            ).toBe(projectCountBefore);
          } finally {
            verificationDb.close();
          }

          expect.soft(response.ok).toBe(true);
          expect.soft(body).toContain('team-design-system-missing');
          expect.soft(body).not.toContain('team-design-system-visible');
        },
      );
    } finally {
      await fsp.rm(designSystemDir, { recursive: true, force: true });
      await fsp.rm(globalDesignSystemDir, { recursive: true, force: true });
    }
  });

  it('ignores a requested design system in native mode', async () => {
    const missingDesignSystemId = `missing-ds-${randomUUID()}`;
    const projectId = `project-missing-ds-${randomUUID()}`;
    const projectResponse = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: projectId,
        name: 'Missing project DS fixture',
        skipDiscoveryBrief: true,
      }),
    });
    expect(projectResponse.ok).toBe(true);

    const conversationId = `conv-${randomUUID()}`;
    await withFakeAgent(
      'opencode',
      `
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  prompt += chunk;
});
process.stdin.on('end', () => {
  const checks = [
    prompt.includes('## Active design system') ? 'has-active-design-system' : 'missing-active-design-system',
    prompt.includes('Treat the following DESIGN.md as authoritative') ? 'has-design-system-contract' : 'missing-design-system-contract',
  ];
  console.log(JSON.stringify({ type: 'step_start' }));
  console.log(JSON.stringify({ type: 'text', part: { text: checks.join('\\n') } }));
  console.log(JSON.stringify({ type: 'step_finish', part: { tokens: { input: 1, output: 1 } } }));
  process.exit(0);
});
`,
      async () => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            agentId: 'opencode',
            projectId,
            conversationId,
            designSystemId: missingDesignSystemId,
            message: 'draft a branded artifact',
          }),
        });
        const body = await response.text();

        expect(response.ok).toBe(true);
        expect(body).toContain('missing-design-system-contract');
        expect(body).not.toContain('has-design-system-contract');

        const runsResponse = await fetch(
          `${baseUrl}/api/runs?conversationId=${encodeURIComponent(conversationId)}`,
        );
        const runsBody = await runsResponse.json() as {
          runs: Array<{
            designSystemId: string | null;
            designSystemRequestedId: string | null;
            designSystemSelectionSource: string | null;
            designSystemDigest: string | null;
          }>;
        };
        expect(runsBody.runs).toHaveLength(1);
        expect(runsBody.runs[0]).toMatchObject({
          designSystemId: null,
          designSystemRequestedId: null,
          designSystemSelectionSource: 'none',
          designSystemDigest: null,
        });
      },
    );
  });
});

describe('daemon run creation during shutdown', () => {
  it('rejects new run creation while shutdown cleanup is still in flight', async () => {
    const previousGrace = process.env.OD_CHAT_RUN_SHUTDOWN_GRACE_MS;
    process.env.OD_CHAT_RUN_SHUTDOWN_GRACE_MS = '100';
    const started = await startServer({ port: 0, returnServer: true }) as {
      url: string;
      server: http.Server;
      shutdown: () => Promise<void>;
    };
    try {
      await withFakeAgent(
        'opencode',
        `
process.on('SIGTERM', () => {});
setInterval(() => {}, 1000);
`,
        async () => {
          const activeResponse = await fetch(`${started.url}/api/runs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ agentId: 'opencode', message: 'hello' }),
          });
          expect(activeResponse.status).toBe(202);
          const { runId } = await activeResponse.json() as { runId: string };
          await waitForRunStatus(started.url, runId, (status) => status === 'running');

          const shutdownPromise = started.shutdown();

          const runResponse = await fetch(`${started.url}/api/runs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ agentId: 'opencode', message: 'late run' }),
          });
          const chatResponse = await fetch(`${started.url}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ agentId: 'opencode', message: 'late chat' }),
          });

          expect(runResponse.status).toBe(503);
          expect(chatResponse.status).toBe(503);
          await shutdownPromise;
        },
      );
    } finally {
      if (previousGrace == null) {
        delete process.env.OD_CHAT_RUN_SHUTDOWN_GRACE_MS;
      } else {
        process.env.OD_CHAT_RUN_SHUTDOWN_GRACE_MS = previousGrace;
      }
      await new Promise<void>((resolve) => started.server.close(() => resolve()));
    }
  });
});

async function readSseUntil(response: Response, marker: string): Promise<string> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let body = '';
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const { done, value } = await reader.read();
    if (done) return body;
    body += decoder.decode(value, { stream: true });
    if (body.includes(marker)) return body;
  }
  return body;
}

async function waitForRunStatus(
  baseUrl: string,
  runId: string,
  done: (status: string) => boolean = (status) => status !== 'queued' && status !== 'running',
): Promise<{ status: string }> {
  let lastStatus = 'unknown';
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const statusResponse = await fetch(`${baseUrl}/api/runs/${runId}`);
    const statusBody = await statusResponse.json() as { status: string };
    lastStatus = statusBody.status;
    if (done(statusBody.status)) return statusBody;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`run did not reach expected status; last status: ${lastStatus}`);
}

describe('chat prompt helpers', () => {
  it('appends a final prompt override after the client system prompt and removes earlier duplicates', () => {
    const override = '## Final runtime policy\nUse the shared media dispatcher.';
    const clientMediaContract =
      '## Media generation contract\nclient contract wins unless a later override says otherwise';

    const prompt = composeLiveInstructionPrompt({
      daemonSystemPrompt: `daemon prompt\n${override}`,
      runtimeToolPrompt: 'runtime tools',
      clientSystemPrompt: clientMediaContract,
      finalPromptOverride: override,
    });

    const clientIdx = prompt.indexOf(clientMediaContract);
    const overrideIdx = prompt.indexOf('## Final runtime policy');
    expect(clientIdx).toBeGreaterThan(-1);
    expect(overrideIdx).toBeGreaterThan(clientIdx);
    expect(prompt.match(/## Final runtime policy/g)).toHaveLength(1);
  });

  it('defaults enabled research without an explicit query to the current message', () => {
    const prompt = resolveResearchCommandContract(
      { enabled: true },
      'EV market 2025 trends',
    );

    expect(prompt).toContain('Canonical query for this run:');
    expect(prompt).toContain('EV market 2025 trends');
    expect(prompt).toContain('the first tool action must be the research command');

    const explicit = resolveResearchCommandContract(
      { enabled: true, query: 'explicit canonical query' },
      'legacy full transcript must not replace it',
    );
    expect(explicit).toContain('explicit canonical query');
    expect(explicit).not.toContain('legacy full transcript must not replace it');
  });

  it('resolves design-system selection precedence for run prompt composition', () => {
    expect(resolveEffectiveDesignSystemSelection({
      requestDesignSystemId: 'request-ds',
      pluginDesignSystemId: 'plugin-ds',
      projectDesignSystemId: 'project-ds',
      appDefaultDesignSystemId: 'default-ds',
    })).toEqual({ id: 'request-ds', source: 'request' });

    expect(resolveEffectiveDesignSystemSelection({
      pluginDesignSystemId: 'plugin-ds',
      projectDesignSystemId: 'project-ds',
      appDefaultDesignSystemId: 'default-ds',
    })).toEqual({ id: 'plugin-ds', source: 'plugin' });

    expect(resolveEffectiveDesignSystemSelection({
      projectDesignSystemId: 'project-ds',
      appDefaultDesignSystemId: 'default-ds',
    })).toEqual({ id: 'project-ds', source: 'project' });

    expect(resolveEffectiveDesignSystemSelection({
      requestDesignSystemId: null,
      projectDesignSystemId: 'project-ds',
      disabledDesignSystemIds: ['project-ds'],
      allowAppDefault: false,
    })).toEqual({ id: null, source: 'none' });

    expect(resolveEffectiveDesignSystemSelection({
      appDefaultDesignSystemId: 'default-ds',
    })).toEqual({ id: 'default-ds', source: 'app-default' });

    expect(resolveEffectiveDesignSystemSelection({
      appDefaultDesignSystemId: 'default-ds',
      allowAppDefault: false,
    })).toEqual({ id: null, source: 'none' });
  });

  it('extracts the primary design-system id from a plugin snapshot', () => {
    expect(designSystemIdFromPluginSnapshot({
      resolvedContext: {
        items: [
          { kind: 'skill', id: 'landing' },
          { kind: 'design-system', id: 'secondary' },
          { kind: 'design-system', id: 'primary', primary: true },
        ],
      },
    })).toBe('primary');

    expect(designSystemIdFromPluginSnapshot({
      resolvedContext: {
        items: [
          { kind: 'design-system', id: 'fallback' },
        ],
      },
    })).toBe('fallback');

    expect(designSystemIdFromPluginSnapshot({ resolvedContext: { items: [] } })).toBeNull();
  });

  it('describes stable prompt cache hits and miss reasons', () => {
    expect(describeStablePromptCache({
      isResuming: false,
      storedStablePromptHash: null,
      currentStableHash: 'hash-a',
    })).toEqual({
      stablePromptHash: 'hash-a',
      hit: false,
      missReason: 'new-session',
      changedSections: null,
    });

    expect(describeStablePromptCache({
      isResuming: true,
      storedStablePromptHash: 'hash-a',
      currentStableHash: 'hash-a',
    })).toEqual({
      stablePromptHash: 'hash-a',
      hit: true,
      missReason: null,
      changedSections: null,
    });

    expect(describeStablePromptCache({
      isResuming: true,
      storedStablePromptHash: 'hash-a',
      currentStableHash: 'hash-b',
    })).toEqual({
      stablePromptHash: 'hash-b',
      hit: false,
      missReason: 'stable-prompt-changed',
      // No section map supplied: report no attribution rather than invent one.
      changedSections: null,
    });
  });

  it('names the drifted sections when a section map is supplied', () => {
    expect(describeStablePromptCache({
      isResuming: true,
      storedStablePromptHash: 'hash-a',
      currentStableHash: 'hash-b',
      storedStableSections: { memory: 'm1', skill: 's1' },
      currentStableSections: { memory: 'm2', skill: 's1' },
    })).toEqual({
      stablePromptHash: 'hash-b',
      hit: false,
      missReason: 'stable-prompt-changed',
      changedSections: ['memory'],
    });
  });

  it('reports unattributed drift when the prefix moved but no tracked section did', () => {
    // The hash is the source of truth, so this is a real miss; an empty list
    // would read as a drift with no cause instead of the coverage gap it is.
    expect(describeStablePromptCache({
      isResuming: true,
      storedStablePromptHash: 'hash-a',
      currentStableHash: 'hash-b',
      storedStableSections: { memory: 'm1' },
      currentStableSections: { memory: 'm1' },
    })).toMatchObject({
      missReason: 'stable-prompt-changed',
      changedSections: ['unattributed'],
    });
  });

  it('does not attribute sections for a missing stored hash', () => {
    // A legacy/reseeded row has no baseline to diff, so every section would
    // read as "changed" and drown the signal real drift carries.
    expect(describeStablePromptCache({
      isResuming: true,
      storedStablePromptHash: null,
      currentStableHash: 'hash-b',
      storedStableSections: null,
      currentStableSections: { memory: 'm1' },
    })).toEqual({
      stablePromptHash: 'hash-b',
      hit: false,
      missReason: 'missing-stored-hash',
      changedSections: null,
    });
  });

  it('does not grant media-specific extra directories to Codex', () => {
    const dirs = resolveChatExtraAllowedDirs({
      agentId: '  CoDeX  ',
      skillsDir: '/repo/skills',
      designSystemsDir: '/repo/design-systems',
      linkedDirs: ['/linked/reference'],
      existsSync: () => true,
    });

    expect(dirs).toEqual([]);
  });

  it('keeps resource and linked dirs for non-Codex agents', () => {
    const existingDirs = new Set([
      '/repo/skills',
      '/repo/design-systems',
      '/linked/reference',
    ]);
    const dirs = resolveChatExtraAllowedDirs({
      agentId: 'claude',
      skillsDir: '/repo/skills',
      designSystemsDir: '/repo/design-systems',
      linkedDirs: ['/linked/reference'],
      existsSync: (dir: string) => existingDirs.has(dir),
    });

    expect(dirs).toEqual([
      '/repo/skills',
      '/repo/design-systems',
      '/linked/reference',
    ]);
  });

  it('grants Codex only the linked dirs the user authorized for writing', () => {
    // Codex runs inside a real sandbox where every extra directory becomes a
    // writable root, so read-only reference code must stay out of its set.
    const existingDirs = new Set([
      '/repo/skills',
      '/linked/reference',
      '/linked/writable',
    ]);
    const dirs = resolveChatExtraAllowedDirs({
      agentId: 'codex',
      skillsDir: '/repo/skills',
      designSystemsDir: '/repo/design-systems',
      linkedDirs: ['/linked/reference'],
      linkedWritableDirs: ['/linked/writable'],
      existsSync: (dir: string) => existingDirs.has(dir),
    });

    expect(dirs).toEqual(['/linked/writable']);
  });

  it('keeps read-only and writable linked dirs for non-Codex agents', () => {
    const existingDirs = new Set([
      '/repo/skills',
      '/linked/reference',
      '/linked/writable',
    ]);
    const dirs = resolveChatExtraAllowedDirs({
      agentId: 'claude',
      skillsDir: '/repo/skills',
      designSystemsDir: '/repo/design-systems',
      linkedDirs: ['/linked/reference', '/linked/writable'],
      linkedWritableDirs: ['/linked/writable'],
      existsSync: (dir: string) => existingDirs.has(dir),
    });

    expect(dirs).toEqual([
      '/repo/skills',
      '/linked/reference',
      '/linked/writable',
    ]);
  });

});
