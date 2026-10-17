import type { Client } from "pg";

const MERCHANT_ID = "4e0d0000-0000-4000-8000-000000000001";
const STORE_ID = "4e0d0000-0000-4000-8000-000000000101";

/*
 * Demo ingredients and recipes for a few Nostro demo dishes, so Studio's food cost has something to
 * show in development (ADR-051). Every ingredient name says "(demo)": the quantities and purchase
 * prices are made up for the demo, not Nostro's recipes or suppliers' prices. Skipped when the
 * merchant already has ingredients, or when a dish below is missing from the demo menu.
 */
const INGREDIENTS = [
  // name, unit, pack cost in rupiah, pack size in thousandths of the unit, opening stock at Tebet
  { key: "beans", name: "Biji kopi espresso (demo)", unit: "g", packCost: 250_000, packQty: 1_000_000, opening: 2_000_000 },
  { key: "milk", name: "Susu segar (demo)", unit: "ml", packCost: 21_000, packQty: 1_000_000, opening: 10_000_000 },
  { key: "palm", name: "Gula aren cair (demo)", unit: "ml", packCost: 60_000, packQty: 1_000_000, opening: 2_000_000 },
  { key: "cup", name: "Gelas kertas 8 oz (demo)", unit: "pcs", packCost: 75_000, packQty: 50_000, opening: 200_000 },
] as const;

type Key = (typeof INGREDIENTS)[number]["key"];

const RECIPES: { dish: string; lines: [Key, number][] }[] = [
  { dish: "Hot Americano", lines: [["beans", 18_000], ["cup", 1_000]] },
  { dish: "Hot Cafe Latte Reguler", lines: [["beans", 18_000], ["milk", 180_000], ["cup", 1_000]] },
  { dish: "Kopi Susu Gula Aren", lines: [["beans", 18_000], ["milk", 150_000], ["palm", 25_000]] },
  { dish: "Additional Shot (Espresso)", lines: [["beans", 18_000]] },
];

export async function seedDemoRecipes(client: Client) {
  const existing = await client.query("SELECT 1 FROM ingredients WHERE merchant_id = $1 LIMIT 1", [MERCHANT_ID]);
  if (existing.rowCount) return false;
  const dishes = await client.query<{ id: string; name: string }>(
    "SELECT DISTINCT ON (name) id, name FROM dishes WHERE merchant_id = $1 AND deleted_at IS NULL AND name = ANY($2) ORDER BY name, created_at",
    [MERCHANT_ID, RECIPES.map((r) => r.dish)],
  );
  const dishId = new Map(dishes.rows.map((d) => [d.name, d.id]));
  if (RECIPES.some((r) => !dishId.has(r.dish))) return false;

  await client.query("BEGIN");
  try {
    const ids = new Map<Key, string>();
    for (const item of INGREDIENTS) {
      const row = await client.query<{ id: string }>(
        "INSERT INTO ingredients (merchant_id, name, unit, pack_cost, pack_qty_milli) VALUES ($1, $2, $3, $4, $5) RETURNING id",
        [MERCHANT_ID, item.name, item.unit, item.packCost, item.packQty],
      );
      ids.set(item.key, row.rows[0].id);
      await client.query(
        `INSERT INTO ingredient_movements (merchant_id, store_id, ingredient_id, type, qty_milli, value, reason)
         VALUES ($1, $2, $3, 'stock_in', $4::bigint, round($4::numeric * $5::numeric / $6::numeric)::bigint, 'Stok awal demo')`,
        [MERCHANT_ID, STORE_ID, row.rows[0].id, item.opening, item.packCost, item.packQty],
      );
    }
    for (const recipe of RECIPES) {
      for (const [index, [key, qty]] of recipe.lines.entries()) {
        await client.query(
          "INSERT INTO recipe_lines (merchant_id, dish_id, ingredient_id, qty_milli, sort_order) VALUES ($1, $2, $3, $4, $5)",
          [MERCHANT_ID, dishId.get(recipe.dish), ids.get(key), qty, index],
        );
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  return true;
}
