import { deflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { buildZip } from '../../src/runtime/zip';
import { findSkillMdInZip } from '../../src/runtime/zip-reader';

describe('Skill ZIP metadata reading', () => {
  it('rejects multiple Skills even when the first is at the archive root', async () => {
    const zip = buildZip([{ path: 'SKILL.md', content: 'First' }, { path: 'one/two/skill.md', content: 'Second' }]);
    await expect(findSkillMdInZip(zip)).rejects.toThrow('MULTIPLE_SKILLS');
  });

  it.each(['SKILL.md', '2SKILL.md', 'design-review.md'])('reads a nested Skill named %s', async entryName => {
    const text = '---\nname: deeply-nested\n---';
    expect(await findSkillMdInZip(buildZip([{ path: `one/two/three/${entryName}`, content: text }]))).toBe(text);
  });

  it('rejects an expanded archive over 500 MB before reading its file body', async () => {
    const bytes = Buffer.from(await buildZip([{ path: 'SKILL.md', content: '# Skill' }]).arrayBuffer());
    const central = bytes.readUInt32LE(bytes.length - 22 + 16);
    bytes.writeUInt32LE(501 * 1024 * 1024, central + 24);
    await expect(findSkillMdInZip(new Blob([bytes]))).rejects.toThrow('SKILL_UPLOAD_TOO_LARGE');
  });

  it('reads SKILL.md without loading the archive or unrelated assets', async () => {
    const text = '---\nname: large-references\n---\n# Skill';
    const zip = buildZip([
      { path: 'references/data.txt', content: 'x'.repeat(2 * 1024 * 1024) },
      { path: 'SKILL.md', content: text },
    ]);
    const wholeRead = vi.spyOn(zip, 'arrayBuffer').mockRejectedValue(new Error('Full archive must not be read'));
    const slice = zip.slice.bind(zip);
    let readBytes = 0;
    vi.spyOn(zip, 'slice').mockImplementation((start = 0, end = zip.size) => {
      const result = slice(start, end);
      readBytes += result.size;
      return result;
    });
    expect(await findSkillMdInZip(zip)).toBe(text);
    expect(wholeRead).not.toHaveBeenCalled();
    expect(readBytes).toBeLessThan(70_000);
  });

  it('reads a deflated SKILL.md', async () => {
    const text = '---\nname: compressed\n---\n' + 'Documentation.\n'.repeat(1000);
    const bytes = Buffer.from(await buildZip([{ path: 'SKILL.md', content: text }]).arrayBuffer());
    const compressed = deflateRawSync(Buffer.from(text));
    const endOffset = bytes.length - 22;
    const centralOffset = bytes.readUInt32LE(endOffset + 16);
    const header = Buffer.from(bytes.subarray(0, 30 + bytes.readUInt16LE(26)));
    const central = Buffer.from(bytes.subarray(centralOffset, endOffset));
    const end = Buffer.from(bytes.subarray(endOffset));
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(compressed.length, 18);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compressed.length, 20);
    end.writeUInt32LE(header.length + compressed.length, 16);
    expect(await findSkillMdInZip(new Blob([header, compressed, central, end]))).toBe(text);
  });

  it('returns null when the archive does not contain Markdown', async () => {
    expect(await findSkillMdInZip(buildZip([{ path: 'example.txt', content: 'Example' }]))).toBeNull();
  });
});
