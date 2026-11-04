import { sql, type Kysely, type SelectQueryBuilder } from "kysely";
import type { DB } from "@/server/db/types";
import { FIELD_BY_KEY } from "@/server/settings/fields";
import { captureServerError } from "@/server/telemetry/posthog";
import { counterReceiptLink, newReceiptToken, receiptBaseUrl, shortReceiptLink, statusPageLink, whatsAppReceiptsAvailable } from "./links";
import { shortCodeFor } from "./short-links";
import { orderReceiptGate } from "./state";

export interface DueReceipt {
  phone: string;
  link: string;
  /** A table bill's struk: how the message names the bill, and the bill's total (not the carrier order's). */
  bill?: { label: string; total: number };
}

const GUEST_SOURCES = ["web", "qr_table", "whatsapp"];
/** A bill paid in full: settled at the counter, and closed after that. */
const BILL_PAID = ["paid", "closed"];
/** Orders that do not carry a bill's struk: they did not go ahead, or were given back. */
const NO_BILL_STRUK = ["pending_payment", "expired", "cancelled", "refunded"];
/** What `order_receipts.phone` accepts (0084); any other number cannot have a row. */
const E164 = /^\+[1-9][0-9]{7,14}$/;
/** A web struk that could not go out within a day of payment is not sent late. */
const FRESH_MS = 24 * 3600_000;

/**
 * Web and QR receipts follow the store's "Kirim struk digital lewat" while Studio shows it (D1 of the
 * #402 plan, approved by PM ordering). Hiding the setting again stops them.
 */
export const webReceiptsFollowSetting = () => !FIELD_BY_KEY.get("receipt_channel")?.hidden;

/**
 * The WhatsApp receipts an order should have now, for the CRM relay. Whether the order carries one at
 * all is `orderReceiptGate`, the same rule the cashier's command uses. CRM queues each one once per
 * order and number (`receiptStep`), so a list that repeats an earlier one is safe.
 *
 * - The cashier's: every receipt row asked for in the last day. The command refreshes its row on
 *   each tap, so an old row never hides a new request.
 * - The web or QR guest's: the order's own number, when the store sends struks by WhatsApp, within a
 *   day of payment (an order paid late still gets one).
 * - A table bill's (#598): one struk for the whole bill, once it is paid in full, on the first order of
 *   the bill that a guest left a number on (`billCarrierOf`). It links to the bill's page behind a token.
 */
export async function dueReceipts(
  db: Kysely<DB>,
  order: {
    id: string;
    merchantId: string;
    storeId: string;
    source: string;
    status: string;
    paymentStatus: string;
    phone: string | null;
    /** Who put the number on the order (QA M1 on #610); a number only the cashier typed gets no automatic struk. */
    phoneOrigin?: string | null;
    placedAt: Date;
    paidAt: Date | null;
    isTest: boolean;
    tableSessionId: string | null;
  },
  options: { now: Date; webReceipts?: boolean; env?: Record<string, string | undefined> },
): Promise<DueReceipt[]> {
  const env = options.env ?? process.env;
  const gate = orderReceiptGate(order, whatsAppReceiptsAvailable(env));
  if (gate !== "due" && gate !== "table_bill") return [];
  const base = receiptBaseUrl(env)!;
  const since = new Date(options.now.getTime() - FRESH_MS);
  const merchant = await db.selectFrom("merchants").select("slug").where("id", "=", order.merchantId).executeTakeFirst();
  if (!merchant) return [];

  // The guest's own number, web or QR, within a day of payment, at a store that sends by WhatsApp. One
  // the cashier put on the order gets the struk the cashier sends instead.
  const webReceipts = options.webReceipts ?? webReceiptsFollowSetting();
  const paidAt = order.paidAt ?? order.placedAt;
  const guestsOwn = async () => {
    if (!webReceipts || !GUEST_SOURCES.includes(order.source) || !order.phone || order.phoneOrigin === "cashier" || paidAt <= since) return false;
    const settings = await db
      .selectFrom("effective_store_settings as e")
      .innerJoin("stores as s", "s.id", "e.store_id")
      .select("e.receipt_channel")
      .where("e.store_id", "=", order.storeId)
      .where("s.merchant_id", "=", order.merchantId)
      .executeTakeFirst();
    return settings?.receipt_channel === "whatsapp";
  };

  // A bill's struk has no order id of its own to open, so it gets a token row like the cashier's, made
  // here once the bill is paid. Idempotent: the same bill and number always find the same row.
  if (gate === "table_bill") {
    if (!order.phone || !E164.test(order.phone) || (await billCarrierOf(db, order)) !== order.id || !(await guestsOwn())) return [];
    await db
      .insertInto("order_receipts")
      .values({ merchant_id: order.merchantId, store_id: order.storeId, order_id: order.id, token: newReceiptToken(), phone: order.phone, created_at: options.now })
      .onConflict((oc) => oc.columns(["order_id", "phone"]).doNothing())
      .execute();
  }

  const asked = await db
    .selectFrom("order_receipts")
    .select(["id", "phone", "token"])
    .where("merchant_id", "=", order.merchantId)
    .where("order_id", "=", order.id)
    .where("created_at", ">", since)
    .orderBy("created_at")
    .execute();
  const bill = gate === "table_bill" && order.tableSessionId ? await billLabel(db, order.storeId, order.tableSessionId) : undefined;
  // Each link is a short one (#690) to the token page or the status page; the same target keeps its code.
  // A code that cannot be made never holds the struk back: it goes with the full link, which still opens.
  // Inside the relay's transaction a failed statement aborts the whole transaction, so the code is made
  // under a savepoint and a failure rolls back only that (QA T1 on #694).
  const link = async (receiptId: string | null, fullLink: string) => {
    const inTransaction = db.isTransaction;
    if (inTransaction) await sql`SAVEPOINT short_link`.execute(db);
    try {
      const code = await shortCodeFor(db, { merchantId: order.merchantId, storeId: order.storeId, orderId: order.id, receiptId });
      if (inTransaction) await sql`RELEASE SAVEPOINT short_link`.execute(db);
      return shortReceiptLink(base, merchant.slug, code);
    } catch (error) {
      if (inTransaction) await sql`ROLLBACK TO SAVEPOINT short_link; RELEASE SAVEPOINT short_link`.execute(db);
      captureServerError(error, { service: "crm", tags: { job: "receipts", step: "short_link", merchant_id: order.merchantId, order_id: order.id } });
      return fullLink;
    }
  };
  const due: DueReceipt[] = [];
  for (const row of asked) due.push({ phone: row.phone, link: await link(row.id, counterReceiptLink(base, merchant.slug, row.token)), ...(bill ? { bill } : {}) });
  if (gate === "due" && !due.some((r) => r.phone === order.phone) && (await guestsOwn())) {
    due.push({ phone: order.phone!, link: await link(null, statusPageLink(base, merchant.slug, order.id)) });
  }
  return due;
}


/** "Meja 1, 3 kali pesan" and the bill's total, as the WhatsApp text names the bill (orders that went ahead, no test order). */
async function billLabel(db: Kysely<DB>, storeId: string, sessionId: string): Promise<{ label: string; total: number } | undefined> {
  const session = await db
    .selectFrom("table_sessions as t")
    .innerJoin("dining_tables as d", "d.id", "t.table_id")
    .select(["d.code", "t.grand_total"])
    .where("t.id", "=", sessionId)
    .where("t.store_id", "=", storeId)
    .executeTakeFirst();
  if (!session) return undefined;
  const count = await db
    .selectFrom("orders")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("table_session_id", "=", sessionId)
    .where("is_test", "=", false)
    .where("status", "<>", "cancelled")
    .executeTakeFirstOrThrow();
  return { label: `Meja ${session.code}, ${Number(count.n)} kali pesan`, total: Number(session.grand_total) };
}

/**
 * The order that carries a table bill's struk, or null: the bill is paid in full (settled at the
 * counter, or closed after that) and a guest left a valid number on one of its orders. A number the
 * cashier typed, a test order, and an order that did not go ahead or was given back do not count, so a
 * bill never waits on a struk nobody can get.
 *
 * The struk belongs to the session, not to an order: once any order of it has a receipt row, that
 * order stays the carrier. A carrier cancelled and refunded after the bill was paid does not hand the
 * struk to another guest.
 */
export async function billCarrierOf(db: Kysely<DB>, order: { merchantId: string; storeId: string; tableSessionId: string | null }): Promise<string | null> {
  if (!order.tableSessionId) return null;
  const bill = await db
    .selectFrom("table_sessions")
    .select("id")
    .where("id", "=", order.tableSessionId)
    .where("store_id", "=", order.storeId)
    .where("status", "in", BILL_PAID)
    .executeTakeFirst();
  if (!bill) return null;
  const existing = await db
    .selectFrom("order_receipts as r")
    .innerJoin("orders as o", "o.id", "r.order_id")
    .select("r.order_id")
    .where("o.merchant_id", "=", order.merchantId)
    .where("o.table_session_id", "=", bill.id)
    .orderBy("r.created_at")
    .orderBy("r.id")
    .limit(1)
    .executeTakeFirst();
  if (existing) return existing.order_id;
  const first = await db
    .selectFrom("orders")
    .select("id")
    .where("merchant_id", "=", order.merchantId)
    .where("store_id", "=", order.storeId)
    .where("table_session_id", "=", bill.id)
    .$call(canCarryBillStruk)
    .orderBy("placed_at")
    .orderBy("id")
    .limit(1)
    .executeTakeFirst();
  return first?.id ?? null;
}

/**
 * The orders that can carry a table bill's struk: a real guest order (web or QR) with a valid number the
 * guest gave, that went ahead and was not given back. The one definition for `billCarrierOf` and the
 * CRM tick's sweep, so they cannot drift apart. Apply it to `selectFrom("orders")`, unaliased.
 */
export function canCarryBillStruk<O>(qb: SelectQueryBuilder<DB, "orders", O>): SelectQueryBuilder<DB, "orders", O> {
  return qb
    .where("orders.is_test", "=", false)
    .where("orders.source", "in", GUEST_SOURCES)
    .where(sql<boolean>`orders.customer_phone ~ '^\\+[1-9][0-9]{7,14}$'`)
    .where((eb) => eb.or([eb("orders.customer_phone_origin", "is", null), eb("orders.customer_phone_origin", "<>", "cashier")]))
    .where("orders.status", "not in", NO_BILL_STRUK)
    .where("orders.payment_status", "<>", "refunded");
}
