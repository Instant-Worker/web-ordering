import "server-only";
import type { Kysely } from "kysely";
import { brandCssVars, displayFontVar } from "@/lib/brand/palette";
import { listBrands, type Brand } from "@/server/brand/read";
import { brandThemeVars } from "@/server/brand/theme-vars";
import type { DB } from "@/server/db/types";
import type { TenantTheme } from "@/types/ordering";
import { guestColors } from "./menu";
import type { GuestStore } from "./stores";

/** One brand on the merchant link's brand picker (ADR-049). */
export interface GuestBrandOption {
  /** In `?brand=`: "main" for the main brand, else the brand's id. */
  key: string;
  brandId: string | null;
  name: string;
  tagline: string | null;
  markUrl: string | null;
  /** The brand's stores the next page lists, whatever their state. */
  storeCount: number;
  /** The brand's guest colours and font, the same variables the layout sets for its stores. */
  style: Record<string, string>;
}

export const brandKey = (brandId: string | null) => brandId ?? "main";

/**
 * The merchant's brands and the theme from settings their guest colours sit on. `look` is what the guest
 * page already read (`OrderPage.look`): its theme is reused and, when it wears the main brand, so is that
 * brand, so the page reads neither twice. Only the other brands are read here then.
 */
export async function loadGuestBrands(
  db: Kysely<DB>,
  merchantId: string,
  look: { brand: Brand | null; baseTheme: TenantTheme },
): Promise<{ brands: Brand[]; baseTheme: TenantTheme }> {
  return { brands: await listBrands(db, merchantId, look.brand), baseTheme: look.baseTheme };
}

/** The guest look of one brand, as `loadOrderPage` sets it for that brand's stores. */
export function guestBrandStyle(brand: Brand, baseTheme: TenantTheme): Record<string, string> {
  const { palette, theme } = guestColors(brand, baseTheme);
  return {
    "--tenant-primary": theme.primary,
    "--tenant-primary-strong": theme.primaryStrong,
    "--tenant-accent": theme.accent,
    ...brandCssVars(palette),
    ...displayFontVar(brand.displayFont),
    ...brandThemeVars(brand),
  };
}

/**
 * The brands a guest chooses between on the merchant's link: those with at least one store guests can
 * order at (any state but the e-menu, the same `state` the store picker shows). Empty unless there are
 * two or more, so a merchant with one brand keeps the plain store picker.
 */
export function guestBrandChoice(brands: Brand[], stores: GuestStore[], baseTheme: TenantTheme): GuestBrandOption[] {
  const options = brands
    .filter((brand) => stores.some((store) => store.brandId === brand.brandId && store.state !== "menu"))
    .map((brand) => ({
      key: brandKey(brand.brandId),
      brandId: brand.brandId,
      name: brand.name,
      tagline: brand.tagline,
      markUrl: brand.markUrl ?? brand.logoUrl,
      storeCount: stores.filter((store) => store.brandId === brand.brandId).length,
      style: guestBrandStyle(brand, baseTheme),
    }));
  return options.length >= 2 ? options : [];
}
