import "server-only";
import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Selectable, type Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { isDisplayFont, normalizeHex, type BrandColors, type DisplayFont } from "@/lib/brand/palette";
import { audit, type Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import type { ObjectStorage } from "@/server/storage/object-storage";
import { StoreAccessError, accessibleStoreIds, lockStore } from "@/server/stores/access";
import { keepBrandLogoRaster } from "@/server/receipts/template";
import { processBrandImage, type BrandImageKind } from "./images";
import { listBrands } from "./read";
import { captureServerMessage } from "@/server/telemetry/posthog";

/** Saving a merchant's brands and their images (ADR-023, ADR-049). Reading lives in `./read`. */

export { brandForDevice, getBrand, listBrands, type Brand } from "./read";

export class BrandError extends Error {}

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
    throw new BrandError(site === "instagram" ? "Akun Instagram tidak valid. Contoh: @namabrand" : "Akun TikTok tidak valid. Contoh: @namabrand");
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

const NOT_FOUND = "Brand tidak ditemukan.";

/** Brands are merchant-wide, so staff limited to some stores cannot change them. */
async function refuseLimitedStaff(trx: Transaction<DB>, actor: Actor) {
  if (await accessibleStoreIds(trx, actor.merchantId, actor.membershipId)) {
    throw new BrandError("Akun Anda hanya mengelola toko tertentu, jadi tidak bisa mengubah brand semua toko.");
  }
}

/** Locks the main brand (`brandId` null, its row created on first use) or one of the merchant's other brands. */
export async function lockBrand(trx: Transaction<DB>, actor: Actor, brandId: string | null) {
  await refuseLimitedStaff(trx, actor);
  if (brandId === null) {
    await trx.insertInto("merchant_brand").values({ merchant_id: actor.merchantId }).onConflict((oc) => oc.doNothing()).execute();
    return trx.selectFrom("merchant_brand").selectAll().where("merchant_id", "=", actor.merchantId).forUpdate().executeTakeFirstOrThrow();
  }
  if (!isUuid(brandId)) throw new BrandError(NOT_FOUND);
  const row = await trx.selectFrom("brands").selectAll().where("id", "=", brandId).where("merchant_id", "=", actor.merchantId).forUpdate().executeTakeFirst();
  if (!row) throw new BrandError(NOT_FOUND);
  return row;
}

/** Columns both brand tables share; `brand_name` may be null only on the main brand. */
type BrandValues = Partial<Omit<Selectable<DB["brands"]>, "id" | "merchant_id" | "created_at" | "updated_at" | "brand_name">> & {
  brand_name?: string | null;
};

async function updateBrandRow(trx: Transaction<DB>, actor: Actor, brandId: string | null, values: BrandValues) {
  if (brandId === null) {
    await trx.updateTable("merchant_brand").set({ ...values, updated_at: new Date() }).where("merchant_id", "=", actor.merchantId).execute();
    return;
  }
  const { brand_name: name, ...rest } = values;
  if (name === null) throw new BrandError("Nama brand wajib diisi.");
  await trx
    .updateTable("brands")
    .set({ ...rest, ...(name === undefined ? {} : { brand_name: name }), updated_at: new Date() })
    .where("id", "=", brandId)
    .where("merchant_id", "=", actor.merchantId)
    .execute();
}

const auditTarget = (actor: Actor, brandId: string | null) =>
  brandId === null ? (["merchant_brand", actor.merchantId] as const) : (["brands", brandId] as const);

/**
 * Guests choose between brands by the name they see, so no two of a merchant's brands may show the same
 * one. The main brand shows the merchant's name when it has none of its own.
 */
async function refuseTakenName(trx: Transaction<DB>, merchantId: string, name: string, ownBrand: { brandId: string | null } | "new") {
  const taken = (await listBrands(trx, merchantId)).some(
    (brand) => (ownBrand === "new" || brand.brandId !== ownBrand.brandId) && brand.name.trim().toLowerCase() === name.trim().toLowerCase(),
  );
  if (taken) throw new BrandError(`Nama "${name}" sudah dipakai brand lain di merchant ini.`);
}

/**
 * Every write that can change a brand's shown name runs one at a time per merchant, so the check in
 * refuseTakenName sees the other writer's name (#146). The main brand (merchant_brand) and the others
 * (brands) are two tables, so no row lock covers both. Migration 0061's triggers take the same lock and
 * refuse a duplicate in the database too.
 */
async function lockBrandNames(trx: Transaction<DB>, merchantId: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`brand_names:${merchantId}`}, 0))`.execute(trx);
}

/** brands_merchant_name between extra brands (0040); brand_name_taken against the main brand (0061). */
function isNameConflict(error: unknown) {
  const pg = error as { code?: string; constraint?: string };
  return pg.code === "23505" && (pg.constraint === "brands_merchant_name" || pg.constraint === "brand_name_taken");
}

/**
 * Saves the main brand (`brandId` null) or another brand. `expectedVersion` is the version the form was
 * loaded with (0 for a main brand never saved); a save after someone else's is refused instead of
 * overwriting it.
 */
export async function saveBrand(
  db: Kysely<DB>,
  actor: Actor,
  input: BrandInput,
  expectedVersion: number,
  brandId: string | null = null,
): Promise<number> {
  if (brandId !== null && !input.brandName) throw new BrandError("Nama brand wajib diisi.");
  try {
    return await db.transaction().execute(async (trx) => {
      await lockBrandNames(trx, actor.merchantId);
      const current = await lockBrand(trx, actor, brandId);
      if (current.version !== expectedVersion) {
        throw new BrandError("Brand baru saja diubah orang lain. Muat ulang halaman untuk melihat perubahannya.");
      }
      const merchantName = async () => (await trx.selectFrom("merchants").select("name").where("id", "=", actor.merchantId).executeTakeFirstOrThrow()).name;
      const shownName = input.brandName ?? (await merchantName());
      const shownBefore = current.brand_name ?? (await merchantName());
      // Only a changed shown name is checked: a duplicate saved before the check existed must not lock its
      // brand's other fields (#146). Renaming it away is checked. The trigger in migration 0064 applies the
      // same rule in the database; change the two together.
      if (shownName.trim().toLowerCase() !== shownBefore.trim().toLowerCase()) await refuseTakenName(trx, actor.merchantId, shownName, { brandId });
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
      await updateBrandRow(trx, actor, brandId, { ...values, version });
      const old = Object.fromEntries(Object.keys(values).map((key) => [key, current[key as keyof typeof values]]));
      const [table, recordId] = auditTarget(actor, brandId);
      await audit(trx, actor, table, recordId, current.version === 0 ? undefined : old, values);
      return version;
    });
  } catch (error) {
    if (isNameConflict(error)) {
      // An empty main brand name shows the merchant name, which the form does not hold here.
      throw new BrandError(input.brandName ? `Nama "${input.brandName}" sudah dipakai brand lain di merchant ini.` : "Nama merchant sudah dipakai brand lain di merchant ini.");
    }
    throw error;
  }
}

/** Adds a brand with only its name; colours start neutral and are set on its own page. Returns its id. */
export async function createBrand(db: Kysely<DB>, actor: Actor, rawName: string | undefined): Promise<string> {
  const name = text(rawName, 60, "Nama brand");
  if (!name) throw new BrandError("Nama brand wajib diisi.");
  try {
    return await db.transaction().execute(async (trx) => {
      await refuseLimitedStaff(trx, actor);
      await lockBrandNames(trx, actor.merchantId);
      await refuseTakenName(trx, actor.merchantId, name, "new");
      const { id } = await trx.insertInto("brands").values({ merchant_id: actor.merchantId, brand_name: name }).returning("id").executeTakeFirstOrThrow();
      await audit(trx, actor, "brands", id, undefined, { brand_name: name });
      return id;
    });
  } catch (error) {
    if (isNameConflict(error)) throw new BrandError(`Nama "${name}" sudah dipakai brand lain di merchant ini.`);
    throw error;
  }
}

/**
 * Deletes one of the merchant's other brands. Refused while a store still wears it, so no store silently
 * changes look; the main brand cannot be deleted. Its images are removed after the delete is committed.
 */
export async function deleteBrand(db: Kysely<DB>, storage: ObjectStorage | null, actor: Actor, brandId: string): Promise<void> {
  const keys = await db.transaction().execute(async (trx) => {
    const current = await lockBrand(trx, actor, brandId);
    const stores = await trx
      .selectFrom("stores")
      .select("name")
      .where("merchant_id", "=", actor.merchantId)
      .where("brand_id", "=", brandId)
      .where("deleted_at", "is", null)
      .orderBy("name")
      .execute();
    if (stores.length) {
      throw new BrandError(`${current.brand_name} masih dipakai ${stores.map((s) => s.name).join(", ")}. Pindahkan toko itu ke brand lain dulu.`);
    }
    // Deleted stores are not listed anywhere; they go back to the main brand.
    await trx.updateTable("stores").set({ brand_id: null }).where("merchant_id", "=", actor.merchantId).where("brand_id", "=", brandId).execute();
    if (current.receipt_logo_url) {
      await trx
        .deleteFrom("receipt_images")
        .where("merchant_id", "=", actor.merchantId)
        .where("source", "=", "brand")
        .where("source_url", "=", current.receipt_logo_url)
        .execute();
    }
    await trx.deleteFrom("brands").where("id", "=", brandId).where("merchant_id", "=", actor.merchantId).execute();
    await audit(trx, actor, "brands", brandId, { brand_name: current.brand_name, primary_color: current.primary_color }, undefined);
    return [current.logo_key, current.mark_key, current.receipt_logo_key].filter((key): key is string => key !== null);
  });
  for (const key of keys) {
    if (storage) await storage.delete(key).catch((cleanup) => warnOrphan(key, cleanup));
    else warnOrphan(key, new Error("object storage is not configured"));
  }
}

/** Which brand each of the merchant's stores wears (null: the main brand), by store id. */
export async function storeBrandIds(db: Kysely<DB>, merchantId: string): Promise<Map<string, string | null>> {
  const rows = await db.selectFrom("stores").select(["id", "brand_id"]).where("merchant_id", "=", merchantId).where("deleted_at", "is", null).execute();
  return new Map(rows.map((row) => [row.id, row.brand_id]));
}

/** Which brand each store wears, from the Studio form: `store:<id>` = "main" or a brand id. */
export function parseStoreBrands(form: Record<string, string | undefined>): { storeId: string; brandId: string | null }[] {
  const pairs: { storeId: string; brandId: string | null }[] = [];
  for (const [key, value] of Object.entries(form)) {
    if (!key.startsWith("store:")) continue;
    const storeId = key.slice("store:".length);
    if (!isUuid(storeId)) throw new BrandError("Toko tidak ditemukan.");
    if (value !== "main" && !(value && isUuid(value))) throw new BrandError(NOT_FOUND);
    pairs.push({ storeId, brandId: value === "main" ? null : value });
  }
  if (!pairs.length) throw new BrandError("Tidak ada toko untuk disimpan.");
  return pairs;
}

/**
 * Pairs stores with brands in one transaction: every store and every brand must be the merchant's own,
 * or nothing changes. Returns how many stores changed brand.
 */
export async function setStoreBrands(db: Kysely<DB>, actor: Actor, pairs: { storeId: string; brandId: string | null }[]): Promise<number> {
  return db.transaction().execute(async (trx) => {
    await refuseLimitedStaff(trx, actor);
    const brandIds = new Set(
      (await trx.selectFrom("brands").select("id").where("merchant_id", "=", actor.merchantId).forShare().execute()).map((row) => row.id),
    );
    const stores = await trx
      .selectFrom("stores")
      .select(["id", "brand_id"])
      .where("merchant_id", "=", actor.merchantId)
      .where("deleted_at", "is", null)
      .where("id", "in", pairs.map((pair) => pair.storeId))
      .forUpdate()
      .execute();
    let changed = 0;
    for (const pair of pairs) {
      const store = stores.find((row) => row.id === pair.storeId);
      if (!store) throw new BrandError("Toko tidak ditemukan.");
      if (pair.brandId !== null && !brandIds.has(pair.brandId)) throw new BrandError(NOT_FOUND);
      if (store.brand_id === pair.brandId) continue;
      await trx.updateTable("stores").set({ brand_id: pair.brandId, updated_at: new Date() }).where("id", "=", store.id).where("merchant_id", "=", actor.merchantId).execute();
      await audit(trx, actor, "stores", store.id, { brand_id: store.brand_id }, { brand_id: pair.brandId });
      changed += 1;
    }
    return changed;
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
  captureServerMessage("brand image left in storage", { service: "studio", tags: { storage_key: key }, extra: { error: error instanceof Error ? error.message : String(error) } });
}

async function storeImage(storage: ObjectStorage, prefix: string, file: Uint8Array, kind: BrandImageKind) {
  const image = await processBrandImage(file, kind);
  const key = `${prefix}/${randomUUID()}.${image.extension}`;
  await storage.put(key, image.body, image.contentType);
  return { key, url: storage.publicUrl(key), image };
}

/**
 * Replaces one image of the main brand (`brandId` null) or another brand, or removes it when `file` is
 * null. The new file is stored before the row changes and the old one is deleted only after the change
 * is committed, so a failure never leaves the brand pointing at a missing file.
 */
export async function setBrandImage(
  db: Kysely<DB>,
  storage: ObjectStorage,
  actor: Actor,
  slot: BrandImageSlot,
  file: Uint8Array | null,
  brandId: string | null = null,
): Promise<void> {
  // Checked before the id becomes part of a storage key.
  if (brandId !== null && !isUuid(brandId)) throw new BrandError(NOT_FOUND);
  const prefix = brandId === null ? `merchants/${actor.merchantId}/brand` : `merchants/${actor.merchantId}/brands/${brandId}`;
  const stored = file ? await storeImage(storage, prefix, file, slot) : null;
  let oldKey: string | null = null;
  try {
    await db.transaction().execute(async (trx) => {
      const current = await lockBrand(trx, actor, brandId);
      const columns = COLUMNS[slot];
      oldKey = current[columns.key];
      await updateBrandRow(trx, actor, brandId, { [columns.url]: stored?.url ?? null, [columns.key]: stored?.key ?? null });
      const [table, recordId] = auditTarget(actor, brandId);
      await audit(trx, actor, table, recordId, { [columns.url]: current[columns.url] }, {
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
  // Receipts print the logo from a kept raster (ADR-026); a failure here only leaves the logo off paper.
  if (slot === "receipt" && stored) {
    await keepBrandLogoRaster(db, actor.merchantId, stored.url, stored.image.body).catch((error) =>
      console.warn("receipt logo raster not kept", { merchantId: actor.merchantId, error: error instanceof Error ? error.message : String(error) }),
    );
  }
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
