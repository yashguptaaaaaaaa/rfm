/**
 * Faint pixel grid behind the hero with a few accent cells fading in and out.
 * Pauses when off screen; draws once and stops under reduced motion.
 */
const CELL = 18;
const SIZE = 6;
const TICK_MS = 140;

interface Spark {
  x: number;
  y: number;
  life: number;
  max: number;
}

export function initPixels(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const accentRgb = getComputedStyle(document.documentElement).getPropertyValue("--accent-rgb").trim() || "255,255,255";
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let cols = 0;
  let rows = 0;
  let base: Float32Array = new Float32Array(0);
  let sparks: Spark[] = [];
  let running = false;
  let last = 0;

  function resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
    cols = Math.ceil(w / CELL);
    rows = Math.ceil(h / CELL);
    base = new Float32Array(cols * rows);
    for (let i = 0; i < base.length; i++) base[i] = Math.random() < 0.16 ? 0.02 + Math.random() * 0.05 : 0;
    sparks = [];
    draw();
  }

  function draw(): void {
    ctx!.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const a = base[r * cols + c] ?? 0;
        if (a <= 0) continue;
        ctx!.fillStyle = `rgba(255,255,255,${a})`;
        ctx!.fillRect(c * CELL + (CELL - SIZE) / 2, r * CELL + (CELL - SIZE) / 2, SIZE, SIZE);
      }
    }
    for (const s of sparks) {
      const t = s.life / s.max;
      const a = Math.sin(t * Math.PI) * 0.55;
      ctx!.fillStyle = `rgba(${accentRgb},${a.toFixed(3)})`;
      ctx!.fillRect(s.x * CELL + (CELL - SIZE) / 2, s.y * CELL + (CELL - SIZE) / 2, SIZE, SIZE);
    }
  }

  function step(now: number): void {
    if (!running) return;
    if (now - last >= TICK_MS) {
      last = now;
      if (sparks.length < 26 && Math.random() < 0.7) {
        sparks.push({
          x: Math.floor(Math.random() * cols),
          y: Math.floor(Math.random() * rows * 0.7),
          life: 0,
          max: 14 + Math.floor(Math.random() * 18),
        });
      }
      sparks = sparks.filter((s) => ++s.life < s.max);
      draw();
    }
    requestAnimationFrame(step);
  }

  new ResizeObserver(resize).observe(canvas);
  if (reduced) return;

  new IntersectionObserver(([entry]) => {
    const on = entry?.isIntersecting ?? false;
    if (on && !running) {
      running = true;
      requestAnimationFrame(step);
    } else if (!on) {
      running = false;
    }
  }).observe(canvas);
}
