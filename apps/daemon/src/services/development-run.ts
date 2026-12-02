import type { DevelopmentAction, DevelopmentResult } from '@open-design/contracts';
import type { DeveloperToolsService } from './developer-tools.js';

/** Match the rejected preview launch, excluding unrelated shell commands in the same turn. */
export function codexRejectedPreviewStart(stderr: string): boolean {
  return stderr.split(/\r?\n/).some(line => line.includes('codex_core::tools::router') &&
    /exec_command failed:.*\bdev-tools\b.*\b(?:prompt-preview|start\s+--config-file)\b.*rejected: blocked by policy/i.test(line));
}

/** Extract the actionable error without copying URLs, credentials or arbitrary tool output to chat. */
export function developmentDependencyFailure(output: string): string | undefined {
  const download = /ERR_PNPM_FETCH_(\d{3})\s+(?:GET\s+)?(https?:\/\/[^\s<>"']+)/i.exec(output);
  if (download) {
    const status = download[1];
    try {
      const url = new URL(download[2]!.replace(/:$/, ''));
      const name = /\/([a-z0-9][a-z0-9._-]*\.tgz)$/i.exec(url.pathname)?.[1];
      return `HTTP ${status}${name ? ` (${name})` : ''}`;
    } catch {
      return `HTTP ${status}`;
    }
  }
  return /\b(?:PNPM_REGISTRY_(?:MISMATCH|CHECK_FAILED)|ERR_PNPM_[A-Z0-9_]+)\b/.exec(output)?.[0];
}

export async function developmentRunIsReady(input: {
  action: DevelopmentAction;
  results: readonly DevelopmentResult[];
  tools: Pick<DeveloperToolsService, 'status' | 'isCurrentPreviewReady'>;
  conversationId: string;
  root: string;
}): Promise<boolean> {
  const result = input.results.find((item) => item.kind === input.action);
  if (!result || (result.kind === 'build' && result.build.status !== 'ready')) return false;
  if (result.kind === 'preview') return input.tools.isCurrentPreviewReady(input.conversationId, input.root, result);
  const { build } = await input.tools.status(input.conversationId, input.root);
  return build?.status === 'ready' && build.id === result.build.id
    && build.outputFile === result.build.outputFile && build.outputDigest === result.build.outputDigest;
}
