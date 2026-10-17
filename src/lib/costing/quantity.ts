/**
 * Ingredient quantities and their cost (ADR-051). A quantity is an integer count of thousandths of the
 * ingredient's unit ("milli"): 18 g is 18000, half a piece is 500. Money is integer rupiah. Nothing
 * here goes through a floating-point number: input is parsed as a string and cost is divided in BigInt.
 */

export const INGREDIENT_UNITS = ["g", "ml", "pcs"] as const;
export type IngredientUnit = (typeof INGREDIENT_UNITS)[number];

export const UNIT_LABELS: Record<IngredientUnit, string> = {
  g: "gram (g)",
  ml: "mililiter (ml)",
  pcs: "buah (pcs)",
};

/** Thousandths in one unit. */
export const MILLI = 1000;
/** The largest quantity staff may type: one million units. */
export const QUANTITY_MAX_MILLI = 1_000_000 * MILLI;

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

export function isIngredientUnit(value: string): value is IngredientUnit {
  return (INGREDIENT_UNITS as readonly string[]).includes(value);
}

/**
 * Reads a quantity as staff type it, in Indonesian notation: "18", "0,5", "1.000" (a dot groups
 * thousands) or "1.000,25". At most three decimals, so "0,0005" is refused instead of rounded away.
 */
export function parseQuantity(input: string, label: string, { allowZero = false } = {}): Parsed<number> {
  const text = input.trim().replace(/\s+/g, "");
  const match = /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,3}))?$/.exec(text);
  if (!match) {
    return { ok: false, error: `${label} harus angka, misalnya 18, 0,5 atau 1.000 (paling banyak 3 angka di belakang koma).` };
  }
  const whole = match[1].replaceAll(".", "");
  if (whole.length > 7) return { ok: false, error: `${label} terlalu besar.` };
  const milli = Number(whole) * MILLI + Number((match[2] ?? "").padEnd(3, "0"));
  if (milli > QUANTITY_MAX_MILLI) return { ok: false, error: `${label} terlalu besar.` };
  if (milli === 0 && !allowZero) return { ok: false, error: `${label} harus lebih dari 0.` };
  return { ok: true, value: milli };
}

/** "18", "0,5", "1.000,25": the quantity in the notation parseQuantity reads, without the unit. */
export function formatQuantityNumber(milli: number): string {
  const sign = milli < 0 ? "-" : "";
  const abs = Math.abs(milli);
  const whole = Math.trunc(abs / MILLI).toLocaleString("id-ID");
  const fraction = String(abs % MILLI).padStart(3, "0").replace(/0+$/, "");
  return `${sign}${whole}${fraction ? `,${fraction}` : ""}`;
}

export function formatQuantity(milli: number, unit: IngredientUnit): string {
  return `${formatQuantityNumber(milli)} ${unit}`;
}

// BigInt() instead of literals: the TypeScript target is below ES2020.
const ZERO = BigInt(0);
const TWO = BigInt(2);
const TEN = BigInt(10);
const BASIS_POINTS = BigInt(10_000);

/** numerator / denominator rounded half away from zero; denominator > 0. */
function divideRounded(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < ZERO;
  const abs = negative ? -numerator : numerator;
  const rounded = (TWO * abs + denominator) / (TWO * denominator);
  return negative ? -rounded : rounded;
}

/**
 * What a quantity costs, in whole rupiah: qty × pack cost / pack size, exact and rounded half up
 * once. 18 g of coffee bought at Rp250.000 per 1.000 g costs Rp4.500.
 */
export function costOf(qtyMilli: number, packCost: number, packQtyMilli: number): number {
  if (!Number.isSafeInteger(qtyMilli) || !Number.isSafeInteger(packCost) || !Number.isSafeInteger(packQtyMilli) || packQtyMilli <= 0) {
    throw new RangeError("costOf takes integer quantities and rupiah, and a pack size above 0");
  }
  return Number(divideRounded(BigInt(qtyMilli) * BigInt(packCost), BigInt(packQtyMilli)));
}

/**
 * Food cost as a share of the price, in basis points (3125 = 31,25%). Null when there is no cost to
 * show (no recipe) or no price to compare with, so a dish without a recipe never reads as 0%.
 */
export function foodCostShare(foodCost: number | null, price: number): number | null {
  if (foodCost === null || price <= 0) return null;
  return Number(divideRounded(BigInt(foodCost) * BASIS_POINTS, BigInt(price)));
}

/** "31,3%": basis points with one decimal. */
export function formatShare(basisPoints: number): string {
  const tenths = Number(divideRounded(BigInt(basisPoints), TEN));
  const sign = tenths < 0 ? "-" : "";
  const abs = Math.abs(tenths);
  return `${sign}${Math.trunc(abs / 10)},${abs % 10}%`;
}

/** A purchase price older than this is flagged in Studio, so staff update it (ADR-051). */
export const PRICE_STALE_DAYS = 30;

export function isPriceStale(pricedAt: Date, now: number = Date.now()): boolean {
  return now - pricedAt.getTime() > PRICE_STALE_DAYS * 24 * 60 * 60 * 1000;
}

/** A new purchase price this many times higher or lower than the one in use needs a confirmation. */
export const PRICE_JUMP = 3;

/**
 * True when `packCost` for `packQtyMilli` is more than PRICE_JUMP times the current unit price, or
 * less than a PRICE_JUMP-th of it. Compared with BigInt cross-multiplication, never a float.
 */
export function priceJumps(current: { packCost: number; packQtyMilli: number }, next: { packCost: number; packQtyMilli: number }): boolean {
  if (current.packCost <= 0) return false;
  const now = BigInt(current.packCost) * BigInt(next.packQtyMilli);
  const then = BigInt(next.packCost) * BigInt(current.packQtyMilli);
  const jump = BigInt(PRICE_JUMP);
  return then > now * jump || then * jump < now;
}
