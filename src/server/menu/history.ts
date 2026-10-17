import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { describeHistoryRow, dishSnapshot } from "@/lib/menu/history";
import { MenuError, updateDish, type Actor } from "./service";

export interface DishHistoryEntry {
  id: string;
  at: Date;
  /** The staff member's name; null for a change with no signed-in member (a script, the console). */
  by: string | null;
  summary: string;
}

/**
 * The latest changes to one item, its choice groups and their options, newest first, read from
 * settings_audit_log. A group or option removed since is still found by the item id its row names.
 */
export async function dishHistory(db: Kysely<DB>, merchantId: string, dishId: string, limit = 12): Promise<DishHistoryEntry[]> {
  const rows = await db
    .selectFrom("settings_audit_log as a")
    .leftJoin("memberships as m", (join) => join.onRef("m.id", "=", "a.changed_by").onRef("m.merchant_id", "=", "a.merchant_id"))
    .leftJoin("users as u", "u.id", "m.user_id")
    .select(["a.id", "a.table_name", "a.old_value", "a.new_value", "a.created_at", "u.full_name"])
    .where("a.merchant_id", "=", merchantId)
    .where((eb) =>
      eb.or([
        eb.and([eb("a.table_name", "=", "dishes"), eb("a.record_id", "=", dishId)]),
        eb.and([
          eb("a.table_name", "=", "customization_groups"),
          eb.or([
            eb(
              "a.record_id",
              "in",
              eb.selectFrom("customization_groups").select(sql<string>`id::text`.as("id")).where("merchant_id", "=", merchantId).where("parent_dish_id", "=", dishId),
            ),
            eb(sql<string>`a.new_value->>'dishId'`, "=", dishId),
            eb(sql<string>`a.old_value->>'parent_dish_id'`, "=", dishId),
          ]),
        ]),
        eb.and([
          eb("a.table_name", "=", "customization_options"),
          eb(
            "a.record_id",
            "in",
            eb
              .selectFrom("customization_options as o")
              .innerJoin("customization_groups as g", "g.id", "o.group_id")
              .select(sql<string>`o.id::text`.as("id"))
              .where("o.merchant_id", "=", merchantId)
              .where("g.parent_dish_id", "=", dishId),
          ),
        ]),
      ]),
    )
    .orderBy("a.created_at", "desc")
    .orderBy("a.id", "desc")
    .limit(limit)
    .execute();
  return rows.map((row) => ({
    id: String(row.id),
    at: new Date(row.created_at),
    by: row.full_name,
    summary: describeHistoryRow({ id: String(row.id), tableName: row.table_name, oldValue: row.old_value, newValue: row.new_value }),
  }));
}

/** The item's last saved change, when "Batalkan" can put it back: a save of the item's info and price. */
export async function undoableDishChange(db: Kysely<DB>, merchantId: string, dishId: string): Promise<{ id: string; summary: string } | null> {
  const last = await db
    .selectFrom("settings_audit_log")
    .select(["id", "table_name", "old_value", "new_value"])
    .where("merchant_id", "=", merchantId)
    .where("table_name", "=", "dishes")
    .where("record_id", "=", dishId)
    .orderBy("created_at", "desc")
    .orderBy("id", "desc")
    .executeTakeFirst();
  if (!last || !dishSnapshot(last.old_value) || !dishSnapshot(last.new_value)) return null;
  return { id: String(last.id), summary: describeHistoryRow({ id: String(last.id), tableName: "dishes", oldValue: last.old_value, newValue: last.new_value }) };
}

/**
 * "Batalkan": puts the item back as it was before its last info save. That save must still be the
 * last change to the item (`expectedId`), so an undo never overwrites a change made after it. The
 * undo is a save of its own, so undoing again brings the change back.
 */
export async function undoLastDishChange(
  db: Kysely<DB>,
  actor: Actor,
  dishId: string,
  expectedId: string,
  { canChangePrice }: { canChangePrice: boolean },
): Promise<void> {
  const last = await undoableDishChange(db, actor.merchantId, dishId);
  if (!last || last.id !== expectedId) throw new MenuError("Item ini sudah berubah lagi, jadi perubahan itu tidak bisa dibatalkan. Muat ulang halaman.");
  const row = await db.selectFrom("settings_audit_log").select("old_value").where("merchant_id", "=", actor.merchantId).where("id", "=", expectedId).executeTakeFirstOrThrow();
  const before = dishSnapshot(row.old_value)!;
  let categoryIds = before.categoryIds;
  if (categoryIds === null) {
    // Rows from before the editor recorded categories keep the categories the item has now.
    const now = await db
      .selectFrom("category_dishes as cd")
      .innerJoin("categories as c", "c.id", "cd.category_id")
      .select("cd.category_id")
      .where("c.merchant_id", "=", actor.merchantId)
      .where("cd.dish_id", "=", dishId)
      .execute();
    categoryIds = now.map((r) => r.category_id);
  } else if (categoryIds.length > 0) {
    // A category deleted since cannot be put back.
    const alive = await db.selectFrom("categories").select("id").where("merchant_id", "=", actor.merchantId).where("id", "in", categoryIds).execute();
    const ids = new Set(alive.map((r) => r.id));
    categoryIds = categoryIds.filter((id) => ids.has(id));
  }
  const input = {
    name: before.name,
    description: before.description,
    nameEn: before.nameEn,
    descriptionEn: before.descriptionEn,
    kind: before.kind,
    basePrice: before.basePrice,
    sku: before.sku,
    plu: before.plu,
    isActive: before.isActive,
  };
  await updateDish(db, actor, dishId, input, categoryIds, { canChangePrice });
}
