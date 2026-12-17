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
    edits: edits ?? await projectFileTextEdits(before, after),
  };
}

export async function projectFileTextEdits(before: string, after: string): Promise<ProjectFileTextPatch['edits']> {
  return await requestSourceEdits({ kind: 'diff', source: before, after })
    ?? boundedTextEdits(before, after, before.length + after.length <= 64 * 1024);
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

type TextEdits = ProjectFileTextPatch['edits'];
type Piece = { start: number; length: number } | string;

// Each step addresses the previous step's output. Carry untouched ranges as
// offsets into the original file, even when edits are megabytes apart.
export function composeProjectFileTextEdits(length: number, steps: TextEdits[]): TextEdits {
  const originalLength = length;
  let pieces: Piece[] = length ? [{ start: 0, length }] : [];
  for (const edits of steps) {
    const next: Piece[] = [];
    let index = 0;
    let cursor = 0;
    let consumed = 0;
    function advance(end: number, keep: boolean) {
      if (end < cursor) throw new Error('Overlapping text edits');
      while (cursor < end) {
        const piece = pieces[index];
        if (piece === undefined) throw new Error('Text edit outside the document');
        const count = Math.min(end - cursor, piece.length - consumed);
        if (keep) next.push(typeof piece === 'string'
          ? piece.slice(consumed, consumed + count)
          : { start: piece.start + consumed, length: count });
        consumed += count;
        cursor += count;
        if (consumed === piece.length) {
          index++;
          consumed = 0;
        }
      }
    }
    let delta = 0;
    for (const { start, deleteCount, insert } of edits) {
      advance(start, true);
      advance(start + deleteCount, false);
      if (insert) next.push(insert);
      delta += insert.length - deleteCount;
    }
    advance(length, true);
    length += delta;
    pieces = next;
  }

  const result: TextEdits = [];
  let cursor = 0;
  let insert = '';
  for (const piece of pieces.concat({ start: originalLength, length: 0 })) {
    if (typeof piece === 'string') {
      insert += piece;
      continue;
    }
    if (insert || cursor !== piece.start) result.push({ start: cursor, deleteCount: piece.start - cursor, insert });
    cursor = piece.start + piece.length;
    insert = '';
  }
  return result;
}
