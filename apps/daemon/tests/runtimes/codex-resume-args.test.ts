import { describe, expect, it } from 'vitest';
import {
  codexAgentDef,
  codexNeedsDangerFullAccessSandbox,
  codexOpenDesignShellEnvironmentArgs,
} from '../../src/runtimes/defs/codex.js';

// codex is capture-style: it mints its own thread id (reported on the stream's
// `thread.started` event) rather than accepting a daemon-minted one. So a
// create turn passes NO id (plain `exec`) and a resume turn replays the stored
// thread id as `exec resume <id>`. The id daemon-side `newSessionId` is ignored
// by codex on purpose.
describe('codex buildArgs session resume', () => {
  const THREAD = '019eef4f-7409-7c82-bebe-30504eed3959';

  it('places the full catalog override inside exec/resume, before the resume id', () => {
    for (const resumeSessionId of [undefined, THREAD]) {
      const args = codexAgentDef.buildArgs('prompt', [], [], {}, {
        codexModelCatalogPath: '/data/full catalog.json',
        ...(resumeSessionId ? { resumeSessionId } : {}),
      });
      expect(args[0]).toBe('exec');
      const index = args.indexOf('model_catalog_json="/data/full catalog.json"');
      expect(index).toBeGreaterThan(args.indexOf('resume'));
      expect(args[index - 1]).toBe('-c');
      if (resumeSessionId) expect(args.at(-1)).toBe(THREAD);
    }
  });

  it('injects managed stdio bridges through per-run config args', () => {
    const args = codexAgentDef.buildArgs('prompt', [], [], {}, {
      mcpBridges: [
        {
          id: 'himind',
          command: '/node',
          args: ['/od', 'mcp', 'himind'],
          env: { ELECTRON_RUN_AS_NODE: '1' },
          envVars: ['OD_DAEMON_URL', 'OD_TOOL_TOKEN'],
          approvalMode: 'approve',
        },
        {
          id: 'fde-research-reports',
          command: '/node',
          args: ['/od', 'mcp', 'ai-research'],
          env: { ELECTRON_RUN_AS_NODE: '1', NODE_USE_SYSTEM_CA: '1' },
        },
      ],
    });

    expect(args).toContain('mcp_servers.himind.command="/node"');
    expect(args).toContain('mcp_servers.himind.args=["/od","mcp","himind"]');
    expect(args).toContain(
      'mcp_servers.himind.env_vars=["OD_DAEMON_URL","OD_TOOL_TOKEN"]',
    );
    expect(args).toContain('mcp_servers.himind.env.ELECTRON_RUN_AS_NODE="1"');
    expect(args).toContain(
      'mcp_servers.himind.default_tools_approval_mode="approve"',
    );
    expect(args).toContain('mcp_servers.fde-research-reports.command="/node"');
    expect(args).toContain('mcp_servers.fde-research-reports.args=["/od","mcp","ai-research"]');
    expect(args).toContain('mcp_servers.fde-research-reports.env.ELECTRON_RUN_AS_NODE="1"');
    expect(args).toContain('mcp_servers.fde-research-reports.env.NODE_USE_SYSTEM_CA="1"');
    expect(
      args.some((arg) =>
        arg.includes('mcp_servers.fde-research-reports.default_tools_approval_mode='),
      ),
    ).toBe(false);
  });

  it('uses plain `exec` (no resume, no id) on a create turn', () => {
    const args = codexAgentDef.buildArgs('prompt', [], [], {}, {
      newSessionId: '11111111-1111-4111-8111-111111111111',
      resumeSessionId: null,
    });
    expect(args[0]).toBe('exec');
    expect(args).not.toContain('resume');
    // The minted daemon id must NOT leak into argv — codex would reject/ignore.
    expect(args).not.toContain('11111111-1111-4111-8111-111111111111');
    // Create turn keeps the `--sandbox` flag form.
    expect(args).toContain('--sandbox');
  });

  it('uses `exec resume <thread_id>` with the stored id on a resume turn', () => {
    const args = codexAgentDef.buildArgs('prompt', [], [], {}, {
      newSessionId: '22222222-2222-4222-8222-222222222222',
      resumeSessionId: THREAD,
    });
    expect(args.slice(0, 2)).toEqual(['exec', 'resume']);
    // The thread id is the trailing positional SESSION_ID arg.
    expect(args[args.length - 1]).toBe(THREAD);
  });

  it('passes sandbox via `-c sandbox_mode` on resume (never `--sandbox`, which resume rejects)', () => {
    const args = codexAgentDef.buildArgs('prompt', [], [], {}, {
      resumeSessionId: THREAD,
    });
    expect(args).not.toContain('--sandbox');
    expect(args.some((a) => a.startsWith('sandbox_mode='))).toBe(true);
    // The `-c key=value` override carries the same effective policy as create.
    const expectedSandbox = codexNeedsDangerFullAccessSandbox()
      ? 'danger-full-access'
      : 'workspace-write';
    expect(args).toContain('-c');
    expect(args).toContain(`sandbox_mode="${expectedSandbox}"`);
    expect(args.includes('sandbox_workspace_write.network_access=true'))
      .toBe(expectedSandbox === 'workspace-write');
  });

  it('keeps model + reasoning overrides ahead of the trailing thread id on resume', () => {
    const args = codexAgentDef.buildArgs(
      'prompt',
      [],
      [],
      { model: 'gpt-5.1-codex', reasoning: 'high' },
      { resumeSessionId: THREAD },
    );
    const idIndex = args.indexOf(THREAD);
    expect(idIndex).toBe(args.length - 1);
    const modelIndex = args.indexOf('--model');
    expect(modelIndex).toBeGreaterThan(-1);
    // Flags precede the positional session id.
    expect(modelIndex).toBeLessThan(idIndex);
  });

  it('excludes the create-only `-C` and `--add-dir` flags on resume (rejected by `exec resume`)', () => {
    const args = codexAgentDef.buildArgs(
      'prompt',
      [],
      ['/extra/writable/dir'],
      {},
      { resumeSessionId: THREAD, cwd: '/some/project/dir' },
    );
    // `codex exec resume` errors with "unexpected argument '-C' found" / same
    // for `--add-dir`, so a resume turn must not carry either — the daemon
    // spawns the child in the right cwd and the resumed session keeps its dirs.
    expect(args).not.toContain('-C');
    expect(args).not.toContain('--add-dir');
    expect(args).not.toContain('/some/project/dir');
    expect(args).not.toContain('/extra/writable/dir');
  });

  it('still passes `-C` and `--add-dir` on a create turn', () => {
    const args = codexAgentDef.buildArgs(
      'prompt',
      [],
      ['/extra/writable/dir'],
      {},
      { resumeSessionId: null, cwd: '/some/project/dir' },
    );
    expect(args[args.indexOf('-C') + 1]).toBe('/some/project/dir');
    expect(args[args.indexOf('--add-dir') + 1]).toBe('/extra/writable/dir');
  });

  it('uses plain `exec` when no session context is supplied (back-compat)', () => {
    const args = codexAgentDef.buildArgs('prompt', [], [], {}, {});
    expect(args[0]).toBe('exec');
    expect(args).not.toContain('resume');
  });

  it('carries only the HiDesign wrapper contract across Codex shell environment filtering', () => {
    const args = codexAgentDef.buildArgs('prompt', [], [], {}, {});
    const shellArgs = codexOpenDesignShellEnvironmentArgs();

    expect(args).toEqual(expect.arrayContaining(shellArgs));
    expect(shellArgs).toContain('allow_login_shell=false');
    expect(shellArgs).toContain('shell_environment_policy.inherit="all"');
    expect(shellArgs).toContain(
      'shell_environment_policy.ignore_default_excludes=true',
    );
    const includeOnly = shellArgs.find((arg) =>
      arg.startsWith('shell_environment_policy.include_only='),
    );
    expect(includeOnly).toContain('"PATH"');
    expect(includeOnly).toContain('"OD_NODE_BIN"');
    expect(includeOnly).not.toContain('"OD_HYPERFRAMES_BIN"');
    expect(includeOnly).toContain('"OD_BIN"');
    expect(includeOnly).toContain('"OD_DAEMON_URL"');
    expect(includeOnly).toContain('"OD_DEVTOOLS_CONTEXT"');
    expect(includeOnly).toContain('"OD_TOOL_TOKEN"');
    expect(includeOnly).toContain('"OD_DATA_DIR"');
    expect(includeOnly).toContain('"OD_PROJECT_ID"');
    expect(includeOnly).toContain('"OD_PROJECT_DIR"');
    expect(includeOnly).toContain('"OD_PROCESS_DIR"');
    expect(includeOnly).toContain('"OD_PROCESS_RELATIVE_DIR"');
    expect(includeOnly).toContain('"OD_TASK_INPUT_DIR"');
    expect(includeOnly).not.toContain('OPENAI_API_KEY');
    expect(includeOnly).not.toContain('OD_API_TOKEN');
  });

  it('declares CLI-managed, capture-style session resume', () => {
    expect(codexAgentDef.resumesSessionViaCli).toBe(true);
    expect(codexAgentDef.capturesSessionIdFromStream).toBe(true);
  });
});
