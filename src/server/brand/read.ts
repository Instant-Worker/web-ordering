import { sql, type Kysely, type Transaction } from "kysely";
import { DEFAULT_BRAND_COLORS, brandPalette, isDisplayFont, type BrandColors, type BrandPalette, type DisplayFont } from "@/lib/brand/palette";
import type { DB } from "@/server/db/types";

/**
 * Reads a merchant's brands (ADR-023, ADR-049). Kept free of `server-only` and image code so Servana
 * Counter's API modules, which run under plain Node in tests, can import it.
 */

type Db = Kysely<DB> | Transaction<DB>;

export interface Brand {
  merchantId: string;
  /** Null for the merchant's main brand (`merchant_brand`); the `brands` row id for any other brand. */
  brandId: string | null;
  /** What guests, staff and receipts see: the brand name, or the merchant's name without one. */
  name: string;
  /** The brand name as saved; null follows the merchant name (main brand only). */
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
  /** 0 until the merchant saves its main brand. */
  version: number;
  /** False when the merchant has no brand row yet, so older colour settings still apply. */
  stored: boolean;
  /** True when the store's own colours (ADR-118) replace at least one of the brand's. */
  colorsFromStore: boolean;
  /** The theme template the brand was published with (U14); `kustom` with no overrides for a brand that never chose one. */
  theme?: { key: string; templateVersion: number; overrides: unknown };
}

/** The columns `merchant_brand` and `brands` share; null where the main brand has no row yet. */
interface BrandRow {
  brand_name: string | null;
  tagline: string | null;
  primary_color: string | null;
  secondary_color: string | null;
  accent_color: string | null;
  display_font: string | null;
  logo_url: string | null;
  mark_url: string | null;
  receipt_logo_url: string | null;
  guest_salutation: string | null;
  receipt_header: string | null;
  instagram: string | null;
  tiktok: string | null;
  whatsapp: string | null;
  website_url: string | null;
  maps_url: string | null;
  version: number | null;
  theme_key: string | null;
  theme_template_version: number | null;
  theme_overrides: unknown;
}

function toBrand(merchantId: string, merchantName: string, brandId: string | null, row: BrandRow): Brand {
  const colors: BrandColors = {
    primary: row.primary_color ?? DEFAULT_BRAND_COLORS.primary,
    secondary: row.secondary_color ?? DEFAULT_BRAND_COLORS.secondary,
    accent: row.accent_color ?? DEFAULT_BRAND_COLORS.accent,
  };
  return {
    merchantId,
    brandId,
    name: row.brand_name ?? merchantName,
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
    colorsFromStore: false,
    theme: { key: row.theme_key ?? "kustom", templateVersion: row.theme_template_version ?? 1, overrides: row.theme_overrides ?? {} },
  };
}

/** The selectable brand columns of a table aliased `b`. */
const brandColumns = [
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
  "b.theme_key",
  "b.theme_template_version",
  "b.theme_overrides",
] as const;

/**
 * The merchant's main brand, or with `brandId` one of its other brands. Null when the merchant does not
 * exist or the brand is not this merchant's.
 */
export async function getBrand(db: Db, merchantId: string, brandId: string | null = null): Promise<Brand | null> {
  if (brandId !== null) {
    const row = await db
      .selectFrom("brands as b")
      .innerJoin("merchants as m", "m.id", "b.merchant_id")
      .select(["b.id", "m.name as merchant_name", ...brandColumns])
      .where("b.id", "=", brandId)
      .where("b.merchant_id", "=", merchantId)
      .where("m.deleted_at", "is", null)
      .executeTakeFirst();
    return row ? toBrand(merchantId, row.merchant_name, row.id, row) : null;
  }
  const row = await db
    .selectFrom("merchants as m")
    .leftJoin("merchant_brand as b", "b.merchant_id", "m.id")
    .select(["m.id", "m.name as merchant_name", ...brandColumns])
    .where("m.id", "=", merchantId)
    .where("m.deleted_at", "is", null)
    .executeTakeFirst();
  return row ? toBrand(row.id, row.merchant_name, null, row) : null;
}

/** A store's own colours over its brand's, colour by colour (ADR-118); a store with none keeps the brand as it is. */
export function withStoreColors(brand: Brand, own: Partial<BrandColors>): Brand {
  const colors: BrandColors = {
    primary: own.primary ?? brand.colors.primary,
    secondary: own.secondary ?? brand.colors.secondary,
    accent: own.accent ?? brand.colors.accent,
  };
  if (colors.primary === brand.colors.primary && colors.secondary === brand.colors.secondary && colors.accent === brand.colors.accent) return brand;
  return { ...brand, colors, palette: brandPalette(colors), colorsFromStore: true };
}

/**
 * The brand a store wears: the brand it is paired with, else the merchant's main brand, with the store's
 * own colours on top where it has set any (ADR-118). A null store (the merchant's link before a store is
 * picked) wears the main brand.
 */
export async function getStoreBrand(db: Db, merchantId: string, storeId: string | null): Promise<Brand | null> {
  if (storeId === null) return getBrand(db, merchantId);
  const store = await db
    .selectFrom("stores")
    .select(["brand_id", "brand_primary_color", "brand_secondary_color", "brand_accent_color"])
    .where("id", "=", storeId)
    .where("merchant_id", "=", merchantId)
    .executeTakeFirst();
  const brand = await getBrand(db, merchantId, store?.brand_id ?? null);
  if (!brand || !store) return brand;
  return withStoreColors(brand, {
    primary: store.brand_primary_color ?? undefined,
    secondary: store.brand_secondary_color ?? undefined,
    accent: store.brand_accent_color ?? undefined,
  });
}

/**
 * Every brand of the merchant: the main brand first, then the others by name. Empty for an unknown
 * merchant. A caller that already read the main brand passes it as `known`, so it is not read again.
 */
export async function listBrands(db: Db, merchantId: string, known: Brand | null = null): Promise<Brand[]> {
  const reuse = known !== null && known.merchantId === merchantId && known.brandId === null;
  const [main, rows] = await Promise.all([
    reuse ? known : getBrand(db, merchantId),
    db
      .selectFrom("brands as b")
      .select(["b.id", ...brandColumns])
      .where("b.merchant_id", "=", merchantId)
      .orderBy(sql`lower(b.brand_name)`)
      .orderBy("b.id")
      .execute(),
  ]);
  if (!main) return [];
  return [main, ...rows.map((row) => toBrand(merchantId, main.name, row.id, row))];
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
