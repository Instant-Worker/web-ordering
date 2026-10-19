import { randomBytes } from "node:crypto";
import type { Kysely, Transaction } from "kysely";
import { TABLES_ON_CREATE_MAX } from "@/lib/stores/branch";
import type { DB } from "@/server/db/types";
import type { Actor } from "@/server/menu/service";
import { StoreAccessError, accessibleStoreIds, lockStore } from "./access";
import { nextTableCodes } from "./qr";

/** One limit for the new-store form and "Tambah meja" (review of #202). */
export const TABLES_PER_ADD_MAX = TABLES_ON_CREATE_MAX;
export const TABLES_PER_STORE_MAX = 500;

export class StoreError extends Error {}

export interface StoreQr {
  id: string;
  code: string;
  name: string;
  /** Dine in by table QR. */
  dineIn: boolean;
  /** Dine in on in any mode and open to guests, for an order mode based on dine in. */
  dineInEnabled: boolean;
  takeaway: boolean;
  /** Dine in runs for the cashier but guests may not order it ("Hanya di kasir", #355), so no table QR works. */
  dineInCashierOnly: boolean;
  /** Dine in's mode while the store runs it, whoever may order it; null when dine in is off. */
  dineInMode: "table_qr" | "counter" | null;
  tables: { id: string; code: string; qrToken: string; area: string | null; capacity: number | null; isActive: boolean }[];
}

/**
 * The order modes whose QR the Meja & QR tab shows: enabled, with their own base channel on. A mode based
 * on dine in (room service) keeps its QR when takeaway is off, and the other way round (review of #210).
 */
export function modesWithQr<M extends { isEnabled: boolean; baseChannel: string }>(modes: readonly M[], store: Pick<StoreQr, "dineInEnabled" | "takeaway">): M[] {
  return modes.filter((mode) => mode.isEnabled && (mode.baseChannel === "takeaway" ? store.takeaway : mode.baseChannel === "dine_in" && store.dineInEnabled));
}

/**
 * Why the Meja & QR tab shows no table QR, from dine in's mode and who may order it, so its sentence names
 * only the switches that really give the owner a table QR (review 5566965777). Null when the table QR works.
 */
export type DineInQrNote = "cashier_only" | "counter" | "counter_cashier_only" | "off";

export function dineInQrNote(qr: Pick<StoreQr, "dineIn" | "dineInCashierOnly" | "dineInMode">): DineInQrNote | null {
  if (qr.dineIn) return null;
  if (qr.dineInMode === "counter") return qr.dineInCashierOnly ? "counter_cashier_only" : "counter";
  if (qr.dineInMode === "table_qr" && qr.dineInCashierOnly) return "cashier_only";
  return "off";
}

/** A QR token that cannot be guessed from the table number. */
export function newQrToken(): string {
  return randomBytes(16).toString("base64url");
}

/** A stored NULL is table QR, as everywhere else in Studio (`getStoreChannels`, the preview); review 5567058994. */
const modeOf = (mode: string | null): "table_qr" | "counter" => (mode === "counter" ? "counter" : "table_qr");

/** Active stores of the merchant this membership manages, with their QR; `onlyStoreId` narrows it to one. */
export async function listStoreQr(db: Kysely<DB>, merchantId: string, membershipId: string | null = null, onlyStoreId?: string): Promise<StoreQr[]> {
  const allowed = await accessibleStoreIds(db, merchantId, membershipId);
  const [stores, channels, tables] = await Promise.all([
    db
      .selectFrom("stores")
      .select(["id", "code", "name"])
      .where("merchant_id", "=", merchantId)
      .where("is_active", "=", true)
      .where("deleted_at", "is", null)
      .$if(onlyStoreId !== undefined, (q) => q.where("id", "=", onlyStoreId!))
      .orderBy("name")
      .execute(),
    db
      .selectFrom("store_channels as sc")
      .innerJoin("stores as s", "s.id", "sc.store_id")
      .select(["sc.store_id", "sc.channel", "sc.dine_in_mode", "sc.guest_ordering"])
      .where("s.merchant_id", "=", merchantId)
      .$if(onlyStoreId !== undefined, (q) => q.where("s.id", "=", onlyStoreId!))
      .where("sc.is_enabled", "=", true)
      .execute(),
    db
      .selectFrom("dining_tables as t")
      .innerJoin("stores as s", "s.id", "t.store_id")
      .select(["t.id", "t.store_id", "t.code", "t.qr_token", "t.area", "t.capacity", "t.is_active"])
      .where("s.merchant_id", "=", merchantId)
      .$if(onlyStoreId !== undefined, (q) => q.where("s.id", "=", onlyStoreId!))
      .orderBy("t.store_id")
      .execute(),
  ]);
  return stores.filter((store) => !allowed || allowed.has(store.id)).map((store) => {
    // The QR and links Studio hands out are guests' ways in: a channel only the cashier takes has none (#355).
    const own = channels.filter((c) => c.store_id === store.id && c.guest_ordering);
    const cashierOnly = channels.filter((c) => c.store_id === store.id && !c.guest_ordering);
    const dineInRow = channels.find((c) => c.store_id === store.id && c.channel === "dine_in");
    return {
      id: store.id,
      code: store.code,
      name: store.name,
      dineIn: own.some((c) => c.channel === "dine_in" && modeOf(c.dine_in_mode) === "table_qr"),
      dineInEnabled: own.some((c) => c.channel === "dine_in"),
      takeaway: own.some((c) => c.channel === "takeaway"),
      dineInCashierOnly: cashierOnly.some((c) => c.channel === "dine_in"),
      dineInMode: dineInRow ? modeOf(dineInRow.dine_in_mode) : null,
      tables: tables
        .filter((t) => t.store_id === store.id)
        .map((t) => ({ id: t.id, code: t.code, qrToken: t.qr_token, area: t.area, capacity: t.capacity, isActive: t.is_active }))
        .sort((a, b) => a.code.localeCompare(b.code, "id", { numeric: true })),
    };
  });
}

/** Adds `count` numbered tables to a store, each with its own QR token. */
export async function addTables(db: Kysely<DB>, actor: Actor, storeId: string, count: number): Promise<void> {
  checkTableCount(count);
  await db.transaction().execute(async (trx) => {
    await lockStoreOr(trx, actor, storeId);
    await insertTables(trx, actor, storeId, count);
  });
}

function checkTableCount(count: number) {
  if (!Number.isInteger(count) || count < 1 || count > TABLES_PER_ADD_MAX) {
    throw new StoreError(`Jumlah meja 1 sampai ${TABLES_PER_ADD_MAX}.`);
  }
}

/** The tables and their audit row, in a transaction that already holds the store's lock. */
export async function insertTables(trx: Transaction<DB>, actor: Actor, storeId: string, count: number): Promise<void> {
  checkTableCount(count);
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
}

/** How long "Batalkan" after "Ganti QR" can bring the old QR back. The toast shows for 6 seconds. */
export const QR_UNDO_MINUTES = 10;

/**
 * Replaces a table's QR token, so a copied or stolen QR stops working at once. The old token is kept
 * for `undoTableQrRotation` and never opens the table (ADR-059).
 */
export async function rotateTableQr(db: Kysely<DB>, actor: Actor, tableId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const table = await findTable(trx, actor, tableId);
    const updated = await trx
      .updateTable("dining_tables")
      .set({ qr_token: newQrToken(), previous_qr_token: table.qr_token, qr_rotated_at: new Date() })
      .where("id", "=", table.id)
      .returning(["store_id", "code"])
      .executeTakeFirstOrThrow();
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

/**
 * "Batalkan" after "Ganti QR": the printed QR works again. Only within `QR_UNDO_MINUTES` of the
 * rotation, and once: the kept token is cleared, so a second undo is refused.
 */
export async function undoTableQrRotation(db: Kysely<DB>, actor: Actor, tableId: string, now: Date = new Date()): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const table = await findTable(trx, actor, tableId);
    const rotatedAt = table.qr_rotated_at ? new Date(table.qr_rotated_at).getTime() : 0;
    if (!table.previous_qr_token || now.getTime() - rotatedAt > QR_UNDO_MINUTES * 60_000) {
      throw new StoreError(`QR lama meja ${table.code} tidak bisa dipakai lagi. Cetak QR yang baru.`);
    }
    // Only while the table still carries the token that replaced it: a newer rotation or a parallel
    // undo read before this transaction took the lock changes nothing.
    const restored = await trx
      .updateTable("dining_tables")
      .set({ qr_token: table.previous_qr_token, previous_qr_token: null })
      .where("id", "=", table.id)
      .where("qr_token", "=", table.qr_token)
      .where("previous_qr_token", "=", table.previous_qr_token)
      .executeTakeFirst();
    if (!restored.numUpdatedRows) throw new StoreError(`QR meja ${table.code} baru saja berubah. Muat ulang halaman.`);
    await trx
      .insertInto("settings_audit_log")
      .values({
        merchant_id: actor.merchantId,
        store_id: table.store_id,
        table_name: "dining_tables",
        record_id: tableId,
        changed_by: actor.membershipId,
        changed_via: "web_admin",
        new_value: JSON.stringify({ rotationUndone: table.code }),
      })
      .execute();
  });
}

/** A table of the actor's merchant in a store the actor may manage, with its store locked. */
async function findTable(trx: Transaction<DB>, actor: Actor, tableId: string) {
  const table = await trx
    .selectFrom("dining_tables as t")
    .innerJoin("stores as s", "s.id", "t.store_id")
    .select(["t.id", "t.store_id", "t.code", "t.area", "t.capacity", "t.is_active", "t.qr_token", "t.previous_qr_token", "t.qr_rotated_at"])
    .where("t.id", "=", tableId)
    .where("s.merchant_id", "=", actor.merchantId)
    .executeTakeFirst();
  if (!table) throw new StoreError("Meja tidak ditemukan.");
  await lockStoreOr(trx, actor, table.store_id, "Meja tidak ditemukan.");
  return table;
}

async function lockStoreOr(trx: Transaction<DB>, actor: Actor, storeId: string, message = "Toko tidak ditemukan.") {
  try {
    return await lockStore(trx, actor, storeId);
  } catch (error) {
    if (error instanceof StoreAccessError) throw new StoreError(message);
    throw error;
  }
}

export interface TableInput {
  code: string;
  area: string | null;
  capacity: number | null;
  isActive: boolean;
}

const TABLE_CODE = /^[A-Za-z0-9 _-]{1,20}$/;

export function parseTableInput(raw: { code: string; area: string; capacity: string; isActive: boolean }): TableInput {
  const code = raw.code.trim().replace(/\s+/g, " ");
  const area = raw.area.trim().replace(/\s+/g, " ");
  const capacity = raw.capacity.trim();
  if (!TABLE_CODE.test(code)) throw new StoreError("Nomor meja 1–20 huruf, angka, spasi, - atau _.");
  if (area.length > 40) throw new StoreError("Area maksimal 40 karakter.");
  if (capacity && (!/^\d+$/.test(capacity) || Number(capacity) < 1 || Number(capacity) > 100)) {
    throw new StoreError("Kapasitas 1 sampai 100 orang.");
  }
  return { code, area: area || null, capacity: capacity ? Number(capacity) : null, isActive: raw.isActive };
}

/**
 * Renames a table, sets its area and seats, or switches it off. A switched-off table's QR stops
 * working at once; switching it on again brings the same QR back.
 */
export async function updateTable(db: Kysely<DB>, actor: Actor, tableId: string, input: TableInput): Promise<void> {
  try {
    await db.transaction().execute(async (trx) => {
      const before = await findTable(trx, actor, tableId);
      await trx
        .updateTable("dining_tables")
        .set({ code: input.code, area: input.area, capacity: input.capacity, is_active: input.isActive })
        .where("id", "=", tableId)
        .execute();
      await trx
        .insertInto("settings_audit_log")
        .values({
          merchant_id: actor.merchantId,
          store_id: before.store_id,
          table_name: "dining_tables",
          record_id: tableId,
          changed_by: actor.membershipId,
          changed_via: "web_admin",
          old_value: JSON.stringify({ code: before.code, area: before.area, capacity: before.capacity, isActive: before.is_active }),
          new_value: JSON.stringify(input),
        })
        .execute();
    });
  } catch (error) {
    const pg = error as { code?: string; constraint?: string };
    if (pg.code === "23505" && pg.constraint === "dining_tables_store_id_code_key") {
      throw new StoreError(`Meja ${input.code} sudah ada di toko ini.`);
    }
    throw error;
  }
}
