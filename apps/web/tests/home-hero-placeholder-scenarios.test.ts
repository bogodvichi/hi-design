import { describe, expect, it } from 'vitest';
import { findChip } from '../src/components/home-hero/chips';
import {
  advanceTypewriter,
  buildPlaceholderScenarios,
  DEFAULT_TYPEWRITER_TIMING,
  initialTypewriterState,
  irdmsPromptName,
  PLACEHOLDER_BASE_HINT_KEY,
  PLACEHOLDER_SCENARIO_DEFS,
  type TypewriterState,
} from '../src/components/home-hero/placeholderScenarios';
import { prototypeSubChipForSlug } from '../src/components/home-hero/sub-chips';
import { en } from '../src/i18n/locales/en';
import { tForLanguageTag } from '../src/i18n';
import { buildTaskPlaceholderScenarios } from '../src/components/taskPlaceholderScenarios';

const TIMING = DEFAULT_TYPEWRITER_TIMING;

describe('PLACEHOLDER_SCENARIO_DEFS bindings', () => {
  it('binds every scenario to an apply-scenario create chip that exists', () => {
    for (const def of PLACEHOLDER_SCENARIO_DEFS) {
      const chip = findChip(def.chipId);
      expect(chip, `chip "${def.chipId}" for scenario "${def.id}"`).toBeDefined();
      // One-click create reuses the rail's apply-scenario path; a chip that
      // navigates away (create-plugin / template / brand-kit) would dead-end.
      expect(chip?.action.kind, `scenario "${def.id}"`).toBe('apply-scenario');
      expect(chip?.group).toBe('create');
    }
  });

  it('binds a scene-specific scenario to a real second-level scene of its chip', () => {
    // A scene is a refinement of its parent chip, not a template of its own, so
    // a scenario names the parent AND the scene under it — never a scene alone.
    for (const def of PLACEHOLDER_SCENARIO_DEFS) {
      if (!def.prototypeSubtypeId) continue;
      expect(def.chipId, `scenario "${def.id}"`).toBe('prototype');
      expect(
        prototypeSubChipForSlug(def.prototypeSubtypeId)?.slug,
        `scene "${def.prototypeSubtypeId}" for scenario "${def.id}"`,
      ).toBe(def.prototypeSubtypeId);
    }
  });

  it('only binds create templates that actually render a carousel', () => {
    // These are the templates with hand-curated carousel lines. Other templates
    // can still render a carousel through prompt-example or label fallbacks.
    const SUPPORTED = new Set(['document', 'deck', 'prototype']);
    const used = new Set(PLACEHOLDER_SCENARIO_DEFS.map((d) => d.chipId));
    for (const chipId of used) {
      expect(SUPPORTED.has(chipId), `chipId "${chipId}" is not a carousel template`).toBe(true);
    }
    // Every supported template must keep at least one scenario of its OWN (not
    // only scene-specific ones) so picking it never strands the user on an
    // empty (non-cycling) carousel.
    for (const chipId of SUPPORTED) {
      expect(
        PLACEHOLDER_SCENARIO_DEFS.some((d) => d.chipId === chipId && !d.prototypeSubtypeId),
        `template "${chipId}" has no scenario`,
      ).toBe(true);
    }
  });

  it('keeps a curated carousel for each Prototype scene that had one as a chip', () => {
    // Mobile app and Wireframe were first-level chips with their own lines;
    // selecting the scene must still narrow to exactly those lines.
    for (const slug of ['mobile', 'wireframe']) {
      expect(
        PLACEHOLDER_SCENARIO_DEFS.some(
          (d) => d.chipId === 'prototype' && d.prototypeSubtypeId === slug,
        ),
        `scene "${slug}" has no scenario`,
      ).toBe(true);
    }
  });

  it('has unique scenario ids and a resolvable, non-empty English string per key', () => {
    const ids = PLACEHOLDER_SCENARIO_DEFS.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Every textKey (and the base hint) must resolve in the English Dict — the
    // typecheck enforces all 19 locales carry the key; this catches an empty
    // English value, which would render a blank placeholder.
    for (const def of PLACEHOLDER_SCENARIO_DEFS) {
      expect(en[def.textKey]?.trim().length, `en[${def.textKey}]`).toBeGreaterThan(0);
    }
    expect(en[PLACEHOLDER_BASE_HINT_KEY]?.trim().length, 'en[base hint]').toBeGreaterThan(0);
  });
});

describe('buildPlaceholderScenarios', () => {
  it('resolves the current directory label and never suggests an internal workspace id', () => {
    const scope = { workspaceId: 'w-1', workspaceName: 'w-1', workspaceKind: 'irdms' as const };
    expect(irdmsPromptName(scope)).toBeUndefined();
    expect(irdmsPromptName({ ...scope, workspaceName: 'huiV2.6.1' })).toBe('huiV2.6.1');
    expect(irdmsPromptName({ ...scope, workspaceKind: 'normal', workspaceName: '普通项目' })).toBeUndefined();
  });

  it('cycles through security R&D and scopes the same templates to an IRDMS project', () => {
    const input = { activeChipId: null, resolveTextKey: tForLanguageTag('zh-CN')! };
    const defaults = buildPlaceholderScenarios(input);
    expect(defaults).toHaveLength(20);
    expect(defaults.map(s => s.text).join(' ')).toMatch(/视频巡检.*竞品.*HTML.*测试用例/);
    const project = buildPlaceholderScenarios({ ...input, irdmsProjectName: 'huiV2.6.1' });
    expect(project).toHaveLength(12);
    expect(project.every(s => s.text.includes('【huiV2.6.1】'))).toBe(true);
    expect(project.some(s => s.text.includes('迭代需求'))).toBe(true);
    expect(buildPlaceholderScenarios({ ...input, irdmsProjectName: ' ' })).toEqual(defaults);
  });

  function idsFor(activeChipId: string | null, activePrototypeSubtypeId?: string | null) {
    return buildPlaceholderScenarios({
      activeChipId,
      activePrototypeSubtypeId,
      resolveTextKey: (key) => en[key],
    }).map((scenario) => scenario.id);
  }

  it('shows a task type its own lines and never another scene’s', () => {
    // Selecting 原型 alone must not start suggesting mobile-app or wireframe
    // lines: those belong to scenes the user has not chosen.
    expect(idsFor('prototype')).toEqual(['campusOverview', 'playbackHtml', 'cameraSetup', 'entryHtml', 'deviceList', 'statusLabels']);
  });

  it('narrows to a scene’s own lines once that scene is selected', () => {
    expect(idsFor('prototype', 'mobile')).toEqual(['alarmMobile']);
    expect(idsFor('prototype', 'wireframe')).toEqual(['monitorGrid', 'securityNavigation']);
  });

  it('keeps the parent’s lines for a scene that curates none of its own', () => {
    expect(idsFor('prototype', 'app-prototypes')).toEqual(idsFor('prototype'));
  });

  it('carries the scene a line belongs to so an empty-composer send can bind it', () => {
    // Nothing is selected yet, so the full rotation is offered; a scene line
    // still has to say which scene it would bind, or one-click create would
    // land on the bare parent and drop the refinement.
    const rotation = buildPlaceholderScenarios({
      activeChipId: null,
      resolveTextKey: (key) => en[key],
    });
    expect(rotation.find((scenario) => scenario.id === 'alarmMobile')).toMatchObject({
      chipId: 'prototype',
      prototypeSubtypeId: 'mobile',
    });
    expect(rotation.find((scenario) => scenario.id === 'campusOverview')?.prototypeSubtypeId)
      .toBeUndefined();
  });

  it('uses prompt examples as selected-chip carousel scenarios when no curated scenario exists', () => {
    const scenarios = buildPlaceholderScenarios({
      activeChipId: 'audio',
      resolveTextKey: (key) => en[key],
      examplesForChip: (chipId) => (
        chipId === 'audio'
          ? ['Generate a product startup sound']
          : []
      ),
    });

    expect(scenarios).toEqual([
      {
        id: 'audio-prompt-example-1',
        chipId: 'audio',
        text: 'Generate a product startup sound',
      },
    ]);
  });

  it('creates a submittable selected-chip fallback when neither curated scenarios nor prompt examples exist', () => {
    const scenarios = buildPlaceholderScenarios({
      activeChipId: 'live-artifact',
      resolveTextKey: (key) => en[key],
      fallbackForChip: (chipId) => (
        chipId === 'live-artifact'
          ? 'Create a Live artifact: Data-backed live dashboards'
          : null
      ),
    });

    expect(scenarios).toEqual([
      {
        id: 'live-artifact-fallback',
        chipId: 'live-artifact',
        text: 'Create a Live artifact: Data-backed live dashboards',
      },
    ]);
  });
});

describe('task suggestions', () => {
  const t = tForLanguageTag('zh-CN')!;
  const project = { t, irdmsProjectName: 'huiV2.6.1', messages: [] };

  it.each(['', '新建任务 1', '未命名任务', '测试123', '123456', '2026-12-30', 'Untitled task'])(
    'uses the project for a placeholder title "%s"', taskName => {
      const suggestions = buildTaskPlaceholderScenarios({ ...project, taskName });
      expect(suggestions[0]?.text).toBe('帮我分析【huiV2.6.1】的迭代需求');
    },
  );

  it.each(['门禁', '巡检', 'HUI 组件规范', 'huiV2.6.1'])('uses the task "%s" after a vague reply', taskName => {
    const suggestions = buildTaskPlaceholderScenarios({
      ...project, taskName, messages: [{ id: '1', role: 'user', content: '继续' }],
    });
    expect(suggestions.every(s => s.text.includes(taskName))).toBe(true);
  });

  it.each([
    ['已分析视频回放需求', 'PRD'], ['已完成页面设计', '信息层级'],
    ['已生成测试用例', '覆盖范围'], ['已完成竞品调研', '竞品功能对比表'],
  ])('recommends the next stage after %s', (content, expected) => {
    const suggestions = buildTaskPlaceholderScenarios({
      ...project, taskName: '其他', messages: [{ id: '1', role: 'assistant', content }],
    });
    expect(suggestions).toHaveLength(4);
    expect(suggestions[0]?.text).toContain(expected);
  });

  it('uses delivered HTML over an earlier request and recognizes multiple edits', () => {
    const messages = [
      { id: '1', role: 'user' as const, content: '修改页面布局' },
      { id: '2', role: 'assistant' as const, content: '完成', producedFiles: [
        { name: 'monitor.html', kind: 'html' as const, size: 1, mime: 'text/html', mtime: 1 },
      ] },
    ];
    expect(buildTaskPlaceholderScenarios({ t, messages })[0]?.text).toContain('HTML');
    expect(buildTaskPlaceholderScenarios({
      t, messages: [...messages, { id: '3', role: 'user', content: '调整按钮颜色' }],
    })[0]?.text).toContain('这几轮修改');
  });

  it('keeps the version visible in a short preview and the full name in the submitted prompt', () => {
    const name = '海康智慧园区综合安防管理平台标准版V2.6.1';
    const [first] = buildPlaceholderScenarios({ activeChipId: null, irdmsProjectName: name, resolveTextKey: t });
    expect(first?.text).toContain(name);
    expect(first?.displayText).toMatch(/海康.*….*V2\.6\.1】的迭代需求/);
  });
});

describe('advanceTypewriter', () => {
  // Run the machine to the next state that satisfies `done`, capping steps so a
  // logic regression fails fast instead of looping forever.
  function runUntil(
    start: TypewriterState,
    length: number,
    count: number,
    done: (s: TypewriterState) => boolean,
  ): TypewriterState {
    let state = start;
    for (let i = 0; i < 10_000; i += 1) {
      ({ state } = advanceTypewriter(state, length, count, TIMING, false));
      if (done(state)) return state;
    }
    throw new Error('advanceTypewriter did not reach the target state');
  }

  it('types one character at a time at the typing cadence', () => {
    const { state, delayMs } = advanceTypewriter(
      { index: 0, charCount: 0, phase: 'typing' },
      10,
      3,
      TIMING,
      false,
    );
    expect(state).toEqual({ index: 0, charCount: 1, phase: 'typing' });
    expect(delayMs).toBe(TIMING.typeMs);
  });

  it('holds once the full line is typed', () => {
    const { state, delayMs } = advanceTypewriter(
      { index: 0, charCount: 10, phase: 'typing' },
      10,
      3,
      TIMING,
      false,
    );
    expect(state.phase).toBe('holding');
    expect(delayMs).toBe(TIMING.holdMs);
  });

  it('cycles type → hold → delete → pause → next index with wraparound', () => {
    const length = 5;
    const count = 2;
    // From a fully typed last scenario, the next typing state must wrap to 0.
    const typed: TypewriterState = { index: 1, charCount: length, phase: 'typing' };
    const next = runUntil(typed, length, count, (s) => s.phase === 'typing' && s.charCount === 0);
    expect(next.index).toBe(0);
    expect(next.phase).toBe('typing');
    expect(next.charCount).toBe(0);
  });

  it('reduced motion advances whole lines and keeps full charCount', () => {
    const { state, delayMs } = advanceTypewriter(
      { index: 0, charCount: 0, phase: 'typing' },
      12,
      3,
      TIMING,
      true,
    );
    expect(state.index).toBe(1);
    expect(state.charCount).toBe(12);
    expect(delayMs).toBe(TIMING.holdMs);
  });

  it('starts empty on the first scenario', () => {
    expect(initialTypewriterState()).toEqual({ index: 0, charCount: 0, phase: 'typing' });
  });
});
