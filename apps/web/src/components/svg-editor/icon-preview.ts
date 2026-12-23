type Size = { width: number; height: number };

export const iconEdges = [16, 20, 24, 32] as const;

// Raster targets are in output pixels, independent of editor zoom and DPR.
// Non-square icons keep their aspect ratio, rounded to whole pixels.
export function rasterSize({ width, height }: Size, edge?: number) {
  const scale = edge ? edge / Math.max(width, height) : 1;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
