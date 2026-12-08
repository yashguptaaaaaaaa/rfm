/** Wallet money rules, run against real Postgres via PGlite. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { freshDb, pgLedger, signUp, wallet } from "./pg-harness.ts";
import { LedgerError } from "../server/supabase.ts";

const rejectsWith = async (p: Promise<unknown>, code: string) =>
  assert.rejects(p, (e: unknown) => e instanceof LedgerError && e.code === code);

test("sign-up starts with an empty wallet", async () => {
  const db = await freshDb();
  const id = await signUp(db);
  assert.deepEqual(await wallet(db, id), { balance: 0, held: 0 });
  await db.close();
});

test("top-up adds money once per payment reference", async () => {
  const db = await freshDb();
  const L = pgLedger(db);
  const id = await signUp(db);
  assert.equal(await L.credit(id, 50000, "topup", "pay_1", "test"), 50000);
  // A retried webhook with the same reference changes nothing.
  assert.equal(await L.credit(id, 50000, "topup", "pay_1", "test"), 50000);
  assert.equal(await L.credit(id, 10000, "topup", "pay_2", "test"), 60000);
  await rejectsWith(L.credit(id, -100, "topup", "pay_3", null), "BAD_AMOUNT");
  const me = await L.me(id);
  assert.equal(me?.entries.length, 2);
  await db.close();
});

test("a run needs enough money: hold, then charge the real price", async () => {
  const db = await freshDb();
  const L = pgLedger(db);
  const id = await signUp(db);
  await rejectsWith(L.reserve(id, "expand-video", "luma-flash-reframe", 6300), "INSUFFICIENT_FUNDS");
  await L.credit(id, 10000, "topup", "pay_1", null); // ₹100
  const run = await L.reserve(id, "expand-video", "luma-flash-reframe", 6300); // hold ₹63
  assert.deepEqual(await wallet(db, id), { balance: 10000, held: 6300 });
  await rejectsWith(L.reserve(id, "angle-video", "runway-aleph-v2v", 4000), "INSUFFICIENT_FUNDS"); // only ₹37 free
  await L.attach(run, "req-1");
  // muapi says it cost $0.35: 0.35 x 90 x 1.25 = 39.375 -> ₹40
  const charged = await L.settle(run, "completed", 0.35, "https://cdn/out.mp4", null);
  assert.equal(charged, 4000);
  assert.deepEqual(await wallet(db, id), { balance: 6000, held: 0 });
  // Settling twice charges nothing more.
  await L.settle(run, "completed", 0.35, "https://cdn/out.mp4", null);
  assert.deepEqual(await wallet(db, id), { balance: 6000, held: 0 });
  const me = await L.me(id);
  assert.equal(me?.entries[0]?.kind, "run");
  assert.equal(me?.entries[0]?.amount_paise, -4000);
  await db.close();
});

test("a failed run gives the hold back and costs nothing", async () => {
  const db = await freshDb();
  const L = pgLedger(db);
  const id = await signUp(db);
  await L.credit(id, 5000, "topup", "p", null);
  const run = await L.reserve(id, "angle-image", "face-expression-change", 500);
  assert.equal(await L.settle(run, "failed", 0, null, "boom"), 0);
  assert.deepEqual(await wallet(db, id), { balance: 5000, held: 0 });
  await db.close();
});

test("a charge never takes the balance below zero; unknown cost charges the hold", async () => {
  const db = await freshDb();
  const L = pgLedger(db);
  const id = await signUp(db);
  await L.credit(id, 3000, "topup", "p", null);
  const r1 = await L.reserve(id, "angle-video", "runway-aleph-v2v", 2500);
  assert.equal(await L.settle(r1, "completed", 5, "x", null), 3000); // $5 would be ₹563; capped at what's there
  assert.deepEqual(await wallet(db, id), { balance: 0, held: 0 });
  await L.credit(id, 1000, "topup", "p2", null);
  const r2 = await L.reserve(id, "angle-image", "face-expression-change", 500);
  assert.equal(await L.settle(r2, "completed", null, "x", null), 500);
  await db.close();
});

test("price_paise follows the settings", async () => {
  const db = await freshDb();
  const L = pgLedger(db);
  const q = async (usd: number) => Number((await db.query<{ p: string }>("select public.price_paise($1) as p", [usd])).rows[0]?.p);
  assert.equal(await q(0.03), 400);
  assert.equal(await q(0.15), 1700);
  await L.adminUpdateSettings({ fxInrPerUsd: 100, markupPct: 25, minTopupPaise: null, maxTopupPaise: null, signupsOpen: null });
  assert.equal(await q(0.08), 1000); // exactly ₹10, not ₹11
  assert.equal(await q(0), 0);
  await db.close();
});

test("admin adjust can add or remove money, but not below what's held", async () => {
  const db = await freshDb();
  const L = pgLedger(db);
  const id = await signUp(db);
  await L.credit(id, 2000, "adjust", null, "beta gift");
  await L.reserve(id, "angle-image", "face-expression-change", 1500);
  await rejectsWith(L.credit(id, -1000, "adjust", null, "oops"), "INSUFFICIENT_FUNDS");
  assert.equal(await L.credit(id, -500, "adjust", null, "correction"), 1500);
  await db.close();
});

test("closing sign-ups blocks new accounts", async () => {
  const db = await freshDb();
  await db.exec("update public.settings set signups_open = false");
  await assert.rejects(signUp(db), /SIGNUPS_CLOSED/);
  await db.close();
});

test("admin overview: what users hold, revenue, model cost", async () => {
  const db = await freshDb();
  const L = pgLedger(db);
  const a = await signUp(db, "a@test.dev");
  const b = await signUp(db, "b@test.dev");
  await L.credit(a, 50000, "topup", "pa", null);
  await L.credit(b, 10000, "topup", "pb", null);
  const r = await L.reserve(b, "expand-image", "ideogram-v3-reframe", 1700);
  await L.settle(r, "completed", 0.15, "x", null);
  await L.reserve(a, "angle-video", "runway-aleph-v2v", 11300); // still running
  const o = await L.adminOverview(10);
  assert.equal(o.settings.fx_inr_per_usd, 90);
  assert.equal(o.settings.markup_pct, 25);
  assert.equal(o.totals.people, 2);
  assert.equal(o.totals.balances_paise, 58300);
  assert.equal(o.totals.held_paise, 11300);
  assert.equal(o.totals.topped_up_paise, 60000);
  assert.equal(o.totals.charged_paise, 1700);
  assert.equal(o.totals.model_cost_usd, 0.15);
  assert.equal(o.people[0]?.email, "a@test.dev");
  assert.equal(o.people.find((p) => p.email === "b@test.dev")?.spent_paise, 1700);
  assert.equal(o.recent_runs.length, 2);
  assert.equal(o.recent_entries.length, 2);
  await db.close();
});

test("admin settings: bad values refused, min must not exceed max", async () => {
  const db = await freshDb();
  const L = pgLedger(db);
  const none = { fxInrPerUsd: null, markupPct: null, minTopupPaise: null, maxTopupPaise: null, signupsOpen: null };
  await rejectsWith(L.adminUpdateSettings({ ...none, fxInrPerUsd: 0 }), "BAD_AMOUNT");
  await rejectsWith(L.adminUpdateSettings({ ...none, markupPct: -1 }), "BAD_AMOUNT");
  await rejectsWith(L.adminUpdateSettings({ ...none, minTopupPaise: 5000000 }), "BAD_AMOUNT");
  await L.adminUpdateSettings({ ...none, markupPct: 30, signupsOpen: false });
  const o = await L.adminOverview(1);
  assert.deepEqual([o.settings.markup_pct, o.settings.signups_open], [30, false]);
  await db.close();
});

test("browsers can't call the money functions", async () => {
  const db = await freshDb();
  const id = await signUp(db);
  await db.exec("set role authenticated");
  await assert.rejects(db.query("select public.credit_wallet($1, 100000, 'topup', 'x', null)", [id]), /permission denied/);
  await assert.rejects(db.query("select public.reserve_run($1, 'x', 'y', 1)", [id]), /permission denied/);
  await db.exec("reset role");
  await db.close();
});
