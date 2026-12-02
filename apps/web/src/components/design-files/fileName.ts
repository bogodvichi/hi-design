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
