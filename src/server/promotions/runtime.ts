import "server-only";
import { sql, type Kysely, type Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import type { Catalog } from "@/server/counter/catalog";
import type { OrderLine } from "@/server/counter/orders";
import { localClock } from "@/server/stores/hours";
import { applyPromotions, type GuestStanding, type PromotionLine, type PromotionResult, type PromotionRule, type PromotionSetting } from "./engine";

/*
 * Promotions read from the database for one merchant (ADR-044): the rules, how often each was used,
 * and whether a phone belongs to a member. Every query is scoped by merchant_id.
 */

type Db = Kysely<DB> | Transaction<DB>;

/** Orders in these states no longer hold the promo they were priced with. */
export const RELEASED_STATUSES = ["cancelled", "expired"] as const;

const hhmm = (time: string | null) => (time === null ? null : time.slice(0, 5));
const ymd = (date: Date | string | null) => {
  if (date === null) return null;
  if (typeof date === "string") return date.slice(0, 10);
  // A `date` column comes back as local midnight; read it back in the server's own calendar.
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};

/** The merchant's promotions with their stores and target dishes and categories. `activeOnly` for pricing. */
export async function loadPromotionRules(db: Db, merchantId: string, options: { activeOnly: boolean; ids?: readonly string[] }): Promise<PromotionRule[]> {
  if (options.ids && !options.ids.length) return [];
  // Newest first, the order Studio lists them in.
  let query = db.selectFrom("promotions").selectAll().where("merchant_id", "=", merchantId).orderBy("created_at", "desc").orderBy("name");
  if (options.activeOnly) query = query.where("is_active", "=", true);
  if (options.ids) query = query.where("id", "in", [...options.ids]);
  const rows = await query.execute();
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const [stores, targets] = await Promise.all([
    // Scoped through the merchant's own promotion ids. Every listed store counts, so a promo whose
    // stores were all removed runs nowhere rather than everywhere.
    db.selectFrom("promotion_stores").select(["promotion_id", "store_id"]).where("promotion_id", "in", ids).execute(),
    db
      .selectFrom("promotion_targets")
      .select(["promotion_id", "dish_id", "category_id"])
      .where("merchant_id", "=", merchantId)
      .where("promotion_id", "in", ids)
      .execute(),
  ]);
  return rows.map((row): PromotionRule => {
    const storeIds = stores.filter((s) => s.promotion_id === row.id).map((s) => s.store_id);
    const own = targets.filter((t) => t.promotion_id === row.id);
    return {
      id: row.id,
      name: row.name,
      kind: row.kind as PromotionRule["kind"],
      valueType: row.type as PromotionRule["valueType"],
      value: Number(row.value),
      maxDiscount: row.max_discount === null ? null : Number(row.max_discount),
      minSpend: Number(row.min_spend),
      channels: row.channels,
      storeIds: storeIds.length ? storeIds : null,
      startsOn: ymd(row.starts_on),
      endsOn: ymd(row.ends_on),
      daysOfWeek: row.days_of_week,
      timeStart: hhmm(row.time_start),
      timeEnd: hhmm(row.time_end),
      memberOnly: row.member_only,
      usageLimit: row.usage_limit,
      perCustomerLimit: row.per_customer_limit,
      buyQty: row.buy_qty,
      getQty: row.get_qty,
      rewardDishId: row.reward_dish_id,
      targetDishIds: own.flatMap((t) => (t.dish_id ? [t.dish_id] : [])),
      targetCategoryIds: own.flatMap((t) => (t.category_id ? [t.category_id] : [])),
      isActive: row.is_active,
      voucherCode: row.code,
    };
  });
}

/**
 * Uses per promo: orders holding it that were not cancelled or expired, and those placed with this
 * phone. `excludeOrderId` leaves out an order being priced again, so it does not count against itself.
 */
export async function loadPromotionUsage(
  db: Db,
  merchantId: string,
  promotionIds: readonly string[],
  phone: string | null,
  excludeOrderId: string | null = null,
): Promise<Map<string, { total: number; guest: number }>> {
  if (!promotionIds.length) return new Map();
  let query = db
    .selectFrom("order_discounts as d")
    .innerJoin("orders as o", "o.id", "d.order_id")
    .select((eb) => [
      "d.promotion_id",
      eb.fn.count<string>(sql`distinct d.order_id`).as("total"),
      phone === null
        ? sql<string>`0`.as("guest")
        : eb.fn.count<string>(sql`distinct d.order_id`).filterWhere("o.customer_phone", "=", phone).as("guest"),
    ])
    .where("o.merchant_id", "=", merchantId)
    .where("d.promotion_id", "in", [...promotionIds])
    .where("o.status", "not in", [...RELEASED_STATUSES])
    .groupBy("d.promotion_id");
  if (excludeOrderId) query = query.where("o.id", "!=", excludeOrderId);
  const rows = await query.execute();
  return new Map(rows.map((row) => [row.promotion_id!, { total: Number(row.total), guest: Number(row.guest) }]));
}

/** Whether a phone (E.164) belongs to an active CRM member of this merchant. */
export async function isMemberPhone(db: Db, merchantId: string, phone: string | null): Promise<boolean> {
  if (!phone) return false;
  const row = await db
    .selectFrom("crm_identities as i")
    .innerJoin("crm_customers as c", "c.id", "i.customer_id")
    .select("c.id")
    .where("i.merchant_id", "=", merchantId)
    .where("c.merchant_id", "=", merchantId)
    .where("i.kind", "=", "phone")
    .where("i.value", "=", phone)
    .where("c.status", "=", "active")
    .executeTakeFirst();
  return Boolean(row);
}

/** The dish lines of an order as the engine reads them, each with its customizations' total. */
export function promotionLines(lines: readonly OrderLine[], catalog: Catalog): PromotionLine[] {
  const topOf = new Map<string, string>();
  const totalOf = new Map<string, number>();
  for (const line of lines) {
    const top = line.parentId ? (topOf.get(line.parentId) ?? line.parentId) : line.id;
    topOf.set(line.id, top);
    totalOf.set(top, (totalOf.get(top) ?? 0) + line.lineTotal);
  }
  return lines
    .filter((line) => line.depth === 0)
    .map((line) => ({
      id: line.id,
      dishId: line.dishId,
      categoryIds: catalog.dishes.get(line.dishId)?.categoryIds ?? [],
      qty: line.qty,
      unitPrice: line.unitPrice,
      totalWithOptions: totalOf.get(line.id) ?? line.lineTotal,
    }));
}

/** The merchant's switched-on promos and their total uses, for the guest menu's badges. */
export interface LivePromotions {
  rules: PromotionRule[];
  usage: Map<string, { total: number; guest: number }>;
}

export async function loadLivePromotions(db: Db, merchantId: string): Promise<LivePromotions> {
  const rules = await loadPromotionRules(db, merchantId, { activeOnly: true });
  const limited = rules.filter((rule) => rule.usageLimit !== null).map((rule) => rule.id);
  return { rules, usage: await loadPromotionUsage(db, merchantId, limited, null) };
}

export interface CartPromotions extends PromotionResult {
  setting: PromotionSetting;
  /**
   * The promos as any guest gets them, never member-only ones. A quote shows only this, so asking for
   * a price never tells whether a phone belongs to a member (ADR-044).
   */
  unverified: PromotionResult;
  /** Member-only promos this cart would get from a member: named on the quote, applied at placement. */
  memberPromotions: string[];
  /** The member-only bill discount among them, if any: a voucher takes its place. */
  memberBillPromotion: string | null;
}

/**
 * The promos a guest's cart gets right now at this store, from the database. Membership is looked up
 * only with `verifyMember` (placing the order); a quote prices every phone as a non-member.
 */
export async function promotionsForCart(
  db: Db,
  input: {
    merchantId: string;
    storeId: string;
    channel: string;
    timezone: string;
    lines: readonly OrderLine[];
    catalog: Catalog;
    phone: string | null;
    now: Date;
    excludeOrderId?: string | null;
    verifyMember: boolean;
  },
): Promise<CartPromotions> {
  const setting: PromotionSetting = { storeId: input.storeId, channel: input.channel, clock: localClock(input.now, input.timezone) };
  const rules = await loadPromotionRules(db, input.merchantId, { activeOnly: true });
  const ids = rules.map((rule) => rule.id);
  const hasMemberOnly = rules.some((rule) => rule.memberOnly);
  const [usage, isMember] = await Promise.all([
    loadPromotionUsage(db, input.merchantId, ids, input.phone, input.excludeOrderId ?? null),
    input.verifyMember && hasMemberOnly ? isMemberPhone(db, input.merchantId, input.phone) : Promise.resolve(false),
  ]);
  const lines = promotionLines(input.lines, input.catalog);
  const standing = (member: boolean): GuestStanding => ({ isMember: member, identified: input.phone !== null, usage });
  const unverified = applyPromotions(rules, lines, setting, standing(false));
  // What a member would get, whoever this is: the same for every phone, so naming it reveals nothing.
  const asMember = hasMemberOnly ? applyPromotions(rules, lines, setting, standing(true)) : unverified;
  const memberApplied = asMember.applied.filter((a) => a.rule.memberOnly);
  const memberPromotions = memberApplied.map((a) => a.rule.name);
  const memberBillPromotion = memberApplied.find((a) => a.rule.kind === "bill_discount")?.rule.name ?? null;
  return { ...(isMember ? asMember : unverified), setting, unverified, memberPromotions, memberBillPromotion };
}

/** A promo the order was priced with can no longer be used: its quota or the guest's limit ran out, or it was switched off. */
export class PromotionUnavailableError extends Error {
  constructor(readonly promotionId: string) {
    super(`promotion ${promotionId} is no longer available`);
    this.name = "PromotionUnavailableError";
  }
}

/**
 * A late settlement brought back an order that had stopped holding its promos (expired, or ended by
 * its payment). It keeps the discount the guest paid with (ADR-044), so this only finds the promos
 * whose quota or per-guest limit another order took in the meantime, for the caller to record and
 * report. Locks the promos in id order, as `claimPromotions` does, so a placement racing for the same
 * promo waits instead of counting around this order.
 */
export async function promotionsOverLimit(trx: Transaction<DB>, merchantId: string, orderId: string): Promise<string[]> {
  const order = await trx.selectFrom("orders").select("customer_phone").where("merchant_id", "=", merchantId).where("id", "=", orderId).executeTakeFirst();
  if (!order) return [];
  const held = await trx.selectFrom("order_discounts").select("promotion_id").where("order_id", "=", orderId).where("promotion_id", "is not", null).execute();
  if (!held.length) return [];
  const ids = [...new Set(held.map((d) => d.promotion_id!))].sort();
  const phone = order.customer_phone;
  const locked = await trx
    .selectFrom("promotions")
    .select(["id", "name", "usage_limit", "per_customer_limit"])
    .where("merchant_id", "=", merchantId)
    .where("id", "in", ids)
    .orderBy("id")
    .forUpdate()
    .execute();
  const usage = await loadPromotionUsage(trx, merchantId, ids, phone, orderId);
  return locked
    .filter((row) => {
      const used = usage.get(row.id) ?? { total: 0, guest: 0 };
      return (row.usage_limit !== null && used.total >= row.usage_limit) || (row.per_customer_limit !== null && phone !== null && used.guest >= row.per_customer_limit);
    })
    .map((row) => row.name);
}

/**
 * Inside the order's transaction: locks the promos the order uses (in id order, so two orders never
 * wait on each other crosswise), counts their uses again and records the order's discounts. Two
 * guests racing for the last use are serialised here, so a quota is never exceeded.
 */
export async function claimPromotions(
  trx: Transaction<DB>,
  input: { merchantId: string; orderId: string; phone: string | null; result: PromotionResult },
): Promise<void> {
  const applied = input.result.applied;
  if (!applied.length) return;
  const ids = [...new Set(applied.map((a) => a.rule.id))].sort();
  const locked = await trx
    .selectFrom("promotions")
    .select(["id", "is_active", "usage_limit", "per_customer_limit"])
    .where("merchant_id", "=", input.merchantId)
    .where("id", "in", ids)
    .orderBy("id")
    .forUpdate()
    .execute();
  const usage = await loadPromotionUsage(trx, input.merchantId, ids, input.phone, input.orderId);
  for (const id of ids) {
    const row = locked.find((r) => r.id === id);
    const used = usage.get(id) ?? { total: 0, guest: 0 };
    if (!row || !row.is_active) throw new PromotionUnavailableError(id);
    if (row.usage_limit !== null && used.total >= row.usage_limit) throw new PromotionUnavailableError(id);
    if (row.per_customer_limit !== null && (input.phone === null || used.guest >= row.per_customer_limit)) throw new PromotionUnavailableError(id);
  }
  await trx
    .insertInto("order_discounts")
    .values(
      applied.flatMap((a) => {
        const snapshot = JSON.stringify(a.rule);
        const base = { order_id: input.orderId, promotion_id: a.rule.id, name: a.rule.name, promotion_snapshot: snapshot };
        return a.lines.length
          ? a.lines.map((l) => ({ ...base, amount: l.amount, order_item_id: l.lineId as string | null }))
          : [{ ...base, amount: a.amount, order_item_id: null as string | null }];
      }),
    )
    .execute();
}
