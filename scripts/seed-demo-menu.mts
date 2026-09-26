import type { Client } from "pg";
import { nostroMenuGroups, officialMenuPhotos } from "../src/lib/catalog/fixture";

const MERCHANT_ID = "4e0d0000-0000-4000-8000-000000000001";
const STORE_ID = "4e0d0000-0000-4000-8000-000000000101";

/**
 * Loads the Nostro demo menu into the database once, so Servana Order and Servana Studio show the same
 * dishes in development. Only Nostro's own photos become dish photos; the preview's generated pictures
 * stay out of the database. Skipped when the merchant already has dishes.
 */
export async function seedDemoMenu(client: Client) {
  const existing = await client.query("SELECT 1 FROM dishes WHERE merchant_id = $1 LIMIT 1", [MERCHANT_ID]);
  if (existing.rowCount) return false;

  await client.query("BEGIN");
  try {
    for (const [groupIndex, group] of nostroMenuGroups.entries()) {
      const name =
        group.section === "Foods" || group.section === "Pastries & Cakes"
          ? group.category
          : `${group.section.replace(" Drinks", "")} · ${group.category}`;
      const category = await client.query<{ id: string }>(
        "INSERT INTO categories (merchant_id, name, sort_order) VALUES ($1, $2, $3) RETURNING id",
        [MERCHANT_ID, name, groupIndex],
      );
      for (const [itemIndex, [sourceId, dishName, price, available, description]] of group.items.entries()) {
        const dish = await client.query<{ id: string }>(
          "INSERT INTO dishes (merchant_id, name, description, base_price, plu) VALUES ($1, $2, $3, $4, $5) RETURNING id",
          [MERCHANT_ID, dishName, description ?? null, price, sourceId],
        );
        const dishId = dish.rows[0].id;
        await client.query("INSERT INTO category_dishes (category_id, dish_id, sort_order) VALUES ($1, $2, $3)", [
          category.rows[0].id,
          dishId,
          itemIndex,
        ]);
        if (!available) {
          await client.query(
            "INSERT INTO store_dish_prices (store_id, dish_id, channel, is_available) VALUES ($1, $2, 'dine_in', false), ($1, $2, 'takeaway', false)",
            [STORE_ID, dishId],
          );
        }
        const photo = officialMenuPhotos[sourceId];
        if (photo) {
          await client.query("INSERT INTO dish_images (dish_id, url, alt, is_primary) VALUES ($1, $2, $3, true)", [
            dishId,
            photo,
            `Foto ${dishName}`,
          ]);
        }
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  return true;
}
