/*
 * Order totals in integer rupiah: subtotal, discount, charges (tax, service, packaging...) applied in
 * the merchant's configured sequence, then the rounding of the final total. Pure functions, shared by
 * every service that creates an order. Rates are percentages with up to three decimals, handled as
 * integers (thousandths of a percent) with BigInt so no floating point touches money (CLAUDE.md).
 */

export type ChargeBase = "subtotal" | "after_discount" | "running_total";
export type ChargeRounding = "round" | "floor" | "ceil";
export type TotalRounding = "none" | "nearest_100" | "down_100" | "up_100";

export interface ChargeRuleInput {
  ruleId: string | null;
  type: string;
  code: string;
  name: string;
  sequence: number;
  base: ChargeBase;
  /** Percentage as written in the database, e.g. "10.000". Null for a fixed amount. */
  rate: string | null;
  fixedAmount: number | null;
  isInclusive: boolean;
  exemptTaxCategoryIds: readonly string[] | null;
  rounding: ChargeRounding;
}

export interface PricedLine {
  lineTotal: number;
  taxCategoryId: string | null;
  /** A discount that belongs to this line alone (a dish promo), at most its total. */
  discount?: number;
}

export interface AppliedCharge {
  ruleId: string | null;
  type: string;
  code: string;
  name: string;
  sequence: number;
  base: ChargeBase;
  rate: string | null;
  baseAmount: number;
  amount: number;
  isInclusive: boolean;
  /** The rule as the order was priced with it, kept on the order so a later repricing does not read the live rule. */
  fixedAmount: number | null;
  exemptTaxCategoryIds: readonly string[] | null;
  rounding: ChargeRounding;
}

export interface OrderTotals {
  subtotal: number;
  discountTotal: number;
  charges: AppliedCharge[];
  /** Charges added on top of the prices; inclusive charges are already inside the subtotal. */
  chargeTotal: number;
  roundingAmount: number;
  grandTotal: number;
  /** The total rounding the order was priced with. */
  roundingMode: TotalRounding;
}

const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);
const THOUSAND = BigInt(1000);
/** 100% in thousandths of a percent. */
const HUNDRED_PERCENT = BigInt(100_000);

/** "10", "10.5", "10.000" → thousandths of a percent (10000, 10500, 10000). */
export function rateToMilli(rate: string): bigint {
  const match = /^(\d{1,3})(?:\.(\d{1,3}))?$/.exec(rate.trim());
  if (!match) throw new Error(`invalid charge rate ${rate}`);
  return BigInt(match[1]) * THOUSAND + BigInt((match[2] ?? "").padEnd(3, "0"));
}

/** numerator / denominator for non-negative integers, rounded as asked (half up for "round"). */
export function divide(numerator: bigint, denominator: bigint, mode: ChargeRounding): bigint {
  if (denominator <= ZERO) throw new Error("denominator must be positive");
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder === ZERO || mode === "floor") return quotient;
  if (mode === "ceil") return quotient + ONE;
  return remainder * TWO >= denominator ? quotient + ONE : quotient;
}

export function roundTotal(amount: number, mode: TotalRounding): number {
  if (mode === "none") return amount;
  const rest = amount % 100;
  if (rest === 0) return amount;
  if (mode === "down_100") return amount - rest;
  if (mode === "up_100") return amount + (100 - rest);
  return rest >= 50 ? amount + (100 - rest) : amount - rest;
}

/**
 * The rules one order uses: a store rule overrides the merchant rule with the same code (an inactive
 * store rule switches that charge off at the store), and a rule limited to channels applies only there.
 */
export function selectChargeRules<T extends { code: string; storeId: string | null; isActive: boolean; channels: readonly string[] | null }>(
  rules: readonly T[],
  storeId: string,
  channel: string,
): T[] {
  const byCode = new Map<string, T>();
  for (const rule of rules) {
    if (rule.storeId !== null && rule.storeId !== storeId) continue;
    const current = byCode.get(rule.code);
    if (!current || (current.storeId === null && rule.storeId !== null)) byCode.set(rule.code, rule);
  }
  return [...byCode.values()].filter((rule) => rule.isActive && (!rule.channels || rule.channels.includes(channel)));
}

export function computeOrderTotals(input: {
  lines: readonly PricedLine[];
  discount: number;
  rules: readonly ChargeRuleInput[];
  rounding: TotalRounding;
}): OrderTotals {
  for (const line of input.lines) {
    if (!Number.isSafeInteger(line.lineTotal) || line.lineTotal < 0) throw new Error("line totals must be non-negative integers");
    const own = line.discount ?? 0;
    if (!Number.isSafeInteger(own) || own < 0 || own > line.lineTotal) throw new Error("a line discount must be a non-negative integer up to its line");
  }
  if (!Number.isSafeInteger(input.discount) || input.discount < 0) throw new Error("discount must be a non-negative integer");

  const subtotal = input.lines.reduce((sum, line) => sum + line.lineTotal, 0);
  const lineDiscounts = input.lines.reduce((sum, line) => sum + (line.discount ?? 0), 0);
  // The bill discount applies to what the line discounts left.
  const net = subtotal - lineDiscounts;
  const billDiscount = Math.min(input.discount, net);
  const discountTotal = lineDiscounts + billDiscount;
  const rules = [...input.rules].sort((a, b) => a.sequence - b.sequence || a.code.localeCompare(b.code));

  const charges: AppliedCharge[] = [];
  let addedSoFar = 0;
  for (const rule of rules) {
    const exempt = new Set(rule.exemptTaxCategoryIds ?? []);
    const eligibleLines = input.lines.filter((line) => !(line.taxCategoryId && exempt.has(line.taxCategoryId)));
    const eligible = eligibleLines.reduce((sum, line) => sum + line.lineTotal, 0);
    const eligibleOwn = eligibleLines.reduce((sum, line) => sum + (line.discount ?? 0), 0);
    // A line's own discount stays on it; the bill discount is shared across lines by what they still
    // cost, so an exempt line takes its part of it too.
    const eligibleShare = net > 0 ? Number(divide(BigInt(billDiscount) * BigInt(eligible - eligibleOwn), BigInt(net), "round")) : 0;
    const eligibleDiscount = eligibleOwn + eligibleShare;

    let baseAmount = eligible;
    if (rule.base === "after_discount") baseAmount = eligible - eligibleDiscount;
    if (rule.base === "running_total") baseAmount = eligible - eligibleDiscount + addedSoFar;

    let amount: number;
    if (rule.rate !== null) {
      const milli = rateToMilli(rule.rate);
      amount = Number(
        rule.isInclusive
          ? divide(BigInt(baseAmount) * milli, HUNDRED_PERCENT + milli, rule.rounding)
          : divide(BigInt(baseAmount) * milli, HUNDRED_PERCENT, rule.rounding),
      );
    } else {
      amount = eligible > 0 ? (rule.fixedAmount ?? 0) : 0;
    }
    if (amount === 0) continue;

    charges.push({
      ruleId: rule.ruleId,
      type: rule.type,
      code: rule.code,
      name: rule.name,
      sequence: rule.sequence,
      base: rule.base,
      rate: rule.rate,
      baseAmount,
      amount,
      isInclusive: rule.isInclusive,
      fixedAmount: rule.rate === null ? (rule.fixedAmount ?? 0) : null,
      exemptTaxCategoryIds: rule.exemptTaxCategoryIds,
      rounding: rule.rounding,
    });
    if (!rule.isInclusive) addedSoFar += amount;
  }

  const beforeRounding = subtotal - discountTotal + addedSoFar;
  const grandTotal = roundTotal(beforeRounding, input.rounding);
  return {
    subtotal,
    discountTotal,
    charges,
    chargeTotal: addedSoFar,
    roundingAmount: grandTotal - beforeRounding,
    grandTotal,
    roundingMode: input.rounding,
  };
}

/** A percentage discount of an amount, in whole rupiah (half up). */
export function percentOf(amount: number, percent: string): number {
  return Number(divide(BigInt(amount) * rateToMilli(percent), HUNDRED_PERCENT, "round"));
}
