import { describe, expect, it } from 'vitest';
import { workspaceLibraryFilenameParts, workspaceLibraryRenameName } from '../../src/api/workspace-library.js';

describe('library filename presentation and format preservation', () => {
  it.each(['md', 'PDF', 'docx', 'xlsx', 'pptx', 'png', 'html', 'zip', 'js'])('keeps the original %s extension outside the editable name', extension => {
    const file = { name: `设计说明.${extension}`, kind: 'document' as const };
    expect(workspaceLibraryFilenameParts(file)).toEqual({ baseName: '设计说明', extension: `.${extension}` });
    expect(workspaceLibraryRenameName(file, '评审结论')).toBe(`评审结论.${extension}`);
    expect(workspaceLibraryRenameName(file, `评审结论.${extension.toLowerCase()}`)).toBe(`评审结论.${extension}`);
    expect(workspaceLibraryRenameName(file, '评审结论.txt')).toBe(`评审结论.txt.${extension}`);
  });
  it.each([
    { name: '设计规范 1.0', kind: 'folder' as const },
    { name: 'design.example.com', kind: 'website' as const, url: 'https://design.example.com' },
    { name: 'README', kind: 'other' as const },
    { name: '.env', kind: 'other' as const },
  ])('preserves names without a file extension: $name', item => {
    expect(workspaceLibraryFilenameParts(item)).toEqual({ baseName: item.name, extension: '' });
    expect(workspaceLibraryRenameName(item, '新版 2.0')).toBe('新版 2.0');
  });
});
