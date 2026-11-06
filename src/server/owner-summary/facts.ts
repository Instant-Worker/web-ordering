import "server-only";
import { sql, type Kysely } from "kysely";
import type { SummaryFacts } from "@/lib/owner-summary/content";
import { addDays, afterCloseOffset, chosenOffset, isoWeekday, type SendOffset } from "@/lib/owner-summary/schedule";
import { cashierNumbers, listFlaggedShifts } from "@/server/anomaly/shifts";
import { foodCostSummary } from "@/server/costing/report";
import type { DB } from "@/server/db/types";
import type { ReportFilter } from "@/server/reports/filters";
import { getQuotaStatus } from "@/server/order/wa/quota-status";
import { AWAITING_PAYMENT, COUNTED, REACHED_TILL, salesReport } from "@/server/reports/sales";
import { ordersWhere, type ReportScope } from "@/server/reports/scope";

/*
 * The figures behind one merchant's daily summary (ADR-054), read the way Studio's own pages read
 * them, so each line matches the page it links to: Laporan (salesReport), Shift kasir
 * (listFlaggedShifts, without cashier names), food cost (foodCostSummary) and stock. Every query is
 * the merchant's: all stores, since only staff who see every store receive it.
 */

const LIST_LIMIT = 20;

export interface MerchantClock {
  timeZone: string;
  /** Send offset for a business date, from the setting or the stores' hours that weekday. */
  offsetFor: (date: string) => SendOffset;
}

/** The merchant's time zone (its first active store's) and when each day's summary goes out. */
export async function merchantClock(db: Kysely<DB>, merchantId: string, sendTime: string | null): Promise<MerchantClock> {
  const [store, hours] = await Promise.all([
    db
      .selectFrom("stores")
      .select("timezone")
      .where("merchant_id", "=", merchantId)
      .where("deleted_at", "is", null)
      .where("is_active", "=", true)
      .orderBy("created_at")
      .orderBy("id")
      .executeTakeFirst(),
    sendTime
      ? Promise.resolve([])
      : db
          .selectFrom("store_hours as h")
          .innerJoin("stores as s", "s.id", "h.store_id")
          .select(["h.day_of_week", sql<string>`h.open_time::text`.as("open"), sql<string>`h.close_time::text`.as("close")])
          .where("s.merchant_id", "=", merchantId)
          .where("s.deleted_at", "is", null)
          .where("s.is_active", "=", true)
          // The store's own hours, as Studio reads them (stores/availability.ts), not a channel's.
          .where("h.channel", "is", null)
          .execute(),
  ]);
  return {
    timeZone: store?.timezone ?? "Asia/Jakarta",
    offsetFor: sendTime ? () => chosenOffset(sendTime) : (date) => afterCloseOffset(hours.filter((h) => h.day_of_week === isoWeekday(date))),
  };
}

/** Where Studio is served for links in a message: STUDIO_BASE_URL, else SITE_URL, else ORDER_BASE_URL. */
export function studioBaseUrl(env: Record<string, string | undefined> = process.env): string | null {
  for (const value of [env.STUDIO_BASE_URL, env.SITE_URL, env.ORDER_BASE_URL]) {
    const text = value?.trim();
    if (!text) continue;
    try {
      const url = new URL(text);
      if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
    } catch {
      // A malformed value is skipped like a missing one.
    }
  }
  return env.NODE_ENV === "production" ? null : "http://localhost:3000";
}

export async function loadSummaryFacts(db: Kysely<DB>, merchantId: string, date: string, baseUrl: string | null, at = new Date()): Promise<SummaryFacts> {
  const scope: ReportScope = { merchantId, storeIds: null };
  const day: ReportFilter = { storeId: null, from: date, to: date, channel: null };
  const lastWeek: ReportFilter = { ...day, from: addDays(date, -7), to: addDays(date, -7) };
  const merchant = await db.selectFrom("merchants").select(["name", "slug"]).where("id", "=", merchantId).executeTakeFirstOrThrow();
  const [now, before, stores, closures, voids, flagged, food, soldOut, low, unpaid, waOrderAttention, waOrder] = await Promise.all([
    salesReport(db, scope, day),
    salesReport(db, scope, lastWeek),
    db
      .selectFrom("stores")
      .select(["id", "name"])
      .where("merchant_id", "=", merchantId)
      .where("deleted_at", "is", null)
      .where("is_active", "=", true)
      .orderBy("name")
      .execute(),
    db
      .selectFrom("store_closures as c")
      .innerJoin("stores as s", "s.id", "c.store_id")
      .select("c.store_id")
      .where("s.merchant_id", "=", merchantId)
      .where(sql<boolean>`c.closed_on = ${date}::date`)
      .execute(),
    voidedItems(db, scope, day),
    listFlaggedShifts(db, { merchantId, storeIds: null, from: date, to: date }),
    foodCostSummary(db, scope, day),
    soldOutDishes(db, merchantId),
    lowIngredients(db, merchantId),
    unpaidOrders(db, scope, day),
    countWaOrderAttention(db, merchantId, date),
    waOrderFacts(db, scope, day, at),
  ]);
  const shiftTimes = flagged.length
    ? await db
        .selectFrom("cashier_shifts as cs")
        .innerJoin("stores as s", "s.id", "cs.store_id")
        .select(["cs.id", sql<string>`to_char(cs.opened_at AT TIME ZONE s.timezone, 'HH24.MI')`.as("opened")])
        .where("s.merchant_id", "=", merchantId)
        .where("cs.id", "in", flagged.map((f) => f.shiftId))
        .execute()
    : [];
  const openedOf = new Map(shiftTimes.map((s) => [s.id, s.opened]));
  // "Kasir N", numbered as on Studio's Shift kasir page, to tell apart shifts opened at one store in the same minute.
  const numbers = await cashierNumbers(db, merchantId, [...new Set(flagged.map((f) => f.cashierId))]);
  const closedIds = new Set(closures.map((c) => c.store_id));
  const sales = new Map(now.stores.map((s) => [s.storeId, s]));
  const salesBefore = new Map(before.stores.map((s) => [s.storeId, s]));
  const unpaidOf = new Map(unpaid.map((u) => [u.storeId, u.orders]));
  return {
    merchantName: merchant.name,
    merchantSlug: merchant.slug,
    businessDate: date,
    studioBaseUrl: baseUrl,
    totals: {
      orders: now.summary.orders,
      net: now.summary.net,
      lastWeekOrders: before.summary.orders,
      lastWeekNet: before.summary.net,
      unpaidOrders: unpaid.reduce((sum, u) => sum + u.orders, 0),
    },
    stores: stores.map((s) => ({
      storeId: s.id,
      name: s.name,
      // A store that took orders anyway was open, whatever the closure says.
      closed: closedIds.has(s.id) && !sales.has(s.id) && !unpaidOf.has(s.id),
      orders: sales.get(s.id)?.orders ?? 0,
      unpaidOrders: unpaidOf.get(s.id) ?? 0,
      net: sales.get(s.id)?.net ?? 0,
      lastWeekNet: salesBefore.get(s.id)?.net ?? 0,
    })),
    cancelledOrders: now.summary.cancelledOrders,
    voidedItems: voids.items,
    voidedValue: voids.value,
    flaggedShifts: flagged.map((f) => ({
      storeName: f.storeName,
      openedAt: openedOf.get(f.shiftId) ?? "",
      ...(numbers.has(f.cashierId) ? { cashier: `Kasir ${numbers.get(f.cashierId)}` } : {}),
    })),
    foodCost: {
      foodCost: food.total.foodCost,
      costedSales: food.stores.reduce((sum, s) => sum + s.costedAmount, 0),
      itemSales: food.stores.reduce((sum, s) => sum + s.amount, 0),
      uncostedItems: food.total.uncostedItems,
    },
    soldOut,
    lowIngredients: low,
    waOrderAttention,
    waOrder,
  };
}

/**
 * A conversation of the Jakarta date that waits for staff: asked to staff, not handed back, and the guest wrote that
 * day (`last_inbound_at`, the clock of the agent's hold). The "Menunggu staf" line counts it and the "Saran" line
 * leaves it out, so both read this one condition. Needs `wa_order_conversations c`.
 */
const waitingForStaff = (date: string) =>
  sql<boolean>`(c.agent_state = 'needs_staff' AND (c.last_inbound_at AT TIME ZONE 'Asia/Jakarta')::date = ${date}::date)`;

/**
 * Order-by-WhatsApp conversations with a message that failed on the Jakarta date (a reply the agent could not send, a
 * message it could not read) and that are not already counted in the "Menunggu staf" line (asked to staff, guest wrote
 * that day), so the "Saran" line never repeats it (PM, #893). One count of conversations, never a number or a text (ADR-090, part d4).
 */
async function countWaOrderAttention(db: Kysely<DB>, merchantId: string, date: string): Promise<number> {
  const { rows } = await sql<{ n: number }>`
    SELECT count(*)::int AS n
      FROM wa_order_conversations c
     WHERE c.merchant_id = ${merchantId}::uuid
       AND NOT ${waitingForStaff(date)}
       AND EXISTS (SELECT 1 FROM wa_order_messages m
                    WHERE m.conversation_id = c.id AND m.status = 'failed' AND (m.created_at AT TIME ZONE 'Asia/Jakarta')::date = ${date}::date)`.execute(db);
  return rows[0]?.n ?? 0;
}

/**
 * The day's order-by-WhatsApp figures (ORD2-07 d4). Orders are the merchant's `source = 'whatsapp'` orders of the
 * business date, read like the report reads them (`ordersWhere`: merchant, no test orders): the ones that reached
 * the till and were not cancelled count with their grand total; cancelled or expired orders, and drafts with lines
 * the guest cancelled or let expire on that day in the store's own time zone, are "stopped". Waiting is the
 * conversations asked to staff that the guest wrote to that Jakarta day. Whole numbers only; no name, phone or text is read.
 */
async function waOrderFacts(db: Kysely<DB>, scope: ReportScope, filter: ReportFilter, now: Date): Promise<NonNullable<SummaryFacts["waOrder"]>> {
  const merchantId = scope.merchantId;
  const [orders, drafts, waiting, quota] = await Promise.all([
    sql<{ orders: number; total: string; stopped: number }>`
      SELECT count(*) FILTER (WHERE ${COUNTED})::int AS orders,
             coalesce(sum(o.grand_total) FILTER (WHERE ${COUNTED}), 0)::text AS total,
             count(*) FILTER (WHERE o.status IN ('cancelled', 'expired'))::int AS stopped
        FROM orders o
       WHERE ${ordersWhere(scope, filter)} AND o.source = 'whatsapp'`.execute(db),
    sql<{ n: number }>`
      SELECT count(*)::int AS n
        FROM wa_order_drafts d
        JOIN stores s ON s.id = d.store_id AND s.merchant_id = d.merchant_id
       WHERE d.merchant_id = ${merchantId}::uuid
         AND d.status IN ('cancelled', 'expired')
         AND jsonb_array_length(d.lines) > 0
         AND (d.updated_at AT TIME ZONE s.timezone)::date = ${filter.from}::date`.execute(db),
    sql<{ n: number }>`
      SELECT count(*)::int AS n
        FROM wa_order_conversations c
       WHERE c.merchant_id = ${merchantId}::uuid AND ${waitingForStaff(filter.from)}`.execute(db),
    getQuotaStatus(db, merchantId, now),
  ]);
  return {
    orders: orders.rows[0]?.orders ?? 0,
    total: Number(orders.rows[0]?.total ?? 0),
    stopped: (orders.rows[0]?.stopped ?? 0) + (drafts.rows[0]?.n ?? 0),
    waiting: waiting.rows[0]?.n ?? 0,
    // Only from 80 percent of the cycle (the banner's own rule), so a quiet month adds no line.
    quota: quota.state === "ok" ? null : { percent: quota.percent, used: quota.used, limit: quota.quota },
  };
}

/**
 * Per store, the day's orders that reached the till and are still to be paid: on a table bill or at the
 * counter. Sales count paid orders only (`SOLD`, #372), so without these a store that worked all day on
 * open bills would read as one with no sales (review 5572836877 of #398).
 */
async function unpaidOrders(db: Kysely<DB>, scope: ReportScope, filter: ReportFilter): Promise<{ storeId: string; orders: number }[]> {
  const { rows } = await sql<{ storeId: string; orders: number }>`
    SELECT o.store_id AS "storeId", count(*)::int AS orders
      FROM orders o
     WHERE ${ordersWhere(scope, filter)} AND ${REACHED_TILL} AND ${AWAITING_PAYMENT}
     GROUP BY o.store_id`.execute(db);
  return rows;
}

/**
 * Top-level items voided on the day's orders, and what they were worth with their customizations.
 * Cancelled orders count too: Counter cancels an order when its last item is voided, and those voids
 * are the ones the owner most needs to see. Only orders that never existed for the till (waiting for
 * or past an online payment) are left out.
 */
async function voidedItems(db: Kysely<DB>, scope: ReportScope, filter: ReportFilter): Promise<{ items: number; value: number }> {
  const { rows } = await sql<{ items: number; value: string }>`
    WITH RECURSIVE counted AS (SELECT o.id FROM orders o WHERE ${ordersWhere(scope, filter)} AND ${REACHED_TILL}),
    roots AS (SELECT oi.id FROM order_items oi WHERE oi.order_id IN (SELECT id FROM counted) AND oi.depth = 0 AND oi.voided_at IS NOT NULL),
    tree AS (
      SELECT r.id AS root_id, r.id FROM roots r
      UNION ALL
      SELECT t.root_id, c.id FROM order_items c JOIN tree t ON c.parent_order_item_id = t.id)
    SELECT (SELECT count(*) FROM roots)::int AS items, coalesce(sum(oi.line_total), 0)::text AS value
      FROM tree JOIN order_items oi ON oi.id = tree.id`.execute(db);
  return { items: rows[0]?.items ?? 0, value: Number(rows[0]?.value ?? 0) };
}

/**
 * Dishes a guest cannot order now because they ran out: stock-tracked at 0 with automatic sold out
 * (as the guest menu decides, src/server/order/menu.ts), or marked unavailable on every channel at
 * Counter. An item the store does not sell at all is not sold out there (#421).
 */
async function soldOutDishes(db: Kysely<DB>, merchantId: string): Promise<{ dish: string; store: string }[]> {
  const { rows } = await sql<{ dish: string; store: string }>`
    SELECT d.name AS dish, s.name AS store
      FROM dishes d
      JOIN stores s ON s.merchant_id = d.merchant_id AND s.deleted_at IS NULL AND s.is_active
      LEFT JOIN store_stock st ON st.store_id = s.id AND st.dish_id = d.id
     WHERE d.merchant_id = ${merchantId}::uuid AND d.deleted_at IS NULL AND d.is_active AND d.kind = 'item'
       AND NOT EXISTS (SELECT 1 FROM store_dish_not_sold ns WHERE ns.store_id = s.id AND ns.dish_id = d.id)
       AND ((d.track_stock AND coalesce(st.auto_sold_out, true) AND coalesce(st.qty_on_hand, 0) <= 0)
            OR (EXISTS (SELECT 1 FROM store_dish_prices p WHERE p.store_id = s.id AND p.dish_id = d.id)
                AND NOT EXISTS (SELECT 1 FROM store_dish_prices p WHERE p.store_id = s.id AND p.dish_id = d.id AND p.is_available)))
     ORDER BY s.name, d.name
     LIMIT ${LIST_LIMIT}`.execute(db);
  return rows;
}

/** Ingredients at or under their low-stock level (or out) at an active store. */
async function lowIngredients(db: Kysely<DB>, merchantId: string): Promise<{ ingredient: string; store: string }[]> {
  const { rows } = await sql<{ ingredient: string; store: string }>`
    SELECT i.name AS ingredient, s.name AS store
      FROM ingredient_stock k
      JOIN ingredients i ON i.id = k.ingredient_id AND i.merchant_id = k.merchant_id AND i.deleted_at IS NULL
      JOIN stores s ON s.id = k.store_id AND s.merchant_id = k.merchant_id AND s.deleted_at IS NULL AND s.is_active
     WHERE k.merchant_id = ${merchantId}::uuid
       AND (k.qty_on_hand_milli <= 0 OR (i.low_stock_milli IS NOT NULL AND k.qty_on_hand_milli <= i.low_stock_milli))
     ORDER BY k.qty_on_hand_milli <= 0 DESC, s.name, i.name
     LIMIT ${LIST_LIMIT}`.execute(db);
  return rows;
}
