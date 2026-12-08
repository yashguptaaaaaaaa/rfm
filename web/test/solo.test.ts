/** Solo mode: passcode gate, server-side planning, fake muapi only. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleSolo, MIN_PASSCODE, type SoloDeps } from "../server/solo.ts";
import type { Muapi, MuResult } from "../server/muapi.ts";

const PASS = "correct-horse-battery";

function deps(passcode: string | undefined = PASS) {
  const submitted: { model: string; input: Record<string, unknown> }[] = [];
  let next: MuResult = { status: "pending", phase: "processing", outputs: [] };
  const muapi: Muapi = {
    async submit(model, input) {
      submitted.push({ model, input });
      return { requestId: "req-1" };
    },
    async result() {
      return next;
    },
    async uploadTarget(f) {
      return { method: "PUT", url: `https://s3.example/${f}`, fileUrl: `https://cdn.example/${f}` };
    },
    async uploadFile(f, b) {
      return `https://cdn.example/relayed/${f}?bytes=${b.size}`;
    },
    async balance() {
      return 12.5;
    },
  };
  const d: SoloDeps = { muapi, passcode };
  return { d, submitted, setNext: (r: MuResult) => (next = r) };
}

const call = (method: string, q: string, pass: string | null, body?: unknown) =>
  new Request(`https://reframe.test/api/solo?${q}`, {
    method,
    headers: { ...(pass !== null ? { "x-rfm-pass": pass } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });

test("solo is off without a long enough passcode", async () => {
  for (const p of [undefined, "", "x".repeat(MIN_PASSCODE - 1)]) {
    const r = await handleSolo(call("GET", "do=check", p ?? ""), { ...deps().d, passcode: p });
    assert.equal(r.status, 503);
  }
});

test("wrong or missing passcode is refused, right one gets the balance", async () => {
  const { d } = deps();
  assert.equal((await handleSolo(call("GET", "do=check", null), d)).status, 401);
  assert.equal((await handleSolo(call("GET", "do=check", "nope"), d)).status, 401);
  const ok = await handleSolo(call("GET", "do=check", PASS), d);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true, balanceUsd: 12.5 });
});

test("submit re-plans on the server and passes the media URL", async () => {
  const { d, submitted } = deps();
  const spec = { kind: "expand-image", width: 1200, height: 800, ratioId: "9:16", centred: true, prompt: "" };
  assert.equal((await handleSolo(call("POST", "do=submit", PASS, { spec: { ...spec, model: "evil-model" }, mediaUrl: "https://cdn.example/a.png" }), d)).status, 400);
  assert.equal(submitted.length, 0);
  const r = await handleSolo(call("POST", "do=submit", PASS, { spec, mediaUrl: "https://cdn.example/a.png" }), d);
  assert.equal(r.status, 202);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0]!.model, "ideogram-v3-reframe");
  assert.ok(JSON.stringify(submitted[0]!.input).includes("https://cdn.example/a.png"));
});

test("submit refuses non-https media and bad specs", async () => {
  const { d, submitted } = deps();
  const spec = { kind: "expand-image", width: 1200, height: 800, ratioId: "9:16", centred: true };
  assert.equal((await handleSolo(call("POST", "do=submit", PASS, { spec, mediaUrl: "http://x/a.png" }), d)).status, 400);
  assert.equal((await handleSolo(call("POST", "do=submit", PASS, { spec: { kind: "nope" }, mediaUrl: "https://x/a.png" }), d)).status, 400);
  assert.equal(submitted.length, 0);
});

test("upload target, relay and poll", async () => {
  const { d, setNext } = deps();
  const up = await handleSolo(call("POST", "do=upload", PASS, { filename: "shot.jpg", size: 1000 }), d);
  assert.equal(up.status, 200);
  assert.equal(((await up.json()) as { method: string }).method, "PUT");
  assert.equal((await handleSolo(call("POST", "do=upload", PASS, { filename: "x.exe", size: 10 }), d)).status, 415);
  const relay = await handleSolo(call("PUT", "do=relay&name=shot.jpg", PASS, "abc"), d);
  assert.match(((await relay.json()) as { fileUrl: string }).fileUrl, /relayed\/shot-.*\.jpg\?bytes=3/);
  setNext({ status: "completed", phase: "completed", outputs: ["https://cdn.example/out.png"], costUsd: 0.15 });
  const p = await handleSolo(call("GET", "do=poll&id=req-1", PASS), d);
  assert.deepEqual(await p.json(), { status: "completed", phase: "completed", outputUrl: "https://cdn.example/out.png", error: null });
  assert.equal((await handleSolo(call("GET", "do=poll&id=../x", PASS), d)).status, 400);
});
