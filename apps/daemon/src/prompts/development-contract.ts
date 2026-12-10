import { developerToolsApiPath, parseFormAnswers } from '@open-design/contracts';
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
  const browserApi = `${input.daemonUrl}${developerToolsApiPath(input.taskId, input.conversationId)}`;
  return `## Managed application preview and compiled HTML

When the request or active Skill needs a running application preview or compiled HTML delivery, follow the platform action for that outcome. If this turn already supplies action instructions, use them directly and preserve any supplied build ID. Otherwise invoke \`${cli}\` with \`prompt-preview\` or \`prompt-build\` once, adapting quoting to your shell. Follow the returned instructions. If preview status includes representativePage, inspect that browser observation for rendering failures. Static HTML, decks and media use their usual delivery flow unless this capability is requested.

### Browser for this Run

For browser work during generation, use the client-provided task browser. The daemon runs Chromium on the host and keeps the same tab between operations. Keep the Skill's assertions, interactions and evidence requirements. If a Skill's verification script launches its own browser, run its browser checks through the task browser and report any checks you could not reproduce. Do not launch Chrome, Edge or Playwright inside the tool shell when this browser is available.

Send one JSON operation per call with \`${cli} browser --config-file <task-process-json-or-stdin>\`. Open with \`{"operation":"open","target":{"kind":"preview"}}\` for the managed preview, \`{"operation":"open","target":{"kind":"file","file":"index.html"}}\` for offline file://, or \`{"operation":"open","target":{"kind":"iframe","file":"index.html"}}\` for the sandboxed document. The iframe uses the client document sandbox flags and its own origin. Use the real task-relative output file for each check.

Production scripts can POST \`{"action":"browser","command":<operation>}\` to \`${browserApi}\` with \`Content-Type: application/json\` and the Bearer token from \`OD_TOOL_TOKEN\` or, in a DeepSeek Harness tool shell, \`DSH_OD_TOOL_TOKEN\`. The wrapper accepts either. Check both names before reporting that authorization is unavailable. Keep the token in the environment. This lets a single script run all of its checks without starting a separate browser or subprocess for each step.

After \`navigate\` (\`path\` on the managed preview), wait for the UI state needed by the next action, for example \`{"operation":"waitFor","selector":"#search","state":"enabled","timeoutMs":5000}\`. Wait states are visible (default), attached, enabled, and hidden. Drive the tab with \`click\` or \`hover\` (\`selector\`), \`fill\` (\`selector\`, \`value\`, empty string clears), and \`press\` (\`key\` such as Enter, Tab, Escape, Space, or ArrowDown on the focused control). \`{"operation":"evaluate","expression":"document.body.innerText"}\` reads visible text in the active document or its sandboxed frame. Use \`viewport\` (\`width\`, \`height\`) and \`logs\` for responsive checks and diagnostics.

Execute the complete workflow, including follow-up assertions and negative cases. Save evidence from \`{"operation":"screenshot"}\` with \`--screenshot-file <new PNG path under the task process directory>\`. For a viewport crop, supply \`region\` with \`x\`, \`y\`, \`width\`, and \`height\` in viewport CSS pixels. Open the next target to change modes. The daemon frees the tab at Run completion. Use the browser error code (HTTP error.details.browserCode, or code in unavailable results and CLI JSON) to distinguish preview, startup, navigation, timeout, and interaction failures from your own assertion results.`;
}
