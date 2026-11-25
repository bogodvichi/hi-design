import type { ProjectFileTextPatch } from '@open-design/contracts';
import { artifactVersionContentDigest } from '../artifacts/version-origin';
import { boundedTextEdits } from './bounded-text-edits';
import { requestSourceEdits } from '../edit-mode/source-edit-worker-client';

export async function createProjectFileTextPatch(
  before: string,
  after: string,
  edits?: ProjectFileTextPatch['edits'],
): Promise<ProjectFileTextPatch> {
  const baseDigest = await artifactVersionContentDigest(before);
  return {
    baseDigest,
    edits: edits ?? await requestSourceEdits({ kind: 'diff', source: before, after })
      ?? boundedTextEdits(before, after, before.length + after.length <= 64 * 1024),
  };
}

export function reverseProjectFileTextEdits(before: string, edits: ProjectFileTextPatch['edits']): ProjectFileTextPatch['edits'] {
  let shift = 0;
  return edits.map(({ start, deleteCount, insert }) => {
    const reverse = {
      start: start + shift,
      deleteCount: insert.length,
      insert: before.slice(start, start + deleteCount),
    };
    shift += insert.length - deleteCount;
    return reverse;
  });
}
