import "server-only";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import type { Catalog } from "@/server/counter/catalog";
import type { OrderLine } from "@/server/counter/orders";
import { loadStoreSchedules } from "@/server/menu/highlights";
import { localClock, rangesContain } from "@/server/stores/hours";

/*
 * Whether the dishes of an order can be sold on the guest menu right now, beyond what buildOrderLines
 * checks: schedules and stock. Shared by placement (place.ts, which answers the guest) and by a late
 * payment's check before it revives an expired order (late-payment.ts), so both apply the same rules.
 */

/** The first top-level line whose dish is off the guest menu now (no category on schedule, or off its own schedule), if any. */
export async function offScheduleLine(
  db: Kysely<DB> | Transaction<DB>,
  catalog: Catalog,
  lines: readonly OrderLine[],
  timezone: string,
  now: Date,
): Promise<OrderLine | null> {
  const schedules = await loadStoreSchedules(db, catalog.merchantId, catalog.storeId);
  const clock = localClock(now, timezone);
  const onSchedule = (ranges: Parameters<typeof rangesContain>[0] | undefined) => !ranges?.length || rangesContain(ranges, clock);
  for (const line of lines.filter((l) => l.depth === 0)) {
    const dish = catalog.dishes.get(line.dishId);
    const listed = dish?.categoryIds.some((categoryId) => onSchedule(schedules.categories.get(categoryId)));
    if (!dish || !listed || !onSchedule(schedules.dishes.get(dish.id))) return line;
  }
  return null;
}

/** How many of each stock-tracked dish the order takes. */
export function stockNeeded(lines: readonly OrderLine[], catalog: Catalog): Map<string, number> {
  const needed = new Map<string, number>();
  for (const line of lines) {
    if (catalog.dishes.get(line.dishId)?.trackStock) needed.set(line.dishId, (needed.get(line.dishId) ?? 0) + line.qty);
  }
  return needed;
}

export interface StockShortfall {
  dishId: string;
  name: string;
  onHand: number;
}

/** The first auto-sold-out dish with less on hand than the order needs, if any. */
export function shortStock(
  needed: ReadonlyMap<string, number>,
  stock: ReadonlyMap<string, { onHand: number; autoSoldOut: boolean }>,
  catalog: Catalog,
): StockShortfall | null {
  for (const [dishId, qty] of needed) {
    const row = stock.get(dishId);
    const onHand = row?.onHand ?? 0;
    if ((row?.autoSoldOut ?? true) && onHand < qty) return { dishId, name: catalog.dishes.get(dishId)?.name ?? "Menu", onHand };
  }
  return null;
}

/** The catalog's own stock, as shortStock reads it. */
export function catalogStock(catalog: Catalog): Map<string, { onHand: number; autoSoldOut: boolean }> {
  return new Map([...catalog.dishes.values()].map((d) => [d.id, { onHand: d.qtyOnHand ?? 0, autoSoldOut: d.autoSoldOut }]));
}
