import { isSketchJsonFileName } from '../sketch-model';

export function designFileNameParts(path: string) {
  const directory = path.slice(0, path.lastIndexOf('/') + 1);
  const name = path.slice(directory.length);
  const dot = isSketchJsonFileName(name) ? name.length - '.sketch.json'.length : name.lastIndexOf('.');
  const hasExtension = dot > 0 && dot < name.length - 1;
  return {
    directory,
    baseName: hasExtension ? name.slice(0, dot) : name,
    extension: hasExtension ? name.slice(dot) : '',
  };
}

// Keep labels short as tabs open and close. Only include as much of the
// parent path as needed to tell two files with the same name apart.
export function fileTabLabels(paths: string[]): Map<string, string> {
  const parts = paths.map(path => ({ path, ...designFileNameParts(path) }));
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const { baseName } of parts) {
    if (names.has(baseName)) duplicates.add(baseName);
    names.add(baseName);
  }
  return new Map(parts.map(({ path, baseName, extension, directory }) => {
    if (!duplicates.has(baseName)) return [path, baseName];
    let label = baseName + extension;
    const parents = directory.split('/').filter(Boolean);
    while (parents.length && paths.some(other => other !== path && (other === label || other.endsWith('/' + label)))) {
      label = parents.pop() + '/' + label;
    }
    return [path, label];
  }));
}
