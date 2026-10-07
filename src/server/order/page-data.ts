import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { getMenuForTenant } from "@/lib/catalog/fixture";
import { getTenantBySlug } from "@/lib/tenancy/config";
import { loadGuestBanners } from "@/server/banners/service";
import { getDb } from "@/server/db/client";
import type { GuestBanner } from "@/types/ordering";
import { decodeEntryRequest, loadOrderPage, type OrderPage } from "./menu";

/** Cookie holding the link a guest scanned, scoped to one merchant's pages by its path. */
export const ENTRY_COOKIE = "servana_entry";

export const entryCookiePath = (merchantSlug: string) => `/order/${encodeURIComponent(merchantSlug)}`;

/**
 * The merchant, menu and entry for a guest page. Without a database outside production it serves the
 * bundled demo menu, so the guest UI can be worked on without Postgres; production always needs one.
 */
export const getOrderPage = cache(async (merchantSlug: string): Promise<OrderPage | null> => {
  if (!process.env.DATABASE_URL && process.env.NODE_ENV !== "production") {
    const tenant = getTenantBySlug(merchantSlug);
    const menu = tenant ? getMenuForTenant(tenant.id) : null;
    return tenant && menu ? { tenant, menu, menus: {}, entry: { storeId: "demo", storeCode: "demo", table: null }, ordering: { mode: "order", open: true }, needsStoreChoice: false, landing: "menu", staleChoice: false, look: { brand: null, baseTheme: tenant.theme } } : null;
  }
  const request = decodeEntryRequest((await cookies()).get(ENTRY_COOKIE)?.value);
  return loadOrderPage(getDb(), merchantSlug, request);
});

/** Promo banners running now at the page's store (ADR-039); the demo menu without a database has none. */
export async function getGuestBanners(page: OrderPage): Promise<GuestBanner[]> {
  if (!process.env.DATABASE_URL && process.env.NODE_ENV !== "production") return [];
  return loadGuestBanners(getDb(), page.tenant.id, page.entry.storeId);
}
