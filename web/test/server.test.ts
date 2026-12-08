/** Server endpoints end to end: real Postgres (PGlite), fake muapi, fake sign-in. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMe, handlePoll, handleSubmit, handleUpload, handleUploadRelay, handleWallet, readSpec, type Deps } from "../server/handlers.ts";
import { handleAdminGet, handleAdminPost } from "../server/admin.ts";
import { createMuapi, normaliseResult, normaliseUploadTarget, MuapiError, type Muapi, type MuResult } from "../server/muapi.ts";
import { createSupabase, LedgerError } from "../server/supabase.ts";
import { freshDb, pgLedger, signUp, wallet } from "./pg-harness.ts";

interface FakeMuapi extends Muapi {
  submitted: { model: string; input: Record<string, unknown> }[];
  next: MuResult;
  failSubmit: MuapiError | null;
}

function fakeMuapi(): FakeMuapi {
  const m: FakeMuapi = {
    submitted: [],
    next: { status: "pending", phase: "processing", outputs: [] },
    failSubmit: null,
    async submit(model, input) {
      if (m.failSubmit) throw m.failSubmit;
      m.submitted.push({ model, input });
      return { requestId: `req-${m.submitted.length}` };
    },
    async result() {
      return m.next;
    },
    async uploadTarget(filename) {
      return { method: "PUT", url: `https://s3.example/put/${filename}`, fileUrl: `https://cdn.example/${filename}` };
    },
    async uploadFile(filename, blob) {
      return `https://cdn.example/relayed/${filename}?bytes=${blob.size}`;
    },
    async balance() {
      return 40;
    },
  };
  return m;
}

async function setup() {
  const db = await freshDb();
  const alice = await signUp(db, "alice@test.dev");
  const bob = await signUp(db, "bob@test.dev");
  const tokens: Record<string, { id: string; email: string }> = {
    "tok-alice": { id: alice, email: "alice@test.dev" },
    "tok-bob": { id: bob, email: "bob@test.dev" },
  };
  const muapi = fakeMuapi();
  const ledger = pgLedger(db);
  // Alice has ₹100 in her wallet; Bob has nothing.
  await ledger.credit(alice, 10000, "topup", "pay_alice", null);
  const deps: Deps = { muapi, ledger, auth: { user: async (t) => tokens[t] ?? null }, adminEmails: ["boss@test.dev"] };
  tokens["tok-boss"] = { id: await signUp(db, "boss@test.dev"), email: "boss@test.dev" };
  return { db, alice, bob, muapi, deps };
}

const req = (method: string, path: string, token: string | null, body?: unknown): Request =>
  new Request(`https://reframe.test${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

const angleSpec = { kind: "angle-image", width: 1920, height: 1080, pose: { azimuth: 32, elevation: 35, roll: 0, distance: 1 } };
const videoSpec = { kind: "expand-video", width: 1920, height: 1080, duration: 6, ratioId: "9:16" };

test("every endpoint needs a sign-in", async () => {
  const { db, deps } = await setup();
  for (const r of [
    handleMe(req("GET", "/api/me", null), deps),
    handleUpload(req("POST", "/api/upload", "bad-token", { filename: "a.jpg", size: 10 }), deps),
    handleSubmit(req("POST", "/api/jobs", null, { spec: angleSpec, mediaUrl: "https://x/a.jpg" }), deps),
    handlePoll(req("GET", "/api/jobs?run=x", null), deps),
    handleWallet(req("POST", "/api/wallet", null, { amountPaise: 10000 }), deps),
  ]) {
    const res = await r;
    assert.equal(res.status, 401);
    assert.equal((await res.json()).code, "SIGN_IN");
  }
  await db.close();
});

test("me: shows my wallet, the pricing and my history", async () => {
  const { db, deps } = await setup();
  const res = await handleMe(req("GET", "/api/me", "tok-alice"), deps);
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.email, "alice@test.dev");
  assert.equal(j.balancePaise, 10000);
  assert.equal(j.availablePaise, 10000);
  assert.deepEqual([j.fxInrPerUsd, j.markupPct], [90, 25]);
  assert.equal(j.canAddMoney, false);
  assert.equal(j.entries[0].kind, "topup");
  assert.equal(j.entries[0].amountPaise, 10000);
  await db.close();
});

test("upload: an empty wallet can't upload (nothing to run it with)", async () => {
  const { db, deps } = await setup();
  const res = await handleUpload(req("POST", "/api/upload", "tok-bob", { filename: "a.jpg", size: 10 }), deps);
  assert.equal(res.status, 402);
  const j = await res.json();
  assert.equal(j.code, "INSUFFICIENT_FUNDS");
  assert.match(j.error, /wallet is empty/);
  await db.close();
});

test("upload: hands out a target, refuses huge or odd files", async () => {
  const { db, deps } = await setup();
  const ok = await handleUpload(req("POST", "/api/upload", "tok-alice", { filename: "My Beach!.JPG", size: 2e6 }), deps);
  assert.equal(ok.status, 200);
  const t = await ok.json();
  assert.equal(t.method, "PUT");
  assert.match(t.fileUrl, /^https:\/\/cdn\.example\/My-Beach-[a-z0-9]+\.jpg$/);
  assert.equal((await handleUpload(req("POST", "/api/upload", "tok-alice", { filename: "a.mp4", size: 6e8 }), deps)).status, 413);
  assert.equal((await handleUpload(req("POST", "/api/upload", "tok-alice", { filename: "a.exe", size: 10 }), deps)).status, 415);
  await db.close();
});

test("submit: server picks model and price from the spec, holds credit, sends to muapi", async () => {
  const { db, alice, muapi, deps } = await setup();
  const res = await handleSubmit(req("POST", "/api/jobs", "tok-alice", { spec: videoSpec, mediaUrl: "https://cdn.example/clip.mp4" }), deps);
  assert.equal(res.status, 202);
  const j = await res.json();
  assert.equal(j.model, "Luma Reframe");
  assert.equal(muapi.submitted[0]?.model, "luma-flash-reframe");
  assert.deepEqual(muapi.submitted[0]?.input, { aspect_ratio: "9:16", duration: 8, video_url: "https://cdn.example/clip.mp4" });
  // 6 s runs as 8 s: worst case $0.25 x 8/5 = $0.40 -> 0.40 x 90 x 1.25 = 45 -> hold ₹45.
  assert.equal(j.heldPaise, 4500);
  assert.equal(j.pricePaise, 2900);
  assert.deepEqual(await wallet(db, alice), { balance: 10000, held: 4500 });
  await db.close();
});

test("submit: junk is dropped; unknown models, bad kinds and missing media refused", async () => {
  const { db, muapi, deps } = await setup();
  const unknown = { ...angleSpec, model: "some-expensive-model" };
  assert.equal((await handleSubmit(req("POST", "/api/jobs", "tok-alice", { spec: unknown, mediaUrl: "https://cdn.example/a.jpg" }), deps)).status, 400);
  const sneaky = { ...angleSpec, estimate: 0, reserve: 0 };
  const res = await handleSubmit(req("POST", "/api/jobs", "tok-alice", { spec: sneaky, mediaUrl: "https://cdn.example/a.jpg" }), deps);
  assert.equal(res.status, 202);
  assert.equal(muapi.submitted[0]?.model, "face-expression-change");
  assert.equal((await handleSubmit(req("POST", "/api/jobs", "tok-alice", { spec: { ...angleSpec, kind: "mine-bitcoin" }, mediaUrl: "https://x/a" }), deps)).status, 400);
  assert.equal((await handleSubmit(req("POST", "/api/jobs", "tok-alice", { spec: angleSpec, mediaUrl: "file:///etc/passwd" }), deps)).status, 400);
  await db.close();
});

test("submit: not enough money is refused with the amounts in rupees", async () => {
  const { db, bob, deps } = await setup();
  await deps.ledger.credit(bob, 2000, "adjust", null, "gift");
  const res = await handleSubmit(req("POST", "/api/jobs", "tok-bob", { spec: videoSpec, mediaUrl: "https://cdn.example/c.mp4" }), deps);
  assert.equal(res.status, 402);
  const j = await res.json();
  assert.equal(j.code, "INSUFFICIENT_FUNDS");
  assert.equal(j.error, "This run needs ₹45 and you have ₹20 to spend. Add money to continue.");
  assert.deepEqual(await wallet(db, bob), { balance: 2000, held: 0 });
  await db.close();
});

test("submit: if muapi refuses, the held credit comes straight back", async () => {
  const { db, alice, muapi, deps } = await setup();
  muapi.failSubmit = new MuapiError(402, "Insufficient credits");
  const res = await handleSubmit(req("POST", "/api/jobs", "tok-alice", { spec: angleSpec, mediaUrl: "https://cdn.example/a.jpg" }), deps);
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /out of credit/);
  assert.deepEqual(await wallet(db, alice), { balance: 10000, held: 0 });
  await db.close();
});

test("poll: pending, then completed with muapi's real cost", async () => {
  const { db, alice, muapi, deps } = await setup();
  const sub = await (await handleSubmit(req("POST", "/api/jobs", "tok-alice", { spec: videoSpec, mediaUrl: "https://cdn.example/c.mp4" }), deps)).json();
  const poll = () => handlePoll(req("GET", `/api/jobs?run=${sub.runId}`, "tok-alice"), deps);

  let j = await (await poll()).json();
  assert.deepEqual(j, { status: "pending", phase: "processing" });

  muapi.next = { status: "completed", phase: "completed", outputs: ["https://cdn.muapi.ai/out.mp4"], costUsd: 0.35 };
  j = await (await poll()).json();
  assert.equal(j.status, "completed");
  assert.equal(j.outputUrl, "https://cdn.muapi.ai/out.mp4");
  assert.equal(j.chargedPaise, 4000); // $0.35 -> ₹40, not the ₹45 held
  assert.deepEqual(await wallet(db, alice), { balance: 6000, held: 0 });

  // Later polls answer from the database; nothing is charged twice.
  muapi.next = { status: "completed", phase: "completed", outputs: ["https://cdn.muapi.ai/out.mp4"], costUsd: 9 };
  j = await (await poll()).json();
  assert.equal(j.chargedPaise, 4000);
  assert.deepEqual(await wallet(db, alice), { balance: 6000, held: 0 });
  await db.close();
});

test("poll: a failed run costs nothing; someone else's run is invisible", async () => {
  const { db, alice, muapi, deps } = await setup();
  const sub = await (await handleSubmit(req("POST", "/api/jobs", "tok-alice", { spec: angleSpec, mediaUrl: "https://cdn.example/a.jpg" }), deps)).json();
  assert.equal((await handlePoll(req("GET", `/api/jobs?run=${sub.runId}`, "tok-bob"), deps)).status, 404);
  muapi.next = { status: "failed", phase: "failed", outputs: [], error: "NSFW detected", refunded: true, costUsd: 0.04 };
  const j = await (await handlePoll(req("GET", `/api/jobs?run=${sub.runId}`, "tok-alice"), deps)).json();
  assert.equal(j.status, "failed");
  assert.match(j.error, /NSFW detected/);
  assert.equal(j.chargedPaise, 0);
  assert.deepEqual(await wallet(db, alice), { balance: 10000, held: 0 });
  await db.close();
});

test("readSpec keeps only known, well-typed fields", () => {
  assert.equal(readSpec({ kind: "expand-image", width: "1920", height: 1080 }), null);
  const s = readSpec({ kind: "angle-image", width: 10, height: 10, pose: { azimuth: 1, elevation: 2, roll: 0, distance: 1 }, extra: 1 });
  assert.deepEqual(Object.keys(s ?? {}).sort(), ["height", "kind", "pose", "width"]);
});

test("normaliseResult: muapi statuses and cost", () => {
  assert.equal(normaliseResult({ status: "queued" }).status, "pending");
  const done = normaliseResult({ status: "completed", outputs: ["u"], cost: { amount_usd: 0.04, refunded: false } });
  assert.deepEqual(done, { status: "completed", phase: "completed", outputs: ["u"], costUsd: 0.04, refunded: false });
  assert.equal(normaliseResult({ status: "completed", outputs: [] }).status, "failed");
  assert.equal(normaliseResult({ status: "cancelled" }).status, "failed");
});

test("result: a failed run sent as an HTTP error reads as a plain failure", async () => {
  const body = { detail: { id: "b4bd5168", status: "failed", error: "Connection error: Operation timed out (Connection timed out)" } };
  const fake = (async () => new Response(JSON.stringify(body), { status: 500 })) as typeof fetch;
  const r = await createMuapi("k", fake, "https://mu.test").result("b4bd5168");
  assert.equal(r.status, "failed");
  assert.match(r.error ?? "", /^muapi lost the connection/);
  const other = (async () => new Response(JSON.stringify({ detail: "Not found" }), { status: 404 })) as typeof fetch;
  await assert.rejects(createMuapi("k", other, "https://mu.test").result("x"), /Not found/);
});

test("normaliseUploadTarget: PUT style, presigned POST style, and unknown", () => {
  assert.deepEqual(normaliseUploadTarget({ upload_url: "https://s3/put", file_url: "https://cdn/f.jpg" }), {
    method: "PUT",
    url: "https://s3/put",
    fileUrl: "https://cdn/f.jpg",
  });
  const post = normaliseUploadTarget({ data: { presigned: { url: "https://s3/", fields: { key: "k" } }, public_url: "https://cdn/k" } });
  assert.equal(post.method, "POST");
  assert.deepEqual(post.fields, { key: "k" });
  assert.throws(() => normaliseUploadTarget({ something: "else" }), /keys: something/);
});

test("supabase client maps database errors to ledger codes", async () => {
  const fakeFetch = (async () =>
    new Response(JSON.stringify({ code: "P0001", message: "INSUFFICIENT_FUNDS" }), { status: 400 })) as unknown as typeof fetch;
  const { ledger } = createSupabase("https://p.supabase.co", "anon", "service", fakeFetch);
  await assert.rejects(ledger.reserve("u", "k", "m", 1), (e: unknown) => e instanceof LedgerError && e.code === "INSUFFICIENT_FUNDS");
});

test("upload relay: small files go through us, big ones are refused", async () => {
  const { db, deps } = await setup();
  const small = new Request("https://reframe.test/api/upload?relay=1&name=shot.jpg", {
    method: "PUT",
    headers: { Authorization: "Bearer tok-alice", "Content-Type": "image/jpeg" },
    body: new Uint8Array(1234),
  });
  const ok = await handleUploadRelay(small, deps);
  assert.equal(ok.status, 200);
  assert.match((await ok.json()).fileUrl, /relayed\/shot-[a-z0-9]+\.jpg\?bytes=1234$/);
  const big = new Request("https://reframe.test/api/upload?relay=1&name=clip.mp4", {
    method: "PUT",
    headers: { Authorization: "Bearer tok-alice", "Content-Length": String(5 * 1024 * 1024) },
    body: new Uint8Array(10),
  });
  assert.equal((await handleUploadRelay(big, deps)).status, 413);
  await db.close();
});

test("submit: media URL rule is https-only unless the deps say otherwise", async () => {
  const { db, deps } = await setup();
  const local = { spec: angleSpec, mediaUrl: "http://localhost:5189/__dev/files/a.jpg" };
  assert.equal((await handleSubmit(req("POST", "/api/jobs", "tok-alice", local), deps)).status, 400);
  const devDeps: Deps = { ...deps, allowMediaUrl: (u) => u.startsWith("http://localhost:5189/__dev/files/") };
  assert.equal((await handleSubmit(req("POST", "/api/jobs", "tok-alice", local), devDeps)).status, 202);
  await db.close();
});

test("wallet: test money only when the deps allow it, within the limits", async () => {
  const { db, bob, deps } = await setup();
  const closed = await handleWallet(req("POST", "/api/wallet", "tok-bob", { amountPaise: 10000 }), deps);
  assert.equal(closed.status, 501);
  assert.equal((await closed.json()).code, "PAYMENTS_CLOSED");
  const dev: Deps = { ...deps, testTopups: true };
  assert.equal((await handleWallet(req("POST", "/api/wallet", "tok-bob", { amountPaise: 5000 }), dev)).status, 400); // below ₹100
  assert.equal((await handleWallet(req("POST", "/api/wallet", "tok-bob", { amountPaise: 10050 }), dev)).status, 400); // not whole rupees
  const ok = await handleWallet(req("POST", "/api/wallet", "tok-bob", { amountPaise: 25000 }), dev);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).balancePaise, 25000);
  assert.deepEqual(await wallet(db, bob), { balance: 25000, held: 0 });
  await db.close();
});

test("admin: hidden from everyone else; overview shows what users hold vs the muapi float", async () => {
  const { db, deps } = await setup();
  assert.equal((await handleAdminGet(req("GET", "/api/admin", "tok-alice"), deps)).status, 404);
  const res = await handleAdminGet(req("GET", "/api/admin", "tok-boss"), deps);
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.totals.balances_paise, 10000);
  assert.equal(j.muapi_balance_usd, 40);
  // ₹100 of balances at 90/$ and +25% is at most $0.89 of muapi spend.
  assert.equal(j.liability_usd, 0.89);
  await db.close();
});

test("admin: change settings and adjust a wallet with a note", async () => {
  const { db, bob, deps } = await setup();
  const post = (b: unknown) => handleAdminPost(req("POST", "/api/admin", "tok-boss", b), deps);
  assert.equal((await handleAdminPost(req("POST", "/api/admin", "tok-alice", { action: "settings", markupPct: 0 }), deps)).status, 404);
  assert.equal((await post({ action: "settings", markupPct: 900 })).status, 400);
  assert.equal((await post({ action: "settings", fxInrPerUsd: 88.5, markupPct: 30, minTopupInr: 50 })).status, 200);
  const me = await (await handleMe(req("GET", "/api/me", "tok-bob"), deps)).json();
  assert.deepEqual([me.fxInrPerUsd, me.markupPct, me.minTopupPaise], [88.5, 30, 5000]);
  assert.equal((await post({ action: "adjust", userId: bob, amountInr: 50 })).status, 400); // needs a note
  assert.equal((await post({ action: "adjust", userId: bob, amountInr: 1.5, note: "x" })).status, 400); // whole rupees
  const ok = await post({ action: "adjust", userId: bob, amountInr: 50, note: "beta tester" });
  assert.equal((await ok.json()).balancePaise, 5000);
  const neg = await post({ action: "adjust", userId: bob, amountInr: -80, note: "oops" });
  assert.equal((await neg.json()).code, "INSUFFICIENT_FUNDS");
  assert.deepEqual(await wallet(db, bob), { balance: 5000, held: 0 });
  await db.close();
});

test("supabase client: new secret keys go in apikey only; legacy keys also as Bearer", async () => {
  const seen: Record<string, string>[] = [];
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    seen.push(init.headers as Record<string, string>);
    return new Response("null", { status: 200 });
  }) as unknown as typeof fetch;
  await createSupabase("https://p.supabase.co", "sb_publishable_x", "sb_secret_x", fakeFetch).ledger.attach("r", "q");
  await createSupabase("https://p.supabase.co", "anon", "eyJlegacy", fakeFetch).ledger.attach("r", "q");
  assert.equal(seen[0]?.apikey, "sb_secret_x");
  assert.equal(seen[0]?.Authorization, undefined);
  assert.equal(seen[1]?.Authorization, "Bearer eyJlegacy");
});
