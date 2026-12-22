import {
  AppWindow, Braces, File, FileCode, FileText, Image, Music, Paintbrush, Pencil, Presentation, Sheet, Video,
  type LucideIcon,
} from 'lucide-react';
import type { FileDisplayType } from './fileSection';

const icons = {
  html: AppWindow,
  sketch: Pencil,
  image: Image,
  document: FileText,
  presentation: Presentation,
  spreadsheet: Sheet,
  video: Video,
  audio: Music,
  code: FileCode,
  stylesheet: Paintbrush,
  json: Braces,
  binary: File,
} satisfies Record<Exclude<FileDisplayType, 'vue'>, LucideIcon>;

export function FileSectionIcon({ section }: { section: FileDisplayType }) {
  if (section === 'vue') {
    return (
      <svg className="od-icon" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
        <path d="M1 3h4.5L12 14.3 18.5 3H23L12 22Z" />
        <path d="M5.5 3h4.1L12 7.2 14.4 3h4.1L12 14.3Z" opacity=".55" />
      </svg>
    );
  }
  const Glyph = icons[section];
  return <Glyph className="od-icon" size={16} aria-hidden />;
}
