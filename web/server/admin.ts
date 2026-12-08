/**
 * Host admin endpoints. Only signed-in admins (ADMIN_EMAILS, or flagged in the
 * database) get in; everyone else sees a plain 404, so the page isn't advertised.
 *   GET  /api/admin                       overview + muapi balance
 *   POST /api/admin {action:"settings"}   rate, margin, top-up limits, sign-ups switch
 *   POST /api/admin {action:"adjust"}     add or remove money for one person, with a note
 */
import { body, fail, isAdmin, json, signedIn, type Deps } from "./handlers.ts";
import { LedgerError, type User } from "./supabase.ts";

/** Biggest single admin change: ₹1,00,000. */
const MAX_ADJUST_PAISE = 10_000_000;

async function admin(req: Request, deps: Deps): Promise<User | Response> {
  const user = await signedIn(req, deps);
  if (user instanceof Response) return user;
  const me = await deps.ledger.me(user.id);
  return isAdmin(user, me, deps) ? user : fail(404, "Not found.");
}

/** A number from untrusted JSON. undefined = not given, null = given but invalid. */
function number(v: unknown, min: number, max: number): number | null | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

/** Whole rupees from untrusted JSON, as paise. */
function rupees(v: unknown, min: number, max: number): number | null | undefined {
  const n = number(v, min, max);
  if (n === undefined || n === null) return n;
  return Number.isInteger(n) ? n * 100 : null;
}

export async function handleAdminGet(req: Request, deps: Deps): Promise<Response> {
  const user = await admin(req, deps);
  if (user instanceof Response) return user;
  const [overview, balance] = await Promise.all([
    deps.ledger.adminOverview(50),
    deps.muapi.balance().then(
      (b) => ({ usd: b, error: null as string | null }),
      () => ({ usd: null, error: "Couldn't read the muapi balance." }),
    ),
  ]);
  // What muapi would charge us if everyone spent their whole balance, at list price:
  // balances are marked up, so this is the most the float must cover.
  const s = overview.settings;
  const liabilityUsd = overview.totals.balances_paise / 100 / s.fx_inr_per_usd / (1 + s.markup_pct / 100);
  return json(200, {
    ...overview,
    liability_usd: Math.round(liabilityUsd * 100) / 100,
    muapi_balance_usd: balance.usd,
    muapi_balance_error: balance.error,
  });
}

export async function handleAdminPost(req: Request, deps: Deps): Promise<Response> {
  const user = await admin(req, deps);
  if (user instanceof Response) return user;
  const b = await body(req);
  if (!b) return fail(400, "Missing details.");

  try {
    if (b.action === "settings") {
      const fx = number(b.fxInrPerUsd, 1, 1000);
      const markup = number(b.markupPct, 0, 500);
      const minTopup = rupees(b.minTopupInr, 1, 1_000_000);
      const maxTopup = rupees(b.maxTopupInr, 1, 1_000_000);
      if (fx === null) return fail(400, "The rate must be between 1 and 1000 rupees per dollar.");
      if (markup === null) return fail(400, "The margin must be between 0% and 500%.");
      if (minTopup === null || maxTopup === null) return fail(400, "Top-up limits must be whole rupees.");
      const signups = typeof b.signupsOpen === "boolean" ? b.signupsOpen : undefined;
      if ([fx, markup, minTopup, maxTopup, signups].every((x) => x === undefined)) return fail(400, "Nothing to change.");
      await deps.ledger.adminUpdateSettings({
        fxInrPerUsd: fx ?? null,
        markupPct: markup ?? null,
        minTopupPaise: minTopup ?? null,
        maxTopupPaise: maxTopup ?? null,
        signupsOpen: signups ?? null,
      });
      return json(200, { ok: true });
    }
    if (b.action === "adjust") {
      const userId = typeof b.userId === "string" ? b.userId : "";
      if (!/^[0-9a-f-]{36}$/i.test(userId)) return fail(400, "Unknown person.");
      const amount = rupees(b.amountInr, -MAX_ADJUST_PAISE / 100, MAX_ADJUST_PAISE / 100);
      if (amount === undefined || amount === null || amount === 0) return fail(400, "Enter a whole-rupee amount, + to add or − to remove.");
      const note = typeof b.note === "string" ? b.note.trim().slice(0, 200) : "";
      if (!note) return fail(400, "Add a short note saying why.");
      const balance = await deps.ledger.credit(userId, amount, "adjust", null, `${note} (by ${user.email ?? "admin"})`);
      return json(200, { ok: true, balancePaise: balance });
    }
  } catch (err) {
    if (err instanceof LedgerError) {
      const msg =
        err.code === "NO_PROFILE"
          ? "That person no longer exists."
          : err.code === "INSUFFICIENT_FUNDS"
            ? "That would take them below what's held for their running jobs."
            : "That amount isn't allowed.";
      return fail(400, msg, err.code);
    }
    throw err;
  }
  return fail(400, "Unknown action.");
}
