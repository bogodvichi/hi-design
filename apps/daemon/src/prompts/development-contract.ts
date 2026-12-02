import { parseFormAnswers } from '@open-design/contracts';
import { developerToolsCliEntry } from './developer-tools.js';

// Opt in only on an explicit request to create and preview a multi-page application.
// Other tasks still use the ordinary preview action and its normal acceptance criteria.
export function needsRepresentativePreview(currentRequest: string, previousRequest?: string): boolean {
  const form = parseFormAnswers(currentRequest);
  const brief = form ? previousRequest : currentRequest;
  if (!brief) return false;
  const choices = form?.pairs.map(pair => pair.value).join(' ') ?? '';
  const scope = brief + ' ' + choices;
  const declinesPreview = /(?:无需|不用|不要|不必|不需要|跳过|暂不)(?:启动|运行|打开)?(?:应用)?预览|\b(?:without|skip|no) (?:a |the )?(?:live )?preview\b/i;
  const onlyOneScreen = /单页独立|独立单页|[只仅](?:做|实现|设计|有)?(?:一|单)(?:个)?(?:页面|页|界面)|only (?:one|a single) (?:page|screen)\b|single.screen (?:app|dashboard)/i;
  if (declinesPreview.test(scope) || onlyOneScreen.test(scope)) return false;
  if (/^(?:请|帮我)?(?:分析|排查|评审|检查|修复|修改|调整)|^(?:please\s+)?(?:analy[sz]e|audit|review|fix|edit|adjust)\b/i.test(brief.trim())) return false;
  return /设计|生成|搭建|实现|开发|创建|\b(?:create|build|design|implement|develop|generate)\b/i.test(brief)
    && /(?:启动|运行|打开|提供)(?:可交互)?(?:的)?(?:应用|工程)?预览|\b(?:live preview|(?:start|run|launch|open|serve|provide) (?:a |the )?(?:app(?:lication)? )?preview)\b/i.test(scope)
    && /多(?:个)?(?:页面|模块|界面)|(?:两|二|三|四|五|六|七|八|九|十|[2-9]|\d{2,})\s*个?\s*(?:模块|页面|界面)|完整产品.{0,12}导航|multi[- ](?:page|screen|module)|\b(?:multiple|several|two|three|four|five|[2-9]|\d{2,}) (?:pages|screens|modules)\b/i.test(scope);
}

export const REPRESENTATIVE_PREVIEW_STAGE = `Current implementation stage — first runnable page
Once any requested clarification is answered, implement the chosen navigation shell and one working page that exercises the shared layout, data and a primary action. Use the actual component implementation required by the selected Skill. Reserve the other navigation destinations, and defer their page bodies, including branches in a shared file.
Start the managed preview at that entry. Read its representativePage observation, then exercise the primary action and compare the rendered layout with the pinned requirements. If the observer is unavailable, use the existing project or browser check. Once the shared foundation works, continue directly with the remaining requested pages in this run and complete all applicable Skill checks.`;

/** Discoverable on resumed turns and in frozen strategy prompts. Action prompts own preparation and acceptance. */
export function renderDevelopmentContract(input: { taskId: string; conversationId: string; daemonUrl: string }): string {
  const cli = `${developerToolsCliEntry()} --task ${JSON.stringify(input.taskId)} --conversation ${JSON.stringify(input.conversationId)} --daemon-url ${JSON.stringify(input.daemonUrl)} --json`;
  return `## Managed application preview and compiled HTML

Use the evidence the requested outcome needs. For analysis, inspect the relevant evidence. For a local edit, check its affected behavior and shared callers. An explicit audit covers its requested scope. Follow the user's acceptance criteria and applicable mandatory Skill checks throughout.

When the request or active Skill needs a running application preview or compiled HTML delivery, follow the platform action for that outcome. If this turn already supplies action instructions, use them directly and preserve any supplied build ID. Otherwise invoke \`${cli}\` with \`prompt-preview\` or \`prompt-build\` once, adapting quoting to your shell. For Vite, keep the standard loopback recipe in preview.config.json at the task root. Use prompt-preview to start it and reuse the returned URL. Launch custom services with dev-tools start --config-file, or attach an existing service.

For a new multi-page application with a requested preview, start it as soon as the entry and one representative page using the shared template are runnable, before building sibling pages. Navigate from the entry, observe the expected data and a primary action's resulting state, and check the shared layout against the applicable design rules. Fix shared defects before reusing the template. For a single page check its main flow directly. Reuse passing evidence while the implementation and inputs are unchanged. Extend checks to distinct flows, affected variants, failures and explicitly required coverage. For standalone HTML verify the final file in the client sandbox as directed by the build action.`;
}
