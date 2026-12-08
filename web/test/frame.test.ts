import { test } from "node:test";
import assert from "node:assert/strict";
import { computeExpand, describeRatio, parseCustom, CENTER } from "../src/core/frame.ts";

test("landscape to 9:16 keeps width and grows height, centred", () => {
  const e = computeExpand(1920, 1080, 9 / 16, CENTER, { even: true });
  assert.equal(e.outW, 1920);
  assert.equal(e.outH, 3414); // 3413.33 rounds to 3413, then up to even
  assert.equal(e.offsetX, 0);
  assert.equal(e.offsetY, 1167);
  assert.equal(e.noop, false);
});

test("anchor top puts the original at y = 0, bottom at the end", () => {
  assert.equal(computeExpand(1920, 1080, 9 / 16, { x: 0.5, y: 0 }).offsetY, 0);
  const b = computeExpand(1920, 1080, 9 / 16, { x: 0.5, y: 1 });
  assert.equal(b.offsetY, b.outH - 1080);
});

test("landscape to 21:9 grows width only", () => {
  const e = computeExpand(1920, 1080, 21 / 9);
  assert.equal(e.outW, 2520);
  assert.equal(e.outH, 1080);
  assert.equal(e.offsetX, 300);
  assert.equal(e.offsetY, 0);
});

test("portrait to 16:9 grows width", () => {
  const e = computeExpand(1080, 1920, 16 / 9, CENTER, { even: true });
  assert.equal(e.outH, 1920);
  assert.equal(e.outW, 3414);
});

test("same ratio is a no-op", () => {
  const e = computeExpand(1920, 1080, 16 / 9);
  assert.equal(e.noop, true);
  assert.equal(e.added, 0);
  assert.deepEqual([e.outW, e.outH], [1920, 1080]);
});

test("output is never smaller than the source, odd sizes included", () => {
  const e = computeExpand(1001, 999, 1.2, CENTER, { even: true });
  assert.ok(e.outW >= 1001 && e.outH >= 999);
  assert.equal(e.outW % 2, 0);
  assert.equal(e.outH % 2, 0);
});

test("added fraction: 16:9 to 1:1 roughly 78% more pixels", () => {
  const e = computeExpand(1920, 1080, 1);
  assert.equal(e.outW, 1920);
  assert.equal(e.outH, 1920);
  assert.ok(Math.abs(e.added - 0.7778) < 0.001);
});

test("rejects non-positive input", () => {
  assert.throws(() => computeExpand(0, 1080, 1));
  assert.throws(() => computeExpand(1920, 1080, 0));
});

test("describeRatio", () => {
  assert.equal(describeRatio(1920, 1080), "16:9");
  assert.equal(describeRatio(1080, 1350), "4:5");
  assert.equal(describeRatio(4096, 1716), "≈ 2.39:1");
  assert.equal(describeRatio(1998, 1080), "1.85:1");
});

test("parseCustom bounds", () => {
  assert.deepEqual(parseCustom(3, 2), { ratio: 1.5 });
  assert.ok("error" in parseCustom(5, 1));
  assert.ok("error" in parseCustom(0, 1));
});
