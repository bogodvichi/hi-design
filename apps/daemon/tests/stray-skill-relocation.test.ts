import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  relocateStraySkills,
  resolveStraySkillRoots,
  snapshotStraySkillRoots,
} from '../src/services/stray-skill-relocation.js';

let tempRoot: string;
let userSkillsDir: string;
let homeDir: string;
let projectDir: string;

async function writeSkill(root: string, dirName: string, name: string, body = 'Do the thing.') {
  const dir = path.join(root, dirName);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, 'SKILL.md'),
    `---\nname: "${name}"\ndescription: |\n  test skill\n---\n\n${body}\n`,
    'utf8',
  );
  return dir;
}

beforeEach(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), 'od-stray-skill-'));
  userSkillsDir = path.join(tempRoot, 'data', 'skills');
  homeDir = path.join(tempRoot, 'home');
  projectDir = path.join(tempRoot, 'project');
  await mkdir(userSkillsDir, { recursive: true });
  await mkdir(path.join(homeDir, '.codex', 'skills'), { recursive: true });
  await mkdir(path.join(projectDir, 'skills'), { recursive: true });
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

describe('resolveStraySkillRoots', () => {
  it('covers agent homes, CODEX_HOME, and the run directory but never the data skills root', () => {
    const roots = resolveStraySkillRoots({
      homeDir,
      codexHome: path.join(tempRoot, 'codex-home'),
      cwd: projectDir,
      userSkillsDir,
    });
    const paths = roots.map((entry) => entry.root);

    expect(paths).toContain(path.join(homeDir, '.codex', 'skills'));
    expect(paths).toContain(path.join(homeDir, '.claude', 'skills'));
    expect(paths).toContain(path.join(homeDir, '.agents', 'skills'));
    expect(paths).toContain(path.join(tempRoot, 'codex-home', 'skills'));
    expect(paths).toContain(path.join(projectDir, 'skills'));
    expect(paths).not.toContain(path.resolve(userSkillsDir));
    expect(roots.find((entry) => entry.root === path.join(projectDir, 'skills'))?.daemonOwned).toBe(true);
    expect(roots.find((entry) => entry.root === path.join(homeDir, '.codex', 'skills'))?.daemonOwned).toBe(false);
  });

  it('drops a root that lives inside the data skills directory', () => {
    const roots = resolveStraySkillRoots({
      homeDir,
      cwd: path.join(userSkillsDir, 'nested-project'),
      userSkillsDir,
    });
    expect(roots.some((entry) => entry.root.startsWith(path.resolve(userSkillsDir)))).toBe(false);
  });
});

describe('relocateStraySkills', () => {
  it('copies a skill the agent wrote into ~/.codex/skills and keeps the stray', async () => {
    const codexSkills = path.join(homeDir, '.codex', 'skills');
    const roots = resolveStraySkillRoots({ homeDir, cwd: projectDir, userSkillsDir });
    const baseline = await snapshotStraySkillRoots(roots);
    const stray = await writeSkill(codexSkills, 'hui-design-demo', 'HUI Design Demo');
    const bound: string[] = [];

    const result = await relocateStraySkills({
      roots,
      baseline,
      userSkillsDir,
      bindInstalledSkill: (skillId) => { bound.push(skillId); },
    });

    expect(result.skipped).toEqual([]);
    expect(result.relocated).toHaveLength(1);
    expect(result.relocated[0]?.id).toBe('HUI Design Demo');
    expect(result.relocated[0]?.dir).toBe(path.join(userSkillsDir, 'hui-design-demo'));
    expect(result.relocated[0]?.sourceRemoved).toBe(false);
    expect(bound).toEqual(['HUI Design Demo']);
    await expect(readFile(path.join(userSkillsDir, 'hui-design-demo', 'SKILL.md'), 'utf8'))
      .resolves.toContain('Do the thing.');
    // The user's own agent home is never destructively edited by the daemon.
    await expect(readFile(path.join(stray, 'SKILL.md'), 'utf8')).resolves.toContain('Do the thing.');
  });

  it('removes the stray when the agent wrote it into the run directory', async () => {
    const roots = resolveStraySkillRoots({ homeDir, cwd: projectDir, userSkillsDir });
    const baseline = await snapshotStraySkillRoots(roots);
    const stray = await writeSkill(path.join(projectDir, 'skills'), 'local-skill', 'Local Skill');

    const result = await relocateStraySkills({ roots, baseline, userSkillsDir });

    expect(result.relocated).toHaveLength(1);
    expect(result.relocated[0]?.sourceRemoved).toBe(true);
    await expect(readFile(path.join(userSkillsDir, 'local-skill', 'SKILL.md'), 'utf8'))
      .resolves.toContain('name: "Local Skill"');
    await expect(readFile(path.join(stray, 'SKILL.md'), 'utf8')).rejects.toThrow();
  });

  it('leaves skills that already existed before the run alone', async () => {
    const codexSkills = path.join(homeDir, '.codex', 'skills');
    await writeSkill(codexSkills, 'pre-existing', 'Pre Existing');
    const roots = resolveStraySkillRoots({ homeDir, cwd: projectDir, userSkillsDir });
    const baseline = await snapshotStraySkillRoots(roots);

    const result = await relocateStraySkills({ roots, baseline, userSkillsDir });

    expect(result.relocated).toEqual([]);
    expect(result.skipped).toEqual([]);
    await expect(readFile(path.join(codexSkills, 'pre-existing', 'SKILL.md'), 'utf8'))
      .resolves.toContain('Pre Existing');
  });

  it('never overwrites an installed skill with the same id', async () => {
    await writeSkill(userSkillsDir, 'already-there', 'Already There');
    const roots = resolveStraySkillRoots({ homeDir, cwd: projectDir, userSkillsDir });
    const baseline = await snapshotStraySkillRoots(roots);
    await writeSkill(path.join(homeDir, '.codex', 'skills'), 'already-there-copy', 'Already There', 'Stray body.');

    const result = await relocateStraySkills({ roots, baseline, userSkillsDir });

    expect(result.relocated).toEqual([]);
    expect(result.skipped).toEqual([
      expect.objectContaining({ reason: 'already_installed' }),
    ]);
    await expect(readFile(path.join(userSkillsDir, 'already-there', 'SKILL.md'), 'utf8'))
      .resolves.not.toContain('Stray body.');
  });

  it('refuses a stray tree containing a symbolic link', async (context) => {
    const roots = resolveStraySkillRoots({ homeDir, cwd: projectDir, userSkillsDir });
    const baseline = await snapshotStraySkillRoots(roots);
    const stray = await writeSkill(path.join(homeDir, '.codex', 'skills'), 'linked-skill', 'Linked Skill');
    await writeFile(path.join(tempRoot, 'outside.txt'), 'outside', 'utf8');
    try {
      await symlink(path.join(tempRoot, 'outside.txt'), path.join(stray, 'reference.txt'));
    } catch (error) {
      // Unprivileged Windows sessions cannot create symlinks at all.
      if ((error as NodeJS.ErrnoException)?.code === 'EPERM') {
        context.skip();
        return;
      }
      throw error;
    }

    const result = await relocateStraySkills({ roots, baseline, userSkillsDir });

    expect(result.relocated).toEqual([]);
    expect(result.skipped).toEqual([expect.objectContaining({ reason: 'unsafe_tree' })]);
  });

  it('ignores a folder without SKILL.md', async () => {
    const roots = resolveStraySkillRoots({ homeDir, cwd: projectDir, userSkillsDir });
    const baseline = await snapshotStraySkillRoots(roots);
    await mkdir(path.join(homeDir, '.codex', 'skills', 'not-a-skill'), { recursive: true });

    const result = await relocateStraySkills({ roots, baseline, userSkillsDir });

    expect(result.relocated).toEqual([]);
    expect(result.skipped).toEqual([]);
  });
});
