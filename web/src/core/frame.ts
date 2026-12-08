/**
 * Expand geometry: how big the output canvas is and where the original sits in
 * it. Pure maths, no DOM - shared later with the editor plugins.
 *
 * The original is never cropped or scaled. One dimension stays the same and
 * the other grows until the canvas reaches the target ratio.
 */

export interface Ratio {
  id: string;
  label: string;
  name: string;
  w: number;
  h: number;
}

export const RATIOS: readonly Ratio[] = [
  { id: "9:16", label: "9:16", name: "Story", w: 9, h: 16 },
  { id: "4:5", label: "4:5", name: "Portrait", w: 4, h: 5 },
  { id: "1:1", label: "1:1", name: "Square", w: 1, h: 1 },
  { id: "4:3", label: "4:3", name: "Classic", w: 4, h: 3 },
  { id: "16:9", label: "16:9", name: "Wide", w: 16, h: 9 },
  { id: "21:9", label: "21:9", name: "Ultrawide", w: 21, h: 9 },
  { id: "2.39:1", label: "2.39:1", name: "Scope", w: 2.39, h: 1 },
];

/** Allowed custom range. Outpainting more than 4x in one direction falls apart. */
export const MIN_RATIO = 1 / 4;
export const MAX_RATIO = 4;

/** Where the original sits along an axis: 0 = start, 0.5 = centre, 1 = end, or anywhere between. */
export type AnchorPos = number;
export interface Anchor {
  x: AnchorPos;
  y: AnchorPos;
}
export const CENTER: Anchor = { x: 0.5, y: 0.5 };

export interface Expand {
  /** Output canvas size in source pixels. */
  outW: number;
  outH: number;
  /** Where the original's top-left corner sits on the canvas. */
  offsetX: number;
  offsetY: number;
  /** Generated area as a fraction of the original area (0.5 = 50% more pixels). */
  added: number;
  /** True when the source already has the target ratio: nothing to generate. */
  noop: boolean;
}

/** Ratios within this relative distance count as the same. */
const SAME_RATIO = 0.005;

function ceilEven(n: number): number {
  return Math.ceil(n / 2) * 2;
}

export function computeExpand(
  srcW: number,
  srcH: number,
  ratio: number,
  anchor: Anchor = CENTER,
  opts: { even?: boolean } = {},
): Expand {
  if (!(srcW > 0 && srcH > 0 && ratio > 0)) throw new RangeError("computeExpand: sizes and ratio must be positive");
  const src = srcW / srcH;
  if (Math.abs(ratio - src) / src < SAME_RATIO) {
    return { outW: srcW, outH: srcH, offsetX: 0, offsetY: 0, added: 0, noop: true };
  }

  let outW = srcW;
  let outH = srcH;
  if (ratio > src) outW = Math.max(srcW, Math.round(srcH * ratio));
  else outH = Math.max(srcH, Math.round(srcW / ratio));

  // Video encoders want even dimensions; growing by a pixel never crops.
  if (opts.even) {
    outW = ceilEven(outW);
    outH = ceilEven(outH);
  }

  return {
    outW,
    outH,
    offsetX: Math.round((outW - srcW) * anchor.x),
    offsetY: Math.round((outH - srcH) * anchor.y),
    added: (outW * outH - srcW * srcH) / (srcW * srcH),
    noop: false,
  };
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

/** Human label for a pixel size: "16:9", "≈ 16:9", or "1.85:1". */
export function describeRatio(w: number, h: number): string {
  const g = gcd(Math.round(w), Math.round(h));
  const rw = Math.round(w) / g;
  const rh = Math.round(h) / g;
  if (rw <= 32 && rh <= 32) return `${rw}:${rh}`;
  const r = w / h;
  const near = RATIOS.find((x) => Math.abs(x.w / x.h - r) / r < 0.01);
  if (near) return `≈ ${near.label}`;
  return r >= 1 ? `${r.toFixed(2)}:1` : `1:${(1 / r).toFixed(2)}`;
}

/** Validate a custom W:H entry. Returns the ratio, or an error message. */
export function parseCustom(w: number, h: number): { ratio: number } | { error: string } {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return { error: "Enter two numbers above zero." };
  const ratio = w / h;
  if (ratio < MIN_RATIO || ratio > MAX_RATIO) return { error: "Keep it between 1:4 and 4:1." };
  return { ratio };
}
