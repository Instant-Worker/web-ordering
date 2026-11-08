import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { applyPriceRule, checkPriceRule, previewPriceRule, type PriceRule } from "@/lib/menu/price-rule";
import { MenuError, type Actor } from "../service";

export { applyPriceRule, checkPriceRule, previewPriceRule, type PriceRule };
import type { BulkRowOp, RowIssue } from "./ops";
import { listMenuTable, type BulkContext, type MenuTableRow } from "./table";

/**
 * The bulk bar's operation builders (ORD2-09 unit 3): Ubah harga, Tandai habis, Pindah kategori, Salin ke cabang.
 * They only build operations from what is saved now; nothing is written, and `previewBulk` still decides what happens.
 * Money is whole rupiah and percentages are basis points (1050 = 10,5%), so no floating point is involved.
 */

export interface BuiltOps {
  ops: BulkRowOp[];
  /** Picked items that get no operation, each with the reason (never left out silently). */
  skipped: RowIssue[];
}

const label = (row: MenuTableRow) => row.name.slice(0, 70);
const skip = (row: MenuTableRow, code: RowIssue["code"], message: string): RowIssue => ({ rowRef: label(row), column: null, code, message });

async function pickedRows(db: Kysely<DB>, actor: Actor, context: BulkContext, dishIds: readonly string[]) {
  if (dishIds.length === 0) throw new MenuError("Pilih item dulu.");
  const table = await listMenuTable(db, actor, context, { dishIds });
  return table;
}

export async function buildPriceRuleOps(db: Kysely<DB>, actor: Actor, context: BulkContext, input: { dishIds: readonly string[]; rule: PriceRule }): Promise<BuiltOps> {
  checkPriceRule(input.rule);
  const table = await pickedRows(db, actor, context, input.dishIds);
  const ops: BulkRowOp[] = [];
  const skipped: RowIssue[] = [];
  const target = input.rule.target;
  for (const row of table.rows) {
    if (target.kind === "base") {
      const next = applyPriceRule(input.rule, row.basePrice);
      if (next === row.basePrice) skipped.push(skip(row, "price_unchanged", `Harga ${row.name} tetap sama.`));
      else ops.push({ rowRef: label(row), dishId: row.id, dish: { basePrice: next } });
      continue;
    }
    const store = row.stores.find((s) => s.storeId === target.storeId && s.channel === target.channel);
    if (!store) skipped.push(skip(row, "unknown_store", "Cabang atau cara pesan tidak ditemukan."));
    else if (store.price === null) skipped.push(skip(row, "price_unchanged", `${row.name} ikut harga dasar di cabang itu, jadi aturan tidak mengubahnya.`));
    else {
      const next = applyPriceRule(input.rule, store.price);
      if (next === store.price) skipped.push(skip(row, "price_unchanged", `Harga ${row.name} tetap sama.`));
      else ops.push({ rowRef: label(row), dishId: row.id, stores: [{ storeId: target.storeId, channel: target.channel, price: next }] });
    }
  }
  return { ops, skipped };
}

/** «Tandai habis»: every enabled channel of one store, for the picked items. */
export async function buildSoldOutOps(db: Kysely<DB>, actor: Actor, context: BulkContext, input: { dishIds: readonly string[]; storeId: string; soldOut: boolean }): Promise<BuiltOps> {
  const table = await pickedRows(db, actor, context, input.dishIds);
  const ops: BulkRowOp[] = [];
  const skipped: RowIssue[] = [];
  for (const row of table.rows) {
    const here = row.stores.filter((s) => s.storeId === input.storeId && s.isAvailable === input.soldOut);
    if (!row.stores.some((s) => s.storeId === input.storeId)) skipped.push(skip(row, "unknown_store", "Cabang tidak ditemukan."));
    else if (here.length === 0) skipped.push(skip(row, "unchanged", `${row.name} sudah ${input.soldOut ? "habis" : "tersedia"}.`));
    else ops.push({ rowRef: label(row), dishId: row.id, stores: here.map((s) => ({ storeId: s.storeId, channel: s.channel, isAvailable: !input.soldOut })) });
  }
  return { ops, skipped };
}

/** «Pindah kategori»: the picked items go to one category and leave the ones they were in. */
export async function buildMoveCategoryOps(db: Kysely<DB>, actor: Actor, context: BulkContext, input: { dishIds: readonly string[]; categoryId: string }): Promise<BuiltOps> {
  const table = await pickedRows(db, actor, context, input.dishIds);
  if (!table.categories.some((c) => c.id === input.categoryId)) throw new MenuError("Kategori tidak ditemukan.");
  const ops: BulkRowOp[] = [];
  const skipped: RowIssue[] = [];
  for (const row of table.rows) {
    if (row.categoryIds.length === 1 && row.categoryIds[0] === input.categoryId) skipped.push(skip(row, "unchanged", `${row.name} sudah di kategori itu.`));
    else ops.push({ rowRef: label(row), dishId: row.id, dish: { categoryIds: [input.categoryId] } });
  }
  return { ops, skipped };
}

/** «Salin ke cabang»: harga and availability of one store copied to another, channel by channel. */
export async function buildCopyToStoreOps(
  db: Kysely<DB>,
  actor: Actor,
  context: BulkContext,
  input: { dishIds: readonly string[]; fromStoreId: string; toStoreId: string; fields: readonly ("price" | "availability")[] },
): Promise<BuiltOps> {
  if (input.fromStoreId === input.toStoreId) throw new MenuError("Pilih dua cabang yang berbeda.");
  if (input.fields.length === 0) throw new MenuError("Pilih yang disalin: harga atau ketersediaan.");
  const table = await pickedRows(db, actor, context, input.dishIds);
  const channelsOf = (storeId: string) => table.stores.find((s) => s.storeId === storeId)?.channels;
  const from = channelsOf(input.fromStoreId);
  const to = channelsOf(input.toStoreId);
  if (!from || !to) throw new MenuError("Cabang tidak ditemukan.");
  const ops: BulkRowOp[] = [];
  const skipped: RowIssue[] = [];
  for (const row of table.rows) {
    const stores = [];
    for (const source of row.stores.filter((s) => s.storeId === input.fromStoreId)) {
      const target = row.stores.find((s) => s.storeId === input.toStoreId && s.channel === source.channel);
      if (!target) {
        skipped.push(skip(row, "unknown_store", `${row.name}: cara pesan ${source.channel} tidak aktif di cabang tujuan, jadi dilewati.`));
        continue;
      }
      const patch = {
        storeId: input.toStoreId,
        channel: source.channel,
        ...(input.fields.includes("price") && source.price !== target.price ? { price: source.price } : {}),
        ...(input.fields.includes("availability") && source.isAvailable !== target.isAvailable ? { isAvailable: source.isAvailable } : {}),
      };
      if ("price" in patch || "isAvailable" in patch) stores.push(patch);
    }
    if (stores.length) ops.push({ rowRef: label(row), dishId: row.id, stores });
  }
  return { ops, skipped };
}
