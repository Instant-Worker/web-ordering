import Link from "next/link";
import type { Kysely } from "kysely";
import { RecipeEditor, type RecipeOption, type RecipePrice, type RecipePriceSet } from "@/components/admin/RecipeEditor";
import { isPriceStale } from "@/lib/costing/quantity";
import { hasPermission } from "@/server/auth/policy";
import type { MerchantAccess } from "@/server/auth/service";
import { getRecipes, listIngredientChoices, type IngredientChoice } from "@/server/costing/ingredients";
import { dishSellingPrices } from "@/server/costing/report";
import type { DB } from "@/server/db/types";
import type { DishDetail } from "@/server/menu/service";
import { listStores } from "@/server/stores/config";
import { saveRecipeAction } from "../../stock/ingredients/actions";

/** Stores whose prices one page loads; staff with more pick the store on the ingredient page. */
const MAX_PRICE_STORES = 20;

function pricesOf(choices: IngredientChoice[]): Record<string, RecipePrice> {
  const now = Date.now();
  return Object.fromEntries(choices.map((i) => [i.id, { ...i.price, stale: isPriceStale(i.price.pricedAt, now) }]));
}

/**
 * The item's recipe and food cost (ADR-051). Recipes are edited with the menu (`menu.write`); costs
 * and purchase prices reach the page only for staff who manage stock or read reports, so a cashier's
 * role never receives them.
 */
export async function RecipeSection({
  db,
  access,
  slug,
  dish,
}: {
  db: Kysely<DB>;
  access: MerchantAccess & { isPlatformAdmin?: boolean };
  slug: string;
  dish: DishDetail;
}) {
  const canCost = hasPermission(access, "stock.manage") || hasPermission(access, "report.read");
  const canStock = hasPermission(access, "stock.manage");
  const canWrite = hasPermission(access, "menu.write");
  const isItem = dish.kind === "item" && !dish.openPrice;
  const optionIds = [...new Set(dish.groups.flatMap((g) => g.options.map((o) => o.childDishId)))];
  const [choices, base, stores] = await Promise.all([
    listIngredientChoices(db, access.merchantId, null),
    getRecipes(db, access.merchantId, [dish.id, ...optionIds], null),
    canCost ? listStores(db, access.merchantId, access.membershipId) : [],
  ]);
  const priceStores = stores.filter((s) => s.isActive).slice(0, MAX_PRICE_STORES);

  const priceSets: RecipePriceSet[] = await Promise.all(
    priceStores.map(async (store) => {
      const [atStore, optionRecipes, selling] = await Promise.all([
        listIngredientChoices(db, access.merchantId, store.id),
        getRecipes(db, access.merchantId, optionIds, store.id),
        isItem ? dishSellingPrices(db, access.merchantId, store.id, [dish.id]) : null,
      ]);
      return {
        storeId: store.id,
        storeName: store.name,
        timezone: store.timezone,
        prices: pricesOf(atStore),
        optionCosts: Object.fromEntries([...optionRecipes].map(([id, lines]) => [id, lines.reduce((sum, l) => sum + l.cost, 0)])),
        // The share divides by this branch's price for the item, as the menu list's badge does.
        sellingPrice: selling?.get(dish.id) ?? null,
      };
    }),
  );
  // A merchant without an active store the viewer can open still sees costs at its own prices.
  if (canCost && priceSets.length === 0) {
    priceSets.push({
      storeId: "",
      storeName: access.merchantName,
      timezone: "Asia/Jakarta",
      prices: pricesOf(choices),
      optionCosts: Object.fromEntries(optionIds.flatMap((id) => (base.has(id) ? [[id, base.get(id)!.reduce((s, l) => s + l.cost, 0)]] : []))),
      sellingPrice: null,
    });
  }

  const options: RecipeOption[] = dish.groups.flatMap((group) =>
    group.options.map((option) => ({
      childDishId: option.childDishId,
      groupName: group.name,
      name: option.childName,
      lines: base.get(option.childDishId)?.map((l) => ({ name: l.name, unit: l.unit, qtyMilli: l.qtyMilli })) ?? null,
    })),
  );

  return (
    <section aria-labelledby="recipe-title" className="admin-panel">
      <h2 id="recipe-title">Resep &amp; food cost</h2>
      <p className="admin-muted">
        {dish.kind === "item"
          ? `Bahan untuk satu porsi ${dish.name}. Saat pesanan masuk dapur, bahan ini berkurang dari stok cabang.`
          : `Bahan tambahan saat tamu memilih ${dish.name}, misalnya satu shot espresso. Dihitung di setiap item menu yang memakai pilihan ini.`}
      </p>
      {choices.length === 0 ? (
        <p className="admin-muted">
          Belum ada bahan.{" "}
          {canStock ? <Link href={`/admin/m/${slug}/stock/ingredients`}>Tambahkan bahan</Link> : "Minta staf yang mengatur stok menambahkan bahan"}{" "}
          dulu, lalu isi resepnya di sini.
        </p>
      ) : (
        <RecipeEditor
          action={saveRecipeAction.bind(null, slug, dish.id)}
          dishName={dish.name}
          ingredients={choices.map((i) => ({ id: i.id, name: i.name, unit: i.unit }))}
          lines={(base.get(dish.id) ?? []).map((line) => ({ ingredientId: line.ingredientId, qtyMilli: line.qtyMilli }))}
          price={isItem ? dish.basePrice : null}
          perOption={dish.kind !== "item"}
          canEdit={canWrite}
          priceSets={priceSets}
          options={options}
          menuHref={`/admin/m/${slug}/menu`}
        />
      )}
    </section>
  );
}
