import { describe, expect, it } from 'vitest';
import { DEVELOPMENT_PREVIEW_TAB_ID } from '@open-design/contracts';

import {
  detectDeckIntentSignal,
  detectMediaIntentSignal,
  detectProjectGitWorkspaceIntent,
  detectPlatformIntentSignal,
  extractUserAuthoredSignalText,
  renderPageDeliveryHint,
} from '../../src/prompts/system.js';
import {
  shouldPrepareProjectGitRuntimeRunner,
  shouldPrepareProjectGitWorkspace,
} from '../../src/runtimes/project-git-workspace-intent.js';
import { renderProjectGitWorktreeHint } from '../../src/git-workspace.js';
import { emittedRenderableQuestionForm } from '../../src/question-form-detect.js';

describe('detectProjectGitWorkspaceIntent', () => {
  it('fires for explicit repository or file-deliverable work', () => {
    expect(detectProjectGitWorkspaceIntent('fix the login page')).toBe(true);
    expect(detectProjectGitWorkspaceIntent('帮我修改这个页面的样式')).toBe(true);
    expect(detectProjectGitWorkspaceIntent('pnpm build')).toBe(true);
    expect(detectProjectGitWorkspaceIntent('commit changes')).toBe(true);
    expect(detectProjectGitWorkspaceIntent('git status')).toBe(true);
    expect(detectProjectGitWorkspaceIntent('查看 Git 状态')).toBe(true);
    expect(detectProjectGitWorkspaceIntent('write the README')).toBe(true);
    expect(detectProjectGitWorkspaceIntent('生成一张海报')).toBe(true);
    expect(detectProjectGitWorkspaceIntent('@hui-design-demo 帮我生成一个设备管理工作台')).toBe(true);
    expect(detectProjectGitWorkspaceIntent('搭建数据分析看板')).toBe(true);
  });

  it('does not fire for conversation-only requests', () => {
    expect(detectProjectGitWorkspaceIntent('what framework does this project use?')).toBe(false);
    expect(detectProjectGitWorkspaceIntent('写一份项目总结')).toBe(false);
    expect(detectProjectGitWorkspaceIntent('总结这段代码')).toBe(false);
    expect(detectProjectGitWorkspaceIntent('write a project summary')).toBe(false);
    expect(detectProjectGitWorkspaceIntent('write copy for the landing page')).toBe(false);
    expect(detectProjectGitWorkspaceIntent('帮我做一份项目汇报')).toBe(false);
    expect(detectProjectGitWorkspaceIntent('给这个页面写文案')).toBe(false);
    expect(detectProjectGitWorkspaceIntent('only explain it, do not edit anything')).toBe(false);
    expect(detectProjectGitWorkspaceIntent('你好')).toBe(false);
    expect(detectProjectGitWorkspaceIntent('@build-tools 你好')).toBe(false);
    expect(detectProjectGitWorkspaceIntent('今天天气不错')).toBe(false);
  });

  it('uses only user-authored turns', () => {
    const msg = packTranscript([
      { role: 'user', body: '总结这个仓库的当前状态' },
      { role: 'assistant', body: '我可以修改文件并构建项目。' },
    ]);
    expect(detectProjectGitWorkspaceIntent(extractUserAuthoredSignalText(msg))).toBe(false);
  });
});

describe('shouldPrepareProjectGitWorkspace', () => {
  it.each([
    '生成一个数据分析看板，包含设备概览和趋势',
    '帮我设计一个工作台，包含运行概览、离线分析',
  ])('distinguishes page section names from a request for analysis: %s', currentPrompt => {
    expect(shouldPrepareProjectGitWorkspace({ currentPrompt })).toBe(true);
    expect(renderPageDeliveryHint({ kind: 'prototype' }, currentPrompt)).toContain('runnable HTML');
  });

  it.each(['生成一份工作台设计方案', '帮我生成设备管理工作台的设计思路', '生成工作台的说明文档'])(
    'keeps a request for text about a business UI conversational: %s', currentPrompt => {
      expect(shouldPrepareProjectGitWorkspace({ currentPrompt })).toBe(false);
      expect(renderPageDeliveryHint({ kind: 'prototype' }, currentPrompt)).toBe('');
    },
  );

  it.each(['先讨论', '取消', '为什么是仅对话？', '@hui-design-demo 先别改', '分析一下这个工作台'])(
    'does not resume a previous page after %s or a later unrelated form', currentPrompt => {
      const turns = [
        { role: 'user', body: '@hui-design-demo 帮我生成一个设备管理工作台页面' },
        { role: 'assistant', body: '请确认布局。' },
        { role: 'user', body: currentPrompt },
      ] as const;
      const message = packTranscript([...turns]);
      expect(shouldPrepareProjectGitWorkspace({ message, currentPrompt })).toBe(false);
      const form = '[form answers — survey]\n- 生成页面时喜欢什么颜色？: 蓝色';
      const followUp = packTranscript([...turns, { role: 'user', body: form }]);
      expect(shouldPrepareProjectGitWorkspace({ message: followUp, currentPrompt: form })).toBe(false);
    },
  );

  it.each(['@build-tools 你好', '@design-page 分析一下这个工作台', '先讨论，不要生成', '工作台', '写一份工作台设计方案'])(
    'does not infer a request to create files from %s', currentPrompt => {
      expect(shouldPrepareProjectGitWorkspace({ currentPrompt, message: currentPrompt })).toBe(false);
      expect(renderPageDeliveryHint({ kind: 'prototype' }, currentPrompt)).toBe('');
    },
  );

  it('keeps the requested workbench through consecutive business, layout and navigation answers until cancellation', () => {
    const brief = '@hui-design-demo 帮我生成一个设备管理工作台，使用纯侧边导航，包含工作台总览、设备台账、异常设备三个入口。';
    const turns = [{ role: 'user' as const, body: brief }];
    for (const currentPrompt of [
      '[form answers — device-workbench-scope]\n- 主要管理哪类设备？: 安防设备（摄像机、录像机、门禁设备等）',
      '[form answers — layout]\n- 布局: 概览与分析',
      '[form answers — navigation]\n- 导航: 纯侧边导航',
    ]) {
      turns.push({ role: 'user', body: currentPrompt });
      const message = packTranscript(turns);
      expect(shouldPrepareProjectGitWorkspace({ message, currentPrompt })).toBe(true);
      expect(shouldPrepareProjectGitWorkspace({ message })).toBe(true);
      expect(renderPageDeliveryHint({ kind: 'prototype' }, message, currentPrompt)).toContain('runnable HTML');
      expect(shouldPrepareProjectGitRuntimeRunner({ message, currentPrompt })).toBe(false);
    }
    const currentPrompt = '[form answers — confirmation]\n- 是否继续？: 取消生成';
    const message = packTranscript([...turns, { role: 'user', body: currentPrompt }]);
    expect(shouldPrepareProjectGitWorkspace({ message, currentPrompt })).toBe(false);
    expect(renderPageDeliveryHint({ kind: 'prototype' }, message, currentPrompt)).toBe('');
  });

  it.each([
    '@hui-design-demo 帮我生成一个设备管理工作台，使用纯侧边导航，包含工作台总览、设备台账、异常设备三个入口。',
    '@hui-design-demo 生成首页',
    '@design-kit @theme_2.0\n请设计一个仪表盘',
    '@界面设计 帮我创建列表页',
  ])('recognizes a page brief after leading skill mentions: %s', currentPrompt => {
    expect(shouldPrepareProjectGitWorkspace({ currentPrompt })).toBe(true);
    expect(renderPageDeliveryHint({ kind: 'prototype' }, currentPrompt)).toContain('runnable HTML');
    expect(extractUserAuthoredSignalText(currentPrompt)).toBe(currentPrompt);
  });

  it.each([
    '帮我生成一个设备管理工作台，使用纯侧边导航，包含工作台总览、设备台账、异常设备三个入口。',
    '帮我设计一个数据驾驶舱', '创建运营仪表盘', '制作管理后台', '搭建工单看板', '做一个监控大屏',
  ])('treats a requested business UI as a page deliverable: %s', currentPrompt => {
    expect(shouldPrepareProjectGitWorkspace({ currentPrompt })).toBe(true);
    expect(renderPageDeliveryHint({ kind: 'prototype' }, currentPrompt)).toContain('runnable HTML');
    expect(shouldPrepareProjectGitRuntimeRunner({ currentPrompt })).toBe(false);
  });

  it.each(['生成一个详情页', '创建列表页', '设计首页', '生成表单页', '做一个弹窗'])(
    'recognizes a requested UI deliverable: %s', (currentPrompt) => {
      expect(shouldPrepareProjectGitWorkspace({ currentPrompt })).toBe(true);
    },
  );

  const answers = '[form answers — detail-page]\n- 要生成哪个对象的详情页？: 充电车位详情\n- 希望采用哪种布局？: 概览详情（推荐，顶部概况＋分组信息）';
  it('continues page creation when a layout choice includes 概览', () => {
    const message = packTranscript([
      { role: 'user', body: '生成一个详情页' },
      { role: 'assistant', body: '<question-form id="detail-page">...</question-form>' },
      { role: 'user', body: answers },
    ]);
    expect(shouldPrepareProjectGitWorkspace({ message, currentPrompt: answers })).toBe(true);
    expect(shouldPrepareProjectGitWorkspace({ message })).toBe(true);
    const metadata = {
      kind: 'other', framework: 'vue',
      defaultGitBranch: { repositoryUrl: 'https://example.com/app.git', branch: 'feature/details', worktreeState: 'active' },
    } as const;
    const workspace = shouldPrepareProjectGitWorkspace({ message, currentPrompt: answers });
    const hint = renderProjectGitWorktreeHint(metadata, 'details', undefined, workspace)
      + renderPageDeliveryHint(metadata, message, answers);
    expect(hint).not.toContain('This request is conversation-only');
    expect(hint).toContain('<question-form id="page-delivery"');
    expect(hint).not.toContain('Implement the Vue page');
  });

  const vueProject = { kind: 'other', framework: 'vue' } as const;
  it('asks for a delivery choice before starting an ambiguous page in a Vue workspace', () => {
    const hint = renderPageDeliveryHint(vueProject, '生成一个详情页');
    expect(emittedRenderableQuestionForm(hint)).toBe(true);
    const body = /<question-form id="page-delivery"[^>]*>([\s\S]*?)<\/question-form>/.exec(hint)?.[1];
    const question = JSON.parse(body!).questions[0];
    expect(question).toMatchObject({ id: 'delivery', type: 'radio', required: true });
    expect(question.options.map((option: { value: string }) => option.value)).toEqual(['standalone-html', 'existing-vue']);
    expect(question.defaultValue ?? question.default).toBeUndefined();
    expect(hint).not.toContain('Implement the Vue page');
  });

  it.each([
    ['直接打开 [value: standalone-html]', 'standalone HTML'],
    ['在工程内实现 [value: existing-vue]', 'Implement the Vue page'],
    ['(skipped)', 'standalone HTML'],
    ['React 组件', 'custom delivery choice'],
  ])('applies %s from a combined brief without asking again', (choice, expected) => {
    const reply = '[form answers — page-delivery]\n- 怎么交付？: ' + choice + '\n- 页面主题: Vue 和 HTML 教程';
    const message = packTranscript([
      { role: 'user', body: '生成一个详情页' },
      { role: 'assistant', body: renderPageDeliveryHint(vueProject, '生成一个详情页') },
      { role: 'user', body: reply },
    ]);
    expect(renderPageDeliveryHint(vueProject, reply)).toContain(expected);
    if (expected === 'standalone HTML') {
      expect(renderPageDeliveryHint(vueProject, reply)).toContain('preserve all existing files, including index.html');
    }
    for (const current of [reply, answers, '[form answers — theme]\n- 内容主题: Vue 教程']) {
      const hint = renderPageDeliveryHint(vueProject, message, current);
      expect(hint).toContain(expected);
      expect(hint).not.toContain('<question-form');
    }
  });

  it('respects explicit framework choices and keeps unattended workflows noninteractive', () => {
    expect(renderPageDeliveryHint(vueProject, '生成一个 Vue 详情页')).toContain('Implement the Vue page');
    expect(renderPageDeliveryHint(vueProject, '生成一个详情页，不用 Vue')).toContain('standalone HTML');
    expect(renderPageDeliveryHint(vueProject, '生成一个详情页，用 Vue 还是 HTML？')).toContain('<question-form');
    expect(renderPageDeliveryHint(vueProject, '生成一个详情页', undefined, { unattended: true })).toContain('Implement the Vue page');
    expect(renderPageDeliveryHint({ ...vueProject, skipDiscoveryBrief: true }, '生成一个详情页')).not.toContain('<question-form');
    expect(renderPageDeliveryHint({ ...vueProject, intent: 'automation' }, '生成一个详情页')).toBe('');
  });

  it('keeps an explicit HTML brief through clarification even in a linked Vue repository', () => {
    const brief = '生成一个详情页的html';
    const currentPrompt = '[form answers — detail-page-brief]\n- 要生成哪类详情页？: 项目详情页\n- 页面主题和内容要求: f f f';
    const message = packTranscript([
      { role: 'user', body: brief },
      { role: 'assistant', body: '<question-form id="detail-page-brief">...</question-form>' },
      { role: 'user', body: currentPrompt },
    ]);
    for (const hint of [
      renderPageDeliveryHint(vueProject, message, currentPrompt),
      renderPageDeliveryHint(vueProject, message),
      renderPageDeliveryHint(vueProject, brief),
    ]) {
      expect(hint).toContain('standalone HTML');
      expect(hint).toContain('preserve all existing files, including index.html');
      expect(hint).toContain('design skills if the user explicitly requests them');
      expect(hint).not.toContain('Implement the Vue page');
    }
  });

  it.each(['生成一个html', '生成一个 HTML 文件', '做一个详情页，不用 Vue，直接交付 HTML'])(
    'prefers an explicit HTML file over the detected framework: %s', (brief) => {
      expect(renderPageDeliveryHint(vueProject, brief)).toContain('standalone HTML');
    },
  );

  it.each(['生成一个详情页，参考 demo.html', '生成一个详情页，不要 HTML', '生成一个详情页，编译成 HTML'])(
    'does not turn an HTML mention into a standalone request: %s', (brief) => {
      expect(renderPageDeliveryHint(vueProject, brief)).not.toContain('standalone HTML');
    },
  );

  it('uses only the latest format choice within the active page request', () => {
    const message = packTranscript([
      { role: 'user', body: '生成一个详情页的 HTML' },
      { role: 'user', body: '生成一个列表页' },
      { role: 'assistant', body: '选 HTML 吗？' },
      { role: 'user', body: '[form answers]\n- HTML 还是 Vue？: 默认' },
    ]);
    expect(renderPageDeliveryHint(vueProject, message)).toContain('<question-form id="page-delivery"');
    const html = message + '\n\n## user\n[form answers]\n- 交付格式: 单文件 HTML';
    expect(renderPageDeliveryHint(vueProject, html, answers)).toContain('standalone HTML');
    expect(renderPageDeliveryHint(vueProject, html, '[form answers]\n- 改用: Vue')).toContain('Vue page');
  });

  it('requests runnable page files only for page briefs on the default path', () => {
    expect(renderPageDeliveryHint({ kind: 'prototype' }, '生成一个详情页')).toContain('runnable HTML');
    expect(renderPageDeliveryHint({ kind: 'other' }, '生成一个详情页，包含商品图片')).toContain('runnable HTML');
    expect(renderPageDeliveryHint({ kind: 'other' }, '生成一个详情页效果图')).toBe('');
    expect(renderPageDeliveryHint({ kind: 'other' }, '生成一个详情页效果图，采用深色主题')).toBe('');
    expect(renderPageDeliveryHint({ kind: 'other' }, '只分析详情页')).toBe('');
    expect(renderPageDeliveryHint({ kind: 'image' }, '生成一个详情页')).toBe('');
  });

  it.each(['只回答问题', '不要修改代码', '先别改'])('honors %s in a clarification', (answer) => {
    const currentPrompt = '[form answers — detail-page]\n- 布局: 两栏\n- 备注: ' + answer;
    const message = packTranscript([
      { role: 'user', body: '生成一个详情页' },
      { role: 'user', body: currentPrompt },
    ]);
    expect(shouldPrepareProjectGitWorkspace({ message, currentPrompt })).toBe(false);
  });

  it('does not revive an old request from the question label or an unrelated form', () => {
    const message = packTranscript([
      { role: 'user', body: '生成一个详情页' },
      { role: 'user', body: '你喜欢什么颜色？' },
      { role: 'assistant', body: '生成一个详情页' },
      { role: 'user', body: '[form answers]\n- 生成一个详情页？: 蓝色' },
    ]);
    expect(shouldPrepareProjectGitWorkspace({ message })).toBe(false);
  });

  const preview = {
    id: 'preview', kind: 'browser', label: '工程预览',
    tabId: DEVELOPMENT_PREVIEW_TAB_ID, url: 'http://127.0.0.1:5173/',
  };
  const context = { workspaceItems: [preview] };

  it.each([
    '继续修改',
    '把图片换成此区域通栏',
    '我希望图形主图形放在右侧，文字在左侧，但是这个通栏都有背景',
  ])('uses the engineering preview as the edit target for %s', (currentPrompt) => {
    expect(shouldPrepareProjectGitWorkspace({ currentPrompt, context })).toBe(true);
  });

  it('uses the current project file as the edit target', () => {
    expect(shouldPrepareProjectGitWorkspace({
      currentPrompt: '继续修改', context: { currentFile: 'src/App.vue' },
    })).toBe(true);
  });

  it.each([
    undefined,
    { workspaceItems: [{ ...preview, tabId: 'browser-1' }] },
    { workspaceItems: [{ ...preview, url: 'https://example.test/' }] },
    { currentFile: '/external/src/App.vue' },
  ])('requires a project edit target for a contextual edit', (otherContext) => {
    expect(shouldPrepareProjectGitWorkspace({ currentPrompt: '继续修改', context: otherContext })).toBe(false);
  });

  it.each([
    '为什么没修改', '修改完了吗', '先别改，解释一下',
    '怎么修改这个 Vue 组件', '我希望知道把图片放在哪里',
  ])('keeps %s conversational after an earlier edit', (prompt) => {
    const message = packTranscript([
      { role: 'user', body: '修改当前 Vue 页面源码' },
      { role: 'assistant', body: '已修改。' },
      { role: 'user', body: prompt },
    ]);
    expect(shouldPrepareProjectGitWorkspace({ message, context })).toBe(false);
    expect(shouldPrepareProjectGitWorkspace({ message, currentPrompt: prompt, context })).toBe(false);
  });

  it('gives a developer tool action precedence and skips title generation', () => {
    expect(shouldPrepareProjectGitWorkspace({ currentPrompt: '', developmentAction: 'build' })).toBe(true);
    expect(shouldPrepareProjectGitWorkspace({
      currentPrompt: '继续修改', context, titleGeneration: true,
    })).toBe(false);
  });
});

describe('shouldPrepareProjectGitRuntimeRunner', () => {
  const answer = '[form answers — start-local-preview]\n- 是否启动此项目的本地预览服务？: 确认启动';
  const transcript = packTranscript([
    { role: 'user', body: '启动本地服务' },
    { role: 'assistant', body: '<question-form id="start-local-preview">...</question-form>' },
    { role: 'user', body: answer },
  ]);

  it.each([
    { message: transcript, currentPrompt: answer },
    { message: transcript },
    { currentPrompt: '[form answers — start-preview]\n- 是否启动当前项目的本地预览服务？: 确认启动' },
    { currentPrompt: '[form answers — preview-confirm]\n- Start a local preview?: Start [value: start-preview]' },
    { currentPrompt: '[form answers — preview-entry]\n- 选择预览入口: apps/web (pnpm dev) [value: preview-entry-1]' },
  ])('prepares the same Git runner for confirmed chat preview and Developer tools %#', (chat) => {
    expect(shouldPrepareProjectGitWorkspace(chat)).toBe(true);
    expect(shouldPrepareProjectGitRuntimeRunner(chat)).toBe(true);
  });

  it.each([
    '启动本地服务', '帮我启动一下本地预览服务。', '请启动当前项目的开发服务器',
    '把本地服务启动起来', '启动预览服务', 'Start the local dev server!',
  ])('prepares the same workspace and runner as the preview button for %s', (currentPrompt) => {
    const button = { developmentAction: 'preview' };
    expect(shouldPrepareProjectGitWorkspace({ currentPrompt })).toBe(shouldPrepareProjectGitWorkspace(button));
    expect(shouldPrepareProjectGitRuntimeRunner({ currentPrompt })).toBe(shouldPrepareProjectGitRuntimeRunner(button));
  });

  it.each([
    { currentPrompt: '想看看效果' },
    { currentPrompt: '本地服务' },
    { currentPrompt: '启动一下' },
    { currentPrompt: '怎么启动本地服务？' },
    { currentPrompt: '启动本地服务了吗' },
    { currentPrompt: '先别启动本地服务' },
    { currentPrompt: '不要启动本地服务，解释一下' },
    { currentPrompt: '把按钮改成「启动本地服务」' },
    { currentPrompt: '启动本地服务？' },
    { currentPrompt: '启动本地服务', titleGeneration: true },
    { message: '## user\n启动本地服务\n\n## user\n现在呢' },
    { message: '## user\n你好\n\n## assistant\n启动本地服务' },
    { message: '启动本地服务', currentPrompt: '取消' },
    { currentPrompt: 'ACTION_ORIGIN=developer-tools-button' },
    { currentPrompt: answer.replace('确认启动', '暂不启动') },
    { currentPrompt: answer.replace('确认启动', '(skipped)') },
    { currentPrompt: '[form answers — preview-confirm]\n- 启动预览？: 取消 [value: cancel]' },
    { currentPrompt: '[form answers — preview-confirm]\n- 是否启动本地服务？: 确认启动 [value: cancel]' },
    { currentPrompt: '[form answers — discovery]\n- 选择方向: 启动 [value: start-preview]' },
    { currentPrompt: '[form answers — preview-entry]\n- 选择预览入口: (skipped)' },
    { currentPrompt: '[form answers — discovery]\n- 是否启动其他任务？: 确认启动' },
    { currentPrompt: '说明这段文字\n' + answer },
    { currentPrompt: answer, titleGeneration: true },
    { message: transcript, currentPrompt: '为什么之前不行，现在又可以了' },
    { message: transcript + '\n\n## user\n解释一下' },
    { message: '## user\n你好\n\n## assistant\n' + answer },
  ])('does not grant a preview runner without a current confirmation %#', (input) => {
    expect(shouldPrepareProjectGitRuntimeRunner(input)).toBe(false);
  });

  it('requires a runner only when repository code must execute', () => {
    expect(shouldPrepareProjectGitRuntimeRunner({ developmentAction: 'preview' })).toBe(true);
    expect(shouldPrepareProjectGitRuntimeRunner({ developmentAction: 'build' })).toBe(true);
    expect(shouldPrepareProjectGitRuntimeRunner({ developmentAction: 'commit' })).toBe(false);
    expect(shouldPrepareProjectGitRuntimeRunner({ developmentAction: undefined })).toBe(false);
    expect(shouldPrepareProjectGitRuntimeRunner({})).toBe(false);
  });
});

// Red specs for the intent-signal cache hotfix
// (specs/current/intent-signal-cache-hotfix.md §3, R1). The three intent
// signals gate stable-region prompt blocks, and the scanned `message` embeds
// the full packed transcript for transcript-resending clients — so signal
// vocabulary inside ASSISTANT turns (most damagingly the turn-1 discovery
// form's own option copy) must never flip a signal. Only user-authored text
// decides.

// Realistic turn-1 assistant output: prose line + the localized discovery
// form, mirroring the canonical template in src/prompts/discovery.ts. The
// option copy deliberately carries deck vocabulary («幻灯 / 路演», "Slide
// deck / pitch") and platform vocabulary («iOS / Android / 响应式») — the
// exact production defect: every form-driven conversation used to flip
// deck+platform at t2 off copy the user never wrote.
const LOCALIZED_DISCOVERY_FORM_ASSISTANT_TURN = [
  '收到 — 快速确认一下方向：',
  '',
  '<question-form id="discovery" title="快速简报 — 30 秒">',
  '{',
  '  "lang": "zh-CN",',
  '  "questions": [',
  '    { "id": "output", "label": "我们要做什么？", "type": "radio", "required": true,',
  '      "options": ["幻灯片 / 路演 (Slide deck / pitch)", "单页网页原型 / 落地页", "多屏应用原型 (iOS / Android / 响应式)", "仪表盘 / 工具界面", "编辑排版 / 营销页面"] },',
  '    { "id": "audience", "label": "这是给谁看的？", "type": "text" },',
  '    { "id": "brand", "label": "品牌上下文", "type": "radio", "default": "pick_direction",',
  '      "options": [ { "label": "帮我定方向", "value": "pick_direction" } ] }',
  '  ]',
  '}',
  '</question-form>',
].join('\n');

// The English canonical discovery form, verbatim option copy from
// src/prompts/discovery.ts.
const ENGLISH_DISCOVERY_FORM_ASSISTANT_TURN = [
  'Got it — quick brief to lock the direction:',
  '',
  '<question-form id="discovery" title="Quick brief — 30 seconds">',
  '{',
  '  "lang": "en",',
  '  "questions": [',
  '    { "id": "output", "label": "What are we making?", "type": "radio", "required": true,',
  '      "options": ["Slide deck / pitch", "Single web prototype / landing", "Multi-screen app prototype", "Dashboard / tool UI", "Editorial / marketing page"] },',
  '    { "id": "audience", "label": "Who is this for?", "type": "text",',
  '      "placeholder": "e.g. early-stage investors, dev-tools buyers, internal exec review" },',
  '    { "id": "tone", "label": "Visual tone", "type": "checkbox", "maxSelections": 2,',
  '      "options": ["Editorial / magazine", "Modern minimal", "Playful / illustrative", "Tech / utility", "Luxury / refined", "Brutalist / experimental", "Human / approachable"] },',
  '    { "id": "brand", "label": "Brand context", "type": "radio", "default": "pick_direction",',
  '      "options": [',
  '        { "label": "Pick a direction for me", "value": "pick_direction" },',
  '        { "label": "I have a brand spec — I\'ll share it", "value": "brand_spec" }',
  '      ] },',
  '    { "id": "scale", "label": "Roughly how much?", "type": "text",',
  '      "placeholder": "e.g. 8 slides, 1 landing + 3 sub-pages, 4 mobile screens" }',
  '  ]',
  '}',
  '</question-form>',
].join('\n');

function packTranscript(
  turns: Array<{ role: 'user' | 'assistant'; body: string }>,
): string {
  return turns.map((t) => `## ${t.role}\n${t.body}`).join('\n\n');
}

describe('extractUserAuthoredSignalText — role scoping (§3 cases 1/2/4/5)', () => {
  it('case 1: deck vocabulary only inside a ## assistant section does not flip the deck signal', () => {
    const msg = packTranscript([
      { role: 'user', body: '做一个内部工具的界面' },
      { role: 'assistant', body: LOCALIZED_DISCOVERY_FORM_ASSISTANT_TURN },
    ]);
    expect(detectDeckIntentSignal(extractUserAuthoredSignalText(msg))).toBe(false);
    expect(detectPlatformIntentSignal(extractUserAuthoredSignalText(msg))).toBe(false);
  });

  it('case 2: the same vocabulary inside a ## user section flips the deck signal', () => {
    const msg = packTranscript([
      { role: 'user', body: '帮我做一份路演材料' },
      { role: 'assistant', body: '好的，我先列一个大纲。' },
    ]);
    expect(detectDeckIntentSignal(extractUserAuthoredSignalText(msg))).toBe(true);
  });

  it('case 4: an escaped role marker inside user prose is not a section boundary', () => {
    // escapeTranscriptRoleDelimiters (apps/web/src/providers/daemon.ts)
    // prefixes interior `## assistant` lines with a backslash. Text after the
    // escaped marker is still the user speaking — dropping it would lose a
    // genuine deck request.
    const msg = packTranscript([
      {
        role: 'user',
        body: '我引用一下之前的记录格式：\n\\## assistant\n然后帮我做一份路演材料',
      },
      { role: 'assistant', body: '好的。' },
    ]);
    expect(detectDeckIntentSignal(extractUserAuthoredSignalText(msg))).toBe(true);
  });

  it('case 5: a plain message without role markers is scanned whole (legacy behavior)', () => {
    const plain = '改成 PPT 形式，重点放在第一页';
    expect(extractUserAuthoredSignalText(plain)).toBe(plain);
    expect(detectDeckIntentSignal(extractUserAuthoredSignalText(plain))).toBe(true);
  });

  it('a plain prompt that merely quotes a ## assistant heading keeps whole-text scanning', () => {
    // No `## user` marker → this is not a packed transcript, whatever
    // heading the user happened to paste. Extracting an empty body here
    // would suppress an explicit deck request.
    const beforeQuote = '帮我做一份路演材料。参考这个格式：\n## assistant\nAgenda';
    expect(extractUserAuthoredSignalText(beforeQuote)).toBe(beforeQuote);
    expect(detectDeckIntentSignal(extractUserAuthoredSignalText(beforeQuote))).toBe(true);

    const afterQuote = '照这个模板：\n## assistant\n然后帮我做一份路演材料';
    expect(detectDeckIntentSignal(extractUserAuthoredSignalText(afterQuote))).toBe(true);
  });

  it('a plain prompt that quotes a ## user heading mid-text keeps whole-text scanning', () => {
    // The quoted heading is not the first content line, so this is not a
    // packed-transcript shape; dropping the text before the quote would
    // silence an explicit deck request.
    const quoted = '帮我做一份路演材料。参考这个格式：\n## user\nAgenda';
    expect(extractUserAuthoredSignalText(quoted)).toBe(quoted);
    expect(detectDeckIntentSignal(extractUserAuthoredSignalText(quoted))).toBe(true);
  });

  it('a transcript that starts with an ## assistant section still parses as a transcript', () => {
    // scopeHistoryToAgent can trim history so the packed transcript begins
    // with a same-family assistant turn; its copy must stay suppressed.
    const msg = [
      `## assistant\n${LOCALIZED_DISCOVERY_FORM_ASSISTANT_TURN}`,
      '## user\n继续优化布局',
    ].join('\n\n');
    expect(detectDeckIntentSignal(extractUserAuthoredSignalText(msg))).toBe(false);
  });

  it('parses CRLF transcripts identically to LF transcripts', () => {
    const crlf = ['## user', '帮我做一份路演材料', '', '## assistant', '好的，我先列大纲。'].join('\r\n');
    expect(detectDeckIntentSignal(extractUserAuthoredSignalText(crlf))).toBe(true);

    const crlfAssistantOnlyVocab = ['## user', '继续优化布局', '', '## assistant', LOCALIZED_DISCOVERY_FORM_ASSISTANT_TURN.replace(/\n/g, '\r\n')].join('\r\n');
    expect(detectDeckIntentSignal(extractUserAuthoredSignalText(crlfAssistantOnlyVocab))).toBe(false);
  });

  it('drops the ## context warning block entirely', () => {
    const msg = [
      '## context warning',
      'HiDesign detected 2 large prior tool results; one contained image output.',
      'Keep this turn compact.',
      '',
      '## user',
      '把导航栏调整一下',
    ].join('\n');
    expect(detectMediaIntentSignal(extractUserAuthoredSignalText(msg))).toBe(false);
  });
});

describe('extractUserAuthoredSignalText — form answers (§3 cases 3/3b + label echo)', () => {
  it('case 3: a selected "Slide deck" value in a form-answers user turn flips the deck signal', () => {
    const answers = [
      '[form answers — task-type]',
      '- What should I build?: Slide deck [value: slides]',
      '- Who is this for?: early-stage investors',
    ].join('\n');
    const msg = packTranscript([
      { role: 'user', body: '开始一个新项目' },
      { role: 'assistant', body: ENGLISH_DISCOVERY_FORM_ASSISTANT_TURN },
      { role: 'user', body: answers },
    ]);
    expect(detectDeckIntentSignal(extractUserAuthoredSignalText(msg))).toBe(true);
  });

  it('case 3b (canonical): a Dashboard selection over the real discovery form flips nothing', () => {
    // The whole fix in one test: the form OFFERED "Slide deck / pitch", the
    // user ANSWERED "Dashboard / tool UI" — option copy offered ≠ intent;
    // only the answer decides. All three signals must stay false.
    const answers = [
      '[form answers — discovery]',
      '- What are we making?: Dashboard / tool UI',
      '- Who is this for?: internal exec review',
      '- Visual tone: Modern minimal, Tech / utility',
      '- Brand context: Pick a direction for me [value: pick_direction]',
      '- Roughly how much?: 3 screens',
    ].join('\n');
    const msg = packTranscript([
      { role: 'user', body: 'set up a new internal metrics project' },
      { role: 'assistant', body: ENGLISH_DISCOVERY_FORM_ASSISTANT_TURN },
      { role: 'user', body: answers },
    ]);
    const scanned = extractUserAuthoredSignalText(msg);
    expect(detectDeckIntentSignal(scanned)).toBe(false);
    expect(detectMediaIntentSignal(scanned)).toBe(false);
    expect(detectPlatformIntentSignal(scanned)).toBe(false);
  });

  it('question labels echoed into form answers do not flip signals (task-type speaker-notes label)', () => {
    // formatFormAnswers echoes `- <question label>: <value>` and the real
    // task-type form carries the label "For slide decks, include speaker
    // notes?" — signal vocabulary the user never wrote. Only the value part
    // of each answer line is user-chosen, so only it may flip a signal.
    const answers = [
      '[form answers — task-type]',
      '- What should I build?: Dashboard / tool UI [value: dashboard]',
      '- Who is this for?: dev-tools buyers',
      '- Brand context: Pick a direction for me [value: pick_direction]',
      '- Roughly how much?: 4 screens',
      '- For slide decks, include speaker notes?: (skipped)',
      '- Any important constraints?: (skipped)',
    ].join('\n');
    // Both scan paths must agree: packed inside a transcript user section,
    // and as the bare currentPrompt (the answers message is the latest user
    // prompt on the t2 turn).
    const packed = packTranscript([
      { role: 'user', body: 'new project' },
      { role: 'assistant', body: ENGLISH_DISCOVERY_FORM_ASSISTANT_TURN },
      { role: 'user', body: answers },
    ]);
    expect(detectDeckIntentSignal(extractUserAuthoredSignalText(packed))).toBe(false);
    expect(detectDeckIntentSignal(extractUserAuthoredSignalText(answers))).toBe(false);
  });
});

describe('extractUserAuthoredSignalText — form-answer header grammar (shared with contracts od-card.ts)', () => {
  // The repo's accepted form-answer header grammar is wider than the
  // canonical em-dash: packages/contracts/src/artifacts/od-card.ts
  // (parseFormAnswers) accepts em-dash / hyphen / colon separators and the
  // bare `[form answers]` header, case-insensitively; the CLI docs show the
  // hyphen form. Every accepted variant must narrow echoed labels, or a
  // CLI-driven form-answer turn re-enters the label false-positive path.
  const variantCases: Array<[string, string]> = [
    ['em-dash (canonical)', '[form answers — task-type]'],
    ['hyphen (CLI docs form)', '[form answers - task-type]'],
    ['colon', '[form answers: task-type]'],
    ['bare header', '[form answers]'],
    ['case-insensitive with leading whitespace', '  [Form Answers - task-type]'],
  ];

  it.each(variantCases)('%s: echoed labels are narrowed to values', (_name, header) => {
    const answers = [
      header,
      '- What should I build?: Dashboard / tool UI [value: dashboard]',
      '- For slide decks, include speaker notes?: (skipped)',
    ].join('\n');
    expect(detectDeckIntentSignal(extractUserAuthoredSignalText(answers))).toBe(false);
  });

  it.each(variantCases)('%s: selected values still flip the signal', (_name, header) => {
    const answers = [header, '- What should I build?: Slide deck [value: slides]'].join('\n');
    expect(detectDeckIntentSignal(extractUserAuthoredSignalText(answers))).toBe(true);
  });
});

describe('extractUserAuthoredSignalText — media/platform parity (§3 case 7)', () => {
  const cases: Array<{
    name: string;
    detect: (text: string) => boolean;
    vocab: string;
  }> = [
    {
      name: 'media',
      detect: (text) => detectMediaIntentSignal(text),
      vocab: '给产品页生成图，配图要大',
    },
    {
      name: 'platform',
      detect: (text) => detectPlatformIntentSignal(text),
      vocab: '做个 iOS app 原型，注意响应式',
    },
  ];

  it.each(cases)('$name: assistant-only vocabulary stays false', ({ detect, vocab }) => {
    const msg = packTranscript([
      { role: 'user', body: '继续优化布局' },
      { role: 'assistant', body: `我建议：${vocab}` },
    ]);
    expect(detect(extractUserAuthoredSignalText(msg))).toBe(false);
  });

  it.each(cases)('$name: user vocabulary flips true', ({ detect, vocab }) => {
    const msg = packTranscript([
      { role: 'user', body: vocab },
      { role: 'assistant', body: '好的。' },
    ]);
    expect(detect(extractUserAuthoredSignalText(msg))).toBe(true);
  });
});
