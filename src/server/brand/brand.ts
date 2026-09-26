import "server-only";
import { randomUUID } from "node:crypto";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { DEFAULT_BRAND_COLORS, brandPalette, isDisplayFont, normalizeHex, type BrandColors, type BrandPalette, type DisplayFont } from "@/lib/brand/palette";
import { audit, type Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import type { ObjectStorage } from "@/server/storage/object-storage";
import { StoreAccessError, accessibleStoreIds, lockStore } from "@/server/stores/access";
import { processBrandImage, type BrandImageKind } from "./images";

/** A merchant's brand as every surface reads it (ADR-023). */

export class BrandError extends Error {}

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

// ---------------------------------------------------------------- input

export interface BrandInput {
  brandName: string | null;
  tagline: string | null;
  colors: BrandColors;
  displayFont: DisplayFont;
  guestSalutation: string | null;
  receiptHeader: string | null;
  instagram: string | null;
  tiktok: string | null;
  whatsapp: string | null;
  websiteUrl: string | null;
  mapsUrl: string | null;
}

const blank = (value: string | undefined | null) => {
  const trimmed = (value ?? "").trim();
  return trimmed === "" ? null : trimmed;
};

function text(value: string | undefined, max: number, label: string): string | null {
  const v = blank(value)?.replace(/\s+/g, " ") ?? null;
  if (v && v.length > max) throw new BrandError(`${label} paling panjang ${max} karakter.`);
  return v;
}

function color(value: string | undefined, label: string): string {
  const hex = normalizeHex(value ?? "");
  if (!hex) throw new BrandError(`${label} harus kode warna seperti #1f5c4b.`);
  return hex;
}

/** Accepts `@name`, `name` or a profile link and keeps only the handle. */
export function parseHandle(value: string | undefined, site: "instagram" | "tiktok"): string | null {
  let v = blank(value);
  if (!v) return null;
  const host = site === "instagram" ? /^(https?:\/\/)?(www\.)?instagram\.com\//i : /^(https?:\/\/)?(www\.)?tiktok\.com\//i;
  v = v.replace(host, "").replace(/^@/, "").replace(/[/?#].*$/, "");
  const pattern = site === "instagram" ? /^[A-Za-z0-9._]{1,30}$/ : /^[A-Za-z0-9._]{2,24}$/;
  if (!pattern.test(v)) {
    throw new BrandError(site === "instagram" ? "Akun Instagram tidak valid. Contoh: @nostrocafe" : "Akun TikTok tidak valid. Contoh: @nostrocafe");
  }
  return v;
}

/** Indonesian WhatsApp number as 62…, from 08…, +62… or 62…, spaces and dashes allowed. */
export function parseWhatsapp(value: string | undefined): string | null {
  const v = blank(value);
  if (!v) return null;
  let digits = v.replace(/[\s\-().]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  if (digits.startsWith("0")) digits = `62${digits.slice(1)}`;
  if (!/^62[0-9]{8,13}$/.test(digits)) throw new BrandError("Nomor WhatsApp tidak valid. Contoh: 0812 3456 7890.");
  return digits;
}

/** An https link; a bare domain gets https:// in front, and http:// is refused. */
export function parseLink(value: string | undefined, max: number, label: string): string | null {
  let v = blank(value);
  if (!v) return null;
  if (/^http:\/\//i.test(v)) throw new BrandError(`${label} harus memakai https://.`);
  if (!/^https:\/\//i.test(v)) v = `https://${v}`;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    throw new BrandError(`${label} bukan link yang valid.`);
  }
  if (url.protocol !== "https:" || !url.hostname.includes(".") || /\s/.test(v)) throw new BrandError(`${label} bukan link yang valid.`);
  if (v.length > max) throw new BrandError(`${label} terlalu panjang.`);
  return v;
}

export function parseBrandInput(form: Record<string, string | undefined>): BrandInput {
  const font = form.displayFont ?? "classic";
  if (!isDisplayFont(font)) throw new BrandError("Pilih salah satu font judul.");
  const brandName = text(form.brandName, 60, "Nama brand");
  return {
    brandName,
    tagline: text(form.tagline, 120, "Tagline"),
    colors: {
      primary: color(form.primaryColor, "Warna utama"),
      secondary: color(form.secondaryColor, "Warna kedua"),
      accent: color(form.accentColor, "Warna aksen"),
    },
    displayFont: font,
    guestSalutation: text(form.guestSalutation, 20, "Sapaan"),
    receiptHeader: blank(form.receiptHeader)
      ? (() => {
          const header = (form.receiptHeader ?? "").trim().replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n");
          if (header.length > 200) throw new BrandError("Kepala struk paling panjang 200 karakter.");
          return header;
        })()
      : null,
    instagram: parseHandle(form.instagram, "instagram"),
    tiktok: parseHandle(form.tiktok, "tiktok"),
    whatsapp: parseWhatsapp(form.whatsapp),
    websiteUrl: parseLink(form.websiteUrl, 200, "Situs web"),
    mapsUrl: parseLink(form.mapsUrl, 300, "Link Google Maps"),
  };
}

// ---------------------------------------------------------------- saving

/** The brand is one for every store, so staff limited to some stores cannot change it. */
async function lockBrand(trx: Transaction<DB>, actor: Actor) {
  if (await accessibleStoreIds(trx, actor.merchantId, actor.membershipId)) {
    throw new BrandError("Akun Anda hanya mengelola toko tertentu, jadi tidak bisa mengubah brand semua toko.");
  }
  await trx.insertInto("merchant_brand").values({ merchant_id: actor.merchantId }).onConflict((oc) => oc.doNothing()).execute();
  return trx.selectFrom("merchant_brand").selectAll().where("merchant_id", "=", actor.merchantId).forUpdate().executeTakeFirstOrThrow();
}

/**
 * Saves the brand. `expectedVersion` is the version the form was loaded with (0 for a merchant that never
 * saved one); a save after someone else's is refused instead of overwriting it.
 */
export async function saveBrand(db: Kysely<DB>, actor: Actor, input: BrandInput, expectedVersion: number): Promise<number> {
  return db.transaction().execute(async (trx) => {
    const current = await lockBrand(trx, actor);
    if (current.version !== expectedVersion) {
      throw new BrandError("Brand baru saja diubah orang lain. Muat ulang halaman untuk melihat perubahannya.");
    }
    const values = {
      brand_name: input.brandName,
      tagline: input.tagline,
      primary_color: input.colors.primary,
      secondary_color: input.colors.secondary,
      accent_color: input.colors.accent,
      display_font: input.displayFont,
      guest_salutation: input.guestSalutation,
      receipt_header: input.receiptHeader,
      instagram: input.instagram,
      tiktok: input.tiktok,
      whatsapp: input.whatsapp,
      website_url: input.websiteUrl,
      maps_url: input.mapsUrl,
    };
    const version = current.version + 1;
    await trx
      .updateTable("merchant_brand")
      .set({ ...values, version, updated_at: new Date() })
      .where("merchant_id", "=", actor.merchantId)
      .execute();
    const old = Object.fromEntries(Object.keys(values).map((key) => [key, current[key as keyof typeof values]]));
    await audit(trx, actor, "merchant_brand", actor.merchantId, current.version === 0 ? undefined : old, values);
    return version;
  });
}

// ---------------------------------------------------------------- images

const COLUMNS = {
  logo: { url: "logo_url", key: "logo_key" },
  mark: { url: "mark_url", key: "mark_key" },
  receipt: { url: "receipt_logo_url", key: "receipt_logo_key" },
} as const;

export type BrandImageSlot = keyof typeof COLUMNS;

export function isBrandImageSlot(value: string): value is BrandImageSlot {
  return Object.hasOwn(COLUMNS, value);
}

/** A file nothing points to costs storage, not correctness, so it is logged rather than shown to staff. */
function warnOrphan(key: string, error: unknown) {
  console.warn("brand image left in storage", { key, error: error instanceof Error ? error.message : String(error) });
}

async function storeImage(storage: ObjectStorage, prefix: string, file: Uint8Array, kind: BrandImageKind) {
  const image = await processBrandImage(file, kind);
  const key = `${prefix}/${randomUUID()}.${image.extension}`;
  await storage.put(key, image.body, image.contentType);
  return { key, url: storage.publicUrl(key), image };
}

/**
 * Replaces one brand image, or removes it when `file` is null. The new file is stored before the row
 * changes and the old one is deleted only after the change is committed, so a failure never leaves the
 * brand pointing at a missing file.
 */
export async function setBrandImage(
  db: Kysely<DB>,
  storage: ObjectStorage,
  actor: Actor,
  slot: BrandImageSlot,
  file: Uint8Array | null,
): Promise<void> {
  const stored = file ? await storeImage(storage, `merchants/${actor.merchantId}/brand`, file, slot) : null;
  let oldKey: string | null = null;
  try {
    await db.transaction().execute(async (trx) => {
      const current = await lockBrand(trx, actor);
      const columns = COLUMNS[slot];
      oldKey = current[columns.key];
      await trx
        .updateTable("merchant_brand")
        .set({ [columns.url]: stored?.url ?? null, [columns.key]: stored?.key ?? null, updated_at: new Date() })
        .where("merchant_id", "=", actor.merchantId)
        .execute();
      await audit(trx, actor, "merchant_brand", actor.merchantId, { [columns.url]: current[columns.url] }, {
        [columns.url]: stored?.url ?? null,
        width: stored?.image.width,
        height: stored?.image.height,
      });
    });
  } catch (error) {
    if (stored) await storage.delete(stored.key).catch((cleanup) => warnOrphan(stored.key, cleanup));
    throw error;
  }
  const replaced = oldKey as string | null;
  if (replaced) await storage.delete(replaced).catch((cleanup) => warnOrphan(replaced, cleanup));
}

/** Replaces or removes a store's cover photo. Staff limited to some stores can change only theirs. */
export async function setStoreCover(
  db: Kysely<DB>,
  storage: ObjectStorage,
  actor: Actor,
  storeId: string,
  file: Uint8Array | null,
): Promise<void> {
  if (!isUuid(storeId)) throw new BrandError("Toko tidak ditemukan.");
  const stored = file ? await storeImage(storage, `merchants/${actor.merchantId}/stores/${storeId}`, file, "cover") : null;
  let oldKey: string | null = null;
  try {
    await db.transaction().execute(async (trx) => {
      let store;
      try {
        store = await lockStore(trx, actor, storeId);
      } catch (error) {
        if (error instanceof StoreAccessError) throw new BrandError("Toko tidak ditemukan.");
        throw error;
      }
      oldKey = store.cover_key;
      await trx
        .updateTable("stores")
        .set({ cover_url: stored?.url ?? null, cover_key: stored?.key ?? null, updated_at: new Date() })
        .where("id", "=", storeId)
        .execute();
      await audit(trx, actor, "stores", storeId, { cover_url: store.cover_url }, { cover_url: stored?.url ?? null });
    });
  } catch (error) {
    if (stored) await storage.delete(stored.key).catch((cleanup) => warnOrphan(stored.key, cleanup));
    throw error;
  }
  const replaced = oldKey as string | null;
  if (replaced) await storage.delete(replaced).catch((cleanup) => warnOrphan(replaced, cleanup));
}
