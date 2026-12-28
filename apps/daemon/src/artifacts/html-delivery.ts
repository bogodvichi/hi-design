import { parseFormAnswers } from '@open-design/contracts';
import type { RunDeliverableValidationResult } from '../run-deliverable-validation.js';
import { isProjectGitPrivatePath } from '../project-ignored-dirs.js';
import { classifyHtmlPreviewPath } from './html-preview-status.js';
import { assertFileDeliveryHtml } from './offline-preview.js';

/** Only explicit deliverables get the offline gate. A navigation answer
 * continues its brief, whereas an unrelated follow-up starts a new task. */
export function requestsStandaloneHtml(current: string, previous?: string): boolean {
  const form = parseFormAnswers(current);
  const brief = (form ? previous : current)?.trim();
  if (!brief || form?.id === 'preview-confirm' || (form && /\[value:\s*(?:cancel|start-preview)\]/i.test(current))) return false;
  if (/^(?:请|帮我)?(?:分析|排查|检查|解释|为什么|如何)|^(?:please\s+)?(?:check|explain|review|why|how)\b/i.test(brief)) return false;
  // Creating a page for the preview is different from requesting a portable file.
  if (!/html(?![a-z])/i.test(brief)) return false;
  if (/(?:不要|不用|不需要|无需|禁止)\s*(?:输出|生成|交付|导出|转成)?\s*(?:离线|独立|单文件|HTML)|\b(?:no|without)\s+(?:an?\s+)?(?:(?:offline|standalone)\s+)?html\b/i.test(brief)) return false;
  if (/(?<!不)(?:允许|可以|需要)依赖.{0,6}服务|(?:只要|仅需|只做)(?:在线)?预览|在线预览即可/i.test(brief)) return false;
  if (/(?:离线(?:使用|打开|运行|访问|交付|包|的?\s*HTML)|断网(?:使用|打开|运行|访问|双击)|双击打开|无需服务|不依赖.{0,6}服务|file:\/\/)|\b(?:standalone|offline|self-contained)\s+html\b/i.test(brief)) return true;
  return /(?:输出|交付|导出|提供)\s*(?:一个|一份)?\s*(?:独立|纯|单文件)?\s*HTML(?![a-z])|(?:独立|单文件)\s*HTML|HTML\s*成果物|(?:生成|制作)\s*(?:一个|一份)?\s*HTML\s*文件|\b(?:deliver|generate|output|create)\s+(?:an?\s+)?html\s+(?:file|artifact)\b/i.test(brief);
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
    let html: string;
    try {
      html = await read(entryFile);
    } catch {
      return { valid: false, validation: 'entry_unreadable', entryFile };
    }
    try {
      assertFileDeliveryHtml(html);
    } catch {
      return { valid: false, validation: 'html_requires_service', entryFile };
    }
  }
  return {
    valid: true, validation: 'valid', artifactKind: 'html',
    entryFile: entries.find(name => name === 'index.html' || name === 'preview-dist/index.html') ?? entries[0]!,
  };
}
