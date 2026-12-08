/**
 * Live Frame preview: the original placed on the expanded canvas, scaled to fit.
 * The area to be generated is a cyan point field (WebGL, underneath the frame)
 * that streams outward from the photo's edges whenever the ratio changes.
 */
import * as THREE from "three";
import type { Expand } from "../core/frame";
import type { LoadedMedia } from "./media";
import { accentColor, cloudGeometry, cloudMaterial } from "../fx/cloud-material";

export interface StageEls {
  stage: HTMLElement;
  frame: HTMLElement;
  media: HTMLElement;
  ghost: HTMLElement;
}

export interface Stage {
  show(m: LoadedMedia): void;
  render(e: Expand, srcW: number, srcH: number, animate: boolean): void;
  /** Whether the original can be dragged to another spot, and the words on its tag. */
  setMovable(on: boolean, tag: string): void;
}

/** Dragging snaps to the edges and the centre within this many screen px. */
const SNAP_PX = 7;

/** Space kept clear under the frame for the readout line. */
const READOUT_SPACE = 40;
/** The field covers this many px each way from the stage centre. */
const FIELD_HALF = 1400;
const FIELD_STEP = 5;

/** A jittered grid of points with gentle density waves, in stage pixels. */
function field(): { positions: Float32Array; kinds: Float32Array; count: number } {
  const pos: number[] = [];
  let a = 4242;
  const r = (): number => {
    a = (a * 16807) % 2147483647;
    return a / 2147483647;
  };
  for (let y = -FIELD_HALF; y <= FIELD_HALF; y += FIELD_STEP) {
    for (let x = -FIELD_HALF; x <= FIELD_HALF; x += FIELD_STEP) {
      const wave = 0.55 + 0.45 * Math.sin(x * 0.011 + Math.sin(y * 0.007) * 2) * Math.cos(y * 0.009);
      if (r() > wave) continue;
      pos.push(x + (r() - 0.5) * FIELD_STEP, y + (r() - 0.5) * FIELD_STEP, (r() - 0.5) * 40);
    }
  }
  const count = pos.length / 3;
  return { positions: new Float32Array(pos), kinds: new Float32Array(count).fill(2), count };
}

export function initStage(els: StageEls, onPlace: (x: number, y: number) => void): Stage {
  let last: { e: Expand; w: number; h: number } | null = null;
  let movable = false;

  /** Where the original sits now, 0..1 per axis. */
  function placed(): { x: number; y: number } {
    if (!last) return { x: 0.5, y: 0.5 };
    const { e, w, h } = last;
    return { x: e.outW > w ? e.offsetX / (e.outW - w) : 0.5, y: e.outH > h ? e.offsetY / (e.outH - h) : 0.5 };
  }

  function snapped(v: number, room: number): number {
    const c = Math.min(1, Math.max(0, v));
    for (const stop of [0, 0.5, 1]) if (Math.abs(c - stop) * room <= SNAP_PX) return stop;
    return c;
  }

  // Drag the original to choose which side gets generated.
  let drag: { px: number; py: number; x: number; y: number } | null = null;
  els.media.addEventListener("pointerdown", (ev) => {
    if (!movable || ev.button !== 0) return;
    ev.preventDefault();
    drag = { px: ev.clientX, py: ev.clientY, ...placed() };
    els.media.setPointerCapture(ev.pointerId);
    els.media.classList.add("is-dragging");
  });
  els.media.addEventListener("pointermove", (ev) => {
    if (!drag || !movable) return;
    const roomX = els.frame.clientWidth - els.media.offsetWidth;
    const roomY = els.frame.clientHeight - els.media.offsetHeight;
    onPlace(
      roomX > 1 ? snapped(drag.x + (ev.clientX - drag.px) / roomX, roomX) : 0.5,
      roomY > 1 ? snapped(drag.y + (ev.clientY - drag.py) / roomY, roomY) : 0.5,
    );
  });
  const endDrag = (): void => {
    drag = null;
    els.media.classList.remove("is-dragging");
  };
  els.media.addEventListener("pointerup", endDrag);
  els.media.addEventListener("pointercancel", endDrag);
  els.media.addEventListener("keydown", (ev) => {
    const step: Record<string, [number, number]> = { ArrowLeft: [-0.05, 0], ArrowRight: [0.05, 0], ArrowUp: [0, -0.05], ArrowDown: [0, 0.05] };
    const d = step[ev.key];
    if (!d || !movable) return;
    ev.preventDefault();
    const p = placed();
    onPlace(Math.min(1, Math.max(0, p.x + d[0])), Math.min(1, Math.max(0, p.y + d[1])));
  });

  // WebGL point field under the frame. Without WebGL the frame still works.
  const canvas = document.createElement("canvas");
  canvas.className = "stage-field";
  canvas.setAttribute("aria-hidden", "true");
  els.stage.prepend(canvas);
  let renderer: THREE.WebGLRenderer | null = null;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, powerPreference: "low-power" });
  } catch {
    renderer = null;
  }
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 5000);
  camera.position.set(0, 0, 1000);
  const material = cloudMaterial(accentColor());
  material.uniforms.uRects!.value = 1;
  material.uniforms.uSize!.value = 3.2;
  material.uniforms.uDepth!.value.set(-1000, 30);
  scene.add(new THREE.Points(cloudGeometry(field()), material));
  let since = 99;
  let lastT = performance.now();

  function rectIn(el: HTMLElement, host: DOMRect, cx: number, cy: number): THREE.Vector4 {
    const r = el.getBoundingClientRect();
    // Stage pixels, origin at the stage centre, y up.
    return new THREE.Vector4(r.left - host.left - cx, cy - (r.bottom - host.top), r.right - host.left - cx, cy - (r.top - host.top));
  }

  function draw(now: number): void {
    if (!renderer || !last || els.stage.hidden) return;
    const host = els.stage.getBoundingClientRect();
    const W = host.width;
    const H = host.height;
    if (W === 0 || H === 0) return;
    since += Math.min(0.05, (now - lastT) / 1000);
    lastT = now;
    camera.left = -W / 2;
    camera.right = W / 2;
    camera.top = H / 2;
    camera.bottom = -H / 2;
    camera.updateProjectionMatrix();
    const u = material.uniforms;
    u.uTime!.value = reduced ? 0 : now / 1000;
    u.uSince!.value = reduced ? 99 : since;
    u.uFrame!.value = rectIn(els.frame, host, W / 2, H / 2);
    u.uOrig!.value = rectIn(els.media, host, W / 2, H / 2);
    renderer.render(scene, camera);
  }

  function resize(): void {
    if (!renderer) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(els.stage.clientWidth, els.stage.clientHeight, false);
    material.uniforms.uPx!.value = dpr;
  }

  const loop = (now: number): void => {
    if (els.stage.offsetParent !== null) draw(now);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);

  function apply(animate: boolean): void {
    if (!last) return;
    const { e, w, h } = last;
    const pad = els.stage.clientWidth < 600 ? 20 : 40;
    const availW = els.stage.clientWidth - pad * 2;
    // Videos also have the clip bar above the readout.
    const bottom = els.stage.classList.contains("has-clip") ? READOUT_SPACE + 52 : READOUT_SPACE;
    const availH = els.stage.clientHeight - pad - Math.max(pad, bottom);
    const s = Math.max(0, Math.min(availW / e.outW, availH / e.outH));
    const f = els.frame;
    if (!animate) f.classList.add("no-anim");
    f.style.setProperty("--fw", `${e.outW * s}px`);
    f.style.setProperty("--fh", `${e.outH * s}px`);
    f.style.setProperty("--ow", `${w * s}px`);
    f.style.setProperty("--oh", `${h * s}px`);
    f.style.setProperty("--ox", `${e.offsetX * s}px`);
    f.style.setProperty("--oy", `${e.offsetY * s}px`);
    // Keep the frame centred in the space above the readout.
    f.style.top = `${pad + availH / 2}px`;
    f.classList.toggle("is-noop", e.noop);
    // Put the "generated" label in a strip that is actually generated.
    const side = e.offsetY > 0 ? "top" : e.offsetX > 0 ? "left" : e.outH > h ? "bottom" : "right";
    f.dataset.gen = side;
    if (animate) since = 0; // stream the generated area in again
    if (!animate) requestAnimationFrame(() => f.classList.remove("no-anim"));
  }

  new ResizeObserver(() => {
    resize();
    apply(false);
  }).observe(els.stage);
  resize();

  return {
    setMovable(on, tag) {
      movable = on;
      els.media.classList.toggle("is-movable", on);
      els.media.tabIndex = on ? 0 : -1;
      if (on) els.media.setAttribute("aria-label", "Your photo. Drag it, or use the arrow keys, to choose where new area is generated.");
      else els.media.removeAttribute("aria-label");
      const t = els.frame.querySelector(".tag-orig");
      if (t) t.textContent = tag;
    },
    show(m) {
      els.media.replaceChildren(m.element);
      els.ghost.replaceChildren(); // the blurred stretch hint is replaced by the point field
      last = null;
      since = 0;
    },
    render(e, w, h, animate) {
      const first = last === null;
      last = { e, w, h };
      if (first) since = 0;
      apply(animate && !first);
    },
  };
}
