/** Shows one finished generation next to what it was made from, with Download. */

export type Kind = "image" | "video";

/** One generation of this session. Kept until the page is reloaded. */
export interface Generation {
  id: number;
  mode: "frame" | "angle";
  /** A still preview of a video job (made from one frame), not the full video. */
  preview: boolean;
  url: string;
  kind: Kind;
  before: { url: string; kind: Kind };
  /** File name without extension. */
  fileName: string;
  modelName: string;
  /** Short words for the history list, e.g. "Frame · 9:16". */
  label: string;
}

export interface ResultEls {
  root: HTMLElement;
  view: HTMLElement;
  meta: HTMLElement;
  showResult: HTMLButtonElement;
  showBefore: HTMLButtonElement;
  close: HTMLButtonElement;
  download: HTMLButtonElement;
}

export interface ResultView {
  show(g: Generation): void;
  hide(): void;
  readonly current: Generation | null;
  readonly open: boolean;
}

function mediaEl(kind: Kind, url: string): HTMLImageElement | HTMLVideoElement {
  if (kind === "image") {
    const img = new Image();
    img.alt = "";
    img.src = url;
    return img;
  }
  const v = document.createElement("video");
  v.src = url;
  v.controls = true;
  v.loop = true;
  v.muted = true;
  v.playsInline = true;
  v.autoplay = true;
  return v;
}

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "video/mp4": "mp4", "video/webm": "webm" };

/** The desktop app saves through a Save dialog in the main process (no CORS, real file path). */
export type SaveFn = (url: string, fileName: string) => Promise<{ ok: boolean; path?: string; error?: string }>;

/** Save a generation to disk. Returns a line for the user when there's something to say. */
export async function downloadGeneration(g: Generation, save?: SaveFn): Promise<string | null> {
  if (save) {
    const r = await save(g.url, g.fileName);
    if (r.ok && r.path) return `Saved to ${r.path}`;
    return r.ok ? null : (r.error ?? "Couldn't save the file.");
  }
  try {
    const res = await fetch(g.url);
    if (!res.ok) throw new Error(String(res.status));
    const blob = await res.blob();
    const ext = EXT[blob.type] ?? (g.kind === "video" ? "mp4" : "png");
    const a = document.createElement("a");
    const href = URL.createObjectURL(blob);
    a.href = href;
    a.download = `${g.fileName}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(href), 10000);
  } catch {
    // The file host may not allow fetching from here; open it so the user can save it.
    window.open(g.url, "_blank", "noopener");
  }
  return null;
}

export function initResult(els: ResultEls, onClose: () => void, save?: SaveFn): ResultView {
  let current: Generation | null = null;
  let resultEl: HTMLImageElement | HTMLVideoElement | null = null;
  let beforeEl: HTMLImageElement | HTMLVideoElement | null = null;

  function select(which: "result" | "before"): void {
    const on = which === "result";
    els.showResult.classList.toggle("is-on", on);
    els.showBefore.classList.toggle("is-on", !on);
    els.showResult.setAttribute("aria-selected", String(on));
    els.showBefore.setAttribute("aria-selected", String(!on));
    const el = on ? resultEl : beforeEl;
    if (el) els.view.replaceChildren(el);
  }

  function describe(el: HTMLImageElement | HTMLVideoElement, g: Generation): void {
    const head = g.preview ? `Preview · ${g.modelName}` : g.modelName;
    const set = (w: number, h: number): void => {
      if (current === g) els.meta.textContent = `${head} · ${w} × ${h}`;
    };
    if (el instanceof HTMLImageElement) el.addEventListener("load", () => set(el.naturalWidth, el.naturalHeight), { once: true });
    else el.addEventListener("loadedmetadata", () => set(el.videoWidth, el.videoHeight), { once: true });
    els.meta.textContent = head;
  }

  els.showResult.addEventListener("click", () => select("result"));
  els.showBefore.addEventListener("click", () => select("before"));
  els.download.addEventListener("click", async () => {
    if (!current) return;
    els.download.disabled = true;
    const msg = await downloadGeneration(current, save);
    els.download.disabled = false;
    if (msg) els.meta.textContent = msg;
  });
  els.close.addEventListener("click", () => {
    view.hide();
    onClose();
  });

  const view: ResultView = {
    show(g) {
      view.hide();
      current = g;
      resultEl = mediaEl(g.kind, g.url);
      beforeEl = mediaEl(g.before.kind, g.before.url);
      els.showBefore.textContent = g.preview ? "Frame" : "Before";
      describe(resultEl, g);
      els.root.hidden = false;
      select("result");
    },
    hide() {
      // URLs stay alive: the session history can open them again.
      if (resultEl instanceof HTMLVideoElement) resultEl.pause();
      if (beforeEl instanceof HTMLVideoElement) beforeEl.pause();
      current = null;
      resultEl = null;
      beforeEl = null;
      els.view.replaceChildren();
      els.root.hidden = true;
    },
    get current() {
      return current;
    },
    get open() {
      return current !== null;
    },
  };
  return view;
}
