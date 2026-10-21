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
 * placed to pay at the counter waits for that payment. An order on a table's bill gets none yet (#598).
 */
const DUE_PAYMENT = new Set(["paid", "paid_by_partner"]);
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
  // Counter's rows too, as a guard: Counter refuses a bill's order first, answering `table_bill` (#598).
  if (!(await carriesTheStruk(db, order))) return [];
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
    if (settings?.receipt_channel === "whatsapp") {
      due.push({ phone: order.phone, link: statusPageLink(base, merchant.slug, order.id) });
    }
  }
  return due;
}

/**
 * Whether this order's guest gets the struk: an order on its own does. An order on a table's bill gets
 * none, paid or not, until a bill receipt page exists (#598, PM ordering on #592): a struk that shows
 * one order of a bill would mislead the guest about what was paid.
 */
async function carriesTheStruk(db: Kysely<DB>, order: { id: string; merchantId: string }): Promise<boolean> {
  const own = await db
    .selectFrom("orders")
    .select("table_session_id")
    .where("id", "=", order.id)
    .where("merchant_id", "=", order.merchantId)
    .executeTakeFirst();
  return own !== undefined && own.table_session_id === null;
}
