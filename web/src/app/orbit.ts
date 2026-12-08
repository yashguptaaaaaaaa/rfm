/**
 * Orbit view for the Angle tab, in three.js: the photo or playing video on a
 * card at the centre, a wireframe camera on a sphere around it, the original
 * camera as a ghost, angle arcs and labels.
 *
 * Interface: setPose / setImage / setEnabled / redraw. This is a guide for
 * choosing the camera position, not a preview of the result.
 */
import * as THREE from "three";
import { cameraPosition, clampPose, ORIGINAL, type Pose } from "../core/camera";
import { accentColor } from "../fx/cloud-material";

const RAD = Math.PI / 180;
/** We look at the scene from 20° up, and about 60° round from the camera. */
const VIEW_EL = 20;
const VIEW_SEPARATION = 42;
const VIEW_EASE_MS = 450;
/** Orbit radius in world units; the photo's longest side is 1. */
const R = 1.1;
const VIEW_DISTANCE = 3.6;
const DRAG_DEG_PER_PX = 0.45;

/**
 * Best viewing azimuth for a camera azimuth: far enough round that the camera
 * never sits between us and the photo, while staying on the front side.
 */
export function viewAzimuthFor(camAz: number): number {
  return camAz >= -30 ? camAz - VIEW_SEPARATION : camAz + VIEW_SEPARATION;
}

/** Shortest signed difference between two angles, in degrees. */
function angleDelta(from: number, to: number): number {
  return ((((to - from + 180) % 360) + 360) % 360) - 180;
}

/** Visual orbit radius for a distance; bounded so the camera stays in view. */
function orbitRadius(distance: number): number {
  return R * (0.75 + 0.25 * distance);
}

function toVec(p: [number, number, number]): THREE.Vector3 {
  return new THREE.Vector3(p[0], p[1], p[2]);
}

export interface Orbit {
  setPose(p: Pose): void;
  setImage(img: CanvasImageSource | null, w: number, h: number): void;
  setEnabled(on: boolean): void;
  redraw(): void;
}

/** A wireframe camera: a frustum pointing down -z from its origin, with an "up" notch. */
function cameraWire(color: THREE.Color, opacity: number): THREE.LineSegments {
  const w = 0.11;
  const h = 0.075;
  const d = 0.17;
  const v = [
    [0, 0, 0], [-w, -h, -d], [0, 0, 0], [w, -h, -d], [0, 0, 0], [w, h, -d], [0, 0, 0], [-w, h, -d],
    [-w, -h, -d], [w, -h, -d], [w, -h, -d], [w, h, -d], [w, h, -d], [-w, h, -d], [-w, h, -d], [-w, -h, -d],
    [-0.035, h + 0.008, -d], [0, h + 0.05, -d], [0, h + 0.05, -d], [0.035, h + 0.008, -d],
  ].flat();
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(v, 3));
  return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity }));
}

function polyline(color: THREE.Color, opacity: number, closed = false): THREE.Line {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(3 * 2), 3));
  const m = new THREE.LineBasicMaterial({ color, transparent: true, opacity });
  return closed ? new THREE.LineLoop(g, m) : new THREE.Line(g, m);
}

function setPoints(line: THREE.Line, pts: THREE.Vector3[]): void {
  const arr = new Float32Array(pts.length * 3);
  pts.forEach((p, i) => p.toArray(arr, i * 3));
  line.geometry.setAttribute("position", new THREE.BufferAttribute(arr, 3));
  line.geometry.computeBoundingSphere();
}

function arc(from: number, to: number, at: (deg: number) => THREE.Vector3, steps = 48): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= steps; i++) pts.push(at(from + ((to - from) * i) / steps));
  return pts;
}

/** Longest side of the picture card, in world units. */
const CARD = 1.15;

function makePicture(img: CanvasImageSource, w: number, h: number): { group: THREE.Group; texture: THREE.Texture; sides: THREE.MeshBasicMaterial[]; video: HTMLVideoElement | null } {
  const video = img instanceof HTMLVideoElement ? img : null;
  let texture: THREE.Texture;
  if (video) {
    texture = new THREE.VideoTexture(video);
  } else {
    // Via a canvas: photos can be larger than a texture allows.
    const k = Math.min(1, 2048 / Math.max(w, h));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * k));
    c.height = Math.max(1, Math.round(h * k));
    c.getContext("2d")?.drawImage(img, 0, 0, c.width, c.height);
    texture = new THREE.CanvasTexture(c);
  }
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  const pw = (CARD * w) / Math.max(w, h);
  const ph = (CARD * h) / Math.max(w, h);
  const group = new THREE.Group();
  const sides = [
    new THREE.MeshBasicMaterial({ map: texture, side: THREE.FrontSide }),
    new THREE.MeshBasicMaterial({ map: texture, side: THREE.BackSide, color: 0x4a4a4a }),
  ];
  for (const m of sides) group.add(new THREE.Mesh(new THREE.PlaneGeometry(pw, ph), m));
  const x = pw / 2;
  const y = ph / 2;
  const edge = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-x, -y, 0),
    new THREE.Vector3(x, -y, 0),
    new THREE.Vector3(x, y, 0),
    new THREE.Vector3(-x, y, 0),
  ]);
  group.add(new THREE.LineLoop(edge, new THREE.LineBasicMaterial({ color: accentColor(), transparent: true, opacity: 0.6 })));
  return { group, texture, sides, video };
}

export function initOrbit(canvas: HTMLCanvasElement, onChange: (p: Pose) => void): Orbit {
  const color = accentColor();
  let renderer: THREE.WebGLRenderer | null = null;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "low-power" });
  } catch {
    renderer = null; // no WebGL: the numbers and presets still work
  }
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 1, 0.05, 100);
  /** The shot itself, on a card at the centre: front as shot, back dimmed. */
  let picture: { group: THREE.Group; texture: THREE.Texture; sides: THREE.MeshBasicMaterial[]; video: HTMLVideoElement | null } | null = null;

  const equator = polyline(color, 0.2, true);
  const meridian = polyline(color, 0.14);
  const azArc = polyline(color, 0.7);
  const elArc = polyline(color, 0.7);
  const sight = polyline(color, 0.85);
  const wire = cameraWire(color, 1);
  const ghost = cameraWire(new THREE.Color(1, 1, 1), 0.35);
  scene.add(equator, meridian, azArc, elArc, sight, wire, ghost);

  // Labels float in HTML over the canvas, placed by projecting 3D points.
  const layer = document.createElement("div");
  layer.className = "orbit-labels";
  canvas.parentElement?.appendChild(layer);
  const makeLabel = (cls: string): HTMLSpanElement => {
    const s = document.createElement("span");
    s.className = `orbit-label ${cls}`;
    layer.appendChild(s);
    return s;
  };
  const elLabel = makeLabel("is-accent");
  const azLabel = makeLabel("is-accent");
  const origLabel = makeLabel("");

  let pose: Pose = { ...ORIGINAL };
  let enabled = true;
  let dragging = false;
  let W = 0;
  let H = 0;
  let viewAz = viewAzimuthFor(0);

  function placeLabel(el: HTMLElement, p: THREE.Vector3, text: string, show: boolean): void {
    el.hidden = !show;
    if (!show) return;
    const v = p.clone().project(camera);
    el.textContent = text;
    el.style.transform = `translate(${((v.x + 1) / 2) * W}px, ${((1 - v.y) / 2) * H}px) translate(-50%, -50%)`;
  }

  function draw(): void {
    if (!renderer || W === 0 || H === 0) return;
    const rc = orbitRadius(pose.distance);
    const az = pose.azimuth;
    const el = pose.elevation;
    const pos = toVec(cameraPosition(pose, rc));
    const orig = toVec(cameraPosition(ORIGINAL, orbitRadius(1)));

    // Our viewpoint: on a sphere, VIEW_EL up and ~60° round from the camera.
    const va = viewAz * RAD;
    const ve = VIEW_EL * RAD;
    camera.position.set(Math.sin(va) * Math.cos(ve), Math.sin(ve), Math.cos(va) * Math.cos(ve)).multiplyScalar(VIEW_DISTANCE);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    setPoints(equator, arc(0, 360, (d) => toVec(cameraPosition({ ...pose, azimuth: d, elevation: 0 }, rc)), 96));
    setPoints(meridian, arc(-90, 90, (d) => toVec(cameraPosition({ ...pose, elevation: d }, rc))));
    azArc.visible = Math.round(az) !== 0;
    elArc.visible = Math.round(el) !== 0;
    if (azArc.visible) setPoints(azArc, arc(0, az, (d) => toVec(cameraPosition({ ...pose, azimuth: d, elevation: 0 }, rc))));
    if (elArc.visible) setPoints(elArc, arc(0, el, (d) => toVec(cameraPosition({ ...pose, elevation: d }, rc * 0.6))));
    setPoints(sight, [pos, new THREE.Vector3()]);

    // Wireframe camera aimed at the photo, rolled about its lens axis.
    wire.position.copy(pos);
    wire.quaternion.setFromRotationMatrix(new THREE.Matrix4().lookAt(pos, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)));
    wire.rotateZ(-pose.roll * RAD);
    const moved = Math.round(az) !== 0 || Math.round(el) !== 0;
    ghost.visible = moved;
    ghost.position.copy(orig);
    ghost.quaternion.setFromRotationMatrix(new THREE.Matrix4().lookAt(orig, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)));

    if (picture) {
      // The video element sits in the hidden Frame stage, so push each frame ourselves.
      if (picture.video && picture.video.readyState >= 2) picture.texture.needsUpdate = true;
      picture.sides[0]!.color.setScalar(enabled ? 1 : 0.4);
    }
    for (const obj of [equator, meridian, azArc, elArc, sight, wire, ghost]) {
      (obj.material as THREE.LineBasicMaterial).opacity = (obj.userData.base ??= (obj.material as THREE.LineBasicMaterial).opacity) * (enabled ? 1 : 0.35);
    }
    renderer.render(scene, camera);

    placeLabel(elLabel, toVec(cameraPosition({ ...pose, elevation: el / 2 }, rc * 0.6)), `${Math.round(Math.abs(el))}° ${el > 0 ? "above" : "below"}`, Math.round(el) !== 0);
    placeLabel(
      azLabel,
      toVec(cameraPosition({ ...pose, azimuth: az / 2, elevation: 0 }, rc)),
      `${Math.round(Math.abs(az))}° ${az > 0 ? "right" : "left"}`,
      Math.round(az) !== 0 && Math.abs(el) < 89.5,
    );
    placeLabel(origLabel, orig.clone().add(new THREE.Vector3(0, -0.14, 0)), "original", moved);
  }

  function resize(): void {
    if (!renderer) return;
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    if (W === 0 || H === 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(W, H, false);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
    draw();
  }
  new ResizeObserver(resize).observe(canvas);

  // Keep a playing video moving while on screen.
  let frame = 0;
  const tick = (): void => {
    if (canvas.offsetParent !== null && picture?.video) draw();
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  void frame;

  // Ease the view round to the best angle; never while the user is dragging.
  let easeFrame = 0;
  let settleTimer = 0;
  function settleView(): void {
    cancelAnimationFrame(easeFrame);
    const from = viewAz;
    const delta = angleDelta(from, viewAzimuthFor(pose.azimuth));
    if (Math.abs(delta) < 0.5) return;
    if (reduced) {
      viewAz = from + delta;
      draw();
      return;
    }
    const t0 = performance.now();
    const step = (now: number): void => {
      const t = Math.min(1, (now - t0) / VIEW_EASE_MS);
      viewAz = from + delta * (1 - Math.pow(1 - t, 3));
      draw();
      if (t < 1 && !dragging) easeFrame = requestAnimationFrame(step);
    };
    easeFrame = requestAnimationFrame(step);
  }

  function emit(next: Pose): void {
    pose = clampPose(next);
    draw();
    onChange(pose);
  }

  // Drag to orbit, wheel for distance, arrows/+/- from the keyboard.
  let drag: { x: number; y: number; id: number } | null = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (!enabled) return;
    drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
    dragging = true;
    cancelAnimationFrame(easeFrame);
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add("is-dragging");
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    drag.x = e.clientX;
    drag.y = e.clientY;
    emit({ ...pose, azimuth: pose.azimuth + dx * DRAG_DEG_PER_PX, elevation: pose.elevation - dy * DRAG_DEG_PER_PX });
  });
  const end = (e: PointerEvent): void => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    dragging = false;
    canvas.classList.remove("is-dragging");
    emit({ ...pose, azimuth: Math.round(pose.azimuth), elevation: Math.round(pose.elevation) });
    settleView();
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  canvas.addEventListener(
    "wheel",
    (e) => {
      if (!enabled) return;
      e.preventDefault();
      emit({ ...pose, distance: Math.round(pose.distance * Math.exp(e.deltaY * 0.0012) * 100) / 100 });
    },
    { passive: false },
  );
  canvas.addEventListener("keydown", (e) => {
    if (!enabled) return;
    const step = e.shiftKey ? 10 : 1;
    const moves: Record<string, Partial<Pose>> = {
      ArrowLeft: { azimuth: pose.azimuth - step },
      ArrowRight: { azimuth: pose.azimuth + step },
      ArrowUp: { elevation: pose.elevation + step },
      ArrowDown: { elevation: pose.elevation - step },
      "+": { distance: pose.distance - 0.05 * step },
      "=": { distance: pose.distance - 0.05 * step },
      "-": { distance: pose.distance + 0.05 * step },
    };
    const m = moves[e.key];
    if (!m) return;
    e.preventDefault();
    emit({ ...pose, ...m });
  });
  canvas.addEventListener("keyup", (e) => {
    if (e.key.startsWith("Arrow")) settleView();
  });

  return {
    setPose(p) {
      pose = clampPose(p);
      draw();
      // Sliders fire continuously: swing the view once they pause.
      window.clearTimeout(settleTimer);
      if (!dragging) settleTimer = window.setTimeout(settleView, 220);
    },
    setImage(img, w, h) {
      if (picture) {
        scene.remove(picture.group);
        picture.texture.dispose();
        picture.group.traverse((o) => {
          if (o instanceof THREE.Mesh || o instanceof THREE.Line) {
            o.geometry.dispose();
            (o.material as THREE.Material).dispose();
          }
        });
        picture = null;
      }
      if (img && w > 0 && h > 0) {
        picture = makePicture(img, w, h);
        scene.add(picture.group);
      }
      draw();
    },
    setEnabled(on) {
      enabled = on;
      canvas.tabIndex = on ? 0 : -1;
      draw();
    },
    redraw: draw,
  };
}
