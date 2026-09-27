import { sql, type Kysely } from "kysely";
import type { DB } from "@/server/db/types";

/** Kitchen tickets name their station by the printer, so two active printers of a store never share a name. */
export const PRINTER_NAME_TAKEN = 'Nama printer ini sudah dipakai di toko ini. Pakai nama lain, misalnya "Dapur 2".';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether another active printer of the store already has this name (ignoring case and outer spaces). */
export async function printerNameTaken(db: Kysely<DB>, storeId: string, name: string, exceptId: string | null): Promise<boolean> {
  let query = db
    .selectFrom("printers")
    .select("id")
    .where("store_id", "=", storeId)
    .where("is_active", "=", true)
    .where(sql<string>`lower(btrim(name))`, "=", name.trim().toLowerCase());
  if (exceptId && UUID.test(exceptId)) query = query.where("id", "<>", exceptId);
  return (await query.executeTakeFirst()) !== undefined;
}
