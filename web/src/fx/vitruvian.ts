import { bodyPrims, REACH, sampleBody, type PoseSet, type V3 } from "./body";

/**
 * Leonardo's Vitruvian Man (c. 1490, public domain) rebuilt as a point cloud.
 * Nothing is traced from an image: the body is a blended anatomical surface
 * (body.ts) in his two overlaid poses, plus the square and circle he drew
 * around them, a ground haze and drifting dust. Shading comes later, from
 * depth, in the shader.
 *
 * Units: the figure is 1 tall, feet at y = 0, centred on x = 0, facing +z.
 * Kinds: 0 body, 1 construction line, 2 ground/dust (sparser "scene").
 */

export interface Cloud {
  positions: Float32Array;
  kinds: Float32Array;
  count: number;
}

/** Small deterministic RNG so the figure is identical on every load. */
export function rng(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Builder {
  pos: number[] = [];
  kind: number[] = [];
  readonly r: () => number;
  constructor(r: () => number) {
    this.r = r;
  }

  push(p: V3, kind: number): void {
    this.pos.push(p[0], p[1], p[2]);
    this.kind.push(kind);
  }

  /** A hand-drawn-looking line of points. */
  line(a: [number, number], b: [number, number], spacing: number): void {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.round(len / spacing);
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const j = (this.r() - 0.5) * 0.004;
      this.push([a[0] + (b[0] - a[0]) * t + j, a[1] + (b[1] - a[1]) * t + j, (this.r() - 0.5) * 0.01], 1);
    }
  }

  circle(c: [number, number], radius: number, spacing: number): void {
    const n = Math.round((2 * Math.PI * radius) / spacing);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const j = 1 + (this.r() - 0.5) * 0.006;
      this.push([c[0] + Math.cos(a) * radius * j, c[1] + Math.sin(a) * radius * j, (this.r() - 0.5) * 0.01], 1);
    }
  }
}

/** A round grid lying on the ground (y = 0) under the feet, plus dust in the air around it. */
function floor3d(b: Builder): void {
  const r = b.r;
  const R = 1.15;
  const step = 0.1;
  const spacing = 0.008;
  for (let k = -Math.round(R / step); k <= Math.round(R / step); k++) {
    const c = k * step;
    const half = Math.sqrt(Math.max(0, R * R - c * c));
    const n = Math.round((2 * half) / spacing);
    for (let i = 0; i <= n; i++) {
      const t = -half + (2 * half * i) / n;
      // Thin out toward the rim so the floor fades instead of ending in a hard circle.
      const fade = Math.hypot(c, t) / R;
      if (r() < fade * fade * 0.85) continue;
      const j = (r() - 0.5) * 0.003;
      b.push([c + j, 0.002, t], 1); // lines along z
      b.push([t, 0.002, c + j], 1); // lines along x
    }
  }
  // Haze on the floor, densest under the figure.
  for (let i = 0; i < 9000; i++) {
    const a = r() * Math.PI * 2;
    const d = Math.pow(r(), 0.7) * R;
    b.push([Math.cos(a) * d, r() * 0.006, Math.sin(a) * d], 2);
  }
  // Dust drifting in the air around the figure, kept off the body.
  for (let i = 0; i < 9000; i++) {
    const x = (r() - 0.5) * 2.6;
    const z = (r() - 0.5) * 2.6;
    const y = r() * 1.5;
    if (Math.abs(x) < 0.55 && Math.abs(z) < 0.25 && y < 1.05) continue;
    b.push([x, y, z], 2);
  }
}

export interface FigureOptions {
  /** "both": the drawing's two overlaid poses. "square": one pose, for 3D views. */
  poses?: PoseSet;
  /** The square and circle he drew around the figure. */
  construction?: boolean;
  /**
   * "drawing": a floor faked in perspective on the picture plane (for the flat,
   * front-on Frame view). "3d": a real floor on the ground plane with dust all
   * around, so it turns correctly when the camera moves (Angle view).
   */
  stage?: "drawing" | "3d";
}

/** The figure, its pose(s), the square and circle, and the surrounding scene. */
/** density: body points per unit of surface area (the figure is 1 tall). */
export function vitruvian(seed = 1490, density = 26000, opts: FigureOptions = {}): Cloud {
  const b = new Builder(rng(seed));
  const poses = opts.poses ?? "both";

  // One continuous skin, blended from anatomical pieces (see body.ts).
  const skin = sampleBody(bodyPrims(poses), density * (poses === "both" ? 0.62 : 0.8), b.r);
  for (let k = 0; k < skin.length; k += 3) b.push([skin[k]!, skin[k + 1]!, skin[k + 2]!], 0);

  const handB = REACH.hand;
  const footB = REACH.foot;

  // Construction: square from feet to crown, arm-span wide; circle about the navel.
  const top = 1.0;
  if (opts.construction !== false) {
  b.line([-0.5, 0.0], [0.5, 0.0], 0.0045);
  b.line([0.5, 0.0], [0.5, top], 0.0045);
  b.line([0.5, top], [-0.5, top], 0.0045);
  b.line([-0.5, top], [-0.5, 0.0], 0.0045);
  const navel: [number, number] = [0, 0.57];
  const radius = Math.max(Math.hypot(handB[0] - navel[0], handB[1] - navel[1]), Math.hypot(footB[0] - navel[0], footB[1] - navel[1]));
  b.circle(navel, radius, 0.004);
  }

  const r = b.r;
  if (opts.stage === "3d") {
    floor3d(b);
    return { positions: new Float32Array(b.pos), kinds: new Float32Array(b.kind), count: b.kind.length };
  }

  // Scene around the drawing: a perspective floor grid, ground haze, dust.
  const vanish: [number, number] = [0, 0.42];
  // Floor rows: spaced wider as they come toward us (lower on screen).
  for (let k = 1; k <= 14; k++) {
    const y = -0.03 - 0.018 * k * k;
    b.line([-3, y], [3, y], 0.012);
  }
  // Floor columns: rays from below the vanishing point fanning out downward.
  for (let k = -16; k <= 16; k++) {
    const x0 = k * 0.09;
    const t = 4.2;
    b.line([x0, -0.03], [vanish[0] + (x0 - vanish[0]) * t, -0.03 - (vanish[1] + 0.03) * (t - 1)], 0.012);
  }
  for (let i = 0; i < 16000; i++) {
    const x = (r() - 0.5) * 6;
    const y = -Math.pow(r(), 1.8) * 1.6; // denser near the floor
    b.push([x, y, (r() - 0.5) * 0.4], 2);
  }
  for (let i = 0; i < 14000; i++) {
    const x = (r() - 0.5) * 6;
    const y = r() * 2.6 - 0.2;
    if (Math.abs(x) < 0.55 && y > -0.05 && y < 1.05) continue; // keep the drawing clean
    b.push([x, y, (r() - 0.5) * 0.8], 2);
  }

  return { positions: new Float32Array(b.pos), kinds: new Float32Array(b.kind), count: b.kind.length };
}
