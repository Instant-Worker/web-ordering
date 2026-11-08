import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import type { DB } from "@/server/db/types";
import { queueAvailabilityNotices } from "@/server/counter/printing";
import { accessibleStoreIds } from "@/server/stores/access";
import { isUuid } from "../validation";
import { MenuError, audit, friendlyDbError, updateDishIn, type Actor, type DishInput } from "../service";
import type { BulkContext } from "./table";
import { checkBulkPermissions, parseBulkOps, type BulkActor, type BulkRowOp, type BulkSource, type RowIssue, type RowStatus } from "./ops";

/**
 * Bulk menu edit, review and apply (ORD2-09, plan 2026-11-08-1098 unit 4).
 * `previewBulk` reads and computes; it never writes. `applyBulk` writes one savepoint per row through the same
 * functions the item editor uses, so history and "Batalkan" per item keep working. The merchant always comes from
 * `actor`, never from the operations.
 */

/** Items from this many in one store make one summary notice for the store instead of one per item (PM decision 2). */
const NOTICE_SUMMARY_FROM = 10;

export type ChangeField = "name" | "nameEn" | "basePrice" | "isActive" | "categoryIds" | "position" | "sku" | "plu" | "storePrice" | "isAvailable";

export interface BulkChange {
  field: ChangeField;
  storeId?: string;
  channel?: string;
  /** «Tadinya». */
  before: unknown;
  after: unknown;
}

export interface PreviewRow {
  rowRef: string;
  dishId: string | null;
  dishName: string | null;
  status: RowStatus;
  changes: BulkChange[];
  issues: RowIssue[];
}

export interface BulkPreview {
  hash: string;
  rows: PreviewRow[];
  summary: { total: number; ready: number; check: number; error: number; skipped: number; changes: number; byField: Record<string, number> };
}

/** What the reviewer saw: the old value of every change. Sent back with Terapkan to find rows that moved since. */
export interface ExpectedRow {
  rowRef: string;
  changes: { field: ChangeField; storeId?: string; channel?: string; before: unknown }[];
}

export type { BulkContext };

interface DishState {
  id: string;
  name: string;
  nameEn: string | null;
  description: string | null;
  descriptionEn: string | null;
  basePrice: number;
  isActive: boolean;
  sku: string | null;
  plu: string | null;
  categoryIds: string[];
}

export interface State {
  dishes: Map<string, DishState>;
  /** `${storeId}:${channel}` the actor may change, per store. */
  allowedChannels: Set<string>;
  storeRows: Map<string, { price: number | null; isAvailable: boolean }>;
  ownedCategories: Set<string>;
  /** Dish ids per category in their current order. */
  order: Map<string, string[]>;
  /** sku/plu to the dish that holds it. */
  skuOwner: Map<string, string>;
  pluOwner: Map<string, string>;
}

type Db = Kysely<DB> | Transaction<DB>;

const stable = (value: unknown): string => JSON.stringify(value, (_key, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));
export const same = (a: unknown, b: unknown) => stable(a) === stable(b);
export const changeKey = (c: { field: string; storeId?: string; channel?: string }) => `${c.field}|${c.storeId ?? ""}|${c.channel ?? ""}`;
const sortedIds = (ids: string[]) => [...ids].sort();

export async function actorScope(db: Db, actor: Actor, context: BulkContext): Promise<BulkActor> {
  return { permissions: context.permissions, storeScope: await accessibleStoreIds(db, actor.merchantId, actor.membershipId) };
}

export async function loadState(db: Db, actor: Actor, ops: readonly BulkRowOp[], scope: BulkActor, lock: boolean): Promise<State> {
  const dishIds = ops.map((op) => op.dishId);
  let dishQuery = db
    .selectFrom("dishes")
    .select(["id", "name", "name_en", "description", "description_en", "base_price", "is_active", "sku", "plu"])
    .where("merchant_id", "=", actor.merchantId)
    .where("id", "in", dishIds)
    .where("kind", "=", "item")
    .where("deleted_at", "is", null)
    .orderBy("id");
  if (lock) dishQuery = dishQuery.forUpdate();
  const dishRows = await dishQuery.execute();
  const cats = dishRows.length
    ? await db
        .selectFrom("category_dishes as cd")
        .innerJoin("categories as c", "c.id", "cd.category_id")
        .select(["cd.dish_id", "cd.category_id"])
        .where("c.merchant_id", "=", actor.merchantId)
        .where("cd.dish_id", "in", dishRows.map((r) => r.id))
        .execute()
    : [];
  const dishes = new Map<string, DishState>();
  for (const row of dishRows) {
    dishes.set(row.id, {
      id: row.id,
      name: row.name,
      nameEn: row.name_en,
      description: row.description,
      descriptionEn: row.description_en,
      basePrice: Number(row.base_price),
      isActive: row.is_active,
      sku: row.sku,
      plu: row.plu,
      categoryIds: cats.filter((c) => c.dish_id === row.id).map((c) => c.category_id),
    });
  }

  const storeIds = [...new Set(ops.flatMap((op) => (op.stores ?? []).map((s) => s.storeId)))];
  const allowedChannels = new Set<string>();
  const storeRows = new Map<string, { price: number | null; isAvailable: boolean }>();
  if (storeIds.length) {
    const channels = await db
      .selectFrom("stores as s")
      .innerJoin("store_channels as sc", "sc.store_id", "s.id")
      .select(["s.id as storeId", "sc.channel"])
      .where("s.merchant_id", "=", actor.merchantId)
      .where("s.id", "in", storeIds)
      .where("s.is_active", "=", true)
      .where("s.deleted_at", "is", null)
      .where("sc.is_enabled", "=", true)
      .execute();
    for (const row of channels) if (scope.storeScope === null || scope.storeScope.has(row.storeId)) allowedChannels.add(`${row.storeId}:${row.channel}`);
    const prices = await db
      .selectFrom("store_dish_prices")
      .select(["store_id", "dish_id", "channel", "price", "is_available"])
      .where("dish_id", "in", dishIds)
      .where("store_id", "in", storeIds)
      .execute();
    for (const row of prices) storeRows.set(`${row.dish_id}:${row.store_id}:${row.channel}`, { price: row.price === null ? null : Number(row.price), isAvailable: row.is_available });
  }

  const categoryIds = [...new Set(ops.flatMap((op) => [...(op.dish?.categoryIds ?? []), ...(op.dish?.position ? [op.dish.position.categoryId] : [])]))];
  const ownedCategories = new Set<string>();
  const order = new Map<string, string[]>();
  if (categoryIds.length) {
    const owned = await db.selectFrom("categories").select("id").where("merchant_id", "=", actor.merchantId).where("id", "in", categoryIds).execute();
    for (const row of owned) ownedCategories.add(row.id);
    const placed = ownedCategories.size
      ? await db
          .selectFrom("category_dishes")
          .select(["category_id", "dish_id"])
          .where("category_id", "in", [...ownedCategories])
          .orderBy("sort_order")
          .orderBy("dish_id")
          .execute()
      : [];
    for (const row of placed) order.set(row.category_id, [...(order.get(row.category_id) ?? []), row.dish_id]);
  }

  const skus = ops.flatMap((op) => (op.dish?.sku ? [op.dish.sku] : []));
  const plus = ops.flatMap((op) => (op.dish?.plu ? [op.dish.plu] : []));
  const skuOwner = new Map<string, string>();
  const pluOwner = new Map<string, string>();
  if (skus.length || plus.length) {
    const held = await db
      .selectFrom("dishes")
      .select(["id", "sku", "plu"])
      .where("merchant_id", "=", actor.merchantId)
      .where("deleted_at", "is", null)
      .where((eb) => eb.or([...(skus.length ? [eb("sku", "in", skus)] : []), ...(plus.length ? [eb("plu", "in", plus)] : [])]))
      .execute();
    for (const row of held) {
      if (row.sku) skuOwner.set(row.sku, row.id);
      if (row.plu) pluOwner.set(row.plu, row.id);
    }
  }
  return { dishes, allowedChannels, storeRows, ownedCategories, order, skuOwner, pluOwner };
}

export const issue = (rowRef: string, column: string | null, code: RowIssue["code"], message: string): RowIssue => ({ rowRef, column, code, message });
const rupiah = (n: number) => `Rp${n.toLocaleString("id-ID")}`;

/** Computes every row against the current state. Pure: no database access. */
export function computeRows(ops: readonly BulkRowOp[], state: State): PreviewRow[] {
  const skuClaims = new Map<string, string>();
  const pluClaims = new Map<string, string>();
  return ops.map((op) => {
    const dish = state.dishes.get(op.dishId);
    if (!dish) {
      return {
        rowRef: op.rowRef,
        dishId: null,
        dishName: null,
        status: "skipped" as const,
        changes: [],
        issues: [issue(op.rowRef, null, "not_found", "Item tidak ditemukan. Untuk menambah item baru, pakai Impor menu.")],
      };
    }
    const changes: BulkChange[] = [];
    const issues: RowIssue[] = [];
    const patch = op.dish ?? {};
    const add = (change: BulkChange) => {
      if (!same(change.before, change.after)) changes.push(change);
    };
    if (patch.name !== undefined) add({ field: "name", before: dish.name, after: patch.name });
    if (patch.nameEn !== undefined) add({ field: "nameEn", before: dish.nameEn, after: patch.nameEn });
    if (patch.isActive !== undefined) add({ field: "isActive", before: dish.isActive, after: patch.isActive });
    if (patch.basePrice !== undefined) {
      add({ field: "basePrice", before: dish.basePrice, after: patch.basePrice });
      if (patch.basePrice !== dish.basePrice) priceWarnings(op, issues, "dish", "basePrice", patch.basePrice);
    }
    if (patch.categoryIds !== undefined) {
      const unknown = patch.categoryIds.some((id) => !state.ownedCategories.has(id));
      if (unknown) issues.push(issue(op.rowRef, "categoryIds", "unknown_category", "Kategori tidak ditemukan. Kategori baru dibuat dulu di halaman menu."));
      else add({ field: "categoryIds", before: sortedIds(dish.categoryIds), after: sortedIds(patch.categoryIds) });
    }
    if (patch.position) {
      const { categoryId, index } = patch.position;
      const current = state.order.get(categoryId) ?? [];
      if (!state.ownedCategories.has(categoryId)) issues.push(issue(op.rowRef, "position", "unknown_category", "Kategori tidak ditemukan."));
      else if (!current.includes(op.dishId)) issues.push(issue(op.rowRef, "position", "bad_value", "Item ini belum ada di kategori itu, jadi urutannya tidak bisa diubah."));
      else if (patch.categoryIds !== undefined && !patch.categoryIds.includes(categoryId)) issues.push(issue(op.rowRef, "position", "bad_value", "Baris ini juga mengeluarkan item dari kategori itu, jadi urutannya tidak bisa diubah."));
      else add({ field: "position", before: { categoryId, index: current.indexOf(op.dishId) + 1 }, after: { categoryId, index: Math.min(index, current.length) } });
    }
    for (const key of ["sku", "plu"] as const) {
      const value = patch[key];
      if (value === undefined) continue;
      add({ field: key, before: dish[key], after: value });
      if (value !== null && value !== dish[key]) {
        const holders = key === "sku" ? state.skuOwner : state.pluOwner;
        const claims = key === "sku" ? skuClaims : pluClaims;
        const label = "Kode kasir";
        const holder = holders.get(value);
        if ((holder && holder !== dish.id) || (claims.has(value) && claims.get(value) !== dish.id)) {
          issues.push(issue(op.rowRef, key, "duplicate_code", `${label} ${value} sudah dipakai item lain.`));
        }
        claims.set(value, dish.id);
      }
    }
    for (const store of op.stores ?? []) {
      const key = `${store.storeId}:${store.channel}`;
      if (!state.allowedChannels.has(key)) {
        issues.push(issue(op.rowRef, "storePrice", "unknown_store", "Cabang atau cara pesan tidak ditemukan."));
        continue;
      }
      const current = state.storeRows.get(`${dish.id}:${key}`) ?? { price: null, isAvailable: true };
      if (store.price !== undefined) {
        add({ field: "storePrice", storeId: store.storeId, channel: store.channel, before: current.price, after: store.price });
        if (store.price !== current.price && store.price !== null) priceWarnings(op, issues, key, "storePrice", store.price);
      }
      if (store.isAvailable !== undefined) add({ field: "isAvailable", storeId: store.storeId, channel: store.channel, before: current.isAvailable, after: store.isAvailable });
    }
    const hardIssue = issues.some((i) => i.code !== "free_unconfirmed" && i.code !== "price_uncertain");
    const softIssue = issues.some((i) => i.code === "free_unconfirmed" || i.code === "price_uncertain");
    let status: RowStatus = "ready";
    if (hardIssue) status = "error";
    else if (changes.length === 0) {
      status = "skipped";
      issues.push(issue(op.rowRef, null, "unchanged", "Tidak ada yang berubah dari yang tersimpan."));
    } else if (softIssue) status = "check";
    return { rowRef: op.rowRef, dishId: dish.id, dishName: dish.name, status, changes, issues };
  });
}

/** Rp0 asks for "Gratis? Ya"; a price of 1 to 999 may be a thousand short ("25" for Rp25.000) and asks for a check. */
function priceWarnings(op: BulkRowOp, issues: RowIssue[], key: string, column: string, price: number): void {
  if (price === 0) {
    if (!op.freeConfirmed?.includes(key)) issues.push(issue(op.rowRef, column, "free_unconfirmed", "Harga Rp0 berarti gratis. Konfirmasi “Gratis? Ya” atau isi harganya."));
  } else if (price < 1000 && !op.checkConfirmed) {
    issues.push(issue(op.rowRef, column, "price_uncertain", `Harga ${rupiah(price)} kecil sekali. Pastikan bukan ${rupiah(price * 1000)}.`));
  }
}

const expectedOf = (rows: readonly PreviewRow[]): ExpectedRow[] =>
  rows.map((row) => ({ rowRef: row.rowRef, changes: row.changes.map((c) => ({ field: c.field, storeId: c.storeId, channel: c.channel, before: c.before })) }));

const hashOf = (ops: readonly BulkRowOp[], expected: readonly ExpectedRow[]) => createHash("sha256").update(stable({ ops, expected })).digest("hex");

function summarise(rows: readonly PreviewRow[]): BulkPreview["summary"] {
  const byField: Record<string, number> = {};
  const count = { ready: 0, check: 0, error: 0, skipped: 0 };
  let changes = 0;
  for (const row of rows) {
    count[row.status] += 1;
    if (row.status === "ready") {
      changes += row.changes.length;
      for (const c of row.changes) byField[c.field] = (byField[c.field] ?? 0) + 1;
    }
  }
  return { total: rows.length, ...count, changes, byField };
}

export function authorise(ops: readonly BulkRowOp[], scope: BulkActor): void {
  const allowed = checkBulkPermissions(ops, scope);
  if (!allowed.ok) throw new MenuError(allowed.error);
}

/**
 * Shows what Terapkan would change. Writes nothing (no row in any table), so the owner can look and walk away.
 */
export async function previewBulk(db: Kysely<DB>, actor: Actor, context: BulkContext, input: { source: BulkSource; ops: unknown }): Promise<BulkPreview> {
  const parsed = parseBulkOps(input.ops, input.source);
  if (!parsed.ok) throw new MenuError(parsed.error);
  const scope = await actorScope(db, actor, context);
  authorise(parsed.value, scope);
  const rows = computeRows(parsed.value, await loadState(db, actor, parsed.value, scope, false));
  return { hash: hashOf(parsed.value, expectedOf(rows)), rows, summary: summarise(rows) };
}

export interface ApplyResult {
  batchId: string;
  applied: number;
  /** Rows not written: a row that moved since the review, or one the database refused. */
  conflicts: RowIssue[];
  /** Rows left out because they were wrong, not found, unchanged or still waiting for a check. */
  skipped: number;
  alreadyApplied: boolean;
}

export interface AppliedRow {
  rowRef: string;
  dishId: string;
  dishName: string;
  changes: BulkChange[];
}

async function findBatch(db: Db, actor: Actor, key: string) {
  return db
    .selectFrom("menu_bulk_batches")
    .select(["id", "row_count", "applied_ops"])
    .where("merchant_id", "=", actor.merchantId)
    .where("idempotency_key", "=", key)
    .executeTakeFirst();
}

export async function lastChange(db: Db, actor: Actor, dishId: string): Promise<RowIssue["conflict"]> {
  const row = await db
    .selectFrom("settings_audit_log as a")
    .leftJoin("memberships as m", (join) => join.onRef("m.id", "=", "a.changed_by").onRef("m.merchant_id", "=", "a.merchant_id"))
    .leftJoin("users as u", "u.id", "m.user_id")
    .select(["a.created_at", "u.full_name"])
    .where("a.merchant_id", "=", actor.merchantId)
    .where((eb) => eb.or([eb.and([eb("a.table_name", "=", "dishes"), eb("a.record_id", "=", dishId)]), eb.and([eb("a.table_name", "=", "store_dish_prices"), sql<boolean>`a.record_id like ${dishId + ":%"}`])]))
    .orderBy("a.created_at", "desc")
    .limit(1)
    .executeTakeFirst();
  return row ? { by: row.full_name, at: new Date(row.created_at).toISOString() } : undefined;
}

type Notices = Map<string, { dishName: string; changes: { channel: string; isAvailable: boolean }[] }[]>;

/**
 * Writes the ready rows, each in its own savepoint. `moved` says a row changed since it was reviewed (it is then
 * reported, not written). Shared by Terapkan and by the undo, so there is one write path.
 */
export async function writeRows(
  trx: Transaction<DB>,
  actor: Actor,
  context: BulkContext,
  ops: readonly BulkRowOp[],
  state: State,
  rows: readonly PreviewRow[],
  moved: (row: PreviewRow) => boolean,
): Promise<{ applied: AppliedRow[]; conflicts: RowIssue[]; skipped: number; skippedRows: RowIssue[] }> {
  const conflicts: RowIssue[] = [];
  const skippedRows: RowIssue[] = [];
  const applied: AppliedRow[] = [];
  const notices: Notices = new Map();
  let skipped = 0;
  for (const [index, row] of rows.entries()) {
    const op = ops[index];
    if (row.status !== "ready") {
      skipped += 1;
      skippedRows.push(...(row.issues.length ? row.issues : [issue(row.rowRef, null, "unchanged", "Tidak ada yang berubah.")]));
      continue;
    }
    if (moved(row)) {
      conflicts.push({ ...issue(row.rowRef, null, "stale", "Item ini berubah sejak Anda meninjau. Tinjau lagi."), conflict: await lastChange(trx, actor, row.dishId!) });
      continue;
    }
    const name = `bulk_row_${index}`;
    await sql`savepoint ${sql.id(name)}`.execute(trx);
    try {
      await writeRow(trx, actor, context, op, row, state, notices);
      await sql`release savepoint ${sql.id(name)}`.execute(trx);
      applied.push({ rowRef: row.rowRef, dishId: row.dishId!, dishName: row.dishName!, changes: row.changes });
    } catch (error) {
      await sql`rollback to savepoint ${sql.id(name)}`.execute(trx);
      const pg = error as { code?: string; constraint?: string };
      const known = error instanceof MenuError || pg.constraint === "dishes_sku_uq" || pg.constraint === "dishes_plu_uq";
      if (!known) throw error;
      const message = error instanceof MenuError ? error.message : pg.constraint === "dishes_sku_uq" ? "Kode kasir (SKU) sudah dipakai item lain." : "Kode kasir (PLU) sudah dipakai item lain.";
      conflicts.push(issue(row.rowRef, null, pg.constraint ? "duplicate_code" : "bad_value", message));
    }
  }
  await sendNotices(trx, actor, notices);
  return { applied, conflicts, skipped, skippedRows };
}

/**
 * Applies the reviewed operations. Each row is written inside its own savepoint: a row that moved since the review
 * (its old value differs) or that the database refuses is reported and left alone, the others are written. A row that
 * is wrong, not found, unchanged or still waiting for a check is never written. The same idempotency key returns the
 * first result without writing again. An AI suggestion is applied by its id (`suggestionId`): its saved operations are
 * the ones applied, and the saved draft becomes the batch.
 */
export async function applyBulk(
  db: Kysely<DB>,
  actor: Actor,
  context: BulkContext,
  input: { source: BulkSource; ops: unknown; expected: ExpectedRow[]; previewHash: string; idempotencyKey: string; suggestionId?: string },
): Promise<ApplyResult> {
  const isAi = input.source === "ai";
  if (isAi && (!input.suggestionId || !isUuid(input.suggestionId))) throw new MenuError("Saran AI tidak ditemukan. Muat ulang halaman.");
  const key = isAi ? `ai:${input.suggestionId}` : input.idempotencyKey;
  if (!key || key.length > 100) throw new MenuError("Kunci penerapan tidak dikenali. Muat ulang halaman.");
  const seen = await findBatch(db, actor, key);
  if (seen) return replay(seen);
  try {
    return await db.transaction().execute(async (trx) => {
      let rawOps: unknown = input.ops;
      if (isAi) {
        const draft = await trx
          .selectFrom("menu_bulk_batches")
          .select(["id", "ops", "status", "expires_at"])
          .where("merchant_id", "=", actor.merchantId)
          .where("id", "=", input.suggestionId!)
          .where("source", "=", "ai")
          .forUpdate()
          .executeTakeFirst();
        if (!draft) throw new MenuError("Saran AI tidak ditemukan. Muat ulang halaman.");
        if (draft.status === "applied") return replay({ id: draft.id, row_count: 0 });
        if (draft.status !== "draft") throw new MenuError("Saran AI ini sudah dibuang.");
        if (!draft.expires_at || new Date(draft.expires_at) < new Date()) throw new MenuError("Saran AI ini sudah kedaluwarsa. Minta saran baru.");
        rawOps = draft.ops;
      }
      const parsed = parseBulkOps(rawOps, input.source);
      if (!parsed.ok) throw new MenuError(parsed.error);
      const ops = parsed.value;
      if (hashOf(ops, input.expected) !== input.previewHash) throw new MenuError("Perubahan berbeda dari yang ditinjau. Tinjau perubahan lagi.");
      const scope = await actorScope(trx, actor, context);
      authorise(ops, scope);
      const state = await loadState(trx, actor, ops, scope, true);
      // A second call with the same key waited on the row locks above; the first one has finished by now.
      const first = await findBatch(trx, actor, key);
      if (first) return replay(first);
      const rows = computeRows(ops, state);
      const expected = new Map(input.expected.map((row) => [row.rowRef, new Map(row.changes.map((c) => [changeKey(c), c.before]))]));
      const { applied, conflicts, skipped } = await writeRows(trx, actor, context, ops, state, rows, (row) => {
        const reviewed = expected.get(row.rowRef);
        return !reviewed || row.changes.some((c) => !reviewed.has(changeKey(c)) || !same(reviewed.get(changeKey(c)), c.before));
      });
      if (applied.length === 0) throw new MenuError(conflicts.length ? "Tidak ada baris yang bisa diterapkan. Tinjau lagi." : "Tidak ada baris yang bisa diterapkan.");
      const changeCount = applied.reduce((n, row) => n + row.changes.length, 0);
      const done = {
        status: "applied",
        issues: conflicts.length ? JSON.stringify(conflicts) : null,
        preview_hash: input.previewHash,
        applied_ops: JSON.stringify(applied),
        row_count: applied.length,
        change_count: changeCount,
        applied_at: new Date(),
        applied_by: actor.membershipId,
      };
      let batchId: string;
      if (isAi) {
        // The draft becomes the batch, once: only a row still a draft is updated.
        const updated = await trx.updateTable("menu_bulk_batches").set({ ...done, idempotency_key: key, expires_at: null }).where("id", "=", input.suggestionId!).where("merchant_id", "=", actor.merchantId).where("status", "=", "draft").returning("id").executeTakeFirst();
        if (!updated) throw new MenuError("Saran AI ini sudah diterapkan atau dibuang.");
        batchId = updated.id;
      } else {
        batchId = randomUUID();
        await trx.insertInto("menu_bulk_batches").values({ id: batchId, merchant_id: actor.merchantId, created_by: actor.membershipId, source: input.source, idempotency_key: key, ops: JSON.stringify(ops), ...done }).execute();
      }
      await audit(trx, actor, "menu_bulk_edit", batchId, undefined, { source: input.source, rowCount: applied.length, changeCount });
      return { batchId, applied: applied.length, conflicts, skipped, alreadyApplied: false };
    });
  } catch (error) {
    if ((error as { constraint?: string }).constraint === "menu_bulk_batches_idempotency_uq") {
      const first = await findBatch(db, actor, key);
      if (first) return replay(first);
    }
    friendlyDbError(error);
  }
}

function replay(batch: { id: string; row_count: number }): ApplyResult {
  return { batchId: batch.id, applied: batch.row_count, conflicts: [], skipped: 0, alreadyApplied: true };
}

async function writeRow(
  trx: Transaction<DB>,
  actor: Actor,
  context: BulkContext,
  op: BulkRowOp,
  row: PreviewRow,
  state: State,
  notices: Notices,
): Promise<void> {
  const dish = state.dishes.get(op.dishId)!;
  const patch = op.dish ?? {};
  if (["name", "nameEn", "basePrice", "isActive", "categoryIds", "sku", "plu"].some((field) => row.changes.some((c) => c.field === field))) {
    const input: DishInput = {
      name: patch.name ?? dish.name,
      description: dish.description,
      nameEn: patch.nameEn,
      descriptionEn: undefined,
      kind: "item",
      basePrice: patch.basePrice ?? dish.basePrice,
      sku: patch.sku === undefined ? dish.sku : patch.sku,
      plu: patch.plu === undefined ? dish.plu : patch.plu,
      isActive: patch.isActive ?? dish.isActive,
    };
    await updateDishIn(trx, actor, dish.id, input, patch.categoryIds ?? dish.categoryIds, { canChangePrice: context.permissions.has("menu.price") });
  }
  const moved = row.changes.find((c) => c.field === "position");
  if (moved) await movePosition(trx, actor, dish.id, moved.after as { categoryId: string; index: number }, moved.before as { index: number });
  const touched = new Map<string, { channel: string; isAvailable: boolean }[]>();
  for (const store of op.stores ?? []) {
    const key = `${dish.id}:${store.storeId}:${store.channel}`;
    const current = state.storeRows.get(key) ?? { price: null, isAvailable: true };
    const next = { price: store.price === undefined ? current.price : store.price, isAvailable: store.isAvailable ?? current.isAvailable };
    if (next.price === current.price && next.isAvailable === current.isAvailable) continue;
    if (next.price === null && next.isAvailable) {
      await trx.deleteFrom("store_dish_prices").where("store_id", "=", store.storeId).where("dish_id", "=", dish.id).where("channel", "=", store.channel).execute();
    } else {
      await trx
        .insertInto("store_dish_prices")
        .values({ store_id: store.storeId, dish_id: dish.id, channel: store.channel, price: next.price, is_available: next.isAvailable })
        .onConflict((oc) => oc.columns(["store_id", "dish_id", "channel"]).doUpdateSet({ price: next.price, is_available: next.isAvailable }))
        .execute();
    }
    await trx
      .insertInto("settings_audit_log")
      .values({
        merchant_id: actor.merchantId,
        store_id: store.storeId,
        table_name: "store_dish_prices",
        record_id: `${dish.id}:${store.channel}`,
        changed_by: actor.membershipId,
        changed_via: "web_admin",
        old_value: JSON.stringify(current),
        new_value: JSON.stringify(next),
      })
      .execute();
    if (next.isAvailable !== current.isAvailable) touched.set(store.storeId, [...(touched.get(store.storeId) ?? []), { channel: store.channel, isAvailable: next.isAvailable }]);
  }
  for (const [storeId, changes] of touched) notices.set(storeId, [...(notices.get(storeId) ?? []), { dishName: patch.name ?? dish.name, changes }]);
}

/** Puts the item at a 1-based place inside one category and numbers the whole category 0..n-1 again. */
async function movePosition(trx: Transaction<DB>, actor: Actor, dishId: string, to: { categoryId: string; index: number }, from: { index: number }): Promise<void> {
  const placed = await trx.selectFrom("category_dishes").select("dish_id").where("category_id", "=", to.categoryId).orderBy("sort_order").orderBy("dish_id").forUpdate().execute();
  const ids = placed.map((r) => r.dish_id).filter((id) => id !== dishId);
  ids.splice(Math.min(to.index, ids.length + 1) - 1, 0, dishId);
  for (const [position, id] of ids.entries()) {
    await trx.updateTable("category_dishes").set({ sort_order: position }).where("category_id", "=", to.categoryId).where("dish_id", "=", id).execute();
  }
  await audit(trx, actor, "category_dishes", to.categoryId, { dishId, position: from.index }, { dishId, position: to.index });
}

/** Counter notices after the rows are written: one per item up to ten in a store, one summary beyond that. */
async function sendNotices(trx: Transaction<DB>, actor: Actor, notices: Map<string, { dishName: string; changes: { channel: string; isAvailable: boolean }[] }[]>): Promise<void> {
  const at = new Date();
  for (const [storeId, items] of notices) {
    if (!items.length) continue;
    const channels = await trx
      .selectFrom("store_channels")
      .select("channel")
      .where("store_id", "=", storeId)
      .where("is_enabled", "=", true)
      .execute();
    const base = { merchantId: actor.merchantId, storeId, storeChannels: channels.map((c) => c.channel), membershipId: actor.membershipId, deviceId: null, via: "studio" as const, at };
    if (items.length <= NOTICE_SUMMARY_FROM) {
      for (const item of items) await queueAvailabilityNotices(trx, { ...base, dishName: item.dishName, changes: item.changes });
      continue;
    }
    // ASSUMPTION (PM decision 2): the summary rides on the existing notice with "N item" as the name until Counter prints a new kind.
    for (const available of [false, true]) {
      const matching = items.filter((item) => item.changes.some((c) => c.isAvailable === available));
      if (!matching.length) continue;
      await queueAvailabilityNotices(trx, {
        ...base,
        dishName: `${matching.length} item`,
        changes: [...new Set(matching.flatMap((item) => item.changes.filter((c) => c.isAvailable === available).map((c) => c.channel)))].map((channel) => ({ channel, isAvailable: available })),
      });
    }
  }
}
