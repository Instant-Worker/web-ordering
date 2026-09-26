import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/db/types";

/**
 * The tables the CRM module may touch. CRM code takes a `CrmDb`, so reading an ordering, menu or
 * account table from inside src/server/crm is a type error (ADR-018). Data from the rest of the
 * platform reaches CRM only through the contracts in ./contracts.ts.
 */
export type CrmTables = { [K in keyof DB as K extends `crm_${string}` ? K : never]: DB[K] };

export type CrmDb = Kysely<CrmTables>;
export type CrmTx = Transaction<CrmTables>;
export type CrmConn = CrmDb | CrmTx;

/** Narrows the application database handle to the CRM tables. */
export function crmDb(db: Kysely<DB>): CrmDb {
  return db as unknown as CrmDb;
}

/** Runs `work` in the transaction already open, or opens one. */
export async function inTransaction<T>(db: CrmConn, work: (trx: CrmTx) => Promise<T>): Promise<T> {
  if (db.isTransaction) return work(db as CrmTx);
  return (db as CrmDb).transaction().execute(work);
}

export const toInt = (value: string | number | bigint | null | undefined): number => Number(value ?? 0);
