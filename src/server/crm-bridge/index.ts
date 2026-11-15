import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { loadMenuSnapshot } from "@/server/order/menu";
import { realOrder } from "@/server/order/test-orders";
import type { CatalogDish, IdentifiedBy, OrderSnapshot, OrderSource, SenderNames, EmailSender, TestList } from "@/server/crm/contracts";
import type { EmailBrand } from "@/lib/crm/email-html";
import { getBrand, type Brand } from "@/server/brand/read";
import { crmDb } from "@/server/crm/db";
import { runCrmMaintenance, type MaintenanceReport } from "@/server/crm/maintenance";
import { configuredSender } from "@/server/crm/messaging";
import { applyOrderSnapshot } from "@/server/crm/orders";
import type { RewardOnSale } from "@/server/crm/stamps";
import { defaultModeFor, ensureProgram, readProgram, type Program } from "@/server/crm/program";
import { senderNameFor, senderNamesFrom } from "@/server/crm/sender-names";
import { liveWhatsAppGuard, type StoreTimeZones } from "@/server/crm/wa-sender-state";
import { runOwnerSummaries, type OwnerSummaryReport } from "@/server/owner-summary/job";
import { pruneInboundEvents } from "@/server/owner-summary/reply";
import { getBusinessProfile } from "@/server/onboarding/profile";
import { getEffectiveSetting } from "@/server/platform/settings";
import { captureServerError } from "@/server/telemetry/posthog";
import { billEmailReceipt, orderEmailReceipt } from "@/server/receipts/email-detail";
import { billCarrierOf, canCarryBillStruk, dueReceipts, webReceiptsFollowSetting } from "@/server/receipts/due";
import { whatsAppReceiptsAvailable } from "@/server/receipts/links";
import { purgeMemberProofs } from "@/server/counter/member-holds";
type GuestChannel = Parameters<typeof loadMenuSnapshot>[3];

/**
 * The only place that reads ordering tables on CRM's behalf (ADR-018). CRM code sees orders as
 * OrderSnapshot and the menu as CatalogDish; this file builds both.
 */

/** Memoises a per-merchant read for one run. A failed read is not kept, so the next call tries again. */
export function oncePerMerchant<T>(load: (merchantId: string) => Promise<T>): (merchantId: string) => Promise<T> {
  const cache = new Map<string, Promise<T>>();
  return (merchantId) => {
    let value = cache.get(merchantId);
    if (!value) {
      value = load(merchantId);
      value.catch(() => cache.delete(merchantId));
      cache.set(merchantId, value);
    }
    return value;
  };
}

/**
 * Sender names per merchant, read once per run: a relay of 100 orders asked for the same merchant's
 * names 100 times (#438 review). Only for one run; a renamed store shows from the next.
 */
const senderNamesOnce = (db: Kysely<DB>) => oncePerMerchant((merchantId) => loadSenderNames(db, merchantId));

/** Who a merchant's CRM email is from, read once per run (#535). */
const emailSenderOnce = (db: Kysely<DB>) => oncePerMerchant((merchantId) => loadEmailSender(db, merchantId));

/** Each merchant's test list (ADR-079), read once per run. */
const testListOnce = (db: Kysely<DB>) => oncePerMerchant((merchantId) => loadTestList(db, merchantId));

/**
 * The owner's test list (ADR-079): the lists Servana already keeps, not a new one. WhatsApp: the numbers
 * on the daily summary that agreed to receive messages (the rule "Kirim tes" and "Kirim contoh" use).
 * Email: the addresses of the merchant's active Owner accounts.
 */
export async function loadTestList(db: Kysely<DB>, merchantId: string): Promise<TestList> {
  const [phones, emails] = await Promise.all([
    db
      .selectFrom("owner_summary_recipients")
      .select("phone")
      .where("merchant_id", "=", merchantId)
      .where("status", "=", "active")
      .where("removed_at", "is", null)
      .execute(),
    db
      .selectFrom("memberships as m")
      .innerJoin("roles as r", (join) => join.onRef("r.id", "=", "m.role_id").onRef("r.merchant_id", "=", "m.merchant_id"))
      .innerJoin("users as u", "u.id", "m.user_id")
      .select("u.email")
      .where("m.merchant_id", "=", merchantId)
      .where("m.status", "=", "active")
      .where("m.is_platform_support", "=", false)
      .where("r.is_system", "=", true)
      .where("r.name", "=", "Owner")
      .where("u.disabled_at", "is", null)
      .execute(),
  ]);
  return { phones: new Set(phones.map((r) => r.phone)), emails: new Set(emails.map((r) => r.email.toLowerCase())) };
}

/** Each merchant's branch time zones, for WhatsApp promo send hours (ADR-071), read once per run. */
const storeTimeZonesOnce = (db: Kysely<DB>) => oncePerMerchant((merchantId) => loadStoreTimeZones(db, merchantId));

/** The time zones of a merchant's branches, for Studio's promo status (ADR-071). */
export async function merchantTimeZones(db: Kysely<DB>, merchantId: string): Promise<string[]> {
  return [...new Set(Object.values((await loadStoreTimeZones(db, merchantId)).byStore))];
}

async function loadStoreTimeZones(db: Kysely<DB>, merchantId: string): Promise<StoreTimeZones> {
  const stores = await db
    .selectFrom("stores")
    .select(["id", "timezone"])
    .where("merchant_id", "=", merchantId)
    .where("deleted_at", "is", null)
    .orderBy("created_at")
    .orderBy("id")
    .execute();
  return { byStore: Object.fromEntries(stores.map((s) => [s.id, s.timezone])), firstStoreId: stores[0]?.id ?? null };
}

/** The order as CRM needs it, read fresh. Null when the order no longer exists or is a test order. */
export async function buildOrderSnapshot(
  db: Kysely<DB>,
  orderId: string,
  senderNames: (merchantId: string) => Promise<SenderNames> = (merchantId) => loadSenderNames(db, merchantId),
  /** `receipts: false` skips the receipt lookups for a caller that never reads them (win campaigns). */
  options: { now?: Date; webReceipts?: boolean; receipts?: boolean } = {},
): Promise<OrderSnapshot | null> {
  const order = await db
    .selectFrom("orders as o")
    .leftJoin("customers as c", "c.id", "o.customer_id")
    .select([
      "o.id",
      "o.merchant_id",
      "o.store_id",
      "o.order_no",
      "o.source",
      "o.channel",
      "o.device_id",
      "o.status",
      "o.payment_status",
      "o.customer_name",
      "o.customer_phone",
      "o.customer_phone_origin",
      "o.customer_email",
      "o.created_by",
      "o.subtotal",
      "o.discount_total",
      "o.grand_total",
      "o.rounding_amount",
      "o.table_id",
      "o.placed_at",
      "o.paid_at",
      "o.completed_at",
      "o.is_test",
      "o.table_session_id",
      "c.phone as c_phone",
      "c.email as c_email",
      "c.name as c_name",
    ])
    .where("o.id", "=", orderId)
    // A test order (ADR-058) is not CRM's: no points, no member, as if it did not exist.
    .where(realOrder("o"))
    .executeTakeFirst();
  if (!order) return null;
  const [items, refunds, paid] = await Promise.all([
    db
      .selectFrom("order_items")
      .select(["id", "parent_order_item_id", "dish_id", "customization_option_id", "depth", "name_snapshot", "qty", "unit_price", "line_total"])
      .where("order_id", "=", orderId)
      .where("voided_at", "is", null)
      .orderBy("depth")
      .orderBy("sort_order")
      .execute(),
    db
      .selectFrom("refunds")
      .select((eb) => eb.fn.coalesce(eb.fn.sum<string>("amount"), sql<string>`0`).as("total"))
      .where("order_id", "=", orderId)
      .where("status", "=", "succeeded")
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("payments")
      .select((eb) => eb.fn.coalesce(eb.fn.sum<string>("amount"), sql<string>`0`).as("total"))
      .where("order_id", "=", orderId)
      .where("status", "=", "paid")
      .executeTakeFirstOrThrow(),
  ]);
  // Money paid beyond the order's total was never the order's: a late online payment for an order paid
  // another way, or the part of one over what was still owed (ADR-034 flags it for a refund in full). Its
  // refund gives that money back and leaves the order's spend, and so its points, as they were
  // (ADR-035). Only a refund beyond it takes back money the order kept.
  const neverKept = Math.max(0, Number(paid.total) - Number(order.grand_total));
  const refundedAmount = Math.max(0, Number(refunds.total) - neverKept);
  const phone = order.customer_phone ?? order.c_phone;
  const email = order.customer_email ?? order.c_email;
  const name = order.customer_name ?? order.c_name;
  const senderName = senderNameFor(await senderNames(order.merchant_id), order.store_id);
  // A number the guest proved, by code on Servana Order or by code or QR at the till (QA M1 on #610),
  // tells CRM the number is the guest's own: it is marked verified, so the WhatsApp tied to earning may go.
  const proven = order.customer_phone !== null && (order.customer_phone_origin === "guest_proven" || order.customer_phone_origin === "counter_proven");
  const identifiedBy: IdentifiedBy =
    !phone && !email ? "none" : proven ? "phone_otp" : order.source === "console" && order.created_by ? "staff" : phone ? "phone_typed" : "email_typed";
  const receipts = options.receipts === false ? [] : await dueReceipts(
    db,
    {
      id: order.id,
      merchantId: order.merchant_id,
      storeId: order.store_id,
      source: order.source,
      status: order.status,
      paymentStatus: order.payment_status,
      // Only the number on the order itself, never one from the guest's CRM profile (PM ordering, #592).
      phone: order.customer_phone,
      phoneOrigin: order.customer_phone_origin,
      placedAt: order.placed_at,
      paidAt: order.paid_at,
      isTest: order.is_test,
      tableSessionId: order.table_session_id,
    },
    { now: options.now ?? new Date(), webReceipts: options.webReceipts },
  );
  // The struk email's detail, with the same link the WhatsApp struk carries (a bill's, once for the whole bill).
  // The platform's switch (Servana Admin, default off) and then the merchant's own: a merchant that turned the struk email off in Studio gets none (merchant_settings.email_receipts_enabled, issue #923).
  const first = receipts[0];
  const emailOn = first && (await getEffectiveSetting(db, "email_receipts_enabled")) === 1
    ? (await db.selectFrom("merchant_settings").select("email_receipts_enabled").where("merchant_id", "=", order.merchant_id).executeTakeFirst())?.email_receipts_enabled !== false
    : false;
  const emailReceipt = !first || !emailOn
    ? undefined
    : first.bill && order.table_session_id
      ? ((await billEmailReceipt(db, { id: order.table_session_id, storeId: order.store_id }, { label: first.bill.label, branch: senderName, link: first.link })) ?? undefined)
      : await orderEmailReceipt(
          db,
          { id: order.id, orderNo: order.order_no, channel: order.channel, tableId: order.table_id, subtotal: Number(order.subtotal), discountTotal: Number(order.discount_total), grandTotal: Number(order.grand_total), roundingAmount: Number(order.rounding_amount) },
          { branch: senderName, link: first.link },
        );
  return {
    merchantId: order.merchant_id,
    orderId: order.id,
    storeId: order.store_id,
    orderNo: order.order_no,
    source: order.source as OrderSource,
    channel: order.channel,
    deviceId: order.device_id,
    status: order.status,
    paymentStatus: order.payment_status,
    contact: phone || email ? { phone, email, name } : null,
    identifiedBy,
    subtotal: Number(order.subtotal),
    discountTotal: Number(order.discount_total),
    grandTotal: Number(order.grand_total),
    refundedAmount,
    orderedAt: order.placed_at,
    completedAt: order.completed_at,
    billId: order.table_session_id,
    items: items.map((item) => ({
      id: item.id,
      parentId: item.parent_order_item_id,
      dishId: item.dish_id,
      customizationOptionId: item.customization_option_id,
      depth: item.depth,
      name: item.name_snapshot,
      qty: item.qty,
      unitPrice: Number(item.unit_price),
      lineTotal: Number(item.line_total),
    })),
    senderName,
    receipts,
    ...(emailReceipt ? { emailReceipt } : {}),
  };
}

const RELAY_MAX_ATTEMPTS = 10;

/**
 * Delivers order changes to CRM. Each order is handled in its own transaction together with the
 * CRM update, so its outbox rows are marked sent exactly when CRM has applied them. All queued rows
 * of the order are locked first and then the order is read, so the one snapshot covers every change
 * those rows announce: CRM reads the whole current order, not the change.
 */
export async function relayOrderEvents(db: Kysely<DB>, now = new Date(), limit = 100): Promise<{ applied: number; failed: number }> {
  let applied = 0;
  let failed = 0;
  const failedIds: string[] = [];
  const pending = (qb: ReturnType<typeof queuedEvents>) => (failedIds.length ? qb.where("id", "not in", failedIds) : qb);
  // Read outside the order transactions: the names are the merchant's, not the order's.
  const senderNames = senderNamesOnce(db);
  const queuedEvents = (trx: Kysely<DB>) =>
    trx
      .selectFrom("event_outbox")
      .where("status", "in", ["queued", "failed"])
      .where("attempts", "<", RELAY_MAX_ATTEMPTS)
      .where(sql<boolean>`payload->>'type' = 'order.changed'`);
  for (let i = 0; i < limit; i++) {
    let eventIds: string[] = [];
    try {
      const done = await db.transaction().execute(async (trx) => {
        const first = await pending(queuedEvents(trx))
          .select(["id", sql<string | null>`payload->>'order_id'`.as("order_id")])
          .orderBy("id")
          .limit(1)
          .forUpdate()
          .skipLocked()
          .executeTakeFirst();
        if (!first) return false;
        eventIds = [first.id];
        if (first.order_id) {
          const same = await pending(queuedEvents(trx))
            .select("id")
            .where(sql<boolean>`payload->>'order_id' = ${first.order_id}`)
            .where("id", "<>", first.id)
            .forUpdate()
            .skipLocked()
            .execute();
          eventIds.push(...same.map((row) => row.id));
        }
        if (first.order_id) await applyOrderToCrm(trx, first.order_id, now, senderNames);
        await trx.updateTable("event_outbox").set({ status: "sent", sent_at: now, last_error: null }).where("id", "in", eventIds).execute();
        return true;
      });
      if (!done) break;
      applied++;
    } catch (error) {
      failed++;
      if (!eventIds.length) throw error;
      captureServerError(error, { service: "crm", tags: { job: "order_relay", events: eventIds.length } });
      failedIds.push(...eventIds);
      await db
        .updateTable("event_outbox")
        .set((eb) => ({
          status: "failed",
          attempts: eb("attempts", "+", 1),
          last_error: error instanceof Error ? error.message.slice(0, 500) : "relay failed",
        }))
        .where("id", "in", eventIds)
        .execute();
    }
  }
  return { applied, failed };
}

/** The platform's daily email budget: Servana Admin settings, which fall back to the old environment variables (#1541). */
async function emailBudgetNow(db: Kysely<DB>): Promise<{ limit: number; reserve: number }> {
  const limit = await getEffectiveSetting(db, "email_daily_limit");
  return { limit, reserve: Math.min(await getEffectiveSetting(db, "email_receipt_reserve"), limit) };
}

/**
 * Relay plus every scheduled CRM job, and the owner's daily summary (ADR-054), which reads ordering
 * tables and so runs here rather than inside CRM. Called by the internal tick route.
 */
export async function runCrmTick(
  db: Kysely<DB>,
  now = new Date(),
): Promise<
  { relay: { applied: number; failed: number }; ownerSummary: OwnerSummaryReport; inboundEvents: { deleted: number; trimmed: number }; memberProofsPurged: number } & MaintenanceReport
> {
  const relay = await relayOrderEvents(db, now);
  const sender = configuredSender();
  const guard = liveWhatsAppGuard(process.env, storeTimeZonesOnce(db));
  const report = await runCrmMaintenance(crmDb(db), sender, now, senderNamesOnce(db), emailSenderOnce(db), guard, testListOnce(db), await emailBudgetNow(db));
  let ownerSummary: OwnerSummaryReport = { built: 0, sent: 0, failed: 0, waiting: 0 };
  try {
    // The guard goes in, so a failing number pauses promos whichever path is failing (ADR-071).
    ownerSummary = await runOwnerSummaries(db, sender, now, process.env, guard);
  } catch (error) {
    captureServerError(error, { service: "crm", tags: { job: "crm_tick", step: "owner_summary" } });
    report.errors.push(`owner_summary: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
  }
  // A bill paid while WhatsApp was off sends no order event once it is on; sweep for it (#598).
  try {
    await sweepBillReceipts(db, now);
  } catch (error) {
    captureServerError(error, { service: "crm", tags: { job: "crm_tick", step: "bill_receipts" } });
    report.errors.push(`bill_receipts: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
  }
  // Counter's member proofs are for one order and 10 minutes; kept a day past that (Hermes on #607).
  let memberProofsPurged = 0;
  try {
    memberProofsPurged = await purgeMemberProofs(db, now);
  } catch (error) {
    captureServerError(error, { service: "crm", tags: { job: "crm_tick", step: "purge_member_proofs" } });
    report.errors.push(`purge_member_proofs: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
  }
  // Inbound WhatsApp events are kept 90 days, a consent record longer (ADR-065).
  let inboundEvents = { deleted: 0, trimmed: 0 };
  try {
    inboundEvents = await pruneInboundEvents(db, now);
  } catch (error) {
    captureServerError(error, { service: "crm", tags: { job: "crm_tick", step: "inbound_retention" } });
    report.errors.push(`inbound_retention: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
  }
  return { relay, ownerSummary, inboundEvents, memberProofsPurged, ...report };
}

/**
 * Table bills settled in the last day that have no struk yet, applied through the same path as the relay
 * (#598). The relay only sees an order when something changes on it, so a bill paid while WhatsApp was
 * off would never get one. Idempotent: a session with a receipt row on any order, or with no valid
 * carrier, is left alone, and a repeat is deduped by CRM. Returns how many bills it applied.
 */
export async function sweepBillReceipts(db: Kysely<DB>, now = new Date(), env: Record<string, string | undefined> = process.env, limit = 200): Promise<number> {
  if (!whatsAppReceiptsAvailable(env) || !webReceiptsFollowSetting()) return 0;
  const since = new Date(now.getTime() - 24 * 3600_000);
  const sessions = await db
    .selectFrom("table_sessions as t")
    .innerJoin("stores as s", "s.id", "t.store_id")
    .select(["t.id", "t.store_id", "s.merchant_id"])
    .where("t.status", "in", ["paid", "closed"])
    // Only a store that sends struks by WhatsApp, and only bills that have a possible carrier paid within
    // the day (`canCarryBillStruk`, the same test as `billCarrierOf`), so the rest never take one of the
    // 200 slots from a bill that can get a struk.
    .innerJoin("effective_store_settings as e", "e.store_id", "t.store_id")
    .where("e.receipt_channel", "=", "whatsapp")
    .where(({ exists, selectFrom }) =>
      exists(selectFrom("orders").select("orders.id").whereRef("orders.table_session_id", "=", "t.id").where("orders.paid_at", ">", since).$call(canCarryBillStruk)),
    )
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom("order_receipts as r")
            .innerJoin("orders as ro", "ro.id", "r.order_id")
            .select("r.id")
            .whereRef("ro.table_session_id", "=", "t.id"),
        ),
      ),
    )
    // Oldest payment first: if more than the limit wait, the ones nearest the end of their day go first.
    .orderBy(sql`(select max(po.paid_at) from orders po where po.table_session_id = t.id)`, "asc")
    .orderBy("t.id")
    .limit(limit)
    .execute();
  let applied = 0;
  for (const session of sessions) {
    const carrier = await billCarrierOf(db, { merchantId: session.merchant_id, storeId: session.store_id, tableSessionId: session.id });
    if (!carrier) continue;
    await db.transaction().execute((trx) => applyOrderToCrm(trx, carrier, now));
    applied += 1;
  }
  return applied;
}

/** What one store sells on one channel right now, in the shape recommendations filter on. */
export async function loadCatalog(db: Kysely<DB>, merchantId: string, storeId: string, channel: GuestChannel): Promise<CatalogDish[]> {
  const menu = await loadMenuSnapshot(db, merchantId, storeId, channel);
  const byId = new Map<string, CatalogDish>();
  for (const item of menu.menuItems) {
    const existing = byId.get(item.id);
    if (existing) {
      if (!existing.categoryIds.includes(item.categoryId)) existing.categoryIds.push(item.categoryId);
      continue;
    }
    byId.set(item.id, {
      id: item.id,
      name: item.name,
      price: item.priceRupiah,
      categoryIds: [item.categoryId],
      imageUrl: item.hasDishPhoto ? item.imageSrc : null,
      available: item.available,
    });
  }
  return [...byId.values()];
}

export interface MenuIndex {
  dishes: { id: string; name: string; basePrice: number }[];
  categories: { id: string; name: string }[];
  /** Options of each dish's customization groups, for upsize rules. */
  options: { id: string; dishId: string; groupName: string; name: string; priceDelta: number }[];
}

/** The merchant's onboarding business type ("Ceritakan usaha"), or null when it was never answered. */
async function loadBusinessType(db: Kysely<DB>, merchantId: string): Promise<string | null> {
  return (await getBusinessProfile(db, merchantId))?.businessType ?? null;
}

/**
 * The merchant's CRM programme, created in the mode its business type starts with when there is no row
 * yet (PM CRM, #405: cafe, drinks and bakery get the stamp card). An existing row is returned as it is,
 * whatever the type says now (DEFAULTS RULE). Called before an order is applied and by the Studio CRM
 * layout, the two places a programme row is first needed.
 */
export async function ensureMerchantProgram(db: Kysely<DB>, merchantId: string): Promise<Program> {
  const crm = crmDb(db);
  const existing = await readProgram(crm, merchantId);
  if (existing) return existing;
  return ensureProgram(crm, merchantId, { mode: defaultModeFor(await loadBusinessType(db, merchantId)) });
}

/** The merchant's whole menu by id and name, for Studio pickers and for checking ids a form sends. */
export async function loadMenuIndex(db: Kysely<DB>, merchantId: string): Promise<MenuIndex> {
  const [dishes, categories, options] = await Promise.all([
    db
      .selectFrom("dishes")
      .select(["id", "name", "base_price"])
      .where("merchant_id", "=", merchantId)
      .where("kind", "=", "item")
      .where("is_active", "=", true)
      .orderBy("name")
      .execute(),
    db.selectFrom("categories").select(["id", "name"]).where("merchant_id", "=", merchantId).orderBy("sort_order").orderBy("name").execute(),
    db
      .selectFrom("customization_options as o")
      .innerJoin("customization_groups as g", "g.id", "o.group_id")
      .innerJoin("dishes as d", "d.id", "o.child_dish_id")
      .select(["o.id", "g.parent_dish_id", "g.name as group_name", "d.name", "o.price_delta"])
      .where("o.merchant_id", "=", merchantId)
      .orderBy("g.sort_order")
      .orderBy("o.sort_order")
      .execute(),
  ]);
  return {
    dishes: dishes.map((d) => ({ id: d.id, name: d.name, basePrice: Number(d.base_price) })),
    categories,
    options: options.map((o) => ({ id: o.id, dishId: o.parent_dish_id, groupName: o.group_name, name: o.name, priceDelta: Number(o.price_delta) })),
  };
}

/** Where an item cannot be had as a stamp reward: not sold at a branch (#421), or Habis on every channel it sells on there. */
interface RewardBlock {
  dishId: string;
  storeId: string;
  storeName: string;
  reason: "not_sold" | "sold_out";
}

async function rewardBlocks(db: Kysely<DB>, merchantId: string, dishId?: string): Promise<{ blocks: RewardBlock[]; storeIds: string[] }> {
  const [stores, notSold, soldOut] = await Promise.all([
    db.selectFrom("stores").select(["id", "name"]).where("merchant_id", "=", merchantId).where("deleted_at", "is", null).orderBy("name").execute(),
    db
      .selectFrom("store_dish_not_sold as ns")
      .innerJoin("stores as s", "s.id", "ns.store_id")
      .innerJoin("dishes as d", "d.id", "ns.dish_id")
      .select(["ns.dish_id", "ns.store_id"])
      .where("s.merchant_id", "=", merchantId)
      .where("d.merchant_id", "=", merchantId)
      .where("s.deleted_at", "is", null)
      .$if(Boolean(dishId), (q) => q.where("ns.dish_id", "=", dishId!))
      .execute(),
    // Habis as the Stok screen shows it: sold out on every channel the branch has switched on.
    db
      .selectFrom("store_channels as sc")
      .innerJoin("stores as s", "s.id", "sc.store_id")
      .innerJoin("store_dish_prices as p", (join) => join.onRef("p.store_id", "=", "sc.store_id").onRef("p.channel", "=", "sc.channel"))
      .innerJoin("dishes as d", "d.id", "p.dish_id")
      .select(["p.dish_id", "p.store_id"])
      .where("s.merchant_id", "=", merchantId)
      .where("d.merchant_id", "=", merchantId)
      .where("s.deleted_at", "is", null)
      .where("sc.is_enabled", "=", true)
      .$if(Boolean(dishId), (q) => q.where("p.dish_id", "=", dishId!))
      .groupBy(["p.dish_id", "p.store_id"])
      .having((eb) => eb.fn.count("p.channel").filterWhere("p.is_available", "=", false), "=", (eb) =>
        eb.selectFrom("store_channels as e").select((e) => e.fn.countAll().as("n")).whereRef("e.store_id", "=", "p.store_id").where("e.is_enabled", "=", true),
      )
      .execute(),
  ]);
  const names = new Map(stores.map((s) => [s.id, s.name]));
  const blocks: RewardBlock[] = [];
  for (const row of notSold) if (names.has(row.store_id)) blocks.push({ dishId: row.dish_id, storeId: row.store_id, storeName: names.get(row.store_id)!, reason: "not_sold" });
  for (const row of soldOut) {
    if (!names.has(row.store_id) || blocks.some((b) => b.dishId === row.dish_id && b.storeId === row.store_id)) continue;
    blocks.push({ dishId: row.dish_id, storeId: row.store_id, storeName: names.get(row.store_id)!, reason: "sold_out" });
  }
  return { blocks, storeIds: stores.map((s) => s.id) };
}

function blockReason(blocks: readonly RewardBlock[]): string {
  const [first] = [...blocks].sort((a, b) => a.storeName.localeCompare(b.storeName, "id"));
  const what = first.reason === "not_sold" ? "Tidak dijual di" : "Habis di";
  return blocks.length === 1 ? `${what} ${first.storeName}` : `${what} ${first.storeName} dan ${blocks.length - 1} cabang lain`;
}

/**
 * The merchant's items that cannot be a stamp card reward now, with the reason Studio shows (T-31, PM CRM
 * 2026-10-20): not sold at a branch, or Habis there. A card fills at any branch, so one is enough.
 */
export async function loadRewardBlocks(db: Kysely<DB>, merchantId: string): Promise<Map<string, string>> {
  const { blocks } = await rewardBlocks(db, merchantId);
  const byDish = new Map<string, RewardBlock[]>();
  for (const block of blocks) byDish.set(block.dishId, [...(byDish.get(block.dishId) ?? []), block]);
  return new Map([...byDish].map(([dishId, list]) => [dishId, blockReason(list)]));
}

/**
 * Whether a full card can be turned into the reward now, for `fillStampCards`: the item is active on the
 * menu and on sale at the branch of the order, or, for a sign-in, which has no branch, at one branch at
 * least. Otherwise the stamps stay until it is (T-31).
 */
export function stampRewardOnSale(db: Kysely<DB>, merchantId: string, storeId: string | null): RewardOnSale {
  return async (dishId) => {
    const dish = await db
      .selectFrom("dishes")
      .select("id")
      .where("merchant_id", "=", merchantId)
      .where("id", "=", dishId)
      .where("is_active", "=", true)
      .where("deleted_at", "is", null)
      .executeTakeFirst();
    if (!dish) return false;
    const { blocks, storeIds } = await rewardBlocks(db, merchantId, dishId);
    if (storeId) return storeIds.includes(storeId) && !blocks.some((b) => b.storeId === storeId);
    return storeIds.some((id) => !blocks.some((b) => b.storeId === id));
  };
}

/** Staff names by membership id, for "oleh Jamal" on CRM screens. Only this merchant's memberships. */
export async function loadStaffNames(db: Kysely<DB>, merchantId: string, membershipIds: readonly string[]): Promise<Map<string, string>> {
  if (!membershipIds.length) return new Map();
  const rows = await db
    .selectFrom("memberships as m")
    .innerJoin("users as u", "u.id", "m.user_id")
    .select(["m.id", "u.full_name"])
    .where("m.merchant_id", "=", merchantId)
    .where("m.id", "in", [...membershipIds])
    .execute();
  return new Map(rows.map((r) => [r.id, r.full_name]));
}

/** Store names by id, for CRM screens. */
export async function loadStoreNames(db: Kysely<DB>, merchantId: string): Promise<Map<string, string>> {
  const rows = await db.selectFrom("stores").select(["id", "name"]).where("merchant_id", "=", merchantId).execute();
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** What an HTML email shows of a brand (#539): the name, logo, colours and links; null without a brand row. */
export function emailBrandFrom(brand: Brand | null): EmailBrand | null {
  if (!brand) return null;
  return {
    name: brand.name,
    logoUrl: brand.logoUrl,
    primary: brand.palette.primary,
    primaryText: brand.palette.primaryText,
    instagram: brand.instagram,
    tiktok: brand.tiktok,
    whatsapp: brand.whatsapp,
    websiteUrl: brand.websiteUrl,
    mapsUrl: brand.mapsUrl,
  };
}

/** The merchant's ordering page for an email's button: ORDER_BASE_URL (path kept)/order/<slug>, https only, else null. */
export function emailOrderUrl(slug: string | null | undefined, env: Record<string, string | undefined> = process.env): string | null {
  const base = env.ORDER_BASE_URL?.trim();
  if (!slug || !base) return null;
  try {
    const url = new URL(base);
    // The path is kept, as on the QR codes (src/server/stores/qr.ts), so a subpath deployment links right.
    return url.protocol === "https:" ? `${url.origin}${url.pathname.replace(/\/+$/, "")}/order/${encodeURIComponent(slug)}` : null;
  } catch {
    return null;
  }
}

/**
 * The sender names and each active store's address and phone, for the footer of a CRM email (#535),
 * and the main brand and ordering page for its HTML part (#539). There is no merchant-level address:
 * the footer shows the store the customer last ordered at.
 */
export async function loadEmailSender(db: Kysely<DB>, merchantId: string, env: Record<string, string | undefined> = process.env): Promise<EmailSender> {
  const [names, brand, merchant, stores] = await Promise.all([
    loadSenderNames(db, merchantId),
    getBrand(db, merchantId),
    db.selectFrom("merchants").select("slug").where("id", "=", merchantId).executeTakeFirst(),
    db
      .selectFrom("stores")
      .select(["id", "address", "phone"])
      .where("merchant_id", "=", merchantId)
      .where("deleted_at", "is", null)
      .where("is_active", "=", true)
      .orderBy("created_at")
      .execute(),
  ]);
  return {
    names,
    stores: Object.fromEntries(stores.map((s) => [s.id, { address: s.address, phone: s.phone }])),
    firstStoreId: stores[0]?.id ?? null,
    brand: emailBrandFrom(brand),
    orderUrl: emailOrderUrl(merchant?.slug, env),
  };
}

/**
 * The staff member's own WhatsApp number for "Kirim tes" (#539): their number on the daily summary that
 * agreed to receive messages, the same rule as its "Kirim contoh" (#259). Null when they have none.
 */
export async function loadOwnWhatsAppNumber(db: Kysely<DB>, merchantId: string, membershipId: string | null): Promise<string | null> {
  if (!membershipId) return null;
  const row = await db
    .selectFrom("owner_summary_recipients")
    .select("phone")
    .where("merchant_id", "=", merchantId)
    .where("membership_id", "=", membershipId)
    .where("status", "=", "active")
    .where("removed_at", "is", null)
    .orderBy("created_at", "desc")
    .executeTakeFirst();
  return row?.phone ?? null;
}

/**
 * Who CRM messages say they are from ({{cabang}}, ADR-069): read from the merchant's active stores and
 * brands. The main brand's own name wins over the merchant's, as on the guest pages (ADR-049).
 */
export async function loadSenderNames(db: Kysely<DB>, merchantId: string): Promise<SenderNames> {
  const [main, stores] = await Promise.all([
    db
      .selectFrom("merchants as m")
      .leftJoin("merchant_brand as mb", "mb.merchant_id", "m.id")
      .select(["m.name", "mb.brand_name"])
      .where("m.id", "=", merchantId)
      .executeTakeFirst(),
    db
      .selectFrom("stores as s")
      .leftJoin("brands as b", (join) => join.onRef("b.id", "=", "s.brand_id").onRef("b.merchant_id", "=", "s.merchant_id"))
      .select(["s.id", "s.name", "b.brand_name"])
      .where("s.merchant_id", "=", merchantId)
      .where("s.deleted_at", "is", null)
      .where("s.is_active", "=", true)
      .orderBy("s.created_at")
      .execute(),
  ]);
  return senderNamesFrom(
    main?.brand_name?.trim() || main?.name || "",
    stores.map((s) => ({ id: s.id, name: s.name, brandName: s.brand_name ?? null })),
  );
}

/**
 * Applies one order to CRM now, as one relay step does: its snapshot, under CRM's per-order lock, and
 * the ordering customer's link to the CRM member. The relay calls it per order; Counter's "Kirim struk"
 * calls it in its own transaction so it can tell the cashier whether a receipt was really queued (#592).
 * Safe to repeat: a snapshot is the order's whole state and every message has a dedupe key.
 */
export async function applyOrderToCrm(
  trx: Kysely<DB>,
  orderId: string,
  now: Date,
  senderNames?: (merchantId: string) => Promise<SenderNames>,
): Promise<void> {
  // Another tick may hold newer rows of the same order. Taking CRM's per-order lock before
  // reading means whichever applies last also read last, so an older snapshot never
  // overwrites a newer one. applyOrderSnapshot takes the same lock again (re-entrant).
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm:order:${orderId}`}, 0))`.execute(trx);
  const snapshot = await buildOrderSnapshot(trx, orderId, senderNames, { now });
  if (snapshot) {
    await ensureMerchantProgram(trx, snapshot.merchantId);
    const result = await applyOrderSnapshot(crmDb(trx), snapshot, now, { rewardOnSale: stampRewardOnSale(trx, snapshot.merchantId, snapshot.storeId) });
    if (result.customerId) {
      await trx
        .updateTable("customers")
        .set({ crm_customer_id: result.customerId })
        .where("id", "=", sql<string>`(SELECT customer_id FROM orders WHERE id = ${snapshot.orderId})`)
        .where("merchant_id", "=", snapshot.merchantId)
        // One CRM member can stand for several ordering customers (a phone-only and an
        // email-only guest CRM merged); the link is unique, so only the first keeps it.
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom("customers as other")
                .select("other.id")
                .where("other.merchant_id", "=", snapshot.merchantId)
                .where("other.crm_customer_id", "=", result.customerId!)
                .whereRef("other.id", "<>", "customers.id"),
            ),
          ),
        )
        .execute();
    }
  }
}
