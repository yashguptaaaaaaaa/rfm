import "../styles/tokens.css";
import "../styles/base.css";
import "../styles/app.css";
import { computeExpand, describeRatio, RATIOS, CENTER, type Anchor, type Expand } from "../core/frame";
import { ORIGINAL, describePose, moveSize, type Pose } from "../core/camera";
import { formatUsd, planJob, qwenReaches, type JobKind, type JobPlan, type JobSpec, type PlanResult } from "../core/jobs";
import { DEFAULT_PRICING, formatInr, priceInPaise, type PriceSettings } from "../core/pricing";
import { initWallet, type Wallet } from "./wallet";
import { wireInput } from "./input";
import { loadMedia, releaseMedia, formatBytes, formatDuration, MediaError, type LoadedMedia } from "./media";
import { effectiveAnchor, initPanel, resolveRatio, type FrameSettings } from "./panel";
import { initStage } from "./stage";
import { initOrbit } from "./orbit";
import { initAnglePanel } from "./angle-panel";
import { describeError, fakeProvider, type Provider, type RunStatus } from "./provider";
import { initResult, type Generation } from "./result";
import { initHistory } from "./history";
import { grabFrame, initClip } from "./clip";
import { createAuth } from "./auth";
import { initAccount } from "./account";
import { ApiError, hostedProvider } from "./api";
import { bridge, DESKTOP, desktopProvider, initKey } from "./desktop";
import { initSolo, SOLO, SoloError } from "./solo";
import { initModelPicker } from "./model-picker";

/** Runs paid straight from a muapi balance (desktop key or solo passcode): prices in dollars, no wallet. */
const USD = DESKTOP || SOLO;

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el as T;
}

type Mode = "frame" | "angle";

// ?fake swaps in a local provider for testing: free, nothing leaves the page.
const FAKE = new URLSearchParams(location.search).has("fake");

const drop = $("drop");
const dropError = $("drop-error");
const stageEl = $("stage");
const orbitWrap = $("orbit-wrap");
const noop = $("noop");
const readout = $("readout");
const fileName = $("file-name");
const replace = $<HTMLButtonElement>("replace");
const fileInput = $<HTMLInputElement>("file-input");
const send = $<HTMLButtonElement>("send");
const sendLabel = $("send-label");
const sendNote = $("send-note");
const notesEl = $("notes");
const sumOut = $("sum-out");
const sumGen = $("sum-gen");
const sumGenLabel = $("sum-gen-label");
const sumModel = $("sum-model");
const sumCost = $("sum-cost");
const busy = $("busy");
const busyPhase = $("busy-phase");
const busySub = $("busy-sub");
const cancelBtn = $<HTMLButtonElement>("cancel");
const tabBtns: Record<Mode, HTMLButtonElement> = { frame: $("tab-btn-frame"), angle: $("tab-btn-angle") };
const tabs: Record<Mode, HTMLElement> = { frame: $("tab-frame"), angle: $("tab-angle") };
const previewBtn = $<HTMLButtonElement>("preview");
const previewLabel = $("preview-label");

let media: LoadedMedia | null = null;
let loading = 0;
let mode: Mode = "frame";
let pose: Pose = { ...ORIGINAL };
let plan: JobPlan | null = null;
let spec: JobSpec | null = null;
let running: AbortController | null = null;
let lastError: string | null = null;
/** The still-preview job for the current video settings, when there is one. */
let previewSpec: JobSpec | null = null;
let previewPlan: JobPlan | null = null;
/** What each tab shows: its own last result, until "Back to edit". */
const shown: Record<Mode, Generation | null> = { frame: null, angle: null };
/** Per tab, the last preview's hosted picture and the settings it was made for: it guides the full video. */
const guides: Record<Mode, { key: string; url: string } | null> = { frame: null, angle: null };
let genId = 0;

const signinEl = $("signin");
const auth = createAuth();
$("fake-badge").hidden = !FAKE;
$("dev-badge").hidden = FAKE || auth.kind !== "dev";

const account = initAccount(
  auth,
  {
    card: signinEl,
    google: $<HTMLButtonElement>("signin-google"),
    form: $<HTMLFormElement>("signin-form"),
    input: $<HTMLInputElement>("signin-input"),
    send: $<HTMLButtonElement>("signin-send"),
    msg: $("signin-msg"),
    chip: $("account"),
    credit: $("credit"),
    creditText: $("credit-text"),
    signout: $<HTMLButtonElement>("signout"),
    adminLink: $("admin-link"),
  },
  () => {
    wallet?.render();
    update(false);
  },
);

let wallet: Wallet | null = null;
wallet = initWallet(
  {
    dialog: $<HTMLDialogElement>("wallet"),
    close: $<HTMLButtonElement>("wallet-close"),
    amount: $("wallet-amount"),
    held: $("wallet-held"),
    form: $<HTMLFormElement>("wallet-form"),
    addTitle: $("wallet-add-title"),
    presets: $("wallet-presets"),
    input: $<HTMLInputElement>("wallet-input"),
    submit: $<HTMLButtonElement>("wallet-submit"),
    fine: $("wallet-fine"),
    msg: $("wallet-msg"),
    history: $<HTMLUListElement>("wallet-history"),
  },
  account,
);
$("credit").addEventListener("click", () => wallet?.open());
const sendTopup = $<HTMLButtonElement>("send-topup");
sendTopup.addEventListener("click", () => (key ? key.open() : wallet?.open()));
if (DESKTOP) sendTopup.textContent = "Add muapi key";

/** Rupee prices at the host's current rate and margin. */
const pricing = (): PriceSettings => {
  const me = account.me;
  return me ? { fxInrPerUsd: me.fxInrPerUsd, markupPct: me.markupPct } : DEFAULT_PRICING;
};

/** Signed-out visitors sign in before loading anything (Google sign-in reloads the page). */
const needsSignIn = (): boolean => !FAKE && !DESKTOP && (SOLO ? !solo?.unlocked : !account.session);

// Solo mode (the hosted editor today): the host's muapi key on the server, behind a passcode.
const soloEl = $("solo");
const solo = SOLO
  ? initSolo(
      {
        card: soloEl,
        form: $<HTMLFormElement>("solo-form"),
        input: $<HTMLInputElement>("solo-input"),
        submit: $<HTMLButtonElement>("solo-send"),
        msg: $("solo-msg"),
        chip: $<HTMLButtonElement>("key-chip"),
        chipText: $("key-chip-text"),
      },
      () => update(false),
    )
  : null;

// Desktop app: the person's own muapi key instead of an account and wallet.
const key = DESKTOP
  ? initKey(
      {
        chip: $<HTMLButtonElement>("key-chip"),
        chipText: $("key-chip-text"),
        dialog: $<HTMLDialogElement>("keydlg"),
        form: $<HTMLFormElement>("keydlg-form"),
        input: $<HTMLInputElement>("keydlg-input"),
        save: $<HTMLButtonElement>("keydlg-save"),
        remove: $<HTMLButtonElement>("keydlg-remove"),
        close: $<HTMLButtonElement>("keydlg-close"),
        status: $("keydlg-status"),
        msg: $("keydlg-msg"),
        link: $<HTMLAnchorElement>("keydlg-link"),
      },
      () => update(false),
    )
  : null;

const stage = initStage({ stage: stageEl, frame: $("frame"), media: $("media"), ghost: $("ghost") }, (x, y) => {
  panel.setAnchor(x, y);
  lastError = null;
  update(false);
});
/** True while the model was switched for the user because the photo is off-centre. */
let switchedForPlacing = false;

const panel = initPanel(
  {
    ratios: $("ratios"),
    custom: $("custom"),
    customW: $<HTMLInputElement>("custom-w"),
    customH: $<HTMLInputElement>("custom-h"),
    customError: $("custom-error"),
    anchors: $("anchors"),
    prompt: $<HTMLTextAreaElement>("prompt"),
  },
  () => {
    lastError = null; // an edit moves on from the last failure
    update(true);
  },
);

// The orbit view and the panel both edit the pose; each tells the other.
const orbit = initOrbit($<HTMLCanvasElement>("orbit"), (p) => {
  pose = p;
  lastError = null;
  anglePanel.setPose(p);
  update(false);
});
const anglePanel = initAnglePanel(
  {
    presets: $("presets"),
    ctls: $("ctls"),
    meterFill: $("meter-fill"),
    meterText: $("meter-text"),
    reset: $<HTMLButtonElement>("pose-reset"),
  },
  (p) => {
    pose = p;
    lastError = null;
    orbit.setPose(p);
    update(false);
  },
);

const result = initResult(
  {
    root: $("result"),
    view: $("result-view"),
    meta: $("result-meta"),
    showResult: $<HTMLButtonElement>("show-result"),
    showBefore: $<HTMLButtonElement>("show-before"),
    close: $<HTMLButtonElement>("result-close"),
    download: $<HTMLButtonElement>("result-download"),
  },
  () => {
    shown[mode] = null;
    history.setOpen(null);
    update(false);
  },
  DESKTOP ? (url, name) => bridge().save(url, name) : undefined,
);

/** Show a generation in its own tab (switching to it when picked from the history). */
function openGeneration(g: Generation): void {
  shown[g.mode] = g;
  if (g.mode !== mode) setMode(g.mode);
  else {
    result.show(g);
    history.setOpen(g.id);
  }
}

const history = initHistory(
  { root: $("history"), list: $("history-list"), count: $("history-count") },
  openGeneration,
  DESKTOP ? (url, name) => bridge().save(url, name) : undefined,
);

// Videos: play / pause and scrub in both tabs.
const clip = initClip({ root: $("clip"), play: $<HTMLButtonElement>("clip-play"), range: $<HTMLInputElement>("clip-range"), time: $("clip-time") });

const picker = initModelPicker(
  { models: $("models"), blurb: $("model-blurb"), tiers: $("tiers") },
  (usd) => (FAKE ? "free" : USD ? formatUsd(usd) : formatInr(priceInPaise(usd, pricing()))),
  () => {
    switchedForPlacing = false; // the person chose a model themselves
    lastError = null;
    update(false);
  },
);

function sides(e: Expand, w: number, h: number): string {
  const s: string[] = [];
  if (e.offsetY > 0) s.push("top");
  if (e.outH - h - e.offsetY > 0) s.push("bottom");
  if (e.offsetX > 0) s.push("left");
  if (e.outW - w - e.offsetX > 0) s.push("right");
  return s.join(" + ");
}

function setMode(next: Mode): void {
  mode = next;
  for (const m of ["frame", "angle"] as const) {
    tabBtns[m].classList.toggle("is-on", m === mode);
    tabBtns[m].setAttribute("aria-selected", String(m === mode));
    tabs[m].hidden = m !== mode;
  }
  lastError = null;
  // Each tab keeps its own result: switching shows that tab's, or its editor.
  const g = shown[mode];
  if (g) result.show(g);
  else result.hide();
  history.setOpen(g?.id ?? null);
  placeVideo();
  update(false);
}

/** Show the play bar for a video; the same element plays in the Frame canvas and on the Angle card. */
function placeVideo(): void {
  const v = media?.kind === "video" ? (media.element as HTMLVideoElement) : null;
  stageEl.classList.toggle("has-clip", v !== null);
  clip.attach(v);
}

/** Settings a preview was made for: a preview guides the full video only while these stay the same. */
function guideKey(s: JobSpec): string {
  return JSON.stringify([s.kind, s.ratioId ?? null, s.pose ?? null, (s.prompt ?? "").trim()]);
}

/** The cheap still job that previews a video job on one frame, or null where there's no good match. */
function stillFor(s: JobSpec): JobSpec | null {
  const { width, height } = s;
  // Qwen's real camera controls where they reach; steep, behind and top-down views go to a prompt model.
  if (s.kind === "angle-video" && s.pose) {
    return qwenReaches(s.pose)
      ? { kind: "angle-image", width, height, pose: s.pose, model: "face-expression-change" }
      : { kind: "angle-image", width, height, pose: s.pose, model: "nano-banana-2-edit", tier: "1k" };
  }
  if (s.kind === "expand-video" && s.model !== "autocrop" && s.ratioId) {
    const base = { kind: "expand-image" as const, width, height, ratioId: s.ratioId, centred: true, ...(s.prompt ? { prompt: s.prompt } : {}) };
    for (const [model, tier] of [["ideogram-v3-reframe", "Turbo"], ["nano-banana-2-edit", "1k"]] as const) {
      const t = { ...base, model, tier };
      if ("plan" in planJob(t)) return t;
    }
  }
  return null;
}
tabBtns.frame.addEventListener("click", () => setMode("frame"));
tabBtns.angle.addEventListener("click", () => setMode("angle"));
// The drop screen asks what you want to change, then opens the file picker.
for (const b of document.querySelectorAll<HTMLButtonElement>(".drop-mode")) {
  b.addEventListener("click", () => {
    setMode(b.dataset.mode === "angle" ? "angle" : "frame");
    fileInput.click();
  });
}

/** Attach the tab's last preview as a guide, if it was made for these same settings. */
function withGuide(s: JobSpec): JobSpec {
  const g = guides[mode];
  return s.kind.endsWith("video") && g && g.key === guideKey(s) ? { ...s, guideUrl: g.url } : s;
}

/** Show the plan (or why there isn't one) in the panel footer. */
function showPlan(res: PlanResult | null, idle: string): void {
  plan = res && "plan" in res ? res.plan : null;
  const notes = plan?.notes ?? [];
  notesEl.hidden = notes.length === 0;
  notesEl.replaceChildren(
    ...notes.map((n) => {
      const li = document.createElement("li");
      li.textContent = n;
      return li;
    }),
  );
  sumModel.textContent = plan ? plan.modelName : "-";
  const price = plan ? priceInPaise(plan.estimate, pricing()) : 0;
  const hold = plan ? priceInPaise(plan.reserve, pricing()) : 0;
  sumCost.textContent = !plan
    ? "-"
    : USD
      ? plan.reserve > plan.estimate
        ? `${formatUsd(plan.estimate)} · up to ${formatUsd(plan.reserve)}`
        : formatUsd(plan.estimate)
      : FAKE
      ? "free (fake)"
      : hold > price
        ? `${formatInr(price)} · up to ${formatInr(hold)}`
        : formatInr(price);
  sumCost.title = plan && !FAKE && hold > price ? "Longer clips can cost more. The most it can cost is held, and you pay only the real price." : "";
  const isVideo = media?.kind === "video";
  const verb = isVideo ? "Make video" : "Send";
  sendLabel.textContent = !plan || FAKE ? verb : USD ? `${verb} · ${formatUsd(plan.estimate)}` : `${verb} · ${formatInr(price)}`;

  // Videos: a cheap still preview of one frame before paying for the whole clip.
  previewSpec = isVideo && spec ? stillFor(spec) : null;
  const pres = previewSpec ? planJob(previewSpec) : null;
  previewPlan = pres && "plan" in pres ? pres.plan : null;
  if (!previewPlan) previewSpec = null;
  previewBtn.hidden = !previewPlan;
  if (previewPlan) {
    const pp = FAKE ? "free" : USD ? formatUsd(previewPlan.estimate) : formatInr(priceInPaise(previewPlan.estimate, pricing()));
    previewLabel.textContent = `Preview this frame · ${pp}`;
    previewBtn.title = `Makes one still with ${previewPlan.modelName} from the frame you stopped on. The video model may differ a little.`;
  }

  // Before sending, check the run fits the wallet (the server checks again, for real).
  const me = account.me;
  let blocked: string | null = null;
  if (plan && key && !key.hasKey) {
    blocked = "Add your muapi key to Send.";
  } else if (plan && !FAKE && !USD && me && me.availablePaise < hold) {
    blocked =
      me.availablePaise < 100
        ? `Your wallet is empty. This run needs ${formatInr(hold)}.`
        : `This run needs ${formatInr(hold)}; you have ${formatInr(me.availablePaise)}.`;
  }
  sendTopup.hidden = blocked === null;

  send.disabled = !plan || running !== null || blocked !== null || needsSignIn();
  previewBtn.disabled = !previewPlan || running !== null || (key !== null && !key.hasKey) || needsSignIn();
  sendNote.classList.toggle("is-error", lastError !== null || blocked !== null);
  if (lastError) sendNote.textContent = lastError;
  else if (res && "error" in res) sendNote.textContent = res.error;
  else if (!plan) sendNote.textContent = idle;
  else if (blocked) sendNote.textContent = blocked;
  else if (FAKE) sendNote.textContent = "Runs on the fake provider when you press Send. Nothing runs before.";
  else if (isVideo && spec?.guideUrl) sendNote.textContent = "Your preview guides this video. Nothing runs until you press it.";
  else if (isVideo && previewPlan) sendNote.textContent = "Try a preview of one frame first. Nothing runs until you press a button.";
  else if (USD) sendNote.textContent = "Nothing runs until you press Send. Paid from your muapi balance.";
  else sendNote.textContent = "Nothing runs until you press Send.";
}

/** Signing out clears the workspace: nothing of the last person's stays on screen. */
function clearWorkspace(): void {
  running?.abort();
  result.hide();
  shown.frame = shown.angle = null;
  guides.frame = guides.angle = null;
  if (media) releaseMedia(media);
  media = null;
  history.clear();
  clip.attach(null);
  lastError = null;
  replace.hidden = true;
  fileName.textContent = "No shot loaded";
  fileName.title = "";
  panel.markSource(null);
  $<HTMLInputElement>("signin-input").value = "";
}

function update(animate: boolean): void {
  if (needsSignIn() && (media || result.open)) clearWorkspace();
  // Which view fills the canvas.
  signinEl.hidden = !needsSignIn() || SOLO;
  soloEl.hidden = !(SOLO && needsSignIn());
  drop.hidden = media !== null || needsSignIn();
  stageEl.hidden = !media || mode !== "frame";
  orbitWrap.hidden = !media || mode !== "angle";
  readout.hidden = !media;

  const jobKind: JobKind = `${mode === "angle" ? "angle" : "expand"}-${media?.kind === "video" ? "video" : "image"}`;
  picker.show(jobKind);

  if (!media) {
    sumOut.textContent = "-";
    sumGen.textContent = "-";
    spec = null;
    showPlan(null, needsSignIn() ? (SOLO ? "Unlock to start." : "Sign in to start.") : "Load a shot to start.");
    return;
  }
  const { width: w, height: h } = media;
  const isVideo = media.kind === "video";
  const base: Pick<JobSpec, "width" | "height" | "duration"> = { width: w, height: h, ...(media.duration ? { duration: media.duration } : {}) };

  if (mode === "angle") {
    sumGenLabel.textContent = "Move";
    readout.innerHTML = `Camera <span class="arrow">→</span> <b>${describePose(pose)}</b>`;
    const size = moveSize(pose);
    sumGen.textContent = size === "none" ? "none" : `${size} · ${Math.round(Math.abs(pose.azimuth))}° / ${Math.round(Math.abs(pose.elevation))}°`;
    // Qwen can't reach steep, behind or top-down views: switch to a model that can.
    if (jobKind === "angle-image" && picker.choice(jobKind).model === "face-expression-change" && !qwenReaches(pose)) {
      picker.pick(jobKind, "nano-banana-2-edit");
      picker.show(jobKind);
    }
    spec = withGuide({ ...base, ...picker.choice(jobKind), kind: jobKind, pose });
    const res = planJob(spec);
    sumOut.textContent = "plan" in res ? "same scene, new view" : `${w} × ${h}`;
    showPlan(res, "Move the camera to choose a new angle.");
    return;
  }

  // Frame mode.
  sumGenLabel.textContent = "Generated";
  const settings: FrameSettings = panel.settings;
  const ratio = resolveRatio(settings);
  if ("error" in ratio) {
    spec = null;
    showPlan(ratio, ratio.error);
    return;
  }
  // Photos can sit anywhere along the axis that grows; video always grows from the centre.
  const grows = computeExpand(w, h, ratio.ratio, CENTER, { even: isVideo });
  const free = isVideo ? { x: false, y: false } : { x: grows.outW > w, y: grows.outH > h };
  panel.setFreeAxes(free);
  $("anchor-hint").textContent = isVideo
    ? "Video always grows evenly from the centre: no video model can place it elsewhere."
    : free.x || free.y
      ? "Drag your photo in the frame, or pick a spot here. The new area is generated around it."
      : "Where the original sits in the new frame. Everything around it is generated.";
  const anchor = effectiveAnchor(settings, free);
  const offCentre = anchor.x !== 0.5 || anchor.y !== 0.5;
  // Ideogram only grows from the centre: placing the photo switches to a model that can, and back.
  if (!isVideo) {
    const current = picker.choice(jobKind).model;
    if (offCentre && current === "ideogram-v3-reframe") {
      picker.pick(jobKind, "nano-banana-2-edit");
      switchedForPlacing = true;
    } else if (!offCentre && switchedForPlacing) {
      picker.pick(jobKind, "ideogram-v3-reframe");
      switchedForPlacing = false;
    }
  }
  stage.setMovable(!isVideo && (free.x || free.y), isVideo ? "original · video stays centred" : free.x || free.y ? "original · drag to move" : "original");
  const e = computeExpand(w, h, ratio.ratio, anchor, { even: isVideo });
  stage.render(e, w, h, animate);

  // Name the ratio the user picked; the rounded pixel size can read as "≈".
  const picked = RATIOS.find((r) => r.id === settings.ratioId);
  const target = picked ? picked.label : `${settings.custom.w}:${settings.custom.h}`;
  readout.innerHTML = `<b>${w} × ${h}</b> · ${describeRatio(w, h)} <span class="arrow">→</span> <b>${e.outW} × ${e.outH}</b> · ${target}`;
  sumOut.textContent = `${e.outW} × ${e.outH}`;

  if (e.noop) {
    noop.hidden = false;
    noop.textContent = `Already ${describeRatio(w, h)}. Pick another ratio.`;
    sumGen.textContent = "nothing";
    spec = null;
    showPlan(null, "Nothing to generate at this ratio.");
    return;
  }
  noop.hidden = true;
  sumGen.textContent = `+${Math.round(e.added * 100)}% · ${sides(e, w, h)}`;
  spec = withGuide({
    ...base,
    ...picker.choice(jobKind),
    kind: jobKind,
    ratioId: settings.ratioId,
    centred: !offCentre,
    ...(offCentre ? { anchor } : {}),
    prompt: settings.prompt,
  });
  const res = planJob(spec);
  // The model decides the final pixel size; our canvas maths is the shape, not the size.
  if ("plan" in res) sumOut.textContent = `${target} · size set by the model`;
  showPlan(res, "");
}

/* ---------- Send ---------- */

/** Place the photo on a grey canvas of the target ratio, where the user put it (at most 2048 px). */
async function padPhoto(m: LoadedMedia, ratioId: string, anchor: { x: number; y: number }): Promise<File> {
  const [a, b] = ratioId.split(":").map(Number);
  const e = computeExpand(m.width, m.height, (a ?? 1) / (b ?? 1), anchor as Anchor);
  const k = Math.min(1, 2048 / Math.max(e.outW, e.outH));
  const c = document.createElement("canvas");
  c.width = Math.round(e.outW * k);
  c.height = Math.round(e.outH * k);
  const g = c.getContext("2d")!;
  g.fillStyle = "#808080";
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(m.element as HTMLImageElement, Math.round(e.offsetX * k), Math.round(e.offsetY * k), Math.round(m.width * k), Math.round(m.height * k));
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.92));
  if (!blob) throw new Error("Couldn't prepare the photo.");
  return new File([blob], m.file.name.replace(/\.[^.]+$/, "") + "-placed.jpg", { type: "image/jpeg" });
}

const PHASE_TEXT: Record<RunStatus["phase"], string> = {
  preparing: "Preparing",
  uploading: "Uploading",
  queued: "In the queue",
  running: "Generating",
};

function onStatus(s: RunStatus, p: JobPlan, bytes: number): void {
  busyPhase.textContent = PHASE_TEXT[s.phase];
  if (s.phase === "uploading") busySub.textContent = `${formatBytes(bytes)}`;
  else if (s.phase === "queued") busySub.textContent = s.position ? `${s.position} ahead of you` : "starting soon";
  else if (s.phase === "running") busySub.textContent = `${p.modelName} · ${p.kind.endsWith("video") ? "can take a few minutes" : "usually under a minute"}`;
  else busySub.textContent = "";
}

function provider(): Provider | null {
  if (FAKE) return fakeProvider();
  if (DESKTOP) return desktopProvider(() => void key?.refresh());
  if (solo) return solo.unlocked ? solo.provider(() => void solo.refresh()) : null;
  return account.session ? hostedProvider(() => account.token(), () => void account.refresh()) : null;
}

/** Run the full job, or (preview) one still from the video frame on screen. Only ever from a button. */
async function onSend(preview = false): Promise<void> {
  const job = preview ? previewPlan : plan;
  const jobSpec = preview ? previewSpec : spec;
  if (!job || !jobSpec || !spec || !media || running) return;
  const prov = provider();
  if (!prov) {
    lastError = SOLO ? "Unlock to Send." : "Sign in to Send.";
    update(false);
    return;
  }
  const source = media;
  const runMode = mode;
  const key0 = guideKey(spec);
  const label = `${runMode === "frame" ? "Frame" : "Angle"} · ${runMode === "frame" ? (spec.ratioId ?? "custom") : describePose(spec.pose ?? ORIGINAL)}`;
  const controller = new AbortController();
  running = controller;
  lastError = null;
  busy.hidden = false;
  cancelBtn.disabled = false;
  update(false);
  try {
    // A preview sends one frame of the video, not the video.
    let file = source.file;
    let beforeUrl = source.url;
    if (job.pad) file = await padPhoto(source, job.pad.ratioId, job.pad.anchor);
    if (preview) {
      const v = source.element as HTMLVideoElement;
      v.pause();
      file = await grabFrame(v, source.file.name.replace(/\.[^.]+$/, ""));
      beforeUrl = URL.createObjectURL(file);
    }
    onStatus({ phase: "preparing" }, job, file.size);
    const out = await prov.run({ plan: job, spec: jobSpec }, file, (s) => onStatus(s, job, file.size), controller.signal);
    const base = source.file.name.replace(/\.[^.]+$/, "");
    const g: Generation = {
      id: ++genId,
      mode: runMode,
      preview,
      url: out.url,
      kind: out.kind,
      before: { url: beforeUrl, kind: preview ? "image" : source.kind },
      fileName: `${base}-reframe-${job.tag}${preview ? "-preview" : ""}`,
      modelName: job.modelName,
      label,
    };
    history.add(g); // paid for, so it's listed even if another file was loaded meanwhile
    if (preview && out.url.startsWith("https://")) guides[runMode] = { key: key0, url: out.url };
    if (media !== source) return;
    openGeneration(g);
  } catch (err) {
    if (err instanceof SoloError && err.code === "PASSCODE") {
      lastError = "The passcode changed. Unlock again to Send.";
      solo?.lock();
    } else if (err instanceof ApiError && err.code === "SIGN_IN") {
      lastError = "Your sign-in expired. Sign in again to Send.";
      void account.signOut();
    } else {
      if (err instanceof ApiError && err.code === "INSUFFICIENT_FUNDS") void account.refresh();
      lastError = controller.signal.aborted
        ? "Stopped watching. If the run had already started, it may still finish and be charged."
        : describeError(err);
    }
  } finally {
    running = null;
    busy.hidden = true;
    update(false);
  }
}

send.addEventListener("click", () => void onSend());
previewBtn.addEventListener("click", () => void onSend(true));
cancelBtn.addEventListener("click", () => {
  cancelBtn.disabled = true;
  busyPhase.textContent = "Cancelling";
  running?.abort();
});

/* ---------- Loading ---------- */

async function onFile(file: File): Promise<void> {
  if (running) return; // don't swap the shot under a running job
  if (needsSignIn()) return; // drops and pastes wait until sign-in
  const ticket = ++loading;
  dropError.hidden = true;
  try {
    const next = await loadMedia(file);
    if (ticket !== loading) return releaseMedia(next); // a newer file won
    result.hide();
    shown.frame = shown.angle = null;
    guides.frame = guides.angle = null;
    history.setOpen(null);
    if (media) releaseMedia(media);
    media = next;
  } catch (err) {
    if (ticket !== loading) return;
    const msg = err instanceof MediaError ? err.message : `Couldn't open "${file.name}".`;
    if (media) {
      lastError = msg;
      update(false);
    } else {
      dropError.textContent = msg;
      dropError.hidden = false;
    }
    return;
  }

  lastError = null;
  replace.hidden = false;
  const extra = media.kind === "video" && media.duration ? ` · ${formatDuration(media.duration)}` : "";
  fileName.textContent = `${media.file.name} · ${formatBytes(media.file.size)}${extra}`;
  fileName.title = media.file.name;
  panel.markSource(media.width / media.height);
  stage.show(media);
  // The Angle view shows the shot itself (a video keeps playing there).
  orbit.setImage(media.element, media.width, media.height);
  placeVideo();
  update(false);
}

wireInput({ drop, input: fileInput, veil: $("drag-veil"), onFile: (f) => void onFile(f) });
replace.addEventListener("click", () => fileInput.click());

update(false);
void key?.refresh();
void solo?.refresh();
