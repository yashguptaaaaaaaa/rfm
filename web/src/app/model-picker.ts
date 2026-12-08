/** The model list in the side panel: one choice per kind of job, plus its quality setting. */
import type { JobKind } from "../core/jobs";
import { findModel, findTier, MODELS } from "../core/models";

export interface PickerEls {
  models: HTMLElement;
  blurb: HTMLElement;
  tiers: HTMLElement;
}

export interface ModelPicker {
  /** Show the models for this kind of job. */
  show(kind: JobKind): void;
  /** What's picked for it, to go into the job spec. */
  choice(kind: JobKind): { model: string; tier?: string };
  /** Pick a model for this kind of job from code (e.g. when the current one can't do a setting). */
  pick(kind: JobKind, id: string): void;
}

export function initModelPicker(els: PickerEls, price: (usd: number) => string, onChange: () => void): ModelPicker {
  const picked: Partial<Record<JobKind, string>> = {};
  const tiers: Record<string, string> = {};
  let shown = "";

  const option = (cls: string, on: boolean, html: [string, string?], click: () => void): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(on));
    b.append(Object.assign(document.createElement("span"), { textContent: html[0] }));
    if (html[1]) b.append(Object.assign(document.createElement("span"), { className: "mono model-price", textContent: html[1] }));
    b.addEventListener("click", click);
    return b;
  };

  function render(kind: JobKind): void {
    const current = findModel(kind, picked[kind])!;
    const tier = findTier(current, tiers[current.id]);
    // Rebuild only when something visible changed, so focus survives other edits.
    const state = `${kind}|${current.id}|${tier?.id}|${price(current.usd)}`;
    if (state === shown) return;
    shown = state;
    els.models.replaceChildren(
      ...MODELS[kind].map((m) => {
        const t = findTier(m, tiers[m.id]);
        return option("model", m.id === current.id, [m.name, price(t?.usd ?? m.usd)], () => {
          picked[kind] = m.id;
          render(kind);
          els.models.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
          onChange();
        });
      }),
    );
    els.blurb.textContent = current.blurb;
    els.tiers.hidden = !current.tiers;
    els.tiers.replaceChildren(
      ...(current.tiers ?? []).map((t) =>
        option("tier", t.id === tier?.id, [t.label], () => {
          tiers[current.id] = t.id;
          render(kind);
          onChange();
        }),
      ),
    );
  }

  return {
    show: render,
    pick(kind, id) {
      picked[kind] = id;
      shown = "";
      render(kind);
    },
    choice(kind) {
      const m = findModel(kind, picked[kind])!;
      const t = findTier(m, tiers[m.id]);
      return { model: m.id, ...(t ? { tier: t.id } : {}) };
    },
  };
}
