import { randomBytes } from "node:crypto";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import type { Actor } from "@/server/menu/service";
import { nextTableCodes } from "./qr";

export const TABLES_PER_ADD_MAX = 100;
export const TABLES_PER_STORE_MAX = 500;

export class StoreError extends Error {}

export interface StoreQr {
  id: string;
  code: string;
  name: string;
  dineIn: boolean;
  takeaway: boolean;
  tables: { id: string; code: string; qrToken: string }[];
}

/** A QR token that cannot be guessed from the table number. */
export function newQrToken(): string {
  return randomBytes(16).toString("base64url");
}

export async function listStoreQr(db: Kysely<DB>, merchantId: string): Promise<StoreQr[]> {
  const [stores, channels, tables] = await Promise.all([
    db
      .selectFrom("stores")
      .select(["id", "code", "name"])
      .where("merchant_id", "=", merchantId)
      .where("is_active", "=", true)
      .where("deleted_at", "is", null)
      .orderBy("name")
      .execute(),
    db
      .selectFrom("store_channels as sc")
      .innerJoin("stores as s", "s.id", "sc.store_id")
      .select(["sc.store_id", "sc.channel", "sc.dine_in_mode"])
      .where("s.merchant_id", "=", merchantId)
      .where("sc.is_enabled", "=", true)
      .execute(),
    db
      .selectFrom("dining_tables as t")
      .innerJoin("stores as s", "s.id", "t.store_id")
      .select(["t.id", "t.store_id", "t.code", "t.qr_token"])
      .where("s.merchant_id", "=", merchantId)
      .where("t.is_active", "=", true)
      .orderBy("t.store_id")
      .execute(),
  ]);
  return stores.map((store) => {
    const own = channels.filter((c) => c.store_id === store.id);
    return {
      id: store.id,
      code: store.code,
      name: store.name,
      dineIn: own.some((c) => c.channel === "dine_in" && c.dine_in_mode === "table_qr"),
      takeaway: own.some((c) => c.channel === "takeaway"),
      tables: tables
        .filter((t) => t.store_id === store.id)
        .map((t) => ({ id: t.id, code: t.code, qrToken: t.qr_token }))
        .sort((a, b) => a.code.localeCompare(b.code, "id", { numeric: true })),
    };
  });
}

/** Adds `count` numbered tables to a store, each with its own QR token. */
export async function addTables(db: Kysely<DB>, actor: Actor, storeId: string, count: number): Promise<void> {
  if (!Number.isInteger(count) || count < 1 || count > TABLES_PER_ADD_MAX) {
    throw new StoreError(`Jumlah meja 1 sampai ${TABLES_PER_ADD_MAX}.`);
  }
  await db.transaction().execute(async (trx) => {
    const store = await trx
      .selectFrom("stores")
      .select("id")
      .where("merchant_id", "=", actor.merchantId)
      .where("id", "=", storeId)
      .where("deleted_at", "is", null)
      .forUpdate()
      .executeTakeFirst();
    if (!store) throw new StoreError("Toko tidak ditemukan.");
    const existing = await trx.selectFrom("dining_tables").select("code").where("store_id", "=", storeId).execute();
    if (existing.length + count > TABLES_PER_STORE_MAX) {
      throw new StoreError(`Satu toko paling banyak ${TABLES_PER_STORE_MAX} meja.`);
    }
    const codes = nextTableCodes(
      existing.map((t) => t.code),
      count,
    );
    await trx
      .insertInto("dining_tables")
      .values(codes.map((code) => ({ store_id: storeId, code, qr_token: newQrToken() })))
      .execute();
    await trx
      .insertInto("settings_audit_log")
      .values({
        merchant_id: actor.merchantId,
        store_id: storeId,
        table_name: "dining_tables",
        record_id: codes.join(","),
        changed_by: actor.membershipId,
        changed_via: "web_admin",
        new_value: JSON.stringify({ added: codes }),
      })
      .execute();
  });
}

/** Replaces a table's QR token, so a copied or stolen QR stops working. */
export async function rotateTableQr(db: Kysely<DB>, actor: Actor, tableId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const updated = await trx
      .updateTable("dining_tables")
      .set({ qr_token: newQrToken(), qr_rotated_at: new Date() })
      .where("id", "=", tableId)
      .where("store_id", "in", (eb) => eb.selectFrom("stores").select("id").where("merchant_id", "=", actor.merchantId))
      .returning(["store_id", "code"])
      .executeTakeFirst();
    if (!updated) throw new StoreError("Meja tidak ditemukan.");
    await trx
      .insertInto("settings_audit_log")
      .values({
        merchant_id: actor.merchantId,
        store_id: updated.store_id,
        table_name: "dining_tables",
        record_id: tableId,
        changed_by: actor.membershipId,
        changed_via: "web_admin",
        new_value: JSON.stringify({ rotated: updated.code }),
      })
      .execute();
  });
}
