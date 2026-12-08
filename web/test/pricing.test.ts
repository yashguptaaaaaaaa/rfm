import { test } from "node:test";
import assert from "node:assert/strict";
import { formatInr, priceInPaise, DEFAULT_PRICING } from "../src/core/pricing.ts";

const s = { fxInrPerUsd: 90, markupPct: 25 };

test("price: dollars x rate x margin, rounded up to whole rupees", () => {
  assert.equal(priceInPaise(0.03, s), 400); // 3.375 -> ₹4
  assert.equal(priceInPaise(0.04, s), 500); // 4.5 -> ₹5
  assert.equal(priceInPaise(0.15, s), 1700); // 16.875 -> ₹17
  assert.equal(priceInPaise(1.09, s), 12300); // 122.625 -> ₹123
});

test("price: exact rupees stay exact despite float noise", () => {
  // 0.2 * 90 * 1.25 = 22.500000000000004 in floats -> ₹23 (it really is 22.5)
  assert.equal(priceInPaise(0.2, s), 2300);
  // 0.08 * 100 * 1.25 = 10.000000000000002 in floats; must be ₹10, not ₹11
  assert.equal(priceInPaise(0.08, { fxInrPerUsd: 100, markupPct: 25 }), 1000);
});

test("price: zero and nonsense cost nothing", () => {
  assert.equal(priceInPaise(0, s), 0);
  assert.equal(priceInPaise(-1, s), 0);
  assert.equal(priceInPaise(Number.NaN, s), 0);
});

test("price: margin and rate are respected", () => {
  assert.equal(priceInPaise(1, { fxInrPerUsd: 90, markupPct: 0 }), 9000);
  assert.equal(priceInPaise(1, { fxInrPerUsd: 85.5, markupPct: 10 }), 9500); // 94.05 -> ₹95
  assert.deepEqual(DEFAULT_PRICING, { fxInrPerUsd: 90, markupPct: 25 });
});

test("formatInr: Indian grouping, paise only when present", () => {
  assert.equal(formatInr(400), "₹4");
  assert.equal(formatInr(125000), "₹1,250");
  assert.equal(formatInr(1250), "₹12.50");
  assert.equal(formatInr(12345678), "₹1,23,456.78");
  assert.equal(formatInr(-500), "−₹5");
  assert.equal(formatInr(0), "₹0");
});
