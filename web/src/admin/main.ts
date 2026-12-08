import "../styles/tokens.css";
import "../styles/base.css";
import "../styles/app.css";
import "../styles/admin.css";
import { createAuth } from "../app/auth";
import { initAccount } from "../app/account";
import { formatUsd } from "../core/jobs";
import { formatInr, priceInPaise } from "../core/pricing";

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el as T;
}

interface Person {
  id: string;
  email: string | null;
  balance_paise: number;
  held_paise: number;
  spent_paise: number;
  created_at: string;
  runs: number;
  last_run_at: string | null;
}
interface Run {
  id: string;
  email: string | null;
  kind: string;
  model: string;
  status: string;
  held_paise: number;
  charged_paise: number | null;
  cost_usd: number | null;
  error: string | null;
  created_at: string;
}
interface Entry {
  id: number;
  email: string | null;
  kind: "topup" | "adjust";
  amount_paise: number;
  balance_after_paise: number;
  ref: string | null;
  note: string | null;
  created_at: string;
}
interface Settings {
  fx_inr_per_usd: number;
  markup_pct: number;
  min_topup_paise: number;
  max_topup_paise: number;
  signups_open: boolean;
}
interface Overview {
  settings: Settings;
  totals: {
    people: number;
    balances_paise: number;
    held_paise: number;
    topped_up_paise: number;
    charged_paise: number;
    model_cost_usd: number;
    runs: number;
    runs_24h: number;
  };
  people: Person[];
  recent_runs: Run[];
  recent_entries: Entry[];
  liability_usd: number;
  muapi_balance_usd: number | null;
  muapi_balance_error: string | null;
}

const JOB_NAMES: Record<string, string> = {
  "expand-image": "Photo · ratio",
  "angle-image": "Photo · angle",
  "expand-video": "Video · ratio",
  "angle-video": "Video · angle",
};

const auth = createAuth();
$("dev-badge").hidden = auth.kind !== "dev";

const signin = $("signin");
const denied = $("denied");
const content = $("content");
const loadError = $("load-error");
const settingsForm = $<HTMLFormElement>("settings");
const setFx = $<HTMLInputElement>("set-fx");
const setMarkup = $<HTMLInputElement>("set-markup");
const setMin = $<HTMLInputElement>("set-min");
const setMax = $<HTMLInputElement>("set-max");
const setSignups = $<HTMLButtonElement>("set-signups");
const saveSettings = $<HTMLButtonElement>("save-settings");
const settingsMsg = $("settings-msg");
const search = $<HTMLInputElement>("people-search");

let data: Overview | null = null;
let loading = false;

const account = initAccount(
  auth,
  {
    card: signin,
    google: $<HTMLButtonElement>("signin-google"),
    form: $<HTMLFormElement>("signin-form"),
    input: $<HTMLInputElement>("signin-input"),
    send: $<HTMLButtonElement>("signin-send"),
    msg: $("signin-msg"),
    chip: $("account"),
    credit: $("credit"),
    creditText: $("credit-text"),
    signout: $<HTMLButtonElement>("signout"),
  },
  () => void onSession(),
);

let lastEmail: string | null | undefined;
async function onSession(): Promise<void> {
  const email = account.session?.email ?? null;
  if (email === lastEmail) return;
  lastEmail = email;
  if (!email) {
    data = null;
    show("signin");
    return;
  }
  await load();
}

function show(view: "signin" | "denied" | "content"): void {
  signin.hidden = view !== "signin";
  denied.hidden = view !== "denied";
  content.hidden = view !== "content";
}

async function api<T>(init: RequestInit = {}): Promise<{ status: number; body: T & { error?: string } }> {
  const token = await account.token();
  const res = await fetch("/api/admin", {
    ...init,
    headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), Authorization: `Bearer ${token ?? ""}` },
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  return { status: res.status, body };
}

async function load(): Promise<void> {
  if (loading) return;
  loading = true;
  $("refresh").setAttribute("disabled", "");
  try {
    const { status, body } = await api<Overview>();
    if (status === 401) return show("signin");
    if (status === 404 || status === 403) {
      $("denied-email").textContent = account.session?.email ?? "";
      return show("denied");
    }
    if (status !== 200) throw new Error(body.error ?? `The server said ${status}.`);
    data = body;
    loadError.hidden = true;
    show("content");
    render();
  } catch (err) {
    loadError.hidden = false;
    loadError.textContent = `Couldn't load: ${err instanceof Error ? err.message : String(err)}`;
    if (data) show("content");
  } finally {
    loading = false;
    $("refresh").removeAttribute("disabled");
  }
}

/* ---------------- rendering ---------------- */

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
function ago(iso: string | null): string {
  if (!iso) return "-";
  const s = (new Date(iso).getTime() - Date.now()) / 1000;
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ["second", 60],
    ["minute", 60],
    ["hour", 24],
    ["day", 30],
    ["month", 12],
    ["year", Infinity],
  ];
  let v = s;
  for (const [unit, size] of steps) {
    if (Math.abs(v) < size) return rtf.format(Math.round(v), unit);
    v /= size;
  }
  return "-";
}

function cell(text: string, cls = ""): HTMLTableCellElement {
  const td = document.createElement("td");
  td.textContent = text;
  if (cls) td.className = cls;
  return td;
}

function render(): void {
  if (!data) return;
  const d = data;
  const s = d.settings;
  $("loaded-at").textContent = `updated ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;

  // Stats: can the muapi float cover everything users could still spend?
  const muapi = d.muapi_balance_usd;
  const owed = d.liability_usd;
  const short = muapi !== null && muapi + 0.005 < owed;
  $("muapi").textContent = muapi === null ? "?" : formatUsd(muapi);
  $("liability").textContent = formatUsd(owed);
  const bar = $("float-bar");
  bar.style.width = muapi === null || muapi <= 0 ? "0%" : `${Math.min(100, (owed / muapi) * 100)}%`;
  bar.classList.toggle("is-warn", short);
  $("muapi-note").textContent =
    muapi === null
      ? (d.muapi_balance_error ?? "muapi's answer wasn't recognised")
      : short
        ? `Top up muapi by at least ${formatUsd(owed - muapi)}: users could spend more than it holds.`
        : `Enough for every balance at muapi's list price, with ${formatUsd(muapi - owed)} spare.`;
  $("muapi-note").classList.toggle("is-warn", short);
  $("balances").textContent = formatInr(d.totals.balances_paise);
  $("held").textContent = formatInr(d.totals.held_paise);
  $("charged").textContent = formatInr(d.totals.charged_paise);
  // What the runs cost on muapi, in rupees at today's rate (no margin).
  const costPaise = Math.round(d.totals.model_cost_usd * s.fx_inr_per_usd * 100);
  $("margin").textContent = `muapi cost ${formatUsd(d.totals.model_cost_usd)} ≈ ${formatInr(costPaise)} · kept ${formatInr(d.totals.charged_paise - costPaise)}`;
  $("people").textContent = String(d.totals.people);
  $("runs").textContent = String(d.totals.runs);
  $("runs-24h").textContent = `${d.totals.runs_24h} ${d.totals.runs_24h === 1 ? "run" : "runs"}`;
  $("signups-state").textContent = s.signups_open ? "sign-ups open" : "sign-ups closed";

  // Settings (only refill when the user isn't mid-edit)
  if (saveSettings.disabled) {
    setFx.value = String(s.fx_inr_per_usd);
    setMarkup.value = String(s.markup_pct);
    setMin.value = String(s.min_topup_paise / 100);
    setMax.value = String(s.max_topup_paise / 100);
    setToggle(s.signups_open);
    example();
  }

  renderPeople();

  // Runs
  const runRows = $("run-rows");
  runRows.replaceChildren(
    ...d.recent_runs.map((r) => {
      const tr = document.createElement("tr");
      const when = cell(ago(r.created_at));
      when.title = new Date(r.created_at).toLocaleString();
      const status = document.createElement("td");
      const chip = document.createElement("span");
      const label = r.status === "submitted" || r.status === "reserved" ? "running" : r.status;
      chip.className = `chip chip-${label}`;
      chip.textContent = label;
      if (r.error) chip.title = r.error;
      status.appendChild(chip);
      tr.append(
        when,
        cell(r.email ?? "-", "email"),
        cell(JOB_NAMES[r.kind] ?? r.kind),
        cell(r.model, "mono"),
        status,
        cell(r.charged_paise === null ? `held ${formatInr(r.held_paise)}` : r.charged_paise === 0 ? "-" : formatInr(r.charged_paise), "num mono"),
        cell(r.cost_usd === null ? "-" : formatUsd(r.cost_usd), "num mono"),
      );
      return tr;
    }),
  );
  $("runs-empty").hidden = d.recent_runs.length > 0;

  // Money in: top-ups and the host's adjustments
  $("entry-rows").replaceChildren(
    ...d.recent_entries.map((e) => {
      const tr = document.createElement("tr");
      const when = cell(ago(e.created_at));
      when.title = new Date(e.created_at).toLocaleString();
      const kind = document.createElement("td");
      const chip = document.createElement("span");
      chip.className = `chip chip-${e.kind}`;
      chip.textContent = e.kind === "topup" ? "top-up" : "adjust";
      kind.appendChild(chip);
      const note = cell(e.note ?? e.ref ?? "-");
      if (e.ref) note.title = e.ref;
      tr.append(
        when,
        cell(e.email ?? "-", "email"),
        kind,
        cell(`${e.amount_paise > 0 ? "+" : ""}${formatInr(e.amount_paise)}`, `num mono${e.amount_paise > 0 ? " is-in" : " is-out"}`),
        cell(formatInr(e.balance_after_paise), "num mono"),
        note,
      );
      return tr;
    }),
  );
  $("entries-empty").hidden = d.recent_entries.length > 0;
}

function renderPeople(): void {
  if (!data) return;
  const q = search.value.trim().toLowerCase();
  const people = data.people.filter((p) => !q || (p.email ?? "").toLowerCase().includes(q));
  $("people-rows").replaceChildren(
    ...people.map((p) => {
      const tr = document.createElement("tr");
      const adjTd = document.createElement("td");
      const form = document.createElement("form");
      form.className = "adjust";
      form.innerHTML = `<span class="money money-sm"><span>₹</span><input class="amt" type="number" step="1" inputmode="numeric" placeholder="+100" aria-label="Rupees to add (negative removes)" /></span><input class="note" type="text" maxlength="200" placeholder="Why (required)" aria-label="Note" /><button class="btn btn-ghost btn-xs" type="submit" disabled>Apply</button>`;
      const amt = form.querySelector<HTMLInputElement>("input.amt")!;
      const note = form.querySelector<HTMLInputElement>("input.note")!;
      const btn = form.querySelector("button")!;
      const valid = (): boolean => Number.isInteger(Number(amt.value)) && Number(amt.value) !== 0 && amt.value !== "" && note.value.trim() !== "";
      const onInput = (): void => {
        btn.disabled = !valid();
        amt.classList.remove("is-bad");
        btn.title = "";
      };
      amt.addEventListener("input", onInput);
      note.addEventListener("input", onInput);
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!valid()) return;
        const n = Number(amt.value);
        const verb = n > 0 ? `Add ${formatInr(n * 100)} to` : `Remove ${formatInr(-n * 100)} from`;
        if (!window.confirm(`${verb} ${p.email ?? "this person"}'s wallet?`)) return;
        btn.disabled = true;
        btn.textContent = "Saving";
        const { status, body } = await api<{ ok?: boolean }>({
          method: "POST",
          body: JSON.stringify({ action: "adjust", userId: p.id, amountInr: n, note: note.value.trim() }),
        });
        if (status !== 200) {
          btn.textContent = "Apply";
          btn.disabled = false;
          btn.title = body.error ?? "Couldn't save.";
          amt.classList.add("is-bad");
          window.alert(body.error ?? "Couldn't save.");
          return;
        }
        await load();
      });
      adjTd.appendChild(form);
      const joined = cell(ago(p.created_at));
      joined.title = new Date(p.created_at).toLocaleString();
      tr.append(
        cell(p.email ?? "-", "email"),
        joined,
        cell(String(p.runs), "num mono"),
        cell(formatInr(p.spent_paise), "num mono"),
        cell(p.held_paise > 0 ? formatInr(p.held_paise) : "-", "num mono"),
        cell(formatInr(p.balance_paise), `num mono${p.balance_paise < 100 ? " is-out" : ""}`),
        adjTd,
      );
      return tr;
    }),
  );
  $("people-empty").hidden = data.people.length > 0;
}

/* ---------------- settings ---------------- */

function setToggle(on: boolean): void {
  setSignups.setAttribute("aria-checked", String(on));
  setSignups.querySelector(".toggle-text")!.textContent = on ? "Open" : "Closed";
}

/** A worked example under the margin field, so the numbers make sense at a glance. */
function example(): void {
  const fx = Number(setFx.value);
  const markup = Number(setMarkup.value);
  const ok = fx > 0 && markup >= 0;
  $("markup-example").textContent = ok
    ? `A $0.15 photo reframe costs people ${formatInr(priceInPaise(0.15, { fxInrPerUsd: fx, markupPct: markup }))}; a $0.04 angle change ${formatInr(priceInPaise(0.04, { fxInrPerUsd: fx, markupPct: markup }))}.`
    : "Added on top of muapi's cost. Prices round up to whole rupees.";
}

function settingsChanged(): boolean {
  if (!data) return false;
  const s = data.settings;
  return (
    Number(setFx.value) !== s.fx_inr_per_usd ||
    Number(setMarkup.value) !== s.markup_pct ||
    Number(setMin.value) * 100 !== s.min_topup_paise ||
    Number(setMax.value) * 100 !== s.max_topup_paise ||
    (setSignups.getAttribute("aria-checked") === "true") !== s.signups_open
  );
}

function markDirty(): void {
  example();
  const empty = [setFx, setMarkup, setMin, setMax].some((i) => i.value === "");
  saveSettings.disabled = !settingsChanged() || empty;
  settingsMsg.textContent = saveSettings.disabled ? "" : "unsaved changes";
}

for (const i of [setFx, setMarkup, setMin, setMax]) i.addEventListener("input", markDirty);
setSignups.addEventListener("click", () => {
  setToggle(setSignups.getAttribute("aria-checked") !== "true");
  markDirty();
});

settingsForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!data) return;
  const s = data.settings;
  const change: Record<string, unknown> = { action: "settings" };
  if (Number(setFx.value) !== s.fx_inr_per_usd) change.fxInrPerUsd = Number(setFx.value);
  if (Number(setMarkup.value) !== s.markup_pct) change.markupPct = Number(setMarkup.value);
  if (Number(setMin.value) * 100 !== s.min_topup_paise) change.minTopupInr = Number(setMin.value);
  if (Number(setMax.value) * 100 !== s.max_topup_paise) change.maxTopupInr = Number(setMax.value);
  const open = setSignups.getAttribute("aria-checked") === "true";
  if (open !== s.signups_open) change.signupsOpen = open;
  saveSettings.disabled = true;
  settingsMsg.textContent = "saving";
  const { status, body } = await api<{ ok?: boolean }>({ method: "POST", body: JSON.stringify(change) });
  if (status !== 200) {
    settingsMsg.textContent = body.error ?? "Couldn't save.";
    saveSettings.disabled = false;
    return;
  }
  settingsMsg.textContent = "saved";
  await load();
});

search.addEventListener("input", renderPeople);
$("refresh").addEventListener("click", () => void load());
// Everything starts hidden; onSession shows the right view once sign-in state is known.
