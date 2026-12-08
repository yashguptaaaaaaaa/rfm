/**
 * Every generation made since the page opened, newest first, each with Open and
 * Download. Session only: muapi's result links expire, so nothing is stored.
 */
import { downloadGeneration, type Generation, type SaveFn } from "./result";

export interface HistoryEls {
  root: HTMLElement;
  list: HTMLElement;
  count: HTMLElement;
}

export interface History {
  add(g: Generation): void;
  clear(): void;
  /** Mark which one is on screen. */
  setOpen(id: number | null): void;
}

export function initHistory(els: HistoryEls, open: (g: Generation) => void, save?: SaveFn): History {
  const items: Generation[] = [];
  let openId: number | null = null;

  function thumb(g: Generation): HTMLElement {
    if (g.kind === "image") {
      const img = new Image();
      img.alt = "";
      img.src = g.url;
      img.className = "hist-thumb";
      return img;
    }
    const v = document.createElement("video");
    v.src = g.url;
    v.muted = true;
    v.preload = "metadata";
    v.playsInline = true;
    v.className = "hist-thumb";
    return v;
  }

  function render(): void {
    els.root.hidden = items.length === 0;
    els.count.textContent = String(items.length);
    els.list.replaceChildren(
      ...items.map((g) => {
        const li = document.createElement("li");
        li.className = "hist-item";
        li.classList.toggle("is-open", g.id === openId);
        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "hist-open";
        openBtn.title = "Open";
        const text = document.createElement("span");
        text.className = "hist-text";
        const top = document.createElement("span");
        top.className = "hist-label";
        top.textContent = g.label;
        const sub = document.createElement("span");
        sub.className = "mono hist-sub";
        sub.textContent = `${g.preview ? "preview · " : g.kind === "video" ? "video · " : ""}${g.modelName}`;
        text.append(top, sub);
        openBtn.append(thumb(g), text);
        openBtn.addEventListener("click", () => open(g));
        const dl = document.createElement("button");
        dl.type = "button";
        dl.className = "btn btn-ghost btn-xs hist-dl";
        dl.title = "Download";
        dl.setAttribute("aria-label", `Download ${g.label}`);
        dl.innerHTML =
          '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2v9M4 7l4 4 4-4M3 14h10"/></svg>';
        dl.addEventListener("click", async () => {
          dl.disabled = true;
          const msg = await downloadGeneration(g, save);
          dl.disabled = false;
          if (msg) sub.textContent = msg;
        });
        li.append(openBtn, dl);
        return li;
      }),
    );
  }

  return {
    add(g) {
      items.unshift(g);
      render();
    },
    clear() {
      items.length = 0;
      openId = null;
      render();
    },
    setOpen(id) {
      openId = id;
      render();
    },
  };
}
