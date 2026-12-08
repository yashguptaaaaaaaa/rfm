/**
 * The desktop app (Electron, reframe/desktop). The user's own muapi key lives
 * only in the app's main process, encrypted on this computer; the page never
 * sees it. Runs go straight from the app to muapi, priced in muapi's dollars.
 */
import { withMedia, type JobPlan, type JobSpec } from "../core/jobs";
import { RunError, type Provider, type RunStatus } from "./provider";

/** What preload.cjs exposes. Every call answers { ok, ... } or { ok: false, error }. */
interface Bridge {
  keyStatus(): Promise<{ hasKey: boolean }>;
  setKey(key: string): Promise<{ ok: boolean; error?: string }>;
  clearKey(): Promise<{ ok: boolean }>;
  balance(): Promise<{ ok: boolean; usd?: number | null; error?: string }>;
  upload(file: File): Promise<{ ok: boolean; url?: string; error?: string }>;
  submit(model: string, input: Record<string, unknown>): Promise<{ ok: boolean; requestId?: string; error?: string }>;
  result(requestId: string): Promise<{ ok: boolean; status?: string; phase?: string; outputs?: string[]; error?: string }>;
  save(url: string, name: string): Promise<{ ok: boolean; path?: string; error?: string }>;
  openExternal(url: string): Promise<void>;
}

declare global {
  interface Window {
    reframeDesktop?: Bridge;
  }
}

export const DESKTOP = import.meta.env.MODE === "desktop";

export function bridge(): Bridge {
  const b = window.reframeDesktop;
  if (!b) throw new RunError("This page isn't running inside the rfm app.");
  return b;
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

export function desktopProvider(onSpent: () => void): Provider {
  return {
    name: "muapi",
    async run(job: { plan: JobPlan; spec: JobSpec }, file: File, onStatus: (s: RunStatus) => void, signal: AbortSignal) {
      const b = bridge();
      onStatus({ phase: "uploading" });
      const up = await b.upload(file);
      if (!up.ok || !up.url) throw new RunError(up.error ?? "Couldn't upload the file to muapi.");
      signal.throwIfAborted();
      onStatus({ phase: "queued" });
      const sub = await b.submit(job.plan.model, withMedia(job.plan, up.url));
      if (!sub.ok || !sub.requestId) throw new RunError(sub.error ?? "muapi didn't accept the job.");
      const isVideo = job.plan.kind.endsWith("video");
      const started = Date.now();
      try {
        for (;;) {
          await wait(isVideo ? 5000 : 2500, signal);
          const r = await b.result(sub.requestId);
          if (!r.ok) throw new RunError(r.error ?? "Couldn't check on the run.");
          const out = r.outputs?.[0];
          if (r.status === "completed" && out) return { url: out, kind: isVideo ? "video" : "image" };
          if (r.status === "failed") throw new RunError(r.error ?? "The model couldn't finish this one.");
          onStatus({ phase: QUEUED.has(r.phase ?? "") ? "queued" : "running" });
          if (Date.now() - started > GIVE_UP_MS) {
            throw new RunError("This is taking unusually long. It may still finish on muapi; check your muapi dashboard.");
          }
        }
      } finally {
        onSpent();
      }
    },
  };
}

export interface KeyEls {
  chip: HTMLButtonElement;
  chipText: HTMLElement;
  dialog: HTMLDialogElement;
  form: HTMLFormElement;
  input: HTMLInputElement;
  save: HTMLButtonElement;
  remove: HTMLButtonElement;
  close: HTMLButtonElement;
  status: HTMLElement;
  msg: HTMLElement;
  link: HTMLAnchorElement;
}

export interface KeyState {
  readonly hasKey: boolean;
  open(): void;
  refresh(): Promise<void>;
}

/** The top-bar chip (muapi balance) and the dialog where the key is pasted. */
export function initKey(els: KeyEls, onChange: () => void): KeyState {
  let hasKey = false;
  let busy = false;

  function message(text: string | null, tone: "ok" | "error" | "plain" = "plain"): void {
    els.msg.hidden = !text;
    els.msg.textContent = text ?? "";
    els.msg.classList.toggle("is-error", tone === "error");
    els.msg.classList.toggle("is-ok", tone === "ok");
  }

  function render(): void {
    els.status.textContent = hasKey
      ? "A key is saved on this computer, encrypted. Paste a new one to replace it."
      : "No key yet. Paste your muapi API key to start.";
    els.remove.hidden = !hasKey;
    els.save.disabled = busy;
    els.remove.disabled = busy;
    els.save.textContent = busy ? "Checking…" : "Save key";
  }

  async function refresh(): Promise<void> {
    const b = bridge();
    hasKey = (await b.keyStatus()).hasKey;
    els.chip.classList.toggle("is-out", !hasKey);
    if (!hasKey) {
      els.chipText.textContent = "Add muapi key";
    } else {
      els.chipText.textContent = "muapi …";
      const bal = await b.balance();
      els.chipText.textContent = bal.ok && typeof bal.usd === "number" ? `muapi $${bal.usd.toFixed(2)}` : "muapi key set";
      els.chip.title = bal.ok ? "Your muapi balance. Click to change the key." : `Couldn't read the balance: ${bal.error ?? "unknown"}`;
    }
    render();
    onChange();
  }

  els.chip.hidden = false;
  els.chip.addEventListener("click", () => state.open());
  els.close.addEventListener("click", () => els.dialog.close());
  els.link.addEventListener("click", (e) => {
    e.preventDefault();
    void bridge().openExternal(els.link.href);
  });

  els.form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const key = els.input.value.trim();
    if (!key) return message("Paste the key first.", "error");
    busy = true;
    message(null);
    render();
    const r = await bridge().setKey(key);
    busy = false;
    els.input.value = "";
    if (r.ok) message("Saved. The key works.", "ok");
    else message(r.error ?? "That key didn't work.", "error");
    await refresh();
  });

  els.remove.addEventListener("click", async () => {
    await bridge().clearKey();
    message("Key removed from this computer.", "ok");
    await refresh();
  });

  const state: KeyState = {
    get hasKey() {
      return hasKey;
    },
    open() {
      message(null);
      render();
      if (!els.dialog.open) els.dialog.showModal();
      els.input.focus();
    },
    refresh,
  };
  return state;
}
