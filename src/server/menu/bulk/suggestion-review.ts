import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { MenuError, type Actor } from "../service";
import { isUuid } from "../validation";
import { parseBulkOps, type BulkRowOp } from "./ops";
import { previewBulk, type BulkContext, type BulkPreview } from "./service";

/** The suggestion's operations and a fresh review of them against the menu as it is now. */
export async function openAiSuggestion(db: Kysely<DB>, actor: Actor, context: BulkContext, id: string): Promise<{ id: string; ops: BulkRowOp[]; preview: BulkPreview }> {
  if (!isUuid(id)) throw new MenuError("Saran AI tidak ditemukan. Muat ulang halaman.");
  const row = await db
    .selectFrom("menu_bulk_batches")
    .select(["id", "ops"])
    .where("merchant_id", "=", actor.merchantId)
    .where("id", "=", id)
    .where("source", "=", "ai")
    .where("status", "=", "draft")
    .where("expires_at", ">", new Date())
    .executeTakeFirst();
  if (!row) throw new MenuError("Saran AI tidak ditemukan atau sudah kedaluwarsa.");
  const parsed = parseBulkOps(row.ops, "ai");
  if (!parsed.ok) throw new MenuError(parsed.error);
  return { id: row.id, ops: parsed.value, preview: await previewBulk(db, actor, context, { source: "ai", ops: parsed.value }) };
}

