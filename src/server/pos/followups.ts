// ESB: dihapus permanen nanti
import "server-only";
import type { Kysely } from "kysely";
import { hasPermission } from "@/server/auth/policy";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import { accessibleStoreIds } from "@/server/stores/access";

/*
 * "Ubah di POS" (#158, ADR-057). Counter adds a row when it voids or cancels an order the POS already
 * has, because no ESB endpoint to change a pushed order is known (assumption). A manager makes the
 * same change in the POS by hand and ticks it here; the tick is audited.
 */

export interface FollowupActor extends Actor {
  permissions: ReadonlySet<string>;
  isPlatformAdmin?: boolean;
}

export class PosFollowupError extends Error {}

export interface PosFollowup {
  id: string;
  kind: "void" | "cancel";
  detail: string;
  orderNo: string;
  storeId: string;
  storeName: string;
  timezone: string;
  createdAt: Date;
}

/** Staff who void or cancel on Counter are the ones who can change the order in the POS. */
export function canHandleFollowups(actor: { isPlatformAdmin?: boolean; permissions: ReadonlySet<string> }): boolean {
  return hasPermission(actor, "order.void") || hasPermission(actor, "order.cancel");
}

/** Open rows of the merchant's stores the actor manages, oldest first. */
export async function listPosFollowups(db: Kysely<DB>, actor: FollowupActor): Promise<PosFollowup[]> {
  if (!canHandleFollowups(actor)) return [];
  const stores = await accessibleStoreIds(db, actor.merchantId, actor.membershipId);
  if (stores && stores.size === 0) return [];
  let query = db
    .selectFrom("pos_followups as f")
    .innerJoin("orders as o", (join) => join.onRef("o.id", "=", "f.order_id").onRef("o.merchant_id", "=", "f.merchant_id"))
    .innerJoin("stores as s", (join) => join.onRef("s.id", "=", "f.store_id").onRef("s.merchant_id", "=", "f.merchant_id"))
    .select(["f.id", "f.kind", "f.detail", "f.created_at", "f.store_id", "o.order_no", "s.name as store_name", "s.timezone"])
    .where("f.merchant_id", "=", actor.merchantId)
    .where("f.done_at", "is", null);
  if (stores) query = query.where("f.store_id", "in", [...stores]);
  const rows = await query.orderBy("f.created_at").orderBy("f.id").limit(200).execute();
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind as PosFollowup["kind"],
    detail: row.detail,
    orderNo: row.order_no,
    storeId: row.store_id,
    storeName: row.store_name,
    timezone: row.timezone,
    createdAt: row.created_at,
  }));
}

/** "Sudah diubah": the manager made the change in the POS. */
export async function markPosFollowupDone(db: Kysely<DB>, actor: FollowupActor, input: { id: string; storeId: string }, now: Date = new Date()) {
  if (!canHandleFollowups(actor)) throw new PosFollowupError("Akun Anda tidak punya izin membatalkan item atau pesanan.");
  if (!isUuid(input.id) || !isUuid(input.storeId)) throw new PosFollowupError("Catatan tidak ditemukan.");
  const stores = await accessibleStoreIds(db, actor.merchantId, actor.membershipId);
  if (stores && !stores.has(input.storeId)) throw new PosFollowupError("Catatan tidak ditemukan.");
  await db.transaction().execute(async (trx) => {
    const row = await trx
      .updateTable("pos_followups")
      .set({ done_at: now, done_by: actor.membershipId })
      .where("id", "=", input.id)
      .where("merchant_id", "=", actor.merchantId)
      .where("store_id", "=", input.storeId)
      .where("done_at", "is", null)
      .returning(["id", "order_id", "kind"])
      .executeTakeFirst();
    if (!row) throw new PosFollowupError("Catatan ini sudah ditandai atau tidak ditemukan.");
    await audit(trx, actor, "pos_followups", row.id, { done_at: null }, { done_at: now.toISOString(), order_id: row.order_id, kind: row.kind });
  });
}
