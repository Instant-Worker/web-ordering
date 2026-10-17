import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";

/*
 * Ingredient stock taken by orders (ADR-051). An order takes its ingredients when it goes to the
 * kitchen, the moments it takes dish stock: a pay-at-counter or open-bill order when it is placed
 * (order/place.ts, counter/orders.ts), an order paid online first when its payment is verified
 * (payments/online.ts) or the counter takes over its payment (counter/payments.ts). The counter's
 * settle calls it again for every order it settles; that is a no-op for items that already took.
 */

/**
 * One `sale` movement per order item and ingredient of its dish's recipe, valued at the store's last
 * purchase price (the merchant's price when the store has none), for items not voided. Once per
 * item: an item that already took ingredients takes nothing
 * more, even if its recipe changed since, and the partial unique index refuses a second `sale` for an
 * item and ingredient. Never refuses for lack of stock: the sale already happened, so a shortfall is
 * the store's to count and correct (stock may go negative).
 */
export async function takeOrderIngredients(trx: Kysely<DB>, merchantId: string, orderId: string): Promise<void> {
  await sql`
    INSERT INTO ingredient_movements (merchant_id, store_id, ingredient_id, type, qty_milli, value, order_id, order_item_id)
    SELECT o.merchant_id, o.store_id, r.ingredient_id, 'sale', -(r.qty_milli * oi.qty),
           -round((r.qty_milli * oi.qty)::numeric * coalesce(sp.pack_cost, i.pack_cost) / coalesce(sp.pack_qty_milli, i.pack_qty_milli))::bigint,
           o.id, oi.id
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id AND o.merchant_id = ${merchantId}
      JOIN recipe_lines r ON r.dish_id = oi.dish_id AND r.merchant_id = o.merchant_id
      JOIN ingredients i ON i.id = r.ingredient_id AND i.merchant_id = o.merchant_id AND i.deleted_at IS NULL
      LEFT JOIN ingredient_store_prices sp ON sp.store_id = o.store_id AND sp.ingredient_id = i.id AND sp.merchant_id = o.merchant_id
     WHERE oi.order_id = ${orderId}
       AND oi.voided_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM ingredient_movements m WHERE m.order_item_id = oi.id AND m.type = 'sale')
    ON CONFLICT (order_item_id, ingredient_id) WHERE type = 'sale' DO NOTHING`.execute(trx);
}

/**
 * Gives back what the given order items still have out, at the value they were taken at, once per
 * item and ingredient. An item that never took ingredients (voided before it went to the kitchen)
 * gives back nothing.
 */
export async function returnOrderIngredients(
  trx: Kysely<DB>,
  merchantId: string,
  orderId: string,
  itemIds: readonly string[],
  createdBy: string | null = null,
): Promise<void> {
  if (!itemIds.length) return;
  await sql`
    INSERT INTO ingredient_movements (merchant_id, store_id, ingredient_id, type, qty_milli, value, order_id, order_item_id, created_by)
    SELECT m.merchant_id, m.store_id, m.ingredient_id, 'sale_void', -sum(m.qty_milli), -sum(m.value), m.order_id, m.order_item_id, ${createdBy}::uuid
      FROM ingredient_movements m
     WHERE m.merchant_id = ${merchantId}
       AND m.order_id = ${orderId}
       AND m.order_item_id = ANY(${[...itemIds]}::uuid[])
       AND m.type IN ('sale', 'sale_void')
     GROUP BY m.merchant_id, m.store_id, m.ingredient_id, m.order_id, m.order_item_id
    HAVING sum(m.qty_milli) < 0
    ON CONFLICT (order_item_id, ingredient_id) WHERE type = 'sale_void' DO NOTHING`.execute(trx);
}
