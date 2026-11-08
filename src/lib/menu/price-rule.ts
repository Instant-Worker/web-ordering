/**
 * The price rule of the bulk bar (ORD2-09): pure integer maths, shared by the server (which builds the operations) and
 * the screen (which shows «contoh hasil» while the owner types). Whole rupiah; percentages are basis points
 * (1050 = 10,5%), so no floating point is involved.
 */
import { PRICE_MAX_RUPIAH } from "@/lib/menu/price-input";

/** A rule the owner typed that cannot be applied; the message is shown as is. */
export class PriceRuleError extends Error {}

export interface PriceRule {
  mode: "percent_up" | "percent_down" | "set";
  /** Basis points for the percent modes, rupiah for "set". */
  value: number;
  round?: { to: 100 | 500 | 1000; direction: "nearest" | "up" | "down" };
  target: { kind: "base" } | { kind: "store"; storeId: string; channel: string };
}

const BASIS_POINTS_MAX = 1_000_000;

export function checkPriceRule(rule: PriceRule): void {
  if (!Number.isInteger(rule.value) || rule.value < 0) throw new PriceRuleError("Nilai aturan harga harus angka bulat, tanpa pecahan.");
  if (rule.mode === "set" && rule.value > PRICE_MAX_RUPIAH) throw new PriceRuleError("Harga terlalu besar.");
  if (rule.mode !== "set" && rule.value > BASIS_POINTS_MAX) throw new PriceRuleError("Persentase terlalu besar.");
  if (rule.round && ![100, 500, 1000].includes(rule.round.to)) throw new PriceRuleError("Pembulatan hanya ke 100, 500 atau 1.000.");
}

/** Half rounds up, in integers: `price * basisPoints / 10000`. */
const share = (price: number, basisPoints: number) => Math.floor((price * basisPoints + 5000) / 10_000);

function roundTo(price: number, round: NonNullable<PriceRule["round"]>): number {
  const { to, direction } = round;
  const rest = price % to;
  if (rest === 0) return price;
  const down = price - rest;
  if (direction === "down") return down;
  if (direction === "up") return down + to;
  return rest * 2 >= to ? down + to : down;
}

/** The new price for one old price; clamped to 0 .. PRICE_MAX_RUPIAH. */
export function applyPriceRule(rule: PriceRule, price: number): number {
  checkPriceRule(rule);
  const raw = rule.mode === "set" ? rule.value : rule.mode === "percent_up" ? price + share(price, rule.value) : price - share(price, rule.value);
  const rounded = rule.round ? roundTo(Math.max(0, raw), rule.round) : raw;
  return Math.min(PRICE_MAX_RUPIAH, Math.max(0, rounded));
}

/** «Contoh hasil»: up to `limit` old and new prices for the picked items. */
export function previewPriceRule(rule: PriceRule, prices: readonly number[], limit = 3): { before: number; after: number }[] {
  return prices.slice(0, limit).map((before) => ({ before, after: applyPriceRule(rule, before) }));
}

