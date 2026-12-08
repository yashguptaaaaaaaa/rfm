/**
 * A lifelike human body as one continuous skin, for the point-cloud figure.
 *
 * The body is a signed distance field: ~40 anatomical pieces per pose (skull,
 * jaw, nose, hair, deltoids, chest, ribcage, belly, glutes, thighs, calves,
 * hands with fingers, feet), blended with a smooth union so muscles flow into
 * each other instead of reading as separate tubes. Points are scattered on each
 * piece, dropped if buried inside the body, then pulled onto the blended skin.
 *
 * Units: 1 tall, feet at y = 0, facing +z, x to the figure's left.
 */

export type V3 = [number, number, number];

export interface Prim {
  /** Signed distance from p to this piece (negative inside). */
  d(x: number, y: number, z: number): number;
  /** Random point on (or near) the piece's own surface. */
  sample(r: () => number): V3;
  /** Rough surface area, for point counts. */
  area: number;
  /** Blend radius with the rest of the body. */
  k: number;
  /** Bounding sphere, for culling. */
  c: V3;
  rad: number;
  /** Surface detail, e.g. curly hair. */
  bump?: (x: number, y: number, z: number) => number;
  /** Carves into the body (a groove) instead of adding to it. */
  cut?: boolean;
}

/** Mark a piece as a groove cut into the skin. */
function cut(p: Prim): Prim {
  p.cut = true;
  return p;
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
const norm = (a: V3): V3 => mul(a, 1 / (len(a) || 1));
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Polynomial smooth minimum: blends two distances over a band of width k. */
function smin(a: number, b: number, k: number): number {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/** A tapered limb segment from a (radius ra) to b (radius rb). */
function limb(a: V3, b: V3, ra: number, rb: number, k = 0.02): Prim {
  const ba = sub(b, a);
  const L2 = dot(ba, ba) || 1e-9;
  const L = Math.sqrt(L2);
  const dir = mul(ba, 1 / L);
  const helper: V3 = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = norm(cross(dir, helper));
  const v = cross(dir, u);
  return {
    d(x, y, z) {
      const pa: V3 = [x - a[0], y - a[1], z - a[2]];
      const h = Math.min(1, Math.max(0, dot(pa, ba) / L2));
      return len(sub(pa, mul(ba, h))) - (ra + (rb - ra) * h);
    },
    sample(r) {
      // Sides plus the two rounded ends (they mostly blend away).
      const t = r() * 1.2 - 0.1;
      const ang = r() * Math.PI * 2;
      if (t < 0 || t > 1) {
        const c = t < 0 ? a : b;
        const rr = t < 0 ? ra : rb;
        const zz = r() * 2 - 1;
        const kk = Math.sqrt(1 - zz * zz);
        return [c[0] + Math.cos(ang) * kk * rr, c[1] + zz * rr, c[2] + Math.sin(ang) * kk * rr];
      }
      const rad = ra + (rb - ra) * t;
      const c = add(a, mul(ba, t));
      return add(c, add(mul(u, Math.cos(ang) * rad), mul(v, Math.sin(ang) * rad)));
    },
    area: Math.PI * (ra + rb) * L * 1.2,
    k,
    c: add(a, mul(ba, 0.5)),
    rad: L / 2 + Math.max(ra, rb),
  };
}

/**
 * An ellipsoid with radii (rx, ry, rz) along a local frame. `fwd` is the local
 * z axis and `up` the local y, both in world space (default: world axes).
 */
function blob(c: V3, rx: number, ry: number, rz: number, k = 0.02, up: V3 = [0, 1, 0], fwd: V3 = [0, 0, 1]): Prim {
  const w = norm(fwd);
  const u0 = norm(cross(norm(up), w)); // local x
  const v0 = cross(w, u0); // local y
  const toLocal = (x: number, y: number, z: number): V3 => {
    const p: V3 = [x - c[0], y - c[1], z - c[2]];
    return [dot(p, u0), dot(p, v0), dot(p, w)];
  };
  return {
    d(x, y, z) {
      const p = toLocal(x, y, z);
      const k0 = Math.hypot(p[0] / rx, p[1] / ry, p[2] / rz);
      const k1 = Math.hypot(p[0] / (rx * rx), p[1] / (ry * ry), p[2] / (rz * rz));
      return k1 > 0 ? (k0 * (k0 - 1)) / k1 : -Math.min(rx, ry, rz);
    },
    sample(r) {
      const zz = r() * 2 - 1;
      const ang = r() * Math.PI * 2;
      const kk = Math.sqrt(1 - zz * zz);
      const l: V3 = [Math.cos(ang) * kk * rx, zz * ry, Math.sin(ang) * kk * rz];
      return add(c, add(add(mul(u0, l[0]), mul(v0, l[1])), mul(w, l[2])));
    },
    area: 4 * Math.PI * ((rx * ry + ry * rz + rz * rx) / 3),
    k,
    c,
    rad: Math.max(rx, ry, rz),
  };
}

/* ---------------- anatomy ---------------- */

export const SHOULDER: V3 = [0.13, 0.81, -0.004];
export const HIP: V3 = [0.047, 0.505, 0];

/** Head, neck and torso: shared by both poses. A man's build: broad shoulders, flat chest, narrow hips. */
export function core(): Prim[] {
  const p: Prim[] = [];
  // Head: cranium, face, a square jaw and chin, heavy brow, cheekbones, nose, ears.
  p.push(blob([0, 0.942, -0.008], 0.05, 0.056, 0.06, 0.015));
  p.push(blob([0, 0.905, 0.012], 0.042, 0.05, 0.046, 0.015));
  p.push(blob([0, 0.873, 0.026], 0.024, 0.014, 0.019, 0.01)); // chin, broad
  for (const s of [1, -1]) {
    p.push(blob([0.033 * s, 0.886, 0.004], 0.014, 0.017, 0.026, 0.012)); // jaw angle
    p.push(blob([0.028 * s, 0.912, 0.036], 0.015, 0.011, 0.012, 0.012)); // cheekbone
  }
  p.push(blob([0, 0.94, 0.045], 0.04, 0.01, 0.015, 0.01)); // brow ridge
  p.push(limb([0, 0.933, 0.052], [0, 0.903, 0.067], 0.005, 0.0095, 0.008)); // nose
  p.push(cut(blob([0, 0.926, 0.058], 0.028, 0.005, 0.006, 0.006))); // eye sockets, shallow, under the brow
  // Hair as Leonardo drew it: a thick mass of curls framing the face, down past the ears to the jaw.
  const curls = (x: number, y: number, z: number): number =>
    0.007 * Math.sin(x * 120 + 1.3) * Math.sin(y * 110) * Math.sin(z * 115 + 0.7) +
    0.003 * Math.sin(x * 260) * Math.sin(y * 240 + 2.1) * Math.sin(z * 250);
  const hairPieces = [
    blob([0, 0.952, -0.012], 0.064, 0.06, 0.068, 0.015), // crown
    blob([0, 0.905, -0.05], 0.058, 0.05, 0.03, 0.02), // back, to the nape
  ];
  for (const s of [1, -1]) {
    hairPieces.push(blob([0.054 * s, 0.912, -0.008], 0.022, 0.045, 0.046, 0.018)); // over the ears
    hairPieces.push(blob([0.05 * s, 0.876, -0.022], 0.02, 0.025, 0.03, 0.018)); // ends at the jaw
    hairPieces.push(blob([0.036 * s, 0.968, 0.034], 0.03, 0.018, 0.022, 0.012)); // swept off the forehead
  }
  for (const h of hairPieces) {
    h.bump = curls;
    p.push(h);
  }
  // Thick neck, Adam's apple, heavy trapezius to each shoulder.
  p.push(limb([0, 0.83, -0.008], [0, 0.885, -0.004], 0.036, 0.031, 0.02));
  p.push(blob([0, 0.858, 0.03], 0.007, 0.01, 0.007, 0.006));
  for (const s of [1, -1]) p.push(limb([0.018 * s, 0.868, -0.022], [0.112 * s, 0.82, -0.014], 0.028, 0.024, 0.03));
  // Ribcage and a wide upper back (lats) tapering to the waist: a V, no hip flare.
  p.push(blob([0, 0.73, -0.004], 0.098, 0.096, 0.062, 0.025));
  p.push(blob([0, 0.765, -0.024], 0.122, 0.06, 0.046, 0.025));
  for (const s of [1, -1]) {
    // Pectorals: wide, flat slabs from sternum to shoulder, not rounded.
    p.push(blob([0.05 * s, 0.752, 0.034], 0.062, 0.03, 0.02, 0.02, [0, 1, 0], [0.12 * s, 0, 1]));
    p.push(blob([0.074 * s, 0.69, -0.012], 0.03, 0.06, 0.04, 0.025)); // lat / serratus
    p.push(limb([0.012 * s, 0.817, 0.028], [0.11 * s, 0.826, 0.006], 0.008, 0.007, 0.012)); // collarbone
    p.push(blob([0.055 * s, 0.75, -0.05], 0.035, 0.045, 0.014, 0.02)); // shoulder blade
    p.push(blob([0.036 * s, 0.505, -0.03], 0.038, 0.045, 0.034, 0.02)); // glute, compact
  }
  p.push(blob([0, 0.625, 0.008], 0.084, 0.09, 0.052, 0.03)); // abdomen
  p.push(blob([0, 0.545, 0.0], 0.082, 0.06, 0.056, 0.03)); // pelvis
  for (const s of [1, -1]) {
    p.push(blob([0.068 * s, 0.61, 0.0], 0.028, 0.062, 0.042, 0.03)); // obliques: the waist stays full, as Leonardo drew it
    p.push(cut(limb([0.078 * s, 0.582, 0.04], [0.024 * s, 0.508, 0.056], 0.0035, 0.003, 0.008))); // iliac line
  }
  // Six-pack: three rows either side of the midline.
  for (const s of [1, -1]) {
    for (let k = 0; k < 3; k++) p.push(blob([0.018 * s, 0.67 - k * 0.034, 0.048 - k * 0.002], 0.016, 0.014, 0.0065, 0.012));
  }
  // Grooves: under the chest, down the middle, across the abs, the spine, the navel.
  for (const s of [1, -1]) p.push(cut(limb([0.012 * s, 0.722, 0.06], [0.09 * s, 0.73, 0.03], 0.004, 0.003, 0.008)));
  p.push(cut(limb([0, 0.79, 0.06], [0, 0.58, 0.058], 0.0035, 0.0035, 0.006)));
  for (let k = 0; k < 2; k++) p.push(cut(limb([-0.034, 0.652 - k * 0.034, 0.06], [0.034, 0.652 - k * 0.034, 0.06], 0.0028, 0.0028, 0.006)));
  p.push(cut(blob([0, 0.588, 0.056], 0.006, 0.007, 0.008, 0.004)));
  p.push(cut(limb([0, 0.82, -0.06], [0, 0.56, -0.05], 0.004, 0.004, 0.008)));
  return p;
}

/** One arm, raised by `raise` radians from horizontal. */
export function arm(side: 1 | -1, raise: number): Prim[] {
  const p: Prim[] = [];
  const sh: V3 = [SHOULDER[0] * side, SHOULDER[1], SHOULDER[2]];
  const dir: V3 = [Math.cos(raise) * side, Math.sin(raise), 0];
  const up: V3 = [-Math.sin(raise) * side, Math.cos(raise), 0]; // perpendicular, in the arm's plane
  const at = (d: number, lift = 0, fwd = 0): V3 => add(add(sh, mul(dir, d)), add(mul(up, lift), [0, 0, fwd]));
  // Lengths along the arm, so the arm span equals the height (Vitruvius): the
  // fingertips end 0.5 from the midline.
  const ELBOW = 0.15;
  const WRIST = 0.275;
  // Deltoid capping the shoulder.
  p.push(blob(at(0.01, 0.006), 0.05, 0.042, 0.046, 0.025, up, [0, 0, 1]));
  // Upper arm with biceps (front) and triceps (back).
  p.push(limb(at(0), at(ELBOW), 0.035, 0.026, 0.02));
  p.push(blob(at(0.085, 0.003, 0.013), 0.045, 0.024, 0.021, 0.018, up, [0, 0, 1]));
  p.push(blob(at(0.07, 0.0, -0.012), 0.05, 0.022, 0.02, 0.02, up, [0, 0, 1]));
  // Forearm: thick below the elbow, slim at the wrist.
  p.push(limb(at(ELBOW), at(WRIST), 0.026, 0.016, 0.02));
  p.push(blob(at(0.19, 0.006), 0.045, 0.027, 0.024, 0.02, up, [0, 0, 1]));
  // Hand, palm down: flat palm, four fingers, thumb toward the front.
  p.push(blob(at(0.305), 0.034, 0.011, 0.026, 0.012, up, [0, 0, 1]));
  const knuckle = 0.335;
  for (let i = 0; i < 4; i++) {
    const off = (i - 1.5) * 0.0118; // across the palm (z)
    const length = [0.036, 0.042, 0.04, 0.032][i]!;
    const a = at(knuckle, -0.001, off);
    const b = add(a, add(mul(dir, length), mul(up, -0.005)));
    p.push(limb(a, b, 0.0058, 0.0045, 0.004));
  }
  const tb = at(0.31, -0.004, 0.028);
  p.push(limb(tb, add(tb, add(mul(dir, 0.028), [0, -0.004, 0.011])), 0.007, 0.0052, 0.004));
  return p;
}

/** One leg, spread by `spread` radians from vertical. */
export function leg(side: 1 | -1, spread: number): Prim[] {
  const p: Prim[] = [];
  const hip: V3 = [HIP[0] * side, HIP[1], HIP[2]];
  const dir: V3 = [Math.sin(spread) * side, -Math.cos(spread), 0];
  const at = (d: number, out = 0, fwd = 0): V3 => add(add(hip, mul(dir, d)), [out * side, 0, fwd]);
  // Thigh: quadriceps in front, hamstrings behind, inner thigh.
  p.push(limb(at(0), at(0.235), 0.048, 0.034, 0.02));
  p.push(blob(at(0.11, 0.006, 0.014), 0.036, 0.095, 0.036, 0.02, mul(dir, -1)));
  p.push(blob(at(0.12, 0, -0.015), 0.033, 0.085, 0.032, 0.02, mul(dir, -1)));
  p.push(blob(at(0.07, -0.016, 0), 0.022, 0.06, 0.032, 0.02, mul(dir, -1)));
  // The inner-thigh teardrop above the knee, then a flat knee with a small kneecap.
  p.push(blob(at(0.195, -0.016, 0.012), 0.022, 0.038, 0.022, 0.018, mul(dir, -1)));
  p.push(blob(at(0.235, 0, 0.002), 0.028, 0.03, 0.028, 0.02));
  p.push(blob(at(0.232, 0, 0.026), 0.013, 0.016, 0.008, 0.014));
  // Shin and calf (the calf bulges high and behind).
  p.push(limb(at(0.24), at(0.455), 0.031, 0.017, 0.015));
  p.push(blob(at(0.305, 0.003, -0.014), 0.026, 0.062, 0.027, 0.02, mul(dir, -1)));
  // The calf's two heads: the inner sits lower, the outer higher.
  p.push(blob(at(0.3, 0.013, -0.01), 0.018, 0.055, 0.024, 0.02, mul(dir, -1)));
  p.push(blob(at(0.325, -0.013, -0.008), 0.02, 0.05, 0.024, 0.02, mul(dir, -1)));
  // Ankle and foot pointing forward, turned out a little.
  const ankle = at(0.46);
  p.push(blob(ankle, 0.022, 0.022, 0.022, 0.012));
  const turn = 0.18 * side;
  const fwd: V3 = [Math.sin(turn), 0, Math.cos(turn)];
  const footC = add(ankle, [fwd[0] * 0.035, -0.022, fwd[2] * 0.035]);
  p.push(blob(footC, 0.026, 0.017, 0.064, 0.012, [0, 1, 0], fwd));
  p.push(blob(add(ankle, [0, -0.02, -0.022]), 0.02, 0.02, 0.022, 0.012)); // heel
  return p;
}

export type PoseSet = "both" | "square";

/** Vitruvian poses: the square (arms out, feet together) and the circle (arms raised, legs apart). */
export function bodyPrims(poses: PoseSet): Prim[] {
  const p = core();
  for (const s of [1, -1] as const) {
    p.push(...arm(s, 0), ...leg(s, 0.02));
    if (poses === "both") p.push(...arm(s, 0.33), ...leg(s, 0.27));
  }
  return p;
}

/** Where the raised hand and spread foot end up, for drawing the circle. */
export const REACH = {
  hand: ((): V3 => {
    const r = 0.33;
    return add(SHOULDER, mul([Math.cos(r), Math.sin(r), 0], 0.375));
  })(),
  foot: ((): V3 => add(HIP, mul([Math.sin(0.27), -Math.cos(0.27), 0], 0.49)))(),
};

/**
 * Points on the blended skin, `density` per unit area (the figure is 1 tall).
 * Deterministic for a given rng. If `owners` is given, it receives the index of
 * the piece each point came from (for skinning an animated body).
 */
export function sampleBody(prims: Prim[], density: number, r: () => number, owners?: number[]): number[] {
  const out: number[] = [];
  const field = (x: number, y: number, z: number, near: Prim[]): number => {
    let d = 1e9;
    for (const q of near) {
      if (q.cut) continue;
      let e = q.d(x, y, z);
      if (q.bump) e += q.bump(x, y, z);
      d = smin(d, e, q.k);
    }
    // Grooves after the body: smooth subtraction.
    for (const q of near) if (q.cut) d = -smin(-d, q.d(x, y, z), q.k);
    return d;
  };
  const near: Prim[] = [];
  const e = 0.0007;
  for (let pi = 0; pi < prims.length; pi++) {
    const prim = prims[pi]!;
    if (prim.cut) continue;
    // Small pieces (face, fingers, feet) get extra points so the detail reads.
    const boost = Math.min(3, Math.max(1, 0.006 / prim.area));
    const n = Math.round(prim.area * density * boost);
    for (let i = 0; i < n; i++) {
      let [x, y, z] = prim.sample(r);
      // Only the pieces close enough to matter here.
      near.length = 0;
      for (const q of prims) {
        const dx = x - q.c[0], dy = y - q.c[1], dz = z - q.c[2];
        if (Math.hypot(dx, dy, dz) < q.rad + 0.06) near.push(q);
      }
      // Buried inside another piece: not on the skin.
      if (field(x, y, z, near) < -0.012) continue;
      // Pull onto the blended surface (Newton steps along the gradient).
      let ok = false;
      for (let it = 0; it < 4; it++) {
        const f = field(x, y, z, near);
        if (Math.abs(f) < 0.0008) {
          ok = true;
          break;
        }
        // Tetrahedral gradient.
        const a = field(x + e, y - e, z - e, near);
        const b = field(x - e, y - e, z + e, near);
        const c = field(x - e, y + e, z - e, near);
        const d = field(x + e, y + e, z + e, near);
        const gx = (a - b - c + d) / (4 * e);
        const gy = (-a - b + c + d) / (4 * e);
        const gz = (-a + b - c + d) / (4 * e);
        const g2 = gx * gx + gy * gy + gz * gz || 1;
        x -= (f * gx) / g2;
        y -= (f * gy) / g2;
        z -= (f * gz) / g2;
      }
      if (!ok && Math.abs(field(x, y, z, near)) > 0.003) continue;
      out.push(x, y, z);
      owners?.push(pi);
    }
  }
  return out;
}
