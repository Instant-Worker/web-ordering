import { sql, type Kysely, type Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { FREE_CONFIRM_MESSAGE, needsFreeConfirmation } from "@/lib/menu/free-price";
import { isArtKind, toArtKind, type ArtKind } from "@/lib/menu/art-kind";
import { mergeGroupEdit, type GroupValues } from "@/lib/menu/group-edit";
import { moveInOrder } from "./validation";

/** A problem the staff member can fix. Its message is shown on the page as written. */
export class MenuError extends Error {}

export interface Actor {
  merchantId: string;
  /** Null for a platform admin. */
  membershipId: string | null;
}

export type DishKind = "item" | "modifier";

export interface DishSummary {
  id: string;
  name: string;
  kind: DishKind;
  basePrice: number;
  isActive: boolean;
  groupCount: number;
  /** Has an English name for guests who read the menu in English. */
  hasEnglish: boolean;
  /** Sold only on Counter at a price the cashier types within this range; null for a fixed price. */
  openPrice: OpenPriceRange | null;
}

export interface OpenPriceRange {
  min: number;
  max: number;
}

/** How a dish appears on Servana Counter. */
export interface DishCounterSettings {
  openPrice: OpenPriceRange | null;
  /** Button colour, lower-case #rrggbb; null for the default. */
  counterColor: string | null;
}

const openPriceOf = (row: { is_open_price: boolean; open_price_min: string | number | null; open_price_max: string | number | null }) =>
  row.is_open_price ? { min: Number(row.open_price_min), max: Number(row.open_price_max) } : null;

export interface MenuOverview {
  categories: { id: string; name: string; nameEn: string | null; artKind: ArtKind; dishes: DishSummary[] }[];
  /** Menu dishes (kind item) that are in no category, so guests cannot find them. */
  uncategorized: DishSummary[];
  /** Dishes that only exist as customization choices (kind modifier). */
  modifiers: DishSummary[];
}

export interface DishInput {
  name: string;
  description: string | null;
  /** English for guests on EN; null clears it, and leaving it out keeps what is saved. */
  nameEn?: string | null;
  descriptionEn?: string | null;
  kind: DishKind;
  basePrice: number;
  sku: string | null;
  plu: string | null;
  isActive: boolean;
}

export interface CustomizationOption {
  id: string;
  childDishId: string;
  childName: string;
  childNameEn: string | null;
  childKind: DishKind;
  childBasePrice: number;
  childIsActive: boolean;
  /** The chosen dish has customization groups of its own, so this option opens another level. */
  childGroupCount: number;
  priceDelta: number;
  isDefault: boolean;
  maxQty: number;
}

export interface CustomizationGroup {
  id: string;
  name: string;
  nameEn: string | null;
  minSelect: number;
  maxSelect: number;
  options: CustomizationOption[];
  /** The other items carrying a shared copy of this group (ADR-056); an edit here changes theirs too. */
  sharedWith: { dishId: string; dishName: string }[];
}

export interface DishDetail extends DishInput, DishCounterSettings {
  id: string;
  nameEn: string | null;
  descriptionEn: string | null;
  categoryIds: string[];
  /** Sold per piece and counted per store (finished goods only). */
  trackStock: boolean;
  groups: CustomizationGroup[];
  /** Dishes that offer this dish as a customization option. */
  usedIn: { dishId: string; dishName: string; groupName: string }[];
}

const toNumber = (value: string | number | bigint): number => Number(value);

export async function audit(
  db: Kysely<DB> | Transaction<DB>,
  actor: Actor,
  tableName: string,
  recordId: string,
  oldValue: unknown,
  newValue: unknown,
  /** "console" when the platform console, not a Studio edit, caused the change (ADR-033). */
  changedVia: "web_admin" | "console" = "web_admin",
): Promise<void> {
  await db
    .insertInto("settings_audit_log")
    .values({
      merchant_id: actor.merchantId,
      table_name: tableName,
      record_id: recordId,
      changed_by: actor.membershipId,
      changed_via: changedVia,
      old_value: oldValue === undefined ? null : JSON.stringify(oldValue),
      new_value: newValue === undefined ? null : JSON.stringify(newValue),
    })
    .execute();
}

/** Translates database errors the staff member can act on. Everything else is rethrown. */
export function friendlyDbError(error: unknown): never {
  const pg = error as { code?: string; constraint?: string; message?: string };
  if (pg.code === "23505" && pg.constraint === "dishes_sku_uq") throw new MenuError("SKU sudah dipakai item lain.");
  if (pg.code === "23505" && pg.constraint === "dishes_plu_uq") throw new MenuError("PLU sudah dipakai item lain.");
  if (pg.code === "23514" && pg.constraint === "dishes_open_price_ck") {
    throw new MenuError("Item berharga terbuka tidak bisa dijadikan pilihan di menu lain. Matikan harga terbuka dulu di bagian Servana Counter.");
  }
  if (pg.code === "23505" && pg.constraint === "customization_options_group_id_child_dish_id_key") {
    throw new MenuError("Item itu sudah ada di grup ini.");
  }
  if (pg.code === "23503" && pg.constraint === "order_items_customization_option_id_fkey") {
    throw new MenuError("Pilihan ini sudah ada di pesanan lama, jadi tidak bisa dihapus. Matikan item pilihannya kalau tidak dijual lagi.");
  }
  // Two edits waited on each other; Postgres cancelled this one and nothing of it was saved.
  if (pg.code === "40P01") throw new MenuError("Grup ini sedang diubah di tempat lain. Coba simpan lagi.");
  if (pg.code === "P0001" && pg.message?.startsWith("customization loop")) {
    throw new MenuError("Item ini tidak bisa jadi pilihan di dalam dirinya sendiri, langsung maupun lewat pilihan lain.");
  }
  if (pg.code === "P0001" && pg.message?.startsWith("customization terlalu dalam")) {
    const limit = /batas (\d+)/.exec(pg.message)?.[1];
    throw new MenuError(`Kustomisasi terlalu dalam. Merchant ini dibatasi ${limit ?? "beberapa"} tingkat.`);
  }
  throw error;
}

// ---------------------------------------------------------------- reads

export async function getMenuOverview(db: Kysely<DB>, merchantId: string): Promise<MenuOverview> {
  const [categories, dishes, links] = await Promise.all([
    db
      .selectFrom("categories")
      .select(["id", "name", "name_en", "art_kind"])
      .where("merchant_id", "=", merchantId)
      .orderBy("sort_order")
      .orderBy("name")
      .execute(),
    db
      .selectFrom("dishes as d")
      .leftJoin("customization_groups as g", (join) =>
        join.onRef("g.parent_dish_id", "=", "d.id").onRef("g.merchant_id", "=", "d.merchant_id"),
      )
      .select([
        "d.id",
        "d.name",
        "d.name_en",
        "d.kind",
        "d.base_price",
        "d.is_active",
        "d.is_open_price",
        "d.open_price_min",
        "d.open_price_max",
        (eb) => eb.fn.count<string>("g.id").as("groups"),
      ])
      .where("d.merchant_id", "=", merchantId)
      .where("d.deleted_at", "is", null)
      .groupBy("d.id")
      .orderBy("d.name")
      .execute(),
    db
      .selectFrom("category_dishes as cd")
      .innerJoin("categories as c", "c.id", "cd.category_id")
      .select(["cd.category_id", "cd.dish_id"])
      .where("c.merchant_id", "=", merchantId)
      .orderBy("cd.sort_order")
      .execute(),
  ]);

  const summaries = new Map<string, DishSummary>(
    dishes.map((d) => [
      d.id,
      {
        id: d.id,
        name: d.name,
        kind: d.kind as DishKind,
        basePrice: toNumber(d.base_price),
        isActive: d.is_active,
        groupCount: toNumber(d.groups),
        hasEnglish: d.name_en !== null,
        openPrice: openPriceOf(d),
      },
    ]),
  );
  const placed = new Set<string>();
  const byCategory = new Map<string, DishSummary[]>(categories.map((c) => [c.id, []]));
  for (const link of links) {
    const dish = summaries.get(link.dish_id);
    if (!dish) continue;
    byCategory.get(link.category_id)?.push(dish);
    placed.add(dish.id);
  }
  const all = [...summaries.values()];
  return {
    categories: categories.map((c) => ({ id: c.id, name: c.name, nameEn: c.name_en, artKind: toArtKind(c.art_kind), dishes: byCategory.get(c.id) ?? [] })),
    uncategorized: all.filter((d) => d.kind === "item" && !placed.has(d.id)),
    modifiers: all.filter((d) => d.kind === "modifier"),
  };
}

export async function getDishDetail(db: Kysely<DB>, merchantId: string, dishId: string): Promise<DishDetail | null> {
  const dish = await db
    .selectFrom("dishes")
    .select([
      "id",
      "name",
      "description",
      "name_en",
      "description_en",
      "kind",
      "base_price",
      "sku",
      "plu",
      "is_active",
      "track_stock",
      "is_open_price",
      "open_price_min",
      "open_price_max",
      "counter_color",
    ])
    .where("merchant_id", "=", merchantId)
    .where("id", "=", dishId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!dish) return null;

  const [categoryRows, groupRows, optionRows, usedIn] = await Promise.all([
    db
      .selectFrom("category_dishes as cd")
      .innerJoin("categories as c", "c.id", "cd.category_id")
      .select("cd.category_id")
      .where("c.merchant_id", "=", merchantId)
      .where("cd.dish_id", "=", dishId)
      .execute(),
    db
      .selectFrom("customization_groups")
      .select(["id", "name", "name_en", "min_select", "max_select", "shared_group_id"])
      .where("merchant_id", "=", merchantId)
      .where("parent_dish_id", "=", dishId)
      .orderBy("sort_order")
      .orderBy("name")
      .execute(),
    db
      .selectFrom("customization_options as o")
      .innerJoin("customization_groups as g", (join) =>
        join.onRef("g.id", "=", "o.group_id").onRef("g.merchant_id", "=", "o.merchant_id"),
      )
      .innerJoin("dishes as child", (join) =>
        join.onRef("child.id", "=", "o.child_dish_id").onRef("child.merchant_id", "=", "o.merchant_id"),
      )
      .select((eb) => [
        "o.id",
        "o.group_id",
        "o.child_dish_id",
        "o.price_delta",
        "o.is_default",
        "o.max_qty",
        "child.name as child_name",
        "child.name_en as child_name_en",
        "child.kind as child_kind",
        "child.base_price as child_base_price",
        "child.is_active as child_is_active",
        eb
          .selectFrom("customization_groups as cg")
          .select((inner) => inner.fn.countAll<string>().as("n"))
          .whereRef("cg.parent_dish_id", "=", "child.id")
          .as("child_groups"),
      ])
      .where("o.merchant_id", "=", merchantId)
      .where("g.parent_dish_id", "=", dishId)
      .orderBy("o.sort_order")
      .orderBy("child.name")
      .execute(),
    db
      .selectFrom("customization_options as o")
      .innerJoin("customization_groups as g", "g.id", "o.group_id")
      .innerJoin("dishes as parent", "parent.id", "g.parent_dish_id")
      .select(["parent.id as dishId", "parent.name as dishName", "g.name as groupName"])
      .where("o.merchant_id", "=", merchantId)
      .where("o.child_dish_id", "=", dishId)
      .where("parent.deleted_at", "is", null)
      .orderBy("parent.name")
      .execute(),
  ]);

  const sharedIds = groupRows.flatMap((g) => (g.shared_group_id ? [g.shared_group_id] : []));
  const sharedRows = sharedIds.length
    ? await db
        .selectFrom("customization_groups as g")
        .innerJoin("dishes as d", (join) => join.onRef("d.id", "=", "g.parent_dish_id").onRef("d.merchant_id", "=", "g.merchant_id"))
        .select(["g.shared_group_id", "d.id as dishId", "d.name as dishName"])
        .where("g.merchant_id", "=", merchantId)
        .where("g.shared_group_id", "in", sharedIds)
        .where("g.parent_dish_id", "!=", dishId)
        .where("d.deleted_at", "is", null)
        .orderBy("d.name")
        .execute()
    : [];
  const groups: CustomizationGroup[] = groupRows.map((g) => ({
    id: g.id,
    name: g.name,
    nameEn: g.name_en,
    minSelect: g.min_select,
    maxSelect: g.max_select,
    options: [],
    sharedWith: sharedRows.filter((r) => r.shared_group_id === g.shared_group_id).map(({ dishId: id, dishName }) => ({ dishId: id, dishName })),
  }));
  const groupById = new Map(groups.map((g) => [g.id, g]));
  for (const o of optionRows) {
    groupById.get(o.group_id)?.options.push({
      id: o.id,
      childDishId: o.child_dish_id,
      childName: o.child_name,
      childNameEn: o.child_name_en,
      childKind: o.child_kind as DishKind,
      childBasePrice: toNumber(o.child_base_price),
      childIsActive: o.child_is_active,
      childGroupCount: toNumber(o.child_groups ?? 0),
      priceDelta: toNumber(o.price_delta),
      isDefault: o.is_default,
      maxQty: o.max_qty,
    });
  }

  return {
    id: dish.id,
    name: dish.name,
    description: dish.description,
    nameEn: dish.name_en,
    descriptionEn: dish.description_en,
    kind: dish.kind as DishKind,
    basePrice: toNumber(dish.base_price),
    sku: dish.sku,
    plu: dish.plu,
    isActive: dish.is_active,
    trackStock: dish.track_stock,
    openPrice: openPriceOf(dish),
    counterColor: dish.counter_color,
    categoryIds:categoryRows.map((row) => row.category_id),
    groups,
    usedIn,
  };
}

/** Dishes that can be offered as an option under `dishId`: everything else in the merchant, modifiers first. */
export async function listOptionCandidates(db: Kysely<DB>, merchantId: string, dishId: string) {
  const rows = await db
    .selectFrom("dishes")
    .select(["id", "name", "kind", "base_price"])
    .where("merchant_id", "=", merchantId)
    .where("deleted_at", "is", null)
    .where("id", "!=", dishId)
    // An open-price item is sold at the counter only and cannot be a choice (#449).
    .where("is_open_price", "=", false)
    .orderBy(sql`kind = 'modifier'`, "desc")
    .orderBy("name")
    .execute();
  return rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind as DishKind, basePrice: toNumber(r.base_price) }));
}

// ---------------------------------------------------------------- categories

/** Adds a category at the end of the merchant's list, inside the caller's transaction. */
export async function insertCategory(trx: Transaction<DB>, actor: Actor, name: string): Promise<string> {
  const last = await trx
    .selectFrom("categories")
    .select((eb) => eb.fn.max("sort_order").as("max"))
    .where("merchant_id", "=", actor.merchantId)
    .executeTakeFirst();
  const row = await trx
    .insertInto("categories")
    .values({ merchant_id: actor.merchantId, name, sort_order: (last?.max ?? -1) + 1 })
    .returning("id")
    .executeTakeFirstOrThrow();
  await audit(trx, actor, "categories", row.id, undefined, { name });
  return row.id;
}

export async function createCategory(db: Kysely<DB>, actor: Actor, name: string): Promise<string> {
  return db.transaction().execute((trx) => insertCategory(trx, actor, name));
}

/**
 * Renames a category. Its English name is kept when `nameEn` is left out, and cleared by null; the kind of
 * sample picture (ORD2-15b) is kept when `artKind` is left out.
 */
export async function renameCategory(
  db: Kysely<DB>,
  actor: Actor,
  categoryId: string,
  name: string,
  nameEn?: string | null,
  artKind?: ArtKind,
): Promise<void> {
  if (artKind !== undefined && !isArtKind(artKind)) throw new MenuError("Jenis gambar contoh tidak dikenal. Pilih dari daftar.");
  await db.transaction().execute(async (trx) => {
    const before = await trx
      .selectFrom("categories")
      .select(["name", "name_en", "art_kind"])
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", categoryId)
      .executeTakeFirst();
    if (!before) throw new MenuError("Kategori tidak ditemukan.");
    await trx
      .updateTable("categories")
      .set({ name, name_en: nameEn, ...(artKind ? { art_kind: artKind } : {}) })
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", categoryId)
      .execute();
    await audit(trx, actor, "categories", categoryId, before, { name, nameEn, ...(artKind ? { art_kind: artKind } : {}) });
  });
}

/** Deletes the category only. Its dishes stay on the menu and show up as uncategorized. */
export async function deleteCategory(db: Kysely<DB>, actor: Actor, categoryId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const before = await trx
      .selectFrom("categories")
      .select("name")
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", categoryId)
      .executeTakeFirst();
    if (!before) throw new MenuError("Kategori tidak ditemukan.");
    await trx.deleteFrom("categories").where("merchant_id", "=", actor.merchantId).where("id", "=", categoryId).execute();
    await audit(trx, actor, "categories", categoryId, before, undefined);
  });
}

export async function moveCategory(
  db: Kysely<DB>,
  actor: Actor,
  categoryId: string,
  direction: "up" | "down",
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const rows = await trx
      .selectFrom("categories")
      .select("id")
      .where("merchant_id", "=", actor.merchantId)
      .orderBy("sort_order")
      .orderBy("name")
      .forUpdate()
      .execute();
    const order = moveInOrder(
      rows.map((r) => r.id),
      categoryId,
      direction,
    );
    for (const [index, id] of order.entries()) {
      await trx
        .updateTable("categories")
        .set({ sort_order: index })
        .where("merchant_id", "=", actor.merchantId)
        .where("id", "=", id)
        .execute();
    }
  });
}

// ---------------------------------------------------------------- dishes

async function assertCategoriesOwned(trx: Transaction<DB>, merchantId: string, categoryIds: string[]): Promise<void> {
  if (categoryIds.length === 0) return;
  const owned = await trx
    .selectFrom("categories")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("id", "in", categoryIds)
    .execute();
  if (owned.length !== new Set(categoryIds).size) throw new MenuError("Kategori tidak ditemukan.");
}

async function replaceDishCategories(
  trx: Transaction<DB>,
  merchantId: string,
  dishId: string,
  categoryIds: string[],
): Promise<void> {
  await assertCategoriesOwned(trx, merchantId, categoryIds);
  const current = await trx
    .selectFrom("category_dishes as cd")
    .innerJoin("categories as c", "c.id", "cd.category_id")
    .select("cd.category_id")
    .where("c.merchant_id", "=", merchantId)
    .where("cd.dish_id", "=", dishId)
    .execute();
  const keep = new Set(categoryIds);
  const removed = current.map((r) => r.category_id).filter((id) => !keep.has(id));
  if (removed.length > 0) {
    await trx.deleteFrom("category_dishes").where("dish_id", "=", dishId).where("category_id", "in", removed).execute();
  }
  const existing = new Set(current.map((r) => r.category_id));
  for (const categoryId of categoryIds.filter((id) => !existing.has(id))) {
    const last = await trx
      .selectFrom("category_dishes")
      .select((eb) => eb.fn.max("sort_order").as("max"))
      .where("category_id", "=", categoryId)
      .executeTakeFirst();
    await trx
      .insertInto("category_dishes")
      .values({ category_id: categoryId, dish_id: dishId, sort_order: (last?.max ?? -1) + 1 })
      .execute();
  }
}

/** Inserts a dish and its categories inside the caller's transaction; `id` lets the caller choose it. */
export async function insertDish(
  trx: Transaction<DB>,
  actor: Actor,
  input: DishInput,
  categoryIds: string[],
  id?: string,
): Promise<string> {
  const row = await trx
    .insertInto("dishes")
    .values({
      ...(id ? { id } : {}),
      merchant_id: actor.merchantId,
      name: input.name,
      description: input.description,
      name_en: input.nameEn ?? null,
      description_en: input.descriptionEn ?? null,
      kind: input.kind,
      base_price: input.basePrice,
      sku: input.sku,
      plu: input.plu,
      is_active: input.isActive,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await replaceDishCategories(trx, actor.merchantId, row.id, input.kind === "item" ? categoryIds : []);
  await audit(trx, actor, "dishes", row.id, undefined, { ...input, categoryIds });
  return row.id;
}

export async function createDish(
  db: Kysely<DB>,
  actor: Actor,
  input: DishInput,
  categoryIds: string[],
): Promise<string> {
  try {
    return await db.transaction().execute((trx) => insertDish(trx, actor, input, categoryIds));
  } catch (error) {
    friendlyDbError(error);
  }
}

/** Puts menu dishes into a category, after the dishes already there; a dish already in it is left as it is. */
export async function addDishesToCategory(db: Kysely<DB>, actor: Actor, categoryId: string, dishIds: string[]): Promise<void> {
  if (dishIds.length === 0) throw new MenuError("Pilih menu yang mau dimasukkan.");
  await db.transaction().execute(async (trx) => {
    await assertCategoriesOwned(trx, actor.merchantId, [categoryId]);
    const owned = await trx
      .selectFrom("dishes")
      .select("id")
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "in", dishIds)
      .where("kind", "=", "item")
      .where("deleted_at", "is", null)
      // Locked like updateDish locks its item, so an undo of the item waits for this or sees it.
      .orderBy("id")
      .forUpdate()
      .execute();
    if (owned.length !== new Set(dishIds).size) throw new MenuError("Menu tidak ditemukan. Muat ulang halaman.");
    const present = new Set(
      (await trx.selectFrom("category_dishes").select("dish_id").where("category_id", "=", categoryId).where("dish_id", "in", dishIds).execute()).map((r) => r.dish_id),
    );
    const last = await trx.selectFrom("category_dishes").select((eb) => eb.fn.max("sort_order").as("max")).where("category_id", "=", categoryId).executeTakeFirst();
    const added = [...new Set(dishIds)].filter((id) => !present.has(id));
    if (added.length === 0) return;
    await trx
      .insertInto("category_dishes")
      .values(added.map((dishId, index) => ({ category_id: categoryId, dish_id: dishId, sort_order: (last?.max ?? -1) + 1 + index })))
      .execute();
    await audit(trx, actor, "category_dishes", categoryId, undefined, { added });
  });
}

/**
 * The item edit inside a transaction the caller owns: the editor, the undo and bulk edit (ORD2-09) all write
 * through here, so there is one write path and one audit row shape.
 */
export async function updateDishIn(
  trx: Transaction<DB>,
  actor: Actor,
  dishId: string,
  input: DishInput,
  categoryIds: string[],
  {
    canChangePrice,
    beforeWrite,
    freeConfirmed,
  }: {
    canChangePrice: boolean;
    /** Runs once the item row is locked, before anything is written: the undo's "nothing newer" check. */
    beforeWrite?: (trx: Transaction<DB>) => Promise<void>;
    /**
     * The editor's "Gratis? Ya" tick. Given, an item whose price becomes Rp0 without it is refused, as in
     * quick add; left out (the undo putting back an earlier save) nothing is asked.
     */
    freeConfirmed?: boolean;
  },
): Promise<void> {
  const before = await trx
    .selectFrom("dishes")
    .select(["name", "description", "name_en", "description_en", "kind", "base_price", "sku", "plu", "is_active"])
    .where("merchant_id", "=", actor.merchantId)
    .where("id", "=", dishId)
    .where("deleted_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (!before) throw new MenuError("Item menu tidak ditemukan.");
  if (beforeWrite) await beforeWrite(trx);
  if (!canChangePrice && toNumber(before.base_price) !== input.basePrice) {
    throw new MenuError("Akun Anda tidak punya izin mengubah harga.");
  }
  if (
    freeConfirmed !== undefined &&
    needsFreeConfirmation({ price: input.basePrice, canPrice: canChangePrice, confirmed: freeConfirmed, kind: input.kind, previousPrice: toNumber(before.base_price) })
  ) {
    throw new MenuError(FREE_CONFIRM_MESSAGE);
  }
  // The categories before the save go in the audit row too, so "Batalkan" can put them back.
  const beforeCategories = await trx
    .selectFrom("category_dishes as cd")
    .innerJoin("categories as c", "c.id", "cd.category_id")
    .select("cd.category_id")
    .where("c.merchant_id", "=", actor.merchantId)
    .where("cd.dish_id", "=", dishId)
    .execute();
  await trx
    .updateTable("dishes")
    .set({
      name: input.name,
      description: input.description,
      // Undefined leaves the column alone, so a save without the English fields keeps them.
      name_en: input.nameEn,
      description_en: input.descriptionEn,
      kind: input.kind,
      base_price: input.basePrice,
      sku: input.sku,
      plu: input.plu,
      is_active: input.isActive,
      updated_at: new Date(),
    })
    .where("merchant_id", "=", actor.merchantId)
    .where("id", "=", dishId)
    .execute();
  await replaceDishCategories(trx, actor.merchantId, dishId, input.kind === "item" ? categoryIds : []);
  await audit(trx, actor, "dishes", dishId, { ...before, categoryIds: beforeCategories.map((row) => row.category_id) }, { ...input, categoryIds });
}

export async function updateDish(
  db: Kysely<DB>,
  actor: Actor,
  dishId: string,
  input: DishInput,
  categoryIds: string[],
  options: Parameters<typeof updateDishIn>[5],
): Promise<void> {
  try {
    await db.transaction().execute((trx) => updateDishIn(trx, actor, dishId, input, categoryIds, options));
  } catch (error) {
    friendlyDbError(error);
  }
}

/**
 * Soft-deletes a dish. Refused while another dish offers it as an option, so no customization
 * group silently loses a choice; the message names where it is used.
 */
export async function deleteDish(db: Kysely<DB>, actor: Actor, dishId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const before = await trx
      .selectFrom("dishes")
      .select(["name"])
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", dishId)
      .where("deleted_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (!before) throw new MenuError("Item menu tidak ditemukan.");
    const parents = await trx
      .selectFrom("customization_options as o")
      .innerJoin("customization_groups as g", "g.id", "o.group_id")
      .innerJoin("dishes as parent", "parent.id", "g.parent_dish_id")
      .select("parent.name")
      .where("o.merchant_id", "=", actor.merchantId)
      .where("o.child_dish_id", "=", dishId)
      .where("parent.deleted_at", "is", null)
      .orderBy("parent.name")
      .execute();
    if (parents.length > 0) {
      const names = [...new Set(parents.map((p) => p.name))].join(", ");
      throw new MenuError(`Item ini masih jadi pilihan di: ${names}. Hapus pilihannya di sana dulu.`);
    }
    await trx.deleteFrom("category_dishes").where("dish_id", "=", dishId).execute();
    // Featured lists and time windows would keep pointing at a dish nobody can order.
    await trx.deleteFrom("featured_dishes").where("merchant_id", "=", actor.merchantId).where("dish_id", "=", dishId).execute();
    await trx.deleteFrom("menu_schedules").where("dish_id", "=", dishId).execute();
    // Its groups leave their shared groups (ADR-056) first, under the same family lock every group
    // edit takes, so an edit elsewhere never reaches a deleted item and a family left with one item
    // is that item's own again.
    const families = await trx
      .selectFrom("customization_groups")
      .select("shared_group_id")
      .where("merchant_id", "=", actor.merchantId)
      .where("parent_dish_id", "=", dishId)
      .where("shared_group_id", "is not", null)
      .execute();
    const sharedIds = [...new Set(families.map((g) => g.shared_group_id!))];
    if (sharedIds.length > 0) {
      await trx
        .selectFrom("customization_groups")
        .select("id")
        .where("merchant_id", "=", actor.merchantId)
        .where("shared_group_id", "in", sharedIds)
        .orderBy("id")
        .forUpdate()
        .execute();
      await trx
        .updateTable("customization_groups")
        .set({ shared_group_id: null })
        .where("merchant_id", "=", actor.merchantId)
        .where("parent_dish_id", "=", dishId)
        .execute();
      for (const sharedId of sharedIds) await clearLoneSharedGroup(trx, actor.merchantId, sharedId);
    }
    // The dish's own choices go with it. An option already on a past order stays for that order's
    // history, and so does its group; every other option and empty group is removed.
    await trx
      .deleteFrom("customization_options as o")
      .where("o.merchant_id", "=", actor.merchantId)
      .where("o.group_id", "in", (eb) =>
        eb.selectFrom("customization_groups").select("id").where("merchant_id", "=", actor.merchantId).where("parent_dish_id", "=", dishId),
      )
      .where(({ not, exists, selectFrom }) =>
        not(exists(selectFrom("order_items as oi").select("oi.id").whereRef("oi.customization_option_id", "=", "o.id"))),
      )
      .execute();
    await trx
      .deleteFrom("customization_groups as g")
      .where("g.merchant_id", "=", actor.merchantId)
      .where("g.parent_dish_id", "=", dishId)
      .where(({ not, exists, selectFrom }) => not(exists(selectFrom("customization_options as o").select("o.id").whereRef("o.group_id", "=", "g.id"))))
      .execute();
    await trx
      .updateTable("dishes")
      .set({ deleted_at: new Date(), is_active: false, updated_at: new Date() })
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", dishId)
      .execute();
    await audit(trx, actor, "dishes", dishId, before, { deleted: true });
  });
}

/**
 * How the dish appears on Servana Counter: an open price the cashier types within a range, and the
 * button colour. Switching the open price or changing its range is a price change, so it needs the
 * price permission; the colour needs only menu edit rights (checked by the caller).
 */
export async function saveDishCounterSettings(
  db: Kysely<DB>,
  actor: Actor,
  dishId: string,
  input: DishCounterSettings,
  { canChangePrice }: { canChangePrice: boolean },
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom("dishes")
      .select(["name", "kind", "is_open_price", "open_price_min", "open_price_max", "counter_color"])
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", dishId)
      .where("deleted_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw new MenuError("Item menu tidak ditemukan.");
    const before: DishCounterSettings = { openPrice: openPriceOf(row), counterColor: row.counter_color };
    const priceChanged = JSON.stringify(before.openPrice) !== JSON.stringify(input.openPrice);
    if (priceChanged && !canChangePrice) throw new MenuError("Akun Anda tidak punya izin mengubah harga.");
    if (input.openPrice) {
      if (row.kind !== "item") throw new MenuError("Harga terbuka hanya untuk menu sendiri, bukan untuk pilihan di menu lain.");
      // As a choice in another dish it would reach guests at that choice's fixed price.
      const parents = await trx
        .selectFrom("customization_options as o")
        .innerJoin("customization_groups as g", "g.id", "o.group_id")
        .innerJoin("dishes as parent", "parent.id", "g.parent_dish_id")
        .select("parent.name")
        .where("o.merchant_id", "=", actor.merchantId)
        .where("o.child_dish_id", "=", dishId)
        .where("parent.deleted_at", "is", null)
        .orderBy("parent.name")
        .execute();
      if (parents.length > 0) {
        const names = [...new Set(parents.map((p) => p.name))].join(", ");
        throw new MenuError(`${row.name} masih jadi pilihan di: ${names}. Keluarkan dari grup itu dulu sebelum memakai harga terbuka.`);
      }
    }
    await trx
      .updateTable("dishes")
      .set({
        is_open_price: input.openPrice !== null,
        open_price_min: input.openPrice?.min ?? null,
        open_price_max: input.openPrice?.max ?? null,
        counter_color: input.counterColor,
        updated_at: new Date(),
      })
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", dishId)
      .execute();
    await audit(trx, actor, "dishes", dishId, before, input);
  });
}

// ---------------------------------------------------------------- customization groups

async function assertDishOwned(trx: Transaction<DB>, merchantId: string, dishId: string): Promise<void> {
  const dish = await trx
    .selectFrom("dishes")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("id", "=", dishId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!dish) throw new MenuError("Item menu tidak ditemukan.");
}

async function assertNotOpenPrice(trx: Transaction<DB>, merchantId: string, dishId: string): Promise<void> {
  const dish = await trx
    .selectFrom("dishes")
    .select(["name", "is_open_price"])
    .where("merchant_id", "=", merchantId)
    .where("id", "=", dishId)
    .executeTakeFirst();
  if (dish?.is_open_price) {
    throw new MenuError(`${dish.name} berharga terbuka dan hanya dijual di kasir, jadi tidak bisa jadi pilihan di menu lain.`);
  }
}

async function getOwnedGroup(trx: Transaction<DB>, merchantId: string, groupId: string) {
  const group = await trx
    .selectFrom("customization_groups")
    .select(["id", "parent_dish_id", "name", "name_en", "min_select", "max_select", "shared_group_id"])
    .where("merchant_id", "=", merchantId)
    .where("id", "=", groupId)
    .executeTakeFirst();
  if (!group) throw new MenuError("Grup kustomisasi tidak ditemukan.");
  return group;
}

// ---------------------------------------------------------------- shared groups (ADR-056)

/**
 * Locks the group and every other group kept the same as it (same `shared_group_id`, same
 * merchant) in one statement, ordered by id, and returns the group as locked plus the other ids.
 * Every edit that touches a shared group calls this first, before any option row, so two staff
 * editing two copies take the same locks in the same order and never deadlock.
 */
async function lockFamily(trx: Transaction<DB>, merchantId: string, groupId: string) {
  // The id is read unlocked first; if it changed before the lock was taken, lock again.
  for (let attempt = 0; attempt < 3; attempt++) {
    const seen = await trx
      .selectFrom("customization_groups")
      .select("shared_group_id")
      .where("merchant_id", "=", merchantId)
      .where("id", "=", groupId)
      .executeTakeFirst();
    if (!seen) throw new MenuError("Grup kustomisasi tidak ditemukan.");
    const rows = await trx
      .selectFrom("customization_groups")
      .select(["id", "parent_dish_id", "name", "name_en", "min_select", "max_select", "shared_group_id"])
      .where("merchant_id", "=", merchantId)
      .where((eb) => (seen.shared_group_id ? eb.or([eb("id", "=", groupId), eb("shared_group_id", "=", seen.shared_group_id)]) : eb("id", "=", groupId)))
      .orderBy("id")
      .forUpdate()
      .execute();
    const group = rows.find((row) => row.id === groupId);
    if (!group) throw new MenuError("Grup kustomisasi tidak ditemukan.");
    if (group.shared_group_id !== seen.shared_group_id) continue;
    if (group.shared_group_id) {
      // A copy linked while this statement waited for its locks is not in `rows` (the statement saw
      // the family as it was when it started). Read the members again; if one was added, lock again,
      // so a rule edit never misses a copy (review of #189).
      const members = await trx
        .selectFrom("customization_groups")
        .select("id")
        .where("merchant_id", "=", merchantId)
        .where("shared_group_id", "=", group.shared_group_id)
        .execute();
      const locked = new Set(rows.map((row) => row.id));
      if (members.some((member) => !locked.has(member.id))) continue;
    }
    // A member that left meanwhile is no longer a copy.
    return { group, copies: rows.filter((row) => row.id !== groupId && row.shared_group_id === group.shared_group_id && row.shared_group_id !== null).map((row) => row.id) };
  }
  throw new MenuError("Grup ini sedang diubah di tempat lain. Coba simpan lagi.");
}

/** A shared group left on one item is that item's own again. */
async function clearLoneSharedGroup(trx: Transaction<DB>, merchantId: string, sharedGroupId: string | null): Promise<void> {
  if (!sharedGroupId) return;
  const left = await trx
    .selectFrom("customization_groups")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("shared_group_id", "=", sharedGroupId)
    .execute();
  if (left.length === 1) {
    await trx.updateTable("customization_groups").set({ shared_group_id: null }).where("merchant_id", "=", merchantId).where("id", "=", left[0].id).execute();
  }
}

/** "Lepas dari grup bersama": this copy changes on its own from now on; the others stay linked. */
export async function leaveSharedGroup(db: Kysely<DB>, actor: Actor, groupId: string): Promise<void> {
  try {
    await db.transaction().execute(async (trx) => {
      const { group } = await lockFamily(trx, actor.merchantId, groupId);
      if (!group.shared_group_id) return;
      await trx.updateTable("customization_groups").set({ shared_group_id: null }).where("merchant_id", "=", actor.merchantId).where("id", "=", groupId).execute();
      await clearLoneSharedGroup(trx, actor.merchantId, group.shared_group_id);
      await audit(trx, actor, "customization_groups", groupId, { sharedGroupId: group.shared_group_id }, { sharedGroupId: null });
    });
  } catch (error) {
    friendlyDbError(error);
  }
}

/**
 * The options of `groupIds` whose option dish is `childDishId`: the same option on each shared copy,
 * with the price each copy charges for it. A family that disagrees with itself is refused, never
 * silently settled — see `assertFamilyPricesAgree`.
 */
async function sameOptionOn(trx: Transaction<DB>, merchantId: string, groupIds: string[], childDishId: string) {
  if (groupIds.length === 0) return [];
  return trx
    .selectFrom("customization_options")
    .select(["id", "group_id", "price_delta"])
    .where("merchant_id", "=", merchantId)
    .where("group_id", "in", groupIds)
    .where("child_dish_id", "=", childDishId)
    .execute();
}

/**
 * One shared group charges one price for one option dish (ADR-056). Removing an option is per item,
 * so a family can be left holding different prices for the same dish; fanning an edit out over it
 * would then overwrite one item's price with another's, from an account that may not change prices.
 * Refuse instead and name the items, so staff align them first.
 *
 * A single row cannot disagree with itself, so `only` is the price the family is expected to hold
 * (the row being edited, or the price being added). A fan-out over rows that all agree is allowed.
 */
function assertFamilyPricesAgree(
  rows: { group_id: string; price_delta: string | number | bigint }[],
  names: Map<string, string>,
  only?: number,
) {
  const prices = rows.map((row) => toNumber(row.price_delta));
  const distinct = new Set(only === undefined ? prices : [only, ...prices]);
  // Every row already says the same price: the fan-out simply keeps them together.
  if (distinct.size <= 1) return;
  const items = rows.map((row) => names.get(row.group_id) ?? "item lain");
  throw new MenuError(
    `Pilihan ini sudah ada di ${items.join(", ")} dengan harga lain. Pakai harga yang sama, atau lepas grup ini dari grup bersama dulu.`,
  );
}

/** The item name of each group, for a message that says which items disagree. */
async function groupItemNames(trx: Transaction<DB>, merchantId: string, groupIds: string[]): Promise<Map<string, string>> {
  // `in ()` is not valid SQL, and an empty family needs no names.
  if (groupIds.length === 0) return new Map();
  const rows = await trx
    .selectFrom("customization_groups as g")
    .innerJoin("dishes as d", (join) => join.onRef("d.id", "=", "g.parent_dish_id").onRef("d.merchant_id", "=", "g.merchant_id"))
    .select(["g.id", "d.name"])
    .where("g.merchant_id", "=", merchantId)
    .where("g.id", "in", groupIds)
    .execute();
  return new Map(rows.map((row) => [row.id, row.name]));
}

export interface GroupInput {
  name: string;
  /** English for guests on EN; null clears it, and leaving it out keeps what is saved. */
  nameEn?: string | null;
  minSelect: number;
  maxSelect: number;
}

export async function createGroup(db: Kysely<DB>, actor: Actor, dishId: string, input: GroupInput): Promise<string> {
  return db.transaction().execute(async (trx) => {
    await assertDishOwned(trx, actor.merchantId, dishId);
    const last = await trx
      .selectFrom("customization_groups")
      .select((eb) => eb.fn.max("sort_order").as("max"))
      .where("merchant_id", "=", actor.merchantId)
      .where("parent_dish_id", "=", dishId)
      .executeTakeFirst();
    const row = await trx
      .insertInto("customization_groups")
      .values({
        merchant_id: actor.merchantId,
        parent_dish_id: dishId,
        name: input.name,
        name_en: input.nameEn ?? null,
        min_select: input.minSelect,
        max_select: input.maxSelect,
        sort_order: (last?.max ?? -1) + 1,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await audit(trx, actor, "customization_groups", row.id, undefined, { dishId, ...input });
    return row.id;
  });
}

/**
 * A required group must keep at least `minSelect` options on every item that carries it, or that
 * item can never be ordered and silently drops off the guest menu. Removing an option is per item
 * and a rule edit fans out to every copy, so both have to check each item's own count.
 */
async function assertRuleFitsOptions(
  trx: Transaction<DB>,
  merchantId: string,
  groupIds: string[],
  minSelect: number,
) {
  // An optional group (0) can always be left unpicked, whatever it holds.
  if (groupIds.length === 0 || minSelect === 0) return;
  // Count what the guest menu shows: an option whose dish is switched off or deleted is hidden there.
  const counts = await trx
    .selectFrom("customization_options as o")
    .innerJoin("dishes as child", (join) => join.onRef("child.id", "=", "o.child_dish_id").onRef("child.merchant_id", "=", "o.merchant_id"))
    .select((eb) => ["o.group_id", eb.fn.countAll<string>().as("n")])
    .where("o.merchant_id", "=", merchantId)
    .where("o.group_id", "in", groupIds)
    .where("child.deleted_at", "is", null)
    .where("child.is_active", "=", true)
    .groupBy("o.group_id")
    .execute();
  const have = new Map(counts.map((row) => [row.group_id, Number(row.n)]));
  const short = groupIds.filter((id) => (have.get(id) ?? 0) < minSelect);
  if (short.length === 0) return;
  const names = await groupItemNames(trx, merchantId, short);
  const where = short.map((id) => `${names.get(id) ?? "item lain"} (${have.get(id) ?? 0} pilihan)`);
  throw new MenuError(
    `Grup ini wajib dipilih ${minSelect}, tapi ${where.join(", ")} punya lebih sedikit pilihan. Tambah pilihannya atau kurangi jumlah wajibnya.`,
  );
}

/**
 * `seen` is what the form loaded: with it, only the fields typed in that form change, and a field
 * another tab changed meanwhile to something else is refused (#449, `mergeGroupEdit`).
 */
export async function updateGroup(db: Kysely<DB>, actor: Actor, groupId: string, edit: GroupInput, seen?: GroupValues): Promise<void> {
  try {
    await db.transaction().execute(async (trx) => {
      const { group: before, copies } = await lockFamily(trx, actor.merchantId, groupId);
      const merged = mergeGroupEdit(
        { name: before.name, nameEn: before.name_en, minSelect: before.min_select, maxSelect: before.max_select },
        edit,
        seen,
      );
      if (!merged.ok) throw new MenuError(merged.error);
      const input = merged.values;
      // Only a raised minimum can newly break an item; a rename or a looser rule on a group that is
      // still being filled (a new required group with no options yet) must keep saving.
      if (input.minSelect > before.min_select) await assertRuleFitsOptions(trx, actor.merchantId, [groupId, ...copies], input.minSelect);
      await trx
        .updateTable("customization_groups")
        .set({ name: input.name, name_en: input.nameEn, min_select: input.minSelect, max_select: input.maxSelect })
        .where("merchant_id", "=", actor.merchantId)
        .where("id", "in", [groupId, ...copies])
        .execute();
      await audit(trx, actor, "customization_groups", groupId, before, copies.length ? { ...input, sharedWith: copies } : input);
    });
  } catch (error) {
    friendlyDbError(error);
  }
}

export async function deleteGroup(db: Kysely<DB>, actor: Actor, groupId: string): Promise<void> {
  try {
    await db.transaction().execute(async (trx) => {
      const { group: before } = await lockFamily(trx, actor.merchantId, groupId);
      await trx
        .deleteFrom("customization_groups")
        .where("merchant_id", "=", actor.merchantId)
        .where("id", "=", groupId)
        .execute();
      // Only this item loses the group; its shared copies stay on the other items.
      await clearLoneSharedGroup(trx, actor.merchantId, before.shared_group_id);
      await audit(trx, actor, "customization_groups", groupId, before, undefined);
    });
  } catch (error) {
    friendlyDbError(error);
  }
}

export async function moveGroup(db: Kysely<DB>, actor: Actor, groupId: string, direction: "up" | "down"): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const group = await getOwnedGroup(trx, actor.merchantId, groupId);
    const rows = await trx
      .selectFrom("customization_groups")
      .select("id")
      .where("merchant_id", "=", actor.merchantId)
      .where("parent_dish_id", "=", group.parent_dish_id)
      .orderBy("sort_order")
      .orderBy("name")
      .forUpdate()
      .execute();
    const order = moveInOrder(
      rows.map((r) => r.id),
      groupId,
      direction,
    );
    for (const [index, id] of order.entries()) {
      await trx
        .updateTable("customization_groups")
        .set({ sort_order: index })
        .where("merchant_id", "=", actor.merchantId)
        .where("id", "=", id)
        .execute();
    }
  });
}

// ---------------------------------------------------------------- customization options

export type OptionChild =
  | { existingDishId: string }
  | { newModifier: { name: string; nameEn?: string | null; basePrice: number } };

export interface OptionInput {
  priceDelta: number;
  isDefault: boolean;
  maxQty: number;
  /**
   * The English name of the option's dish. It is that dish's own field, so it changes wherever the
   * dish is offered. Left out keeps what is saved.
   */
  childNameEn?: string | null;
}

/** Keeps defaults within max_select: in a pick-one group a new default replaces the old one. */
async function applyDefault(trx: Transaction<DB>, merchantId: string, groupId: string, optionId: string) {
  const group = await trx
    .selectFrom("customization_groups")
    .select("max_select")
    .where("merchant_id", "=", merchantId)
    .where("id", "=", groupId)
    .executeTakeFirstOrThrow();
  if (group.max_select === 1) {
    await trx
      .updateTable("customization_options")
      .set({ is_default: false })
      .where("merchant_id", "=", merchantId)
      .where("group_id", "=", groupId)
      .where("id", "!=", optionId)
      .execute();
    return;
  }
  const defaults = await trx
    .selectFrom("customization_options")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("merchant_id", "=", merchantId)
    .where("group_id", "=", groupId)
    .where("is_default", "=", true)
    .executeTakeFirstOrThrow();
  if (toNumber(defaults.n) > group.max_select) {
    throw new MenuError(`Pilihan bawaan di grup ini paling banyak ${group.max_select}.`);
  }
}

export async function addOption(
  db: Kysely<DB>,
  actor: Actor,
  groupId: string,
  child: OptionChild,
  input: OptionInput,
): Promise<string> {
  try {
    return await db.transaction().execute(async (trx) => {
      // The family lock also orders the sort_order reads below: no other edit adds to these groups meanwhile.
      const { copies } = await lockFamily(trx, actor.merchantId, groupId);
      let childDishId: string;
      if ("existingDishId" in child) {
        await assertDishOwned(trx, actor.merchantId, child.existingDishId);
        // Its price is typed at the till; as a choice it would reach guests at a fixed price.
        await assertNotOpenPrice(trx, actor.merchantId, child.existingDishId);
        childDishId = child.existingDishId;
      } else {
        const created = await trx
          .insertInto("dishes")
          .values({
            merchant_id: actor.merchantId,
            name: child.newModifier.name,
            name_en: child.newModifier.nameEn ?? null,
            kind: "modifier",
            base_price: child.newModifier.basePrice,
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        childDishId = created.id;
        await audit(trx, actor, "dishes", childDishId, undefined, { ...child.newModifier, kind: "modifier" });
      }
      // A copy that already offers this dish at another price is refused *before* anything is
      // written: fanning this one's price over it would change that item's guest price without
      // anyone editing that item (review of #180).
      const already = await sameOptionOn(trx, actor.merchantId, copies, childDishId);
      // The price being added is what the whole family would hold, so it is the one to compare.
      assertFamilyPricesAgree(already, await groupItemNames(trx, actor.merchantId, already.map((o) => o.group_id)), input.priceDelta);
      const offered = new Set(already.map((o) => o.group_id));
      const last = await trx
        .selectFrom("customization_options")
        .select((eb) => eb.fn.max("sort_order").as("max"))
        .where("merchant_id", "=", actor.merchantId)
        .where("group_id", "=", groupId)
        .executeTakeFirst();
      const row = await trx
        .insertInto("customization_options")
        .values({
          merchant_id: actor.merchantId,
          group_id: groupId,
          child_dish_id: childDishId,
          price_delta: input.priceDelta,
          is_default: input.isDefault,
          max_qty: input.maxQty,
          sort_order: (last?.max ?? -1) + 1,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      if (input.isDefault) await applyDefault(trx, actor.merchantId, groupId, row.id);
      await audit(trx, actor, "customization_options", row.id, undefined, { groupId, childDishId, ...input });
      // The same option goes on every shared copy that does not offer that dish yet.
      for (const copyId of copies.filter((id) => !offered.has(id))) {
        const lastOnCopy = await trx
          .selectFrom("customization_options")
          .select((eb) => eb.fn.max("sort_order").as("max"))
          .where("merchant_id", "=", actor.merchantId)
          .where("group_id", "=", copyId)
          .executeTakeFirst();
        const copy = await trx
          .insertInto("customization_options")
          .values({
            merchant_id: actor.merchantId,
            group_id: copyId,
            child_dish_id: childDishId,
            price_delta: input.priceDelta,
            is_default: input.isDefault,
            max_qty: input.maxQty,
            sort_order: (lastOnCopy?.max ?? -1) + 1,
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        if (input.isDefault) await applyDefault(trx, actor.merchantId, copyId, copy.id);
        await audit(trx, actor, "customization_options", copy.id, undefined, { groupId: copyId, childDishId, ...input, sharedFrom: row.id });
      }
      return row.id;
    });
  } catch (error) {
    friendlyDbError(error);
  }
}

async function getOwnedOption(trx: Transaction<DB>, merchantId: string, optionId: string) {
  const option = await trx
    .selectFrom("customization_options")
    .select(["id", "group_id", "child_dish_id", "price_delta", "is_default", "max_qty"])
    .where("merchant_id", "=", merchantId)
    .where("id", "=", optionId)
    .executeTakeFirst();
  if (!option) throw new MenuError("Pilihan tidak ditemukan.");
  return option;
}

export async function updateOption(
  db: Kysely<DB>,
  actor: Actor,
  optionId: string,
  input: OptionInput,
  { canChangePrice }: { canChangePrice: boolean },
): Promise<void> {
  try {
    await db.transaction().execute(async (trx) => {
      const { group_id: groupId } = await getOwnedOption(trx, actor.merchantId, optionId);
      const { copies } = await lockFamily(trx, actor.merchantId, groupId);
      // Read again under the family lock: every option write takes it first, so these prices are current.
      const before = await getOwnedOption(trx, actor.merchantId, optionId);
      const same = await sameOptionOn(trx, actor.merchantId, copies, before.child_dish_id);
      const siblings = same.filter((o) => o.id !== optionId);
      // The fan-out writes this one price onto every copy, so the gate judges every row it writes,
      // not only the row being edited (review of #180). With menu.price, saving is how staff bring a
      // family that disagrees (an old container's write, or old data) back to one price; the copies'
      // old prices go into the audit row. Without it, any row whose price would move is refused.
      const touching = [optionId, ...siblings.map((o) => o.id)];
      const repriced = siblings.filter((o) => toNumber(o.price_delta) !== input.priceDelta);
      const disagreeing = siblings.filter((o) => toNumber(o.price_delta) !== toNumber(before.price_delta));
      if (!canChangePrice && (repriced.length > 0 || toNumber(before.price_delta) !== input.priceDelta)) {
        if (disagreeing.length === 0) throw new MenuError("Akun Anda tidak punya izin mengubah harga.");
        const names = await groupItemNames(trx, actor.merchantId, disagreeing.map((o) => o.group_id));
        throw new MenuError(
          `Harga pilihan ini berbeda di ${disagreeing.map((o) => names.get(o.group_id) ?? "item lain").join(", ")}, dan menyimpannya mengubah harga di sana. Minta akun yang boleh mengubah harga untuk menyimpannya, atau lepas grup ini dari grup bersama.`,
        );
      }
      await trx
        .updateTable("customization_options")
        .set({ price_delta: input.priceDelta, is_default: input.isDefault, max_qty: input.maxQty })
        .where("merchant_id", "=", actor.merchantId)
        .where("id", "in", touching)
        .execute();
      if (input.isDefault) for (const o of same) await applyDefault(trx, actor.merchantId, o.group_id, o.id);
      if (input.childNameEn !== undefined) {
        const child = await trx
          .selectFrom("dishes")
          .select("name_en")
          .where("merchant_id", "=", actor.merchantId)
          .where("id", "=", before.child_dish_id)
          .executeTakeFirst();
        // Saving the option form unchanged must not rewrite the dish or its audit trail.
        if (child && child.name_en !== input.childNameEn) {
          await trx
            .updateTable("dishes")
            .set({ name_en: input.childNameEn, updated_at: new Date() })
            .where("merchant_id", "=", actor.merchantId)
            .where("id", "=", before.child_dish_id)
            .execute();
          await audit(trx, actor, "dishes", before.child_dish_id, { nameEn: child.name_en }, { nameEn: input.childNameEn });
        }
      }
      if (input.isDefault) await applyDefault(trx, actor.merchantId, before.group_id, optionId);
      await audit(trx, actor, "customization_options", optionId, before, same.length ? { ...input, sharedWith: same.map((o) => o.id), ...(disagreeing.length ? { alignedFrom: disagreeing.map((o) => ({ id: o.id, priceDelta: toNumber(o.price_delta) })) } : {}) } : input);
    });
  } catch (error) {
    friendlyDbError(error);
  }
}

/**
 * Removes the option from its group. The chosen dish itself stays, and so do the same option on the
 * group's shared copies (ADR-056): a copy's option may be on past orders or carry its own store
 * prices, so removing a choice is decided per item, like deleting a group.
 */
export async function removeOption(db: Kysely<DB>, actor: Actor, optionId: string): Promise<void> {
  try {
    await db.transaction().execute(async (trx) => {
      const before = await getOwnedOption(trx, actor.merchantId, optionId);
      await lockFamily(trx, actor.merchantId, before.group_id);
      // The group must still be fillable on this item once the option is gone (review of #180).
      // An optional group (min_select 0) may drop to no options; a required one may not.
      const group = await trx
        .selectFrom("customization_groups")
        .select(["id", "min_select", "parent_dish_id"])
        .where("merchant_id", "=", actor.merchantId)
        .where("id", "=", before.group_id)
        .executeTakeFirstOrThrow();
      // Counted as the guest menu counts: only options whose dish is on. Removing a hidden option
      // changes nothing guests see, so it is always allowed.
      const visible = await trx
        .selectFrom("customization_options as o")
        .innerJoin("dishes as child", (join) => join.onRef("child.id", "=", "o.child_dish_id").onRef("child.merchant_id", "=", "o.merchant_id"))
        .select(["o.id"])
        .where("o.merchant_id", "=", actor.merchantId)
        .where("o.group_id", "=", before.group_id)
        .where("child.deleted_at", "is", null)
        .where("child.is_active", "=", true)
        .execute();
      const removesVisible = visible.some((o) => o.id === optionId);
      if (removesVisible && visible.length - 1 < group.min_select) {
        throw new MenuError(
          `Grup ini wajib dipilih ${group.min_select}, jadi pilihan ini tidak bisa dihapus. Kurangi jumlah wajibnya dulu, atau hapus grupnya.`,
        );
      }
      // The option's name is its dish's: kept in the row so the history can say which option went (#268).
      const child = await trx
        .selectFrom("dishes")
        .select(["name"])
        .where("merchant_id", "=", actor.merchantId)
        .where("id", "=", before.child_dish_id)
        .executeTakeFirst();
      await trx.deleteFrom("customization_options").where("merchant_id", "=", actor.merchantId).where("id", "=", optionId).execute();
      // The item goes in the row, so the item's history still finds the removal once the option row is gone.
      await audit(trx, actor, "customization_options", optionId, { ...before, dishId: group.parent_dish_id, name: child?.name ?? null }, undefined);
    });
  } catch (error) {
    friendlyDbError(error);
  }
}

export async function moveOption(db: Kysely<DB>, actor: Actor, optionId: string, direction: "up" | "down"): Promise<void> {
  try {
    await db.transaction().execute(async (trx) => {
      const option = await getOwnedOption(trx, actor.merchantId, optionId);
      // Groups before options, as everywhere: the family lock comes first.
      const { copies } = await lockFamily(trx, actor.merchantId, option.group_id);
      const rows = await trx
        .selectFrom("customization_options")
        .select(["id", "child_dish_id"])
        .where("merchant_id", "=", actor.merchantId)
        .where("group_id", "=", option.group_id)
        .orderBy("sort_order")
        .forUpdate()
        .execute();
      const order = moveInOrder(
        rows.map((r) => r.id),
        optionId,
        direction,
      );
      for (const [index, id] of order.entries()) {
        await trx
          .updateTable("customization_options")
          .set({ sort_order: index })
          .where("merchant_id", "=", actor.merchantId)
          .where("id", "=", id)
          .execute();
      }
      // Shared copies take the same order, matched by option dish; one they lack keeps its place after.
      const childOf = new Map(rows.map((r) => [r.id, r.child_dish_id]));
      const rank = new Map(order.map((id, index) => [childOf.get(id)!, index]));
      for (const copyId of copies) {
        const copyRows = await trx
          .selectFrom("customization_options")
          .select(["id", "child_dish_id"])
          .where("merchant_id", "=", actor.merchantId)
          .where("group_id", "=", copyId)
          .orderBy("sort_order")
          .forUpdate()
          .execute();
        const sorted = copyRows
          .map((row, index) => ({ row, key: rank.get(row.child_dish_id) ?? order.length + index }))
          .sort((a, b) => a.key - b.key);
        for (const [index, { row }] of sorted.entries()) {
          await trx.updateTable("customization_options").set({ sort_order: index }).where("merchant_id", "=", actor.merchantId).where("id", "=", row.id).execute();
        }
      }
    });
  } catch (error) {
    friendlyDbError(error);
  }
}

/**
 * Adds a customization group with new or existing choices in one step, from AI suggestions or the
 * Studio form that takes a group and its choices together. Choices reuse a customization-only dish
 * with the same name (ignoring case).
 */
export async function addGroupWithOptions(
  db: Kysely<DB>,
  actor: Actor,
  dishId: string,
  group: GroupInput & { options: { name: string; priceDelta: number }[] },
  source: "ai_suggestion" | "studio" = "ai_suggestion",
): Promise<string> {
  // A required group with fewer options than it requires can never be filled, so guests could not order the dish.
  if (group.minSelect > group.options.length) {
    throw new MenuError(
      group.options.length === 0
        ? `Grup wajib perlu minimal ${group.minSelect} pilihan. Isi pilihannya, atau ubah jadi Boleh dilewati.`
        : `Grup ini wajib dipilih ${group.minSelect}, tapi baru punya ${group.options.length} pilihan. Tambah pilihan atau kurangi jumlah wajibnya.`,
    );
  }
  try {
    return await db.transaction().execute(async (trx) => {
      await assertDishOwned(trx, actor.merchantId, dishId);
      const last = await trx
        .selectFrom("customization_groups")
        .select((eb) => eb.fn.max("sort_order").as("max"))
        .where("merchant_id", "=", actor.merchantId)
        .where("parent_dish_id", "=", dishId)
        .executeTakeFirst();
      const created = await trx
        .insertInto("customization_groups")
        .values({
          merchant_id: actor.merchantId,
          parent_dish_id: dishId,
          name: group.name,
          name_en: group.nameEn ?? null,
          min_select: group.minSelect,
          max_select: group.maxSelect,
          sort_order: (last?.max ?? -1) + 1,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const modifiers = await trx
        .selectFrom("dishes")
        .select(["id", "name"])
        .where("merchant_id", "=", actor.merchantId)
        .where("kind", "=", "modifier")
        .where("deleted_at", "is", null)
        .execute();
      const byName = new Map(modifiers.map((m) => [m.name.toLowerCase(), m.id]));
      for (const [index, { name, priceDelta }] of group.options.entries()) {
        let childId = byName.get(name.toLowerCase());
        if (!childId) {
          const modifier = await trx
            .insertInto("dishes")
            .values({ merchant_id: actor.merchantId, name, kind: "modifier", base_price: 0 })
            .returning("id")
            .executeTakeFirstOrThrow();
          childId = modifier.id;
          byName.set(name.toLowerCase(), childId);
        }
        await trx
          .insertInto("customization_options")
          .values({ merchant_id: actor.merchantId, group_id: created.id, child_dish_id: childId, sort_order: index, price_delta: priceDelta })
          .execute();
      }
      await audit(trx, actor, "customization_groups", created.id, undefined, { dishId, ...group, source });
      return created.id;
    });
  } catch (error) {
    friendlyDbError(error);
  }
}

/** What the AI helpers may see about a dish: only what the merchant entered. */
export async function getDishContext(db: Kysely<DB>, merchantId: string, dishId: string) {
  const [dish, merchant] = await Promise.all([
    getDishDetail(db, merchantId, dishId),
    db.selectFrom("merchants").select("name").where("id", "=", merchantId).executeTakeFirstOrThrow(),
  ]);
  if (!dish) return null;
  const category = dish.categoryIds[0]
    ? await db
        .selectFrom("categories")
        .select("name")
        .where("merchant_id", "=", merchantId)
        .where("id", "=", dish.categoryIds[0])
        .executeTakeFirst()
    : undefined;
  return {
    merchantName: merchant.name,
    name: dish.name,
    category: category?.name ?? null,
    description: dish.description,
    existingGroups: dish.groups.map((g) => ({ name: g.name, options: g.options.map((o) => o.childName) })),
  };
}
