import "server-only";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { MenuPushError, enqueueMenuPush } from "@/server/pos/menu-jobs";
import { accessibleStoreIds } from "@/server/stores/access";
import { MenuError, audit, type Actor } from "./service";

/*
 * "Tidak dijual di cabang ini" (#421, PM 20 Okt 2026): a branch that does not sell a menu item at all,
 * one row per branch and item in `store_dish_not_sold` (migration 0089). Guests and the till there do
 * not see it, the POS menu leaves it out, and it is not "Habis" (`store_dish_prices.is_available`).
 * A branch with no row sells the item, so a branch added later sells the whole menu.
 */

/** The active branches that do not sell `dishId`, of those the membership may manage (null: every branch). */
export async function dishNotSoldStores(
  db: Kysely<DB> | Transaction<DB>,
  merchantId: string,
  dishId: string,
  membershipId: string | null,
): Promise<{ id: string; name: string }[]> {
  const allowed = await accessibleStoreIds(db, merchantId, membershipId);
  const rows = await db
    .selectFrom("store_dish_not_sold as ns")
    .innerJoin("stores as s", "s.id", "ns.store_id")
    .innerJoin("dishes as d", "d.id", "ns.dish_id")
    .select(["s.id", "s.name"])
    .where("s.merchant_id", "=", merchantId)
    .where("d.merchant_id", "=", merchantId)
    .where("ns.dish_id", "=", dishId)
    .where("s.is_active", "=", true)
    .where("s.deleted_at", "is", null)
    .orderBy("s.name")
    .execute();
  return allowed ? rows.filter((row) => allowed.has(row.id)) : rows;
}

/**
 * Records that every branch but `storeId` does not sell a new item (quick add, #421). The branches are
 * the merchant's as they are now; one added later sells it.
 */
export async function notSoldElsewhere(trx: Transaction<DB>, actor: Actor, dishId: string, storeId: string): Promise<void> {
  const stores = await trx
    .selectFrom("stores")
    .select("id")
    .where("merchant_id", "=", actor.merchantId)
    .where("id", "!=", storeId)
    .where("deleted_at", "is", null)
    .orderBy("name")
    .execute();
  if (!stores.length) return;
  await trx
    .insertInto("store_dish_not_sold")
    .values(stores.map((store) => ({ store_id: store.id, dish_id: dishId })))
    .onConflict((oc) => oc.doNothing())
    .execute();
  await audit(trx, actor, "store_dish_not_sold", dishId, undefined, { source: "quick_add", notSoldAt: stores.map((store) => store.id) });
}

/** The permission to change which branches sell an item (PM, #421): a menu change, not availability. */
export const SELL_AT_STORE_PERMISSION = "menu.write";

/**
 * Whether the actor may change which branches sell an item, read from the membership's role in the
 * database rather than trusted from the caller. A platform admin (no membership, or a support
 * membership, ADR-033) may; a staff membership needs `menu.write` on its role.
 */
export async function canChangeWhereSold(db: Kysely<DB> | Transaction<DB>, actor: Actor): Promise<boolean> {
  if (!actor.membershipId) return true;
  const membership = await db
    .selectFrom("memberships as m")
    .leftJoin("role_permissions as rp", (join) => join.onRef("rp.role_id", "=", "m.role_id").on("rp.permission_code", "=", SELL_AT_STORE_PERMISSION))
    .select(["m.is_platform_support", "rp.permission_code"])
    .where("m.id", "=", actor.membershipId)
    .where("m.merchant_id", "=", actor.merchantId)
    .where("m.status", "=", "active")
    .executeTakeFirst();
  return Boolean(membership && (membership.is_platform_support || membership.permission_code));
}

/**
 * "Jual di cabang ini" in the item editor: the branch sells the item again, on its enabled channels,
 * with any price or "Habis" it had per channel. Needs `menu.write` (Owner, or a role that may change
 * the menu; a kasir with only menu.availability is refused) and a branch the staff member manages.
 * A per-channel switch-off left at that branch (an item quick-added before migration 0089) is cleared
 * in the same transaction, so the item does not come back as Habis (Hermes on #533). The branch's POS
 * menu now holds the item, so a menu push is queued for it (none without a POS).
 */
export async function sellDishAtStore(
  db: Kysely<DB>,
  actor: Actor,
  dishId: string,
  storeId: string,
): Promise<{ changed: boolean; menuPush: "queued" | "none" | "failed" | null }> {
  if (!(await canChangeWhereSold(db, actor))) throw new MenuError("Akun Anda tidak punya izin mengubah cabang yang menjual item ini.");
  const changed = await db.transaction().execute(async (trx) => {
    const dish = await trx
      .selectFrom("dishes")
      .select("id")
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", dishId)
      .where("deleted_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (!dish) throw new MenuError("Item menu tidak ditemukan.");
    const allowed = await accessibleStoreIds(trx, actor.merchantId, actor.membershipId);
    const store = await trx
      .selectFrom("stores")
      .select("id")
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", storeId)
      .where("deleted_at", "is", null)
      .executeTakeFirst();
    if (!store || (allowed && !allowed.has(storeId))) throw new MenuError("Cabang tidak ditemukan. Muat ulang halaman.");
    const removed = await trx.deleteFrom("store_dish_not_sold").where("store_id", "=", storeId).where("dish_id", "=", dishId).executeTakeFirst();
    // Sold there already (another tab, or a second tap): nothing changed, nothing to record.
    if (Number(removed.numDeletedRows) === 0) return false;
    const cleared = await trx
      .updateTable("store_dish_prices")
      .set({ is_available: true })
      .where("store_id", "=", storeId)
      .where("dish_id", "=", dishId)
      .where("is_available", "=", false)
      .returning("channel")
      .execute();
    const habisCleared = cleared.map((row) => row.channel).sort();
    await audit(trx, actor, "store_dish_not_sold", dishId, { notSoldAt: storeId }, habisCleared.length ? { soldAt: storeId, habisCleared } : { soldAt: storeId });
    return true;
  });
  // After the commit, so the push job reads the menu with the item in it.
  // Returned so the action can say when the push could not be queued (#552); null when nothing changed.
  return { changed, menuPush: changed ? await queueMenuPushAfterSale(db, actor, storeId) : null };
}

/**
 * Queues the branch's POS menu push after "Jual di cabang ini" has committed. The sale stands either
 * way, so a push that cannot be queued (the branch left the account in between) is reported as
 * "failed" rather than thrown into an error page for a change that succeeded (Hermes on #533); the
 * menu can be sent again from the branch's page. "none": the branch has no POS.
 */
export async function queueMenuPushAfterSale(db: Kysely<DB>, actor: Actor, storeId: string): Promise<"queued" | "none" | "failed"> {
  try {
    return (await enqueueMenuPush(db, actor, storeId)) ? "queued" : "none";
  } catch (error) {
    if (error instanceof MenuPushError) return "failed";
    throw error;
  }
}
