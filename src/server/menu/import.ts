import { randomUUID } from "node:crypto";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { priceNeedsConfirmation, type MenuDraft } from "./draft";
import type { Actor } from "./service";

export interface ImportSummary {
  categories: number;
  dishes: number;
  /** Dishes saved inactive because their price or one of their option prices is unknown. */
  withoutPrice: number;
  groups: number;
}

async function nextSortOrder(trx: Transaction<DB>, table: "categories", merchantId: string): Promise<number> {
  const row = await trx
    .selectFrom(table)
    .select((eb) => eb.fn.max("sort_order").as("max"))
    .where("merchant_id", "=", merchantId)
    .executeTakeFirst();
  return (row?.max ?? -1) + 1;
}

/**
 * Saves an approved draft in one transaction. Categories and customization choices with the same
 * name (ignoring case) as existing ones are reused, so importing a second page does not duplicate
 * "Minuman" or "Large". A dish without a price, or with an option whose extra price is unknown, is
 * saved inactive (unknown amounts as Rp0), so nothing is sold for free before the owner sets it. An
 * uncertain price the owner did not confirm on the review screen is saved the same way.
 * Without `canSetPrices` (the `menu.price` permission) every price is treated as unknown.
 */
export async function importMenuDraft(
  db: Kysely<DB>,
  actor: Actor,
  draft: MenuDraft,
  { canSetPrices }: { canSetPrices: boolean },
): Promise<ImportSummary> {
  return db.transaction().execute(async (trx) => {
    const merchantId = actor.merchantId;
    const summary: ImportSummary = { categories: 0, dishes: 0, withoutPrice: 0, groups: 0 };

    const categoryIds = new Map<string, string>();
    for (const row of await trx.selectFrom("categories").select(["id", "name"]).where("merchant_id", "=", merchantId).execute()) {
      categoryIds.set(row.name.toLowerCase(), row.id);
    }
    const modifierIds = new Map<string, string>();
    const modifiers = await trx
      .selectFrom("dishes")
      .select(["id", "name"])
      .where("merchant_id", "=", merchantId)
      .where("kind", "=", "modifier")
      .where("deleted_at", "is", null)
      .execute();
    for (const row of modifiers) modifierIds.set(row.name.toLowerCase(), row.id);

    let categoryOrder = await nextSortOrder(trx, "categories", merchantId);
    const categoryDishOrder = new Map<string, number>();

    for (const drafted of draft.dishes) {
      const dish = canSetPrices
        ? drafted
        : {
            ...drafted,
            price: null,
            groups: drafted.groups.map((g) => ({ ...g, options: g.options.map((o) => ({ ...o, priceDelta: null })) })),
          };
      // An uncertain price nobody confirmed counts as unknown, whatever the browser sent (#159).
      const priced = dish.price !== null && !priceNeedsConfirmation(dish) && dish.groups.every((g) => g.options.every((o) => o.priceDelta !== null));
      let categoryId: string | null = null;
      if (dish.category) {
        const key = dish.category.toLowerCase();
        categoryId = categoryIds.get(key) ?? null;
        if (!categoryId) {
          const created = await trx
            .insertInto("categories")
            .values({ merchant_id: merchantId, name: dish.category, sort_order: categoryOrder++ })
            .returning("id")
            .executeTakeFirstOrThrow();
          categoryId = created.id;
          categoryIds.set(key, categoryId);
          summary.categories += 1;
        }
      }

      const created = await trx
        .insertInto("dishes")
        .values({
          merchant_id: merchantId,
          name: dish.name,
          description: dish.description,
          kind: "item",
          base_price: dish.price ?? 0,
          is_active: priced,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      summary.dishes += 1;
      if (!priced) summary.withoutPrice += 1;

      if (categoryId) {
        if (!categoryDishOrder.has(categoryId)) {
          const last = await trx
            .selectFrom("category_dishes")
            .select((eb) => eb.fn.max("sort_order").as("max"))
            .where("category_id", "=", categoryId)
            .executeTakeFirst();
          categoryDishOrder.set(categoryId, (last?.max ?? -1) + 1);
        }
        const order = categoryDishOrder.get(categoryId)!;
        categoryDishOrder.set(categoryId, order + 1);
        await trx
          .insertInto("category_dishes")
          .values({ category_id: categoryId, dish_id: created.id, sort_order: order })
          .execute();
      }

      for (const [groupIndex, group] of dish.groups.entries()) {
        const groupRow = await trx
          .insertInto("customization_groups")
          .values({
            merchant_id: merchantId,
            parent_dish_id: created.id,
            name: group.name,
            min_select: group.minSelect,
            max_select: group.maxSelect,
            sort_order: groupIndex,
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        summary.groups += 1;

        for (const [optionIndex, option] of group.options.entries()) {
          const key = option.name.toLowerCase();
          let childId = modifierIds.get(key);
          if (!childId) {
            const modifier = await trx
              .insertInto("dishes")
              .values({ merchant_id: merchantId, name: option.name, kind: "modifier", base_price: 0 })
              .returning("id")
              .executeTakeFirstOrThrow();
            childId = modifier.id;
            modifierIds.set(key, childId);
          }
          await trx
            .insertInto("customization_options")
            .values({
              merchant_id: merchantId,
              group_id: groupRow.id,
              child_dish_id: childId,
              price_delta: option.priceDelta ?? 0,
              sort_order: optionIndex,
            })
            .execute();
        }
      }
    }

    await trx
      .insertInto("settings_audit_log")
      .values({
        merchant_id: merchantId,
        table_name: "menu_import",
        // One id per import, so two imports in the same millisecond never share a record.
        record_id: randomUUID(),
        changed_by: actor.membershipId,
        changed_via: "web_admin",
        new_value: JSON.stringify(summary),
      })
      .execute();
    return summary;
  });
}
