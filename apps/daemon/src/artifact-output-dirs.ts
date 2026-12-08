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
