import "server-only";
import type { Kysely } from "kysely";
import { TABLES_ON_CREATE_MAX, branchCode, timezoneFromAddress } from "@/lib/stores/branch";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { isUuid } from "@/server/menu/validation";
import { accessibleStoreIds } from "./access";
import { StoreConfigError, insertStore, parseStoreInput } from "./config";
import { COPY_GROUPS, copyGroupBlocked, copyIntoNewStore, type Can, type CopyGroup } from "./duplicate";
import { applyChannelState, channelSwitches } from "./channel-answer";
import { insertTables } from "./tables";

/** What the one-screen "Cabang baru" form sends (ADR-059). */
export interface BranchInput {
  name: string;
  address: string;
  /** Copy the setup of this store, or start empty. */
  sourceStoreId: string | null;
  /** Guests order dine in from a table QR ("Scan QR di meja"). Counter keeps dine in either way. */
  dineIn: boolean;
  /** Guests order takeaway themselves ("Bawa pulang"). Counter keeps takeaway either way. */
  takeaway: boolean;
  /** "Toko ini tidak melayani bawa pulang sama sekali": the only answer that switches takeaway off at the till. */
  noTakeaway: boolean;
  /** Tables made with their QR at once; only with dine in by table QR. */
  tableCount: number;
  /** One per opened form, so a second submit returns the first store. */
  creationKey: string;
}

/** Checks the form's values; throws StoreConfigError with the first problem. */
export function parseBranchInput(
  raw: Record<"name" | "address" | "source" | "tables" | "creationKey", string> & { dineIn: boolean; takeaway: boolean; noTakeaway?: boolean },
): BranchInput {
  const tables = raw.tables.trim();
  if (!isUuid(raw.creationKey)) throw new StoreConfigError("Muat ulang halaman lalu coba lagi.");
  if (raw.source && !isUuid(raw.source)) throw new StoreConfigError("Cabang sumber tidak ditemukan.");
  if (!raw.dineIn && !raw.takeaway) throw new StoreConfigError("Pilih minimal satu cara pesan.");
  const noTakeaway = raw.noTakeaway === true;
  if (noTakeaway && raw.takeaway) throw new StoreConfigError("\"Bawa pulang\" tidak bisa dipilih kalau toko tidak melayani bawa pulang sama sekali.");
  if (raw.dineIn && tables && (!/^\d{1,3}$/.test(tables) || Number(tables) > TABLES_ON_CREATE_MAX)) {
    throw new StoreConfigError(`Jumlah meja 0 sampai ${TABLES_ON_CREATE_MAX}.`);
  }
  return {
    name: raw.name,
    address: raw.address,
    sourceStoreId: raw.source || null,
    dineIn: raw.dineIn,
    takeaway: raw.takeaway,
    noTakeaway,
    tableCount: raw.dineIn && tables ? Number(tables) : 0,
    creationKey: raw.creationKey,
  };
}

/** `settings_audit_log.table_name` of the row that records what "Salin dari cabang X" copied. */
const BRANCH_COPY_RECORD = "store_branch_copy";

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
      // What the store's page says later about this copy, from the database, never from the address (review
      // 5564360424 of #202): the reason is the creator's, saved now, not re-checked against whoever reads it.
      if (input.sourceStoreId) {
        await audit(trx, actor, BRANCH_COPY_RECORD, storeId, undefined, {
          sourceStoreId: input.sourceStoreId,
          copied,
          skipped: skipped.map((group) => ({ group, reason: copyGroupBlocked(group, can) ?? "" })),
        });
      }

      // The same rule as "Ceritakan usaha" (PM decision on #355): the two ways set what guests order,
      // Counter keeps both channels unless the store does no takeaway at all. "Scan QR di meja" means
      // dine in by table QR; anything copied about dine in otherwise stays.
      const state = channelSwitches(input);
      const { before } = await applyChannelState(trx, storeId, state);
      await audit(trx, actor, "store_channels", storeId, before, state);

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

/** What a store's creation copied from its source, as saved when it was made (ADR-059). */
export interface BranchCopyRecord {
  sourceName: string | null;
  copied: CopyGroup[];
  skipped: { group: CopyGroup; reason: string }[];
  createdAt: Date;
  /** The creator's name, "staf yang sudah tidak aktif" once their membership is gone, null for none. */
  by: string | null;
}

const isGroup = (value: unknown): value is CopyGroup => typeof value === "string" && (COPY_GROUPS as readonly string[]).includes(value);

/** The copy record of a store of this merchant, or null when it was not made by copying. */
export async function getBranchCopyRecord(db: Kysely<DB>, merchantId: string, storeId: string): Promise<BranchCopyRecord | null> {
  const row = await db
    .selectFrom("settings_audit_log as a")
    .leftJoin("memberships as m", (join) => join.onRef("m.id", "=", "a.changed_by").on("m.merchant_id", "=", merchantId))
    .leftJoin("users as u", "u.id", "m.user_id")
    .select(["a.new_value", "a.created_at", "a.changed_by", "u.full_name"])
    .where("a.merchant_id", "=", merchantId)
    .where("a.table_name", "=", BRANCH_COPY_RECORD)
    .where("a.record_id", "=", storeId)
    .orderBy("a.created_at", "desc")
    .limit(1)
    .executeTakeFirst();
  const value = row?.new_value as { sourceStoreId?: unknown; copied?: unknown; skipped?: unknown } | null | undefined;
  if (!row || !value || typeof value !== "object") return null;
  const source =
    typeof value.sourceStoreId === "string" && isUuid(value.sourceStoreId)
      ? await db.selectFrom("stores").select("name").where("merchant_id", "=", merchantId).where("id", "=", value.sourceStoreId).executeTakeFirst()
      : undefined;
  const skipped = (Array.isArray(value.skipped) ? value.skipped : []).flatMap((entry: unknown) => {
    const item = entry as { group?: unknown; reason?: unknown } | null;
    return item && isGroup(item.group) ? [{ group: item.group, reason: typeof item.reason === "string" ? item.reason : "" }] : [];
  });
  return {
    sourceName: source?.name ?? null,
    copied: (Array.isArray(value.copied) ? value.copied : []).filter(isGroup),
    skipped,
    createdAt: new Date(row.created_at),
    // A creator whose membership was removed since keeps a word, not a blank.
    by: row.full_name ?? (row.changed_by ? "staf yang sudah tidak aktif" : null),
  };
}
