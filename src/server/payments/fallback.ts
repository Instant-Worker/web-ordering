import "server-only";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { getPublicGateway } from "./gateway";

/**
 * True while guests of this merchant pay at the counter instead of online (ADR-034, #162): some enabled
 * channel of an active store is set to "bayar tiap pesan", and no payment gateway can take payments. The
 * same test as the guest page and placement (`getPublicGateway`), so Studio's banner and the guest's
 * checkout always agree. Nothing is stored: connecting the gateway ends it.
 */
export async function onlinePaymentFallback(db: Kysely<DB> | Transaction<DB>, merchantId: string): Promise<boolean> {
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
  if (!payFirst) return false;
  return !(await getPublicGateway(db, merchantId));
}
