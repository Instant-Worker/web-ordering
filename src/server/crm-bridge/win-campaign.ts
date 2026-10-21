import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { crmDb } from "@/server/crm/db";
import {
  claimWinPrize,
  drawForOrder,
  findWinOffer,
  getWinDraw,
  offerView,
  type WinDrawView,
  type WinOfferView,
} from "@/server/crm/win-campaigns";
import { buildOrderSnapshot } from "./index";

/**
 * The guest status page's side of self-order prize campaigns (ADR-048). The order is read fresh
 * from the ordering tables here (ADR-019), so "paid" is the server's payment state at that moment.
 * The order id is the guest's key to their order, as on the status page; an order of another
 * merchant is treated as not found.
 */

async function snapshotFor(db: Kysely<DB>, merchantId: string, orderId: string) {
  // The guest waits for this; it never reads the receipts (review of #592).
  const snapshot = await buildOrderSnapshot(db, orderId, undefined, { receipts: false });
  return snapshot && snapshot.merchantId === merchantId ? snapshot : null;
}

/** Before playing: the offer only, never a result. After: the draw. Null when the order is not found. */
export async function guestWinState(
  db: Kysely<DB>,
  merchantId: string,
  orderId: string,
  now = new Date(),
): Promise<{ offer: WinOfferView | null; draw: WinDrawView | null } | null> {
  const snapshot = await snapshotFor(db, merchantId, orderId);
  if (!snapshot) return null;
  const crm = crmDb(db);
  const draw = await getWinDraw(crm, merchantId, orderId);
  if (draw) return { offer: null, draw };
  const campaign = await findWinOffer(crm, snapshot, now);
  return { offer: campaign ? await offerView(crm, merchantId, campaign) : null, draw: null };
}

/**
 * Plays once, the campaign the guest was offered. Undefined when the order is not found; null when it
 * may not play that campaign (it ended, filled its quota or was switched off since the offer).
 */
export async function guestDraw(db: Kysely<DB>, merchantId: string, orderId: string, campaignId: string): Promise<WinDrawView | null | undefined> {
  const snapshot = await snapshotFor(db, merchantId, orderId);
  if (!snapshot) return undefined;
  return drawForOrder(crmDb(db), snapshot, { campaignId });
}

/** A winner without a phone on the order gives one to receive the prize. Undefined when the order is not found. */
export async function guestClaim(db: Kysely<DB>, merchantId: string, orderId: string, phone: string): Promise<WinDrawView | undefined> {
  const snapshot = await snapshotFor(db, merchantId, orderId);
  if (!snapshot) return undefined;
  return claimWinPrize(crmDb(db), snapshot, { phone, name: snapshot.contact?.name ?? null });
}
