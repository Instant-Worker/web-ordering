import "server-only";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { getGatewayAccount, getPublicGateway } from "./gateway";
import { isGatewayOn } from "./providers";
import { guestTiming, isPaymentTiming } from "@/lib/stores/channel-rules";
import { storesTakingCounterMoney } from "./counter-cash";

/**
 * What Studio tells the owner while guests cannot pay the way a channel is set (ADR-034, #162), worked
 * out per channel with the same rule as the guest page and placement (`guestTiming`), so the banner and
 * the guest's checkout always agree:
 * - "blocked": guests on these channels cannot order at all, because the channel ends up paid at the
 *   till (set so, or "bayar tiap pesan" with no gateway) and the till cannot take money (no Tunai or EDC
 *   card on; reviews 5566073407 and 5566249844 of #201). Shown before "counter" when both apply;
 * - "counter": guests on these "bayar tiap pesan" channels pay at the counter for now (no gateway).
 * `channels` names the channels in that state. `all` means exactly "these are every enabled guest
 * channel of the merchant's active stores": only then may the banner say "pesanan tamu" without naming
 * them (minors of reviews 5566073407 and 5566249844). Nothing is stored and nothing is switched on:
 * connecting the gateway, or turning Tunai on, ends it.
 *
 * `reason` says why the gateway does not count, so Studio does not call a saved account "belum
 * tersambung" (review of #338): "sandbox" when the gateway is on with sandbox keys, which a production
 * build does not take payment on (#336); "none" otherwise. Null when no channel falls back.
 */
export interface PaymentFallback {
  state: "counter" | "blocked";
  reason: "none" | "sandbox";
  all: boolean;
  channels: { storeName: string; channel: "dine_in" | "takeaway"; dineInMode: string | null }[];
  /** Whether connecting the gateway would open any of these channels: only a "bayar tiap pesan" one. */
  gatewayHelps: boolean;
}

export async function onlinePaymentFallback(db: Kysely<DB> | Transaction<DB>, merchantId: string): Promise<PaymentFallback | null> {
  const rows = await db
    .selectFrom("store_channels as c")
    .innerJoin("stores as s", "s.id", "c.store_id")
    .select(["c.store_id", "s.name", "c.channel", "c.payment_timing", "c.dine_in_mode"])
    .where("s.merchant_id", "=", merchantId)
    .where("s.is_active", "=", true)
    .where("s.deleted_at", "is", null)
    .where("c.is_enabled", "=", true)
    // Only channels guests order on themselves (#355); one that is the cashier's alone has no QR to block.
    .where("c.guest_ordering", "=", true)
    .where("c.channel", "in", ["dine_in", "takeaway"])
    .orderBy("s.name")
    .orderBy("c.channel")
    .execute();
  if (!rows.length) return null;
  const gatewayOn = Boolean(await getPublicGateway(db, merchantId));
  const tills = await storesTakingCounterMoney(db, merchantId, [...new Set(rows.map((row) => row.store_id))]);
  const timing = (row: (typeof rows)[number]) => (isPaymentTiming(row.payment_timing) ? row.payment_timing : "pay_per_order");
  const blocked = rows.filter((row) => guestTiming(timing(row), gatewayOn, tills.has(row.store_id)) === null);
  const counter = gatewayOn ? [] : rows.filter((row) => timing(row) === "pay_per_order");
  const shown = blocked.length ? blocked : counter;
  if (!shown.length) return null;
  const on = await isGatewayOn(db, merchantId);
  return {
    state: blocked.length ? "blocked" : "counter",
    reason: on && (await getGatewayAccount(db, merchantId))?.environment === "sandbox" ? "sandbox" : "none",
    all: shown.length === rows.length,
    channels: shown.map((row) => ({ storeName: row.name, channel: row.channel as "dine_in" | "takeaway", dineInMode: row.dine_in_mode })),
    gatewayHelps: shown.some((row) => timing(row) === "pay_per_order"),
  };
}
