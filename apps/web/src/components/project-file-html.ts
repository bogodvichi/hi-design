import type { ProjectFile } from '../types';

// Keep in step with daemon-side compiled-artifact discovery. These are
// ordinary output locations; only their files, not the bare directories,
// represent a compiled deliverable.
const COMPILED_OUTPUT_DIRECTORY_NAMES = new Set([
  '.output',
  'build',
  'dist',
  'out',
  'output',
  'preview-dist',
]);

const SOURCE_DIRECTORY_NAMES = new Set(['src', 'source']);

function normalizedPathSegments(filePath: string): string[] {
  return filePath.replace(/\\/gu, '/').split('/').filter(Boolean);
}

export function isProjectHtmlFile(file: ProjectFile): boolean {
  const mime = file.mime?.split(';', 1)[0]?.trim().toLowerCase();
  if (file.kind === 'html' || mime === 'text/html') return true;
  return /\.(?:html?|xhtml)$/iu.test(file.path || file.name);
}

export function isSourceProjectHtmlFile(file: ProjectFile): boolean {
  if (!isProjectHtmlFile(file)) return false;
  const directoryPath = normalizedPathSegments(file.path || file.name).slice(0, -1);
  return !directoryPath.some(
    (directory) => COMPILED_OUTPUT_DIRECTORY_NAMES.has(directory.toLowerCase()),
  );
}

/**
 * HTML under a `src` or `source` directory is source code, never a session
 * preview card. Compiled output directories win over an ancestor with one of
 * those names (`dist/src/page.html` is still a deliverable).
 */
export function isHiddenSourceHtmlPath(filePath: string | null | undefined): boolean {
  if (!filePath) return false;
  const segments = normalizedPathSegments(filePath);
  if (segments.length < 2) return false;
  if (!/\.(?:html?|xhtml)$/iu.test(segments[segments.length - 1]!)) return false;
  const directories = segments.slice(0, -1);
  if (directories.some(
    (directory) => COMPILED_OUTPUT_DIRECTORY_NAMES.has(directory.toLowerCase()),
  )) return false;
  return directories.some(
    (directory) => SOURCE_DIRECTORY_NAMES.has(directory.toLowerCase()),
  );
}

/** The one directory the daemon accepts compiled deliverables in, at the task root. */
const COMPILED_OUTPUT_DIRECTORY = 'preview-dist';

/**
 * True for an HTML deliverable the daemon treats as compiled output: a file
 * directly under the task root's `preview-dist`. Hand edits of these files are
 * a statement of intent that has to reach the runner source, so the viewer and
 * the comment send path must agree with the daemon's own check instead of the
 * looser "any output directory at any depth" rules used for file listing.
 */
export function isCompiledOutputHtmlPath(filePath: string | null | undefined): boolean {
  if (!filePath) return false;
  const segments = filePath.replace(/\\/gu, '/').split('/').filter(Boolean);
  if (segments.length < 2 || segments[0] !== COMPILED_OUTPUT_DIRECTORY) return false;
  if (segments.some(segment => segment === '.' || segment === '..')) return false;
  return /\.(?:html?|xhtml)$/iu.test(segments[segments.length - 1]!);
}
