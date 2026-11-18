import { sql } from "kysely";
import { loyaltySettled } from "@/lib/ordering/loyalty-settled";
import { ORDER_SOURCES, type OrderSnapshot } from "./contracts";
import { identifyCustomer, refreshCustomerTotals, resolveCustomerId } from "./customers";
import { inTransaction, toInt, type CrmConn, type CrmTx } from "./db";
import { CrmError } from "./errors";
import {
  addMonths,
  creditPoints,
  debitPoints,
  restoreRedeemedPoints,
  settlePointHolds,
} from "./points";
import { fillStampCards, type RewardOnSale } from "./stamps";
import { pointsForSpend, programForEarning, reevaluateTiers, stampsForOrder, type Program, type TierChange } from "./program";
import type { StoreScope } from "./scope";
import { normalizePhone } from "./contact";
import { onOrderApplied, refreshQueuedAccount } from "./messaging";
import { queueReceipts } from "./receipts";
import { queueEmailReceipt } from "./receipt-email";
import { restoreOrderVouchers, settleVoucherHolds } from "./vouchers";

const NOT_YET_REAL = new Set(["pending_payment", "expired"]);
const UNDONE = new Set(["cancelled", "refunded"]);

export interface OrderSyncResult {
  crmOrderId: string | null;
  customerId: string | null;
  pointsDelta: number;
  firstOrder: boolean;
  tierChanges: TierChange[];
  skipped?: "not_placed" | "customer_erased";
}

function validateSnapshot(snapshot: OrderSnapshot): void {
  const money = [snapshot.subtotal, snapshot.discountTotal, snapshot.grandTotal, snapshot.refundedAmount];
  if (money.some((value) => !Number.isSafeInteger(value) || value < 0)) throw new CrmError("Nominal pesanan tidak valid.");
  if (!ORDER_SOURCES.includes(snapshot.source)) throw new CrmError(`Sumber pesanan tidak dikenal: ${snapshot.source}`);
  for (const item of snapshot.items) {
    if (!Number.isSafeInteger(item.qty) || item.qty <= 0) throw new CrmError("Jumlah item tidak valid.");
    if (!Number.isSafeInteger(item.lineTotal) || !Number.isSafeInteger(item.unitPrice)) throw new CrmError("Harga item tidak valid.");
  }
}

/** What an order adds to a customer's spend now: its total minus refunds, once it is completed. */
export function countedSpend(snapshot: Pick<OrderSnapshot, "status" | "paymentStatus" | "grandTotal" | "refundedAmount">): number {
  if (snapshot.status !== "completed" || snapshot.paymentStatus === "refunded") return 0;
  return Math.max(0, snapshot.grandTotal - snapshot.refundedAmount);
}

/**
 * Brings CRM in line with one order's current state: the order log, the customer behind it, the
 * points it earns (or gives back after a refund), held points and vouchers, spend totals and tier.
 *
 * It works from state, not from the change that happened, so the same snapshot applied twice, or
 * snapshots applied out of order, end in the same result as the latest one applied once.
 */
export async function applyOrderSnapshot(
  db: CrmConn,
  snapshot: OrderSnapshot,
  now: Date = new Date(),
  /** Required: a full stamp card is issued only while the reward is on sale (T-31, ADR-075). */
  options: { rewardOnSale: RewardOnSale },
): Promise<OrderSyncResult> {
  validateSnapshot(snapshot);
  const { merchantId, orderId } = snapshot;
  return inTransaction(db, async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:order:${orderId}`}, 0))`.execute(trx);
    // The rounds of one table bill earn together (#611), so applying one rewrites the others' rows:
    // the bill's lock comes before this order's row lock, so two rounds queue here instead of crossing.
    if (snapshot.billId) await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:bill:${snapshot.billId}`}, 0))`.execute(trx);
    const existing = await trx
      .selectFrom("crm_orders")
      .selectAll()
      .where("merchant_id", "=", merchantId)
      .where("source_order_id", "=", orderId)
      .forUpdate()
      .executeTakeFirst();

    // Holds follow payment, whatever else happens to the order: final only once it is paid in full or
    // owes nothing. `pay_at_counter` and `on_bill` are where the guest pays, not a payment (QA C1 on #607).
    if (loyaltySettled(snapshot) && !NOT_YET_REAL.has(snapshot.status)) {
      await settlePointHolds(trx, merchantId, orderId, "commit", now, existing?.id);
      await settleVoucherHolds(trx, merchantId, orderId, "commit", now);
    } else if (snapshot.status === "expired" || snapshot.status === "cancelled") {
      await settlePointHolds(trx, merchantId, orderId, "release", now);
      await settleVoucherHolds(trx, merchantId, orderId, "release", now);
    }

    if (!existing && NOT_YET_REAL.has(snapshot.status)) {
      return { crmOrderId: null, customerId: null, pointsDelta: 0, firstOrder: false, tierChanges: [], skipped: "not_placed" };
    }

    // An order of a customer who asked to be erased stays with that erased profile, so a late
    // refund or status change never rebuilds the person from the contact details on the order.
    // Its numbers still update for the sales reports; no points, tiers or messages follow.
    if (existing?.customer_id) {
      const owner = await trx
        .selectFrom("crm_customers")
        .select("status")
        .where("merchant_id", "=", merchantId)
        .where("id", "=", existing.customer_id)
        .executeTakeFirst();
      if (owner?.status === "erased") {
        await trx.updateTable("crm_orders").set({ ...orderState(snapshot, existing.identified_by, now), counted_spend: countedSpend(snapshot) }).where("id", "=", existing.id).execute();
        await replaceItems(trx, existing.id, snapshot);
        await refreshCustomerTotals(trx, existing.customer_id);
        return { crmOrderId: existing.id, customerId: null, pointsDelta: 0, firstOrder: false, tierChanges: [], skipped: "customer_erased" };
      }
    }

    const program = await programForEarning(trx, merchantId);
    let customerId: string | null = null;
    if (snapshot.contact && (snapshot.contact.phone || snapshot.contact.email)) {
      customerId = (await identifyCustomer(trx, merchantId, snapshot.contact, now, { realOnly: true }))?.customerId ?? null;
    }
    // The guest proved this number for the order (QA M1 on #610): a member made from it is a proven one,
    // as a WhatsApp code on the guest page makes it. Before the earning below, so a stamp card waiting
    // for a verified number fills, and the WhatsApp tied to earning may go (`EARNING_TRIGGERS`).
    const provenPhone = snapshot.contact?.phone ? normalizePhone(snapshot.contact.phone) : null;
    if (customerId && provenPhone && (snapshot.identifiedBy === "phone_otp" || snapshot.identifiedBy === "member_qr")) {
      await trx
        .updateTable("crm_identities")
        .set({ verified_at: now })
        .where("merchant_id", "=", merchantId)
        .where("customer_id", "=", customerId)
        .where("kind", "=", "phone")
        .where("value", "=", provenPhone)
        .where("verified_at", "is", null)
        .execute();
    }
    if (!customerId && existing?.customer_id) customerId = await resolveCustomerId(trx, merchantId, existing.customer_id);

    const values = { customer_id: customerId, ...orderState(snapshot, existing?.identified_by ?? null, now) };
    const order = existing
      ? await trx.updateTable("crm_orders").set(values).where("id", "=", existing.id).returningAll().executeTakeFirstOrThrow()
      : await trx
          .insertInto("crm_orders")
          .values({ ...values, merchant_id: merchantId, source_order_id: orderId, earned_in: program.mode })
          .returningAll()
          .executeTakeFirstOrThrow();
    await replaceItems(trx, order.id, snapshot);
    await trx
      .updateTable("crm_point_transactions")
      .set({ crm_order_id: order.id })
      .where("merchant_id", "=", merchantId)
      .where("reference", "=", orderId)
      .where("kind", "=", "redeem")
      .where("crm_order_id", "is", null)
      .execute();

    let pointsDelta = 0;
    const previousCustomer = existing?.customer_id ? await resolveCustomerId(trx, merchantId, existing.customer_id) : null;
    let pointsEarned = order.points_earned;
    let multiplier = order.earn_multiplier === null ? null : Number(order.earn_multiplier);
    // An order keeps the mode it earned in (ADR-075). After a switch its points were already taken
    // back or spent, so it neither earns nor reverses anything in the new mode.
    const sameMode = (order.earned_in ?? "points") === program.mode;

    // The order was moved to another customer (a phone number corrected at the counter): the first
    // customer's points for it are taken back before the new one earns.
    if (sameMode && previousCustomer && previousCustomer !== customerId && pointsEarned > 0) {
      await debitPoints(trx, {
        merchantId,
        customerId: previousCustomer,
        kind: "reverse",
        points: pointsEarned,
        allowPartial: true,
        idempotencyKey: `order:${orderId}:move:${now.getTime()}`,
        crmOrderId: order.id,
        note: "Pesanan dipindah ke pelanggan lain.",
        unit: program.mode === "stamps" ? "stempel" : "poin",
        now,
      });
      pointsDelta -= pointsEarned;
      pointsEarned = 0;
      multiplier = null;
    }

    const counted = countedSpend(snapshot);
    // A table bill's orders earn once, in `rebalanceBill` below (#611).
    if (customerId && sameMode && !snapshot.billId) {
      // A stamp is one per order, with no level multiplier.
      if (multiplier === null) multiplier = program.mode === "stamps" ? 1 : await currentMultiplier(trx, customerId);
      let target = program.mode === "stamps" ? stampsForOrder(counted, program.stampMinSpend) : pointsForSpend(counted, program.spendPerPoint, multiplier);
      // A paused programme stops new points but still takes back points of refunded orders.
      if (!program.isActive) target = Math.min(target, pointsEarned);
      const sequence = await nextSequence(trx, merchantId, order.id);
      if (target > pointsEarned) {
        const earned = target - pointsEarned;
        await creditPoints(trx, {
          merchantId,
          customerId,
          kind: "earn",
          points: earned,
          idempotencyKey: `order:${orderId}:${sequence}`,
          crmOrderId: order.id,
          reference: orderId,
          now,
          expiresAt: addMonths(now, program.pointsExpiryMonths),
        });
        pointsDelta += earned;
      } else if (target < pointsEarned) {
        const firstEarn = await trx
          .selectFrom("crm_point_transactions")
          .select("id")
          .where("crm_order_id", "=", order.id)
          .where("kind", "=", "earn")
          .orderBy("created_at")
          .executeTakeFirst();
        const reversal = await debitPoints(trx, {
          merchantId,
          customerId,
          kind: "reverse",
          points: pointsEarned - target,
          allowPartial: true,
          preferLotTransactionId: firstEarn?.id ?? null,
          idempotencyKey: `order:${orderId}:${sequence}`,
          crmOrderId: order.id,
          reference: orderId,
          note: counted === 0 ? "Pesanan dibatalkan atau di-refund." : "Sebagian pesanan di-refund.",
          unit: program.mode === "stamps" ? "stempel" : "poin",
          now,
        });
        pointsDelta -= reversal.taken;
      }
      pointsEarned = target;
    }

    if (UNDONE.has(snapshot.status) || snapshot.paymentStatus === "refunded") {
      // Points spent on an order from the other mode would come back as the wrong unit.
      if (sameMode) await restoreRedeemedPoints(trx, merchantId, orderId, program, now);
      await restoreOrderVouchers(trx, merchantId, orderId, now);
    }

    await trx
      .updateTable("crm_orders")
      .set({ counted_spend: customerId ? counted : 0, points_earned: pointsEarned, earn_multiplier: multiplier === null ? null : multiplier.toFixed(2) })
      .where("id", "=", order.id)
      .execute();
    // The customers whose account a bill round moved, for the messages earlier rounds queued.
    const toRefresh: string[] = [];
    if (snapshot.billId && sameMode) {
      for (const id of new Set([previousCustomer, customerId].filter(Boolean) as string[])) {
        const delta = await rebalanceBill(trx, { merchantId, billRef: snapshot.billId, customerId: id, program, now });
        if (id === customerId) pointsDelta += delta;
        if (delta) toRefresh.push(id);
      }
    }
    if (customerId && sameMode) await fillStampCards(trx, merchantId, customerId, program, now, options.rewardOnSale);

    let firstOrder = false;
    let tierChanges: TierChange[] = [];
    for (const id of new Set([previousCustomer, customerId].filter(Boolean) as string[])) {
      const before = await trx.selectFrom("crm_customers").select("order_count").where("id", "=", id).executeTakeFirstOrThrow();
      await refreshCustomerTotals(trx, id);
      const after = await trx.selectFrom("crm_customers").select("order_count").where("id", "=", id).executeTakeFirstOrThrow();
      if (id === customerId && before.order_count === 0 && after.order_count === 1) firstOrder = true;
      tierChanges = tierChanges.concat(await reevaluateTiers(trx, merchantId, [id], now, "spend"));
    }
    // After the tier too: a message an earlier round of the bill queued names the balance and level
    // before this round counted (QA #664, Hermes on #666).
    // A level moves on spend, which can cross a level without moving the points (Hermes on #669).
    if (snapshot.billId) {
      for (const change of tierChanges) {
        if (!toRefresh.includes(change.customerId)) toRefresh.push(change.customerId);
      }
    }
    for (const id of toRefresh) await refreshQueuedAccount(trx, merchantId, id);

    // Offers the guest took in this very order count for a guest with no number too.
    const credited = counted > 0 ? await markLinkedImpressions(trx, merchantId, snapshot) : new Set<string>();
    if (customerId && counted > 0 && !(existing && toInt(existing.counted_spend) > 0)) {
      await markPurchasedImpressions(trx, merchantId, customerId, snapshot, credited);
    }

    if (customerId) {
      await onOrderApplied(trx, {
        merchantId,
        customerId,
        firstOrder,
        upgradedToTierIds: tierChanges.filter((c) => c.customerId === customerId && c.upgraded && c.toTierId).map((c) => c.toTierId!),
        now,
        senderName: snapshot.senderName,
      });
    }
    // WhatsApp receipts the ordering side found due (#402), to the number typed for this order.
    if (customerId) await queueReceipts(trx, { snapshot, customerId, now });
    // The same struk by email, behind the WhatsApp one (platform switch email_receipts_enabled in Admin, and the merchant's own switch).
    if (customerId) await queueEmailReceipt(trx, { snapshot, customerId, now });

    return { crmOrderId: order.id, customerId, pointsDelta, firstOrder, tierChanges };
  });
}

/** The order's own columns, everything but who it belongs to. */
function orderState(snapshot: OrderSnapshot, existingIdentifiedBy: string | null, now: Date) {
  const identifiedBy =
    snapshot.identifiedBy ??
    (existingIdentifiedBy && existingIdentifiedBy !== "none"
      ? existingIdentifiedBy
      : snapshot.contact?.phone
        ? "phone_typed"
        : snapshot.contact?.email
          ? "email_typed"
          : "none");
  return {
    store_id: snapshot.storeId,
    order_no: snapshot.orderNo,
    bill_ref: snapshot.billId ?? null,
    source: snapshot.source,
    channel: snapshot.channel,
    device_id: snapshot.deviceId,
    identified_by: identifiedBy,
    status: snapshot.status,
    payment_status: snapshot.paymentStatus,
    subtotal: snapshot.subtotal,
    discount_total: snapshot.discountTotal,
    grand_total: snapshot.grandTotal,
    refunded_amount: snapshot.refundedAmount,
    ordered_at: snapshot.orderedAt,
    completed_at: snapshot.completedAt,
    synced_at: now,
  };
}

async function currentMultiplier(trx: CrmTx, customerId: string): Promise<number> {
  const row = await trx
    .selectFrom("crm_customers as c")
    .leftJoin("crm_tiers as t", "t.id", "c.tier_id")
    .select("t.earn_multiplier")
    .where("c.id", "=", customerId)
    .executeTakeFirst();
  return row?.earn_multiplier ? Number(row.earn_multiplier) : 1;
}

/**
 * One table bill's orders of one customer earn once, on their summed counted spend (#611, ADR-081): one
 * stamp per payment, and points that do not round down per round. The earning sits on the group's lead,
 * its earliest order that still counts; the others hold none. Run on every apply of a round, so a refund
 * or a round applied late moves the earning instead of adding to it. Returns the change in the
 * customer's balance. Caller holds the bill's lock.
 */
async function rebalanceBill(trx: CrmTx, input: { merchantId: string; billRef: string; customerId: string; program: Program; now: Date }): Promise<number> {
  const { merchantId, customerId, program, now } = input;
  const unit = program.mode === "stamps" ? "stempel" : "poin";
  const rows = (
    await trx
      .selectFrom("crm_orders")
      .select(["id", "source_order_id", "counted_spend", "points_earned", "earn_multiplier", "earned_in"])
      .where("merchant_id", "=", merchantId)
      .where("bill_ref", "=", input.billRef)
      .where("customer_id", "=", customerId)
      .orderBy("ordered_at")
      .orderBy("id")
      .forUpdate()
      .execute()
  ).filter((row) => (row.earned_in ?? "points") === program.mode);
  const total = rows.reduce((sum, row) => sum + toInt(row.counted_spend), 0);
  const lead = rows.find((row) => toInt(row.counted_spend) > 0);
  let delta = 0;
  for (const row of rows) {
    const earned = toInt(row.points_earned);
    let multiplier = row.earn_multiplier === null ? null : Number(row.earn_multiplier);
    let target = 0;
    if (row === lead) {
      if (multiplier === null) multiplier = program.mode === "stamps" ? 1 : await currentMultiplier(trx, customerId);
      target = program.mode === "stamps" ? stampsForOrder(total, program.stampMinSpend) : pointsForSpend(total, program.spendPerPoint, multiplier);
    }
    // A paused programme stops new points but still takes back points of refunded orders.
    if (!program.isActive) target = Math.min(target, earned);
    if (target === earned && (row !== lead || row.earn_multiplier !== null)) continue;
    const sequence = await nextSequence(trx, merchantId, row.id);
    const key = `order:${row.source_order_id}:${sequence}`;
    if (target > earned) {
      await creditPoints(trx, {
        merchantId,
        customerId,
        kind: "earn",
        points: target - earned,
        idempotencyKey: key,
        crmOrderId: row.id,
        reference: row.source_order_id,
        now,
        expiresAt: addMonths(now, program.pointsExpiryMonths),
      });
      delta += target - earned;
    } else if (target < earned) {
      const firstEarn = await trx.selectFrom("crm_point_transactions").select("id").where("crm_order_id", "=", row.id).where("kind", "=", "earn").orderBy("created_at").executeTakeFirst();
      const reversal = await debitPoints(trx, {
        merchantId,
        customerId,
        kind: "reverse",
        points: earned - target,
        allowPartial: true,
        preferLotTransactionId: firstEarn?.id ?? null,
        idempotencyKey: key,
        crmOrderId: row.id,
        reference: row.source_order_id,
        note: toInt(row.counted_spend) === 0 ? "Pesanan dibatalkan atau di-refund." : "Sebagian bill meja di-refund.",
        unit,
        now,
      });
      delta -= reversal.taken;
    }
    await trx
      .updateTable("crm_orders")
      .set({ points_earned: target, earn_multiplier: multiplier === null ? null : multiplier.toFixed(2) })
      .where("id", "=", row.id)
      .execute();
  }
  return delta;
}

async function nextSequence(trx: CrmTx, merchantId: string, crmOrderId: string): Promise<number> {
  const row = await trx
    .selectFrom("crm_point_transactions")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("merchant_id", "=", merchantId)
    .where("crm_order_id", "=", crmOrderId)
    .where("kind", "in", ["earn", "reverse"])
    .executeTakeFirstOrThrow();
  return toInt(row.count);
}

async function replaceItems(trx: CrmTx, crmOrderId: string, snapshot: OrderSnapshot) {
  await trx.deleteFrom("crm_order_items").where("crm_order_id", "=", crmOrderId).execute();
  if (snapshot.items.length === 0) return;
  const known = new Set(snapshot.items.map((item) => item.id));
  // Parents first. An item whose parent was voided is left out with it.
  const items = [...snapshot.items].sort((a, b) => a.depth - b.depth);
  const idBySource = new Map<string, string>();
  for (const item of items) {
    if (item.parentId && (!known.has(item.parentId) || !idBySource.has(item.parentId))) continue;
    const row = await trx
      .insertInto("crm_order_items")
      .values({
        crm_order_id: crmOrderId,
        parent_id: item.parentId ? idBySource.get(item.parentId)! : null,
        source_item_id: item.id,
        dish_id: item.dishId,
        customization_option_id: item.customizationOptionId,
        depth: item.parentId ? Math.max(1, item.depth) : 0,
        name: item.name.slice(0, 200),
        qty: item.qty,
        unit_price: item.unitPrice,
        line_total: item.lineTotal,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    idBySource.set(item.id, row.id);
  }
}

/**
 * Offers the guest accepted that were sent with this order (`source_order_id`): bought when the order has the
 * dish. Works without a customer, which most guests are; the link was made when the order was placed.
 */
async function markLinkedImpressions(trx: CrmTx, merchantId: string, snapshot: OrderSnapshot): Promise<Set<string>> {
  const revenue = new Map<string, number>();
  for (const item of snapshot.items) {
    const root = rootOf(item.id, snapshot.items);
    if (root) revenue.set(root.dishId, (revenue.get(root.dishId) ?? 0) + item.lineTotal);
  }
  const seen = new Set<string>();
  if (!revenue.size) return seen;
  const linked = await trx
    .selectFrom("crm_offer_impressions")
    .select(["id", "dish_id"])
    .where("merchant_id", "=", merchantId)
    .where("source_order_id", "=", snapshot.orderId)
    .where("outcome", "=", "accepted")
    .where("dish_id", "in", [...revenue.keys()])
    .execute();
  for (const impression of linked) {
    // One sale is credited to one impression of that dish, here as in markPurchasedImpressions.
    if (seen.has(impression.dish_id)) continue;
    seen.add(impression.dish_id);
    await trx
      .updateTable("crm_offer_impressions")
      .set({ outcome: "purchased", outcome_at: snapshot.orderedAt, added_revenue: revenue.get(impression.dish_id) ?? 0 })
      .where("id", "=", impression.id)
      .execute();
  }
  return seen;
}

/** Recommendations shown to this customer shortly before the order, whose dish they then bought. */
async function markPurchasedImpressions(trx: CrmTx, merchantId: string, customerId: string, snapshot: OrderSnapshot, credited: Set<string>) {
  const topLevel = snapshot.items.filter((item) => item.depth === 0 || !item.parentId);
  if (topLevel.length === 0) return;
  const revenue = new Map<string, number>();
  for (const item of snapshot.items) {
    const root = rootOf(item.id, snapshot.items);
    if (root) revenue.set(root.dishId, (revenue.get(root.dishId) ?? 0) + item.lineTotal);
  }
  const since = new Date(snapshot.orderedAt.getTime() - 3 * 60 * 60 * 1000);
  const impressions = await trx
    .selectFrom("crm_offer_impressions")
    .select(["id", "dish_id"])
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .where("shown_at", ">=", since)
    .where("shown_at", "<=", snapshot.orderedAt)
    .where("outcome", "in", ["shown", "accepted"])
    .where("dish_id", "in", topLevel.map((item) => item.dishId))
    .execute();
  // Dishes already credited to an impression linked to this order are not credited again.
  const seen = new Set(credited);
  for (const impression of impressions) {
    // One sale is credited to one impression of that dish.
    if (seen.has(impression.dish_id)) continue;
    seen.add(impression.dish_id);
    await trx
      .updateTable("crm_offer_impressions")
      .set({
        outcome: "purchased",
        outcome_at: snapshot.orderedAt,
        source_order_id: snapshot.orderId,
        added_revenue: revenue.get(impression.dish_id) ?? 0,
      })
      .where("id", "=", impression.id)
      .execute();
  }
}

function rootOf(id: string, items: OrderSnapshot["items"]) {
  const byId = new Map(items.map((item) => [item.id, item]));
  let current = byId.get(id);
  for (let hop = 0; current?.parentId && hop < 20; hop++) current = byId.get(current.parentId);
  return current;
}

export interface CustomerOrder {
  id: string;
  orderNo: string;
  storeId: string;
  source: string;
  channel: string;
  status: string;
  grandTotal: number;
  refundedAmount: number;
  pointsEarned: number;
  orderedAt: Date;
  items: { name: string; qty: number; options: string[] }[];
}

/** A customer's latest orders; with a scope, only those placed at the scope's stores. */
export async function listCustomerOrders(db: CrmConn, merchantId: string, customerId: string, limit = 20, scope: StoreScope = null): Promise<CustomerOrder[]> {
  if (scope && scope.length === 0) return [];
  const orders = await db
    .selectFrom("crm_orders")
    .selectAll()
    .where("merchant_id", "=", merchantId)
    .where("customer_id", "=", customerId)
    .$if(Boolean(scope), (q) => q.where("store_id", "in", [...scope!]))
    .orderBy("ordered_at", "desc")
    .limit(limit)
    .execute();
  if (orders.length === 0) return [];
  const items = await db
    .selectFrom("crm_order_items")
    .select(["id", "crm_order_id", "parent_id", "name", "qty", "depth"])
    .where("crm_order_id", "in", orders.map((order) => order.id))
    .orderBy("depth")
    .execute();
  return orders.map((order) => {
    const mine = items.filter((item) => item.crm_order_id === order.id);
    const tops = mine.filter((item) => item.depth === 0);
    return {
      id: order.id,
      orderNo: order.order_no,
      storeId: order.store_id,
      source: order.source,
      channel: order.channel,
      status: order.status,
      grandTotal: toInt(order.grand_total),
      refundedAmount: toInt(order.refunded_amount),
      pointsEarned: order.points_earned,
      orderedAt: order.ordered_at,
      items: tops.map((top) => ({
        name: top.name,
        qty: top.qty,
        options: descendants(top.id, mine).map((item) => item.name),
      })),
    };
  });
}

function descendants<T extends { id: string; parent_id: string | null }>(id: string, items: T[]): T[] {
  const children = items.filter((item) => item.parent_id === id);
  return children.flatMap((child) => [child, ...descendants(child.id, items)]);
}

