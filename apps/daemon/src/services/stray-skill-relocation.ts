/**
 * Post-run guarantee that a Skill installed by a spawned agent lands in the
 * daemon data directory.
 *
 * The prompt contract tells the agent to install through the daemon routes,
 * but an agent that ignores it (or a CLI that only knows its own home) writes
 * the Skill into `~/.codex/skills`, `~/.claude/skills`, `$CODEX_HOME/skills`,
 * or the project working directory — every one of them invisible to
 * HiDesign. This module closes that gap from the daemon side: a run that
 * carried Skill-install intent snapshots those roots before the agent starts,
 * and any Skill folder that appeared while it ran is copied into
 * `RUNTIME_DATA_DIR/skills` before the run reports its terminal frame.
 *
 * It is deliberately non-destructive outside HiDesign-owned directories: a
 * stray copy under the user's own agent home is left in place (the agent
 * wrote it there, and the user may want it for their own CLI), while a stray
 * inside the run's own working directory is removed once the bytes are safe
 * in the data directory.
 */

import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
} from 'node:fs/promises';
import path from 'node:path';
import { parseFrontmatter } from '../design-systems/frontmatter.js';
import { listSkills, slugifySkillName } from '../skills.js';

const MAX_TREE_ENTRIES = 10_000;

export interface StraySkillRoot {
  root: string;
  /**
   * True when HiDesign owns the directory (the run's working directory), so a
   * relocated stray may be deleted. Agent homes are never daemon-owned.
   */
  daemonOwned: boolean;
}

/** Root key -> names of immediate subdirectories that existed before the run. */
export type StraySkillBaseline = ReadonlyMap<string, ReadonlySet<string>>;

export type StraySkillSkipReason =
  | 'already_installed'
  | 'invalid_manifest'
  | 'unsafe_tree'
  | 'copy_failed';

export interface RelocatedStraySkill {
  id: string;
  /** Destination inside the daemon data directory. */
  dir: string;
  /** Where the agent had written it. */
  from: string;
  sourceRemoved: boolean;
}

export interface SkippedStraySkill {
  from: string;
  reason: StraySkillSkipReason;
  detail: string;
}

export interface StraySkillRelocationResult {
  relocated: RelocatedStraySkill[];
  skipped: SkippedStraySkill[];
}

function rootKey(root: string): string {
  const resolved = path.resolve(root);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isInsideDir(parentKey: string, childKey: string): boolean {
  const relative = path.relative(parentKey, childKey);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * Every directory an agent may reach for when it installs a Skill itself.
 * The data directory's own skills root is never a source — it is the
 * destination.
 */
export function resolveStraySkillRoots({
  homeDir,
  codexHome,
  cwd,
  userSkillsDir,
}: {
  homeDir?: string | null;
  codexHome?: string | null;
  cwd?: string | null;
  userSkillsDir: string;
}): StraySkillRoot[] {
  const roots: StraySkillRoot[] = [];
  const seen = new Set<string>();
  const destinationKey = rootKey(userSkillsDir);
  const push = (root: string, daemonOwned: boolean) => {
    const key = rootKey(root);
    if (seen.has(key)) return;
    if (key === destinationKey || isInsideDir(destinationKey, key)) return;
    seen.add(key);
    roots.push({ root: path.resolve(root), daemonOwned });
  };

  const home = typeof homeDir === 'string' ? homeDir.trim() : '';
  if (home) {
    for (const agentHome of ['.codex', '.claude', '.agents']) {
      push(path.join(home, agentHome, 'skills'), false);
    }
  }
  const codex = typeof codexHome === 'string' ? codexHome.trim() : '';
  if (codex) push(path.join(codex, 'skills'), false);

  const projectDir = typeof cwd === 'string' ? cwd.trim() : '';
  if (projectDir) {
    push(path.join(projectDir, 'skills'), true);
    push(path.join(projectDir, '.codex', 'skills'), true);
    push(path.join(projectDir, '.claude', 'skills'), true);
  }
  return roots;
}

async function listImmediateDirNames(root: string): Promise<Set<string>> {
  const names = new Set<string>();
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return names;
  }
  for (const entry of entries) {
    if (entry.isDirectory() || entry.isSymbolicLink()) names.add(entry.name);
  }
  return names;
}

/**
 * Record what already existed so the sweep can only ever claim folders the
 * agent created during this run.
 */
export async function snapshotStraySkillRoots(
  roots: readonly StraySkillRoot[],
): Promise<Map<string, Set<string>>> {
  const baseline = new Map<string, Set<string>>();
  for (const { root } of roots) {
    baseline.set(rootKey(root), await listImmediateDirNames(root));
  }
  return baseline;
}

async function hasSkillManifest(dir: string): Promise<boolean> {
  try {
    return (await lstat(path.join(dir, 'SKILL.md'))).isFile();
  } catch {
    return false;
  }
}

async function readSkillIdentity(
  dir: string,
  fallbackName: string,
): Promise<{ id: string; slug: string } | null> {
  let raw: string;
  try {
    raw = await readFile(path.join(dir, 'SKILL.md'), 'utf8');
  } catch {
    return null;
  }
  let parsed: { data?: { name?: unknown } };
  try {
    parsed = parseFrontmatter(raw) as { data?: { name?: unknown } };
  } catch {
    return null;
  }
  const id = typeof parsed?.data?.name === 'string' ? parsed.data.name.trim() : '';
  if (!id) return null;
  const slug = slugifySkillName(id) || slugifySkillName(fallbackName);
  if (!slug) return null;
  return { id, slug };
}

async function assertSafeTree(root: string): Promise<void> {
  let visited = 0;
  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      visited += 1;
      if (visited > MAX_TREE_ENTRIES) {
        throw new Error(`skill folder contains more than ${MAX_TREE_ENTRIES} entries`);
      }
      const target = path.join(dir, entry.name);
      const stats = await lstat(target);
      if (stats.isSymbolicLink()) throw new Error('skill folder contains a symbolic link');
      if (stats.isDirectory()) {
        await walk(target);
        continue;
      }
      if (!stats.isFile()) {
        throw new Error(`skill folder contains an unsupported entry: ${entry.name}`);
      }
    }
  }
  await walk(root);
}

async function pathExists(target: string): Promise<boolean> {
  return lstat(target).then(() => true).catch(() => false);
}

/**
 * Copy every Skill folder that appeared since `baseline` into
 * `userSkillsDir`. Never overwrites an installed Skill and never deletes
 * anything outside a daemon-owned root.
 */
export async function relocateStraySkills({
  roots,
  baseline,
  userSkillsDir,
  bindInstalledSkill,
}: {
  roots: readonly StraySkillRoot[];
  baseline: StraySkillBaseline;
  userSkillsDir: string;
  /**
   * Mirrors what the install/import routes do after they materialize a Skill:
   * a workspace-scoped catalog hides an unbound user Skill, so the relocated
   * copy must be claimed by the same owner the routes would have used.
   */
  bindInstalledSkill?: (skillId: string) => void | Promise<void>;
}): Promise<StraySkillRelocationResult> {
  const result: StraySkillRelocationResult = { relocated: [], skipped: [] };
  if (!userSkillsDir) return result;

  let installedIds: Set<string> | null = null;
  const knownInstalledIds = async (): Promise<Set<string>> => {
    if (installedIds) return installedIds;
    try {
      installedIds = new Set((await listSkills(userSkillsDir)).map((skill) => skill.id));
    } catch {
      installedIds = new Set();
    }
    return installedIds;
  };

  for (const { root, daemonOwned } of roots) {
    const before = baseline.get(rootKey(root));
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (before?.has(entry.name)) continue;
      const sourceDir = path.join(root, entry.name);
      if (!(await hasSkillManifest(sourceDir))) continue;
      if (entry.isSymbolicLink()) {
        result.skipped.push({
          from: sourceDir,
          reason: 'unsafe_tree',
          detail: 'skill folder is a symbolic link',
        });
        continue;
      }

      const identity = await readSkillIdentity(sourceDir, entry.name);
      if (!identity) {
        result.skipped.push({
          from: sourceDir,
          reason: 'invalid_manifest',
          detail: 'SKILL.md frontmatter must contain a name that produces a slug',
        });
        continue;
      }

      const destination = path.join(userSkillsDir, identity.slug);
      if (await pathExists(destination) || (await knownInstalledIds()).has(identity.id)) {
        result.skipped.push({
          from: sourceDir,
          reason: 'already_installed',
          detail: `a skill named "${identity.id}" is already installed`,
        });
        continue;
      }

      try {
        await assertSafeTree(sourceDir);
      } catch (cause) {
        result.skipped.push({
          from: sourceDir,
          reason: 'unsafe_tree',
          detail: cause instanceof Error ? cause.message : String(cause),
        });
        continue;
      }

      try {
        await mkdir(userSkillsDir, { recursive: true });
        // Stage next to the destination so the commit is an atomic rename on
        // the same filesystem, exactly like a route-driven install.
        const stageRoot = await mkdtemp(
          path.join(path.dirname(userSkillsDir), '.od-skill-relocate-'),
        );
        try {
          const staged = path.join(stageRoot, 'skill');
          await cp(sourceDir, staged, { recursive: true, errorOnExist: true, force: false });
          await rename(staged, destination);
        } finally {
          await rm(stageRoot, { recursive: true, force: true }).catch(() => undefined);
        }
      } catch (cause) {
        result.skipped.push({
          from: sourceDir,
          reason: 'copy_failed',
          detail: cause instanceof Error ? cause.message : String(cause),
        });
        continue;
      }

      (await knownInstalledIds()).add(identity.id);
      if (bindInstalledSkill) {
        try {
          await bindInstalledSkill(identity.id);
        } catch {
          // The bytes are already in the data directory; a binding failure
          // must not drop the relocation.
        }
      }
      const sourceRemoved = daemonOwned
        ? await rm(sourceDir, { recursive: true, force: true }).then(() => true).catch(() => false)
        : false;
      result.relocated.push({
        id: identity.id,
        dir: destination,
        from: sourceDir,
        sourceRemoved,
      });
    }
  }
  return result;
}
