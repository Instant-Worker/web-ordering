import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { FIELD_BY_KEY } from "@/server/settings/fields";
import { counterReceiptLink, receiptBaseUrl, statusPageLink, whatsAppReceiptsAvailable } from "./links";

export interface DueReceipt {
  phone: string;
  link: string;
}

/**
 * Paid: a struk is proof of payment, so nothing goes before (PM ordering, decision B of #595). An order
 * placed to pay at the counter waits for that payment; an order on a table's bill waits for the bill.
 */
const DUE_PAYMENT = new Set(["paid", "paid_by_partner"]);
/** A table bill paid in full: paid at the counter, and closed after that. */
const BILL_PAID = new Set(["paid", "closed"]);
const NOT_DUE_STATUS = new Set(["pending_payment", "expired", "cancelled"]);
const GUEST_SOURCES = new Set(["web", "qr_table"]);
/** A receipt that could not go out within a day is not sent late. */
const FRESH_MS = 24 * 3600_000;

/**
 * Web and QR receipts follow the store's "Kirim struk digital lewat" while Studio shows it (D1 of the
 * #402 plan, approved by PM ordering). Hiding the setting again stops them.
 */
export const webReceiptsFollowSetting = () => !FIELD_BY_KEY.get("receipt_channel")?.hidden;

/**
 * The WhatsApp receipts an order should have now, for the CRM relay. CRM queues each one once per order
 * and number, so a list that repeats an earlier one is safe.
 */
export async function dueReceipts(
  db: Kysely<DB>,
  order: { id: string; merchantId: string; storeId: string; source: string; status: string; paymentStatus: string; phone: string | null; placedAt: Date },
  options: { now: Date; webReceipts?: boolean; env?: Record<string, string | undefined> },
): Promise<DueReceipt[]> {
  const env = options.env ?? process.env;
  if (!DUE_PAYMENT.has(order.paymentStatus) || NOT_DUE_STATUS.has(order.status)) return [];
  if (!whatsAppReceiptsAvailable(env)) return [];
  const base = receiptBaseUrl(env)!;
  const since = new Date(options.now.getTime() - FRESH_MS);
  const merchant = await db.selectFrom("merchants").select("slug").where("id", "=", order.merchantId).executeTakeFirst();
  if (!merchant) return [];

  const asked = await db
    .selectFrom("order_receipts")
    .select(["phone", "token"])
    .where("merchant_id", "=", order.merchantId)
    .where("order_id", "=", order.id)
    .where("created_at", ">", since)
    .orderBy("created_at")
    .execute();
  const due: DueReceipt[] = asked.map((row) => ({ phone: row.phone, link: counterReceiptLink(base, merchant.slug, row.token) }));

  const webReceipts = options.webReceipts ?? webReceiptsFollowSetting();
  if (webReceipts && GUEST_SOURCES.has(order.source) && order.phone && order.placedAt > since && !due.some((r) => r.phone === order.phone)) {
    const settings = await db
      .selectFrom("effective_store_settings as e")
      .innerJoin("stores as s", "s.id", "e.store_id")
      .select("e.receipt_channel")
      .where("e.store_id", "=", order.storeId)
      .where("s.merchant_id", "=", order.merchantId)
      .executeTakeFirst();
    if (settings?.receipt_channel === "whatsapp" && (await carriesTheStruk(db, order))) {
      due.push({ phone: order.phone, link: statusPageLink(base, merchant.slug, order.id) });
    }
  }
  return due;
}

/**
 * Whether this order's guest gets the struk. An order on its own does. On a table bill, one struk goes
 * for the whole bill once it is paid in full, to the first order on the bill that left a number
 * (decision B of #595): not one per order, and nothing while the bill is open.
 */
async function carriesTheStruk(db: Kysely<DB>, order: { id: string; merchantId: string; storeId: string }): Promise<boolean> {
  const own = await db
    .selectFrom("orders as o")
    .leftJoin("table_sessions as t", (join) => join.onRef("t.id", "=", "o.table_session_id").onRef("t.store_id", "=", "o.store_id"))
    .select(["o.table_session_id", "t.status as bill_status"])
    .where("o.id", "=", order.id)
    .where("o.merchant_id", "=", order.merchantId)
    .executeTakeFirst();
  if (!own) return false;
  if (!own.table_session_id) return true;
  if (!own.bill_status || !BILL_PAID.has(own.bill_status)) return false;
  const first = await db
    .selectFrom("orders")
    .select("id")
    .where("merchant_id", "=", order.merchantId)
    .where("store_id", "=", order.storeId)
    .where("table_session_id", "=", own.table_session_id)
    .where("customer_phone", "is not", null)
    .where("is_test", "=", false)
    .where("status", "not in", [...NOT_DUE_STATUS])
    .orderBy("placed_at")
    .orderBy("id")
    .limit(1)
    .executeTakeFirst();
  return first?.id === order.id;
}
