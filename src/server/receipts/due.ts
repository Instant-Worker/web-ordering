import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { FIELD_BY_KEY } from "@/server/settings/fields";
import { counterReceiptLink, newReceiptToken, receiptBaseUrl, statusPageLink, whatsAppReceiptsAvailable } from "./links";
import { orderReceiptGate } from "./state";

export interface DueReceipt {
  phone: string;
  link: string;
}

const GUEST_SOURCES = ["web", "qr_table"];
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
 *   the bill that a guest left a number on (`billCarriedBy`). It links to the bill's page behind a token.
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
    if (!order.phone || !E164.test(order.phone) || !(await billCarriedBy(db, order)) || !(await guestsOwn())) return [];
    await db
      .insertInto("order_receipts")
      .values({ merchant_id: order.merchantId, store_id: order.storeId, order_id: order.id, token: newReceiptToken(), phone: order.phone, created_at: options.now })
      .onConflict((oc) => oc.columns(["order_id", "phone"]).doNothing())
      .execute();
  }

  const asked = await db
    .selectFrom("order_receipts")
    .select(["phone", "token"])
    .where("merchant_id", "=", order.merchantId)
    .where("order_id", "=", order.id)
    .where("created_at", ">", since)
    .orderBy("created_at")
    .execute();
  const due: DueReceipt[] = asked.map((row) => ({ phone: row.phone, link: counterReceiptLink(base, merchant.slug, row.token) }));
  if (gate === "due" && !due.some((r) => r.phone === order.phone) && (await guestsOwn())) {
    due.push({ phone: order.phone!, link: statusPageLink(base, merchant.slug, order.id) });
  }
  return due;
}

/**
 * Whether this order carries its table bill's struk: the bill is paid in full (settled at the counter,
 * or closed after that), and this is the first order on it that a guest left a number on. A number the
 * cashier typed, a test order, and an order that did not go ahead or was given back do not count, so a
 * bill never waits on a struk nobody can get.
 */
async function billCarriedBy(db: Kysely<DB>, order: { id: string; merchantId: string; storeId: string; tableSessionId: string | null }): Promise<boolean> {
  if (!order.tableSessionId) return false;
  const bill = await db
    .selectFrom("table_sessions")
    .select("id")
    .where("id", "=", order.tableSessionId)
    .where("store_id", "=", order.storeId)
    .where("status", "in", BILL_PAID)
    .executeTakeFirst();
  if (!bill) return false;
  const first = await db
    .selectFrom("orders")
    .select("id")
    .where("merchant_id", "=", order.merchantId)
    .where("store_id", "=", order.storeId)
    .where("table_session_id", "=", bill.id)
    .where("is_test", "=", false)
    .where("source", "in", GUEST_SOURCES)
    .where("customer_phone", "is not", null)
    .where((eb) => eb.or([eb("customer_phone_origin", "is", null), eb("customer_phone_origin", "<>", "cashier")]))
    .where("status", "not in", NO_BILL_STRUK)
    .where("payment_status", "<>", "refunded")
    .orderBy("placed_at")
    .orderBy("id")
    .limit(1)
    .executeTakeFirst();
  return first?.id === order.id;
}
