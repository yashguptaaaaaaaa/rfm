/** The Frame tab: ratio tiles, custom ratio, anchor grid, prompt. */
import { RATIOS, CENTER, parseCustom, type Anchor, type AnchorPos } from "../core/frame";

export const CUSTOM_ID = "custom";

export interface FrameSettings {
  ratioId: string;
  custom: { w: number; h: number };
  anchor: Anchor;
  prompt: string;
}

export interface PanelEls {
  ratios: HTMLElement;
  custom: HTMLElement;
  customW: HTMLInputElement;
  customH: HTMLInputElement;
  customError: HTMLElement;
  anchors: HTMLElement;
  prompt: HTMLTextAreaElement;
}

export interface Panel {
  settings: FrameSettings;
  /** Mark the tile matching the loaded shot's ratio, if any. */
  markSource(ratio: number | null): void;
  /** Place the original from outside (dragging it on the canvas). */
  setAnchor(x: number, y: number): void;
  /** Which axes grow; anchors on a fixed axis are disabled. */
  setFreeAxes(free: { x: boolean; y: boolean }): void;
}

/** Resolve the chosen ratio, or an error message for a bad custom entry. */
export function resolveRatio(s: FrameSettings): { ratio: number } | { error: string } {
  if (s.ratioId === CUSTOM_ID) return parseCustom(s.custom.w, s.custom.h);
  const r = RATIOS.find((x) => x.id === s.ratioId);
  return r ? { ratio: r.w / r.h } : { error: "Pick a ratio." };
}

const GLYPH = 22;
const ANCHOR_NAMES = ["Top left", "Top", "Top right", "Left", "Centre", "Right", "Bottom left", "Bottom", "Bottom right"];
const POS: AnchorPos[] = [0, 0.5, 1];

function glyph(ratio: number | null): string {
  if (ratio === null) return `<i style="width:${GLYPH * 0.8}px;height:${GLYPH * 0.8}px;border-style:dashed"></i>`;
  const w = ratio >= 1 ? GLYPH : Math.max(6, GLYPH * ratio);
  const h = ratio >= 1 ? Math.max(6, GLYPH / ratio) : GLYPH;
  return `<i style="width:${w.toFixed(1)}px;height:${h.toFixed(1)}px"></i>`;
}

export function initPanel(els: PanelEls, onChange: (s: FrameSettings) => void): Panel {
  const settings: FrameSettings = {
    ratioId: "9:16",
    custom: { w: Number(els.customW.value) || 3, h: Number(els.customH.value) || 2 },
    anchor: { ...CENTER },
    prompt: "",
  };
  let free = { x: true, y: true };

  // Ratio tiles
  const tiles: HTMLButtonElement[] = [];
  const addTile = (id: string, label: string, name: string, ratio: number | null): void => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ratio";
    b.dataset.id = id;
    b.dataset.ratio = ratio === null ? "" : String(ratio);
    b.setAttribute("role", "radio");
    b.innerHTML = `<span class="ratio-glyph" aria-hidden="true">${glyph(ratio)}</span><span class="ratio-label">${label}</span><span class="ratio-name">${name}</span>`;
    b.addEventListener("click", () => {
      settings.ratioId = id;
      syncRatios();
      onChange(settings);
    });
    els.ratios.appendChild(b);
    tiles.push(b);
  };
  for (const r of RATIOS) addTile(r.id, r.label, r.name, r.w / r.h);
  addTile(CUSTOM_ID, "W:H", "Custom", null);

  function syncRatios(): void {
    for (const t of tiles) t.setAttribute("aria-checked", String(t.dataset.id === settings.ratioId));
    const isCustom = settings.ratioId === CUSTOM_ID;
    els.custom.hidden = !isCustom;
    const res = resolveRatio(settings);
    els.customError.hidden = !(isCustom && "error" in res);
    if (isCustom && "error" in res) els.customError.textContent = res.error;
  }

  const onCustom = (): void => {
    settings.custom = { w: Number(els.customW.value), h: Number(els.customH.value) };
    syncRatios();
    onChange(settings);
  };
  els.customW.addEventListener("input", onCustom);
  els.customH.addEventListener("input", onCustom);

  // Anchor grid
  const anchors: HTMLButtonElement[] = [];
  ANCHOR_NAMES.forEach((name, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "anchor";
    b.setAttribute("role", "radio");
    b.setAttribute("aria-label", name);
    b.title = name;
    const x = POS[i % 3] ?? 0.5;
    const y = POS[Math.floor(i / 3)] ?? 0.5;
    b.dataset.x = String(x);
    b.dataset.y = String(y);
    b.addEventListener("click", () => {
      if (free.x) settings.anchor.x = x;
      if (free.y) settings.anchor.y = y;
      syncAnchors();
      onChange(settings);
    });
    els.anchors.appendChild(b);
    anchors.push(b);
  });

  /** The anchor that actually applies: a fixed axis is always centred. */
  function effective(): Anchor {
    return { x: free.x ? settings.anchor.x : 0.5, y: free.y ? settings.anchor.y : 0.5 };
  }

  function syncAnchors(): void {
    const eff = effective();
    for (const b of anchors) {
      const x = Number(b.dataset.x);
      const y = Number(b.dataset.y);
      b.disabled = (!free.x && x !== 0.5) || (!free.y && y !== 0.5);
      b.setAttribute("aria-checked", String(x === eff.x && y === eff.y));
    }
  }

  els.prompt.addEventListener("input", () => {
    settings.prompt = els.prompt.value.trim();
    onChange(settings);
  });

  syncRatios();
  syncAnchors();

  return {
    settings,
    markSource(ratio) {
      for (const t of tiles) {
        const r = Number(t.dataset.ratio);
        t.classList.toggle("is-source", ratio !== null && t.dataset.ratio !== "" && Math.abs(r - ratio) / ratio < 0.005);
      }
    },
    setAnchor(x, y) {
      if (free.x) settings.anchor.x = x;
      if (free.y) settings.anchor.y = y;
      syncAnchors();
    },
    setFreeAxes(next) {
      free = next;
      syncAnchors();
    },
  };
}

export function effectiveAnchor(s: FrameSettings, free: { x: boolean; y: boolean }): Anchor {
  return { x: free.x ? s.anchor.x : 0.5, y: free.y ? s.anchor.y : 0.5 };
}
