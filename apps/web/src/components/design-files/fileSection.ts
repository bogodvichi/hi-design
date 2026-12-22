import type { Dict } from '../../i18n/types';
import type { ProjectFile, ProjectFileKind } from '../../types';
import { isSketchJsonFileName } from '../sketch-model';

// Group files for display without changing the kind used by viewers or row subtitles.
export const CODE_CATEGORIES = ['code', 'vue', 'stylesheet', 'json'] as const;
export type CodeCategory = (typeof CODE_CATEGORIES)[number];
export type FileCategory = ProjectFileKind | CodeCategory;

export function isCodeCategory(category: FileCategory): category is CodeCategory {
  return CODE_CATEGORIES.some(type => type === category);
}

export const SECTION_ORDER = [
  'html', 'sketch', 'image', 'document', 'presentation',
  'spreadsheet', 'video', 'audio', 'code', 'binary',
] as const;
export type FileSection = (typeof SECTION_ORDER)[number];

export type FileDisplayType = FileSection | CodeCategory;

export function fileSection(file: ProjectFile): FileSection {
  const type = fileDisplayType(file);
  return isCodeCategory(type) ? 'code' : type;
}

export function fileDisplayType(file: ProjectFile): FileDisplayType {
  const category = fileCategory(file);
  switch (category) {
    case 'text':
    case 'pdf':
      return 'document';
    case 'sketch':
      // The daemon also uses this kind for SVG and sketch-prefixed bitmaps.
      return isSketchJsonFileName(file.name) ? 'sketch' : 'image';
    default:
      return category;
  }
}

const STYLESHEET_EXTENSIONS = new Set(['css', 'scss', 'sass', 'less']);
export function fileCategory(file: ProjectFile): FileCategory {
  const dot = file.name.lastIndexOf('.');
  const ext = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : '';
  if (STYLESHEET_EXTENSIONS.has(ext)) return 'stylesheet';
  if (file.kind === 'code' && ext === 'json') return 'json';
  return file.kind;
}

const labels = {
  html: 'designFiles.sectionPages',
  sketch: 'designFiles.sectionSketches',
  image: 'designFiles.sectionImages',
  document: 'designFiles.sectionDocuments',
  presentation: 'designFiles.kindPresentation',
  spreadsheet: 'designFiles.kindSpreadsheet',
  video: 'designFiles.kindVideo',
  audio: 'designFiles.kindAudio',
  code: 'designFiles.sectionCode',
  vue: 'designFiles.kindVue',
  stylesheet: 'designFiles.kindStylesheet',
  json: 'designFiles.kindJson',
  binary: 'designFiles.sectionOther',
} satisfies Record<FileDisplayType, keyof Dict>;

export function sectionLabel(section: FileDisplayType, t: (key: keyof Dict) => string) {
  return t(labels[section]);
}
