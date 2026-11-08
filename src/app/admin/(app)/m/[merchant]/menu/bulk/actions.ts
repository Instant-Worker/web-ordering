"use server";

import { revalidatePath } from "next/cache";
import { hasPermission } from "@/server/auth/policy";
import { requireMerchant, type MerchantContext } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { MenuError, type Actor } from "@/server/menu/service";
import { applyBulk, previewBulk, type ApplyResult, type BulkPreview, type ExpectedRow } from "@/server/menu/bulk/service";
import { undoBulkBatch, type UndoResult } from "@/server/menu/bulk/undo";
import { discardAiSuggestion } from "@/server/menu/bulk/suggestions";
import { openAiSuggestion } from "@/server/menu/bulk/suggestion-review";
import { listMenuTable, tableToText } from "@/server/menu/bulk/table";
import { parsePaste, type PasteColumn, type PasteResult } from "@/server/menu/bulk/paste";
import { buildCopyToStoreOps, buildMoveCategoryOps, buildPriceRuleOps, buildSoldOutOps, type BuiltOps, type PriceRule } from "@/server/menu/bulk/price-rule";
import { PriceRuleError } from "@/lib/menu/price-rule";
import type { BulkRowOp, BulkSource } from "@/server/menu/bulk/ops";
import { trackServer } from "@/server/telemetry/posthog";
import { staffActor, trackStaffAction, trackStaffActionDenied, trackStaffActionRejected } from "@/server/telemetry/staff";
import type { StudioAction } from "@/lib/telemetry/events";

/**
 * Server actions of the bulk menu table (ORD2-09 unit 6). Thin: they check the session and the permission to open the
 * table, call the bulk services (which check each column's permission and take the merchant from the session, never
 * from the request), map a refusal to a message, and track. A client component calls them directly and gets a result,
 * not a redirect.
 */

export type BulkResult<T> = { ok: true; data: T } | { ok: false; error: string };

const MAY_OPEN = ["menu.write", "menu.price", "menu.availability"];

async function run<T>(action: StudioAction | null, slug: string, change: (context: MerchantContext, actor: Actor, permissions: ReadonlySet<string>) => Promise<T>): Promise<BulkResult<T>> {
  const context = await requireMerchant(slug);
  const permissions = context.access.permissions;
  if (!MAY_OPEN.some((p) => hasPermission(context.access, p))) {
    if (action) trackStaffActionDenied(action, context);
    return { ok: false, error: "Akun Anda tidak punya izin untuk perubahan ini." };
  }
  const actor: Actor = { merchantId: context.access.merchantId, membershipId: context.access.membershipId };
  try {
    const data = await change(context, actor, permissions);
    if (action) trackStaffAction("studio", action, context);
    return { ok: true, data };
  } catch (error) {
    if (error instanceof MenuError || error instanceof PriceRuleError) {
      if (action) trackStaffActionRejected(action, context, "rule");
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

const fieldsAndStores = (rows: { changes: { field: string; storeId?: string }[] }[]) => ({
  field_count: new Set(rows.flatMap((r) => r.changes.map((c) => c.field))).size,
  store_count: new Set(rows.flatMap((r) => r.changes.flatMap((c) => (c.storeId ? [c.storeId] : [])))).size,
});

/** «Tinjau perubahan»: the diff of what would change. Saves nothing. */
export async function previewBulkAction(slug: string, source: BulkSource, ops: unknown): Promise<BulkResult<BulkPreview>> {
  return run("menu_bulk_previewed", slug, (_context, actor, permissions) => previewBulk(getDb(), actor, { permissions }, { source, ops }));
}

export async function applyBulkAction(
  slug: string,
  input: { source: BulkSource; ops: unknown; expected: ExpectedRow[]; previewHash: string; idempotencyKey: string; suggestionId?: string },
): Promise<BulkResult<ApplyResult>> {
  const result = await run("menu_bulk_applied", slug, async (context, actor, permissions) => {
    const done = await applyBulk(getDb(), actor, { permissions }, input);
    if (!done.alreadyApplied) {
      trackServer("studio.menu_bulk_summary", { merchant_id: actor.merchantId, source: input.source, row_count: done.applied, change_count: input.expected.reduce((n, r) => n + r.changes.length, 0), ...fieldsAndStores(input.expected) }, staffActor(context));
    }
    return done;
  });
  if (result.ok) revalidatePath(`/admin/m/${slug}/menu`, "layout");
  return result;
}

/** The pasted text as operations, status per row. Reads only. */
export async function pasteBulkAction(slug: string, text: string, mapping?: PasteColumn[]): Promise<BulkResult<PasteResult>> {
  return run(null, slug, (_context, actor, permissions) => parsePaste(getDb(), actor, { permissions }, { text, mapping }));
}

export type BarRequest =
  | { kind: "price"; dishIds: string[]; rule: PriceRule }
  | { kind: "soldout"; dishIds: string[]; storeId: string; soldOut: boolean }
  | { kind: "move"; dishIds: string[]; categoryId: string }
  | { kind: "copy"; dishIds: string[]; fromStoreId: string; toStoreId: string; fields: ("price" | "availability")[] };

/** The bulk bar's operations for the picked items. Reads only; the owner still reviews them. */
export async function buildBulkOpsAction(slug: string, request: BarRequest): Promise<BulkResult<BuiltOps>> {
  return run(null, slug, (_context, actor, permissions) => {
    const db = getDb();
    const ctx = { permissions };
    if (request.kind === "price") return buildPriceRuleOps(db, actor, ctx, request);
    if (request.kind === "soldout") return buildSoldOutOps(db, actor, ctx, request);
    if (request.kind === "move") return buildMoveCategoryOps(db, actor, ctx, request);
    return buildCopyToStoreOps(db, actor, ctx, request);
  });
}

export async function undoBulkBatchAction(slug: string, batchId: string, idempotencyKey: string): Promise<BulkResult<UndoResult>> {
  const result = await run("menu_bulk_undone", slug, async (context, actor, permissions) => {
    const done = await undoBulkBatch(getDb(), actor, { permissions }, { batchId, idempotencyKey });
    if (!done.alreadyApplied) trackServer("studio.menu_bulk_summary", { merchant_id: actor.merchantId, source: "undo", row_count: done.undoneRows, change_count: 0, field_count: 0, store_count: 0 }, staffActor(context));
    return done;
  });
  if (result.ok) revalidatePath(`/admin/m/${slug}/menu`, "layout");
  return result;
}

export async function openAiSuggestionAction(slug: string, id: string): Promise<BulkResult<{ id: string; ops: BulkRowOp[]; preview: BulkPreview }>> {
  return run(null, slug, (_context, actor, permissions) => openAiSuggestion(getDb(), actor, { permissions }, id));
}

export async function discardAiSuggestionAction(slug: string, id: string): Promise<BulkResult<null>> {
  const result = await run("menu_ai_suggestion_discarded", slug, async (_context, actor) => {
    await discardAiSuggestion(getDb(), actor, id);
    return null;
  });
  if (result.ok) revalidatePath(`/admin/m/${slug}/menu`, "layout");
  return result;
}

/** The whole table as tab-separated text, to paste into Sheets or Excel. */
export async function tableTextAction(slug: string): Promise<BulkResult<string>> {
  return run(null, slug, async (_context, actor, permissions) => tableToText(await listMenuTable(getDb(), actor, { permissions })));
}
