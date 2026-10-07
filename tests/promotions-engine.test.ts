import { describe, expect, it } from "vitest";
import {
  applyPromotions,
  dishBadges,
  guestMayUse,
  isLive,
  withoutBillDiscount,
  type GuestStanding,
  type PromotionLine,
  type PromotionRule,
  type PromotionSetting,
} from "@/server/promotions/engine";
import { computeOrderTotals, type ChargeRuleInput } from "@/server/pricing/order-pricing";
import { localClock } from "@/server/stores/hours";

/*
 * The promo engine on Nostro-shaped carts: Kopi Susu Gula Aren Rp20.000, Americano Rp18.000,
 * Almond Chocolate Croissant Rp32.000, Chicken Sambal Matah Rp30.000.
 */

const STORE = "store-tebet";
const COFFEE = "cat-coffee";
const PASTRY = "cat-pastry";

const rule = (overrides: Partial<PromotionRule>): PromotionRule => ({
  id: overrides.id ?? `promo-${overrides.name ?? "x"}`,
  name: "Promo",
  kind: "bill_discount",
  valueType: "percent",
  value: 10,
  maxDiscount: null,
  minSpend: 0,
  channels: null,
  storeIds: null,
  startsOn: null,
  endsOn: null,
  daysOfWeek: null,
  timeStart: null,
  timeEnd: null,
  memberOnly: false,
  usageLimit: null,
  perCustomerLimit: null,
  buyQty: null,
  getQty: null,
  rewardDishId: null,
  targetDishIds: [],
  targetCategoryIds: [],
  isActive: true,
  ...overrides,
});

const line = (id: string, dishId: string, qty: number, unitPrice: number, options = 0, categoryIds: string[] = []): PromotionLine => ({
  id,
  dishId,
  categoryIds,
  qty,
  unitPrice,
  totalWithOptions: (unitPrice + options) * qty,
});

const kopi = (qty = 1, id = "l-kopi", options = 0) => line(id, "kopi", qty, 20_000, options, [COFFEE]);
const americano = (qty = 1, id = "l-americano") => line(id, "americano", qty, 18_000, 0, [COFFEE]);
const croissant = (qty = 1, id = "l-croissant") => line(id, "croissant", qty, 32_000, 0, [PASTRY]);
const sambal = (qty = 1, id = "l-sambal") => line(id, "sambal", qty, 30_000);

// Saturday 26 September 2026, 12:00 in Jakarta.
const NOON_WIB = new Date("2026-09-26T12:00:00+07:00");
const at = (now: Date, timeZone = "Asia/Jakarta", channel = "takeaway"): PromotionSetting => ({ storeId: STORE, channel, clock: localClock(now, timeZone) });
const anyone: GuestStanding = { isMember: false, identified: false, usage: new Map() };
const apply = (rules: PromotionRule[], lines: PromotionLine[], guest = anyone, setting = at(NOON_WIB)) => applyPromotions(rules, lines, setting, guest);

describe("promotion kinds", () => {
  it("takes a percent off the bill, capped by the maximum, rounded down", () => {
    const result = apply([rule({ name: "Hemat 15%", value: 15, maxDiscount: 10_000 })], [kopi(1, "l-kopi", 3_333)]);
    // 15% of 23.333 = 3.499,95, rounded down.
    expect(result).toMatchObject({ billDiscount: 3_499, total: 3_499 });
    const big = apply([rule({ name: "Hemat 15%", value: 15, maxDiscount: 10_000 })], [croissant(3)]);
    expect(big.billDiscount).toBe(10_000);
  });

  it("takes a fixed amount off the bill, never more than the bill", () => {
    expect(apply([rule({ valueType: "amount", value: 25_000 })], [kopi()]).billDiscount).toBe(20_000);
    expect(apply([rule({ valueType: "amount", value: 5_000 })], [kopi()]).billDiscount).toBe(5_000);
  });

  it("discounts chosen dishes and categories by percent or rupiah, on the dish price only", () => {
    const percent = rule({ name: "Kopi 25%", kind: "dish_discount", value: 25, targetCategoryIds: [COFFEE] });
    // Kopi with Rp8.000 of oat milk: the discount is on the Rp20.000 dish price, twice.
    const result = apply([percent], [kopi(2, "l-kopi", 8_000), croissant()]);
    expect(result.lineDiscounts).toEqual(new Map([["l-kopi", 10_000]]));
    expect(result.billDiscount).toBe(0);

    const rupiah = rule({ name: "Croissant -5rb", kind: "dish_discount", valueType: "amount", value: 5_000, targetDishIds: ["croissant"] });
    expect(apply([rupiah], [croissant(2), kopi()]).lineDiscounts).toEqual(new Map([["l-croissant", 10_000]]));
    // Never below zero for a dish cheaper than the amount.
    const huge = rule({ kind: "dish_discount", valueType: "amount", value: 50_000, targetDishIds: ["kopi"] });
    expect(apply([huge], [kopi()]).total).toBe(20_000);
  });

  it("caps a percent dish discount per order and spreads the cap over the lines", () => {
    const capped = rule({ kind: "dish_discount", value: 50, maxDiscount: 15_001, targetCategoryIds: [COFFEE] });
    const result = apply([capped], [kopi(1), americano(1)]);
    expect(result.total).toBe(15_001);
    // 10.000 and 9.000 before the cap: shares of 7.895 and 7.105, and the rupiah left over goes to the first line.
    expect(result.lineDiscounts).toEqual(new Map([["l-kopi", 7_896], ["l-americano", 7_105]]));
  });

  it("sells chosen dishes at a special price and skips dishes already cheaper", () => {
    const special = rule({ name: "Kopi 15rb", kind: "special_price", valueType: "fixed_price", value: 19_000, targetCategoryIds: [COFFEE] });
    const result = apply([special], [kopi(3, "l-kopi", 8_000), americano()]);
    // 20.000 → 19.000 three times; Americano is 18.000 already.
    expect(result.lineDiscounts).toEqual(new Map([["l-kopi", 3_000]]));
    expect(result.applied.map((a) => a.lines)).toEqual([[{ lineId: "l-kopi", amount: 3_000 }]]);
  });

  it("gives the cheapest units free in buy X get Y on the same dishes", () => {
    const b2g1 = rule({ name: "Beli 2 gratis 1", kind: "buy_x_get_y", value: 100, buyQty: 2, getQty: 1, targetCategoryIds: [COFFEE] });
    // Three coffees: the Americano (18.000) is the cheapest.
    expect(apply([b2g1], [kopi(2), americano()]).lineDiscounts).toEqual(new Map([["l-americano", 18_000]]));
    // Two are not enough; five give one; six give two.
    expect(apply([b2g1], [kopi(2)]).total).toBe(0);
    expect(apply([b2g1], [kopi(5)]).total).toBe(20_000);
    expect(apply([b2g1], [kopi(6)]).total).toBe(40_000);
  });

  it("discounts a different reward dish in buy X get Y, as many as were bought for", () => {
    const pastry = rule({ name: "Beli 2 kopi, croissant 50%", kind: "buy_x_get_y", value: 50, buyQty: 2, getQty: 1, rewardDishId: "croissant", targetCategoryIds: [COFFEE] });
    expect(apply([pastry], [kopi(4), croissant(3)]).lineDiscounts).toEqual(new Map([["l-croissant", 32_000]]));
    // No croissant in the cart: nothing to discount.
    expect(apply([pastry], [kopi(4)]).total).toBe(0);
    expect(apply([pastry], [kopi(1), croissant()]).total).toBe(0);
  });

  it("gives a free dish when the rest of the order reaches the minimum, exactly at the threshold", () => {
    const free = rule({ name: "Gratis croissant", kind: "free_item", valueType: "free_item", value: 1, rewardDishId: "croissant", minSpend: 60_000 });
    // 60.000 of other dishes + the croissant: free.
    expect(apply([free], [sambal(2), croissant()]).lineDiscounts).toEqual(new Map([["l-croissant", 32_000]]));
    // 59.999 is not enough; the croissant does not count towards the minimum.
    expect(apply([free], [line("l-x", "x", 1, 59_999), croissant()]).total).toBe(0);
    // Two croissants: the one paid for (32.000) is below the minimum.
    expect(apply([free], [croissant(2)]).total).toBe(0);
  });
});

describe("conditions", () => {
  it("runs only between its dates, on its days and inside its time window", () => {
    const lunch = rule({ startsOn: "2026-09-01", endsOn: "2026-09-30", daysOfWeek: [6, 7], timeStart: "11:00", timeEnd: "14:00" });
    const wib = (iso: string) => at(new Date(`${iso}+07:00`));
    expect(isLive(lunch, wib("2026-09-26T11:00:00"))).toBe(true);
    expect(isLive(lunch, wib("2026-09-26T10:59:00"))).toBe(false);
    expect(isLive(lunch, wib("2026-09-26T13:59:00"))).toBe(true);
    // The end of the window is not in it.
    expect(isLive(lunch, wib("2026-09-26T14:00:00"))).toBe(false);
    // Friday.
    expect(isLive(lunch, wib("2026-09-25T12:00:00"))).toBe(false);
    // Last day included, the day after not.
    expect(isLive(lunch, wib("2026-09-27T12:00:00"))).toBe(true);
    expect(isLive(rule({ endsOn: "2026-09-30" }), wib("2026-09-30T23:59:00"))).toBe(true);
    expect(isLive(rule({ endsOn: "2026-09-30" }), wib("2026-10-01T00:00:00"))).toBe(false);
    expect(isLive(rule({ startsOn: "2026-10-01" }), wib("2026-09-30T23:59:00"))).toBe(false);
  });

  it("reads the window in the store's own timezone (WIB and WITA)", () => {
    const morning = rule({ timeStart: "07:00", timeEnd: "10:00", startsOn: "2026-10-01" });
    // 06:30 WIB is 07:30 WITA: on in Bali, not yet in Jakarta.
    const instant = new Date("2026-10-01T06:30:00+07:00");
    expect(isLive(morning, at(instant, "Asia/Jakarta"))).toBe(false);
    expect(isLive(morning, at(instant, "Asia/Makassar"))).toBe(true);
    // 23:30 WIB on 30 September is already 1 October in WITA.
    const late = new Date("2026-09-30T23:30:00+07:00");
    expect(isLive(rule({ startsOn: "2026-10-01" }), at(late, "Asia/Jakarta"))).toBe(false);
    expect(isLive(rule({ startsOn: "2026-10-01" }), at(late, "Asia/Makassar"))).toBe(true);
  });

  it("runs only at its stores and on its channels, and only while active", () => {
    expect(isLive(rule({ storeIds: ["other"] }), at(NOON_WIB))).toBe(false);
    expect(isLive(rule({ storeIds: [STORE] }), at(NOON_WIB))).toBe(true);
    expect(isLive(rule({ channels: ["dine_in"] }), at(NOON_WIB, "Asia/Jakarta", "takeaway"))).toBe(false);
    expect(isLive(rule({ channels: ["dine_in"] }), at(NOON_WIB, "Asia/Jakarta", "dine_in"))).toBe(true);
    expect(isLive(rule({ isActive: false }), at(NOON_WIB))).toBe(false);
  });

  it("needs the minimum subtotal before discounts, reached exactly", () => {
    const min = rule({ valueType: "amount", value: 5_000, minSpend: 52_000 });
    expect(apply([min], [kopi(), croissant()]).billDiscount).toBe(5_000);
    expect(apply([min], [kopi(), line("l-x", "x", 1, 31_999)]).billDiscount).toBe(0);
  });

  it("keeps member-only promos, quotas and per-guest limits to the guests allowed", () => {
    const members = rule({ id: "m", memberOnly: true });
    expect(guestMayUse(members, anyone)).toBe(false);
    expect(guestMayUse(members, { ...anyone, isMember: true })).toBe(true);

    const quota = rule({ id: "q", usageLimit: 100 });
    expect(guestMayUse(quota, { ...anyone, usage: new Map([["q", { total: 99, guest: 0 }]]) })).toBe(true);
    expect(guestMayUse(quota, { ...anyone, usage: new Map([["q", { total: 100, guest: 0 }]]) })).toBe(false);

    const once = rule({ id: "o", perCustomerLimit: 1 });
    // Without a phone a per-guest limit cannot be counted, so the promo does not apply.
    expect(guestMayUse(once, anyone)).toBe(false);
    expect(guestMayUse(once, { ...anyone, identified: true })).toBe(true);
    expect(guestMayUse(once, { ...anyone, identified: true, usage: new Map([["o", { total: 5, guest: 1 }]]) })).toBe(false);
  });
});

describe("stacking", () => {
  it("gives each line one dish promo, the biggest saving first, then the biggest bill discount on what is left", () => {
    const special = rule({ id: "a", name: "Kopi 15rb", kind: "special_price", valueType: "fixed_price", value: 15_000, targetDishIds: ["kopi"] });
    const coffee10 = rule({ id: "b", name: "Kopi 10%", kind: "dish_discount", value: 10, targetCategoryIds: [COFFEE] });
    const bill10 = rule({ id: "c", name: "Bill 10%", value: 10 });
    const bill3k = rule({ id: "d", name: "Bill 3rb", valueType: "amount", value: 3_000 });
    const result = apply([coffee10, special, bill3k, bill10], [kopi(2), americano()]);
    // Kopi: special price saves 10.000 (10% would save 4.000); Americano gets the 10% (1.800).
    expect(result.applied.map((a) => [a.rule.name, a.amount])).toEqual([
      ["Kopi 15rb", 10_000],
      ["Kopi 10%", 1_800],
      // 10% of 58.000 - 11.800 = 4.620 beats 3.000.
      ["Bill 10%", 4_620],
    ]);
    expect(result.total).toBe(16_420);
  });

  it("does not let a line counted for buy X get Y take another dish promo", () => {
    const b1g1 = rule({ id: "a", name: "B1G1", kind: "buy_x_get_y", value: 100, buyQty: 1, getQty: 1, targetDishIds: ["kopi"] });
    const kopi5k = rule({ id: "b", name: "Kopi -5rb", kind: "dish_discount", valueType: "amount", value: 5_000, targetDishIds: ["kopi"] });
    const result = apply([b1g1, kopi5k], [kopi(1, "l-a"), kopi(1, "l-b")]);
    expect(result.applied.map((a) => a.rule.name)).toEqual(["B1G1"]);
    expect(result.total).toBe(20_000);
  });

  it("breaks ties by name so the same cart always gets the same promo", () => {
    const a = rule({ id: "z", name: "A", valueType: "amount", value: 5_000 });
    const b = rule({ id: "y", name: "B", valueType: "amount", value: 5_000 });
    expect(apply([b, a], [kopi()]).applied[0].rule.name).toBe("A");
    expect(apply([a, b], [kopi()]).applied[0].rule.name).toBe("A");
  });

  it("feeds the charges after the discount when the charge's base says so (PB1 on the running total)", () => {
    const pb1: ChargeRuleInput = {
      ruleId: null, type: "tax", code: "pb1", name: "PB1 10%", sequence: 2, base: "running_total", rate: "10",
      fixedAmount: null, isInclusive: false, exemptTaxCategoryIds: null, rounding: "round",
    };
    const service: ChargeRuleInput = { ...pb1, type: "service", code: "service", name: "Service 5%", sequence: 1, base: "subtotal", rate: "5" };
    const lines = [kopi(2), croissant()];
    const result = apply([rule({ kind: "special_price", valueType: "fixed_price", value: 15_000, targetDishIds: ["kopi"] })], lines);
    const totals = computeOrderTotals({
      lines: lines.map((l) => ({ lineTotal: l.totalWithOptions, taxCategoryId: null, discount: result.lineDiscounts.get(l.id) ?? 0 })),
      discount: result.billDiscount,
      rules: [service, pb1],
      rounding: "nearest_100",
    });
    // Service 5% on the 72.000 subtotal (base "subtotal" is before discounts) = 3.600; PB1 on 62.000 + 3.600.
    expect(totals.charges.map((c) => [c.code, c.baseAmount, c.amount])).toEqual([["service", 72_000, 3_600], ["pb1", 65_600, 6_560]]);
    expect(totals).toMatchObject({ discountTotal: 10_000, grandTotal: 72_200 });
  });
});

describe("menu badges", () => {
  const dishes = [
    { id: "kopi", categoryIds: [COFFEE], price: 20_000 },
    { id: "croissant", categoryIds: [PASTRY], price: 32_000 },
    { id: "sambal", categoryIds: [], price: 30_000 },
  ];

  it("prices a special price or dish discount only when nothing about the guest can stop it", () => {
    const badges = dishBadges(
      [
        rule({ id: "a", name: "Kopi 15rb", kind: "special_price", valueType: "fixed_price", value: 15_000, targetDishIds: ["kopi"] }),
        rule({ id: "b", name: "Croissant member", kind: "dish_discount", valueType: "amount", value: 5_000, targetDishIds: ["croissant"], memberOnly: true }),
        rule({ id: "c", name: "Bill 10%" }),
      ],
      dishes,
      at(NOON_WIB),
      new Map(),
    );
    expect(badges.get("kopi")).toEqual({ promotionId: "a", name: "Kopi 15rb", price: 15_000 });
    expect(badges.get("croissant")).toEqual({ promotionId: "b", name: "Croissant member", price: null });
    expect(badges.has("sambal")).toBe(false);
  });

  it("prices a percent off only when every quantity saves exactly that many portions' worth", () => {
    const tenOff = rule({ id: "a", name: "Croissant 10%", kind: "dish_discount", valueType: "percent", value: 10, targetDishIds: ["croissant"] });
    const odd = { id: "odd", categoryIds: [], price: 32_550 };
    const sevenOff = rule({ id: "b", name: "Odd 7%", kind: "dish_discount", valueType: "percent", value: 7, targetDishIds: ["odd"] });
    const capped = rule({ id: "c", name: "Capped", kind: "dish_discount", valueType: "percent", value: 10, maxDiscount: 2_000, targetDishIds: ["kopi"] });
    const badges = dishBadges([tenOff, sevenOff, capped], [...dishes, odd], at(NOON_WIB), new Map());
    expect(badges.get("croissant")?.price).toBe(28_800);
    // 7% of 32.550 is 2.278,5: three portions save 6.835, not 3 × 2.278. Named, not priced.
    expect(badges.get("odd")).toEqual({ promotionId: "b", name: "Odd 7%", price: null });
    expect(badges.get("kopi")?.price).toBeNull();
    // The badge's saving times the quantity is what the engine takes off.
    const lines = [{ id: "l", dishId: "croissant", categoryIds: [PASTRY], qty: 3, unitPrice: 32_000, totalWithOptions: 96_000 }];
    expect(apply([tenOff], lines).lineDiscounts.get("l")).toBe(3 * (32_000 - 28_800));
  });

  it("leaves out promos that are not running now or are used up", () => {
    const later = rule({ id: "a", kind: "special_price", valueType: "fixed_price", value: 15_000, targetDishIds: ["kopi"], timeStart: "15:00", timeEnd: "17:00" });
    const gone = rule({ id: "b", kind: "special_price", valueType: "fixed_price", value: 15_000, targetDishIds: ["kopi"], usageLimit: 3 });
    expect(dishBadges([later, gone], dishes, at(NOON_WIB), new Map([["b", { total: 3 }]])).size).toBe(0);
  });
});

describe("a member's voucher in the bill promo's place", () => {
  it("drops only the bill discount and keeps every dish promo on its line", () => {
    const result = apply(
      [rule({ name: "Kopi 15rb", kind: "special_price", valueType: "fixed_price", value: 15_000, targetDishIds: ["kopi"] }), rule({ name: "Hemat 10%", value: 10 })],
      [kopi(2), croissant()],
    );
    // 2 × 5.000 off the coffee; 10% of the 62.000 left.
    expect(result).toMatchObject({ billDiscount: 6_200, total: 16_200 });
    const kept = withoutBillDiscount(result);
    expect(kept).toMatchObject({ billDiscount: 0, total: 10_000 });
    expect(kept.applied.map((a) => a.rule.name)).toEqual(["Kopi 15rb"]);
    expect(kept.lineDiscounts.get("l-kopi")).toBe(10_000);
    // Nothing to drop: the same result comes back.
    expect(withoutBillDiscount(kept)).toBe(kept);
  });
});
