/**
 * Landing-page demo, as cyan depth-map point clouds.
 * Frame mode: a man running; pick a ratio and the frame grows around him while
 * the generated area streams in.
 * Angle mode: the Vitruvian Man. Pick a camera preset, or drag to move the white wireframe camera
 * around the figure; a viewfinder in the corner shows the shot from there.
 * Animation runs only while the demo is on screen; reduced motion gets one still frame.
 */
import * as THREE from "three";
import { vitruvian } from "./fx/vitruvian";
import { createRunner } from "./fx/runner";
import { accentColor, cloudGeometry, cloudMaterial } from "./fx/cloud-material";
import { computeExpand } from "./core/frame";
import { describePose, type Pose } from "./core/camera";

interface Ratio {
  label: string;
  value: number;
}

const RATIOS: Ratio[] = [
  { label: "9:16", value: 9 / 16 },
  { label: "4:5", value: 4 / 5 },
  { label: "1:1", value: 1 },
  { label: "16:9", value: 16 / 9 },
  { label: "21:9", value: 21 / 9 },
  { label: "2.39", value: 2.39 },
];

interface Shot {
  label: string;
  pose: Pose;
}

const SHOTS: Shot[] = [
  { label: "Eye level", pose: { azimuth: 0, elevation: 0, roll: 0, distance: 1 } },
  { label: "47° high", pose: { azimuth: 32, elevation: 47, roll: 0, distance: 1 } },
  { label: "Top down", pose: { azimuth: 0, elevation: 88, roll: 0, distance: 1 } },
  { label: "Left side", pose: { azimuth: -90, elevation: 0, roll: 0, distance: 1 } },
  { label: "Low ¾", pose: { azimuth: 45, elevation: -25, roll: 0, distance: 1 } },
];

const SOURCE_RATIO = 16 / 9;
const SOURCE_PX = { w: 1920, h: 1080 };
const AUTO_CYCLE_MS = 3600;
const RAD = Math.PI / 180;

export interface FrameSize {
  frameW: number;
  frameH: number;
  origW: number;
  origH: number;
}

/**
 * Fit a centred expand into the stage: the original keeps its ratio and one
 * full dimension; the frame grows in the other to reach the target ratio.
 */
export function fitFrame(stageW: number, stageH: number, target: number, source = SOURCE_RATIO): FrameSize {
  const unitOrigW = source;
  const unitFrameW = target >= source ? target : source;
  const unitFrameH = target >= source ? 1 : source / target;
  const scale = Math.min(stageW / unitFrameW, stageH / unitFrameH);
  return { frameW: unitFrameW * scale, frameH: unitFrameH * scale, origW: unitOrigW * scale, origH: scale };
}

/** A small wireframe camera: a frustum pointing down -z from the origin. */
/** Degrees to the range -180..180. */
const wrap = (d: number): number => ((((d + 180) % 360) + 360) % 360) - 180;

function cameraWire(color: THREE.Color): THREE.LineSegments {
  const w = 0.07;
  const h = 0.05;
  const d = 0.11;
  const v = [
    [0, 0, 0], [-w, -h, -d], [0, 0, 0], [w, -h, -d], [0, 0, 0], [w, h, -d], [0, 0, 0], [-w, h, -d],
    [-w, -h, -d], [w, -h, -d], [w, -h, -d], [w, h, -d], [w, h, -d], [-w, h, -d], [-w, h, -d], [-w, -h, -d],
    [-0.025, h + 0.006, -d], [0, h + 0.035, -d], [0, h + 0.035, -d], [0.025, h + 0.006, -d],
  ].flat();
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(v, 3));
  return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95 }));
}

/** The orbit ring and a sight line, as faint lines. */
function ring(color: THREE.Color, radius: number): THREE.LineLoop {
  const pts: number[] = [];
  for (let i = 0; i < 128; i++) {
    const a = (i / 128) * Math.PI * 2;
    pts.push(Math.sin(a) * radius, 0, Math.cos(a) * radius);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  return new THREE.LineLoop(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.22 }));
}

export function initHeroDemo(root: HTMLElement): void {
  const chips = root.querySelector<HTMLElement>(".chips");
  const stage = root.querySelector<HTMLElement>(".stage");
  const frame = root.querySelector<HTMLElement>(".frame");
  const canvas = root.querySelector<HTMLCanvasElement>("canvas.cloud");
  const readout = root.querySelector<HTMLElement>(".stage-readout");
  const sizeTag = root.querySelector<HTMLElement>(".frame-size");
  const tabs = [...root.querySelectorAll<HTMLButtonElement>(".seg-btn")];
  if (!chips || !stage || !frame || !canvas || !readout || !sizeTag || tabs.length < 2) return;

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, powerPreference: "low-power" });
  } catch {
    stage.classList.add("no-webgl"); // the frame and labels still work without the cloud
    renderer = null as unknown as THREE.WebGLRenderer;
  }
  const color = accentColor();
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 5000);
  camera.position.set(0, 0, 1000);

  // The figure lives in a group: scaled to the original's height, turned in Angle mode.
  const group = new THREE.Group();
  scene.add(group);
  const material = cloudMaterial(color);
  // Frame mode: a man running, so something moves inside the shot while the frame
  // changes. Seen side-on from a little above, the floor sliding under him.
  const runner = createRunner(material);
  const runnerView = new THREE.Group();
  runnerView.position.y = -0.5; // centre him (feet at 0, crown near 1) on the group origin
  runnerView.rotation.x = 0.2;
  runner.object.rotation.y = Math.PI / 2 - 0.22; // facing right, turned a little toward us
  runnerView.add(runner.object, runner.backdrop);
  group.add(runnerView);
  const points = runnerView;
  // Angle mode keeps the Vitruvian Man, in one pose, in 3D.
  let angleFigure: THREE.Points | null = null;
  function showFigure(): void {
    if (mode === "angle" && !angleFigure) {
      angleFigure = new THREE.Points(cloudGeometry(vitruvian(1490, 26000, { poses: "square", construction: false, stage: "3d" })), material);
      angleFigure.position.y = -0.56;
      group.add(angleFigure);
    }
    points.visible = mode === "frame";
    if (angleFigure) angleFigure.visible = mode === "angle";
  }
  const orbitRing = ring(color, 0.95);
  // The camera is white so it stands apart from the cyan figure.
  const white = new THREE.Color(0xffffff);
  const wire = cameraWire(white);
  const sight = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
    new THREE.LineBasicMaterial({ color: white, transparent: true, opacity: 0.35 }),
  );
  group.add(orbitRing, wire, sight);

  // Viewfinder: the figure as the white camera sees it (16:9, like the source shot).
  const viewCam = new THREE.PerspectiveCamera(30, 16 / 9, 1, 100000);
  const finder = document.createElement("div");
  finder.className = "finder";
  finder.innerHTML = '<span class="finder-label">new shot</span><i class="finder-corner tl"></i><i class="finder-corner tr"></i><i class="finder-corner bl"></i><i class="finder-corner br"></i>';
  finder.setAttribute("aria-hidden", "true");
  stage.appendChild(finder);
  const tmp = new THREE.Vector3();
  const centre = new THREE.Vector3();

  function drawFinder(): void {
    const fw = finder.offsetWidth;
    const fh = finder.offsetHeight;
    if (!fw || !fh) return;
    const x = finder.offsetLeft;
    const y = H - finder.offsetTop - fh; // WebGL counts from the bottom
    // Same direction as the wire camera, pulled back so the whole figure fits.
    group.getWorldPosition(centre);
    wire.getWorldPosition(tmp);
    const dir = tmp.sub(centre).normalize();
    const dist = cur.scale * 2.05;
    viewCam.position.copy(centre).addScaledVector(dir, dist);
    viewCam.up.set(0, 1, 0);
    if (Math.abs(dir.y) > 0.98) viewCam.up.set(0, 0, -1); // straight down: keep the frame upright
    viewCam.lookAt(centre);
    viewCam.aspect = fw / fh;
    viewCam.updateProjectionMatrix();
    const u = material.uniforms;
    const size = u.uSize!.value as number;
    const depth = (u.uDepth!.value as THREE.Vector2).clone();
    u.uSize!.value = 1.15;
    (u.uDepth!.value as THREE.Vector2).set(-dist, cur.scale * 0.16);
    orbitRing.visible = wire.visible = sight.visible = false;
    renderer.setScissorTest(true);
    renderer.setScissor(x, y, fw, fh);
    renderer.setViewport(x, y, fw, fh);
    renderer.setClearColor(0x0b0b0c, 1);
    renderer.clear();
    renderer.render(scene, viewCam);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, W, H);
    renderer.setClearColor(0x000000, 0);
    orbitRing.visible = wire.visible = sight.visible = true;
    u.uSize!.value = size;
    (u.uDepth!.value as THREE.Vector2).copy(depth);
  }

  let mode: "frame" | "angle" = "frame";
  let ratioIdx = 0;
  let shotIdx = 1;
  let userPicked = false;
  let visible = true;
  let timer: number | undefined;
  let since = 99;
  let W = 0;
  let H = 0;
  // Animated values (current) eased toward targets.
  const cur = { fw: 0, fh: 0, ow: 0, oh: 0, viewAz: -30, viewEl: 14, scale: 0 };
  const tgt = { ...cur };
  const pose = { az: SHOTS[1]!.pose.azimuth, el: SHOTS[1]!.pose.elevation };
  const poseTgt = { ...pose };
  let first = true;

  function renderChips(): void {
    chips!.replaceChildren(
      ...(mode === "frame" ? RATIOS.map((r) => r.label) : SHOTS.map((s) => s.label)).map((label, i) => {
        const b = document.createElement("button");
        b.className = "chip";
        b.type = "button";
        b.setAttribute("role", "radio");
        b.textContent = label;
        b.setAttribute("aria-checked", String(i === (mode === "frame" ? ratioIdx : shotIdx)));
        b.addEventListener("click", () => {
          userPicked = true;
          stopCycle();
          select(i);
        });
        return b;
      }),
    );
  }

  function targets(): void {
    W = stage!.clientWidth;
    H = stage!.clientHeight;
    const pad = W < 600 ? 28 : 48;
    const ratio = RATIOS[ratioIdx]!;
    const s = fitFrame(W - pad * 2, H - pad * 2 - 18, ratio.value);
    tgt.fw = s.frameW;
    tgt.fh = s.frameH;
    tgt.ow = s.origW;
    tgt.oh = s.origH;
    tgt.scale = mode === "frame" ? s.origH * 0.82 : Math.min(W, H) * 0.56;
    if (mode === "frame") {
      tgt.viewAz = 0;
      tgt.viewEl = 0;
      return;
    }
    tgt.viewEl = 16;
    if (shotIdx < 0) return; // dragged freely: the camera stays where it was put
    const shot = SHOTS[shotIdx]!.pose;
    // Swing the view so the camera never sits between us and the figure.
    tgt.viewAz = shot.azimuth >= -30 ? shot.azimuth - 60 : shot.azimuth + 60;
    poseTgt.az = shot.azimuth;
    poseTgt.el = shot.elevation;
  }

  function select(i: number): void {
    if (mode === "frame") {
      ratioIdx = i;
      since = 0; // the generated area streams in again
    } else {
      shotIdx = i;
      poseTgt.az = wrap(poseTgt.az);
      pose.az = poseTgt.az + wrap(pose.az - poseTgt.az);
    }
    [...chips!.children].forEach((c, j) => c.setAttribute("aria-checked", String(j === i)));
    targets();
    updateLabels();
  }

  function setMode(next: "frame" | "angle"): void {
    mode = next;
    tabs.forEach((t, i) => {
      const on = (i === 0) === (mode === "frame");
      t.classList.toggle("is-on", on);
      t.setAttribute("aria-selected", String(on));
    });
    root.classList.toggle("is-angle", mode === "angle");
    showFigure();
    renderChips();
    since = 0;
    targets();
    updateLabels();
  }

  function updateLabels(): void {
    if (mode === "frame") {
      const r = RATIOS[ratioIdx]!;
      const e = computeExpand(SOURCE_PX.w, SOURCE_PX.h, r.value);
      sizeTag!.textContent = `${e.outW} × ${e.outH}`;
      frame!.classList.toggle("is-native", e.noop);
      readout!.innerHTML = `<b>1920 × 1080</b> · 16:9 <span class="arrow">→</span> <b>${e.outW} × ${e.outH}</b> · ${r.label}`;
    } else {
      const p: Pose = { azimuth: Math.round(wrap(poseTgt.az)), elevation: Math.round(poseTgt.el), roll: 0, distance: 1 };
      readout!.innerHTML = `camera <span class="arrow">→</span> <b>${describePose(p)}</b> <span class="hint">· drag to move it</span>`;
    }
  }

  function applyFrame(): void {
    frame!.style.setProperty("--fw", `${cur.fw}px`);
    frame!.style.setProperty("--fh", `${cur.fh}px`);
    frame!.style.setProperty("--ow", `${cur.ow}px`);
    frame!.style.setProperty("--oh", `${cur.oh}px`);
  }

  function resize(): void {
    if (!renderer) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(stage!.clientWidth, stage!.clientHeight, false);
    material.uniforms.uPx!.value = dpr;
    targets();
    if (first) {
      Object.assign(cur, tgt);
      first = false;
    }
  }

  let last = performance.now();
  let running = false;

  function draw(now: number): void {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    since += dt;
    const k = reduced ? 1 : 1 - Math.exp(-dt * 7);
    for (const key of Object.keys(cur) as (keyof typeof cur)[]) cur[key] += (tgt[key] - cur[key]) * k;
    pose.az += (poseTgt.az - pose.az) * k;
    pose.el += (poseTgt.el - pose.el) * k;
    applyFrame();
    if (!renderer) return;

    camera.left = -W / 2;
    camera.right = W / 2;
    camera.top = H / 2;
    camera.bottom = -H / 2;
    camera.updateProjectionMatrix();

    const time = now / 1000;
    const u = material.uniforms;
    u.uTime!.value = reduced ? 0 : time;
    u.uSince!.value = reduced ? 99 : since;
    const yOffset = 9; // keep clear of the readout line
    group.position.set(0, yOffset, 0);
    group.scale.setScalar(cur.scale);
    group.rotation.set(cur.viewEl * RAD, -cur.viewAz * RAD, 0);

    if (mode === "frame") {
      u.uRects!.value = 1;
      // Smaller points when he's drawn small, or they pile up into a white silhouette.
      u.uSize!.value = 1.6 * Math.max(0.5, Math.min(1, Math.sqrt(cur.scale / 240)));
      u.uSway!.value = 0;
      if (!reduced) runner.update(time);
      const ox = cur.ow / 2;
      const oy = cur.oh / 2;
      const fx = cur.fw / 2;
      const fy = cur.fh / 2;
      (u.uOrig!.value as THREE.Vector4).set(-ox, -oy + yOffset, ox, oy + yOffset);
      (u.uFrame!.value as THREE.Vector4).set(-fx, -fy + yOffset, fx, fy + yOffset);
      orbitRing.visible = wire.visible = sight.visible = false;
    } else {
      u.uRects!.value = 0;
      u.uSize!.value = 1.8;
      u.uSway!.value = reduced ? 0 : Math.sin(time * 0.3) * 0.06;
      orbitRing.visible = wire.visible = sight.visible = true;
      // Camera on a sphere around the figure's centre, aimed at it.
      const r = 0.95;
      const az = pose.az * RAD;
      const el = pose.el * RAD;
      const p = new THREE.Vector3(r * Math.sin(az) * Math.cos(el), r * Math.sin(el), r * Math.cos(az) * Math.cos(el));
      wire.position.copy(p);
      // Matrix4.lookAt points the object's -z (the frustum's direction) at the figure.
      wire.quaternion.copy(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(p, new THREE.Vector3(), new THREE.Vector3(0, 1, 0))));
      const pos = sight.geometry.getAttribute("position") as THREE.BufferAttribute;
      pos.setXYZ(1, p.x, p.y, p.z);
      pos.needsUpdate = true;
    }
    // Depth map: brightness from distance to the viewer, centred on the figure.
    u.uDepth!.value.set(-1000, cur.scale * 0.16);
    renderer.render(scene, camera);
    if (mode === "angle") drawFinder();
  }

  function loop(now: number): void {
    if (!running) return;
    draw(now);
    requestAnimationFrame(loop);
  }

  function start(): void {
    if (running || reduced) return;
    running = true;
    last = performance.now();
    requestAnimationFrame(loop);
  }
  function stop(): void {
    running = false;
  }

  function stopCycle(): void {
    if (timer !== undefined) window.clearInterval(timer);
    timer = undefined;
  }
  function startCycle(): void {
    if (userPicked || reduced || !visible || timer !== undefined) return;
    timer = window.setInterval(() => {
      const n = mode === "frame" ? RATIOS.length : SHOTS.length;
      select(((mode === "frame" ? ratioIdx : shotIdx) + 1) % n);
    }, AUTO_CYCLE_MS);
  }

  // Drag to move the camera around the figure (Angle mode only). Horizontal is
  // azimuth, vertical is height. On touch, vertical swipes still scroll the page.
  let drag: { x: number; y: number; az: number; el: number; id: number } | null = null;
  stage.addEventListener("pointerdown", (e) => {
    if (mode !== "angle" || e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, az: poseTgt.az, el: poseTgt.el, id: e.pointerId };
    stage.setPointerCapture(e.pointerId);
    stage.classList.add("is-dragging");
    userPicked = true;
    stopCycle();
  });
  stage.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const k = 300 / Math.max(240, Math.min(W, H)); // degrees per pixel, roughly a half turn across the stage
    poseTgt.az = drag.az + (e.clientX - drag.x) * k;
    if (e.pointerType !== "touch") poseTgt.el = Math.max(-60, Math.min(88, drag.el - (e.clientY - drag.y) * k));
    if (shotIdx !== -1) {
      shotIdx = -1;
      [...chips.children].forEach((c) => c.setAttribute("aria-checked", "false"));
    }
    updateLabels();
    if (!running) draw(performance.now());
  });
  const endDrag = (e: PointerEvent): void => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    stage.classList.remove("is-dragging");
  };
  stage.addEventListener("pointerup", endDrag);
  stage.addEventListener("pointercancel", endDrag);

  tabs[0]!.addEventListener("click", () => setMode("frame"));
  tabs[1]!.addEventListener("click", () => setMode("angle"));

  new ResizeObserver(() => {
    resize();
    if (reduced || !running) draw(performance.now());
  }).observe(stage);

  new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? false;
    if (visible) {
      start();
      startCycle();
    } else {
      stop();
      stopCycle();
    }
  }).observe(root);

  showFigure();
  renderChips();
  resize();
  updateLabels();
  draw(performance.now());
}
