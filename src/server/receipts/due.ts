import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { FIELD_BY_KEY } from "@/server/settings/fields";
import { counterReceiptLink, receiptBaseUrl, statusPageLink, whatsAppReceiptsAvailable } from "./links";
import { orderReceiptGate } from "./state";

export interface DueReceipt {
  phone: string;
  link: string;
}

const GUEST_SOURCES = new Set(["web", "qr_table"]);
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
  if (orderReceiptGate(order, whatsAppReceiptsAvailable(env)) !== "due") return [];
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
  const paidAt = order.paidAt ?? order.placedAt;
  // The guest's own number only: one the cashier put on a web order gets the struk the cashier sends.
  const guestsOwn = order.phoneOrigin !== "cashier";
  if (webReceipts && GUEST_SOURCES.has(order.source) && order.phone && guestsOwn && paidAt > since && !due.some((r) => r.phone === order.phone)) {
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
