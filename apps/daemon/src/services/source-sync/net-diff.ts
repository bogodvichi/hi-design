/**
 * Bounded net-change description for a compiled deliverable.
 *
 * A manual edit session saves many times; only the difference between the
 * content before the first save and the content after the last one is worth
 * an agent's attention. An edit that reverts to the original content has no
 * net change at all and must never start a run.
 */

/** Hard ceiling on the description handed to an agent. */
export const NET_DIFF_MAX_BYTES = 64 * 1024;
/** Lines of context kept around each changed hunk. */
const CONTEXT_LINES = 3;
/** Above this many changed lines on either side the exact script is skipped. */
const MAX_SCRIPT_LINES = 1_500;
/** Lines of a changed span reported when the exact script is skipped. */
const SPAN_SAMPLE_LINES = 40;

export interface NetDiffResult {
  changed: boolean;
  /** Unified-style description of the net change, always bounded. */
  diff: string;
  /** True when `diff` omits part of the change. */
  truncated: boolean;
  addedLines: number;
  removedLines: number;
}

function splitLines(text: string): string[] {
  return text.replace(/\r\n?/gu, '\n').split('\n');
}

type Operation = { op: 'equal' | 'delete' | 'insert'; text: string };

/** Classic LCS script over a bounded middle region. */
function scriptFromLcs(before: string[], after: string[]): Operation[] {
  const rows = before.length, columns = after.length;
  const table = new Uint32Array((rows + 1) * (columns + 1));
  const width = columns + 1;
  for (let row = rows - 1; row >= 0; row -= 1) {
    for (let column = columns - 1; column >= 0; column -= 1) {
      table[row * width + column] = before[row] === after[column]
        ? table[(row + 1) * width + column + 1]! + 1
        : Math.max(table[(row + 1) * width + column]!, table[row * width + column + 1]!);
    }
  }
  const operations: Operation[] = [];
  let row = 0, column = 0;
  while (row < rows && column < columns) {
    if (before[row] === after[column]) {
      operations.push({ op: 'equal', text: before[row]! });
      row += 1;
      column += 1;
    } else if (table[(row + 1) * width + column]! >= table[row * width + column + 1]!) {
      operations.push({ op: 'delete', text: before[row]! });
      row += 1;
    } else {
      operations.push({ op: 'insert', text: after[column]! });
      column += 1;
    }
  }
  while (row < rows) operations.push({ op: 'delete', text: before[row++]! });
  while (column < columns) operations.push({ op: 'insert', text: after[column++]! });
  return operations;
}

function renderScript(operations: readonly Operation[]): { text: string; truncated: boolean } {
  const lines: string[] = [];
  let truncated = false;
  let bytes = 0;
  let index = 0;
  while (index < operations.length) {
    if (operations[index]!.op === 'equal') {
      index += 1;
      continue;
    }
    // Walk back and forward over the equal run so a hunk keeps its context.
    let start = index;
    while (start > 0 && operations[start - 1]!.op === 'equal' && index - start < CONTEXT_LINES) start -= 1;
    let end = index;
    while (end < operations.length && operations[end]!.op !== 'equal') end += 1;
    let contextEnd = end;
    while (contextEnd < operations.length && operations[contextEnd]!.op === 'equal'
      && contextEnd - end < CONTEXT_LINES) contextEnd += 1;
    for (let cursor = start; cursor < contextEnd; cursor += 1) {
      const operation = operations[cursor]!;
      const prefix = operation.op === 'equal' ? ' ' : operation.op === 'delete' ? '-' : '+';
      const line = `${prefix}${operation.text}`;
      bytes += Buffer.byteLength(line, 'utf8') + 1;
      if (bytes > NET_DIFF_MAX_BYTES) {
        truncated = true;
        break;
      }
      lines.push(line);
    }
    if (truncated) break;
    index = contextEnd;
  }
  return { text: lines.join('\n'), truncated };
}

/**
 * Describe what a burst of saves changed overall. The result is bounded so a
 * multi-megabyte deliverable can never blow up an agent prompt.
 */
export function computeNetDiff(baseContent: string, latestContent: string): NetDiffResult {
  if (baseContent === latestContent) {
    return { changed: false, diff: '', truncated: false, addedLines: 0, removedLines: 0 };
  }
  const before = splitLines(baseContent);
  const after = splitLines(latestContent);
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head
    && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  const beforeMiddle = before.slice(head, before.length - tail);
  const afterMiddle = after.slice(head, after.length - tail);

  if (beforeMiddle.length <= MAX_SCRIPT_LINES && afterMiddle.length <= MAX_SCRIPT_LINES) {
    const operations: Operation[] = [
      ...before.slice(0, head).map((text): Operation => ({ op: 'equal', text })),
      ...scriptFromLcs(beforeMiddle, afterMiddle),
      ...before.slice(before.length - tail).map((text): Operation => ({ op: 'equal', text })),
    ];
    const rendered = renderScript(operations);
    return {
      changed: true,
      diff: rendered.text,
      truncated: rendered.truncated,
      addedLines: afterMiddle.length,
      removedLines: beforeMiddle.length,
    };
  }

  // Too large for an exact script: report the changed span with samples so the
  // agent still knows where to look, and say plainly that it is incomplete.
  const sample = (lines: string[], marker: string) => [
    `${marker} lines ${head + 1}-${head + lines.length} (${lines.length} total, first ${Math.min(SPAN_SAMPLE_LINES, lines.length)} shown)`,
    ...lines.slice(0, SPAN_SAMPLE_LINES).map(line => `${marker}${line}`),
  ].join('\n');
  const text = [
    `@@ changed span starts at line ${head + 1} @@`,
    sample(beforeMiddle, '-'),
    sample(afterMiddle, '+'),
  ].join('\n');
  const bounded = Buffer.byteLength(text, 'utf8') > NET_DIFF_MAX_BYTES
    ? `${text.slice(0, NET_DIFF_MAX_BYTES)}\n… truncated`
    : text;
  return {
    changed: true,
    diff: bounded,
    truncated: true,
    addedLines: afterMiddle.length,
    removedLines: beforeMiddle.length,
  };
}
