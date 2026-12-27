import type { ProjectFile } from '../types';

export function isProjectHtmlFile(file: ProjectFile): boolean {
  const mime = file.mime?.split(';', 1)[0]?.trim().toLowerCase();
  if (file.kind === 'html' || mime === 'text/html') return true;
  return /\.(?:html?|xhtml)$/iu.test(file.path || file.name);
}

/** The one directory the daemon accepts compiled deliverables in, at the task root. */
const COMPILED_OUTPUT_DIRECTORY = 'preview-dist';

/**
 * True for an HTML deliverable the daemon treats as compiled output: a file
 * under the task root's `preview-dist`. Only these files offer a source sync
 * draft in the manual editor. File listing recognizes more output directories.
 */
export function isCompiledOutputHtmlPath(filePath: string | null | undefined): boolean {
  if (!filePath) return false;
  const segments = filePath.replace(/\\/gu, '/').split('/').filter(Boolean);
  if (segments.length < 2 || segments[0] !== COMPILED_OUTPUT_DIRECTORY) return false;
  if (segments.some(segment => segment === '.' || segment === '..')) return false;
  return /\.(?:html?|xhtml)$/iu.test(segments[segments.length - 1]!);
}
