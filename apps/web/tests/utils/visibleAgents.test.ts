// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { AgentInfo } from '../../src/types';
import {
  availableVisibleAgentCount,
  deepSeekHarnessNeedsSetup,
  isVisibleLocalCliAgent,
  isInstalledLocalCliAgent,
  readInstalledCliNames,
  rememberInstalledCliNames,
} from '../../src/utils/visibleAgents';

function agent(partial: Partial<AgentInfo> & { id: string }): AgentInfo {
  return {
    name: partial.id,
    bin: partial.id,
    models: [],
    modelsSource: 'fallback',
    available: false,
    ...partial,
  } as AgentInfo;
}

describe('availableVisibleAgentCount', () => {
  // The rescan notice and the list underneath it must agree. `byok-opencode`
  // is available whenever OpenCode is installed but is never rendered, so
  // counting the raw detection list announced one more CLI than the user
  // could see — "3 available" sitting above a two-row list.
  it('excludes agents that are hidden from the picker', () => {
    const agents = [
      agent({ id: 'amr', available: true }),
      agent({ id: 'deepseek-harness', available: true }),
      agent({ id: 'byok-opencode', available: true }),
    ];

    expect(agents.filter((a) => a.available).length).toBe(3);
    expect(availableVisibleAgentCount(agents)).toBe(1);
  });

  it('ignores unavailable agents', () => {
    const agents = [
      agent({ id: 'deepseek-harness', available: true }),
      agent({ id: 'codex', available: false }),
    ];

    expect(availableVisibleAgentCount(agents)).toBe(1);
  });

  it('counts nothing when every agent is hidden or unavailable', () => {
    expect(
      availableVisibleAgentCount([
        agent({ id: 'byok-opencode', available: true }),
        agent({ id: 'codex', available: false }),
      ]),
    ).toBe(0);
  });
});

describe('isVisibleLocalCliAgent', () => {
  it('hides AMR and the internal BYOK OpenCode runtime', () => {
    expect(isVisibleLocalCliAgent({ id: 'amr' })).toBe(false);
    expect(isVisibleLocalCliAgent({ id: 'byok-opencode' })).toBe(false);
    expect(isVisibleLocalCliAgent({ id: 'opencode' })).toBe(true);
  });
});

describe('deepSeekHarnessNeedsSetup', () => {
  it.each(['version-probe-failed', 'runtime-profile-probe-failed'] as const)(
    'keeps a discovered CLI in the installed list after %s without offering reinstallation', (reason) => {
      const harness = agent({ id: 'deepseek-harness', path: '/bin/dsh', diagnostics: [{ reason, severity: 'warning', message: '' }] });
      expect(deepSeekHarnessNeedsSetup(harness)).toBe(false);
      expect(isInstalledLocalCliAgent(harness)).toBe(true);
      rememberInstalledCliNames([harness]);
      expect(readInstalledCliNames()).toEqual([{ id: harness.id, name: harness.name }]);
      rememberInstalledCliNames([]);
      expect(readInstalledCliNames()).toEqual([]);
    },
  );
  // The picker renders an unavailable DSH only when detection reported the
  // path it found. Detection that drops the path leaves the row invisible,
  // which is exactly how a broken CLI disappears instead of offering a fix.
  it('requires a resolved path alongside the profile diagnostic', () => {
    const withPath = agent({
      id: 'deepseek-harness',
      available: false,
      path: '/usr/local/bin/dsh',
      diagnostics: [{ reason: 'runtime-profile-incompatible', severity: 'error', message: '' }],
    });
    const withoutPath = agent({
      id: 'deepseek-harness',
      available: false,
      diagnostics: [{ reason: 'runtime-profile-incompatible', severity: 'error', message: '' }],
    });

    expect(deepSeekHarnessNeedsSetup(withPath)).toBe(true);
    expect(deepSeekHarnessNeedsSetup(withoutPath)).toBe(false);
  });
});
