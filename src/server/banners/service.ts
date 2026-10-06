import "server-only";
import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { bannerPhase, localMinute, parseLocalDateTime, type BannerPhase } from "@/lib/banners/schedule";
import { audit, type Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import type { ObjectStorage } from "@/server/storage/object-storage";
import { accessibleStoreIds } from "@/server/stores/access";
import { captureServerMessage } from "@/server/telemetry/posthog";
import type { GuestBanner } from "@/types/ordering";
import { processBannerImage } from "./images";

/** Promo banners on the guest menu (#100, ADR-039): Studio saves them, Servana Order shows the running ones. */

export class BannerError extends Error {}

export const BANNER_NAME_MAX = 80;
const DEFAULT_ZONE = "Asia/Jakarta";

export type BannerLink = { kind: "dish" | "category"; id: string } | null;

export interface BannerInput {
  name: string;
  startsAt: string;
  endsAt: string | null;
  allStores: boolean;
  storeIds: string[];
  link: BannerLink;
  sortOrder: number;
  isActive: boolean;
}

/** What Studio lists: the stored phase, or "off" for a banner turned off before it ended. */
export type BannerStatus = BannerPhase | "off";

export interface BannerSummary extends BannerInput {
  id: string;
  imageUrl: string;
  imageWidth: number;
  imageHeight: number;
  /** The targeted stores' zone, or null when they span several (each store reads the times in its own). */
  timeZone: string | null;
  status: BannerStatus;
}

// ---------------------------------------------------------------- input

export interface BannerForm {
  name?: string;
  startsAt?: string;
  endsAt?: string;
  storeScope?: string;
  storeIds?: string[];
  link?: string;
  sortOrder?: string;
  isActive?: string;
}

/** Checks a Studio form; store and link ids are checked against the merchant when saving. */
export function parseBannerInput(form: BannerForm): BannerInput {
  const name = (form.name ?? "").trim().replace(/\s+/g, " ");
  if (!name) throw new BannerError("Isi nama banner.");
  if (name.length > BANNER_NAME_MAX) throw new BannerError(`Nama banner paling panjang ${BANNER_NAME_MAX} karakter.`);

  const startsAt = parseLocalDateTime(form.startsAt);
  if (!startsAt) throw new BannerError("Isi tanggal dan jam mulai.");
  const endsAt = form.endsAt?.trim() ? parseLocalDateTime(form.endsAt) : null;
  if (form.endsAt?.trim() && !endsAt) throw new BannerError("Tanggal selesai tidak valid.");
  if (endsAt && endsAt <= startsAt) throw new BannerError("Waktu selesai harus setelah waktu mulai.");

  const allStores = form.storeScope !== "selected";
  const storeIds = allStores ? [] : [...new Set(form.storeIds ?? [])];
  if (!allStores && storeIds.length === 0) throw new BannerError("Pilih minimal satu toko.");
  if (storeIds.some((id) => !isUuid(id))) throw new BannerError("Toko tidak ditemukan.");

  let link: BannerLink = null;
  const rawLink = form.link ?? "none";
  if (rawLink !== "none" && rawLink !== "") {
    const [kind, id] = rawLink.split(":");
    if ((kind !== "dish" && kind !== "category") || !id || !isUuid(id)) throw new BannerError("Tujuan banner tidak dikenal.");
    link = { kind, id };
  }

  const sortOrder = Number((form.sortOrder ?? "0").trim() || "0");
  if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 999) throw new BannerError("Urutan harus angka 0 sampai 999.");

  return { name, startsAt, endsAt, allStores, storeIds, link, sortOrder, isActive: form.isActive === "on" || form.isActive === "true" };
}

// ---------------------------------------------------------------- reading

const minuteOf = (column: "b.starts_at" | "b.ends_at") => sql<string | null>`to_char(${sql.ref(column)}, 'YYYY-MM-DD"T"HH24:MI')`;

function bannerQuery(db: Kysely<DB> | Transaction<DB>, merchantId: string) {
  return db
    .selectFrom("menu_banners as b")
    .select((eb) => [
      "b.id",
      "b.name",
      "b.image_url",
      "b.image_key",
      "b.image_width",
      "b.image_height",
      minuteOf("b.starts_at").as("starts_at"),
      minuteOf("b.ends_at").as("ends_at"),
      "b.all_stores",
      "b.link_dish_id",
      "b.link_category_id",
      "b.sort_order",
      "b.is_active",
      eb
        .selectFrom("menu_banner_stores as bs")
        .select((inner) => inner.fn.agg<string[]>("array_agg", ["bs.store_id"]).as("ids"))
        .whereRef("bs.banner_id", "=", "b.id")
        .as("store_ids"),
    ])
    .where("b.merchant_id", "=", merchantId)
    .orderBy("b.sort_order")
    .orderBy("b.created_at")
    .orderBy("b.id");
}

type BannerRow = Awaited<ReturnType<ReturnType<typeof bannerQuery>["execute"]>>[number];

async function storeZones(db: Kysely<DB> | Transaction<DB>, merchantId: string) {
  const rows = await db
    .selectFrom("stores")
    .select(["id", "timezone", "is_active"])
    .where("merchant_id", "=", merchantId)
    .where("deleted_at", "is", null)
    .orderBy("is_active", "desc")
    .orderBy("name")
    .execute();
  return rows;
}

function summarize(row: BannerRow, zones: { id: string; timezone: string }[], now: Date): BannerSummary {
  const storeIds = row.all_stores ? [] : [...(row.store_ids ?? [])];
  const targeted = row.all_stores ? zones : zones.filter((zone) => storeIds.includes(zone.id));
  const zoneNames = [...new Set(targeted.map((zone) => zone.timezone))];
  const startsAt = row.starts_at ?? "";
  // Stores in different zones reach the start at different instants: running anywhere counts as running.
  const phases = (zoneNames.length ? zoneNames : [DEFAULT_ZONE]).map((zone) => bannerPhase({ startsAt, endsAt: row.ends_at }, localMinute(now, zone)));
  const phase: BannerPhase = phases.includes("active") ? "active" : phases.includes("scheduled") ? "scheduled" : "ended";
  return {
    id: row.id,
    name: row.name,
    imageUrl: row.image_url,
    imageWidth: row.image_width,
    imageHeight: row.image_height,
    startsAt,
    endsAt: row.ends_at,
    allStores: row.all_stores,
    storeIds,
    link: row.link_dish_id ? { kind: "dish", id: row.link_dish_id } : row.link_category_id ? { kind: "category", id: row.link_category_id } : null,
    sortOrder: row.sort_order,
    isActive: row.is_active,
    timeZone: zoneNames.length === 1 ? zoneNames[0] : zoneNames.length ? null : DEFAULT_ZONE,
    status: phase === "ended" || row.is_active ? phase : "off",
  };
}

/** Whether staff limited to `reach` may see a banner: it runs at one of their stores. */
const touches = (banner: { allStores: boolean; storeIds: string[] }, reach: Set<string> | null) =>
  !reach || banner.allStores || banner.storeIds.some((id) => reach.has(id));

/** Whether they may change it: it runs only at their stores. */
const within = (banner: { allStores: boolean; storeIds: string[] }, reach: Set<string> | null) =>
  !reach || (!banner.allStores && banner.storeIds.every((id) => reach.has(id)));

/** The merchant's banners for Studio, in guest order; staff limited to some stores see those running there. */
export async function listBanners(db: Kysely<DB>, actor: Actor, now: Date = new Date()): Promise<(BannerSummary & { editable: boolean })[]> {
  const [rows, zones, reach] = await Promise.all([
    bannerQuery(db, actor.merchantId).execute(),
    storeZones(db, actor.merchantId),
    accessibleStoreIds(db, actor.merchantId, actor.membershipId),
  ]);
  return rows
    .map((row) => summarize(row, zones, now))
    .filter((banner) => touches(banner, reach))
    .map((banner) => ({ ...banner, editable: within(banner, reach) }));
}

export async function getBanner(db: Kysely<DB>, actor: Actor, bannerId: string, now: Date = new Date()) {
  if (!isUuid(bannerId)) return null;
  const banners = await listBanners(db, actor, now);
  return banners.find((banner) => banner.id === bannerId) ?? null;
}

/**
 * The banners guests at one store see now: on, aimed at this store, and inside their schedule in the
 * store's own time zone. Off, future, ended and other stores' banners never leave the server.
 */
export async function loadGuestBanners(db: Kysely<DB>, merchantId: string, storeId: string, now: Date = new Date()): Promise<GuestBanner[]> {
  if (!isUuid(storeId)) return [];
  const store = await db
    .selectFrom("stores")
    .select("timezone")
    .where("id", "=", storeId)
    .where("merchant_id", "=", merchantId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!store) return [];
  const rows = await bannerQuery(db, merchantId)
    .where("b.is_active", "=", true)
    .where((eb) =>
      eb.or([
        eb("b.all_stores", "=", true),
        eb.exists(
          eb
            .selectFrom("menu_banner_stores as target")
            .select("target.store_id")
            .whereRef("target.banner_id", "=", "b.id")
            .where("target.store_id", "=", storeId)
            .where("target.merchant_id", "=", merchantId),
        ),
      ]),
    )
    .execute();
  const nowLocal = localMinute(now, store.timezone);
  return rows
    .filter((row) => row.starts_at && bannerPhase({ startsAt: row.starts_at, endsAt: row.ends_at }, nowLocal) === "active")
    .map((row) => ({
      id: row.id,
      name: row.name,
      imageUrl: row.image_url,
      link: row.link_dish_id ? { kind: "dish", id: row.link_dish_id } : row.link_category_id ? { kind: "category", id: row.link_category_id } : null,
    }));
}

// ---------------------------------------------------------------- saving

function warnOrphan(key: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  console.warn("banner image left in storage", { key, error: message });
  captureServerMessage("banner image left in storage", { service: "studio", tags: { storage_key: key }, extra: { error: message } });
}

async function checkTargets(trx: Transaction<DB>, actor: Actor, input: BannerInput, reach: Set<string> | null) {
  if (input.allStores && reach) throw new BannerError("Akun Anda hanya mengelola toko tertentu. Pilih toko Anda, bukan semua toko.");
  if (input.storeIds.length) {
    const stores = await trx
      .selectFrom("stores")
      .select("id")
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "in", input.storeIds)
      .where("deleted_at", "is", null)
      .execute();
    if (stores.length !== input.storeIds.length) throw new BannerError("Toko tidak ditemukan.");
    if (reach && input.storeIds.some((id) => !reach.has(id))) throw new BannerError("Akun Anda tidak mengelola salah satu toko itu.");
  }
  if (input.link?.kind === "dish") {
    const dish = await trx
      .selectFrom("dishes")
      .select("id")
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", input.link.id)
      .where("kind", "=", "item")
      .where("deleted_at", "is", null)
      .executeTakeFirst();
    if (!dish) throw new BannerError("Dish tujuan tidak ditemukan.");
  } else if (input.link?.kind === "category") {
    const category = await trx
      .selectFrom("categories")
      .select("id")
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", input.link.id)
      .executeTakeFirst();
    if (!category) throw new BannerError("Kategori tujuan tidak ditemukan.");
  }
}

async function lockBanner(trx: Transaction<DB>, actor: Actor, bannerId: string, reach: Set<string> | null) {
  const row = await trx
    .selectFrom("menu_banners")
    .selectAll()
    .where("merchant_id", "=", actor.merchantId)
    .where("id", "=", bannerId)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw new BannerError("Banner tidak ditemukan.");
  const stores = await trx.selectFrom("menu_banner_stores").select("store_id").where("banner_id", "=", bannerId).execute();
  if (!within({ allStores: row.all_stores, storeIds: stores.map((s) => s.store_id) }, reach)) {
    throw new BannerError("Banner ini juga tampil di toko lain, jadi hanya bisa diubah oleh akun yang mengelola semua toko.");
  }
  return row;
}

/**
 * Creates a banner (`bannerId` null; an image is required) or updates one (`file` null keeps its image).
 * The new image is stored before the row changes and the old one deleted only after the change commits.
 */
export async function saveBanner(
  db: Kysely<DB>,
  storage: ObjectStorage | null,
  actor: Actor,
  bannerId: string | null,
  input: BannerInput,
  file: Uint8Array | null,
): Promise<string> {
  if (bannerId !== null && !isUuid(bannerId)) throw new BannerError("Banner tidak ditemukan.");
  if (!bannerId && !file) throw new BannerError("Pilih gambar banner.");
  let stored: { key: string; url: string; width: number; height: number } | null = null;
  if (file) {
    if (!storage) throw new BannerError("Upload gambar belum diaktifkan di server ini.");
    const image = await processBannerImage(file);
    const key = `merchants/${actor.merchantId}/banners/${randomUUID()}.webp`;
    await storage.put(key, image.body, image.contentType);
    stored = { key, url: storage.publicUrl(key), width: image.width, height: image.height };
  }
  let replacedKey: string | null = null;
  let id: string;
  try {
    id = await db.transaction().execute(async (trx) => {
      const reach = await accessibleStoreIds(trx, actor.merchantId, actor.membershipId);
      await checkTargets(trx, actor, input, reach);
      const values = {
        name: input.name,
        starts_at: input.startsAt,
        ends_at: input.endsAt,
        all_stores: input.allStores,
        link_dish_id: input.link?.kind === "dish" ? input.link.id : null,
        link_category_id: input.link?.kind === "category" ? input.link.id : null,
        sort_order: input.sortOrder,
        is_active: input.isActive,
      };
      const image = stored ? { image_url: stored.url, image_key: stored.key, image_width: stored.width, image_height: stored.height } : null;
      let savedId: string;
      if (bannerId) {
        const current = await lockBanner(trx, actor, bannerId, reach);
        if (image) replacedKey = current.image_key;
        await trx
          .updateTable("menu_banners")
          .set({ ...values, ...image, updated_at: new Date() })
          .where("id", "=", bannerId)
          .where("merchant_id", "=", actor.merchantId)
          .execute();
        await trx.deleteFrom("menu_banner_stores").where("banner_id", "=", bannerId).execute();
        await audit(trx, actor, "menu_banners", bannerId, { name: current.name, image_url: current.image_url, is_active: current.is_active }, { ...values, image_url: image?.image_url ?? current.image_url, store_ids: input.storeIds });
        savedId = bannerId;
      } else {
        const row = await trx
          .insertInto("menu_banners")
          .values({ ...values, ...image!, merchant_id: actor.merchantId })
          .returning("id")
          .executeTakeFirstOrThrow();
        await audit(trx, actor, "menu_banners", row.id, undefined, { ...values, image_url: image!.image_url, store_ids: input.storeIds });
        savedId = row.id;
      }
      if (input.storeIds.length) {
        await trx
          .insertInto("menu_banner_stores")
          .values(input.storeIds.map((storeId) => ({ banner_id: savedId, store_id: storeId, merchant_id: actor.merchantId })))
          .execute();
      }
      return savedId;
    });
  } catch (error) {
    const orphan = stored;
    if (orphan && storage) await storage.delete(orphan.key).catch((cleanup) => warnOrphan(orphan.key, cleanup));
    throw error;
  }
  const old = replacedKey as string | null;
  if (old && storage) await storage.delete(old).catch((cleanup) => warnOrphan(old, cleanup));
  return id;
}

export async function deleteBanner(db: Kysely<DB>, storage: ObjectStorage | null, actor: Actor, bannerId: string): Promise<void> {
  if (!isUuid(bannerId)) throw new BannerError("Banner tidak ditemukan.");
  const key = await db.transaction().execute(async (trx) => {
    const reach = await accessibleStoreIds(trx, actor.merchantId, actor.membershipId);
    const current = await lockBanner(trx, actor, bannerId, reach);
    await trx.deleteFrom("menu_banners").where("id", "=", bannerId).where("merchant_id", "=", actor.merchantId).execute();
    await audit(trx, actor, "menu_banners", bannerId, { name: current.name, image_url: current.image_url }, null);
    return current.image_key;
  });
  // Without storage configured the file cannot be reached anyway; it stays until storage returns.
  if (storage) await storage.delete(key).catch((cleanup) => warnOrphan(key, cleanup));
}
