import { divide } from "@/server/pricing/order-pricing";

/*
 * Promotions a guest gets automatically (ADR-044). Pure: the caller loads the merchant's rules, the
 * store's local clock, the guest's membership and how often each promo was used, and this decides
 * which promos apply to a cart and how much each takes off, in integer rupiah.
 *
 * Stacking: each dish line takes at most one dish-level promo, picked greedily by the biggest saving
 * (ties by name, then id); then at most one bill discount, the biggest, on what is left. Percent
 * discounts round down to whole rupiah.
 */

export const PROMOTION_KINDS = ["bill_discount", "dish_discount", "special_price", "buy_x_get_y", "free_item"] as const;
export type PromotionKind = (typeof PROMOTION_KINDS)[number];
export type PromotionValueType = "percent" | "amount" | "fixed_price" | "free_item";

export interface PromotionRule {
  id: string;
  name: string;
  kind: PromotionKind;
  /** How `value` reads: a whole percent (1–100), rupiah off, a fixed price per unit, or free units. */
  valueType: PromotionValueType;
  value: number;
  /** Cap on what a percent promo takes off one order. */
  maxDiscount: number | null;
  /** Cart subtotal before any discount the order must reach; for a free dish, without the free units. */
  minSpend: number;
  /** Null: every channel. */
  channels: readonly string[] | null;
  /** Null: every store. */
  storeIds: readonly string[] | null;
  /** Store-local dates, YYYY-MM-DD, inclusive. */
  startsOn: string | null;
  endsOn: string | null;
  /** 1 = Monday … 7 = Sunday; null: every day. */
  daysOfWeek: readonly number[] | null;
  /** Store-local HH:MM; the window is [start, end) and does not cross midnight. */
  timeStart: string | null;
  timeEnd: string | null;
  memberOnly: boolean;
  usageLimit: number | null;
  perCustomerLimit: number | null;
  buyQty: number | null;
  getQty: number | null;
  /** The discounted dish of a free-dish promo, or of buy X get Y when it is not the bought dish. */
  rewardDishId: string | null;
  targetDishIds: readonly string[];
  targetCategoryIds: readonly string[];
  isActive: boolean;
  /**
   * Only on rows from before migration 0034 that were set up with a voucher code. Servana Order cannot
   * take a code yet, so such a promo is never applied automatically (ADR-044).
   */
  voucherCode?: string | null;
}

export interface StoreClock {
  /** 1 = Monday. */
  day: number;
  /** YYYY-MM-DD. */
  date: string;
  /** Minutes since local midnight. */
  minute: number;
}

/** What the store and moment decide, before anything about the guest is known. */
export interface PromotionSetting {
  storeId: string;
  channel: string;
  clock: StoreClock;
}

/** What is known about the guest checking out. */
export interface GuestStanding {
  /** The phone given belongs to an active CRM member of this merchant. */
  isMember: boolean;
  /** A phone was given, so a per-guest limit can be counted. */
  identified: boolean;
  /** Uses so far by promo id: every order, and this guest's. */
  usage: ReadonlyMap<string, { total: number; guest: number }>;
}

/** One dish as ordered: its own unit price (customizations aside) and the line's total with them. */
export interface PromotionLine {
  id: string;
  dishId: string;
  categoryIds: readonly string[];
  qty: number;
  unitPrice: number;
  totalWithOptions: number;
}

export interface AppliedPromotion {
  rule: PromotionRule;
  amount: number;
  /** Per dish line; empty for a bill discount. */
  lines: { lineId: string; amount: number }[];
}

export interface PromotionResult {
  applied: AppliedPromotion[];
  /** Discount per dish line id. */
  lineDiscounts: Map<string, number>;
  billDiscount: number;
  total: number;
}

function minutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

/** The promo runs at this store, on this channel, at this moment. */
export function isLive(rule: PromotionRule, setting: PromotionSetting): boolean {
  if (!rule.isActive || rule.voucherCode) return false;
  if (rule.storeIds && !rule.storeIds.includes(setting.storeId)) return false;
  if (rule.channels && !rule.channels.includes(setting.channel)) return false;
  const { date, day, minute } = setting.clock;
  if (rule.startsOn && date < rule.startsOn) return false;
  if (rule.endsOn && date > rule.endsOn) return false;
  if (rule.daysOfWeek && !rule.daysOfWeek.includes(day)) return false;
  if (rule.timeStart && rule.timeEnd && (minute < minutes(rule.timeStart) || minute >= minutes(rule.timeEnd))) return false;
  return true;
}

/** The guest may use it: membership, their own limit, and the total quota. */
export function guestMayUse(rule: PromotionRule, guest: GuestStanding): boolean {
  if (rule.memberOnly && !guest.isMember) return false;
  const used = guest.usage.get(rule.id) ?? { total: 0, guest: 0 };
  if (rule.usageLimit !== null && used.total >= rule.usageLimit) return false;
  if (rule.perCustomerLimit !== null && (!guest.identified || used.guest >= rule.perCustomerLimit)) return false;
  return true;
}

const percentOf = (amount: number, percent: number) => Number(divide(BigInt(amount) * BigInt(percent), BigInt(100), "floor"));

function targets(rule: PromotionRule, line: PromotionLine): boolean {
  return rule.targetDishIds.includes(line.dishId) || line.categoryIds.some((id) => rule.targetCategoryIds.includes(id));
}

/** Units of the given lines, one entry per unit, cheapest last (ties by line id, so the result is stable). */
function units(lines: readonly PromotionLine[]): PromotionLine[] {
  return lines
    .flatMap((line) => Array.from({ length: line.qty }, () => line))
    .sort((a, b) => b.unitPrice - a.unitPrice || a.id.localeCompare(b.id));
}

/** Discount per line for the cheapest `count` units, each `percent` off. */
function discountCheapest(pool: PromotionLine[], count: number, percent: number): Map<string, number> {
  const freeUnits = new Map<string, number>();
  for (const unit of pool.slice(pool.length - count)) freeUnits.set(unit.id, (freeUnits.get(unit.id) ?? 0) + 1);
  const result = new Map<string, number>();
  for (const [lineId, qty] of freeUnits) {
    const line = pool.find((l) => l.id === lineId)!;
    result.set(lineId, percentOf(line.unitPrice * qty, percent));
  }
  return result;
}

/** Brings a promo's line amounts down to its cap: lines keep their share, any rupiah left goes to the first lines. */
function capped(amounts: Map<string, number>, cap: number | null): Map<string, number> {
  const total = [...amounts.values()].reduce((a, b) => a + b, 0);
  if (cap === null || total <= cap) return amounts;
  const result = new Map<string, number>();
  let given = 0;
  for (const [lineId, amount] of amounts) {
    const share = Number(divide(BigInt(amount) * BigInt(cap), BigInt(total), "floor"));
    result.set(lineId, share);
    given += share;
  }
  for (const lineId of result.keys()) {
    if (given >= cap) break;
    result.set(lineId, result.get(lineId)! + 1);
    given += 1;
  }
  return result;
}

/** What one dish-level promo takes off each of the free lines, and the lines it uses (including bought ones it does not discount). */
function dishPromotion(rule: PromotionRule, lines: readonly PromotionLine[], subtotal: number): { amounts: Map<string, number>; used: string[] } {
  const none = { amounts: new Map<string, number>(), used: [] };
  const percent = rule.valueType === "percent";

  if (rule.kind === "free_item") {
    const reward = lines.filter((line) => line.dishId === rule.rewardDishId);
    const pool = units(reward);
    const count = Math.min(rule.value, pool.length);
    if (!count) return none;
    const amounts = discountCheapest(pool, count, 100);
    const free = [...amounts.values()].reduce((a, b) => a + b, 0);
    // The minimum is reached by what the guest pays for, not by the free dish itself.
    if (subtotal - free < rule.minSpend) return none;
    return { amounts, used: [...amounts.keys()] };
  }

  if (subtotal < rule.minSpend) return none;
  const covered = lines.filter((line) => targets(rule, line));

  if (rule.kind === "buy_x_get_y") {
    const buy = rule.buyQty ?? 0;
    const get = rule.getQty ?? 0;
    if (!buy || !get) return none;
    if (rule.rewardDishId === null) {
      const pool = units(covered);
      const count = Math.floor(pool.length / (buy + get)) * get;
      if (!count) return none;
      return { amounts: capped(discountCheapest(pool, count, rule.value), rule.maxDiscount), used: covered.map((l) => l.id) };
    }
    const bought = covered.filter((line) => line.dishId !== rule.rewardDishId);
    const reward = lines.filter((line) => line.dishId === rule.rewardDishId);
    const sets = Math.floor(bought.reduce((sum, line) => sum + line.qty, 0) / buy);
    const pool = units(reward);
    const count = Math.min(sets * get, pool.length);
    if (!count) return none;
    return { amounts: capped(discountCheapest(pool, count, rule.value), rule.maxDiscount), used: [...bought, ...reward].map((l) => l.id) };
  }

  const amounts = new Map<string, number>();
  for (const line of covered) {
    let off = 0;
    if (rule.kind === "special_price") off = Math.max(0, line.unitPrice - rule.value) * line.qty;
    else if (percent) off = percentOf(line.unitPrice * line.qty, rule.value);
    else off = Math.min(rule.value, line.unitPrice) * line.qty;
    if (off > 0) amounts.set(line.id, off);
  }
  const result = percent ? capped(amounts, rule.maxDiscount) : amounts;
  return { amounts: result, used: [...result.keys()] };
}

const byName = (a: PromotionRule, b: PromotionRule) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
const sum = (values: Iterable<number>) => [...values].reduce((a, b) => a + b, 0);

/** The promos a cart gets and what each takes off. `rules` are the merchant's; ineligible ones are skipped here. */
export function applyPromotions(
  rules: readonly PromotionRule[],
  lines: readonly PromotionLine[],
  setting: PromotionSetting,
  guest: GuestStanding,
): PromotionResult {
  const usable = rules.filter((rule) => isLive(rule, setting) && guestMayUse(rule, guest)).sort(byName);
  const subtotal = sum(lines.map((line) => line.totalWithOptions));
  const applied: AppliedPromotion[] = [];
  const lineDiscounts = new Map<string, number>();

  // Dish-level promos: the biggest saving first, each on lines no other promo has taken.
  let remaining = usable.filter((rule) => rule.kind !== "bill_discount");
  const taken = new Set<string>();
  for (;;) {
    const free = lines.filter((line) => !taken.has(line.id));
    let best: { rule: PromotionRule; amounts: Map<string, number>; used: string[]; total: number } | null = null;
    for (const rule of remaining) {
      const { amounts, used } = dishPromotion(rule, free, subtotal);
      const total = sum(amounts.values());
      if (total > 0 && (!best || total > best.total)) best = { rule, amounts, used, total };
    }
    if (!best) break;
    for (const lineId of best.used) taken.add(lineId);
    for (const [lineId, amount] of best.amounts) lineDiscounts.set(lineId, amount);
    applied.push({
      rule: best.rule,
      amount: best.total,
      lines: [...best.amounts].filter(([, amount]) => amount > 0).map(([lineId, amount]) => ({ lineId, amount })),
    });
    remaining = remaining.filter((rule) => rule !== best!.rule);
  }

  // One bill discount on what the dish promos left.
  const net = subtotal - sum(lineDiscounts.values());
  let bill: { rule: PromotionRule; amount: number } | null = null;
  for (const rule of usable.filter((r) => r.kind === "bill_discount")) {
    if (subtotal < rule.minSpend) continue;
    const raw = rule.valueType === "percent" ? percentOf(net, rule.value) : rule.value;
    const amount = Math.min(raw, rule.valueType === "percent" ? (rule.maxDiscount ?? raw) : raw, net);
    if (amount > 0 && (!bill || amount > bill.amount)) bill = { rule, amount };
  }
  if (bill) applied.push({ rule: bill.rule, amount: bill.amount, lines: [] });

  const billDiscount = bill?.amount ?? 0;
  return { applied, lineDiscounts, billDiscount, total: sum(lineDiscounts.values()) + billDiscount };
}

/**
 * The same result without its bill discount: what a cart keeps when a member's voucher takes the bill
 * promo's place (ADR-044). Dish promos stay on their lines.
 */
export function withoutBillDiscount(result: PromotionResult): PromotionResult {
  if (!result.applied.some((a) => a.rule.kind === "bill_discount")) return result;
  return {
    applied: result.applied.filter((a) => a.rule.kind !== "bill_discount"),
    lineDiscounts: result.lineDiscounts,
    billDiscount: 0,
    total: result.total - result.billDiscount,
  };
}

/** How the menu may show a dish's promo: a price only when nothing about the guest or the cart can stop it. */
export interface DishBadge {
  promotionId: string;
  name: string;
  /** The price one unit sells at, set only when the promo needs no minimum, membership or per-guest limit. */
  price: number | null;
}

/**
 * The live promo shown on each dish. Only promos with a price the menu can state are priced; the
 * rest show their name. Promos used up are left out; the server decides again at checkout.
 */
export function dishBadges(
  rules: readonly PromotionRule[],
  dishes: readonly { id: string; categoryIds: readonly string[]; price: number }[],
  setting: PromotionSetting,
  usage: ReadonlyMap<string, { total: number }>,
): Map<string, DishBadge> {
  const live = rules
    .filter((rule) => rule.kind !== "bill_discount" && isLive(rule, setting))
    .filter((rule) => rule.usageLimit === null || (usage.get(rule.id)?.total ?? 0) < rule.usageLimit)
    .sort(byName);
  const badges = new Map<string, DishBadge>();
  for (const dish of dishes) {
    let best: DishBadge | null = null;
    for (const rule of live) {
      const line = { id: dish.id, dishId: dish.id, categoryIds: dish.categoryIds, qty: 1, unitPrice: dish.price, totalWithOptions: dish.price };
      const covers = rule.kind === "free_item" ? rule.rewardDishId === dish.id : targets(rule, line) || rule.rewardDishId === dish.id;
      if (!covers) continue;
      const unconditional = rule.minSpend === 0 && !rule.memberOnly && rule.perCustomerLimit === null;
      // A percent off is priced only when it comes to whole rupiah per portion, so the saving on any
      // number of portions is that many times the badge's (no rounding at a larger quantity).
      const percentExact = rule.valueType !== "percent" || (rule.maxDiscount === null && (dish.price * rule.value) % 100 === 0);
      const priced = unconditional && (rule.kind === "special_price" || rule.kind === "dish_discount") && percentExact;
      const off = priced ? sum(dishPromotion(rule, [line], dish.price).amounts.values()) : 0;
      const badge: DishBadge = { promotionId: rule.id, name: rule.name, price: off > 0 ? dish.price - off : null };
      if (priced && off === 0) continue;
      // A priced badge beats a named one; between priced ones, the lower price.
      if (!best || (badge.price !== null && (best.price === null || badge.price < best.price))) best = badge;
    }
    if (best) badges.set(dish.id, best);
  }
  return badges;
}
