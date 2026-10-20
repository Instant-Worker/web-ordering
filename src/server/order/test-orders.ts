import { createHash, randomBytes } from "node:crypto";
import { sql, type Kysely, type RawBuilder, type SqlBool } from "kysely";
import type { DB } from "@/server/db/types";

/*
 * Test orders (#159, ADR-058). The owner taps "Coba" in Studio and gets a pass for one store; with it the
 * guest page places orders marked `is_test`. Counter shows them (marked UJI) and the kitchen gets the
 * ticket, but nothing that counts money or customers sees them:
 *
 * - reports and P&L through `ordersWhere` (src/server/reports/scope.ts), shift totals, the platform
 *   console's counts: `realOrder()` below;
 * - the day close and CRM (points, members): `close_business_day` (migration 0071, which owns it since 0058) and the CRM trigger (0048);
 * - stock: placement skips `recordGuestSaleStock`; `takeOrderStock` and `takeOrderIngredients`
 *   (src/server/costing/deduction.ts) take nothing for a test order;
 * - the POS push: `enqueueOrderPush` and the push job refuse one;
 * - payments: refused in code and by a trigger, so no cash, QRIS or refund is ever tied to one.
 *
 * A new query that sums or counts orders for money, stock or customers takes `realOrder()`.
 */

/** How long a pass from Studio lets the guest page place test orders. */
export const TEST_PASS_HOURS = 24;
/** How long a test order stays on Counter before it is deleted. */
export const TEST_ORDER_HOURS = 24;
/** Cookie holding the pass on the guest pages of one merchant (path-scoped like the entry cookie). */
export const TEST_COOKIE = "servana_uji";

/** The order is real, not a test order. `alias` is the orders table's alias in the query. */
export function realOrder(alias = "o"): RawBuilder<SqlBool> {
  return sql<SqlBool>`NOT ${sql.ref(`${alias}.is_test`)}`;
}

/**
 * A table's bill is the sum of its orders that were not cancelled, never a test order (ADR-058, #521).
 * The one place a bill's totals are written: Counter, guest ordering and the test-order deletes all call
 * it, in the transaction that changed the bill's orders.
 */
export async function recomputeTableSession(db: Kysely<DB>, sessionId: string): Promise<void> {
  await sql`
    UPDATE table_sessions ts SET
      subtotal = t.subtotal, discount_total = t.discount_total, charge_total = t.charge_total, grand_total = t.grand_total
    FROM (
      SELECT coalesce(sum(subtotal), 0) AS subtotal, coalesce(sum(discount_total), 0) AS discount_total,
             coalesce(sum(charge_total), 0) AS charge_total, coalesce(sum(grand_total), 0) AS grand_total
        FROM orders o WHERE o.table_session_id = ${sessionId} AND o.status <> 'cancelled' AND ${realOrder("o")}
    ) t
    WHERE ts.id = ${sessionId}`.execute(db);
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** A new pass for one store of the merchant; the token goes into the link Studio opens and is not stored. */
export async function createTestPass(
  db: Kysely<DB>,
  input: { merchantId: string; storeId: string; membershipId: string | null },
  now: Date = new Date(),
): Promise<{ token: string; expiresAt: Date }> {
  const store = await db
    .selectFrom("stores")
    .select("id")
    .where("merchant_id", "=", input.merchantId)
    .where("id", "=", input.storeId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!store) throw new Error("store not found for this merchant");
  const token = randomBytes(24).toString("base64url");
  const expiresAt = new Date(now.getTime() + TEST_PASS_HOURS * 3600_000);
  await db
    .insertInto("test_order_passes")
    .values({
      merchant_id: input.merchantId,
      store_id: input.storeId,
      token_hash: hashToken(token),
      created_by: input.membershipId,
      created_at: now,
      expires_at: expiresAt,
    })
    .execute();
  return { token, expiresAt };
}

export interface TestPass {
  storeId: string;
  expiresAt: Date;
}

/** The merchant's pass behind a token, while it is valid; null for an unknown, expired or other merchant's token. */
export async function findTestPass(db: Kysely<DB>, merchantId: string, token: string | null | undefined, now: Date = new Date()): Promise<TestPass | null> {
  if (!token || token.length > 100) return null;
  const pass = await db
    .selectFrom("test_order_passes")
    .select(["store_id", "expires_at"])
    .where("merchant_id", "=", merchantId)
    .where("token_hash", "=", hashToken(token))
    .where("expires_at", ">", now)
    .executeTakeFirst();
  return pass ? { storeId: pass.store_id, expiresAt: new Date(pass.expires_at) } : null;
}

/** What a test order is saved with: the marker and when it goes. */
export function testOrderColumns(now: Date): { is_test: true; test_expires_at: Date } {
  return { is_test: true, test_expires_at: new Date(now.getTime() + TEST_ORDER_HOURS * 3600_000) };
}

/**
 * Tables that point at an order, or at one of its items, without ON DELETE CASCADE. Their rows for a test
 * order are deleted before the order, children first; everything else goes with the order by cascade.
 * `tests/test-orders.test.ts` compares this list with the database's foreign keys, walking every cascade
 * from `orders` and from these tables to any depth, so a new table anywhere under a test order that does
 * not cascade fails the build instead of the sweep (reviews of #218).
 */
export const TEST_ORDER_CHILD_TABLES = [
  "ingredient_movements",
  "order_discounts",
  "order_item_voids",
  "manager_approvals",
  "manager_pin_attempts",
  "pos_followups",
  "print_jobs",
] as const;

/**
 * Tables under `orders` without a cascade that never hold a test order's rows: 0048's trigger refuses a
 * payment for a test order, and a refund needs a payment. They are not deleted here, so a payment can
 * never be removed by this path; if one ever existed, the delete would fail rather than lose money.
 */
export const TEST_ORDER_MONEY_TABLES = ["payments", "refunds", "refund_items"] as const;

/**
 * Removes test orders and every row that points at them. Only test orders: the ids are checked again
 * against `is_test`, and each child delete is limited to those ids, in one transaction with the order.
 */
async function deleteTestOrders(db: Kysely<DB>, orderIds: readonly string[]): Promise<number> {
  if (orderIds.length === 0) return 0;
  const run = async (trx: Kysely<DB>) => {
    const rows = await trx.selectFrom("orders").select(["id", "table_session_id"]).where("id", "in", [...orderIds]).where("is_test", "=", true).execute();
    const tests = rows.map((o) => o.id);
    if (tests.length === 0) return 0;
    const items = trx.selectFrom("order_items").select("id").where("order_id", "in", tests);
    const voids = trx.selectFrom("order_item_voids").select("id").where("order_id", "in", tests);
    // Waste from a void, and anything else costed against the order or its items.
    await trx
      .deleteFrom("ingredient_movements")
      .where((eb) => eb.or([eb("order_id", "in", tests), eb("order_item_id", "in", items), eb("void_id", "in", voids)]))
      .execute();
    // Discounts and voids point at approvals, so they go first.
    await trx.deleteFrom("order_discounts").where("order_id", "in", tests).execute();
    await trx.deleteFrom("order_item_voids").where("order_id", "in", tests).execute();
    await trx.deleteFrom("manager_approvals").where("order_id", "in", tests).execute();
    await trx.deleteFrom("manager_pin_attempts").where("order_id", "in", tests).execute();
    await trx.deleteFrom("pos_followups").where("order_id", "in", tests).execute();
    await trx.deleteFrom("print_jobs").where("order_id", "in", tests).execute();
    const deleted = await trx.deleteFrom("orders").where("id", "in", tests).where("is_test", "=", true).executeTakeFirst();
    // A bill that held one of them is summed again in this transaction, so its total never keeps an
    // order that is gone (#521).
    for (const sessionId of new Set(rows.map((o) => o.table_session_id).filter((id): id is string => id !== null))) {
      await recomputeTableSession(trx, sessionId);
    }
    return Number(deleted.numDeletedRows);
  };
  // Counter commands already run in a transaction; Studio and the sweep get their own.
  return db.isTransaction ? run(db) : db.transaction().execute(run);
}

/**
 * Deletes one test order of the merchant, in the stores the staff member may manage (null for all).
 * A real order, another merchant's order or an unknown id deletes nothing and returns false.
 */
export async function deleteTestOrder(db: Kysely<DB>, merchantId: string, orderId: string, storeIds: readonly string[] | null): Promise<boolean> {
  if (storeIds && storeIds.length === 0) return false;
  let query = db.selectFrom("orders").select("id").where("merchant_id", "=", merchantId).where("id", "=", orderId).where("is_test", "=", true);
  if (storeIds) query = query.where("store_id", "in", [...storeIds]);
  const order = await query.executeTakeFirst();
  return order ? (await deleteTestOrders(db, [order.id])) === 1 : false;
}

/** Deletes every test order of the merchant in the given stores (null for all): Studio's "Hapus pesanan uji". */
export async function deleteMerchantTestOrders(db: Kysely<DB>, merchantId: string, storeIds: readonly string[] | null): Promise<number> {
  if (storeIds && storeIds.length === 0) return 0;
  let query = db.selectFrom("orders").select("id").where("merchant_id", "=", merchantId).where("is_test", "=", true);
  if (storeIds) query = query.where("store_id", "in", [...storeIds]);
  return deleteTestOrders(db, (await query.execute()).map((o) => o.id));
}

/** Test orders past their time, and passes past theirs, are deleted. Runs on the payments tick; safe to overlap. */
export async function sweepExpiredTestOrders(db: Kysely<DB>, now: Date = new Date()): Promise<{ deleted: number }> {
  const due = await db.selectFrom("orders").select("id").where("is_test", "=", true).where("test_expires_at", "<=", now).limit(500).execute();
  const deleted = await deleteTestOrders(
    db,
    due.map((o) => o.id),
  );
  await db.deleteFrom("test_order_passes").where("expires_at", "<=", now).execute();
  return { deleted };
}

/**
 * How many test orders "Hapus pesanan uji" would delete for this person: the merchant's, in the stores
 * they may manage (null for all), the same scope as `deleteMerchantTestOrders` (review of #218).
 */
export async function countTestOrders(db: Kysely<DB>, merchantId: string, storeIds: readonly string[] | null = null): Promise<number> {
  if (storeIds && storeIds.length === 0) return 0;
  let query = db
    .selectFrom("orders")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("merchant_id", "=", merchantId)
    .where("is_test", "=", true);
  if (storeIds) query = query.where("store_id", "in", [...storeIds]);
  const row = await query.executeTakeFirstOrThrow();
  return Number(row.n);
}
