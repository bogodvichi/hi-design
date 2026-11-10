import { mkdtempSync, rmSync } from 'node:fs';
import { open, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  cleanupSkillTempDir,
  prepareSkillFromFiles,
  prepareSkillFromZip,
} from '../../src/skills/cloud-upload.js';

let tempRoot: string;

beforeEach(() => {
  tempRoot = mkdtempSync(path.join(os.tmpdir(), 'od-cloud-skill-upload-'));
});

afterEach(async () => {
  await cleanupSkillTempDir(tempRoot).catch(() => {});
  rmSync(tempRoot, { recursive: true, force: true });
});

async function zipFor(files: Record<string, string>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, body] of Object.entries(files)) {
    zip.file(name, body);
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('cloud skill upload metadata', () => {
  it.each(['SKILL.md', '2SKILL.md', 'design-review.md'])('normalizes nested entry %s and retains its nested assets', async entryName => {
    const prepared = await prepareSkillFromFiles([
      { path: `wrapper/one/two/skill/${entryName}`, body: Buffer.from('---\nname: nested-skill\n---\n# Skill') },
      { path: 'wrapper/one/two/skill/references/more/example.md', body: Buffer.from('Example') },
      { path: 'wrapper/README.md', body: Buffer.from('Wrapper only') },
    ], tempRoot);
    expect(prepared.title).toBe('nested-skill');
    expect(await readFile(path.join(prepared.dir, 'SKILL.md'), 'utf8')).toContain('name: nested-skill');
    if (entryName !== 'SKILL.md') expect(await readdir(prepared.dir)).not.toContain(entryName);
    expect(await readFile(path.join(prepared.dir, 'references/more/example.md'), 'utf8')).toBe('Example');
    expect(await readdir(prepared.dir)).toEqual(expect.arrayContaining(['SKILL.md', 'references']));
    expect(await readdir(prepared.dir)).not.toContain('README.md');
  });

  it('rejects multiple Skills in a folder instead of selecting the first', async () => {
    await expect(prepareSkillFromFiles([
      { path: 'one/SKILL.md', body: Buffer.from('---\nname: one\n---') },
      { path: 'two/nested/skill.md', body: Buffer.from('---\nname: two\n---') },
    ], tempRoot)).rejects.toThrow('MULTIPLE_SKILLS');
  });

  it('rejects multiple Skills in a ZIP instead of selecting the first', async () => {
    const buffer = await zipFor({ 'one/SKILL.md': '---\nname: one\n---', 'two/nested/SKILL.md': '---\nname: two\n---' });
    await expect(prepareSkillFromZip(buffer, tempRoot)).rejects.toThrow('MULTIPLE_SKILLS');
  });

  it.each(['SKILL.md', '2SKILL.md', 'design-review.md'])('finds and normalizes nested ZIP entry %s', async entryName => {
    const prepared = await prepareSkillFromZip(await zipFor({
      [`wrapper/one/two/skill/${entryName}`]: '---\nname: nested-zip\n---',
      'wrapper/one/two/skill/references/example.md': 'Nested reference',
    }), tempRoot);
    expect(prepared.title).toBe('nested-zip');
    expect(await readFile(path.join(prepared.dir, 'SKILL.md'), 'utf8')).toContain('name: nested-zip');
    expect(await readFile(path.join(prepared.dir, 'references/example.md'), 'utf8')).toBe('Nested reference');
  });

  it('accepts more than 500 small files in a ZIP', async () => {
    const files = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`references/${i}.md`, `Reference ${i}`]));
    const buffer = await zipFor({ 'SKILL.md': '---\nname: large-skill\n---\n# Skill', ...files });
    const prepared = await prepareSkillFromZip(buffer, tempRoot);
    expect(prepared.title).toBe('large-skill');
    expect(await readdir(path.join(prepared.dir, 'references'))).toHaveLength(600);
  });

  it('accepts a ZIP asset larger than the former 10 MB single-file and 50 MB total limits', async () => {
    const zip = new JSZip();
    zip.file('SKILL.md', '---\nname: large-assets\n---\n# Skill');
    zip.file('asset.bin', Buffer.alloc(60 * 1024 * 1024));
    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const archive = path.join(tempRoot, 'input.zip');
    await writeFile(archive, buffer);
    const prepared = await prepareSkillFromZip(archive, path.join(tempRoot, 'output'));
    expect((await stat(path.join(prepared.dir, 'asset.bin'))).size).toBe(60 * 1024 * 1024);
  });

  it('rejects expanded ZIP content beyond 500 MB even if its size declaration is false', async () => {
    const zip = new JSZip();
    zip.file('SKILL.md', '---\nname: oversized\n---\n# Skill');
    zip.file('asset.bin', Readable.from((function* () {
      const chunk = Buffer.alloc(1024 * 1024);
      for (let i = 0; i < 501; i++) yield chunk;
    })()));
    const archive = path.join(tempRoot, 'oversized.zip');
    await pipeline(zip.generateNodeStream({ streamFiles: true, compression: 'DEFLATE', compressionOptions: { level: 1 } }), createWriteStream(archive));
    const buffer = await readFile(archive);
    expect(buffer.length).toBeLessThan(5 * 1024 * 1024);
    const output = path.join(tempRoot, 'output');
    await expect(prepareSkillFromZip(archive, output)).rejects.toThrow('Skill upload exceeds 500 MB.');
    let central = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    central += 46 + buffer.readUInt16LE(central + 28) + buffer.readUInt16LE(central + 30) + buffer.readUInt16LE(central + 32);
    buffer.writeUInt32LE(1, central + 24);
    await writeFile(archive, buffer);
    await expect(prepareSkillFromZip(archive, output)).rejects.toThrow('Skill upload exceeds 500 MB.');
  }, 60_000);

  it('rejects oversized disk-backed folder files before copying them', async () => {
    const skill = path.join(tempRoot, 'skill-source');
    const asset = path.join(tempRoot, 'asset-source');
    await writeFile(skill, '---\nname: oversized-folder\n---\n# Skill');
    const handle = await open(asset, 'w');
    await handle.truncate(501 * 1024 * 1024);
    await handle.close();
    await expect(prepareSkillFromFiles([
      { path: 'SKILL.md', sourcePath: skill },
      { path: 'asset.bin', sourcePath: asset },
    ], path.join(tempRoot, 'output'))).rejects.toThrow('Skill upload exceeds 500 MB.');
  });

  it('reads the description from a zipped SKILL.md', async () => {
    const buffer = await zipFor({
      'design-helper/SKILL.md': [
        '---',
        'name: Design Helper',
        'description: Turns brand notes into a design system.',
        '---',
        '',
        'Use the helper.',
      ].join('\n'),
    });

    const prepared = await prepareSkillFromZip(buffer, tempRoot);

    expect(prepared).toMatchObject({
      slug: 'design-helper',
      title: 'Design Helper',
      description: 'Turns brand notes into a design system.',
    });
  });

  it('omits the description when the zipped SKILL.md has none', async () => {
    const buffer = await zipFor({
      'plain-skill/SKILL.md': [
        '---',
        'name: Plain Skill',
        '---',
        '',
        'No description here.',
      ].join('\n'),
    });

    const prepared = await prepareSkillFromZip(buffer, tempRoot);

    expect(prepared).toMatchObject({ slug: 'plain-skill', title: 'Plain Skill' });
    expect('description' in prepared).toBe(false);
  });

  it('reads multi-line descriptions from uploaded files', async () => {
    const prepared = await prepareSkillFromFiles(
      [{
        path: 'SKILL.md',
        body: Buffer.from([
          '---',
          'name: Block Skill',
          'description: |',
          '  First line.',
          '  Second line.',
          '---',
          '',
          'Body',
        ].join('\n'), 'utf8'),
      }],
      tempRoot,
    );

    expect(prepared.description).toBe('First line.\nSecond line.');
  });

  it('keeps folder fallback metadata when frontmatter cannot be parsed', async () => {
    const prepared = await prepareSkillFromFiles(
      [{
        path: 'legacy-skill/SKILL.md',
        body: Buffer.from('---\nname:\n  - a\n    - b\n---\nBody', 'utf8'),
      }],
      tempRoot,
    );

    expect(prepared).toMatchObject({ slug: 'legacy-skill', title: 'legacy-skill' });
    expect('description' in prepared).toBe(false);
  });
});
