import "server-only";
import type { Kysely } from "kysely";
import { brandCssVars, displayFontVar } from "@/lib/brand/palette";
import type { DB } from "@/server/db/types";
import { guestColors, readTheme } from "@/server/order/menu";
import type { TenantBrand, TenantTheme } from "@/types/ordering";
import { getStoreBrand } from "./read";
import { brandThemeVars } from "./theme-vars";

/** How Servana Order dresses a merchant's pages: name, theme colours and brand, without a store's cover. */
export interface GuestLook {
  name: string;
  theme: TenantTheme;
  brand: Omit<TenantBrand, "coverUrl">;
}

/**
 * The look guests get, for Studio previews: the merchant's, or with `storeId` the store's own brand and colours (ADR-119). It derives the theme and variables the
 * way `loadOrderPage` does; `tests/store-preview.test.ts` compares the two so they cannot drift.
 */
export async function getGuestLook(db: Kysely<DB>, merchantId: string, storeId: string | null = null): Promise<GuestLook | null> {
  const [brand, settings] = await Promise.all([
    getStoreBrand(db, merchantId, storeId),
    db.selectFrom("merchant_settings").select("extra").where("merchant_id", "=", merchantId).executeTakeFirst(),
  ]);
  if (!brand) return null;
  const baseTheme = readTheme(settings?.extra);
  const { palette, theme } = guestColors(brand, baseTheme);
  return {
    name: brand.name,
    theme,
    brand: {
      tagline: brand.tagline,
      logoUrl: brand.logoUrl,
      markUrl: brand.markUrl,
      displayFont: brand.displayFont,
      salutation: brand.guestSalutation,
      instagram: brand.instagram,
      tiktok: brand.tiktok,
      whatsapp: brand.whatsapp,
      websiteUrl: brand.websiteUrl,
      mapsUrl: brand.mapsUrl,
      cssVars: { ...brandCssVars(palette), ...displayFontVar(brand.displayFont), ...brandThemeVars(brand) },
    },
  };
}
