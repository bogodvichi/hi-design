import type { ProjectFile } from '../../types';
import { isProjectHtmlFile } from '../project-file-html';

/**
 * Directory names that may hold compiled deliverables at any depth under a
 * task root. Mirrors the daemon's ARTIFACT_OUTPUT_DIRECTORY_NAMES, plus `out`,
 * which the file browser has always treated as an output directory.
 */
const ARTIFACT_OUTPUT_DIRECTORY_NAMES = new Set([
  '.output',
  'build',
  'dist',
  'out',
  'output',
  'preview-dist',
]);

/**
 * The daemon writes build receipts beside task sources so they survive across
 * preview refreshes. They are local build state, not task deliverables.
 */
const COMPILED_ARTIFACT_RECEIPT_FILE = '.od-compiled-artifacts.json';
const COMPILED_ARTIFACT_RECEIPT_INPUTS_FILE = `${COMPILED_ARTIFACT_RECEIPT_FILE}.inputs.json`;
const COMPILED_ARTIFACT_RECEIPT_TMP_PATTERN = /^\.od-compiled-artifacts\.json\..+\.tmp$/iu;

function segments(path: string): string[] {
  return path.replace(/\\/gu, '/').split('/').filter(Boolean);
}

function isOutputDirectoryName(name: string): boolean {
  return ARTIFACT_OUTPUT_DIRECTORY_NAMES.has(name.toLowerCase());
}

function directoryKey(dirPath: string): string {
  return segments(dirPath).join('/').toLowerCase();
}

/** True when a file lives inside an output directory at any depth. */
export function isArtifactOutputFilePath(filePath: string): boolean {
  return segments(filePath).slice(0, -1).some(isOutputDirectoryName);
}

/** Hide only root-owned build receipts; nested files with similar names may be source. */
export function isHiddenCompiledArtifactReceiptPath(filePath: string): boolean {
  const parts = segments(filePath);
  if (parts.length !== 1) return false;
  const name = parts[0]!.toLowerCase();
  return name === COMPILED_ARTIFACT_RECEIPT_FILE
    || name === COMPILED_ARTIFACT_RECEIPT_INPUTS_FILE
    || COMPILED_ARTIFACT_RECEIPT_TMP_PATTERN.test(name);
}

/** True when a directory is an output directory or sits inside one. */
export function isArtifactOutputDirPath(dirPath: string): boolean {
  return segments(dirPath).some(isOutputDirectoryName);
}

/**
 * Output directories only ever surface deliverable pages. Every other file
 * under them is a build resource and stays hidden in the session view.
 */
export function isHiddenArtifactOutputFile(file: ProjectFile): boolean {
  return isHiddenCompiledArtifactReceiptPath(file.name)
    || (isArtifactOutputFilePath(file.name) && !isProjectHtmlFile(file));
}

export interface ArtifactOutputVisibility {
  /** Files the session view may list. */
  visibleFiles: ProjectFile[];
  /** Output directories (and subdirectories) that hold at least one HTML page beneath them. */
  visibleOutputDirs: Set<string>;
}

export function buildArtifactOutputVisibility(
  files: readonly ProjectFile[],
): ArtifactOutputVisibility {
  const visibleFiles: ProjectFile[] = [];
  const visibleOutputDirs = new Set<string>();
  for (const file of files) {
    if (isHiddenArtifactOutputFile(file)) continue;
    visibleFiles.push(file);
    if (!isArtifactOutputFilePath(file.name) || !isProjectHtmlFile(file)) continue;
    const parts = segments(file.name);
    let dir = '';
    for (let index = 0; index < parts.length - 1; index += 1) {
      dir = dir ? `${dir}/${parts[index]}` : parts[index]!;
      visibleOutputDirs.add(dir.toLowerCase());
    }
  }
  return { visibleFiles, visibleOutputDirs };
}

/**
 * An output directory without any HTML beneath it has nothing to show, so it
 * disappears entirely instead of appearing as an empty folder.
 */
export function isHiddenArtifactOutputDir(
  dirPath: string,
  visibleOutputDirs: ReadonlySet<string>,
): boolean {
  return isArtifactOutputDirPath(dirPath) && !visibleOutputDirs.has(directoryKey(dirPath));
}
