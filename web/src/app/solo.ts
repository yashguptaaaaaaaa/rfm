/**
 * Solo mode (VITE_SOLO=1): the host runs jobs on the server's own muapi key from
 * any device, phone included. One passcode unlocks it; it's remembered on this
 * device until Lock. The server checks it on every call (server/solo.ts).
 */
import { RunError, type Provider, type RunStatus } from "./provider";
import type { JobPlan, JobSpec } from "../core/jobs";

export const SOLO = import.meta.env.VITE_SOLO === "1";

const SLOT = "reframe.soloPass";
/** Vercel caps request bodies near 4.5 MB, so relayed files must stay under this. */
const RELAY_LIMIT = 4 * 1024 * 1024;

export class SoloError extends RunError {
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

function load(): string | null {
  try {
    return localStorage.getItem(SLOT);
  } catch {
    return null;
  }
}

async function call<T>(pass: string, q: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/solo?${q}`, {
    ...init,
    headers: { ...(typeof init.body === "string" ? { "Content-Type": "application/json" } : {}), ...init.headers, "x-rfm-pass": pass },
  });
  let j: Record<string, unknown> = {};
  try {
    j = (await res.json()) as Record<string, unknown>;
  } catch {
    /* not JSON */
  }
  if (!res.ok) throw new SoloError(typeof j.error === "string" ? j.error : `The server said ${res.status}.`, typeof j.code === "string" ? j.code : undefined);
  return j as T;
}

/** Phone photos are often over the relay limit: re-encode as JPEG until one fits. */
async function shrinkImage(file: File): Promise<File> {
  const bmp = await createImageBitmap(file);
  try {
    for (const [maxSide, q] of [[4096, 0.92], [3072, 0.9], [2560, 0.86], [2048, 0.85]] as const) {
      const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas");
      c.width = Math.round(bmp.width * s);
      c.height = Math.round(bmp.height * s);
      c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", q));
      if (blob && blob.size < RELAY_LIMIT) return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
    }
  } finally {
    bmp.close();
  }
  throw new SoloError("This photo is too big to send from here. Try a smaller one.");
}

interface Target {
  method: "PUT" | "POST";
  url: string;
  fields?: Record<string, string>;
  fileUrl: string;
}

async function upload(pass: string, file: File, signal: AbortSignal): Promise<string> {
  const t = await call<Target>(pass, "do=upload", { method: "POST", body: JSON.stringify({ filename: file.name, size: file.size }), signal });
  try {
    let res: Response;
    if (t.method === "POST") {
      const form = new FormData();
      for (const [k, v] of Object.entries(t.fields ?? {})) form.append(k, v);
      form.append("file", file);
      res = await fetch(t.url, { method: "POST", body: form, signal });
    } else {
      res = await fetch(t.url, { method: "PUT", body: file, signal });
    }
    if (!res.ok) throw new SoloError(`Upload failed (${res.status}).`);
    return t.fileUrl;
  } catch (err) {
    if (signal.aborted) throw err;
    // Storage may refuse uploads straight from a browser: send it through our server instead.
    let small = file;
    if (file.size > RELAY_LIMIT) {
      if (!file.type.startsWith("image/")) throw new SoloError("Couldn't upload this video to muapi from here, and it's too big to relay (over 4 MB).");
      small = await shrinkImage(file);
    }
    const r = await call<{ fileUrl: string }>(pass, `do=relay&name=${encodeURIComponent(small.name)}`, {
      method: "PUT",
      body: small,
      headers: { "Content-Type": small.type || "application/octet-stream" },
      signal,
    });
    return r.fileUrl;
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((res, rej) => {
    const t = window.setTimeout(res, ms);
    signal.addEventListener("abort", () => {
      window.clearTimeout(t);
      rej(new DOMException("Cancelled", "AbortError"));
    });
  });
}

const QUEUED = new Set(["queued", "pending", "starting", "submitted"]);
const GIVE_UP_MS = 20 * 60 * 1000;

export interface SoloEls {
  card: HTMLElement;
  form: HTMLFormElement;
  input: HTMLInputElement;
  submit: HTMLButtonElement;
  msg: HTMLElement;
  chip: HTMLButtonElement;
  chipText: HTMLElement;
}

export interface Solo {
  readonly unlocked: boolean;
  provider(onDone: () => void): Provider;
  refresh(): Promise<void>;
  lock(): void;
}

export function initSolo(els: SoloEls, onChange: () => void): Solo {
  let pass = load();

  function message(text: string | null): void {
    els.msg.hidden = !text;
    els.msg.textContent = text ?? "";
  }

  function save(p: string | null): void {
    pass = p;
    try {
      if (p) localStorage.setItem(SLOT, p);
      else localStorage.removeItem(SLOT);
    } catch {
      /* storage blocked: unlocked for this page only */
    }
  }

  async function refresh(): Promise<void> {
    els.chip.hidden = !pass;
    if (pass) {
      els.chipText.textContent = "muapi …";
      try {
        const r = await call<{ balanceUsd: number | null }>(pass, "do=check");
        els.chipText.textContent = typeof r.balanceUsd === "number" ? `muapi $${r.balanceUsd.toFixed(2)}` : "muapi";
      } catch (err) {
        if (err instanceof SoloError && err.code === "PASSCODE") {
          save(null);
          message("The passcode changed. Enter the new one.");
        } else {
          els.chipText.textContent = "muapi ?";
        }
      }
    }
    els.chip.hidden = !pass;
    onChange();
  }

  els.form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const p = els.input.value;
    if (!p) return message("Enter the passcode.");
    els.submit.disabled = true;
    message(null);
    try {
      await call(p, "do=check");
      save(p);
      els.input.value = "";
      await refresh();
    } catch (err) {
      message(err instanceof Error ? err.message : "Couldn't reach the server.");
    } finally {
      els.submit.disabled = false;
    }
  });

  els.chip.title = "Your muapi balance. Click to lock this device.";
  els.chip.addEventListener("click", () => {
    if (window.confirm("Lock rfm on this device? You'll need the passcode again.")) solo.lock();
  });

  const solo: Solo = {
    get unlocked() {
      return pass !== null;
    },
    lock() {
      save(null);
      els.chip.hidden = true;
      onChange();
    },
    refresh,
    provider(onDone) {
      return {
        name: "muapi",
        async run(job: { plan: JobPlan; spec: JobSpec }, file: File, onStatus: (s: RunStatus) => void, signal: AbortSignal) {
          const p = pass;
          if (!p) throw new SoloError("Locked. Enter the passcode.", "PASSCODE");
          onStatus({ phase: "uploading" });
          const mediaUrl = await upload(p, file, signal);
          onStatus({ phase: "queued" });
          const { requestId } = await call<{ requestId: string }>(p, "do=submit", {
            method: "POST",
            body: JSON.stringify({ spec: job.spec, mediaUrl }),
            signal,
          });
          const isVideo = job.plan.kind.endsWith("video");
          const started = Date.now();
          try {
            for (;;) {
              await wait(isVideo ? 5000 : 2500, signal);
              const r = await call<{ status: string; phase?: string; outputUrl?: string | null; error?: string | null }>(
                p,
                `do=poll&id=${encodeURIComponent(requestId)}`,
                { signal },
              );
              if (r.status === "completed" && r.outputUrl) return { url: r.outputUrl, kind: isVideo ? "video" : "image" };
              if (r.status === "failed") throw new SoloError(r.error ?? "The model couldn't finish this one.");
              onStatus({ phase: QUEUED.has(r.phase ?? "") ? "queued" : "running" });
              if (Date.now() - started > GIVE_UP_MS) throw new SoloError("This is taking unusually long. It may still finish on muapi.");
            }
          } finally {
            onDone();
          }
        },
      };
    },
  };
  return solo;
}
