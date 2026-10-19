import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { guestLinkChannels } from "@/server/order/menu";
import { storeOrderingState } from "@/server/stores/availability";

/** A store as the guest sees it on the merchant's store picker. */
export interface GuestStore {
  code: string;
  name: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
  coverUrl: string | null;
  /** The brand the store wears; null for the merchant's main brand (ADR-049). */
  brandId: string | null;
  /**
   * "order" when guests can order there now, "closed" when it takes orders but not now, "menu" when the
   * link only shows the menu (an e-menu, or a store whose only channel is table QR dine in).
   */
  state: "order" | "closed" | "menu";
}

/** The merchant's active stores, by name, with whether each can take an order right now. */
export async function listGuestStores(db: Kysely<DB>, merchantId: string, now: Date = new Date()): Promise<GuestStore[]> {
  const rows = await db
    .selectFrom("stores")
    .select(["id", "code", "name", "address", "lat", "lng", "cover_url", "brand_id"])
    .where("merchant_id", "=", merchantId)
    .where("is_active", "=", true)
    .where("deleted_at", "is", null)
    .orderBy("name")
    .orderBy("code")
    .execute();
  const channels = rows.length
    ? await db
        .selectFrom("store_channels")
        .select(["store_id", "channel", "dine_in_mode"])
        .where("store_id", "in", rows.map((row) => row.id))
        .where("is_enabled", "=", true)
        .where("guest_ordering", "=", true)
        .execute()
    : [];
  return Promise.all(
    rows.map(async (row) => {
      const ordering = await storeOrderingState(db, row.id, now);
      // The same rule the store's link uses: no channel without a table means the guest can only read the menu.
      const canOrder = ordering.mode !== "view_only" && guestLinkChannels(channels.filter((c) => c.store_id === row.id)).length > 0;
      return {
        code: row.code,
        name: row.name,
        address: row.address,
        lat: row.lat === null ? null : Number(row.lat),
        lng: row.lng === null ? null : Number(row.lng),
        coverUrl: row.cover_url,
        brandId: row.brand_id,
        state: !canOrder ? "menu" : ordering.open ? "order" : "closed",
      } satisfies GuestStore;
    }),
  );
}
