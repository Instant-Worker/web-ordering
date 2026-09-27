import "server-only";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import type { Actor } from "@/server/menu/service";

export class StoreAccessError extends Error {}

/**
 * Stores a membership may manage: null means every store of the merchant. A membership with rows in
 * `membership_stores` is limited to those; one without rows, or a platform admin (no membership, or a
 * support membership that kept the store list of a disabled staff membership, ADR-033), is not limited.
 */
export async function accessibleStoreIds(
  db: Kysely<DB> | Transaction<DB>,
  merchantId: string,
  membershipId: string | null,
): Promise<Set<string> | null> {
  if (!membershipId) return null;
  const rows = await db
    .selectFrom("membership_stores as ms")
    .innerJoin("stores as s", "s.id", "ms.store_id")
    .innerJoin("memberships as m", "m.id", "ms.membership_id")
    .select("ms.store_id")
    .where("ms.membership_id", "=", membershipId)
    .where("s.merchant_id", "=", merchantId)
    .where("m.is_platform_support", "=", false)
    .execute();
  return rows.length ? new Set(rows.map((row) => row.store_id)) : null;
}

/**
 * Loads a store of the actor's merchant that the actor may manage and locks its row for the rest of
 * the transaction, so two edits of one store's settings apply one after the other.
 */
export async function lockStore(trx: Transaction<DB>, actor: Actor, storeId: string) {
  const store = await trx
    .selectFrom("stores")
    .selectAll()
    .where("merchant_id", "=", actor.merchantId)
    .where("id", "=", storeId)
    .where("deleted_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  const allowed = await accessibleStoreIds(trx, actor.merchantId, actor.membershipId);
  if (!store || (allowed && !allowed.has(store.id))) throw new StoreAccessError("Toko tidak ditemukan.");
  return store;
}
