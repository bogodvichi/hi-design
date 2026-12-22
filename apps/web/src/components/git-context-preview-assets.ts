import {
  gitContextPathKey,
  isHiddenGitContextPagePath,
} from './design-files/gitContextFiles';

export type PreviewAssetSource = 'task' | 'git-context';

export interface PreviewAssetResolution {
  /** Exact path spelling owned by the winning source. */
  path: string;
  source: PreviewAssetSource;
}

export interface CombinedPreviewAssetIndex {
  /**
   * Membership view consumed by the existing HTML/CSS/JS rewrite helpers.
   * `has` follows the daemon's path semantics while iteration exposes only
   * the winning real path, so a shadowed runner path can never be requested.
   */
  paths: ReadonlySet<string>;
  resolve(path: string): PreviewAssetResolution | null;
}

/**
 * Build the read-only asset index used by an HTML preview.
 *
 * Task-directory bytes always win. Runner paths fill only canonical gaps, so
 * task/runner files can be mixed without duplicating a path or allowing a
 * runner URL to bypass an edited task file (including on Windows, where the
 * daemon reports case-insensitive path semantics).
 */
export function createCombinedPreviewAssetIndex({
  taskPaths,
  gitContextPaths,
  caseInsensitivePaths,
}: {
  taskPaths: readonly string[];
  gitContextPaths: readonly string[];
  caseInsensitivePaths: boolean;
}): CombinedPreviewAssetIndex {
  const resolutions = new Map<string, PreviewAssetResolution>();
  for (const path of taskPaths) {
    const key = gitContextPathKey(path, caseInsensitivePaths);
    if (!resolutions.has(key)) resolutions.set(key, { path, source: 'task' });
  }
  for (const path of gitContextPaths) {
    if (isHiddenGitContextPagePath(path)) continue;
    const key = gitContextPathKey(path, caseInsensitivePaths);
    if (!resolutions.has(key)) resolutions.set(key, { path, source: 'git-context' });
  }

  const paths: ReadonlySet<string> = {
    get size() {
      return resolutions.size;
    },
    has(path: string) {
      return resolutions.has(gitContextPathKey(path, caseInsensitivePaths));
    },
    forEach(callbackfn, thisArg) {
      for (const resolution of resolutions.values()) {
        callbackfn.call(thisArg, resolution.path, resolution.path, paths);
      }
    },
    entries() {
      return Array.from(resolutions.values())
        .map((resolution): [string, string] => [resolution.path, resolution.path])
        [Symbol.iterator]();
    },
    keys() {
      return Array.from(resolutions.values())
        .map((resolution) => resolution.path)
        [Symbol.iterator]();
    },
    values() {
      return Array.from(resolutions.values())
        .map((resolution) => resolution.path)
        [Symbol.iterator]();
    },
    [Symbol.iterator]() {
      return Array.from(resolutions.values())
        .map((resolution) => resolution.path)
        [Symbol.iterator]();
    },
  };

  return {
    paths,
    resolve(path: string) {
      return resolutions.get(gitContextPathKey(path, caseInsensitivePaths)) ?? null;
    },
  };
}
