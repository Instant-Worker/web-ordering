import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { FIELD_BY_KEY } from "@/server/settings/fields";
import { counterReceiptLink, receiptBaseUrl, statusPageLink, whatsAppReceiptsAvailable } from "./links";

export interface DueReceipt {
  phone: string;
  link: string;
}

/** Paid, or placed to pay at the counter or on the table's bill: the moment the spec sends a receipt. */
const DUE_PAYMENT = new Set(["paid", "paid_by_partner", "pay_at_counter", "on_bill"]);
const NOT_DUE_STATUS = new Set(["pending_payment", "expired", "cancelled"]);
const GUEST_SOURCES = new Set(["web", "qr_table"]);
/** A receipt that could not go out within a day is not sent late. */
const FRESH_MS = 24 * 3600_000;

/**
 * Web and QR receipts follow the store's "Kirim struk digital lewat" only once Studio shows it again
 * (D1 of the #402 plan). The stored default is WhatsApp for every merchant, and nobody chose it while it
 * was hidden, so showing the setting is the owner's opt-in.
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
    if (settings?.receipt_channel === "whatsapp") due.push({ phone: order.phone, link: statusPageLink(base, merchant.slug, order.id) });
  }
  return due;
}
