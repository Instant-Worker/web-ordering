import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { getMenuForTenant } from "@/lib/catalog/fixture";
import { getTenantBySlug } from "@/lib/tenancy/config";
import { loadGuestBanners } from "@/server/banners/service";
import { getDb } from "@/server/db/client";
import type { GuestBanner } from "@/types/ordering";
import { decodeEntryRequest, loadOrderPage, type OrderPage } from "./menu";
import { TEST_COOKIE, findTestPass } from "./test-orders";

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
    return tenant && menu ? { tenant, menu, menus: {}, entry: { storeId: "demo", storeCode: "demo", table: null }, ordering: { mode: "order", open: true }, needsStoreChoice: false, landing: "menu", staleChoice: false, staleTable: false, look: { brand: null, baseTheme: tenant.theme } } : null;
  }
  const jar = await cookies();
  const request = decodeEntryRequest(jar.get(ENTRY_COOKIE)?.value);
  const page = await loadOrderPage(getDb(), merchantSlug, request);
  const testToken = jar.get(TEST_COOKIE)?.value;
  return page && testToken ? withTestMode(page, testToken) : page;
});

/**
 * The page in test mode (ADR-058). With a valid pass for this store, every mode is paid at the counter
 * and the store takes orders whatever its hours, as placement does for a test order. Otherwise the page
 * says test mode has ended and the server refuses the order, so a test is never placed as a real order.
 */
async function withTestMode(page: OrderPage, token: string): Promise<OrderPage> {
  const pass = await findTestPass(getDb(), page.tenant.id, token);
  if (!pass || pass.storeId !== page.entry.storeId) return { ...page, tenant: { ...page.tenant, testMode: "ended" } };
  const guestPayment = Object.fromEntries(page.tenant.serviceModes.map((mode) => [mode, "counter" as const]));
  return {
    ...page,
    // No contact is asked: a test order keeps no number and earns no points.
    tenant: { ...page.tenant, testMode: "on", guestPayment, contact: { ...page.tenant.contact, nameRequired: false, phoneRequired: false } },
    ordering: page.tenant.serviceModes.length ? { mode: "order", open: true } : page.ordering,
  };
}

/** Promo banners running now at the page's store (ADR-039); the demo menu without a database has none. */
export async function getGuestBanners(page: OrderPage): Promise<GuestBanner[]> {
  if (!process.env.DATABASE_URL && process.env.NODE_ENV !== "production") return [];
  return loadGuestBanners(getDb(), page.tenant.id, page.entry.storeId);
}
