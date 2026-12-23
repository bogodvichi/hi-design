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

type SectionFile = Pick<ProjectFile, 'name' | 'kind'>;

export function fileSection(file: SectionFile): FileSection {
  const type = fileDisplayType(file);
  return isCodeCategory(type) ? 'code' : type;
}

export function fileDisplayType(file: SectionFile): FileDisplayType {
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
export function fileCategory(file: SectionFile): FileCategory {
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

type Translate = (key: keyof Dict) => string;

export function sectionLabel(section: FileDisplayType, t: Translate) {
  return t(labels[section]);
}

const categoryLabels = {
  ...labels,
  html: 'designFiles.kindHtml',
  image: 'designFiles.kindImage',
  sketch: 'designFiles.kindSketch',
  text: 'designFiles.kindText',
  code: 'designFiles.kindCode',
  pdf: 'designFiles.kindPdf',
  document: 'designFiles.kindDocument',
  binary: 'designFiles.kindBinary',
} satisfies Record<FileCategory, keyof Dict>;

export function categoryLabel(category: FileCategory, t: Translate) {
  return t(categoryLabels[category]);
}

const IMAGE_FILTERS = ['raster', 'vector'] as const;
export type FileSubtype = (typeof IMAGE_FILTERS)[number] | CodeCategory;

export function fileSubtypeGroups<T extends SectionFile>(section: FileSection, files: T[]) {
  if (section !== 'image' && section !== 'code') return [];
  const groups = new Map<FileSubtype, T[]>();
  for (const file of files) {
    const type = section === 'image'
      ? (/\.svg$/i.test(file.name) ? 'vector' : 'raster')
      : fileCategory(file);
    if (type !== 'vector' && type !== 'raster' && !isCodeCategory(type)) continue;
    const group = groups.get(type) ?? [];
    group.push(file);
    groups.set(type, group);
  }
  const order = section === 'image' ? IMAGE_FILTERS : CODE_CATEGORIES;
  return order.filter(type => groups.has(type)).map(type => ({ type, files: groups.get(type)! }));
}

export function subtypeLabel(type: FileSubtype, t: Translate) {
  if (type === 'vector' || type === 'raster') return t(`designFiles.${type}`);
  return type === 'code' ? t('designFiles.sectionScripts') : categoryLabel(type, t);
}
