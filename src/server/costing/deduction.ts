import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";

/*
 * Ingredient stock taken by orders (ADR-051). An order takes its ingredients when it goes to the
 * kitchen, the moments it takes dish stock: a pay-at-counter or open-bill order when it is placed
 * (order/place.ts, counter/orders.ts, also when an offline Counter replays it), an order paid online
 * first when its payment is verified (payments/online.ts) or the counter takes over its payment
 * (counter/payments.ts). A scheduled order (ADR-043) waits for its kitchen release
 * (releaseScheduledKitchenTickets), so it is valued at the prices of the day it is cooked. A guest
 * order paid per order at the counter waits for that payment (#442, counter/payments.ts). Every
 * caller may run again; an item that already took ingredients takes nothing more.
 */

/**
 * One `sale` movement per order item and ingredient of its dish's recipe, valued at the store's last
 * purchase price (the merchant's price when the store has none), for items not voided. Once per
 * item: an item that already took ingredients takes nothing more, even if its recipe changed since,
 * and the partial unique index refuses a second `sale` for an item and ingredient. A scheduled order
 * takes nothing until releaseScheduledKitchenTickets has claimed it (`kitchen_released_at`), whatever
 * the clock says, so the release is its one moment. Never refuses for lack of stock: the sale
 * already happened, so a shortfall is the store's to count and correct (stock may go negative).
 * Studio removes an ingredient's recipe lines when it archives it, so a line is never skipped here.
 * The value rounds half up like costOf (src/lib/costing/quantity.ts); tests/costing.test.ts holds the
 * two to the same result.
 */
export async function takeOrderIngredients(trx: Kysely<DB>, merchantId: string, orderId: string): Promise<void> {
  await sql`
    INSERT INTO ingredient_movements (merchant_id, store_id, ingredient_id, type, qty_milli, value, order_id, order_item_id)
    SELECT o.merchant_id, o.store_id, r.ingredient_id, 'sale', -(r.qty_milli * oi.qty),
           -round((r.qty_milli * oi.qty)::numeric * coalesce(sp.pack_cost, i.pack_cost) / coalesce(sp.pack_qty_milli, i.pack_qty_milli))::bigint,
           o.id, oi.id
      FROM order_items oi
      -- A test order (ADR-058) takes no ingredients.
      JOIN orders o ON o.id = oi.order_id AND o.merchant_id = ${merchantId} AND NOT o.is_test
      JOIN recipe_lines r ON r.dish_id = oi.dish_id AND r.merchant_id = o.merchant_id
      JOIN ingredients i ON i.id = r.ingredient_id AND i.merchant_id = o.merchant_id
      LEFT JOIN ingredient_store_prices sp ON sp.store_id = o.store_id AND sp.ingredient_id = i.id AND sp.merchant_id = o.merchant_id
     WHERE oi.order_id = ${orderId}
       AND oi.voided_at IS NULL
       AND (o.kitchen_release_at IS NULL OR o.kitchen_released_at IS NOT NULL)
       -- A guest order paid at the counter takes them when it is paid (#442).
       AND NOT o.kitchen_awaits_payment
       AND NOT EXISTS (SELECT 1 FROM ingredient_movements m WHERE m.order_item_id = oi.id AND m.type = 'sale')
    ON CONFLICT (order_item_id, ingredient_id) WHERE type = 'sale' DO NOTHING`.execute(trx);
}

/**
 * Counter voids no longer use this (#158): they settle per void event in src/server/counter/voids.ts,
 * where made food becomes waste. Kept for whole items that never reached the kitchen.
 *
 * Gives back what the given order items still have out, at the value they were taken at, once per
 * item and ingredient, but only for items the kitchen has not been sent yet: neither the item nor
 * the item it customizes has `kitchen_printed_at`. Food already sent to the kitchen was made, so its
 * sale stands and its cost stays in the period; recording it as waste ("bahan terbuang") is the waste
 * feature's (P14). An item that never took ingredients gives back nothing. A store without a kitchen
 * printer never marks items sent, so its voids give back.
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
    WITH RECURSIVE chain AS (
      SELECT oi.id AS item_id, oi.parent_order_item_id AS parent_id, oi.kitchen_printed_at
        FROM order_items oi
       WHERE oi.order_id = ${orderId} AND oi.id = ANY(${[...itemIds]}::uuid[])
      UNION ALL
      SELECT c.item_id, p.parent_order_item_id, p.kitchen_printed_at
        FROM chain c JOIN order_items p ON p.id = c.parent_id),
    sent AS (SELECT DISTINCT item_id FROM chain WHERE kitchen_printed_at IS NOT NULL)
    INSERT INTO ingredient_movements (merchant_id, store_id, ingredient_id, type, qty_milli, value, order_id, order_item_id, created_by)
    SELECT m.merchant_id, m.store_id, m.ingredient_id, 'sale_void', -sum(m.qty_milli), -sum(m.value), m.order_id, m.order_item_id, ${createdBy}::uuid
      FROM ingredient_movements m
     WHERE m.merchant_id = ${merchantId}
       AND m.order_id = ${orderId}
       AND m.order_item_id = ANY(${[...itemIds]}::uuid[])
       AND m.order_item_id NOT IN (SELECT item_id FROM sent)
       AND m.type IN ('sale', 'sale_void')
     GROUP BY m.merchant_id, m.store_id, m.ingredient_id, m.order_id, m.order_item_id
    HAVING sum(m.qty_milli) < 0
    ON CONFLICT (order_item_id, ingredient_id) WHERE type = 'sale_void' DO NOTHING`.execute(trx);
}
