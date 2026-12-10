import { parseFormAnswers } from '@open-design/contracts';
import { developerToolsCliEntry } from './developer-tools.js';

// Limit automatic browser observation to explicit new multi-page preview requests.
export function shouldObserveFirstPreview(currentRequest: string, previousRequest?: string): boolean {
  const form = parseFormAnswers(currentRequest);
  const brief = form ? previousRequest : currentRequest;
  if (!brief) return false;
  const choices = form?.pairs.map(pair => pair.value).join(' ') ?? '';
  const scope = brief + ' ' + choices;
  const declinesPreview = /(?:无需|不用|不要|不必|不需要|跳过|暂不)(?:启动|运行|打开)?(?:应用)?预览|\b(?:without|skip|no) (?:a |the )?(?:live )?preview\b/i;
  const onlyOneScreen = /单页独立|独立单页|[只仅](?:做|实现|设计|有)?(?:一|单)(?:个)?(?:页面|页|界面)|only (?:one|a single) (?:page|screen)\b|single[ -]screen (?:app|dashboard)/i;
  if (declinesPreview.test(scope) || onlyOneScreen.test(scope)) return false;
  if (/^(?:请|帮我)?(?:分析|排查|评审|检查|修复|修改|调整)|^(?:please\s+)?(?:analy[sz]e|audit|review|fix|edit|adjust)\b/i.test(brief.trim())) return false;
  return /设计|生成|搭建|实现|开发|创建|\b(?:create|build|design|implement|develop|generate)\b/i.test(brief)
    && /(?:启动|运行|打开|提供)(?:可交互)?(?:的)?(?:应用|工程)?预览|\b(?:live preview|(?:start|run|launch|open|serve|provide) (?:a |the )?(?:app(?:lication)? )?preview)\b/i.test(scope)
    && /多(?:个)?(?:页面|模块|界面)|(?:两|二|三|四|五|六|七|八|九|十|[2-9]|\d{2,})\s*个?\s*(?:模块|页面|界面)|完整产品.{0,12}导航|multi[- ](?:page|screen|module)|\b(?:multiple|several|two|three|four|five|[2-9]|\d{2,}) (?:pages|screens|modules)\b/i.test(scope);
}

/** Discoverable on resumed turns and in frozen strategy prompts. Action prompts own preparation and acceptance. */
export function renderDevelopmentContract(input: { taskId: string; conversationId: string; daemonUrl: string }): string {
  const cli = `${developerToolsCliEntry()} --task ${JSON.stringify(input.taskId)} --conversation ${JSON.stringify(input.conversationId)} --daemon-url ${JSON.stringify(input.daemonUrl)} --json`;
  return `## Managed application preview and compiled HTML

When the request or active Skill needs a running application preview or compiled HTML delivery, follow the platform action for that outcome. If this turn already supplies action instructions, use them directly and preserve any supplied build ID. Otherwise invoke \`${cli}\` with \`prompt-preview\` or \`prompt-build\` once, adapting quoting to your shell. Follow the returned instructions. If preview status includes representativePage, inspect that browser observation for rendering failures.

A single static HTML file, decks and media keep their usual delivery flow unless this capability is requested. A static site or already-built output that needs an HTTP preview is different: invoke \`prompt-preview\` and serve its entry directory with a static file server such as \`npx serve\`, without adding a bundler or dev server just to preview. The managed static server is the preview service, so start, stop and restart all target that process.`;
}
