export const SVG_PATH_API = '/api/svg/path-operations';
export const SVG_MASK_API = '/api/svg/masks';

export type SvgMaskKind = 'clip' | 'alpha' | 'luminance';
export type SvgMaskAction = 'create' | 'release' | 'enable' | 'disable' | 'isolate' | 'type' | 'link' | 'unlink';
export interface SvgMaskRequest {
  source: string;
  /** Zero-based paint-order layer indices, excluding definitions. */
  indices: number[];
  action: SvgMaskAction;
  kind?: SvgMaskKind;
  /** Effective local reference for a CSS-styled layer, resolved by the rendering client. */
  resolved?: { id: string; kind: SvgMaskKind };
  name?: string;
}
export type SvgMaskResponse = { source: string; indices: number[] } | { error: 'invalid' | 'selection' | 'protected' };

export type SvgBooleanOperation = 'unite' | 'subtract' | 'intersect' | 'exclude';
export type SvgPathOperation = SvgBooleanOperation | 'convert' | 'compound' | 'split' | 'divide' | 'outline' | 'offset' | 'simplify';

export type SvgPathOperand = (
  | { type: 'rect'; x: number; y: number; width: number; height: number; rx?: number; ry?: number }
  | { type: 'ellipse'; cx: number; cy: number; rx: number; ry: number }
  | { type: 'circle'; cx: number; cy: number; r: number }
  | { type: 'polygon' | 'polyline'; points: [number, number][] }
  | { type: 'line'; x1: number; y1: number; x2: number; y2: number }
  | { type: 'path'; d: string }
) & {
  /** Local coordinates to the result coordinate system, for Boolean operations only. */
  matrix?: [number, number, number, number, number, number];
  fillRule?: 'evenodd' | 'nonzero';
};

export interface SvgPathRequest {
  operation: SvgPathOperation;
  distance?: number;
  tolerance?: number;
  stroke?: {
    width: number; cap?: 'butt' | 'round' | 'square'; join?: 'miter' | 'round' | 'bevel';
    miterLimit?: number; dash?: number[]; dashOffset?: number;
  };
  /** Back to front. Conversion preserves each operand's local coordinates. */
  shapes: SvgPathOperand[];
}

export type SvgPathResponse =
  | { paths: string[]; sources?: number[] }
  | { error: 'invalid' | 'open' | 'empty' | 'complex' | 'failed' };
