import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import {
  TASK_RUNTIME_ARCHIVE_PATH,
  type CommunityTemplateRemixResponse, type Project, type ProjectMetadata,
} from '@open-design/contracts';
import { restoreTaskRuntimeArchive } from '../artifacts/task-dependency-archive.js';
import { checkTaskDependencyAccess, type TaskDependencyAccess } from '../artifacts/task-dependencies.js';
import { extractCommunityArchive } from '../community-archive.js';
import { ensureWorkspaceProject, insertConversation, insertProject, setTabs } from '../db.js';
import { getSharedSpaceMemberId, getSharedSpaceTeamId } from '../ids.js';
import { ensureProject } from '../projects.js';
import { prepareTemplateContext } from './community-template-context.js';

const manifests = new Set(['open-design.json', 'DESIGN-MANIFEST.json', 'SKILL.md']);
const skip = new Set([
  'open-design.json', 'design-manifest.json', 'design-handoff.md', 'skill.md', 'archive.tgz',
  '.claude-plugin', '.git', '.od', '.od-process', 'node_modules', 'agents.md', 'claude.md',
  '.claude', '.codex', '.agents', '.extracted',
]);

async function archiveRoot(directory: string): Promise<string> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  if (entries.some(file => file.isFile() && manifests.has(file.name))) return directory;
  for (const folder of entries) {
    if (!folder.isDirectory() || folder.name.startsWith('.')) continue;
    const nested = path.join(directory, folder.name);
    const files = await fs.readdir(nested, { withFileTypes: true });
    if (files.some(file => file.isFile() && manifests.has(file.name))) return nested;
  }
  throw new Error('Missing community archive manifest');
}

// Neither symlinks nor installer metadata belong in an editable task. Preserve
// both the source tree and built previews, including nested assets in dist/.
async function copyFiles(source: string, destination: string, relative = ''): Promise<string[]> {
  const files: string[] = [];
  for (const item of await fs.readdir(source, { withFileTypes: true })) {
    const name = item.name;
    if (skip.has(name.toLowerCase()) || /^\.env($|\.)/i.test(name)) continue;
    if (!relative && name === TASK_RUNTIME_ARCHIVE_PATH) continue;
    const src = path.join(source, name);
    const dst = path.join(destination, name);
    const rel = relative ? relative + '/' + name : name;
    if (item.isDirectory()) {
      await fs.mkdir(dst);
      for (const file of await copyFiles(src, dst, rel)) files.push(file);
    } else if (item.isFile()) {
      await fs.copyFile(src, dst);
      files.push(rel);
    }
  }
  return files;
}

async function restoreRuntime(source: string, destination: string) {
  const file = path.join(source, TASK_RUNTIME_ARCHIVE_PATH);
  const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error('Invalid task runtime manifest');
  return restoreTaskRuntimeArchive(destination, JSON.parse(await fs.readFile(file, 'utf8')));
}

export async function createCommunityRemix(input: {
  db: Database;
  dataDir: string;
  projectsDir: string;
  entry: Record<string, unknown>;
  version: string;
  source: { archive: Buffer } | { installedPath: string; pluginId: string };
  resolveEntry: (root: string, files: string[]) => Promise<string | null>;
  access?: TaskDependencyAccess;
}): Promise<CommunityTemplateRemixResponse> {
  const { db, dataDir, projectsDir, entry, version, source } = input;
  const projectId = randomUUID();
  const conversationId = randomUUID();
  const memberId = getSharedSpaceMemberId();
  const workspaceId = getSharedSpaceTeamId();
  const metadata: ProjectMetadata = { kind: 'prototype' };
  let scratch: string | undefined;
  let destination: string | undefined;
  let committed = false;
  try {
    let root: string;
    if ('archive' in source) {
      scratch = await fs.mkdtemp(path.join(dataDir, 'community-remix-'));
      await extractCommunityArchive(source.archive, scratch);
      root = await archiveRoot(scratch);
    } else {
      root = source.installedPath;
    }
    const taskDir = await ensureProject(projectsDir, projectId, metadata);
    destination = taskDir;
    const files = await copyFiles(root, taskDir);
    if (!files.length) throw new Error('Community template contains no task files');
    const primary = await input.resolveEntry(root, files);
    if (primary) metadata.entryFile = primary;
    const runtime = await restoreRuntime(root, taskDir);
    if (runtime) {
      metadata.runtimeDependencies = runtime.dependencies;
      if (runtime.applicationPreviewVersion === 1) metadata.applicationPreviewVersion = 1;
    }
    const authority = await checkTaskDependencyAccess(metadata.runtimeDependencies, input.access);
    const prepared = await prepareTemplateContext({
      dataDir, entry, request: { version, mode: 'reuse' },
      archive: { root: taskDir, files, primary },
    });
    if (!prepared) throw new Error('Missing template context');
    metadata.communityTemplate = { ...prepared.template, conversationId };
    const now = Date.now();
    const project = db.transaction(() => {
      authority.assertIdentity();
      const created = insertProject(db, {
        id: projectId, name: prepared.title, metadata, pendingPrompt: null, createdAt: now, updatedAt: now,
      });
      if (!created) throw new Error('Could not create template task');
      ensureWorkspaceProject(db, {
        projectId, workspaceId, visibility: 'personal', resourceState: 'active',
        createdByWorkspaceMemberId: memberId, updatedByWorkspaceMemberId: memberId, syncState: 'local_only',
        resourceHubResourceId: null, cloudTombstonedAt: null, createdAt: now, updatedAt: now,
      });
      insertConversation(db, {
        id: conversationId, projectId, title: null, sessionMode: 'design', createdAt: now, updatedAt: now,
      });
      if (primary) setTabs(db, projectId, [primary], primary);
      return { ...created, workspaceId, createdByWorkspaceMemberId: memberId, workspaceVisibility: 'personal' as const };
    })();
    committed = true;
    return {
      ok: true, project: project as Project, conversationId,
      pluginId: 'pluginId' in source ? source.pluginId : null,
      message: `Created a project from ${prepared.title}.`,
    };
  } finally {
    for (const dir of [scratch, !committed && destination]) {
      if (dir) await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    }
  }
}
