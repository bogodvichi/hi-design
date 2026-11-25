import { diffChars } from 'diff';
import type { ProjectFileTextPatch } from '@open-design/contracts';

type TextEdits = ProjectFileTextPatch['edits'];

export function boundedTextEdits(before: string, after: string, useDiff = true): TextEdits {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let oldEnd = before.length;
  let newEnd = after.length;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  if (oldEnd === start && newEnd === start) return [];
  const replacement = [{ start, deleteCount: oldEnd - start, insert: after.slice(start, newEnd) }];
  if (!useDiff || oldEnd === start || newEnd === start) return replacement;

  const changes = diffChars(before.slice(start, oldEnd), after.slice(start, newEnd), {
    maxEditLength: 256,
    timeout: 40,
  });
  if (!changes) return replacement;
  const edits: TextEdits = [];
  let offset = start;
  let pending: TextEdits[number] | undefined;
  for (const change of changes) {
    if (!change.added && !change.removed) {
      if (pending) edits.push(pending);
      pending = undefined;
      offset += change.value.length;
    } else {
      pending ??= { start: offset, deleteCount: 0, insert: '' };
      if (change.removed) {
        pending.deleteCount += change.value.length;
        offset += change.value.length;
      } else pending.insert += change.value;
    }
  }
  if (pending) edits.push(pending);
  return edits;
}
