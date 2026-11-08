import "server-only";
import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { MenuError, audit, friendlyDbError, type Actor } from "../service";
import { isUuid } from "../validation";
import { parseBulkOps, type BulkRowOp, type DishPatch, type RowIssue, type StorePatch } from "./ops";
import { actorScope, authorise, changeKey, computeRows, issue, lastChange, loadState, same, writeRows, type AppliedRow, type BulkChange, type BulkContext } from "./service";

/**
 * Undo and history for bulk edit (ORD2-09 unit 5). An undo puts back the old value of every change a batch wrote, but
 * only where the value now is still the one the batch wrote; a row someone changed since is left alone and reported.
 * The undo is a batch of its own, so it can be undone again. It goes through the same row writer as Terapkan.
 */

export interface UndoResult {
  /** The new batch that records the undo. */
  batchId: string;
  undoneRows: number;
  /** Rows left alone: changed again since, no longer there, or refused. */
  skippedRows: RowIssue[];
  alreadyApplied: boolean;
}

/** The operation that puts one applied row back. */
function reverseOp(row: AppliedRow): BulkRowOp {
  const dish: DishPatch = {};
  const stores: StorePatch[] = [];
  const free: string[] = [];
  const storeOf = (c: BulkChange) => {
    let store = stores.find((s) => s.storeId === c.storeId && s.channel === c.channel);
    if (!store) stores.push((store = { storeId: c.storeId!, channel: c.channel! }));
    return store;
  };
  for (const c of row.changes) {
    if (c.field === "storePrice") {
      storeOf(c).price = c.before as number | null;
      if (c.before === 0) free.push(`${c.storeId}:${c.channel}`);
    } else if (c.field === "isAvailable") storeOf(c).isAvailable = c.before as boolean;
    else if (c.field === "position") dish.position = c.before as { categoryId: string; index: number };
    else if (c.field === "categoryIds") dish.categoryIds = c.before as string[];
    else if (c.field === "basePrice") {
      dish.basePrice = c.before as number;
      if (c.before === 0) free.push("dish");
    } else (dish as Record<string, unknown>)[c.field] = c.before;
  }
  return { rowRef: row.rowRef, dishId: row.dishId, ...(Object.keys(dish).length ? { dish } : {}), ...(stores.length ? { stores } : {}), freeConfirmed: free, checkConfirmed: true };
}

export async function undoBulkBatch(db: Kysely<DB>, actor: Actor, context: BulkContext, input: { batchId: string; idempotencyKey: string }): Promise<UndoResult> {
  if (!isUuid(input.batchId)) throw new MenuError("Perubahan tidak ditemukan. Muat ulang halaman.");
  if (!input.idempotencyKey || input.idempotencyKey.length > 100) throw new MenuError("Kunci pembatalan tidak dikenali. Muat ulang halaman.");
  const existing = async (trx: Kysely<DB>) =>
    trx.selectFrom("menu_bulk_batches").select(["id", "row_count"]).where("merchant_id", "=", actor.merchantId).where("undoes_batch_id", "=", input.batchId).executeTakeFirst();
  try {
    return await db.transaction().execute(async (trx) => {
      const batch = await trx
        .selectFrom("menu_bulk_batches")
        .select(["id", "status", "source", "applied_ops"])
        .where("merchant_id", "=", actor.merchantId)
        .where("id", "=", input.batchId)
        .forUpdate()
        .executeTakeFirst();
      if (!batch) throw new MenuError("Perubahan tidak ditemukan. Muat ulang halaman.");
      const done = await existing(trx);
      if (done) return { batchId: done.id, undoneRows: done.row_count, skippedRows: [], alreadyApplied: true };
      if (batch.status !== "applied") throw new MenuError("Perubahan ini belum diterapkan atau sudah dibatalkan.");
      const logged = (batch.applied_ops ?? []) as unknown as AppliedRow[];
      const reversed = parseBulkOps(logged.map(reverseOp), "table");
      if (!reversed.ok) throw new MenuError(reversed.error);
      const ops = reversed.value;
      const scope = await actorScope(trx, actor, context);
      authorise(ops, scope);
      const state = await loadState(trx, actor, ops, scope, true);
      const rows = computeRows(ops, state);
      // A row is put back only if every value is still what the batch wrote.
      const staleRows = new Set<string>();
      for (const [i, row] of rows.entries()) {
        const current = new Map(row.changes.map((c) => [changeKey(c), c.before]));
        const wrote = logged[i].changes;
        if (row.status === "skipped" && row.dishId === null) staleRows.add(row.rowRef);
        else if (wrote.some((c) => !current.has(changeKey(c)) || !same(current.get(changeKey(c)), c.after))) staleRows.add(row.rowRef);
      }
      const { applied, conflicts, skippedRows } = await writeRows(trx, actor, context, ops, state, rows, (row) => staleRows.has(row.rowRef));
      const skippedAll: RowIssue[] = [...skippedRows.filter((i) => i.code !== "unchanged"), ...conflicts];
      for (const row of rows) {
        if (staleRows.has(row.rowRef) && !skippedAll.some((i) => i.rowRef === row.rowRef)) {
          skippedAll.push({ ...issue(row.rowRef, null, "stale", "Item ini sudah berubah lagi, jadi tidak dibalik."), conflict: row.dishId ? await lastChange(trx, actor, row.dishId) : undefined });
        }
      }
      if (applied.length === 0) throw new MenuError("Tidak ada yang bisa dibalik. Semua item sudah berubah lagi.");
      const undoId = randomUUID();
      const changeCount = applied.reduce((n, row) => n + row.changes.length, 0);
      await trx
        .insertInto("menu_bulk_batches")
        .values({
          id: undoId,
          merchant_id: actor.merchantId,
          created_by: actor.membershipId,
          source: "undo",
          status: "applied",
          idempotency_key: input.idempotencyKey,
          ops: JSON.stringify(ops),
          issues: skippedAll.length ? JSON.stringify(skippedAll) : null,
          applied_ops: JSON.stringify(applied),
          row_count: applied.length,
          change_count: changeCount,
          undoes_batch_id: input.batchId,
          applied_at: new Date(),
          applied_by: actor.membershipId,
        })
        .execute();
      await trx.updateTable("menu_bulk_batches").set({ status: "undone", undone_at: new Date(), undone_by: actor.membershipId }).where("id", "=", input.batchId).execute();
      await audit(trx, actor, "menu_bulk_edit", undoId, undefined, { source: "undo", undoes: input.batchId, rowCount: applied.length, changeCount });
      return { batchId: undoId, undoneRows: applied.length, skippedRows: skippedAll, alreadyApplied: false };
    });
  } catch (error) {
    const constraint = (error as { constraint?: string }).constraint;
    if (constraint === "menu_bulk_batches_undoes_uq" || constraint === "menu_bulk_batches_idempotency_uq") {
      const done = await db.selectFrom("menu_bulk_batches").select(["id", "row_count"]).where("merchant_id", "=", actor.merchantId).where("undoes_batch_id", "=", input.batchId).executeTakeFirst();
      if (done) return { batchId: done.id, undoneRows: done.row_count, skippedRows: [], alreadyApplied: true };
    }
    friendlyDbError(error);
  }
}

export interface BulkBatchEntry {
  id: string;
  at: string;
  /** The staff member's name; null for a platform admin or a removed member. */
  by: string | null;
  source: "table" | "paste" | "csv" | "ai" | "undo";
  status: "draft" | "applied" | "discarded" | "undone";
  rowCount: number;
  changeCount: number;
  /** True while the batch is applied; an undo can itself be undone. */
  undoable: boolean;
}

/** Applied batches, newest first. `before` is the `at` of the last entry of the page before. */
export async function listBulkBatches(db: Kysely<DB>, actor: Actor, options: { limit?: number; before?: string } = {}): Promise<{ entries: BulkBatchEntry[]; next: string | null }> {
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 50);
  const rows = await db
    .selectFrom("menu_bulk_batches as b")
    .leftJoin("memberships as m", (join) => join.onRef("m.id", "=", "b.applied_by").onRef("m.merchant_id", "=", "b.merchant_id"))
    .leftJoin("users as u", "u.id", "m.user_id")
    .select(["b.id", "b.applied_at", "b.source", "b.status", "b.row_count", "b.change_count", "u.full_name"])
    .where("b.merchant_id", "=", actor.merchantId)
    .where("b.status", "in", ["applied", "undone"])
    .$if(!!options.before && !Number.isNaN(Date.parse(options.before)), (q) => q.where("b.applied_at", "<", new Date(options.before!)))
    .orderBy("b.applied_at", "desc")
    .orderBy("b.id", "desc")
    .limit(limit + 1)
    .execute();
  const page = rows.slice(0, limit);
  const entries = page.map((r) => ({
    id: r.id,
    at: new Date(r.applied_at!).toISOString(),
    by: r.full_name,
    source: r.source as BulkBatchEntry["source"],
    status: r.status as BulkBatchEntry["status"],
    rowCount: r.row_count,
    changeCount: r.change_count,
    undoable: r.status === "applied",
  }));
  return { entries, next: rows.length > limit ? entries[entries.length - 1].at : null };
}

