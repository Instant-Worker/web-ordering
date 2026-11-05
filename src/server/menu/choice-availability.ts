import type { Kysely } from "kysely";
import { pickCapacity } from "@/lib/menu/selection-rule";
import type { DB } from "@/server/db/types";
import { buildModifierTree, type TreeRows } from "@/server/order/menu-tree";
import { loadModifierRows } from "@/server/order/modifier-rows";

/**
 * The required groups of `dishId` a guest cannot fill with what is left (#449): too few options
 * available, at any level, the same test that marks the dish "Habis" on the guest menu.
 */
export function shortRequiredGroups(dishId: string, rows: TreeRows, maxDepth: number): string[] {
  return buildModifierTree(dishId, rows, maxDepth)
    .groups.filter((group) => pickCapacity(group.modifierOptions) < group.minSelections)
    .map((group) => group.name);
}

export interface ChoicesShortAt {
  storeId: string;
  storeName: string;
  /** The required groups with too few options left there. */
  groups: string[];
  /** True when the dish cannot be ordered on any of the store's ways of ordering; else only some. */
  everywhere: boolean;
}

/**
 * Where a dish cannot be ordered because a required choice ran out (R-STU-5-13): for each store and
 * channel staff may see (the item editor's per-branch rows), the guest menu's own test. Stores where
 * every required group can be filled are left out, and so are stores in `skipStoreIds`, where the
 * item is not sold at all (#567).
 */
export async function choicesShortAt(
  db: Kysely<DB>,
  merchantId: string,
  dishId: string,
  storeChannels: readonly { storeId: string; storeName: string; channel: string }[],
  skipStoreIds: ReadonlySet<string> = new Set(),
): Promise<ChoicesShortAt[]> {
  const checks = await Promise.all(
    storeChannels.filter((row) => !skipStoreIds.has(row.storeId)).map(async (row) => {
      const rows = await loadModifierRows(db, merchantId, [dishId], { storeId: row.storeId, channel: row.channel });
      return { ...row, groups: shortRequiredGroups(dishId, rows, rows.maxDepth) };
    }),
  );
  const byStore = new Map<string, ChoicesShortAt & { short: number; total: number }>();
  for (const check of checks) {
    const entry = byStore.get(check.storeId) ?? { storeId: check.storeId, storeName: check.storeName, groups: [], everywhere: false, short: 0, total: 0 };
    entry.total += 1;
    if (check.groups.length) {
      entry.short += 1;
      entry.groups = [...new Set([...entry.groups, ...check.groups])];
    }
    byStore.set(check.storeId, entry);
  }
  return [...byStore.values()]
    .filter((entry) => entry.short > 0)
    .map(({ short, total, ...entry }) => ({ ...entry, everywhere: short === total }));
}
