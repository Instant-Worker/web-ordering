import "server-only";
import { sql, type Kysely, type Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { isTagColor, type TagColor } from "@/lib/menu/tag-palette";
import { audit, type Actor } from "./service";
import { isUuid, moveInOrder, type Parsed } from "./validation";

/**
 * Dish labels such as "Best Seller" or "Pedas" (#121): merchant text shown on dish cards in Servana
 * Order and offered as a menu filter. Not featured dishes, which live in highlights.ts.
 */

/** A problem the staff member can fix. Its message is shown on the page as written. */
export class TagError extends Error {}

type Db = Kysely<DB> | Transaction<DB>;

export const TAG_NAME_MAX = 24;
/** Every label a dish carries is shown on its card, so a dish carries only as many as fit. */
export const TAGS_PER_DISH_MAX = 3;
/** Keeps the guest filter row short enough to scan. */
export const TAGS_PER_MERCHANT_MAX = 30;

export interface TagInput {
  name: string;
  nameEn: string | null;
  color: TagColor;
}

export interface Tag extends TagInput {
  id: string;
  /** Dishes that carry this label, by name; `shown` is false for a dish switched off or used only as a choice. */
  dishes: { id: string; name: string; shown: boolean }[];
}

function parseTagName(input: string, label: string, required: boolean): Parsed<string | null> {
  const value = input.trim().replace(/\s+/g, " ");
  if (!value) return required ? { ok: false, error: `${label} wajib diisi.` } : { ok: true, value: null };
  if (value.length > TAG_NAME_MAX) return { ok: false, error: `${label} maksimal ${TAG_NAME_MAX} karakter supaya muat di kartu menu.` };
  return { ok: true, value };
}

/** Reads a label as staff type it. Pure, so it is tested without a database. */
export function parseTagInput(raw: { name: string; nameEn: string; color: string }): Parsed<TagInput> {
  const name = parseTagName(raw.name, "Nama label", true);
  if (!name.ok) return name;
  const nameEn = parseTagName(raw.nameEn, "Nama label bahasa Inggris", false);
  if (!nameEn.ok) return nameEn;
  if (!isTagColor(raw.color)) return { ok: false, error: "Pilih warna label." };
  return { ok: true, value: { name: name.value as string, nameEn: nameEn.value, color: raw.color } };
}

/** A stored colour key. The database check allows palette keys only, so anything else is a schema bug and fails loudly. */
function colorOf(value: string): TagColor {
  if (!isTagColor(value)) throw new Error(`menu_tags.color outside the palette: ${value}`);
  return value;
}

function friendlyTagError(error: unknown): never {
  const pg = error as { code?: string; constraint?: string };
  if (pg.code === "23505" && pg.constraint === "menu_tags_name_uq") throw new TagError("Sudah ada label dengan nama itu.");
  throw error;
}

/** Every label of a merchant in the merchant's order, with the menu dishes that carry it. */
export async function listTags(db: Db, merchantId: string): Promise<Tag[]> {
  const [tags, links] = await Promise.all([
    db
      .selectFrom("menu_tags")
      .select(["id", "name", "name_en", "color"])
      .where("merchant_id", "=", merchantId)
      .orderBy("sort_order")
      .orderBy("name")
      .execute(),
    db
      .selectFrom("dish_tags as dt")
      .innerJoin("dishes as d", (join) => join.onRef("d.id", "=", "dt.dish_id").onRef("d.merchant_id", "=", "dt.merchant_id"))
      .select(["dt.tag_id", "d.id", "d.name", "d.is_active", "d.kind"])
      .where("dt.merchant_id", "=", merchantId)
      .where("d.deleted_at", "is", null)
      .orderBy("d.name")
      .execute(),
  ]);
  return tags.map((tag) => ({
    id: tag.id,
    name: tag.name,
    nameEn: tag.name_en,
    color: colorOf(tag.color),
    dishes: links.filter((link) => link.tag_id === tag.id).map((link) => ({ id: link.id, name: link.name, shown: link.is_active && link.kind === "item" })),
  }));
}

/**
 * Every change to a merchant's labels runs one at a time. FOR UPDATE alone locks nothing on a merchant
 * with no labels yet, so two first labels would both get sort_order 0; the per-merchant advisory lock
 * covers that case and the 30-label cap.
 */
async function lockTags(trx: Transaction<DB>, merchantId: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`menu_tags:${merchantId}`}, 0))`.execute(trx);
  return trx
    .selectFrom("menu_tags")
    .select(["id", "name", "name_en", "color", "sort_order"])
    .where("merchant_id", "=", merchantId)
    .orderBy("sort_order")
    .orderBy("name")
    .forUpdate()
    .execute();
}

export async function createTag(db: Kysely<DB>, actor: Actor, input: TagInput): Promise<string> {
  try {
    return await db.transaction().execute(async (trx) => {
      const tags = await lockTags(trx, actor.merchantId);
      if (tags.length >= TAGS_PER_MERCHANT_MAX) throw new TagError(`Paling banyak ${TAGS_PER_MERCHANT_MAX} label.`);
      const last = tags.reduce((max, tag) => Math.max(max, tag.sort_order), -1);
      const row = await trx
        .insertInto("menu_tags")
        .values({ merchant_id: actor.merchantId, name: input.name, name_en: input.nameEn, color: input.color, sort_order: last + 1 })
        .returning("id")
        .executeTakeFirstOrThrow();
      await audit(trx, actor, "menu_tags", row.id, undefined, input);
      return row.id;
    });
  } catch (error) {
    friendlyTagError(error);
  }
}

export async function updateTag(db: Kysely<DB>, actor: Actor, tagId: string, input: TagInput): Promise<void> {
  if (!isUuid(tagId)) throw new TagError("Label tidak ditemukan.");
  try {
    await db.transaction().execute(async (trx) => {
      const before = (await lockTags(trx, actor.merchantId)).find((tag) => tag.id === tagId);
      if (!before) throw new TagError("Label tidak ditemukan.");
      await trx
        .updateTable("menu_tags")
        .set({ name: input.name, name_en: input.nameEn, color: input.color })
        .where("merchant_id", "=", actor.merchantId)
        .where("id", "=", tagId)
        .execute();
      await audit(trx, actor, "menu_tags", tagId, { name: before.name, nameEn: before.name_en, color: before.color }, input);
    });
  } catch (error) {
    friendlyTagError(error);
  }
}

export async function moveTag(db: Kysely<DB>, actor: Actor, tagId: string, direction: "up" | "down"): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const tags = await lockTags(trx, actor.merchantId);
    if (!tags.some((tag) => tag.id === tagId)) throw new TagError("Label tidak ditemukan.");
    const order = moveInOrder(
      tags.map((tag) => tag.id),
      tagId,
      direction,
    );
    for (const [index, id] of order.entries()) {
      await trx.updateTable("menu_tags").set({ sort_order: index }).where("merchant_id", "=", actor.merchantId).where("id", "=", id).execute();
    }
  });
}

/** Deletes the label and takes it off every dish. The dishes stay on the menu. */
export async function deleteTag(db: Kysely<DB>, actor: Actor, tagId: string): Promise<void> {
  if (!isUuid(tagId)) throw new TagError("Label tidak ditemukan.");
  await db.transaction().execute(async (trx) => {
    const before = (await lockTags(trx, actor.merchantId)).find((tag) => tag.id === tagId);
    if (!before) throw new TagError("Label tidak ditemukan.");
    await trx.deleteFrom("menu_tags").where("merchant_id", "=", actor.merchantId).where("id", "=", tagId).execute();
    await audit(trx, actor, "menu_tags", tagId, { name: before.name, nameEn: before.name_en, color: before.color }, undefined);
  });
}

/** The labels on one dish, in the merchant's label order. */
export async function getDishTagIds(db: Db, merchantId: string, dishId: string): Promise<string[]> {
  const rows = await db
    .selectFrom("dish_tags as dt")
    .innerJoin("menu_tags as t", (join) => join.onRef("t.id", "=", "dt.tag_id").onRef("t.merchant_id", "=", "dt.merchant_id"))
    .select("dt.tag_id")
    .where("dt.merchant_id", "=", merchantId)
    .where("dt.dish_id", "=", dishId)
    .orderBy("t.sort_order")
    .orderBy("t.name")
    .execute();
  return rows.map((row) => row.tag_id);
}

/** Replaces the labels on a menu dish. At most TAGS_PER_DISH_MAX, all of the actor's merchant. */
export async function setDishTags(db: Kysely<DB>, actor: Actor, dishId: string, tagIds: string[]): Promise<void> {
  if (!isUuid(dishId)) throw new TagError("Item menu tidak ditemukan.");
  if (!tagIds.every(isUuid) || new Set(tagIds).size !== tagIds.length) throw new TagError("Label tidak ditemukan. Muat ulang halaman.");
  if (tagIds.length > TAGS_PER_DISH_MAX) throw new TagError(`Paling banyak ${TAGS_PER_DISH_MAX} label per item, supaya semuanya tampil di kartu menu.`);
  await db.transaction().execute(async (trx) => {
    const dish = await trx
      .selectFrom("dishes")
      .select("kind")
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", dishId)
      .where("deleted_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (!dish) throw new TagError("Item menu tidak ditemukan.");
    if (dish.kind !== "item" && tagIds.length) throw new TagError("Label hanya untuk dish yang tampil di menu, bukan pilihan seperti topping.");
    if (tagIds.length) {
      // FOR SHARE holds the labels until this transaction ends, so a label deleted meanwhile is either
      // gone before this read (and refused here) or waits for the save, never a foreign key error.
      const owned = await trx
        .selectFrom("menu_tags")
        .select("id")
        .where("merchant_id", "=", actor.merchantId)
        .where("id", "in", tagIds)
        .forShare()
        .execute();
      if (owned.length !== tagIds.length) throw new TagError("Label tidak ditemukan. Muat ulang halaman.");
    }
    const before = await getDishTagIds(trx, actor.merchantId, dishId);
    await trx.deleteFrom("dish_tags").where("merchant_id", "=", actor.merchantId).where("dish_id", "=", dishId).execute();
    if (tagIds.length) {
      await trx
        .insertInto("dish_tags")
        .values(tagIds.map((tagId) => ({ merchant_id: actor.merchantId, dish_id: dishId, tag_id: tagId })))
        .execute();
    }
    await audit(trx, actor, "dish_tags", dishId, before, tagIds);
  });
}

/**
 * The labels for a guest menu: each dish's label ids, and the labels on at least one of those dishes
 * in the merchant's order. A label on no listed dish is left out, so the filter never comes up empty.
 */
export async function loadMenuTags(
  db: Db,
  merchantId: string,
  dishIds: string[],
): Promise<{ tags: { id: string; name: string; nameEn: string | null; color: TagColor }[]; byDish: Map<string, string[]> }> {
  const byDish = new Map<string, string[]>();
  if (!dishIds.length) return { tags: [], byDish };
  const rows = await db
    .selectFrom("dish_tags as dt")
    .innerJoin("menu_tags as t", (join) => join.onRef("t.id", "=", "dt.tag_id").onRef("t.merchant_id", "=", "dt.merchant_id"))
    .select(["dt.dish_id", "t.id", "t.name", "t.name_en", "t.color"])
    .where("dt.merchant_id", "=", merchantId)
    .where("dt.dish_id", "in", dishIds)
    .orderBy("t.sort_order")
    .orderBy("t.name")
    .execute();
  const tags = new Map<string, { id: string; name: string; nameEn: string | null; color: TagColor }>();
  for (const row of rows) {
    tags.set(row.id, { id: row.id, name: row.name, nameEn: row.name_en, color: colorOf(row.color) });
    byDish.set(row.dish_id, [...(byDish.get(row.dish_id) ?? []), row.id]);
  }
  return { tags: [...tags.values()], byDish };
}
