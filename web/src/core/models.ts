/**
 * Every model the editor offers, per job. Ids are muapi endpoint names. Prices
 * are muapi's own quotes (its estimate-cost endpoint, 2026-12-08) in dollars.
 * This list is the allowlist: the server refuses any model that isn't in it.
 */
import type { JobKind } from "./jobs.ts";

export interface Tier {
  id: string;
  label: string;
  usd: number;
}

export interface ModelInfo {
  id: string;
  name: string;
  /** One plain line: what it's good for, and what it can't do. */
  blurb: string;
  /** Price at the default setting. */
  usd: number;
  /** Quality settings that change the price; the first marked `defaultTier` is used if none picked. */
  tiers?: readonly Tier[];
  defaultTier?: string;
  /** Output ratios, for the expand jobs. */
  ratios?: readonly string[];
  /** Needs a guide picture: the still preview of this job (Kling requires one). */
  needsPreview?: boolean;
}

/** Seedance 2.5 Video Edit: muapi quotes k × ($0.5525 + $0.1105 per second), k by resolution (2026-12-08). */
export const SEEDANCE_K: Record<string, number> = { "480p": 1, "720p": 2, "1080p": 5 };
export function seedanceUsd(resolution: string, seconds: number): number {
  return Math.round((SEEDANCE_K[resolution] ?? 2) * (0.5525 + 0.1105 * seconds) * 1000) / 1000;
}

const NANO_RATIOS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"] as const;
const NANO2_TIERS: readonly Tier[] = [
  { id: "1k", label: "1K", usd: 0.06 },
  { id: "2k", label: "2K", usd: 0.09 },
  { id: "4k", label: "4K", usd: 0.12 },
];
const NANOPRO_TIERS: readonly Tier[] = [
  { id: "1k", label: "1K", usd: 0.12 },
  { id: "2k", label: "2K", usd: 0.12 },
  { id: "4k", label: "4K", usd: 0.18 },
];
const nano2 = { id: "nano-banana-2-edit", name: "Nano Banana 2", usd: 0.06, tiers: NANO2_TIERS, defaultTier: "1k" };
const nanoPro = { id: "nano-banana-pro-edit", name: "Nano Banana Pro", usd: 0.12, tiers: NANOPRO_TIERS, defaultTier: "1k" };

export const MODELS: Record<JobKind, readonly ModelInfo[]> = {
  "expand-image": [
    {
      id: "ideogram-v3-reframe",
      name: "Ideogram Reframe",
      blurb: "Made for reframing: keeps your photo and fills the new edges.",
      usd: 0.05,
      tiers: [
        { id: "Turbo", label: "Fast", usd: 0.03 },
        { id: "Balanced", label: "Balanced", usd: 0.05 },
        { id: "Quality", label: "Quality", usd: 0.07 },
      ],
      defaultTier: "Balanced",
      ratios: ["9:16", "16:9", "1:1", "4:3", "3:4"],
    },
    { ...nano2, blurb: "Follows written instructions, more ratios. May change parts of your photo.", ratios: NANO_RATIOS },
    { ...nanoPro, blurb: "The premium editor. May change parts of your photo.", ratios: NANO_RATIOS },
    {
      id: "flux-kontext-pro-i2i",
      name: "Flux Kontext Pro",
      blurb: "Cheap instruction editor. May change parts of your photo.",
      usd: 0.03,
      ratios: ["9:16", "16:9", "1:1", "4:3", "3:4", "21:9"],
    },
    {
      id: "seedream-5.0-edit",
      name: "Seedream 5.0",
      blurb: "Cheap instruction editor. May change parts of your photo.",
      usd: 0.033,
      ratios: ["1:1", "4:3", "3:4", "16:9", "9:16", "2:3", "3:2", "21:9"],
    },
  ],
  "angle-image": [
    { id: "face-expression-change", name: "Qwen Multiple Angles", blurb: "Real camera-angle controls. Turns up to 90°, height is coarse.", usd: 0.04 },
    { ...nano2, blurb: "The angle is described in words, so it's close, not exact." },
    { ...nanoPro, blurb: "Premium. The angle is described in words, so it's close, not exact." },
  ],
  "expand-video": [
    {
      id: "luma-flash-reframe",
      name: "Luma Reframe",
      blurb: "Generates new edges. Up to 10 s.",
      usd: 0.25,
      ratios: ["9:16", "16:9", "1:1", "4:3", "3:4", "21:9", "9:21"],
    },
    {
      id: "autocrop",
      name: "Auto Crop",
      blurb: "Follows the subject and CROPS to the ratio. Generates nothing.",
      usd: 0.06,
      ratios: ["9:16", "16:9", "1:1", "4:5", "4:3", "3:4"],
    },
  ],
  "angle-video": [
    {
      id: "gemini-omni-flash-1-2-video-edit",
      name: "Gemini Omni Flash",
      blurb: "Cheap instruction editor. Uses your preview as a guide when you made one.",
      usd: 0.312,
      tiers: [
        { id: "720p", label: "720p", usd: 0.312 },
        { id: "1080p", label: "1080p", usd: 0.438 },
      ],
      defaultTier: "720p",
    },
    {
      id: "seedance-2.5-video-edit",
      name: "Seedance 2.5",
      blurb: "ByteDance's video editor. Follows your preview as a guide when you made one. Priced by length (4–30 s).",
      usd: seedanceUsd("480p", 5),
      tiers: [
        { id: "480p", label: "480p", usd: seedanceUsd("480p", 5) },
        { id: "720p", label: "720p", usd: seedanceUsd("720p", 5) },
        { id: "1080p", label: "1080p", usd: seedanceUsd("1080p", 5) },
      ],
      defaultTier: "480p",
    },
    {
      id: "kling-o1-video-edit-fast",
      name: "Kling O1 Fast",
      blurb: "Keeps the motion and structure. Needs a preview first: it uses it as the guide for the new angle.",
      usd: 0.585,
      needsPreview: true,
    },
    {
      id: "kling-o1-video-edit",
      name: "Kling O1",
      blurb: "Higher quality Kling. Needs a preview first: it uses it as the guide for the new angle.",
      usd: 1.09,
      needsPreview: true,
    },
    { id: "runway-aleph-v2v", name: "Runway Aleph", blurb: "Experimental. Price not confirmed by muapi.", usd: 0.2 },
    { id: "happywan-video-edit", name: "HappyWan Edit", blurb: "Experimental. Keeps the clip's length, 720p.", usd: 0.5 },
    { id: "wan2.7-video-edit", name: "Wan 2.7 Edit", blurb: "Experimental. Up to 10 s, 720p, priced by length.", usd: 0.65 },
  ],
};

/** The chosen model for a job, the default if none was picked, or null if it isn't offered. */
export function findModel(kind: JobKind, id: string | undefined): ModelInfo | null {
  const list = MODELS[kind];
  return (id ? list.find((m) => m.id === id) : list[0]) ?? null;
}

/** The chosen quality setting, falling back to the model's default. */
export function findTier(model: ModelInfo, id: string | undefined): Tier | null {
  if (!model.tiers) return null;
  return model.tiers.find((t) => t.id === id) ?? model.tiers.find((t) => t.id === model.defaultTier) ?? model.tiers[0] ?? null;
}

export function modelName(id: string): string {
  for (const list of Object.values(MODELS)) {
    const m = list.find((x) => x.id === id);
    if (m) return m.name;
  }
  return id;
}
