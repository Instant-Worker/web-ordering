import "server-only";
import { randomUUID } from "node:crypto";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import type { ObjectStorage } from "@/server/storage/object-storage";
import { PHOTOS_PER_DISH, processDishPhoto, type ProcessedPhoto } from "./photo";
import { MenuError, audit, type Actor } from "./service";
import { captureServerMessage } from "@/server/telemetry/posthog";

export interface DishPhoto {
  id: string;
  url: string;
  isPrimary: boolean;
}

export async function listDishPhotos(db: Kysely<DB>, merchantId: string, dishId: string): Promise<DishPhoto[]> {
  const rows = await db
    .selectFrom("dish_images as i")
    .innerJoin("dishes as d", "d.id", "i.dish_id")
    .select(["i.id", "i.url", "i.is_primary"])
    .where("d.merchant_id", "=", merchantId)
    .where("i.dish_id", "=", dishId)
    .orderBy("i.is_primary", "desc")
    .orderBy("i.sort_order")
    .execute();
  return rows.map((row) => ({ id: row.id, url: row.url, isPrimary: row.is_primary }));
}

async function photoCount(db: Kysely<DB>, dishId: string): Promise<number> {
  const row = await db
    .selectFrom("dish_images")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("dish_id", "=", dishId)
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

/** A file nothing points to costs storage, not correctness, so it is logged rather than surfaced to staff. */
function warnOrphan(key: string, error: unknown) {
  console.warn("dish photo left in storage", { key, error: error instanceof Error ? error.message : String(error) });
  captureServerMessage("dish photo left in storage", { service: "studio", tags: { storage_key: key }, extra: { error: error instanceof Error ? error.message : String(error) } });
}

const tooMany = () => new MenuError(`Satu item paling banyak ${PHOTOS_PER_DISH} foto. Hapus salah satu dulu.`);

/** A processed photo already in storage, waiting for its row. */
export interface StoredDishPhoto {
  photo: ProcessedPhoto;
  key: string;
  stillKey: string | null;
  url: string;
  stillUrl: string | null;
}

/** Puts a processed photo (and its still frame) in storage under the dish; nothing is left behind if either put fails. */
export async function putDishPhoto(storage: ObjectStorage, merchantId: string, dishId: string, photo: ProcessedPhoto): Promise<StoredDishPhoto> {
  const name = `merchants/${merchantId}/dishes/${dishId}/${randomUUID()}`;
  const key = `${name}.webp`;
  const stillKey = photo.still ? `${name}.still.webp` : null;
  await storage.put(key, photo.body, photo.contentType);
  if (photo.still && stillKey) {
    try {
      await storage.put(stillKey, photo.still.body, photo.still.contentType);
    } catch (error) {
      await storage.delete(key).catch((cleanup) => warnOrphan(key, cleanup));
      throw error;
    }
  }
  return { photo, key, stillKey, url: storage.publicUrl(key), stillUrl: stillKey ? storage.publicUrl(stillKey) : null };
}

/** Removes the files of a stored photo whose row was refused. */
export async function removeDishPhotoFiles(storage: ObjectStorage, stored: StoredDishPhoto): Promise<void> {
  for (const file of [stored.key, stored.stillKey]) {
    if (file) await storage.delete(file).catch((cleanup) => warnOrphan(file, cleanup));
  }
}

/**
 * Writes the row for a stored photo inside the caller's transaction. It locks the dish so two
 * uploads at once cannot both pass the limit or both become main; the first photo becomes main.
 */
export async function insertDishPhotoRow(
  trx: Transaction<DB>,
  actor: Actor,
  dishId: string,
  stored: StoredDishPhoto,
  options: { tidy: boolean },
): Promise<string> {
  const locked = await trx
    .selectFrom("dishes")
    .select("id")
    .where("merchant_id", "=", actor.merchantId)
    .where("id", "=", dishId)
    .where("deleted_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (!locked) throw new MenuError("Item menu tidak ditemukan.");
  const existing = await trx
    .selectFrom("dish_images")
    .select((eb) => [eb.fn.countAll<string>().as("count"), eb.fn.max("sort_order").as("last")])
    .where("dish_id", "=", dishId)
    .executeTakeFirstOrThrow();
  const count = Number(existing.count);
  if (count >= PHOTOS_PER_DISH) throw tooMany();

  const { photo, url, stillUrl } = stored;
  const row = await trx
    .insertInto("dish_images")
    .values({
      dish_id: dishId,
      url,
      sort_order: existing.last === null ? 0 : Number(existing.last) + 1,
      is_primary: count === 0,
      is_animated: photo.animated,
      still_url: stillUrl,
      duration_ms: photo.durationMs ?? null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await audit(trx, actor, "dish_images", row.id, undefined, {
    dish_id: dishId,
    url,
    tidy: options.tidy,
    width: photo.width,
    height: photo.height,
    animated: photo.animated,
  });
  return row.id;
}

/**
 * Stores one photo for a dish. The file goes to storage first and the row is written after,
 * so a failed upload leaves nothing behind; a refused row removes the file again.
 * The first photo of a dish becomes its main photo.
 */
export async function uploadDishPhoto(
  db: Kysely<DB>,
  storage: ObjectStorage,
  actor: Actor,
  dishId: string,
  file: Uint8Array,
  options: { tidy: boolean },
): Promise<string> {
  const dish = await db
    .selectFrom("dishes")
    .select("id")
    .where("merchant_id", "=", actor.merchantId)
    .where("id", "=", dishId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!dish) throw new MenuError("Item menu tidak ditemukan.");
  if ((await photoCount(db, dishId)) >= PHOTOS_PER_DISH) throw tooMany();

  const stored = await putDishPhoto(storage, actor.merchantId, dishId, await processDishPhoto(file, options));
  try {
    return await db.transaction().execute((trx) => insertDishPhotoRow(trx, actor, dishId, stored, options));
  } catch (error) {
    await removeDishPhotoFiles(storage, stored);
    throw error;
  }
}

/**
 * Finds a photo of this merchant and locks its dish, the same lock an upload takes, so a delete
 * and an upload on one dish cannot both decide which photo is main.
 */
async function findPhotoAndLockDish(trx: Transaction<DB>, merchantId: string, photoId: string) {
  const photo = await trx
    .selectFrom("dish_images as i")
    .innerJoin("dishes as d", "d.id", "i.dish_id")
    .select(["i.id", "i.dish_id", "i.url"])
    .where("d.merchant_id", "=", merchantId)
    .where("i.id", "=", photoId)
    .executeTakeFirst();
  if (!photo) return undefined;
  await trx.selectFrom("dishes").select("id").where("id", "=", photo.dish_id).forUpdate().execute();
  // Re-read after the lock: another transaction may have changed or removed it while we waited.
  const current = await trx
    .selectFrom("dish_images")
    .select(["id", "dish_id", "url", "still_url", "is_primary"])
    .where("id", "=", photo.id)
    .executeTakeFirst();
  return current;
}

export async function setPrimaryDishPhoto(db: Kysely<DB>, actor: Actor, photoId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const photo = await findPhotoAndLockDish(trx, actor.merchantId, photoId);
    if (!photo) throw new MenuError("Foto tidak ditemukan.");
    if (photo.is_primary) return;
    // Clear first: the unique index allows one main photo per dish at any moment.
    await trx.updateTable("dish_images").set({ is_primary: false }).where("dish_id", "=", photo.dish_id).execute();
    await trx.updateTable("dish_images").set({ is_primary: true }).where("id", "=", photo.id).execute();
    await audit(trx, actor, "dish_images", photo.id, { is_primary: false }, { is_primary: true });
  });
}

/**
 * Removes a photo. When it was the main photo, the next one takes its place. The file is
 * deleted from storage after the row; if that fails, the file is left unreferenced rather
 * than the menu pointing at a missing image.
 */
export async function deleteDishPhoto(
  db: Kysely<DB>,
  storage: ObjectStorage,
  actor: Actor,
  photoId: string,
): Promise<void> {
  const urls = await db.transaction().execute(async (trx) => {
    const photo = await findPhotoAndLockDish(trx, actor.merchantId, photoId);
    if (!photo) throw new MenuError("Foto tidak ditemukan.");
    await trx.deleteFrom("dish_images").where("id", "=", photo.id).execute();
    if (photo.is_primary) {
      const next = await trx
        .selectFrom("dish_images")
        .select("id")
        .where("dish_id", "=", photo.dish_id)
        .orderBy("sort_order")
        .limit(1)
        .executeTakeFirst();
      if (next) await trx.updateTable("dish_images").set({ is_primary: true }).where("id", "=", next.id).execute();
    }
    await audit(trx, actor, "dish_images", photo.id, { dish_id: photo.dish_id, url: photo.url }, undefined);
    return [photo.url, photo.still_url];
  });

  for (const url of urls) await removeStoredFile(storage, url);
}

/**
 * Removes every photo of a dish that was deleted, rows first and files after. A file that cannot be
 * deleted is logged and left, because the dish is already gone and nothing points to it.
 */
export async function deleteAllDishPhotos(
  db: Kysely<DB>,
  storage: ObjectStorage,
  actor: Actor,
  dishId: string,
): Promise<void> {
  const removed = await db
    .deleteFrom("dish_images")
    .where("dish_id", "=", dishId)
    .where("dish_id", "in", (eb) =>
      eb.selectFrom("dishes").select("id").where("merchant_id", "=", actor.merchantId).where("deleted_at", "is not", null),
    )
    .returning(["url", "still_url"])
    .execute();
  for (const url of removed.flatMap((row) => [row.url, row.still_url])) await removeStoredFile(storage, url);
}

/** Deletes a photo's file; one that cannot be found in storage or deleted is logged, never skipped quietly. */
async function removeStoredFile(storage: ObjectStorage, url: string | null): Promise<void> {
  if (!url) return;
  const key = storage.keyFromUrl(url);
  if (!key) return warnOrphan(url, new Error("URL is not in this storage"));
  await storage.delete(key).catch((error) => warnOrphan(key, error));
}
