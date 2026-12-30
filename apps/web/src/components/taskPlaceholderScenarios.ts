import type { ChatMessage } from '@open-design/contracts';
import {
  buildPlaceholderScenarios,
  shortPromptName,
  type BuildPlaceholderScenariosInput,
  type PlaceholderScenario,
} from './home-hero/placeholderScenarios';

const taskPrompts = [
  'taskNeeds', 'taskUsers', 'taskResearch', 'taskPlan', 'taskFlow',
  'taskWireframe', 'taskScreens', 'taskHtml', 'taskReview', 'taskTests',
] as const;

const nextSteps = {
  requirements: ['nextPrd', 'nextExceptions', 'nextFlow', 'nextWireframe'],
  research: ['nextCompare', 'nextPatterns', 'nextImprovements', 'nextResearchDeck'],
  design: ['nextLayout', 'nextStates', 'nextHui', 'nextHtml'],
  html: ['nextInteractions', 'nextData', 'nextResponsive', 'nextTests'],
  revisions: ['nextSummary', 'nextChanges', 'nextGaps', 'nextChecklist'],
  testing: ['nextCoverage', 'nextPriority', 'nextRegression', 'nextChecklist'],
} as const;

function meaningfulName(value?: string) {
  const name = value?.trim().replace(/\s+/g, ' ');
  if (!name || !/\p{L}/u.test(name)) return;
  if (/^(?:新建任务|新任务|未命名(?:任务|项目)?|测试|新建会话|untitled(?: task| project)?|new (?:task|project)|test)[\s\d_()（）-]*$/i.test(name)) return;
  if (/^\d{4}年\d{1,2}月\d{1,2}日?$/.test(name)) return;
  return shortPromptName(name);
}

// Only classify recent turns. Never copy message text or file names into a suggestion.
function recentStage(messages: readonly ChatMessage[]): keyof typeof nextSteps | undefined {
  const recent = messages.slice(-6).reverse();
  const edits = recent.filter(m => m.role === 'user' && /修改|调整|改成|优化|\b(edit|change|adjust|revise)\b/i.test(m.content));
  if (edits.length >= 2 && edits[0] === recent.find(m => m.role === 'user')) return 'revisions';
  for (const message of recent) {
    if (message.role !== 'user' && message.role !== 'assistant') continue;
    if (message.producedFiles?.some(file => file.kind === 'html' || /\.html?$/i.test(file.name))) return 'html';
    const text = message.content.slice(0, 1200);
    if (/测试用例|验收用例|回归测试|test cases?|regression test/i.test(text)) return 'testing';
    if (/竞品|对标分析|市场调研|competitor|competitive analysis/i.test(text)) return 'research';
    if (/\bhtml?\b|<!doctype html/i.test(text)) return 'html';
    if (/需求|用户故事|业务流程|\bprd\b|requirements?|user stor(y|ies)/i.test(text)) return 'requirements';
    if (/页面|界面|线框|原型|交互|布局|设计系统|\b(ui|layout|prototype|wireframe|screen|page|design system)\b/i.test(text)) return 'design';
  }
}

interface TaskSuggestions {
  taskName?: string;
  irdmsProjectName?: string;
  messages: readonly ChatMessage[];
  t: BuildPlaceholderScenariosInput['resolveTextKey'];
}

export function buildTaskPlaceholderScenarios({
  taskName, irdmsProjectName, messages, t,
}: TaskSuggestions): PlaceholderScenario[] {
  const stage = recentStage(messages);
  const name = meaningfulName(taskName);
  const project = irdmsProjectName?.trim();
  if (!stage && !name) {
    return buildPlaceholderScenarios({ activeChipId: null, irdmsProjectName: project, resolveTextKey: t });
  }
  const keys = stage ? nextSteps[stage] : taskPrompts;
  const scenarios: PlaceholderScenario[] = keys.map(id => ({
    id, chipId: 'project', text: t(`homeHero.carousel.${id}`, name ? { name } : undefined),
  }));
  if (!stage && project && name && project !== name) {
    scenarios.splice(2, 0, {
      id: 'taskIteration', chipId: 'project', text: t('homeHero.carousel.taskIteration', { project: shortPromptName(project), name }),
    });
  }
  return scenarios;
}
