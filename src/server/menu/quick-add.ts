import "server-only";
import { randomUUID } from "node:crypto";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import type { ObjectStorage } from "@/server/storage/object-storage";
import { reusableGroups, type GroupRow, type ReusableGroup } from "@/lib/menu/reusable-groups";
import type { ProcessedPhoto } from "./photo";
import { insertDishPhotoRow, putDishPhoto, removeDishPhotoFiles, type StoredDishPhoto } from "./photos";
import { MenuError, audit, friendlyDbError, insertDish, type Actor } from "./service";

export const QUICK_ADD_MAX_GROUPS = 10;

/** The customization groups on the merchant's menu dishes, one entry per distinct group, for the quick-add picker. */
export async function listReusableGroups(db: Kysely<DB>, merchantId: string): Promise<ReusableGroup[]> {
  const [groups, options] = await Promise.all([
    db
      .selectFrom("customization_groups as g")
      .innerJoin("dishes as d", (join) => join.onRef("d.id", "=", "g.parent_dish_id").onRef("d.merchant_id", "=", "g.merchant_id"))
      .select(["g.id", "g.name", "g.name_en", "g.min_select", "g.max_select", "g.parent_dish_id"])
      .where("g.merchant_id", "=", merchantId)
      .where("d.kind", "=", "item")
      .where("d.deleted_at", "is", null)
      .orderBy("d.name")
      .orderBy("g.sort_order")
      .execute(),
    db
      .selectFrom("customization_options as o")
      .innerJoin("customization_groups as g", (join) => join.onRef("g.id", "=", "o.group_id").onRef("g.merchant_id", "=", "o.merchant_id"))
      .innerJoin("dishes as child", (join) => join.onRef("child.id", "=", "o.child_dish_id").onRef("child.merchant_id", "=", "o.merchant_id"))
      .select(["o.group_id", "o.child_dish_id", "o.price_delta", "child.name", "child.name_en", "child.is_active"])
      .where("o.merchant_id", "=", merchantId)
      .where("child.deleted_at", "is", null)
      .orderBy("o.sort_order")
      .orderBy("child.name")
      .execute(),
  ]);
  const rows: GroupRow[] = groups.map((g) => ({
    id: g.id,
    dishId: g.parent_dish_id,
    name: g.name,
    nameEn: g.name_en,
    minSelect: g.min_select,
    maxSelect: g.max_select,
    options: options
      .filter((o) => o.group_id === g.id)
      .map((o) => ({ childDishId: o.child_dish_id, name: o.name, nameEn: o.name_en, priceDelta: Number(o.price_delta), isActive: o.is_active })),
  }));
  return reusableGroups(rows);
}

/**
 * Copies groups of other menu dishes onto `dishId`, in the order given: the rule, the options with
 * the same child dishes, and each option's per-store prices. Every group must be the merchant's.
 */
async function copyGroups(trx: Transaction<DB>, actor: Actor, dishId: string, groupIds: string[]): Promise<void> {
  if (groupIds.length === 0) return;
  const sources = await trx
    .selectFrom("customization_groups as g")
    .innerJoin("dishes as d", (join) => join.onRef("d.id", "=", "g.parent_dish_id").onRef("d.merchant_id", "=", "g.merchant_id"))
    .select(["g.id", "g.name", "g.name_en", "g.min_select", "g.max_select"])
    .where("g.merchant_id", "=", actor.merchantId)
    .where("g.id", "in", groupIds)
    .where("d.deleted_at", "is", null)
    .execute();
  if (sources.length !== groupIds.length) throw new MenuError("Grup pilihan tidak ditemukan. Muat ulang halaman.");
  const byId = new Map(sources.map((g) => [g.id, g]));
  for (const [index, sourceId] of groupIds.entries()) {
    const source = byId.get(sourceId)!;
    const group = await trx
      .insertInto("customization_groups")
      .values({
        merchant_id: actor.merchantId,
        parent_dish_id: dishId,
        name: source.name,
        name_en: source.name_en,
        min_select: source.min_select,
        max_select: source.max_select,
        sort_order: index,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const options = await trx
      .selectFrom("customization_options as o")
      .innerJoin("dishes as child", (join) => join.onRef("child.id", "=", "o.child_dish_id").onRef("child.merchant_id", "=", "o.merchant_id"))
      .select(["o.id", "o.child_dish_id", "o.price_delta", "o.is_default", "o.max_qty", "o.sort_order"])
      .where("o.merchant_id", "=", actor.merchantId)
      .where("o.group_id", "=", sourceId)
      .where("child.deleted_at", "is", null)
      .execute();
    for (const option of options) {
      const copy = await trx
        .insertInto("customization_options")
        .values({
          merchant_id: actor.merchantId,
          group_id: group.id,
          child_dish_id: option.child_dish_id,
          price_delta: option.price_delta,
          is_default: option.is_default,
          max_qty: option.max_qty,
          sort_order: option.sort_order,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const prices = await trx.selectFrom("option_price_overrides").select(["store_id", "channel", "price_delta"]).where("option_id", "=", option.id).execute();
      if (prices.length > 0) {
        await trx.insertInto("option_price_overrides").values(prices.map((price) => ({ ...price, option_id: copy.id }))).execute();
      }
    }
    await audit(trx, actor, "customization_groups", group.id, undefined, { dishId, copiedFrom: sourceId, source: "quick_add" });
  }
}

export interface QuickAddInput {
  name: string;
  basePrice: number;
  categoryIds: string[];
  /** Groups of other dishes to copy onto the new dish, in this order. */
  groupIds: string[];
  /** Already processed by `processDishPhoto`; null for a dish without a photo. */
  photo: ProcessedPhoto | null;
  tidy: boolean;
}

/**
 * Adds a menu dish with its categories, copied customization groups and photo in one step. The photo
 * goes to storage first under the new dish's id and the rows are written in one transaction after; a
 * refused save removes the file again, so nothing is left half made.
 */
export async function quickAddDish(db: Kysely<DB>, storage: ObjectStorage | null, actor: Actor, input: QuickAddInput): Promise<string> {
  if (new Set(input.groupIds).size !== input.groupIds.length) throw new MenuError("Grup yang sama dipilih dua kali.");
  if (input.groupIds.length > QUICK_ADD_MAX_GROUPS) throw new MenuError(`Pilih paling banyak ${QUICK_ADD_MAX_GROUPS} grup.`);
  if (input.photo && !storage) throw new MenuError("Upload foto belum diaktifkan di server ini.");
  const dishId = randomUUID();
  let stored: StoredDishPhoto | null = null;
  if (input.photo && storage) stored = await putDishPhoto(storage, actor.merchantId, dishId, input.photo);
  try {
    return await db.transaction().execute(async (trx) => {
      await insertDish(
        trx,
        actor,
        { name: input.name, description: null, kind: "item", basePrice: input.basePrice, sku: null, plu: null, isActive: true },
        input.categoryIds,
        dishId,
      );
      await copyGroups(trx, actor, dishId, input.groupIds);
      if (stored) await insertDishPhotoRow(trx, actor, dishId, stored, { tidy: input.tidy });
      return dishId;
    });
  } catch (error) {
    if (stored && storage) await removeDishPhotoFiles(storage, stored);
    if (error instanceof MenuError) throw error;
    friendlyDbError(error);
  }
}
