/**
 * Turn a job spec (what the user set in the editor) into one muapi request:
 * model, input, a list price, an upper-bound reservation, and plain-words notes
 * about anything the model can't do exactly. Pure: no network, no DOM.
 *
 * The browser uses this to show the price; the server runs the SAME function to
 * decide what is actually sent and charged, so a tampered browser can't pick a
 * different model or price.
 *
 * The models on offer, with their prices, are listed in models.ts.
 * Ranges marked UNVERIFIED are guesses until the first real runs.
 */
import type { Pose } from "./camera.ts";
import { findModel, findTier, MODELS, seedanceUsd, type ModelInfo } from "./models.ts";

export type JobKind = "expand-image" | "angle-image" | "expand-video" | "angle-video";
export type MediaField = "image_url" | "images_list" | "video_url";

/** What the editor sends. Only plain values, so it can travel to the server. */
export interface JobSpec {
  kind: JobKind;
  width: number;
  height: number;
  /** Seconds, videos only. */
  duration?: number;
  ratioId?: string;
  /** False when the user placed the original off-centre (the models only centre). */
  centred?: boolean;
  /** Where the original sits on the new canvas, 0 / 0.5 / 1 per axis. Photos only; centre if missing. */
  anchor?: { x: number; y: number };
  prompt?: string;
  pose?: Pose;
  /** A model id from MODELS[kind]; the first one if missing. */
  model?: string;
  /** A quality setting of that model, where it has any. */
  tier?: string;
  /** Video jobs: the hosted still preview (https), sent as a guide picture to models that take one. */
  guideUrl?: string;
}

/** A guide picture must be a plain https URL (it was returned by muapi for the preview). */
export function okGuideUrl(u: unknown): u is string {
  return typeof u === "string" && u.length <= 1000 && /^https:\/\/[^\s"'<>]+$/.test(u);
}

export interface JobPlan {
  kind: JobKind;
  model: string;
  modelName: string;
  /** Model input without the media URL; `mediaField` is added after upload. */
  input: Record<string, unknown>;
  mediaField: MediaField;
  /** List price in dollars, shown to the user. */
  estimate: number;
  /** Worst-case cost held against the caps until muapi reports the real cost. */
  reserve: number;
  notes: string[];
  /** Short tag for the output file name, e.g. "9x16" or "32r-47u". */
  tag: string;
  /**
   * The browser places the photo on a canvas of the target ratio before upload (grey around it),
   * so an instruction model fills only the empty side. Used for off-centre extends.
   */
  pad?: { ratioId: string; anchor: { x: number; y: number } };
}

export type PlanResult = { plan: JobPlan } | { error: string };

export const ALEPH_RATIOS = ["9:16", "16:9", "1:1", "4:3", "3:4", "21:9"] as const;
export const LUMA_DURATIONS = [5, 8, 10] as const;
/** The multi-angle model turns at most this far each way (UNVERIFIED). */
export const MAX_ORBIT = 90;
/** Aleph's listed price may turn out to be per second; reserve as if it were. */
export const ALEPH_RESERVE_SECONDS = 5;
/**
 * Sign of the multi-angle model's rotate_right_left versus our azimuth. Our
 * positive azimuth = camera moves right. fal's copy of this LoRA documented
 * "positive values rotate left", so we flip. UNVERIFIED on muapi: one constant to flip.
 */
export const ORBIT_SIGN = -1;

export function formatUsd(n: number): string {
  if (n > 0 && n < 0.01) return "< $0.01";
  return `$${Math.max(0, n).toFixed(2)}`;
}

const cents = (n: number): number => Math.round(n * 1000) / 1000;

function ratioError(m: ModelInfo, what: string): PlanResult {
  const r = m.ratios ?? [];
  return { error: `${what} with ${m.name} supports ${r.slice(0, -1).join(", ")} and ${r[r.length - 1]}. Pick one of those, or another model.` };
}

function nearestRatio(w: number, h: number, options: readonly string[]): string {
  const r = w / h;
  let best = options[0] ?? "1:1";
  let bestDiff = Infinity;
  for (const o of options) {
    const [a, b] = o.split(":").map(Number);
    const d = Math.abs(Math.log((a ?? 1) / (b ?? 1) / r));
    if (d < bestDiff) {
      bestDiff = d;
      best = o;
    }
  }
  return best;
}

function sameRatio(id: string, w: number, h: number): boolean {
  const [a, b] = id.split(":").map(Number);
  if (!a || !b) return false;
  return Math.abs(a / b / (w / h) - 1) < 0.01;
}

function cleanPrompt(p: string | undefined): string {
  return (p ?? "").replace(/\s+/g, " ").trim().slice(0, 400);
}

function ratioTag(id: string): string {
  return id.replace(/[:.]/g, "x");
}

function poseTag(pose: Pose): string {
  const az = Math.round(pose.azimuth);
  const el = Math.round(pose.elevation);
  return `${Math.abs(az)}${az >= 0 ? "r" : "l"}-${Math.abs(el)}${el >= 0 ? "u" : "d"}`;
}

function isStill(pose: Pose | undefined): boolean {
  if (!pose) return true;
  return (
    Math.round(pose.azimuth) === 0 &&
    Math.round(pose.elevation) === 0 &&
    Math.round(pose.roll) === 0 &&
    Math.abs(pose.distance - 1) < 0.01
  );
}

/* ---------------- photo expand ---------------- */

/** 0..1, with anything very close to the middle counted as centred. */
const clamp01 = (v: number): number => {
  const c = Math.min(1, Math.max(0, v));
  return Math.abs(c - 0.5) < 0.01 ? 0.5 : c;
};

/** Words for where the empty area is, given where the photo sits on the axis that grows. */
function padSides(a: { x: number; y: number }, wider: boolean): string {
  const pos = wider ? a.x : a.y;
  const [before, after] = wider ? ["to the left of the photo", "to the right of the photo"] : ["above the photo", "below the photo"];
  const parts: string[] = [];
  if (pos > 0.01) parts.push(before!);
  if (pos < 0.99) parts.push(after!);
  return parts.join(" and ");
}

function planExpandImage(s: JobSpec, m: ModelInfo): PlanResult {
  const id = s.ratioId ?? "";
  if (!m.ratios?.includes(id)) return ratioError(m, "Photo expand");
  if (sameRatio(id, s.width, s.height)) return { error: "Nothing to generate at this ratio." };
  const notes: string[] = [];
  const prompt = cleanPrompt(s.prompt);
  const tier = findTier(m, s.tier);
  const usd = tier?.usd ?? m.usd;
  let input: Record<string, unknown>;
  let mediaField: MediaField = "images_list";
  const at = s.anchor ? { x: clamp01(s.anchor.x), y: clamp01(s.anchor.y) } : null;
  const anchor = at && (at.x !== 0.5 || at.y !== 0.5) ? at : null;
  if (anchor && m.id === "ideogram-v3-reframe") {
    return { error: "Ideogram Reframe only grows the photo from the centre. Pick another model to choose where the new area goes." };
  }
  if (anchor) {
    const [rw, rh] = id.split(":").map(Number);
    const where = padSides(anchor, (rw ?? 1) / (rh ?? 1) > s.width / s.height);
    const ask =
      `This picture is a photo placed on a larger ${id} canvas; the flat grey area ${where} is empty. ` +
      "Fill only the grey area by naturally continuing the photo: same scene, perspective, lighting, colours and style, with no seams or borders. " +
      "Keep the photo itself exactly as it is." +
      (prompt ? ` In the new area: ${prompt}` : "");
    input = { prompt: ask, aspect_ratio: id };
    if (tier) input.resolution = tier.id;
    if (m.id === "flux-kontext-pro-i2i") input.num_images = 1;
    if (m.id === "seedream-5.0-edit") input.quality = "basic";
    notes.push("This model redraws the picture from an instruction, so details of the original may change.");
    return {
      plan: { kind: "expand-image", model: m.id, modelName: m.name, input, mediaField, estimate: usd, reserve: usd, notes, tag: ratioTag(id), pad: { ratioId: id, anchor } },
    };
  }
  if (m.id === "ideogram-v3-reframe") {
    mediaField = "image_url";
    input = { aspect_ratio: id, render_speed: tier?.id ?? "Balanced", style: "Auto", num_images: 1 };
    if (s.centred === false) notes.push("The original is always kept in the centre; this model can't place it elsewhere.");
    if (prompt) notes.push("This model doesn't take a prompt; it continues what's in the photo.");
  } else {
    const ask =
      `Extend this image to a ${id} frame by generating new surroundings beyond its edges. ` +
      "Keep the original picture unchanged in the centre: same subjects, faces, text, colours and lighting. Do not crop, stretch or restyle anything." +
      (prompt ? ` In the new areas: ${prompt}` : "");
    input = { prompt: ask, aspect_ratio: id };
    if (tier) input.resolution = tier.id;
    if (m.id === "flux-kontext-pro-i2i") input.num_images = 1;
    if (m.id === "seedream-5.0-edit") input.quality = "basic";
    notes.push("This model redraws the picture from an instruction, so details of the original may change.");
  }
  return {
    plan: { kind: "expand-image", model: m.id, modelName: m.name, input, mediaField, estimate: usd, reserve: usd, notes, tag: ratioTag(id) },
  };
}

/* ---------------- photo angle ---------------- */

/** Height above the subject to the model's three-step scale: -1 low, 0 eye level, 1 high. UNVERIFIED. */
export function verticalStep(elevation: number): number {
  if (elevation >= 30) return 1;
  if (elevation <= -20) return -1;
  return 0;
}

/** Closer than the original: 0 (as shot) .. 10 (close-up) at half the distance. */
export function moveForward(distance: number): number {
  if (distance >= 1) return 0;
  return Math.round(Math.min(10, ((1 - distance) / 0.5) * 10));
}

function planAngleImage(s: JobSpec, m: ModelInfo): PlanResult {
  const pose = s.pose;
  if (!pose || isStill(pose)) return { error: "Move the camera to choose a new angle." };
  if (m.id !== "face-expression-change") {
    const tier = findTier(m, s.tier);
    const usd = tier?.usd ?? m.usd;
    const aspect = nearestRatio(s.width, s.height, ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"]);
    const ask = angleInstruction(pose);
    const notes = ["The angle is described to the model in words, so the result is close to your setting, not exact."];
    if (!sameRatio(aspect, s.width, s.height)) notes.push(`The result comes back at ${aspect}, the closest shape this model makes.`);
    return {
      plan: {
        kind: "angle-image",
        model: m.id,
        modelName: m.name,
        input: { prompt: ask, aspect_ratio: aspect, ...(tier ? { resolution: tier.id } : {}) },
        mediaField: "images_list",
        estimate: usd,
        reserve: usd,
        notes,
        tag: poseTag(pose),
      },
    };
  }
  if (!qwenReaches(pose)) {
    return { error: "Qwen Multiple Angles can't reach this view (it turns up to 90° with only a mild high or low, no tilt). Pick Nano Banana for top-down, behind and steep angles." };
  }
  const notes: string[] = [];
  let az = Math.round(pose.azimuth);
  if (Math.abs(az) > MAX_ORBIT) {
    notes.push(`This model turns up to ${MAX_ORBIT}° each way; sent as ${MAX_ORBIT}° ${az > 0 ? "right" : "left"}.`);
    az = Math.sign(az) * MAX_ORBIT;
  }
  const vertical = verticalStep(pose.elevation);
  if (Math.round(pose.elevation) !== 0) {
    notes.push(
      `Height is coarse in this model: ${vertical === 1 ? "high angle" : vertical === -1 ? "low angle" : "eye level"} is the closest it gets to ${Math.abs(Math.round(pose.elevation))}° ${pose.elevation > 0 ? "above" : "below"}.`,
    );
  }
  const wide = pose.distance > 1.25;
  if (pose.distance > 1.01) notes.push("Moving further away isn't supported; a wider lens is used instead.");
  if (Math.round(pose.roll) !== 0) notes.push("Tilt isn't supported by this model and is ignored.");
  const aspect = nearestRatio(s.width, s.height, ["1:1", "16:9", "9:16", "4:3", "3:4"]);
  if (!sameRatio(aspect, s.width, s.height)) notes.push(`The result comes back at ${aspect}, the closest shape this model makes.`);
  return {
    plan: {
      kind: "angle-image",
      model: m.id,
      modelName: m.name,
      input: {
        aspect_ratio: aspect,
        rotate_right_left: ORBIT_SIGN * az,
        move_forward: moveForward(pose.distance),
        vertical_angle: vertical,
        wide_angle_lens: wide,
        output_format: "jpeg",
      },
      mediaField: "images_list",
      estimate: m.usd,
      reserve: m.usd,
      notes,
      tag: poseTag(pose),
    },
  };
}

/* ---------------- video expand ---------------- */

/** Smallest model duration that covers the clip, capped at 10 s. */
export function lumaDuration(seconds: number): (typeof LUMA_DURATIONS)[number] {
  for (const d of LUMA_DURATIONS) if (seconds <= d + 0.25) return d;
  return 10;
}

function planExpandVideo(s: JobSpec, m: ModelInfo): PlanResult {
  const id = s.ratioId ?? "";
  if (!m.ratios?.includes(id)) return ratioError(m, "Video reframe");
  if (sameRatio(id, s.width, s.height)) return { error: "Nothing to change at this ratio." };
  if (!s.duration || !Number.isFinite(s.duration)) return { error: "Couldn't read this clip's length." };
  const notes: string[] = [];
  const base = { kind: "expand-video" as const, model: m.id, modelName: m.name, mediaField: "video_url" as const, tag: ratioTag(id) };
  if (m.id === "autocrop") {
    const end = Math.round(s.duration * 100) / 100;
    // Quoted at $0.06 for 10 s.
    const usd = cents(Math.max(m.usd, (m.usd * end) / 10));
    notes.push("This crops the video and follows the subject. Nothing new is generated.");
    return { plan: { ...base, input: { aspect_ratio: id, start_time: 0, end_time: end }, estimate: usd, reserve: usd, notes } };
  }
  const duration = lumaDuration(s.duration);
  if (s.duration > 10.25) notes.push(`Only the first 10 s are reframed; this clip is ${Math.round(s.duration)} s.`);
  if (s.centred === false) notes.push("Video is always expanded around the centre.");
  const prompt = cleanPrompt(s.prompt);
  return {
    plan: {
      ...base,
      input: { aspect_ratio: id, duration, ...(prompt ? { prompt } : {}) },
      estimate: m.usd,
      // The quoted price is for a default generation; longer ones may cost more.
      reserve: cents(m.usd * (duration / 5)),
      notes,
    },
  };
}

/* ---------------- video angle ---------------- */

/** Put a camera pose into words a video model can follow. */
export function describeCamera(pose: Pose): string {
  const parts: string[] = [];
  const az = Math.round(pose.azimuth);
  const el = Math.round(pose.elevation);
  if (el >= 70) {
    parts.push(
      "from directly overhead, looking straight down at the subject (top-down shot): the camera is high above, pointing at the ground, " +
        "so we see the top of the subject's head and shoulders and the tops of objects, with the ground filling the frame and no horizon or sky",
    );
  } else if (el <= -70) {
    parts.push("from directly below, looking straight up at the subject (worm's-eye shot): the sky or ceiling fills the background");
  } else {
    if (Math.abs(az) >= 150) parts.push("from directly behind the subject, so we see their back");
    else if (az !== 0) {
      parts.push(
        `with the camera orbited ${Math.abs(az)} degrees to the ${az > 0 ? "right" : "left"} of the original position, still aimed at the subject` +
          (Math.abs(az) >= 60 ? ", so the subject is seen side-on (in profile)" : ", so we see more of the subject's other side"),
      );
    }
    if (el > 0) {
      parts.push(
        `raised to ${el} degrees above eye level, looking down at the subject (high angle)` +
          (el >= 40 ? ": the ground fills most of the background and the horizon sits near the top edge or out of frame" : ""),
      );
    } else if (el < 0) {
      parts.push(`lowered to ${-el} degrees below eye level, looking up at the subject (low angle)` + (el <= -35 ? ": more sky or ceiling behind the subject" : ""));
    }
  }
  if (pose.distance < 0.95) parts.push("closer to the subject");
  else if (pose.distance > 1.05) parts.push("further from the subject, showing more of the surroundings");
  const roll = Math.round(pose.roll);
  if (roll !== 0) parts.push(`with the camera tilted ${Math.abs(roll)} degrees ${roll > 0 ? "clockwise" : "counter-clockwise"} (dutch angle)`);
  return parts.join(", ");
}

/** What Qwen Multiple Angles can reach: a turn up to 90°, a mild high or low, no tilt. */
export function qwenReaches(pose: Pose): boolean {
  return Math.abs(pose.azimuth) <= MAX_ORBIT && Math.abs(pose.elevation) < 40 && Math.round(pose.roll) === 0;
}

/** The instruction for prompt-driven angle models (photos and video frames). */
export function angleInstruction(pose: Pose): string {
  return (
    `Re-photograph this exact moment from a new camera position: ${describeCamera(pose)}. ` +
    "Keep the same subject, identity, clothing, vehicle and objects, the same place, lighting and time of day. " +
    "Show the parts of the scene that become visible from the new viewpoint, consistent with the original. " +
    "The camera really has moved: do not return the original framing."
  );
}

function planAngleVideo(s: JobSpec, m: ModelInfo): PlanResult {
  const pose = s.pose;
  if (!pose || isStill(pose)) return { error: "Move the camera to choose a new angle." };
  if (!s.duration || !Number.isFinite(s.duration)) return { error: "Couldn't read this clip's length." };
  const camera = describeCamera(pose);
  const prompt =
    `Re-film this exact scene from a new camera angle: ${camera}. ` +
    "Keep everything else identical: the same people and objects, the same actions and timing, the same lighting, colours and style. Hold the new angle steady for the whole clip.";
  const notes = [
    "The angle is described to the model in words, so the result is close to your setting, not exact.",
    "Experimental: big moves like straight top-down may not hold.",
  ];
  let input: Record<string, unknown>;
  let estimate = m.usd;
  let reserve = m.usd;
  const guide = okGuideUrl(s.guideUrl) ? s.guideUrl : null;
  const guided = guide ? " Match the camera angle shown in the reference image." : "";
  if (m.needsPreview && !guide) return { error: `${m.name} needs a preview first: press Preview, then make the video.` };
  if (m.id === "seedance-2.5-video-edit") {
    const tier = findTier(m, s.tier);
    const res = tier?.id ?? "480p";
    const seconds = Math.min(30, Math.max(4, Math.ceil(s.duration - 0.25)));
    input = { prompt: prompt + guided, resolution: res, duration: seconds, aspect_ratio: "adaptive", generate_audio: false, ...(guide ? { images_list: [guide] } : {}) };
    estimate = reserve = seedanceUsd(res, seconds);
    if (s.duration > 30.25) notes.push(`Only the first 30 s are used; this clip is ${Math.round(s.duration)} s.`);
  } else if (m.id.startsWith("kling-o1")) {
    input = { prompt: prompt + guided, images_list: [guide], aspect_ratio: nearestRatio(s.width, s.height, ["16:9", "9:16", "1:1"]), keep_original_sound: true };
    // Quoted flat; hold more for long clips in case the price follows the length.
    reserve = cents(m.usd * Math.max(1, Math.ceil(s.duration / 5)));
    if (!sameRatio(String(input.aspect_ratio), s.width, s.height)) notes.push(`The result comes back at ${String(input.aspect_ratio)}, the closest shape this model makes.`);
  } else if (m.id === "gemini-omni-flash-1-2-video-edit") {
    const tier = findTier(m, s.tier);
    input = { prompt: prompt + guided, resolution: tier?.id ?? "720p", aspect_ratio: "auto", ...(guide ? { images_list: [guide] } : {}) };
    estimate = tier?.usd ?? m.usd;
    reserve = cents(estimate * Math.max(1, Math.ceil(s.duration / 5)));
  } else if (m.id === "wan2.7-video-edit") {
    const seconds = Math.min(10, Math.max(2, Math.ceil(s.duration - 0.25)));
    input = { prompt, resolution: "720p", duration: seconds };
    // Quoted at $0.65 for 5 s of 720p.
    estimate = reserve = cents((m.usd / 5) * seconds);
    if (s.duration > 10.25) notes.push(`Only the first 10 s are used; this clip is ${Math.round(s.duration)} s.`);
  } else if (m.id === "happywan-video-edit") {
    input = { prompt, resolution: "720p" };
    // Output keeps the source length; hold more for long clips in case price follows.
    reserve = cents(m.usd * Math.max(1, Math.ceil(s.duration / 5)));
  } else {
    input = { prompt, aspect_ratio: nearestRatio(s.width, s.height, ALEPH_RATIOS) };
    reserve = cents(m.usd * ALEPH_RESERVE_SECONDS);
    if (s.duration > 5.25) notes.push(`Runway may only process the first 5 s of this ${Math.round(s.duration)} s clip.`);
  }
  return {
    plan: { kind: "angle-video", model: m.id, modelName: m.name, input, mediaField: "video_url", estimate, reserve, notes, tag: poseTag(pose) },
  };
}

export function planJob(s: JobSpec): PlanResult {
  if (!(s.width > 0 && s.height > 0)) return { error: "Couldn't read the media size." };
  const model = MODELS[s.kind] ? findModel(s.kind, s.model) : null;
  if (!model) return { error: MODELS[s.kind] ? "That model isn't available for this job." : "Unknown job." };
  switch (s.kind) {
    case "expand-image":
      return planExpandImage(s, model);
    case "angle-image":
      return planAngleImage(s, model);
    case "expand-video":
      return planExpandVideo(s, model);
    case "angle-video":
      return planAngleVideo(s, model);
  }
}

/** Attach the uploaded media URL in the shape the model expects. */
export function withMedia(plan: JobPlan, url: string): Record<string, unknown> {
  return { ...plan.input, [plan.mediaField]: plan.mediaField === "images_list" ? [url] : url };
}
