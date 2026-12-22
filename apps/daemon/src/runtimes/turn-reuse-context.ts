import type { ChatRunExecutionDiagnostics } from '@open-design/contracts';
import { createHash } from 'node:crypto';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { isPathWithin } from './chat-prompt-inputs.js';
import { taskProcessRelativeRoot, taskProcessRoot } from './task-process-context.js';

type PreviousTurn = { runId: string; prompt: string; attachments: string[] };

export const FORM_ANSWERS_HEADER_RE = /^\s*\[form answers(?:\s*[\u2014\-:]\s*([^\]\r\n]+))?\]\s*(?:\r?\n|$)/i;
const mentionsSkill = /\bskills?\b|技能/i;
// Match a question about the previous agent turn, not a request to speed up the user's application.
function asksAboutPreviousTiming(prompt: string): boolean {
  return /(?:上[一个次]|刚才|刚刚).{0,8}(?:轮|执行|对话|生成|任务|回复|回答)|上一轮|(?:previous|last)\s+(?:run|turn|response|generation)/i.test(prompt)
    && /耗时|用时|时长|时间分布|慢|计时|timing|latency|duration|slow|took|how long/i.test(prompt);
}

export function needsPreviousTurnReference(prompt: unknown): boolean {
  return typeof prompt === 'string' && (FORM_ANSWERS_HEADER_RE.test(prompt) || asksAboutPreviousTiming(prompt));
}

// This optional hint never unpacks or executes an attachment. Limit the amount of
// pre-spawn I/O; other archives keep their normal attachment path.
async function archiveIdentity(cwd: string, source: string): Promise<string | null> {
  const root = await realpath(cwd);
  const file = await realpath(path.resolve(root, source));
  if (!isPathWithin(root, file)) return null;
  const info = await stat(file);
  if (!info.isFile() || info.size > 16 * 1024 * 1024 || info.size === 0) return null;
  const handle = await open(file, 'r');
  try {
    const digest = createHash('sha256');
    const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, info.size));
    let bytes = 0;
    while (bytes < info.size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, info.size - bytes), bytes);
      if (!bytesRead) return null;
      digest.update(buffer.subarray(0, bytesRead));
      bytes += bytesRead;
    }
    const after = await handle.stat();
    return info.dev === after.dev && info.ino === after.ino && info.size === after.size && info.ctimeMs === after.ctimeMs
      ? digest.digest('hex') : null;
  } finally {
    await handle.close();
  }
}

export async function buildTurnReuseContext(input: {
  cwd: string | null;
  runId: string;
  prompt: unknown;
  attachments: readonly string[];
  previous: PreviousTurn | null;
  diagnosticsFor?: (runId: string) => ChatRunExecutionDiagnostics | undefined;
}): Promise<string> {
  if (typeof input.prompt !== 'string') return '';
  const { cwd, runId, prompt, attachments, previous } = input;
  if (previous && asksAboutPreviousTiming(prompt)) {
    const command = `od run info ${previous.runId} --json`;
    const diagnostics = input.diagnosticsFor?.(previous.runId);
    if (!diagnostics) return `For the preceding turn, read executionDiagnostics from ${command} using the runtime's OD_NODE_BIN / OD_BIN wrapper. Inspect logs only for missing evidence.`;
    const summary = {
      ...diagnostics.timing,
      modelSteps: diagnostics.modelSteps.count,
      toolCalls: diagnostics.tools.total,
      retries: diagnostics.anomalies.retryCount,
    };
    const measured = Object.fromEntries(Object.entries(summary).flatMap(([key, metric]) =>
      typeof metric === 'object' && metric.state === 'available' && metric.complete !== false
        && typeof metric.value === 'number' ? [[key, metric.value]] : []));
    return `Measured diagnostics for the preceding turn ${previous.runId}: ${JSON.stringify(measured)}. Stage intervals may overlap; toolDurationMs is observed event time. Missing metrics are unknown. Use ${command} for details only as needed.`;
  }
  if (!cwd) return '';
  const answered = FORM_ANSWERS_HEADER_RE.test(prompt);
  const notes: string[] = [];
  if (answered && previous) {
    notes.push(`Apply the submitted decisions. The preceding turn's retained working materials are under ${taskProcessRelativeRoot(previous.runId)}. Reuse relevant findings already in context. Consult that directory only for a missing reference and check changed inputs before reuse.`);
  }
  // An explicit new attachment supersedes any archive attached before the form.
  const inherited = answered && previous && attachments.length === 0 ? previous : null;
  const sources = inherited?.attachments ?? attachments;
  if (!sources.length || !mentionsSkill.test(inherited?.prompt ?? prompt)) return notes.join('\n');
  const archives = sources.filter(name => /\.zip$/i.test(name));
  if (archives.length !== 1) return notes.join('\n');
  const source = archives[0]!;
  try {
    const digest = await archiveIdentity(cwd, source);
    if (!digest) return notes.join('\n');
    const leaf = `skill-${digest}`;
    const destination = `${taskProcessRelativeRoot(runId)}/${leaf}`;
    let previousExtraction: string | undefined;
    if (inherited) {
      const candidate = `${taskProcessRelativeRoot(inherited.runId)}/${leaf}`;
      const abs = path.join(await realpath(taskProcessRoot(await realpath(cwd))), candidate);
      const ready = `${abs}.complete`;
      // A marker only advertises retained working files. It grants no authority to execute them.
      if (await realpath(ready).catch(() => '') === ready && (await lstat(ready)).isFile()
        && await realpath(abs) === abs && (await lstat(abs)).isDirectory()) {
        previousExtraction = candidate;
      }
    }
    notes.push(`Attached Skill archive reference: ${JSON.stringify({ source, sha256: digest, destination, readyFile: `${destination}.complete`, previousExtraction })}. ` +
      (previousExtraction
        ? 'Reuse the completed extraction for unchanged reference files. If a required file is missing or its contents are in doubt, consult the original archive.'
        : 'If this request needs the archive, extract it once into destination with your normal archive reader. Create the sibling readyFile in the same command only after extraction succeeds. Read the Skill entry and the resources needed for the current decision.'));
  } catch {
    // Removed/replaced archives and unavailable optional references leave the ordinary attachment path usable.
  }
  return notes.join('\n');
}
