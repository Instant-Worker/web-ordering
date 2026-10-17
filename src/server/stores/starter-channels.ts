import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { isGatewayOn } from "@/server/payments/providers";

export type StarterTiming = "pay_per_order" | "pay_at_counter";

/**
 * The channels a new store starts with: table-QR dine in and takeaway. Until the merchant's payment
 * gateway is on, guests pay at the counter, so an order is never sent to a checkout that cannot take
 * money (#159, design decision 17 Okt 2026); once it is on, a new store is paid per order.
 */
export function starterChannels(storeId: string, timing: StarterTiming) {
  return [
    { store_id: storeId, channel: "dine_in", payment_timing: timing, dine_in_mode: "table_qr" },
    { store_id: storeId, channel: "takeaway", payment_timing: timing },
  ];
}

/** The starting payment timing for a store added now to this merchant. */
export async function starterTiming(db: Kysely<DB> | Transaction<DB>, merchantId: string): Promise<StarterTiming> {
  return (await isGatewayOn(db, merchantId)) ? "pay_per_order" : "pay_at_counter";
}
