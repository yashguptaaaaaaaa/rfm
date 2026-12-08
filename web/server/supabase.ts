/**
 * Supabase over plain HTTP (no SDK): check who's signed in, and move money
 * through the SQL functions in supabase/migrations. Server side only: the
 * service-role key bypasses row-level security. All money is in paise.
 */

export interface User {
  id: string;
  email: string | null;
}

export interface RunRow {
  id: string;
  user_id: string;
  kind: string;
  model: string;
  request_id: string | null;
  held_paise: number;
  cost_usd: number | null;
  charged_paise: number | null;
  status: "reserved" | "submitted" | "completed" | "failed";
  output_url: string | null;
  error: string | null;
}

export interface WalletEntry {
  kind: "topup" | "run" | "adjust";
  amount_paise: number;
  balance_after_paise: number;
  note: string | null;
  created_at: string;
}

export interface Me {
  email: string | null;
  is_admin: boolean;
  balance_paise: number;
  held_paise: number;
  fx_inr_per_usd: number;
  markup_pct: number;
  min_topup_paise: number;
  max_topup_paise: number;
  signups_open: boolean;
  entries: WalletEntry[];
}

export interface Auth {
  /** The signed-in user for a Supabase access token, or null. */
  user(token: string): Promise<User | null>;
}

export interface AdminPerson {
  id: string;
  email: string | null;
  balance_paise: number;
  held_paise: number;
  spent_paise: number;
  is_admin: boolean;
  created_at: string;
  runs: number;
  last_run_at: string | null;
}

export interface AdminRun {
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
  finished_at: string | null;
}

export interface AdminEntry {
  id: number;
  email: string | null;
  kind: "topup" | "adjust";
  amount_paise: number;
  balance_after_paise: number;
  ref: string | null;
  note: string | null;
  created_at: string;
}

export interface AdminSettings {
  fx_inr_per_usd: number;
  markup_pct: number;
  min_topup_paise: number;
  max_topup_paise: number;
  signups_open: boolean;
  updated_at: string;
}

export interface AdminOverview {
  settings: AdminSettings;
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
  people: AdminPerson[];
  recent_runs: AdminRun[];
  recent_entries: AdminEntry[];
}

export interface SettingsChange {
  fxInrPerUsd: number | null;
  markupPct: number | null;
  minTopupPaise: number | null;
  maxTopupPaise: number | null;
  signupsOpen: boolean | null;
}

export interface Ledger {
  /** Hold the worst-case price for a new run. */
  reserve(userId: string, kind: string, model: string, holdPaise: number): Promise<string>;
  attach(runId: string, requestId: string): Promise<void>;
  /** Release the hold and charge the real price. Returns paise charged. */
  settle(runId: string, status: "completed" | "failed", costUsd: number | null, outputUrl: string | null, error: string | null): Promise<number>;
  getRun(runId: string): Promise<RunRow | null>;
  me(userId: string): Promise<Me | null>;
  /** Add money (topup, idempotent on ref) or change a balance (adjust, may be negative). Returns the new balance. */
  credit(userId: string, amountPaise: number, kind: "topup" | "adjust", ref: string | null, note: string | null): Promise<number>;
  adminOverview(rows: number): Promise<AdminOverview>;
  adminUpdateSettings(change: SettingsChange): Promise<void>;
}

function num(v: unknown): number {
  return typeof v === "number" ? v : Number(v ?? 0);
}
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));

/** Postgres numerics and bigints arrive as strings over JSON; make them numbers. */
export function normaliseMe(m: Me): Me {
  return {
    ...m,
    balance_paise: num(m.balance_paise),
    held_paise: num(m.held_paise),
    fx_inr_per_usd: num(m.fx_inr_per_usd),
    markup_pct: num(m.markup_pct),
    min_topup_paise: num(m.min_topup_paise),
    max_topup_paise: num(m.max_topup_paise),
    entries: (m.entries ?? []).map((e) => ({ ...e, amount_paise: num(e.amount_paise), balance_after_paise: num(e.balance_after_paise) })),
  };
}

export function normaliseRun(r: RunRow): RunRow {
  return { ...r, held_paise: num(r.held_paise), cost_usd: numOrNull(r.cost_usd), charged_paise: numOrNull(r.charged_paise) };
}

export function normaliseOverview(o: AdminOverview): AdminOverview {
  const s = o.settings;
  const t = o.totals;
  return {
    settings: {
      ...s,
      fx_inr_per_usd: num(s.fx_inr_per_usd),
      markup_pct: num(s.markup_pct),
      min_topup_paise: num(s.min_topup_paise),
      max_topup_paise: num(s.max_topup_paise),
    },
    totals: {
      people: num(t.people),
      balances_paise: num(t.balances_paise),
      held_paise: num(t.held_paise),
      topped_up_paise: num(t.topped_up_paise),
      charged_paise: num(t.charged_paise),
      model_cost_usd: num(t.model_cost_usd),
      runs: num(t.runs),
      runs_24h: num(t.runs_24h),
    },
    people: (o.people ?? []).map((p) => ({
      ...p,
      balance_paise: num(p.balance_paise),
      held_paise: num(p.held_paise),
      spent_paise: num(p.spent_paise),
      runs: num(p.runs),
    })),
    recent_runs: (o.recent_runs ?? []).map((r) => ({
      ...r,
      held_paise: num(r.held_paise),
      charged_paise: numOrNull(r.charged_paise),
      cost_usd: numOrNull(r.cost_usd),
    })),
    recent_entries: (o.recent_entries ?? []).map((e) => ({ ...e, amount_paise: num(e.amount_paise), balance_after_paise: num(e.balance_after_paise) })),
  };
}

/** Raised by the SQL functions: INSUFFICIENT_FUNDS, NO_PROFILE, ... */
export class LedgerError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

export const LEDGER_CODES = ["INSUFFICIENT_FUNDS", "NO_PROFILE", "BAD_AMOUNT", "BAD_STATUS", "BAD_KIND", "SIGNUPS_CLOSED"];

type Fetch = typeof fetch;

export function createSupabase(url: string, anonKey: string, serviceKey: string, fetchImpl: Fetch = fetch): { auth: Auth; ledger: Ledger } {
  const base = url.replace(/\/+$/, "");
  // New-style secret keys (sb_secret_...) aren't JWTs: they go in `apikey` only, and
  // Supabase rejects them as a Bearer token. Legacy service_role JWTs need both.
  const service: Record<string, string> = { apikey: serviceKey, "Content-Type": "application/json" };
  if (!serviceKey.startsWith("sb_")) service.Authorization = `Bearer ${serviceKey}`;

  async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    const res = await fetchImpl(`${base}/rest/v1/rpc/${fn}`, { method: "POST", headers: service, body: JSON.stringify(args) });
    const text = await res.text();
    if (!res.ok) {
      let message = text;
      try {
        message = (JSON.parse(text) as { message?: string }).message ?? text;
      } catch {
        /* not JSON */
      }
      const code = LEDGER_CODES.find((k) => message.includes(k));
      throw code ? new LedgerError(code) : new Error(`Database error (${res.status}): ${message.slice(0, 200)}`);
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  const auth: Auth = {
    async user(token) {
      if (!token) return null;
      const res = await fetchImpl(`${base}/auth/v1/user`, { headers: { apikey: anonKey, Authorization: `Bearer ${token}` } });
      if (!res.ok) return null;
      const j = (await res.json()) as { id?: string; email?: string | null };
      return j.id ? { id: j.id, email: j.email ?? null } : null;
    },
  };

  const ledger: Ledger = {
    reserve: (userId, kind, model, hold) => rpc<string>("reserve_run", { p_user: userId, p_kind: kind, p_model: model, p_hold: hold }),
    attach: async (runId, requestId) => {
      await rpc("attach_request", { p_run: runId, p_request: requestId });
    },
    settle: async (runId, status, costUsd, outputUrl, error) =>
      num(await rpc("settle_run", { p_run: runId, p_status: status, p_cost_usd: costUsd, p_output: outputUrl, p_error: error })),
    async getRun(runId) {
      if (!/^[0-9a-f-]{36}$/i.test(runId)) return null;
      const res = await fetchImpl(`${base}/rest/v1/runs?id=eq.${runId}&select=*`, { headers: service });
      if (!res.ok) throw new Error(`Database error (${res.status})`);
      const rows = (await res.json()) as RunRow[];
      return rows[0] ? normaliseRun(rows[0]) : null;
    },
    async me(userId) {
      const m = await rpc<Me | null>("get_me", { p_user: userId });
      return m ? normaliseMe(m) : null;
    },
    credit: async (userId, amount, kind, ref, note) =>
      num(await rpc("credit_wallet", { p_user: userId, p_amount: amount, p_kind: kind, p_ref: ref, p_note: note })),
    adminOverview: async (rows) => normaliseOverview(await rpc<AdminOverview>("admin_overview", { p_rows: rows })),
    adminUpdateSettings: async (c) => {
      await rpc("admin_update_settings", {
        p_fx: c.fxInrPerUsd,
        p_markup: c.markupPct,
        p_min_topup: c.minTopupPaise,
        p_max_topup: c.maxTopupPaise,
        p_signups: c.signupsOpen,
      });
    },
  };

  return { auth, ledger };
}
