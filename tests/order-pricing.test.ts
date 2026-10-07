import { describe, expect, it } from "vitest";
import {
  computeOrderTotals,
  divide,
  percentOf,
  rateToMilli,
  roundTotal,
  selectChargeRules,
  type ChargeRuleInput,
} from "@/server/pricing/order-pricing";

const rule = (overrides: Partial<ChargeRuleInput>): ChargeRuleInput => ({
  ruleId: null,
  type: "tax",
  code: "pb1",
  name: "PB1",
  sequence: 1,
  base: "subtotal",
  rate: "10.000",
  fixedAmount: null,
  isInclusive: false,
  exemptTaxCategoryIds: null,
  rounding: "round",
  ...overrides,
});

const service = rule({ type: "service", code: "service", name: "Service", sequence: 1, base: "subtotal", rate: "5.000" });
const pb1 = rule({ sequence: 2, base: "running_total" });
// Two Chicken Sambal Matah (Rp30.000) and one Fettucini Alfredo with Chicken (Rp45.000).
const dineIn = [
  { lineTotal: 60_000, taxCategoryId: null },
  { lineTotal: 45_000, taxCategoryId: null },
];

describe("order pricing", () => {
  it("applies service on the subtotal, then PB1 on the running total, then rounds to Rp100", () => {
    const totals = computeOrderTotals({ lines: dineIn, discount: 0, rules: [pb1, service], rounding: "nearest_100" });
    expect(totals.charges.map((c) => [c.code, c.baseAmount, c.amount])).toEqual([
      ["service", 105_000, 5_250],
      ["pb1", 110_250, 11_025],
    ]);
    expect(totals).toMatchObject({ subtotal: 105_000, discountTotal: 0, chargeTotal: 16_275, roundingAmount: 25, grandTotal: 121_300 });
  });

  it("takes a discount off the base of after-discount and running-total charges only", () => {
    const totals = computeOrderTotals({ lines: dineIn, discount: 10_500, rules: [service, pb1], rounding: "nearest_100" });
    expect(totals.charges.map((c) => [c.code, c.baseAmount, c.amount])).toEqual([
      ["service", 105_000, 5_250],
      ["pb1", 99_750, 9_975],
    ]);
    expect(totals.grandTotal).toBe(109_700);
    expect(totals.roundingAmount).toBe(-25);

    const afterDiscount = computeOrderTotals({
      lines: dineIn,
      discount: 10_500,
      rules: [rule({ base: "after_discount" })],
      rounding: "none",
    });
    expect(afterDiscount.charges[0]).toMatchObject({ baseAmount: 94_500, amount: 9_450 });
    expect(afterDiscount.grandTotal).toBe(103_950);
  });

  it("never discounts below zero", () => {
    const totals = computeOrderTotals({ lines: [{ lineTotal: 8_000, taxCategoryId: null }], discount: 50_000, rules: [pb1], rounding: "none" });
    expect(totals).toMatchObject({ subtotal: 8_000, discountTotal: 8_000, chargeTotal: 0, grandTotal: 0 });
    expect(totals.charges).toEqual([]);
  });

  it("keeps an inclusive tax inside the price and does not add it", () => {
    const totals = computeOrderTotals({
      lines: [{ lineTotal: 111_000, taxCategoryId: null }],
      discount: 0,
      rules: [rule({ code: "ppn", rate: "11", isInclusive: true })],
      rounding: "none",
    });
    expect(totals.charges[0]).toMatchObject({ amount: 11_000, isInclusive: true });
    expect(totals).toMatchObject({ chargeTotal: 0, grandTotal: 111_000 });
  });

  it("leaves exempt tax categories out of a charge's base, and shares the discount by value", () => {
    const exempt = "0f000000-0000-4000-8000-000000000001";
    const totals = computeOrderTotals({
      lines: [
        { lineTotal: 75_000, taxCategoryId: null },
        { lineTotal: 25_000, taxCategoryId: exempt },
      ],
      discount: 10_000,
      rules: [rule({ base: "after_discount", exemptTaxCategoryIds: [exempt] })],
      rounding: "none",
    });
    // 75.000 minus its 75% share of the discount.
    expect(totals.charges[0]).toMatchObject({ baseAmount: 67_500, amount: 6_750 });
  });

  it("keeps a line's own discount on that line for exempt categories, and shares the bill discount over what is left", () => {
    const exempt = "0f000000-0000-4000-8000-000000000001";
    const totals = computeOrderTotals({
      lines: [
        // A dish promo of 5.000 on the taxed line only.
        { lineTotal: 75_000, taxCategoryId: null, discount: 5_000 },
        { lineTotal: 25_000, taxCategoryId: exempt },
      ],
      discount: 9_500,
      rules: [rule({ base: "after_discount", exemptTaxCategoryIds: [exempt] })],
      rounding: "none",
    });
    // Net 95.000; the taxed line keeps 70.000 of it, so 70/95 of the 9.500 bill discount (7.000) plus its own 5.000.
    expect(totals.charges[0]).toMatchObject({ baseAmount: 63_000, amount: 6_300 });
    expect(totals).toMatchObject({ subtotal: 100_000, discountTotal: 14_500, grandTotal: 91_800 });
  });

  it("prices exactly as before when no line carries a discount", () => {
    const before = computeOrderTotals({ lines: dineIn, discount: 10_500, rules: [service, pb1], rounding: "nearest_100" });
    const zero = computeOrderTotals({ lines: dineIn.map((l) => ({ ...l, discount: 0 })), discount: 10_500, rules: [service, pb1], rounding: "nearest_100" });
    expect(zero).toEqual(before);
  });

  it("caps the bill discount at what is left after line discounts, and refuses a line discount above its line", () => {
    const totals = computeOrderTotals({ lines: [{ lineTotal: 20_000, taxCategoryId: null, discount: 15_000 }], discount: 9_000, rules: [], rounding: "none" });
    expect(totals).toMatchObject({ discountTotal: 20_000, grandTotal: 0 });
    expect(() => computeOrderTotals({ lines: [{ lineTotal: 20_000, taxCategoryId: null, discount: 20_001 }], discount: 0, rules: [], rounding: "none" })).toThrow();
    expect(() => computeOrderTotals({ lines: [{ lineTotal: 20_000, taxCategoryId: null, discount: 0.5 }], discount: 0, rules: [], rounding: "none" })).toThrow();
  });

  it("adds a fixed charge only when something it applies to was ordered", () => {
    const packaging = rule({ type: "packaging", code: "pack", name: "Kemasan", rate: null, fixedAmount: 2_000 });
    expect(computeOrderTotals({ lines: dineIn, discount: 0, rules: [packaging], rounding: "none" }).grandTotal).toBe(107_000);
    expect(computeOrderTotals({ lines: [], discount: 0, rules: [packaging], rounding: "none" }).grandTotal).toBe(0);
  });

  it("carries the rule values a later repricing needs on each charge, and the total rounding on the totals", () => {
    const exempt = rule({ code: "pb1", exemptTaxCategoryIds: ["tc-free"], rounding: "ceil" });
    const packaging = rule({ type: "packaging", code: "pack", name: "Kemasan", sequence: 9, rate: null, fixedAmount: 2_000 });
    const totals = computeOrderTotals({ lines: dineIn, discount: 0, rules: [exempt, packaging], rounding: "up_100" });
    expect(totals.roundingMode).toBe("up_100");
    expect(totals.charges.map((c) => [c.code, c.fixedAmount, c.exemptTaxCategoryIds, c.rounding])).toEqual([
      ["pb1", null, ["tc-free"], "ceil"],
      ["pack", 2_000, null, "round"],
    ]);
  });

  it("rounds each charge the way its rule says", () => {
    const lines = [{ lineTotal: 12_345, taxCategoryId: null }];
    const amount = (rounding: ChargeRuleInput["rounding"]) =>
      computeOrderTotals({ lines, discount: 0, rules: [rule({ rounding })], rounding: "none" }).charges[0].amount;
    expect([amount("round"), amount("floor"), amount("ceil")]).toEqual([1_235, 1_234, 1_235]);
  });

  it("rounds the final total up, down or to the nearest Rp100", () => {
    expect([roundTotal(121_275, "none"), roundTotal(121_275, "nearest_100"), roundTotal(121_249, "nearest_100")]).toEqual([121_275, 121_300, 121_200]);
    expect([roundTotal(121_201, "up_100"), roundTotal(121_299, "down_100"), roundTotal(121_200, "up_100")]).toEqual([121_300, 121_200, 121_200]);
  });

  it("reads rates with up to three decimals without floating point", () => {
    expect([rateToMilli("10"), rateToMilli("10.5"), rateToMilli("11.000"), rateToMilli("0.125")]).toEqual([
      BigInt(10_000),
      BigInt(10_500),
      BigInt(11_000),
      BigInt(125),
    ]);
    expect(() => rateToMilli("1e2")).toThrow();
    expect(() => rateToMilli("-5")).toThrow();
    expect(percentOf(105_000, "12.5")).toBe(13_125);
    expect(percentOf(99_999, "10")).toBe(10_000);
  });

  it("divides with half-up, floor and ceil rounding", () => {
    expect(divide(BigInt(5), BigInt(2), "round")).toBe(BigInt(3));
    expect(divide(BigInt(5), BigInt(2), "floor")).toBe(BigInt(2));
    expect(divide(BigInt(4), BigInt(2), "ceil")).toBe(BigInt(2));
    expect(() => divide(BigInt(1), BigInt(0), "round")).toThrow();
  });

  it("refuses fractional or negative money", () => {
    expect(() => computeOrderTotals({ lines: [{ lineTotal: 10.5, taxCategoryId: null }], discount: 0, rules: [], rounding: "none" })).toThrow();
    expect(() => computeOrderTotals({ lines: dineIn, discount: -1, rules: [], rounding: "none" })).toThrow();
  });

  it("lets a store rule override the merchant rule with the same code, and limits rules to their channels", () => {
    const store = "5a000000-0000-4000-8000-000000000001";
    const rules = [
      { code: "pb1", storeId: null, isActive: true, channels: null, id: "merchant-pb1" },
      { code: "service", storeId: null, isActive: true, channels: ["dine_in"], id: "merchant-service" },
      { code: "service", storeId: store, isActive: false, channels: ["dine_in"], id: "store-service-off" },
      { code: "pack", storeId: null, isActive: true, channels: ["takeaway"], id: "pack" },
      { code: "pb1", storeId: "5a000000-0000-4000-8000-000000000002", isActive: true, channels: null, id: "other-store" },
    ];
    expect(selectChargeRules(rules, store, "dine_in").map((r) => r.id)).toEqual(["merchant-pb1"]);
    expect(selectChargeRules(rules, store, "takeaway").map((r) => r.id)).toEqual(["merchant-pb1", "pack"]);
    expect(selectChargeRules(rules, "5a000000-0000-4000-8000-000000000003", "dine_in").map((r) => r.id)).toEqual(["merchant-pb1", "merchant-service"]);
  });
});
