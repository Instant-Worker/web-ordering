import "server-only";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { getGatewayAccount, getPublicGateway } from "./gateway";
import { isGatewayOn } from "./providers";
import { guestTiming } from "@/lib/stores/channel-rules";
import { storesTakingCounterMoney } from "./counter-cash";

/**
 * What Studio tells the owner while a "bayar tiap pesan" channel has no payment gateway to take it
 * (ADR-034, #162), worked out per channel with the same rule as the guest page and placement
 * (`guestTiming`), so the banner and the guest's checkout always agree:
 * - "counter": guests on these channels pay at the counter for now;
 * - "blocked": guests on these channels cannot order at all, because the till cannot take money either
 *   (no Tunai or EDC card on). Shown before "counter" when both apply (review 5566073407 of #201).
 * `channels` names the channels in that state; `all` is true when they are every enabled guest channel of
 * the merchant's active stores, so the banner can say "pesanan tamu" only when it means all of them
 * (minor of review 5566073407). Nothing is stored and nothing is switched on: connecting the gateway, or
 * turning Tunai on, ends it.
 *
 * `reason` says why the gateway does not count, so Studio does not call a saved account "belum
 * tersambung" (review of #338): "sandbox" when the gateway is on with sandbox keys, which a production
 * build does not take payment on (#336); "none" otherwise. Null when no channel falls back.
 */
export interface PaymentFallback {
  state: "counter" | "blocked";
  reason: "none" | "sandbox";
  all: boolean;
  channels: { storeName: string; channel: "dine_in" | "takeaway" }[];
}

export async function onlinePaymentFallback(db: Kysely<DB> | Transaction<DB>, merchantId: string): Promise<PaymentFallback | null> {
  const rows = await db
    .selectFrom("store_channels as c")
    .innerJoin("stores as s", "s.id", "c.store_id")
    .select(["c.store_id", "s.name", "c.channel", "c.payment_timing"])
    .where("s.merchant_id", "=", merchantId)
    .where("s.is_active", "=", true)
    .where("s.deleted_at", "is", null)
    .where("c.is_enabled", "=", true)
    .where("c.channel", "in", ["dine_in", "takeaway"])
    .orderBy("s.name")
    .orderBy("c.channel")
    .execute();
  const payFirst = rows.filter((row) => row.payment_timing === "pay_per_order");
  if (!payFirst.length) return null;
  if (await getPublicGateway(db, merchantId)) return null;
  const tills = await storesTakingCounterMoney(db, merchantId, [...new Set(payFirst.map((row) => row.store_id))]);
  const blocked = payFirst.filter((row) => guestTiming("pay_per_order", false, tills.has(row.store_id)) === null);
  const shown = blocked.length ? blocked : payFirst;
  const on = await isGatewayOn(db, merchantId);
  return {
    state: blocked.length ? "blocked" : "counter",
    reason: on && (await getGatewayAccount(db, merchantId))?.environment === "sandbox" ? "sandbox" : "none",
    all: shown.length === rows.length,
    channels: shown.map((row) => ({ storeName: row.name, channel: row.channel as "dine_in" | "takeaway" })),
  };
}
