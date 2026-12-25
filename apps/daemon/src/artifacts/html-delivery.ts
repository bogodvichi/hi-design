import { parseFormAnswers } from '@open-design/contracts';
import type { RunDeliverableValidationResult } from '../run-deliverable-validation.js';
import { isProjectGitPrivatePath } from '../project-ignored-dirs.js';
import { classifyHtmlPreviewPath } from './html-preview-status.js';
import { isOfflinePreviewableHtml } from './offline-preview.js';

/** Only explicit deliverables get the offline gate. A navigation answer
 * continues its brief, whereas an unrelated follow-up starts a new task. */
export function requestsStandaloneHtml(current: string, previous?: string): boolean {
  const form = parseFormAnswers(current);
  const brief = (form ? previous : current)?.trim();
  if (!brief || form?.id === 'preview-confirm' || (form && /\[value:\s*(?:cancel|start-preview)\]/i.test(current))) return false;
  if (/^(?:请|帮我)?(?:分析|排查|检查|解释|为什么|如何)|^(?:please\s+)?(?:check|explain|review|why|how)\b/i.test(brief)) return false;
  if (/(?:不要|不用|不需要|无需|禁止)\s*(?:输出|生成|交付|导出)?\s*HTML|(?<!不)(?:允许|可以|需要)依赖.{0,6}服务|(?:只要|仅需)预览|\b(?:no|without)\s+(?:an?\s+)?html\b/i.test(brief)) return false;
  return /(?:输出|生成|交付|导出|制作|提供)\s*(?:一个|一份)?\s*(?:独立|纯|单文件|离线|可双击打开的)?\s*HTML(?![a-z])|HTML\s*(?:成果物|离线包)|\b(?:(?:standalone|offline|self-contained)\s+html|(?:deliver|generate|output|create)\s+(?:an?\s+)?html\s+(?:file|artifact|page))\b/i.test(brief);
}

/** Validate the actual run diff, never an unrelated HTML left by another turn.
 * No HTML diff can also mean a clarification or a non-file answer. */
export async function checkHtmlDelivery(
  paths: readonly string[],
  read: (name: string) => Promise<string>,
): Promise<RunDeliverableValidationResult | null> {
  const pages = paths.filter(name => {
    const kind = classifyHtmlPreviewPath(name);
    if (!kind || isProjectGitPrivatePath(name)) return false;
    const dirs = name.split(/[\\/]/).slice(0, -1);
    // Source pages remain browsable, but only compiled outputs count inside source trees.
    return !dirs.includes('.od-process')
      && (kind === 'output' || !dirs.some(dir => /^(src|source)$/i.test(dir)));
  });
  if (!pages.length) return null;
  const output = pages.filter(name => name.startsWith('preview-dist/'));
  const entries = output.length ? output : pages;
  for (const entryFile of entries) {
    try {
      if (!isOfflinePreviewableHtml(await read(entryFile))) {
        return { valid: false, validation: 'html_requires_service', entryFile };
      }
    } catch {
      return { valid: false, validation: 'entry_unreadable', entryFile };
    }
  }
  return {
    valid: true, validation: 'valid', artifactKind: 'html',
    entryFile: entries.find(name => name === 'index.html' || name === 'preview-dist/index.html') ?? entries[0]!,
  };
}
