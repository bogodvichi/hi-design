import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import type { ProjectFile, ProjectMetadata } from '@open-design/contracts';
import { listFiles, resolveProjectDir, writeProjectFile } from '../projects.js';
import { openCodeVisionResultDraftName } from './opencode-compaction.js';

const REPORT_EXTENSIONS = /\.(?:md|markdown|txt|csv|tsv|json|html?|docx?|xlsx?|pdf)$/i;
const MAX_RESULT_BYTES = 4 * 1024 * 1024;

/** Publish the reader-facing draft when the agent has not already delivered a visible file. */
export async function publishOpenCodeVisionResult({
  projectsRoot,
  projectId,
  metadata,
  runId,
  startedAt,
  inputPaths,
  canPublish = () => true,
}: {
  projectsRoot: string;
  projectId: string;
  metadata?: ProjectMetadata | undefined;
  runId: string;
  startedAt: number;
  inputPaths: readonly string[];
  canPublish?: () => boolean;
}): Promise<Pick<ProjectFile, 'name' | 'path'> | null> {
  if (!/^[a-zA-Z0-9-]+$/.test(runId)) return null;
  const projectRoot = resolveProjectDir(projectsRoot, projectId, metadata);
  const draftPath = path.join(projectRoot, openCodeVisionResultDraftName(runId));
  const info = await lstat(draftPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!info?.isFile() || info.mtimeMs < startedAt || info.size > MAX_RESULT_BYTES || info.size === 0) return null;

  const inputs = new Set(inputPaths.map((file) => file.replaceAll('\\', '/').replace(/^\.\//, '')));
  const outputs = await listFiles(projectsRoot, projectId, { metadata, since: startedAt });
  if (outputs.some((file: ProjectFile) => REPORT_EXTENSIONS.test(file.name) && !inputs.has(file.name))) return null;

  // Read only the run-owned basename. Do not follow links to another file,
  // and bound the read even if the draft changes after the first stat.
  const source = await open(draftPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let content: string;
  try {
    const opened = await source.stat();
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino || opened.size > MAX_RESULT_BYTES) return null;
    const buffer = Buffer.alloc(opened.size);
    const { bytesRead } = await source.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== buffer.length) return null;
    content = buffer.toString('utf8');
  } finally {
    await source.close();
  }
  if (!content.trim() || !canPublish()) return null;
  return writeProjectFile(
    projectsRoot,
    projectId,
    `image-extraction-${runId.slice(0, 8)}.md`,
    content,
    { overwrite: false },
    metadata,
  );
}
