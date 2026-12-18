/**
 * Directory names that may hold compiled, deliverable artifacts at any depth
 * under a task root. Shared by artifact discovery and compiled-status reads.
 */
export const ARTIFACT_OUTPUT_DIRECTORY_NAMES = new Set([
  '.output',
  'build',
  'dist',
  'output',
  'preview-dist',
]);

/**
 * True when a root-relative path lives inside a compiled output directory at
 * any depth. Compiled deliverables are build results, never a source edit, so
 * a file watcher must not treat their writes as a change to follow.
 */
export function isArtifactOutputPath(relativePath: string): boolean {
  return String(relativePath ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .some((segment) => ARTIFACT_OUTPUT_DIRECTORY_NAMES.has(segment.toLowerCase()));
}
