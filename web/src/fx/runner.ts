/**
 * A man running, as a point cloud, for the Frame demo: something moving inside
 * the shot while the frame changes around it.
 *
 * The body is the same blended skin as the Vitruvian figure (body.ts), sampled
 * once standing with arms down. Every point is tied to a bone (pelvis, chest,
 * head, upper arm, forearm, thigh, shin, foot); near a joint it blends with the
 * parent bone so knees and elbows bend smoothly. Each frame the bones are posed
 * for the run cycle and the points are moved on the CPU (~20k, cheap).
 * He runs in place, side-on; the floor slides under him like a treadmill.
 *
 * Units: 1 tall, feet at y = 0, facing +z in his own space.
 */
import * as THREE from "three";
import { arm, core, HIP, leg, sampleBody, SHOULDER, type Prim, type V3 } from "./body";
import { rng } from "./vitruvian";
import { cloudGeometry } from "./cloud-material";

/** Arms hang this far below horizontal at rest (radians). */
const HANG = 1.42;
const ELBOW = 0.15;
const KNEE = 0.235;
const ANKLE = 0.46;

interface Bone {
  pivot: V3;
  parent: number;
  /** How far from the pivot the blend with the parent reaches. */
  blend: number;
}

const B = { pelvis: 0, chest: 1, head: 2 } as const;
// Per side (L = +1 = index 0, R = -1 = index 1): upper arm, forearm, thigh, shin, foot.
const limbBone = (side: 1 | -1, part: number): number => 3 + (side === 1 ? 0 : 5) + part;
const UPPER = 0, FORE = 1, THIGH = 2, SHIN = 3, FOOT = 4;

function bones(): Bone[] {
  const list: Bone[] = [
    { pivot: [0, 0.53, 0], parent: -1, blend: 0 },
    { pivot: [0, 0.64, 0], parent: B.pelvis, blend: 0.06 },
    { pivot: [0, 0.85, -0.005], parent: B.chest, blend: 0.03 },
  ];
  for (const side of [1, -1] as const) {
    const sh: V3 = [SHOULDER[0] * side, SHOULDER[1], SHOULDER[2]];
    const ad: V3 = [Math.cos(-HANG) * side, Math.sin(-HANG), 0];
    const hip: V3 = [HIP[0] * side, HIP[1], HIP[2]];
    const ld: V3 = [Math.sin(0.02) * side, -Math.cos(0.02), 0];
    const along = (o: V3, d: V3, t: number): V3 => [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
    list.push(
      { pivot: sh, parent: B.chest, blend: 0.05 },
      { pivot: along(sh, ad, ELBOW), parent: limbBone(side, UPPER), blend: 0.035 },
      { pivot: hip, parent: B.pelvis, blend: 0.05 },
      { pivot: along(hip, ld, KNEE), parent: limbBone(side, THIGH), blend: 0.035 },
      { pivot: along(hip, ld, ANKLE), parent: limbBone(side, SHIN), blend: 0.025 },
    );
  }
  return list;
}

/** The body at rest, with which bone owns each piece. */
function restBody(): { prims: Prim[]; boneOf: number[] } {
  const prims: Prim[] = [];
  const boneOf: number[] = [];
  for (const p of core()) {
    prims.push(p);
    boneOf.push(p.c[1] > 0.845 ? B.head : p.c[1] > 0.64 ? B.chest : B.pelvis);
  }
  for (const side of [1, -1] as const) {
    const sh: V3 = [SHOULDER[0] * side, SHOULDER[1], SHOULDER[2]];
    const ad: V3 = [Math.cos(-HANG) * side, Math.sin(-HANG), 0];
    for (const p of arm(side, -HANG)) {
      const d = (p.c[0] - sh[0]) * ad[0] + (p.c[1] - sh[1]) * ad[1];
      prims.push(p);
      boneOf.push(limbBone(side, d < ELBOW ? UPPER : FORE));
    }
    const hip: V3 = [HIP[0] * side, HIP[1], HIP[2]];
    for (const p of leg(side, 0.02)) {
      const d = hip[1] - p.c[1];
      prims.push(p);
      boneOf.push(limbBone(side, d < KNEE - 0.01 ? THIGH : d < ANKLE - 0.02 ? SHIN : FOOT));
    }
  }
  return { prims, boneOf };
}

/** A smooth periodic bump: 1 at `c`, falling to 0 opposite it. Higher `k` = narrower. */
const bump = (x: number, c: number, k: number): number => Math.pow((1 + Math.cos(x - c)) / 2, k);

/**
 * Joint angles for one moment of a fluid sprint (radians, about each bone's sideways axis).
 * Per leg, phase 0..2π: the foot lands near π/2 (thigh forward, knee almost straight),
 * pushes off near 3π/2, and folds the heel up under the hip mid-swing. Everything is
 * smooth and periodic, so nothing snaps between frames.
 */
function runPose(phase: number, angles: number[]): { lean: number; twist: number } {
  angles.fill(0);
  for (const side of [1, -1] as const) {
    const p = phase + (side === 1 ? 0 : Math.PI);
    // Thigh: forward is negative.
    angles[limbBone(side, THIGH)] = -(0.28 + 1.0 * Math.sin(p));
    // Knee: soft through stance, a big heel kick in early swing, straightening to land.
    angles[limbBone(side, SHIN)] = 0.22 + 0.2 * bump(p, Math.PI, 2) + 2.15 * bump(p, -0.35, 3);
    // Ankle: toes up to land, pointed at push-off.
    angles[limbBone(side, FOOT)] = -0.12 + 0.32 * Math.sin(p + 2.6);
    // Arms pump against the legs; elbows stay bent, opening a little on the back swing.
    angles[limbBone(side, UPPER)] = 0.95 * Math.sin(p);
    angles[limbBone(side, FORE)] = -1.45 - 0.22 * Math.sin(p);
  }
  return { lean: 0.34 + 0.025 * Math.cos(2 * phase), twist: 0.12 * Math.sin(phase) };
}

export interface Runner {
  /** Holds the runner and the floor. Feet at y = 0, facing +z. */
  object: THREE.Group;
  /** Dust around the shot: place it unturned, facing the viewer. */
  backdrop: THREE.Points;
  /** Pose for this time (seconds). */
  update(time: number): void;
}

export function createRunner(material: THREE.ShaderMaterial, density = 21000): Runner {
  const r = rng(1504);
  const { prims, boneOf } = restBody();
  const owners: number[] = [];
  const rest = sampleBody(prims, density, r, owners);
  const n = rest.length / 3;
  const bs = bones();

  // Each point: its bone, its parent bone and the parent's weight.
  const own = new Uint8Array(n);
  const par = new Uint8Array(n);
  const wPar = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const b = boneOf[owners[i]!]!;
    own[i] = b;
    const bone = bs[b]!;
    par[i] = bone.parent < 0 ? b : bone.parent;
    if (bone.blend > 0) {
      const d = Math.hypot(rest[i * 3]! - bone.pivot[0], rest[i * 3 + 1]! - bone.pivot[1], rest[i * 3 + 2]! - bone.pivot[2]);
      wPar[i] = 0.5 * Math.max(0, 1 - d / bone.blend);
    }
  }

  const positions = new Float32Array(rest);
  const body = new THREE.Points(cloudGeometry({ positions, kinds: new Float32Array(n), count: n }, 11), material);
  body.frustumCulled = false;

  // Floor: a grid on the ground plus a little dust, slid backward to make him run.
  // In his space -x is toward the viewer, so the floor runs a long way that way:
  // it fills the generated area under the shot when the frame grows tall.
  const STEP = 0.2;
  const NEAR = -6.2;
  const FAR = 1.3;
  const fp: number[] = [];
  const keep = (x: number, z: number): boolean => {
    // Fade toward every edge, so the floor never ends in a hard line.
    const f = Math.max(x > 0 ? x / FAR : x / NEAR, Math.abs(z) / 3.6);
    return r() > f * f;
  };
  for (let k = Math.round(NEAR / STEP); k <= Math.round(FAR / STEP); k++) {
    for (let t = -3.6; t <= 3.6; t += 0.01) {
      if (keep(k * STEP, t)) fp.push(k * STEP + (r() - 0.5) * 0.003, 0, t); // along his path
    }
  }
  for (let k = -6; k <= 6; k++) {
    for (let t = NEAR; t <= FAR; t += 0.01) {
      if (keep(t, k * 2 * STEP)) fp.push(t, 0, k * 2 * STEP + (r() - 0.5) * 0.003); // across it
    }
  }
  const fk = new Array<number>(fp.length / 3).fill(1);
  // Dust in the air all round the shot (screen-aligned), so wide and tall frames
  // have something to generate. Kept off the runner himself.
  const dp: number[] = [];
  for (let i = 0; i < 16000; i++) {
    const x = (r() - 0.5) * 6;
    const y = r() * 3.4 - 1.0;
    if (Math.abs(x) < 0.7 && y > -0.05 && y < 1.1) continue;
    dp.push(x, y, (r() - 0.5) * 0.8);
  }
  const backdrop = new THREE.Points(cloudGeometry({ positions: new Float32Array(dp), kinds: new Float32Array(dp.length / 3).fill(2), count: dp.length / 3 }, 13), material);
  backdrop.frustumCulled = false;
  const floor = new THREE.Points(cloudGeometry({ positions: new Float32Array(fp), kinds: new Float32Array(fk), count: fk.length }, 12), material);
  floor.frustumCulled = false;

  const object = new THREE.Group();
  object.add(floor, body);

  const angles = new Array<number>(bs.length).fill(0);
  const world = bs.map(() => new THREE.Matrix4());
  const local = new THREE.Matrix4();
  const tmp = new THREE.Matrix4();
  const ax = new THREE.Vector3(1, 0, 0);
  const v = new THREE.Vector3();
  const attr = body.geometry.getAttribute("position") as THREE.BufferAttribute;
  const FREQ = 1.5; // strides per second (one stride = both legs)

  function solve(phase: number): void {
    const { lean, twist } = runPose(phase, angles);
    for (let b = 0; b < bs.length; b++) {
      const bone = bs[b]!;
      const [px, py, pz] = bone.pivot;
      local.makeTranslation(px, py, pz);
      if (b === B.pelvis) {
        local.multiply(tmp.makeRotationX(lean * 0.5)).multiply(tmp.makeRotationY(-twist * 0.6));
      } else if (b === B.chest) {
        local.multiply(tmp.makeRotationX(lean * 0.5)).multiply(tmp.makeRotationY(twist));
      } else if (b === B.head) {
        local.multiply(tmp.makeRotationX(-lean * 0.7)).multiply(tmp.makeRotationY(-twist));
      } else {
        local.multiply(tmp.makeRotationAxis(ax, angles[b]!));
      }
      local.multiply(tmp.makeTranslation(-px, -py, -pz));
      if (bone.parent < 0) world[b]!.copy(local);
      else world[b]!.multiplyMatrices(world[bone.parent]!, local);
    }
  }
  const footAt = (side: 1 | -1): THREE.Vector3 => {
    const fb = limbBone(side, FOOT);
    return v.set(...bs[fb]!.pivot).applyMatrix4(world[fb]!);
  };

  // Height of the body over one cycle, worked out once: lift so the lower foot just
  // touches, then smoothed round the loop so the body glides instead of hopping.
  const N = 96;
  const lifts = new Float32Array(N);
  for (let k = 0; k < N; k++) {
    solve((k / N) * Math.PI * 2);
    lifts[k] = 0.046 - Math.min(footAt(1).y, footAt(-1).y);
  }
  const smooth = new Float32Array(N);
  const R = 6;
  for (let k = 0; k < N; k++) {
    let sum = 0;
    for (let j = -R; j <= R; j++) sum += lifts[(k + j + N) % N]!;
    smooth[k] = sum / (2 * R + 1);
  }
  const liftAt = (phase: number): number => {
    const f = ((((phase / (Math.PI * 2)) % 1) + 1) % 1) * N;
    const i = Math.floor(f);
    const t = f - i;
    return smooth[i % N]! * (1 - t) + smooth[(i + 1) % N]! * t;
  };
  // Floor speed from the planted foot's own travel, so the feet don't slide.
  solve(Math.PI / 2);
  const land = footAt(1).z;
  solve((Math.PI * 3) / 2);
  const push = footAt(1).z;
  const SPEED = Math.abs(land - push) * 2 * FREQ; // half a cycle of stance per stride

  function update(time: number): void {
    const phase = time * FREQ * Math.PI * 2;
    solve(phase);
    const lift = liftAt(phase);
    const out = attr.array as Float32Array;
    for (let i = 0; i < n; i++) {
      const x = rest[i * 3]!, y = rest[i * 3 + 1]!, z = rest[i * 3 + 2]!;
      const a = world[own[i]!]!.elements;
      let ox = a[0]! * x + a[4]! * y + a[8]! * z + a[12]!;
      let oy = a[1]! * x + a[5]! * y + a[9]! * z + a[13]!;
      let oz = a[2]! * x + a[6]! * y + a[10]! * z + a[14]!;
      const w = wPar[i]!;
      if (w > 0) {
        const p = world[par[i]!]!.elements;
        ox += w * (p[0]! * x + p[4]! * y + p[8]! * z + p[12]! - ox);
        oy += w * (p[1]! * x + p[5]! * y + p[9]! * z + p[13]! - oy);
        oz += w * (p[2]! * x + p[6]! * y + p[10]! * z + p[14]! - oz);
      }
      out[i * 3] = ox;
      out[i * 3 + 1] = oy + lift;
      out[i * 3 + 2] = oz;
    }
    attr.needsUpdate = true;
    // The ground slides back under him, wrapping every grid step.
    floor.position.z = -((time * SPEED) % (STEP * 2));
  }

  update(0);
  return { object, backdrop, update };
}
