/**
 * Runs a planned job. The real provider (our server, which holds the muapi key
 * and the free-credit pool) arrives with sign-in. The fake provider (?fake in
 * the URL) answers locally for testing: free, nothing leaves the page.
 */
import type { JobPlan, JobSpec } from "../core/jobs";

export type Phase = "preparing" | "uploading" | "queued" | "running";
export interface RunStatus {
  phase: Phase;
  position?: number;
}
export interface RunResult {
  url: string;
  kind: "image" | "video";
}

export interface Provider {
  readonly name: string;
  run(job: { plan: JobPlan; spec: JobSpec }, file: File, onStatus: (s: RunStatus) => void, signal: AbortSignal): Promise<RunResult>;
}

export class RunError extends Error {}

export function describeError(err: unknown): string {
  if (err instanceof DOMException && err.name === "AbortError") return "Cancelled.";
  if (err instanceof RunError) return err.message;
  if (err instanceof TypeError) return "Couldn't reach the server. Check your connection and Send again.";
  return err instanceof Error ? err.message : "Something went wrong.";
}

/* ---------- fake provider, for testing the flow without spending money ---------- */

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((res, rej) => {
    const t = window.setTimeout(res, ms);
    signal.addEventListener("abort", () => {
      window.clearTimeout(t);
      rej(new DOMException("Cancelled", "AbortError"));
    });
  });
}

function ratioOf(id: unknown): number | null {
  const [a, b] = String(id ?? "").split(":").map(Number);
  return a && b ? a / b : null;
}

async function fakeImage(plan: JobPlan, file: File): Promise<string> {
  const bmp = await createImageBitmap(file);
  const c = document.createElement("canvas");
  const g = c.getContext("2d")!;
  const src = bmp.width / bmp.height;
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const w = bmp.width * scale;
  const h = bmp.height * scale;
  const target = ratioOf(plan.input.aspect_ratio);
  if (plan.kind === "expand-image" && target) {
    // Centred expand, like the real model: grow one side to the target ratio.
    c.width = Math.round(target > src ? h * target : w);
    c.height = Math.round(target > src ? h : w / target);
    g.filter = "blur(30px) saturate(1.2)";
    g.drawImage(bmp, -40, -40, c.width + 80, c.height + 80);
    g.filter = "none";
    g.drawImage(bmp, (c.width - w) / 2, (c.height - h) / 2, w, h);
  } else {
    c.width = Math.round(w);
    c.height = Math.round(h);
    g.translate(c.width / 2, c.height / 2);
    g.rotate((Number(plan.input.rotate_right_left ?? 0) * -0.05 * Math.PI) / 180);
    g.drawImage(bmp, -c.width / 2, -c.height / 2, c.width, c.height);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = "rgba(89,216,255,.18)";
    g.fillRect(0, 0, c.width, c.height);
  }
  bmp.close();
  g.fillStyle = "#fff";
  g.font = `bold ${Math.round(c.width / 18)}px sans-serif`;
  g.fillText("FAKE RESULT", c.width * 0.05, c.height * 0.95);
  const blob = await new Promise<Blob>((res) => c.toBlob((b) => res(b!), "image/png"));
  return URL.createObjectURL(blob);
}

export function fakeProvider(): Provider {
  return {
    name: "fake",
    async run({ plan }, file, onStatus, signal) {
      onStatus({ phase: "preparing" });
      await wait(300, signal);
      onStatus({ phase: "uploading" });
      await wait(700, signal);
      onStatus({ phase: "queued", position: 1 });
      await wait(700, signal);
      onStatus({ phase: "running" });
      await wait(1500, signal);
      if (plan.kind === "expand-video" || plan.kind === "angle-video") return { url: URL.createObjectURL(file), kind: "video" };
      return { url: await fakeImage(plan, file), kind: "image" };
    },
  };
}
