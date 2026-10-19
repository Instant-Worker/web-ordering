import "server-only";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { getGatewayAccount, getPublicGateway } from "./gateway";
import { isGatewayOn } from "./providers";

/**
 * True while guests of this merchant pay at the counter instead of online (ADR-034, #162): some enabled
 * channel of an active store is set to "bayar tiap pesan", and no payment gateway can take payments. The
 * same test as the guest page and placement (`getPublicGateway`), so Studio's banner and the guest's
 * checkout always agree. Nothing is stored: connecting the gateway ends it.
 *
 * The answer says why, so Studio does not call a saved account "belum tersambung" (review of #338):
 * "sandbox" when the gateway is on with sandbox keys, which a production build does not take payment
 * on (#336); "none" otherwise; null when guests are not falling back at all.
 */
export type PaymentFallback = "none" | "sandbox";

export async function onlinePaymentFallback(db: Kysely<DB> | Transaction<DB>, merchantId: string): Promise<PaymentFallback | null> {
  const payFirst = await db
    .selectFrom("store_channels as c")
    .innerJoin("stores as s", "s.id", "c.store_id")
    .select("c.store_id")
    .where("s.merchant_id", "=", merchantId)
    .where("s.is_active", "=", true)
    .where("s.deleted_at", "is", null)
    .where("c.is_enabled", "=", true)
    .where("c.payment_timing", "=", "pay_per_order")
    .limit(1)
    .executeTakeFirst();
  if (!payFirst) return null;
  if (await getPublicGateway(db, merchantId)) return null;
  const on = await isGatewayOn(db, merchantId);
  return on && (await getGatewayAccount(db, merchantId))?.environment === "sandbox" ? "sandbox" : "none";
}
