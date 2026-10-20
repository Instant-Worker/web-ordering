import "server-only";
import { sql, type Kysely, type Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { accessibleStoreIds } from "@/server/stores/access";
import { MenuError, audit, type Actor } from "./service";

/*
 * Finished-goods stock as Studio staff see it: which dishes are counted, how many are on the shelf
 * of each store, and three plain actions (goods came in, goods went out, we counted the shelf).
 * Every change is a `stock_movements` row, the same ledger Servana Counter writes; the database
 * trigger keeps `store_stock.qty_on_hand` in step. Counter-only concerns (shifts, offline sync)
 * stay in src/server/counter/stock.ts.
 */

export type StockAction = "in" | "out" | "count";
/** Why goods went out. Waste is its own movement type so reports can tell spoilage from other use. */
export type StockOutReason = "waste" | "own_use" | "transfer" | "other";

export const STOCK_OUT_REASONS: Record<StockOutReason, string> = {
  waste: "Rusak atau basi",
  own_use: "Dipakai sendiri atau dicicip",
  transfer: "Dikirim ke toko lain",
  other: "Lainnya",
};

/** Labels for the history, in the words staff use. */
export const MOVEMENT_LABELS: Record<string, string> = {
  stock_in: "Stok masuk",
  stock_out: "Stok keluar",
  waste: "Rusak atau basi",
  sale: "Terjual",
  sale_void: "Batal jual, stok kembali",
  refund: "Refund, stok kembali",
  adjustment: "Koreksi",
  opname: "Hitung ulang",
};

export interface StockRow {
  dishId: string;
  name: string;
  qtyOnHand: number;
  lowStockAt: number | null;
  autoSoldOut: boolean;
  /** "not_sold": the store does not sell the item at all (#421), so 0 left there is not "Habis". */
  state: "ok" | "low" | "out" | "not_sold";
}

export interface StockMovementRow {
  id: string;
  dishName: string;
  type: string;
  qty: number;
  reason: string | null;
  createdAt: Date;
  byName: string | null;
}

type Db = Kysely<DB> | Transaction<DB>;

/** The store, when it is the merchant's and the account may manage it; ingredients use it too. */
export async function assertStore(db: Db, actor: Actor, storeId: string) {
  const store = await db
    .selectFrom("stores")
    .select(["id", "name"])
    .where("merchant_id", "=", actor.merchantId)
    .where("id", "=", storeId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  const allowed = await accessibleStoreIds(db, actor.merchantId, actor.membershipId);
  if (!store || (allowed && !allowed.has(store.id))) throw new MenuError("Toko tidak ditemukan.");
  return store;
}

async function trackedDish(db: Db, merchantId: string, dishId: string) {
  const dish = await db
    .selectFrom("dishes")
    .select(["id", "name", "track_stock"])
    .where("merchant_id", "=", merchantId)
    .where("id", "=", dishId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!dish) throw new MenuError("Item menu tidak ditemukan.");
  if (!dish.track_stock) throw new MenuError(`Stok ${dish.name} belum dihitung. Nyalakan hitung stok dulu.`);
  return dish;
}

export function stockState(qtyOnHand: number, lowStockAt: number | null, autoSoldOut: boolean): StockRow["state"] {
  if (qtyOnHand <= 0) return autoSoldOut ? "out" : "low";
  if (lowStockAt !== null && qtyOnHand <= lowStockAt) return "low";
  return "ok";
}

/** Dishes of the merchant that count stock, with what one store has on hand. */
export async function listStoreStock(db: Kysely<DB>, actor: Actor, storeId: string): Promise<StockRow[]> {
  await assertStore(db, actor, storeId);
  const rows = await db
    .selectFrom("dishes as d")
    .leftJoin("store_stock as s", (join) => join.onRef("s.dish_id", "=", "d.id").on("s.store_id", "=", storeId))
    .select(["d.id", "d.name", "s.qty_on_hand", "s.low_stock_at", "s.auto_sold_out", (eb) =>
      eb.exists(eb.selectFrom("store_dish_not_sold as ns").select("ns.dish_id").whereRef("ns.dish_id", "=", "d.id").where("ns.store_id", "=", storeId)).as("not_sold")])
    .where("d.merchant_id", "=", actor.merchantId)
    .where("d.track_stock", "=", true)
    .where("d.deleted_at", "is", null)
    .orderBy("d.name")
    .execute();
  return rows.map((row) => {
    const qtyOnHand = Number(row.qty_on_hand ?? 0);
    const lowStockAt = row.low_stock_at === null ? null : Number(row.low_stock_at);
    const autoSoldOut = row.auto_sold_out ?? true;
    const state = row.not_sold ? "not_sold" : stockState(qtyOnHand, lowStockAt, autoSoldOut);
    return { dishId: row.id, name: row.name, qtyOnHand, lowStockAt, autoSoldOut, state };
  });
}

/** The latest stock changes at one store, newest first, for every dish or one. */
export async function listStockMovements(
  db: Kysely<DB>,
  actor: Actor,
  storeId: string,
  options: { dishId?: string; limit?: number } = {},
): Promise<StockMovementRow[]> {
  await assertStore(db, actor, storeId);
  let query = db
    .selectFrom("stock_movements as m")
    .innerJoin("dishes as d", "d.id", "m.dish_id")
    .leftJoin("memberships as ms", "ms.id", "m.created_by")
    .leftJoin("users as u", "u.id", "ms.user_id")
    .select(["m.id", "d.name as dish_name", "m.type", "m.qty", "m.reason", "m.created_at", "u.full_name as by_name"])
    .where("m.store_id", "=", storeId)
    .where("d.merchant_id", "=", actor.merchantId);
  if (options.dishId) query = query.where("m.dish_id", "=", options.dishId);
  const rows = await query.orderBy("m.created_at", "desc").limit(options.limit ?? 20).execute();
  return rows.map((row) => ({
    id: row.id,
    dishName: row.dish_name,
    type: row.type,
    qty: Number(row.qty),
    reason: row.reason,
    createdAt: row.created_at,
    byName: row.by_name,
  }));
}

/** On-hand per store for one dish, for the dish page. Stores the account may not manage are left out. */
export async function dishStockByStore(db: Kysely<DB>, actor: Actor, dishId: string) {
  const allowed = await accessibleStoreIds(db, actor.merchantId, actor.membershipId);
  const rows = await db
    .selectFrom("stores as st")
    .leftJoin("store_stock as s", (join) => join.onRef("s.store_id", "=", "st.id").on("s.dish_id", "=", dishId))
    .select(["st.id", "st.name", "s.qty_on_hand", "s.low_stock_at", "s.auto_sold_out", (eb) =>
      eb.exists(eb.selectFrom("store_dish_not_sold as ns").select("ns.dish_id").whereRef("ns.store_id", "=", "st.id").where("ns.dish_id", "=", dishId)).as("not_sold")])
    .where("st.merchant_id", "=", actor.merchantId)
    .where("st.deleted_at", "is", null)
    .orderBy("st.name")
    .execute();
  return rows
    .filter((row) => !allowed || allowed.has(row.id))
    .map((row) => {
      const qtyOnHand = Number(row.qty_on_hand ?? 0);
      const lowStockAt = row.low_stock_at === null ? null : Number(row.low_stock_at);
      const state: StockRow["state"] = row.not_sold ? "not_sold" : stockState(qtyOnHand, lowStockAt, row.auto_sold_out ?? true);
      return { storeId: row.id, storeName: row.name, qtyOnHand, state };
    });
}

/** Turns stock counting for a dish on or off at every store. Movements already recorded are kept. */
export async function setDishTracksStock(db: Kysely<DB>, actor: Actor, dishId: string, on: boolean): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const dish = await trx
      .selectFrom("dishes")
      .select(["id", "track_stock"])
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", dishId)
      .where("deleted_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (!dish) throw new MenuError("Item menu tidak ditemukan.");
    if (dish.track_stock === on) return;
    await trx.updateTable("dishes").set({ track_stock: on, updated_at: new Date() }).where("id", "=", dishId).execute();
    await audit(trx, actor, "dishes", dishId, { trackStock: dish.track_stock }, { trackStock: on });
  });
}

export interface StockChange {
  storeId: string;
  dishId: string;
  action: StockAction;
  /** Whole pieces: how many came in or went out, or how many are on the shelf for a count. */
  qty: number;
  outReason?: StockOutReason;
  note?: string | null;
}

/**
 * Records one change and returns the new on-hand. A count records only the difference from what the
 * system expected, so sales made while counting are not lost; a count that matches records nothing.
 */
export async function recordStockChange(db: Kysely<DB>, actor: Actor, change: StockChange): Promise<number> {
  return db.transaction().execute(async (trx) => {
    await assertStore(trx, actor, change.storeId);
    await trackedDish(trx, actor.merchantId, change.dishId);
    const current = await trx
      .selectFrom("store_stock")
      .select("qty_on_hand")
      .where("store_id", "=", change.storeId)
      .where("dish_id", "=", change.dishId)
      .forUpdate()
      .executeTakeFirst();
    const onHand = Number(current?.qty_on_hand ?? 0);
    const note = change.note?.trim() || null;

    let type: string;
    let qty: number;
    let reason: string | null = note;
    if (change.action === "in") {
      if (change.qty <= 0) throw new MenuError("Jumlah masuk harus lebih dari 0.");
      type = "stock_in";
      qty = change.qty;
    } else if (change.action === "out") {
      if (change.qty <= 0) throw new MenuError("Jumlah keluar harus lebih dari 0.");
      if (change.qty > onHand) throw new MenuError(`Stok tinggal ${onHand}. Tidak bisa mengeluarkan ${change.qty}.`);
      const why = change.outReason ?? "other";
      if (why === "other" && !note) throw new MenuError("Tulis alasan stok keluar.");
      type = why === "waste" ? "waste" : "stock_out";
      qty = -change.qty;
      reason = [STOCK_OUT_REASONS[why], note].filter(Boolean).join(": ");
    } else {
      if (change.qty < 0) throw new MenuError("Hasil hitung tidak boleh kurang dari 0.");
      type = "opname";
      qty = change.qty - onHand;
      reason = note ?? "Hitung ulang";
      if (qty === 0) return onHand;
    }

    await trx
      .insertInto("stock_movements")
      .values({
        store_id: change.storeId,
        dish_id: change.dishId,
        type,
        qty: qty.toFixed(3),
        reason,
        created_by: actor.membershipId,
      })
      .execute();
    return onHand + qty;
  });
}

/** When to warn that stock is low, and whether the dish sells out by itself at 0. */
export async function saveStockSettings(
  db: Kysely<DB>,
  actor: Actor,
  input: { storeId: string; dishId: string; lowStockAt: number | null; autoSoldOut: boolean },
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await assertStore(trx, actor, input.storeId);
    await trackedDish(trx, actor.merchantId, input.dishId);
    const values = { low_stock_at: input.lowStockAt === null ? null : String(input.lowStockAt), auto_sold_out: input.autoSoldOut };
    await trx
      .insertInto("store_stock")
      .values({ store_id: input.storeId, dish_id: input.dishId, ...values })
      .onConflict((oc) => oc.columns(["store_id", "dish_id"]).doUpdateSet({ ...values, updated_at: sql`now()` }))
      .execute();
    await audit(trx, actor, "store_stock", `${input.storeId}:${input.dishId}`, undefined, input);
  });
}
