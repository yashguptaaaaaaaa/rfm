/**
 * The four server endpoints, written as plain (Request) -> Response functions so
 * they can be tested without a server. Nothing runs on muapi unless a signed-in
 * user asked for it with a valid job, and the money is held first.
 */
import { okGuideUrl, planJob, withMedia, type JobKind, type JobSpec } from "../src/core/jobs.ts";
import type { Pose } from "../src/core/camera.ts";
import { MuapiError, type Muapi } from "./muapi.ts";
import { LedgerError, type Auth, type Ledger, type Me, type User } from "./supabase.ts";
import { formatInr, priceInPaise, type PriceSettings } from "../src/core/pricing.ts";

export interface Deps {
  muapi: Muapi;
  auth: Auth;
  ledger: Ledger;
  /** Which media URLs a job may point at. Default: https only. The dev back end also allows its localhost files. */
  allowMediaUrl?: (url: string) => boolean;
  /** Lower-case emails allowed on the admin page (from ADMIN_EMAILS). */
  adminEmails?: string[];
  /**
   * Lets signed-in people add pretend money with POST /api/wallet. ONLY the dev
   * back end sets this. With no payment gateway yet, production never does.
   */
  testTopups?: boolean;
}

/** Admin if listed in ADMIN_EMAILS, or flagged in the database. */
export function isAdmin(user: User, me: Me | null, deps: Deps): boolean {
  const email = (user.email ?? "").toLowerCase();
  return (email !== "" && (deps.adminEmails ?? []).includes(email)) || me?.is_admin === true;
}

const httpsOnly = (url: string): boolean => /^https:\/\/[^\s]+$/.test(url);

/** Biggest file we hand an upload link for. */
export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;

const KINDS: JobKind[] = ["expand-image", "angle-image", "expand-video", "angle-video"];

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export const fail = (status: number, error: string, code?: string): Response => json(status, { error, ...(code ? { code } : {}) });

export async function signedIn(req: Request, deps: Deps): Promise<User | Response> {
  const h = req.headers.get("authorization") ?? "";
  const token = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  const user = token ? await deps.auth.user(token) : null;
  return user ?? fail(401, "Sign in to continue.", "SIGN_IN");
}

export async function body(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = (await req.json()) as unknown;
    return b && typeof b === "object" ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export const pricing = (me: Me): PriceSettings => ({ fxInrPerUsd: me.fx_inr_per_usd, markupPct: me.markup_pct });

/** What a person can still spend: balance minus what's held for running jobs. */
export const available = (me: Me): number => Math.max(0, me.balance_paise - me.held_paise);

function ledgerMessage(code: string, me: Me | null, needPaise = 0): string {
  if (code === "INSUFFICIENT_FUNDS") {
    const have = me ? available(me) : 0;
    if (needPaise > 0) return `This run needs ${formatInr(needPaise)} and you have ${formatInr(have)} to spend. Add money to continue.`;
    return have > 0 ? `You have ${formatInr(have)} to spend. Add money to continue.` : "Your wallet is empty. Add money to continue.";
  }
  if (code === "NO_PROFILE") return "Your account isn't set up yet. Sign out and in again.";
  return "Couldn't hold money for this run.";
}

function muapiMessage(err: unknown): string {
  if (err instanceof MuapiError) {
    if (err.status === 401 || err.status === 403) return "The service key isn't working. The host needs to check it.";
    if (err.status === 402 || /credit|balance|insufficient/i.test(err.message)) return "The service is out of credit. The host needs to top it up.";
    if (err.status === 422 || err.status === 400) return `The model couldn't use these settings: ${err.message}`;
    if (err.status === 429) return "Too many runs at once. Wait a moment and try again.";
    return "The model service had a problem. Try again in a moment.";
  }
  return "Couldn't reach the model service. Try again in a moment.";
}

/* ---------------- GET /api/me ---------------- */

export async function handleMe(req: Request, deps: Deps): Promise<Response> {
  const user = await signedIn(req, deps);
  if (user instanceof Response) return user;
  const me = await deps.ledger.me(user.id);
  if (!me) return fail(404, ledgerMessage("NO_PROFILE", null), "NO_PROFILE");
  return json(200, {
    email: me.email,
    isAdmin: isAdmin(user, me, deps),
    balancePaise: me.balance_paise,
    heldPaise: me.held_paise,
    availablePaise: available(me),
    fxInrPerUsd: me.fx_inr_per_usd,
    markupPct: me.markup_pct,
    minTopupPaise: me.min_topup_paise,
    maxTopupPaise: me.max_topup_paise,
    canAddMoney: deps.testTopups === true,
    testMoney: deps.testTopups === true,
    entries: me.entries.map((e) => ({ kind: e.kind, amountPaise: e.amount_paise, balanceAfterPaise: e.balance_after_paise, note: e.note, at: e.created_at })),
  });
}

/* ---------------- POST /api/upload ---------------- */

function safeName(name: string): string {
  const ext = /\.([a-z0-9]{2,5})$/i.exec(name)?.[1]?.toLowerCase() ?? "bin";
  const stem = name.replace(/\.[^.]*$/, "").replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "media";
  return `${stem}-${Date.now().toString(36)}.${ext}`;
}

export async function handleUpload(req: Request, deps: Deps): Promise<Response> {
  const user = await signedIn(req, deps);
  if (user instanceof Response) return user;
  const b = await body(req);
  const filename = typeof b?.filename === "string" ? b.filename : "";
  const size = typeof b?.size === "number" ? b.size : NaN;
  if (!filename || !Number.isFinite(size) || size <= 0) return fail(400, "Missing file details.");
  if (size > MAX_UPLOAD_BYTES) return fail(413, "That file is over 500 MB. Trim or compress it first.");
  if (!/\.(jpe?g|png|webp|mp4|m4v|mov|webm)$/i.test(filename)) return fail(415, "Use JPG, PNG, WebP, MP4, MOV or WebM.");

  // Don't hand out storage to people who can't run anything anyway.
  const me = await deps.ledger.me(user.id);
  if (!me) return fail(404, ledgerMessage("NO_PROFILE", null), "NO_PROFILE");
  if (available(me) < 100) return fail(402, ledgerMessage("INSUFFICIENT_FUNDS", me), "INSUFFICIENT_FUNDS");

  try {
    return json(200, await deps.muapi.uploadTarget(safeName(filename)));
  } catch (err) {
    return fail(502, muapiMessage(err));
  }
}

/* ---------------- PUT /api/upload?relay=1&name=... ---------------- */

/** Vercel caps request bodies near 4.5 MB, so the relay is for small files only. */
export const MAX_RELAY_BYTES = 4 * 1024 * 1024;

/** Fallback when the browser can't upload straight to muapi's storage. */
export async function handleUploadRelay(req: Request, deps: Deps): Promise<Response> {
  const user = await signedIn(req, deps);
  if (user instanceof Response) return user;
  const name = new URL(req.url).searchParams.get("name") ?? "";
  if (!/\.(jpe?g|png|webp|mp4|m4v|mov|webm)$/i.test(name)) return fail(415, "Use JPG, PNG, WebP, MP4, MOV or WebM.");
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_RELAY_BYTES) return fail(413, "Too big to relay. The direct upload must work for this file.");

  const me = await deps.ledger.me(user.id);
  if (!me) return fail(404, ledgerMessage("NO_PROFILE", null), "NO_PROFILE");
  if (available(me) < 100) return fail(402, ledgerMessage("INSUFFICIENT_FUNDS", me), "INSUFFICIENT_FUNDS");

  const blob = await req.blob();
  if (blob.size === 0) return fail(400, "The file arrived empty.");
  if (blob.size > MAX_RELAY_BYTES) return fail(413, "Too big to relay. The direct upload must work for this file.");
  try {
    return json(200, { fileUrl: await deps.muapi.uploadFile(safeName(name), blob) });
  } catch (err) {
    return fail(502, muapiMessage(err));
  }
}

/* ---------------- POST /api/jobs ---------------- */

function readPose(v: unknown): Pose | undefined {
  if (!v || typeof v !== "object") return undefined;
  const p = v as Record<string, unknown>;
  const n = (k: string): number => (typeof p[k] === "number" && Number.isFinite(p[k]) ? (p[k] as number) : NaN);
  const pose = { azimuth: n("azimuth"), elevation: n("elevation"), roll: n("roll"), distance: n("distance") };
  return Object.values(pose).every(Number.isFinite) ? pose : undefined;
}

/** Rebuild the spec from untrusted JSON, keeping only known fields of the right type. */
export function readSpec(v: unknown): JobSpec | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Record<string, unknown>;
  if (!KINDS.includes(s.kind as JobKind)) return null;
  const finite = (x: unknown): number | undefined => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
  const width = finite(s.width);
  const height = finite(s.height);
  if (!width || !height) return null;
  const spec: JobSpec = { kind: s.kind as JobKind, width, height };
  const duration = finite(s.duration);
  if (duration !== undefined) spec.duration = duration;
  if (typeof s.ratioId === "string") spec.ratioId = s.ratioId.slice(0, 12);
  if (typeof s.centred === "boolean") spec.centred = s.centred;
  const an = s.anchor as Record<string, unknown> | undefined;
  if (an && typeof an === "object") {
    const ax = finite(an.x);
    const ay = finite(an.y);
    if (ax !== undefined && ay !== undefined) spec.anchor = { x: ax, y: ay };
  }
  if (typeof s.prompt === "string") spec.prompt = s.prompt.slice(0, 400);
  const pose = readPose(s.pose);
  if (pose) spec.pose = pose;
  // planJob only accepts models and settings from its own list.
  if (typeof s.model === "string") spec.model = s.model.slice(0, 60);
  if (typeof s.tier === "string") spec.tier = s.tier.slice(0, 12);
  if (okGuideUrl(s.guideUrl)) spec.guideUrl = s.guideUrl;
  return spec;
}

export async function handleSubmit(req: Request, deps: Deps): Promise<Response> {
  const user = await signedIn(req, deps);
  if (user instanceof Response) return user;
  const b = await body(req);
  const spec = readSpec(b?.spec);
  if (!spec) return fail(400, "Missing or invalid job settings.");
  const mediaUrl = typeof b?.mediaUrl === "string" ? b.mediaUrl : "";
  if (!(deps.allowMediaUrl ?? httpsOnly)(mediaUrl)) return fail(400, "Upload the media first.");

  // The server decides the model and price from the spec, never the browser.
  const planned = planJob(spec);
  if ("error" in planned) return fail(400, planned.error);
  const plan = planned.plan;

  // Hold the worst case in rupees, at today's rate and margin.
  const me = await deps.ledger.me(user.id);
  if (!me) return fail(404, ledgerMessage("NO_PROFILE", null), "NO_PROFILE");
  const hold = priceInPaise(plan.reserve, pricing(me));
  let runId: string;
  try {
    runId = await deps.ledger.reserve(user.id, plan.kind, plan.model, hold);
  } catch (err) {
    if (err instanceof LedgerError) {
      const now = await deps.ledger.me(user.id).catch(() => me);
      return fail(402, ledgerMessage(err.code, now, hold), err.code);
    }
    throw err;
  }

  try {
    const { requestId } = await deps.muapi.submit(plan.model, withMedia(plan, mediaUrl));
    await deps.ledger.attach(runId, requestId);
  } catch (err) {
    // Nothing ran: give the held credit back.
    await deps.ledger.settle(runId, "failed", null, null, err instanceof Error ? err.message.slice(0, 300) : "submit failed");
    return fail(502, muapiMessage(err));
  }

  return json(202, {
    runId,
    model: plan.modelName,
    pricePaise: priceInPaise(plan.estimate, pricing(me)),
    heldPaise: hold,
    notes: plan.notes,
    tag: plan.tag,
  });
}

/* ---------------- GET /api/jobs?run=<id> ---------------- */

export async function handlePoll(req: Request, deps: Deps): Promise<Response> {
  const user = await signedIn(req, deps);
  if (user instanceof Response) return user;
  const runId = new URL(req.url).searchParams.get("run") ?? "";
  const run = await deps.ledger.getRun(runId);
  // Someone else's run looks exactly like a missing one.
  if (!run || run.user_id !== user.id) return fail(404, "Run not found.");

  const done = (status: "completed" | "failed", outputUrl: string | null, error: string | null, chargedPaise: number): Response =>
    json(200, { status, outputUrl, error, chargedPaise });

  if (run.status === "completed" || run.status === "failed") return done(run.status, run.output_url, run.error, run.charged_paise ?? 0);
  if (!run.request_id) return json(200, { status: "pending", phase: "starting" });

  let r;
  try {
    r = await deps.muapi.result(run.request_id);
  } catch {
    // A hiccup reading the status isn't a failed run; the browser just asks again.
    return json(200, { status: "pending", phase: "checking" });
  }
  if (r.status === "pending") return json(200, { status: "pending", phase: r.phase });

  if (r.status === "completed") {
    // Charge muapi's real cost at our rate; the database falls back to the hold if it didn't say.
    const out = r.outputs[0] ?? null;
    const charged = await deps.ledger.settle(run.id, "completed", r.costUsd ?? null, out, null);
    return done("completed", out, null, charged);
  }

  // A failed run costs the person nothing (we absorb it if muapi didn't refund us).
  const error = r.error ? `The model couldn't finish: ${r.error}` : "The model couldn't finish this one.";
  await deps.ledger.settle(run.id, "failed", r.refunded === false ? (r.costUsd ?? null) : null, null, error);
  return done("failed", null, error, 0);
}

/* ---------------- POST /api/wallet ---------------- */

/**
 * Add money. There's no payment gateway yet, so this only works with test money
 * on the dev back end; production answers "not open yet". When a gateway lands,
 * its verified webhook credits the wallet (kind "topup", ref = payment id).
 */
export async function handleWallet(req: Request, deps: Deps): Promise<Response> {
  const user = await signedIn(req, deps);
  if (user instanceof Response) return user;
  if (deps.testTopups !== true) return fail(501, "Adding money opens soon. Until then the host can add it for you.", "PAYMENTS_CLOSED");
  const me = await deps.ledger.me(user.id);
  if (!me) return fail(404, ledgerMessage("NO_PROFILE", null), "NO_PROFILE");
  const b = await body(req);
  const amount = typeof b?.amountPaise === "number" ? b.amountPaise : NaN;
  if (!Number.isInteger(amount) || amount % 100 !== 0) return fail(400, "Pick an amount in whole rupees.");
  if (amount < me.min_topup_paise || amount > me.max_topup_paise) {
    return fail(400, `Add between ${formatInr(me.min_topup_paise)} and ${formatInr(me.max_topup_paise)}.`);
  }
  const ref = `test_${crypto.randomUUID()}`;
  const balance = await deps.ledger.credit(user.id, amount, "topup", ref, "Test money");
  return json(200, { balancePaise: balance });
}
