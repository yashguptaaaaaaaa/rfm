/**
 * Camera pose for the Angle job. Pure maths, no DOM.
 *
 * The subject sits at the origin. The original shot was taken from straight in
 * front (azimuth 0, elevation 0). Angles are in degrees:
 * - azimuth: orbit left/right around the subject. Positive moves the camera to
 *   the right, as seen from where the original camera stood.
 * - elevation: height above the ground plane through the subject. 90 looks
 *   straight down, -90 straight up.
 * - roll: tilt of the camera around its own lens axis (dutch angle).
 * - distance: 1 is the original distance; 0.5 is twice as close.
 */

export interface Pose {
  azimuth: number;
  elevation: number;
  roll: number;
  distance: number;
}

export const ORIGINAL: Readonly<Pose> = { azimuth: 0, elevation: 0, roll: 0, distance: 1 };

export const LIMITS = {
  azimuth: [-180, 180],
  elevation: [-90, 90],
  roll: [-45, 45],
  distance: [0.5, 2],
} as const;

export interface Preset {
  id: string;
  label: string;
  pose: Pose;
}

export const PRESETS: readonly Preset[] = [
  { id: "eye", label: "Eye level", pose: { ...ORIGINAL } },
  { id: "high", label: "High angle", pose: { azimuth: 0, elevation: 30, roll: 0, distance: 1 } },
  { id: "low", label: "Low angle", pose: { azimuth: 0, elevation: -20, roll: 0, distance: 1 } },
  { id: "top", label: "Top down", pose: { azimuth: 0, elevation: 90, roll: 0, distance: 1 } },
  { id: "worm", label: "Worm's eye", pose: { azimuth: 0, elevation: -60, roll: 0, distance: 1 } },
  { id: "left", label: "Left side", pose: { azimuth: -90, elevation: 0, roll: 0, distance: 1 } },
  { id: "right", label: "Right side", pose: { azimuth: 90, elevation: 0, roll: 0, distance: 1 } },
  { id: "q-left", label: "¾ left", pose: { azimuth: -45, elevation: 15, roll: 0, distance: 1 } },
  { id: "q-right", label: "¾ right", pose: { azimuth: 45, elevation: 15, roll: 0, distance: 1 } },
  { id: "dutch", label: "Dutch tilt", pose: { azimuth: 0, elevation: 0, roll: 15, distance: 1 } },
];

const RAD = Math.PI / 180;

/** Wrap to (-180, 180]. */
export function wrapAzimuth(a: number): number {
  const w = ((((a + 180) % 360) + 360) % 360) - 180;
  return w === -180 ? 180 : w;
}

function clamp(v: number, [lo, hi]: readonly [number, number]): number {
  return Math.min(hi, Math.max(lo, v));
}

export function clampPose(p: Pose): Pose {
  return {
    azimuth: wrapAzimuth(p.azimuth),
    elevation: clamp(p.elevation, LIMITS.elevation),
    roll: clamp(p.roll, LIMITS.roll),
    distance: clamp(p.distance, LIMITS.distance),
  };
}

export function samePose(a: Pose, b: Pose): boolean {
  return (
    Math.abs(wrapAzimuth(a.azimuth - b.azimuth)) < 0.5 &&
    Math.abs(a.elevation - b.elevation) < 0.5 &&
    Math.abs(a.roll - b.roll) < 0.5 &&
    Math.abs(a.distance - b.distance) < 0.01
  );
}

/** Degrees between the original line of sight and the new one. */
export function moveAngle(p: Pose): number {
  const c = Math.cos(p.elevation * RAD) * Math.cos(p.azimuth * RAD);
  return Math.acos(Math.min(1, Math.max(-1, c))) / RAD;
}

export type MoveSize = "none" | "small" | "medium" | "large";

/**
 * How much of the new view the model has to invent. Orbiting dominates;
 * changing distance counts as some; roll alone is cheap.
 */
export function moveScore(p: Pose): number {
  return moveAngle(p) + Math.abs(Math.log2(p.distance)) * 20 + Math.abs(p.roll) * 0.3;
}

export function moveSize(p: Pose): MoveSize {
  if (samePose(p, ORIGINAL)) return "none";
  const s = moveScore(p);
  if (s <= 20) return "small";
  if (s <= 50) return "medium";
  return "large";
}

function fmt(n: number): string {
  return String(Math.round(Math.abs(n)));
}

/** Plain-words summary, e.g. "32° right · 47° above". */
export function describePose(p: Pose): string {
  const parts: string[] = [];
  if (p.elevation >= 89.5) parts.push("straight down");
  else if (p.elevation <= -89.5) parts.push("straight up");
  else {
    const az = wrapAzimuth(p.azimuth);
    parts.push(Math.round(az) === 0 ? "front" : Math.round(Math.abs(az)) === 180 ? "behind" : `${fmt(az)}° ${az > 0 ? "right" : "left"}`);
    parts.push(Math.round(p.elevation) === 0 ? "eye level" : `${fmt(p.elevation)}° ${p.elevation > 0 ? "above" : "below"}`);
  }
  if (Math.round(p.roll) !== 0) parts.push(`tilt ${Math.round(p.roll)}°`);
  if (Math.abs(p.distance - 1) >= 0.01) parts.push(`${p.distance.toFixed(2)}× distance`);
  return parts.join(" · ");
}

export type Vec3 = [number, number, number];

/** Camera position on a sphere of the given radius (Y up, original at +Z). */
export function cameraPosition(p: Pose, radius: number): Vec3 {
  const az = p.azimuth * RAD;
  const el = p.elevation * RAD;
  return [radius * Math.sin(az) * Math.cos(el), radius * Math.sin(el), radius * Math.cos(az) * Math.cos(el)];
}
