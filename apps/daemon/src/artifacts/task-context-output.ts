import type { TaskContextResponse } from '@open-design/contracts';

export function formatTaskContextOutput(result: TaskContextResponse, json: boolean): string {
  if (!json && result.operation === 'read') return result.content + '\n';
  if (json || result.operation !== 'batch') return JSON.stringify(result, null, 2) + '\n';

  return result.results.map((item, index) => {
    const prefix = `[${index + 1}]`;
    if (item.operation === 'error') return `${prefix} ${item.code}: ${item.message}`;
    if (item.operation === 'list') {
      const paths = item.entries.map(entry => entry.path + (entry.kind === 'directory' ? '/' : '')).join('\n');
      const next = item.nextPage ? ` (nextPage ${item.nextPage})` : '';
      return `${prefix} ${item.path || '.'}${next}\n${paths}`;
    }
    const next = item.nextLine ? ` (nextLine ${item.nextLine})` : '';
    return `${prefix} ${item.path}:${item.startLine}${next}\n${item.content}`;
  }).join('\n\n') + '\n';
}
