import { describe, expect, it } from 'vitest';
import {
  OD_NEXT_BUNDLE_ECHO_GUARD_V2,
  parseOdNextPromptBundleV2,
  type OdNextPromptBundleHeadV2,
  type OdNextPromptBundleRecipeIdentityV2,
} from '@open-design/contracts';

import {
  detectSkillInstallIntent,
  renderSkillInstallContract,
} from '../../src/prompts/skill-install-contract.js';
import { extractUserAuthoredSignalText } from '../../src/prompts/system.js';
import {
  composeChatAgentTextPayload,
  resolveSkillInstallContract,
} from '../../src/runtimes/chat-prompt-inputs.js';
import { assertSingleOdNextPromptBundleRoot } from '../../src/runtimes/od-next-exact-input.js';

describe('detectSkillInstallIntent', () => {
  it.each([
    'install the skill from https://github.com/acme/skills',
    'please import this Skill',
    'reinstall the skill',
    'download the skill at https://example.com/skill.tar.gz',
    'clone the skill repo',
    'set up the skill for me',
    'Can you install the skill?',
    '把 skill 装上',
    '帮我安装一个技能包',
    '把这个 skill 导入进来',
    '下载 https://github.com/acme/repo 这个 skill',
    '添加一个 skill',
    '把别的 skill 也装上',
    '帮别人安装 skill',
    '分别安装两个 skill',
  ])('fires on %s', (text) => {
    expect(detectSkillInstallIntent(text)).toBe(true);
  });

  it.each([
    "don't install the skill",
    'do not install any skill',
    'never install skills without asking',
    'how do I install a skill?',
    'what is the best way to install a skill',
    'should I install the skill?',
    '不要安装 skill',
    '先不用安装技能包',
    '怎么安装 skill？',
    '如何安装一个 skill',
    'uninstall the skill',
    'install the plugin',
    'the skill is installed already',
    'write a SKILL.md for me',
    'make the page show an install button',
  ])('stays quiet on %s', (text) => {
    expect(detectSkillInstallIntent(text)).toBe(false);
  });

  it('stays quiet without user-authored install text', () => {
    expect(detectSkillInstallIntent()).toBe(false);
    expect(detectSkillInstallIntent('', null, undefined)).toBe(false);
    expect(detectSkillInstallIntent('继续优化布局')).toBe(false);
  });

  it('scans every supplied fragment so a clarify-then-confirm flow keeps the contract', () => {
    const transcript = [
      '## user',
      '帮我安装一个 skill',
      '',
      '## assistant',
      '确认一下来源：是 GitHub 仓库还是压缩包？',
      '',
      '## user',
      '确认，用 GitHub 那个',
    ].join('\n');
    expect(detectSkillInstallIntent(
      extractUserAuthoredSignalText(transcript),
      extractUserAuthoredSignalText('确认，用 GitHub 那个'),
    )).toBe(true);
  });

  it('ignores install vocabulary that only an assistant turn carries', () => {
    const transcript = [
      '## user',
      '继续优化布局',
      '',
      '## assistant',
      '我可以运行 od skill install 把这个 skill 装进数据目录。',
    ].join('\n');
    expect(detectSkillInstallIntent(extractUserAuthoredSignalText(transcript))).toBe(false);
  });
});

describe('renderSkillInstallContract', () => {
  const contract = renderSkillInstallContract();

  it('names the daemon data directory as the only destination', () => {
    expect(contract).toContain('$OD_DATA_DIR/skills');
    expect(contract).toContain('skill install "<source>" --json');
    expect(contract).toContain('$OD_DAEMON_URL/api/skills/import');
  });

  it('forbids every other skills directory and installer', () => {
    for (const forbidden of [
      '~/.claude/skills',
      '~/.codex/skills',
      '$CODEX_HOME/skills',
      'project working directory',
      'npx skills add',
      '{"source":"local"',
      '{"source":"github"',
    ]) {
      expect(contract).toContain(forbidden);
    }
  });

  it('keeps a single top-level heading so the Bundle slot cannot invert', () => {
    const levels = [...contract.matchAll(/^(#{1,6})\s/gm)].map((match) => match[1]!.length);
    expect(levels[0]).toBe(2);
    expect(Math.min(...levels)).toBe(levels[0]);
    expect(levels).toHaveLength(1);
  });

  it('frames the install as a hard requirement and the sweep as a safety net', () => {
    expect(contract).toContain('hard requirement, not a suggestion');
    expect(contract).toContain('safety net, not an install path');
    expect(contract).toContain('Before you answer');
    expect(contract).toContain('do not report success');
  });
});

describe('resolveSkillInstallContract', () => {
  it('emits the contract only on an install turn', () => {
    expect(resolveSkillInstallContract('继续优化布局')).toBe('');
    expect(resolveSkillInstallContract('帮我安装一个 skill')).toBe(renderSkillInstallContract());
  });
});

function requestBundle(): {
  head: OdNextPromptBundleHeadV2;
  recipeIdentity: OdNextPromptBundleRecipeIdentityV2;
  runtimeFacts: string;
  taskType: string;
  attachments: string;
  taskConfiguration: string;
  stableContext: string;
  priorTranscript: string;
  frozenSkillPackage: string;
  requestInputFacts: string;
  userSelectedSkills: null;
} {
  return {
    head: {
      coreSystemPrompt: {
        executionBoundary: 'execution boundary',
        nativeExecution: { profile: 'filesystem', body: 'native execution' },
        discoveryAndPlanningSurface: 'planning surface',
        coreStrategy: 'core strategy',
        outputContract: 'output contract',
        echoGuard: OD_NEXT_BUNDLE_ECHO_GUARD_V2,
      },
      sessionSkills: {
        generalOrchestrationSkill: { skillName: 'general_orchestration', body: 'orchestration' },
        taskTypeSkill: { skillName: 'prototype', body: 'task skill' },
      },
      activeStages: [
        { name: 'discovery', atoms: [{ name: 'discovery-question-form', body: 'form atom' }] },
      ],
    },
    recipeIdentity: {
      recipe: 'od-next-plan-build-v2',
      strategyId: 'od-next-strategy',
      strategyVersion: '2.0.0',
      appliedSnapshot: 'snapshot-1',
      taskProfileVersion: '2.0.0',
    },
    runtimeFacts: '{"inputRefs":["request"]}',
    taskType: 'prototype',
    attachments: '',
    taskConfiguration: '{"schema":"open-design.od-next-task-configuration/v1","taskType":"prototype"}',
    stableContext: 'stable context',
    priorTranscript: '',
    frozenSkillPackage: '{"schema":"open-design.od-next-frozen-skill-package/v1","selectedSkills":[]}',
    requestInputFacts: '{"schema":"open-design.od-next-request-input-facts/v1","attachments":[]}',
    userSelectedSkills: null,
  };
}

describe('composeChatAgentTextPayload — Skill install contract placement', () => {
  const contract = renderSkillInstallContract();
  const payload = {
    formOverride: '',
    daemonSystemPrompt: 'daemon system',
    runtimeToolPrompt: 'runtime tools',
    researchCommandContract: 'research contract',
    runContextPrompt: 'run context',
    connectedExternalMcpReference: '',
    browserUnavailableGuard: '',
    titleGenerationDirective: '',
    clientSystemPrompt: '',
    cwdReference: '',
    linkedDirectoryReferences: '',
    echoGuard: '',
    requestOrStageText: '帮我安装一个 skill',
    projectAttachmentReferences: '',
    commentAttachmentReferences: '',
    imageReferences: '',
  };

  it('sits right after the research contract on the legacy path', () => {
    const result = composeChatAgentTextPayload({
      ...payload,
      skillInstallContract: contract,
    });
    expect(result.clientInstructionPrompt).toBe(
      ['research contract', contract, 'run context'].join('\n\n---\n\n'),
    );
    expect(result.composedPrompt).toContain('## Skill install contract');
  });

  it('adds nothing when the turn carries no install intent', () => {
    const result = composeChatAgentTextPayload({ ...payload, skillInstallContract: '' });
    expect(result.clientInstructionPrompt).toBe(
      ['research contract', 'run context'].join('\n\n---\n\n'),
    );
    expect(result.composedPrompt).not.toContain('## Skill install contract');
  });

  it('rides the canonical Bundle context slot on the OD Next request stage', () => {
    const exactText = composeChatAgentTextPayload({
      ...payload,
      skillInstallContract: contract,
      echoGuard: OD_NEXT_BUNDLE_ECHO_GUARD_V2,
      odNextRequestBundle: requestBundle(),
      strategyInputStage: 'request',
    }).composedPrompt;

    expect(() => assertSingleOdNextPromptBundleRoot(exactText)).not.toThrow();
    expect(exactText).toContain('<skill_install_contract>');
    expect(parseOdNextPromptBundleV2(exactText).context.skillInstallContract).toBe(contract);
  });

  it('omits the Bundle slot entirely when the turn carries no install intent', () => {
    const exactText = composeChatAgentTextPayload({
      ...payload,
      skillInstallContract: '',
      echoGuard: OD_NEXT_BUNDLE_ECHO_GUARD_V2,
      odNextRequestBundle: requestBundle(),
      strategyInputStage: 'request',
    }).composedPrompt;

    expect(exactText).not.toContain('skill_install_contract');
  });
});
