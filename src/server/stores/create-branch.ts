import "server-only";
import type { Kysely } from "kysely";
import { TABLES_ON_CREATE_MAX, branchCode, timezoneFromAddress } from "@/lib/stores/branch";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import { accessibleStoreIds } from "./access";
import { StoreConfigError, insertStore, parseStoreInput } from "./config";
import { copyIntoNewStore, type Can, type CopyGroup } from "./duplicate";
import { insertTables } from "./tables";

/** What the one-screen "Cabang baru" form sends (ADR-059). */
export interface BranchInput {
  name: string;
  address: string;
  /** Copy the setup of this store, or start empty. */
  sourceStoreId: string | null;
  dineIn: boolean;
  takeaway: boolean;
  /** Tables made with their QR at once; only with dine in by table QR. */
  tableCount: number;
  /** One per opened form, so a second submit returns the first store. */
  creationKey: string;
}

/** Checks the form's values; throws StoreConfigError with the first problem. */
export function parseBranchInput(raw: Record<"name" | "address" | "source" | "tables" | "creationKey", string> & { dineIn: boolean; takeaway: boolean }): BranchInput {
  const tables = raw.tables.trim();
  if (!isUuid(raw.creationKey)) throw new StoreConfigError("Muat ulang halaman lalu coba lagi.");
  if (raw.source && !isUuid(raw.source)) throw new StoreConfigError("Cabang sumber tidak ditemukan.");
  if (!raw.dineIn && !raw.takeaway) throw new StoreConfigError("Pilih minimal satu cara pesan.");
  if (raw.dineIn && tables && (!/^\d{1,3}$/.test(tables) || Number(tables) > TABLES_ON_CREATE_MAX)) {
    throw new StoreConfigError(`Jumlah meja 0 sampai ${TABLES_ON_CREATE_MAX}.`);
  }
  return {
    name: raw.name,
    address: raw.address,
    sourceStoreId: raw.source || null,
    dineIn: raw.dineIn,
    takeaway: raw.takeaway,
    tableCount: raw.dineIn && tables ? Number(tables) : 0,
    creationKey: raw.creationKey,
  };
}

export interface CreatedBranch {
  storeId: string;
  /** False when this form had already made the store. */
  created: boolean;
  /** Groups copied from the source store, in `COPY_GROUPS` order; empty when starting empty. */
  copied: CopyGroup[];
  /** Groups this staff member may not copy, so the new store has its own defaults there. */
  skipped: CopyGroup[];
}

async function storeByKey(db: Kysely<DB>, merchantId: string, creationKey: string) {
  return db
    .selectFrom("stores")
    .select("id")
    .where("merchant_id", "=", merchantId)
    .where("creation_key", "=", creationKey)
    .executeTakeFirst();
}

/**
 * Makes a store in one transaction: the store with a derived code and time zone, the source's setup when
 * chosen, the two ways to order switched as asked, and the tables with their QR. A refusal at any step
 * leaves nothing. Only staff for every store may add one.
 */
export async function createBranch(
  db: Kysely<DB>,
  actor: Actor,
  can: Can,
  merchantName: string,
  input: BranchInput,
  now: Date = new Date(),
): Promise<CreatedBranch> {
  if (await accessibleStoreIds(db, actor.merchantId, actor.membershipId)) {
    throw new StoreConfigError("Akun Anda hanya mengelola cabang tertentu, jadi tidak bisa menambah cabang.");
  }
  const existing = await storeByKey(db, actor.merchantId, input.creationKey);
  if (existing) return { storeId: existing.id, created: false, copied: [], skipped: [] };
  try {
    return await db.transaction().execute(async (trx) => {
      const source = input.sourceStoreId
        ? await trx
            .selectFrom("stores")
            .select("timezone")
            .where("merchant_id", "=", actor.merchantId)
            .where("id", "=", input.sourceStoreId)
            .where("deleted_at", "is", null)
            .executeTakeFirst()
        : null;
      if (input.sourceStoreId && !source) throw new StoreConfigError("Cabang sumber tidak ditemukan.");
      // Every code the merchant ever used, deleted stores too: the unique key covers them.
      const taken = await trx.selectFrom("stores").select("code").where("merchant_id", "=", actor.merchantId).execute();
      const store = parseStoreInput({
        name: input.name,
        code: branchCode(input.name, merchantName, taken.map((row) => row.code)),
        address: input.address,
        phone: "",
        timezone: timezoneFromAddress(input.address, source?.timezone ?? "Asia/Jakarta"),
        isActive: true,
      });
      const storeId = await insertStore(trx, actor, store, input.creationKey);
      const { copied, skipped } = input.sourceStoreId
        ? await copyIntoNewStore(trx, actor, can, input.sourceStoreId, storeId, now)
        : { copied: [], skipped: [] };

      // "Scan QR di meja" means dine in by table QR; anything copied about dine in otherwise stays.
      const before = await trx.selectFrom("store_channels").select(["channel", "is_enabled", "dine_in_mode"]).where("store_id", "=", storeId).execute();
      await trx
        .updateTable("store_channels")
        .set({ is_enabled: input.dineIn, ...(input.dineIn ? { dine_in_mode: "table_qr" } : {}) })
        .where("store_id", "=", storeId)
        .where("channel", "=", "dine_in")
        .execute();
      await trx.updateTable("store_channels").set({ is_enabled: input.takeaway }).where("store_id", "=", storeId).where("channel", "=", "takeaway").execute();
      await audit(trx, actor, "store_channels", storeId, before, { dineIn: input.dineIn, takeaway: input.takeaway });

      if (input.tableCount > 0) await insertTables(trx, actor, storeId, input.tableCount);
      return { storeId, created: true, copied, skipped };
    });
  } catch (error) {
    // The same form submitted twice at once: the second waited on the first and returns its store.
    // Postgres may report the code's unique key first, so the key is looked up on any duplicate.
    const pg = error as { code?: string };
    if (pg.code === "23505") {
      const made = await storeByKey(db, actor.merchantId, input.creationKey);
      if (made) return { storeId: made.id, created: false, copied: [], skipped: [] };
      // Staff typed no code: the derived one was taken by a store made at the same moment (review of #202).
      if ((error as { constraint?: string }).constraint === "stores_merchant_id_code_key") {
        throw new StoreConfigError("Cabang lain dengan nama mirip baru saja dibuat. Muat ulang halaman lalu coba lagi.");
      }
    }
    throw error;
  }
}
