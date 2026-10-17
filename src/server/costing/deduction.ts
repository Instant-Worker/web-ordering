import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";

/*
 * Ingredient stock taken by orders (ADR-051). An order takes its ingredients when it is paid: a
 * verified gateway payment (payments/online.ts) or the counter settling it (counter/payments.ts).
 * An order completes only after it is paid, so a pay-at-counter order is covered by the counter's
 * settle. Both callers hold the order's lock, the same moment takeOrderStock takes dish stock.
 */

/**
 * One `sale` movement per order item and ingredient of its dish's recipe, valued at today's purchase
 * cost, for items not voided. Once per order: an order that already took ingredients takes nothing,
 * and the partial unique index refuses a second `sale` for an item and ingredient. Never refuses for
 * lack of stock: the guest has paid, so a shortfall is the store's to count and correct.
 */
export async function takeOrderIngredients(trx: Kysely<DB>, merchantId: string, orderId: string): Promise<void> {
  await sql`
    INSERT INTO ingredient_movements (merchant_id, store_id, ingredient_id, type, qty_milli, value, order_id, order_item_id)
    SELECT o.merchant_id, o.store_id, r.ingredient_id, 'sale', -(r.qty_milli * oi.qty),
           -round((r.qty_milli * oi.qty)::numeric * i.pack_cost / i.pack_qty_milli)::bigint, o.id, oi.id
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id AND o.merchant_id = ${merchantId}
      JOIN recipe_lines r ON r.dish_id = oi.dish_id AND r.merchant_id = o.merchant_id
      JOIN ingredients i ON i.id = r.ingredient_id AND i.merchant_id = o.merchant_id AND i.deleted_at IS NULL
     WHERE oi.order_id = ${orderId}
       AND oi.voided_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM ingredient_movements m WHERE m.order_id = ${orderId} AND m.type = 'sale')
    ON CONFLICT (order_item_id, ingredient_id) WHERE type = 'sale' DO NOTHING`.execute(trx);
}

/**
 * Gives back what the given order items still have out, at the value they were taken at, once per
 * item and ingredient. An item that never took ingredients (voided before the order was paid)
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
