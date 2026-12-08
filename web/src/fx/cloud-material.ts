/**
 * The one shader every re-frame point cloud uses.
 *
 * - Colour: a single accent colour, brightness from depth (nearer = brighter),
 *   so any cloud reads as a depth map.
 * - Rects (optional, for the Frame views): points outside `uFrame` vanish;
 *   points inside the frame but outside `uOrig` are "generated": sparser,
 *   shimmering, and they stream outward from the original's edge each time
 *   the frame changes (uSince resets to 0).
 * - Sway: a small turn about the vertical axis so depth is visible. Rect tests
 *   use the unswayed position, so nothing flickers across the frame edges.
 *
 * Attributes: position, aKind (0 body, 1 line, 2 dust), aRand (4 randoms).
 */
import * as THREE from "three";

const vertex = /* glsl */ `
  attribute float aKind;
  attribute vec4 aRand;
  attribute float aLum;
  uniform float uTime;
  uniform float uSize;
  uniform float uPx;
  uniform float uPerspective;
  uniform float uRects;
  uniform vec4 uOrig;
  uniform vec4 uFrame;
  uniform float uSince;
  uniform float uSway;
  uniform vec2 uDepth;
  uniform vec3 uColor;
  varying vec3 vColor;
  varying float vAlpha;

  vec3 rotY(vec3 p, float a) {
    float c = cos(a), s = sin(a);
    return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
  }

  void main() {
    vec3 p = position;
    float t = uTime * (0.3 + aRand.y * 0.6) + aRand.z * 6.2831;
    float amp = aKind > 1.5 ? 0.012 : 0.0022;
    p += vec3(sin(t), cos(t * 1.3), sin(t * 0.7)) * amp;

    vec4 world0 = modelMatrix * vec4(p, 1.0);
    vec4 world = modelMatrix * vec4(rotY(p, uSway), 1.0);
    float alpha = 1.0;
    float size = uSize * (aKind > 1.5 ? 0.75 : 1.0);
    float gen = 0.0;

    if (uRects > 0.5) {
      bool inFrame = world0.x >= uFrame.x && world0.x <= uFrame.z && world0.y >= uFrame.y && world0.y <= uFrame.w;
      bool inOrig = world0.x >= uOrig.x && world0.x <= uOrig.z && world0.y >= uOrig.y && world0.y <= uOrig.w;
      if (!inFrame || (!inOrig && aRand.w > 0.62)) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        vAlpha = 0.0;
        vColor = vec3(0.0);
        return;
      }
      if (!inOrig) {
        gen = 1.0;
        vec2 out2 = max(vec2(uOrig.x - world0.x, uOrig.y - world0.y), vec2(world0.x - uOrig.z, world0.y - uOrig.w));
        float d = max(max(out2.x, out2.y), 0.0) / max(uOrig.w - uOrig.y, 1.0);
        float delay = d * 0.9 + aRand.x * 0.35;
        float prog = clamp((uSince - delay) / 0.7, 0.0, 1.0);
        prog = prog * prog * (3.0 - 2.0 * prog);
        // Stream in from the original's edge: start scattered toward it, settle in place.
        vec2 toward = vec2(world0.x < uOrig.x ? 1.0 : world0.x > uOrig.z ? -1.0 : 0.0,
                           world0.y < uOrig.y ? 1.0 : world0.y > uOrig.w ? -1.0 : 0.0);
        world.xy += (1.0 - prog) * (toward * 70.0 + (aRand.yz - 0.5) * 40.0);
        alpha *= prog * (0.6 + 0.4 * sin(uTime * 2.6 + aRand.y * 40.0));
        size = uSize; // generated points are full size, whatever their kind
      }
    }

    vec4 mv = viewMatrix * world;
    gl_Position = projectionMatrix * mv;
    float depth = clamp((mv.z - uDepth.x) / max(uDepth.y, 1e-4) * 0.5 + 0.5, 0.0, 1.0);
    float shade = mix(0.14, 1.0, depth * depth) * mix(0.12, 1.0, aLum);
    if (aKind > 0.5 && aKind < 1.5) shade = 0.42;
    if (aKind > 1.5) shade = 0.18 + aRand.w * 0.14;
    vec3 col = uColor * shade;
    if (gen > 0.5) col = mix(uColor, vec3(1.0), 0.2) * (0.6 + 0.4 * depth);
    vColor = col;
    vAlpha = alpha;
    gl_PointSize = size * uPx * (uPerspective > 0.5 ? 6.0 / -mv.z : 1.0);
  }
`;

const fragment = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float a = exp(-dot(c, c) * 14.0);
    if (a * vAlpha < 0.02) discard;
    gl_FragColor = vec4(vColor, a * vAlpha);
  }
`;

export interface CloudData {
  positions: Float32Array;
  kinds: Float32Array;
  count: number;
  /** Optional per-point brightness 0..1 (a photo's luminance). Defaults to 1. */
  lums?: Float32Array;
}

export function cloudMaterial(color: THREE.Color): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: vertex,
    fragmentShader: fragment,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uSize: { value: 2 },
      uPx: { value: 1 },
      uPerspective: { value: 0 },
      uRects: { value: 0 },
      uOrig: { value: new THREE.Vector4() },
      uFrame: { value: new THREE.Vector4() },
      uSince: { value: 99 },
      uSway: { value: 0 },
      uDepth: { value: new THREE.Vector2(0, 1) },
      uColor: { value: color },
    },
  });
}

/** Points geometry with the attributes the shader expects. */
export function cloudGeometry(data: CloudData, seed = 7): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(data.positions, 3));
  g.setAttribute("aKind", new THREE.BufferAttribute(data.kinds, 1));
  const rand = new Float32Array(data.count * 4);
  let a = seed | 0;
  for (let i = 0; i < rand.length; i++) {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    rand[i] = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  g.setAttribute("aRand", new THREE.BufferAttribute(rand, 4));
  g.setAttribute("aLum", new THREE.BufferAttribute(data.lums ?? new Float32Array(data.count).fill(1), 1));
  return g;
}

/** The page's accent colour as three.js wants it. */
export function accentColor(): THREE.Color {
  const rgb = getComputedStyle(document.documentElement).getPropertyValue("--accent-rgb").trim() || "89, 216, 255";
  const [r, g, b] = rgb.split(",").map((n) => Number(n) / 255);
  return new THREE.Color(r ?? 0.35, g ?? 0.85, b ?? 1);
}
