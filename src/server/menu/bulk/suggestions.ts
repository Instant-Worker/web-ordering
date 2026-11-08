import "server-only";
import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { MenuError, type Actor } from "../service";
import { isUuid } from "../validation";
import { BULK_AI_OPEN_MAX, BULK_AI_TTL_DAYS } from "./limits";
import { parseBulkOps, countChanges } from "./ops";

/**
 * AI suggestions for bulk menu edit (ORD2-09 unit 5). A suggestion is only ever saved as a labelled draft that
 * expires in 7 days; a person applies it from the review screen (`suggestion-review.ts`, `service.ts`). This file imports
 * nothing that writes the menu, so AI code may import `createAiSuggestion` from here (a guard test checks both).
 * A suggestion may change availability and categories only: the parser refuses prices, names, order and codes.
 */

export interface AiSuggestion {
  id: string;
  createdAt: string;
  expiresAt: string;
  rowCount: number;
  changeCount: number;
}

const openSuggestions = (db: Kysely<DB>, actor: Actor) =>
  db.selectFrom("menu_bulk_batches").where("merchant_id", "=", actor.merchantId).where("source", "=", "ai").where("status", "=", "draft").where("expires_at", ">", new Date());

/** Saves operations as a draft. Does not touch the menu. */
export async function createAiSuggestion(db: Kysely<DB>, actor: Actor, input: { ops: unknown }): Promise<AiSuggestion> {
  const parsed = parseBulkOps(input.ops, "ai");
  if (!parsed.ok) throw new MenuError(parsed.error);
  const open = await openSuggestions(db, actor).select((eb) => eb.fn.countAll().as("n")).executeTakeFirstOrThrow();
  if (Number(open.n) >= BULK_AI_OPEN_MAX) throw new MenuError(`Sudah ada ${BULK_AI_OPEN_MAX} saran AI yang belum diputuskan. Terapkan atau buang beberapa dulu.`);
  const expires = new Date(Date.now() + BULK_AI_TTL_DAYS * 24 * 60 * 60 * 1000);
  const changeCount = parsed.value.reduce((n, op) => n + countChanges(op), 0);
  const row = await db
    .insertInto("menu_bulk_batches")
    .values({
      merchant_id: actor.merchantId,
      created_by: actor.membershipId,
      source: "ai",
      status: "draft",
      idempotency_key: `ai-draft:${randomUUID()}`,
      ops: JSON.stringify(parsed.value),
      row_count: parsed.value.length,
      change_count: changeCount,
      expires_at: expires,
    })
    .returning(["id", "created_at"])
    .executeTakeFirstOrThrow();
  return { id: row.id, createdAt: new Date(row.created_at).toISOString(), expiresAt: expires.toISOString(), rowCount: parsed.value.length, changeCount };
}

export async function listAiSuggestions(db: Kysely<DB>, actor: Actor): Promise<AiSuggestion[]> {
  const rows = await openSuggestions(db, actor).select(["id", "created_at", "expires_at", "row_count", "change_count"]).orderBy("created_at", "desc").limit(BULK_AI_OPEN_MAX).execute();
  return rows.map((r) => ({ id: r.id, createdAt: new Date(r.created_at).toISOString(), expiresAt: new Date(r.expires_at!).toISOString(), rowCount: r.row_count, changeCount: r.change_count }));
}

/** Throws a suggestion away. Only a draft can be discarded, once. */
export async function discardAiSuggestion(db: Kysely<DB>, actor: Actor, id: string): Promise<void> {
  if (!isUuid(id)) throw new MenuError("Saran AI tidak ditemukan. Muat ulang halaman.");
  const done = await db
    .updateTable("menu_bulk_batches")
    .set({ status: "discarded" })
    .where("merchant_id", "=", actor.merchantId)
    .where("id", "=", id)
    .where("source", "=", "ai")
    .where("status", "=", "draft")
    .returning("id")
    .executeTakeFirst();
  if (!done) throw new MenuError("Saran AI tidak ditemukan atau sudah diputuskan.");
}
