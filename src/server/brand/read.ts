import type { Kysely, Transaction } from "kysely";
import { DEFAULT_BRAND_COLORS, brandPalette, isDisplayFont, type BrandColors, type BrandPalette, type DisplayFont } from "@/lib/brand/palette";
import type { DB } from "@/server/db/types";

/**
 * Reads a merchant's brand (ADR-023). Kept free of `server-only` and image code so Servana Counter's
 * API modules, which run under plain Node in tests, can import it.
 */

type Db = Kysely<DB> | Transaction<DB>;

export interface Brand {
  merchantId: string;
  /** What guests, staff and receipts see: the brand name, or the merchant's name without one. */
  name: string;
  /** The brand name as saved; null follows the merchant name. */
  customName: string | null;
  tagline: string | null;
  colors: BrandColors;
  palette: BrandPalette;
  displayFont: DisplayFont;
  logoUrl: string | null;
  markUrl: string | null;
  receiptLogoUrl: string | null;
  guestSalutation: string | null;
  receiptHeader: string | null;
  instagram: string | null;
  tiktok: string | null;
  whatsapp: string | null;
  websiteUrl: string | null;
  mapsUrl: string | null;
  /** 0 until the merchant saves a brand. */
  version: number;
  /** False when the merchant has no brand row yet, so older colour settings still apply. */
  stored: boolean;
}

export async function getBrand(db: Db, merchantId: string): Promise<Brand | null> {
  const row = await db
    .selectFrom("merchants as m")
    .leftJoin("merchant_brand as b", "b.merchant_id", "m.id")
    .select([
      "m.id",
      "m.name as merchant_name",
      "b.brand_name",
      "b.tagline",
      "b.primary_color",
      "b.secondary_color",
      "b.accent_color",
      "b.display_font",
      "b.logo_url",
      "b.mark_url",
      "b.receipt_logo_url",
      "b.guest_salutation",
      "b.receipt_header",
      "b.instagram",
      "b.tiktok",
      "b.whatsapp",
      "b.website_url",
      "b.maps_url",
      "b.version",
    ])
    .where("m.id", "=", merchantId)
    .where("m.deleted_at", "is", null)
    .executeTakeFirst();
  if (!row) return null;
  const colors: BrandColors = {
    primary: row.primary_color ?? DEFAULT_BRAND_COLORS.primary,
    secondary: row.secondary_color ?? DEFAULT_BRAND_COLORS.secondary,
    accent: row.accent_color ?? DEFAULT_BRAND_COLORS.accent,
  };
  return {
    merchantId: row.id,
    name: row.brand_name ?? row.merchant_name,
    customName: row.brand_name,
    tagline: row.tagline,
    colors,
    palette: brandPalette(colors),
    displayFont: row.display_font && isDisplayFont(row.display_font) ? row.display_font : "classic",
    logoUrl: row.logo_url,
    markUrl: row.mark_url,
    receiptLogoUrl: row.receipt_logo_url,
    guestSalutation: row.guest_salutation,
    receiptHeader: row.receipt_header,
    instagram: row.instagram,
    tiktok: row.tiktok,
    whatsapp: row.whatsapp,
    websiteUrl: row.website_url,
    mapsUrl: row.maps_url,
    version: row.version ?? 0,
    stored: row.version !== null,
  };
}

/** The brand as Servana Counter receives it in `GET me` and the sync snapshot. */
export function brandForDevice(brand: Brand) {
  return {
    name: brand.name,
    tagline: brand.tagline,
    logoUrl: brand.logoUrl,
    markUrl: brand.markUrl,
    receiptLogoUrl: brand.receiptLogoUrl,
    receiptHeader: brand.receiptHeader,
    displayFont: brand.displayFont,
    palette: brand.palette,
    instagram: brand.instagram,
    tiktok: brand.tiktok,
    whatsapp: brand.whatsapp,
    websiteUrl: brand.websiteUrl,
    mapsUrl: brand.mapsUrl,
  };
}

