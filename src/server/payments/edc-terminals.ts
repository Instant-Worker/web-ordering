import "server-only";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { audit, type Actor } from "@/server/menu/service";
import { lockStore } from "@/server/stores/access";

/*
 * The standalone EDC machines a store takes cards on (ADR-055). The cashier picks one with the
 * approval code, so the shift report and the day close show what each machine should settle. Studio
 * edits them under `payment.config`, for the stores the staff member manages.
 */

type Db = Kysely<DB> | Transaction<DB>;

export class EdcTerminalError extends Error {}

export interface EdcTerminal {
  id: string;
  bank: string;
  name: string;
  isActive: boolean;
}

export const EDC_BANK_MAX = 40;
export const EDC_NAME_MAX = 60;
/** More machines than a store counter has room for; keeps the cashier's chooser short. */
export const EDC_TERMINALS_MAX = 20;

/** A store's terminals, active first, in the order Studio set. */
export async function listEdcTerminals(db: Db, merchantId: string, storeId: string, opts: { activeOnly?: boolean } = {}): Promise<EdcTerminal[]> {
  let query = db
    .selectFrom("store_edc_terminals")
    .select(["id", "bank", "name", "is_active"])
    .where("merchant_id", "=", merchantId)
    .where("store_id", "=", storeId);
  if (opts.activeOnly) query = query.where("is_active", "=", true);
  const rows = await query.orderBy("is_active", "desc").orderBy("sort_order").orderBy("bank").orderBy("name").orderBy("id").execute();
  return rows.map((row) => ({ id: row.id, bank: row.bank, name: row.name, isActive: row.is_active }));
}

export interface EdcTerminalInput {
  /** Absent for a new terminal. */
  id?: string;
  bank: string;
  name: string;
  isActive: boolean;
}

function clean(input: EdcTerminalInput): EdcTerminalInput {
  const bank = input.bank.trim().replace(/\s+/g, " ");
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!bank) throw new EdcTerminalError("Isi nama bank mesin EDC.");
  if (!name) throw new EdcTerminalError("Isi nama mesin EDC, misalnya EDC 1 atau Kasir depan.");
  if (bank.length > EDC_BANK_MAX) throw new EdcTerminalError(`Nama bank paling panjang ${EDC_BANK_MAX} karakter.`);
  if (name.length > EDC_NAME_MAX) throw new EdcTerminalError(`Nama mesin paling panjang ${EDC_NAME_MAX} karakter.`);
  return { ...input, bank, name };
}

/** Adds a terminal or changes one. A terminal is never deleted: past payments still point at it. */
export async function saveEdcTerminal(db: Kysely<DB>, actor: Actor, storeId: string, raw: EdcTerminalInput): Promise<string> {
  const input = clean(raw);
  return db.transaction().execute(async (trx) => {
    // The store's lock orders two saves for the same store, so the name check below holds.
    await lockStore(trx, actor, storeId);
    const all = await listEdcTerminals(trx, actor.merchantId, storeId);
    const before = input.id ? all.find((t) => t.id === input.id) : undefined;
    if (input.id && !before) throw new EdcTerminalError("Mesin EDC tidak ditemukan.");
    const clash = all.find((t) => t.isActive && t.id !== input.id && t.name.toLowerCase() === input.name.toLowerCase());
    if (input.isActive && clash) throw new EdcTerminalError(`Sudah ada mesin aktif bernama ${clash.name} di toko ini.`);
    // Counted on every save that leaves the machine active, so switching one back on cannot pass the cap.
    if (input.isActive && all.filter((t) => t.isActive && t.id !== input.id).length >= EDC_TERMINALS_MAX) {
      throw new EdcTerminalError(`Satu toko paling banyak ${EDC_TERMINALS_MAX} mesin EDC aktif.`);
    }
    const values = { bank: input.bank, name: input.name, is_active: input.isActive, updated_at: new Date() };
    const id = before
      ? (
          await trx
            .updateTable("store_edc_terminals")
            .set(values)
            .where("id", "=", before.id)
            .where("merchant_id", "=", actor.merchantId)
            .where("store_id", "=", storeId)
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id
      : (
          await trx
            .insertInto("store_edc_terminals")
            .values({ ...values, merchant_id: actor.merchantId, store_id: storeId, sort_order: all.length })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id;
    await audit(trx, actor, "store_edc_terminals", id, before ?? null, { id, bank: input.bank, name: input.name, isActive: input.isActive });
    return id;
  });
}
