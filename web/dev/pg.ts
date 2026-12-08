/**
 * A real Postgres (PGlite, WebAssembly) with just enough of Supabase stubbed
 * (auth.users, auth.uid(), the three roles) to run our migration unchanged.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { AdminOverview, Ledger, Me, RunRow } from "../server/supabase.ts";
import { LEDGER_CODES, LedgerError, normaliseMe, normaliseOverview, normaliseRun } from "../server/supabase.ts";

const MIGRATIONS = new URL("../../supabase/migrations/", import.meta.url);

export async function freshDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
  `);
  // Every migration, in file-name order, exactly as Supabase would apply them.
  const dir = fileURLToPath(MIGRATIONS);
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(new URL(f, MIGRATIONS), "utf8"));
  }
  return db;
}

let n = 0;
export async function signUp(db: PGlite, email = `u${++n}@test.dev`): Promise<string> {
  const id = crypto.randomUUID();
  await db.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
  return id;
}

async function call<T>(db: PGlite, sql: string, args: unknown[]): Promise<T> {
  try {
    const r = await db.query<Record<string, unknown>>(sql, args);
    return Object.values(r.rows[0] ?? {})[0] as T;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const code = LEDGER_CODES.find((k) => msg.includes(k));
    throw code ? new LedgerError(code) : e;
  }
}

const num = (v: unknown): number => Number(v ?? 0);

/** The same Ledger interface the server uses, backed by the real SQL functions. */
export function pgLedger(db: PGlite): Ledger {
  return {
    reserve: (u, k, m, hold) => call<string>(db, "select public.reserve_run($1, $2, $3, $4)", [u, k, m, hold]),
    attach: async (r, q) => {
      await call(db, "select public.attach_request($1, $2)", [r, q]);
    },
    settle: async (r, s, c, o, e) => num(await call(db, "select public.settle_run($1, $2, $3, $4, $5)", [r, s, c, o, e])),
    async getRun(id) {
      const r = await db.query<RunRow>("select * from public.runs where id = $1", [id]);
      return r.rows[0] ? normaliseRun(r.rows[0]) : null;
    },
    async me(userId) {
      const m = await call<Me | null>(db, "select public.get_me($1)", [userId]);
      return m ? normaliseMe(m) : null;
    },
    credit: async (u, amount, kind, ref, note) =>
      num(await call(db, "select public.credit_wallet($1, $2, $3, $4, $5)", [u, amount, kind, ref, note])),
    async adminOverview(rows) {
      return normaliseOverview(await call<AdminOverview>(db, "select public.admin_overview($1)", [rows]));
    },
    adminUpdateSettings: async (c) => {
      await call(db, "select public.admin_update_settings($1, $2, $3, $4, $5)", [
        c.fxInrPerUsd,
        c.markupPct,
        c.minTopupPaise,
        c.maxTopupPaise,
        c.signupsOpen,
      ]);
    },
  };
}

/** A person's wallet, straight from the table. */
export async function wallet(db: PGlite, id: string): Promise<{ balance: number; held: number }> {
  const r = await db.query<{ balance_paise: string; held_paise: string }>(
    "select balance_paise, held_paise from public.profiles where id = $1",
    [id],
  );
  const p = r.rows[0];
  if (!p) throw new Error("no profile");
  return { balance: num(p.balance_paise), held: num(p.held_paise) };
}
