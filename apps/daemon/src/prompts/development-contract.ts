import { developerToolsCliEntry } from './developer-tools.js';

/** Discoverable on resumed turns and in frozen strategy prompts. Action prompts own preparation and acceptance. */
export function renderDevelopmentContract(input: { taskId: string; conversationId: string; daemonUrl: string }): string {
  const cli = `${developerToolsCliEntry()} --task ${JSON.stringify(input.taskId)} --conversation ${JSON.stringify(input.conversationId)} --daemon-url ${JSON.stringify(input.daemonUrl)} --json`;
  return `## Managed application preview and compiled HTML

When the request or active Skill needs a running application preview or compiled HTML delivery, follow the platform action for that outcome. If this turn already supplies action instructions, use them directly and preserve any supplied build ID. Otherwise invoke \`${cli}\` with \`prompt-preview\` or \`prompt-build\` once, adapting quoting to your shell. Follow the returned instructions. A running preview URL with no prompt is ready. Static HTML, decks and media use their usual delivery flow unless this capability is requested.`;
}
