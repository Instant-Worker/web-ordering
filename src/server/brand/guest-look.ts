import "server-only";
import type { Kysely } from "kysely";
import { DEFAULT_BRAND_COLORS, brandCssVars, brandPalette, displayFontVar } from "@/lib/brand/palette";
import type { DB } from "@/server/db/types";
import { readTheme } from "@/server/order/menu";
import type { TenantBrand, TenantTheme } from "@/types/ordering";
import { getBrand } from "./read";

/** How Servana Order dresses a merchant's pages: name, theme colours and brand, without a store's cover. */
export interface GuestLook {
  name: string;
  theme: TenantTheme;
  brand: Omit<TenantBrand, "coverUrl">;
}

/**
 * The merchant's look as guests get it, for Studio previews. It derives the theme and variables the
 * way `loadOrderPage` does; `tests/store-preview.test.ts` compares the two so they cannot drift.
 */
export async function getGuestLook(db: Kysely<DB>, merchantId: string): Promise<GuestLook | null> {
  const [brand, settings] = await Promise.all([
    getBrand(db, merchantId),
    db.selectFrom("merchant_settings").select("extra").where("merchant_id", "=", merchantId).executeTakeFirst(),
  ]);
  if (!brand) return null;
  const baseTheme = readTheme(settings?.extra);
  // A merchant without a saved brand keeps the colours it set earlier in settings.
  const palette = brand.stored
    ? brand.palette
    : brandPalette({ primary: baseTheme.primary, secondary: DEFAULT_BRAND_COLORS.secondary, accent: baseTheme.accent });
  // Guest buttons put white text on the primary, so they get the shade that reads at AA.
  const theme = brand.stored ? { ...baseTheme, primary: palette.primaryText, primaryStrong: palette.primaryStrong, accent: palette.accent } : baseTheme;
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
      cssVars: { ...brandCssVars(palette), ...displayFontVar(brand.displayFont) },
    },
  };
}
