/** The Angle tab: presets, exact camera numbers, and the "how much is invented" meter. */
import { LIMITS, PRESETS, ORIGINAL, clampPose, moveScore, moveSize, samePose, type Pose, type MoveSize } from "../core/camera";

export interface AngleEls {
  presets: HTMLElement;
  ctls: HTMLElement;
  meterFill: HTMLElement;
  meterText: HTMLElement;
  reset: HTMLButtonElement;
}

export interface AnglePanel {
  setPose(p: Pose): void;
  setEnabled(on: boolean): void;
}

type Key = keyof Pose;

interface Ctl {
  key: Key;
  label: string;
  hint: string;
  unit: string;
  step: number;
  digits: number;
}

const CTLS: Ctl[] = [
  { key: "azimuth", label: "Orbit", hint: "left · right", unit: "°", step: 1, digits: 0 },
  { key: "elevation", label: "Height", hint: "below · above the subject", unit: "°", step: 1, digits: 0 },
  { key: "roll", label: "Tilt", hint: "dutch angle", unit: "°", step: 1, digits: 0 },
  { key: "distance", label: "Distance", hint: "closer · further", unit: "×", step: 0.05, digits: 2 },
];

export const MOVE_TEXT: Record<MoveSize, string> = {
  none: "No change yet. Drag the camera or pick a preset.",
  small: "Small move. Mostly what the camera already saw.",
  medium: "Medium move. The model fills in sides the camera never saw.",
  large: "Large move. Most of this view is invented. Expect artefacts.",
};

export function initAnglePanel(els: AngleEls, onChange: (p: Pose) => void): AnglePanel {
  let pose: Pose = { ...ORIGINAL };

  const presetBtns = PRESETS.map((p) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "preset";
    b.textContent = p.label;
    b.addEventListener("click", () => commit({ ...p.pose }));
    els.presets.appendChild(b);
    return { b, p };
  });

  const rows = CTLS.map((c) => {
    const [lo, hi] = LIMITS[c.key];
    const row = document.createElement("div");
    row.className = "ctl";
    const id = `ctl-${c.key}`;
    row.innerHTML = `
      <div class="ctl-head">
        <label for="${id}"><span class="ctl-label">${c.label}</span> <span class="ctl-hint">${c.hint}</span></label>
        <span class="ctl-num"><input type="number" min="${lo}" max="${hi}" step="${c.step}" inputmode="decimal" aria-label="${c.label} value" /><span class="mono">${c.unit}</span></span>
      </div>
      <input id="${id}" class="range" type="range" min="${lo}" max="${hi}" step="${c.step}" />`;
    els.ctls.appendChild(row);
    const num = row.querySelector<HTMLInputElement>('input[type="number"]')!;
    const range = row.querySelector<HTMLInputElement>('input[type="range"]')!;
    range.addEventListener("input", () => commit({ ...pose, [c.key]: Number(range.value) }));
    num.addEventListener("change", () => {
      const v = Number(num.value);
      if (Number.isFinite(v)) commit({ ...pose, [c.key]: v });
      else sync();
    });
    return { c, num, range };
  });

  els.reset.addEventListener("click", () => commit({ ...ORIGINAL }));

  function commit(next: Pose): void {
    pose = clampPose(next);
    sync();
    onChange(pose);
  }

  function sync(): void {
    for (const { c, num, range } of rows) {
      const v = pose[c.key];
      range.value = String(v);
      if (document.activeElement !== num) num.value = v.toFixed(c.digits);
      const [lo, hi] = LIMITS[c.key];
      range.style.setProperty("--pct", `${((v - lo) / (hi - lo)) * 100}%`);
    }
    for (const { b, p } of presetBtns) b.setAttribute("aria-pressed", String(samePose(pose, p.pose)));
    const size = moveSize(pose);
    els.meterFill.style.width = `${Math.min(100, (moveScore(pose) / 90) * 100)}%`;
    els.meterFill.dataset.size = size;
    els.meterText.textContent = MOVE_TEXT[size];
    els.reset.disabled = samePose(pose, ORIGINAL);
  }

  sync();

  return {
    setPose(p) {
      pose = clampPose(p);
      sync();
    },
    setEnabled(on) {
      for (const { b } of presetBtns) b.disabled = !on;
      for (const { num, range } of rows) {
        num.disabled = !on;
        range.disabled = !on;
      }
      if (!on) els.reset.disabled = true;
      else sync();
    },
  };
}
