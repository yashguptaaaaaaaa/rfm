/**
 * Rupee pricing. Models are priced by muapi in US dollars; users pay in rupees.
 * Price = dollar cost x exchange rate x (1 + margin), rounded UP to whole rupees,
 * so a user is never charged a fraction and we never lose a fraction.
 * All money is held in paise (integers) to avoid floating-point drift.
 *
 * The same function runs in the browser (to show prices) and in SQL (to charge),
 * so test cases here mirror `price_paise()` in the wallet migration.
 */

export interface PriceSettings {
  /** Rupees per US dollar, set by the host. */
  fxInrPerUsd: number;
  /** Margin over cost, in percent (25 = 25%). */
  markupPct: number;
}

/** Defaults until the host sets real values in admin. */
export const DEFAULT_PRICING: PriceSettings = { fxInrPerUsd: 90, markupPct: 25 };

/** Dollar cost -> paise charged, rounded up to a whole rupee. Zero stays zero. */
export function priceInPaise(usd: number, s: PriceSettings): number {
  if (!(usd > 0)) return 0;
  const rupees = usd * s.fxInrPerUsd * (1 + s.markupPct / 100);
  // Tiny epsilon so 3.0000000001 (float noise) doesn't become ₹4.
  return Math.ceil(rupees - 1e-9) * 100;
}

/** "₹4", "₹1,250", or "₹12.50" when there are paise. */
export function formatInr(paise: number): string {
  const neg = paise < 0;
  const abs = Math.abs(Math.round(paise));
  const rupees = Math.floor(abs / 100);
  const p = abs % 100;
  const whole = rupees.toLocaleString("en-IN");
  return `${neg ? "−" : ""}₹${whole}${p ? `.${String(p).padStart(2, "0")}` : ""}`;
}

/** Preset top-up amounts, in paise. */
export const TOPUP_PRESETS = [10000, 25000, 50000, 100000];
