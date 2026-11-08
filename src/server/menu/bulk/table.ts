import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { distinctStoreNames } from "@/lib/stores/names";
import { guardFormula } from "@/server/csv/formula";
import { accessibleStoreIds } from "@/server/stores/access";
import type { Actor } from "../service";
import { COLUMN_PERMISSION, canEditColumn, type BulkActor, type BulkColumn } from "./ops";

/**
 * The menu as one table of existing items, for the Tabel and Kartu modes and for pasting back (ORD2-09 unit 3).
 * Reads only. The merchant comes from `actor`; a member limited to some stores sees only those stores.
 */

export interface MenuTableRow {
  id: string;
  name: string;
  nameEn: string | null;
  basePrice: number;
  isActive: boolean;
  sku: string | null;
  plu: string | null;
  categoryIds: string[];
  /** 1-based place in each category the item sits in. */
  positions: Record<string, number>;
  /** Every store and channel the member may see; no saved row means base price and available. */
  stores: { storeId: string; channel: string; price: number | null; isAvailable: boolean }[];
}

export interface MenuTable {
  rows: MenuTableRow[];
  categories: { id: string; name: string }[];
  stores: { storeId: string; name: string; channels: string[] }[];
  /** Per column, from the same rule the server applies when saving (`canEditColumn`). False means read only. */
  editable: Record<BulkColumn, boolean>;
}

export interface BulkContext {
  /** Permission codes of the signed-in role. */
  permissions: ReadonlySet<string>;
}

export async function bulkActor(db: Kysely<DB>, actor: Actor, context: BulkContext): Promise<BulkActor> {
  return { permissions: context.permissions, storeScope: await accessibleStoreIds(db, actor.merchantId, actor.membershipId) };
}

export async function listMenuTable(db: Kysely<DB>, actor: Actor, context: BulkContext, options: { storeId?: string; dishIds?: readonly string[] } = {}): Promise<MenuTable> {
  const scope = await bulkActor(db, actor, context);
  const dishRows = await db
    .selectFrom("dishes")
    .select(["id", "name", "name_en", "base_price", "is_active", "sku", "plu"])
    .where("merchant_id", "=", actor.merchantId)
    .where("kind", "=", "item")
    .where("deleted_at", "is", null)
    .$if(!!options.dishIds, (q) => q.where("id", "in", options.dishIds!.length ? [...options.dishIds!] : [""]))
    .orderBy("name")
    .orderBy("id")
    .execute();
  const categories = await db.selectFrom("categories").select(["id", "name"]).where("merchant_id", "=", actor.merchantId).orderBy("sort_order").orderBy("name").execute();
  const placed = await db
    .selectFrom("category_dishes as cd")
    .innerJoin("categories as c", "c.id", "cd.category_id")
    .select(["cd.category_id", "cd.dish_id"])
    .where("c.merchant_id", "=", actor.merchantId)
    .orderBy("cd.sort_order")
    .orderBy("cd.dish_id")
    .execute();
  const channelRows = await db
    .selectFrom("stores as s")
    .innerJoin("store_channels as sc", "sc.store_id", "s.id")
    .select(["s.id as storeId", "s.name", "s.code", "sc.channel"])
    .where("s.merchant_id", "=", actor.merchantId)
    .where("s.is_active", "=", true)
    .where("s.deleted_at", "is", null)
    .where("sc.is_enabled", "=", true)
    .$if(!!options.storeId, (q) => q.where("s.id", "=", options.storeId!))
    .orderBy("s.name")
    .orderBy("sc.channel")
    .execute();
  const visible = channelRows.filter((row) => scope.storeScope === null || scope.storeScope.has(row.storeId));
  const names = distinctStoreNames([...new Map(visible.map((r) => [r.storeId, { id: r.storeId, name: r.name, code: r.code }])).values()]);
  const stores = [...new Map(visible.map((r) => [r.storeId, { storeId: r.storeId, name: names.get(r.storeId) ?? r.name, channels: [] as string[] }])).values()];
  for (const row of visible) stores.find((s) => s.storeId === row.storeId)!.channels.push(row.channel);
  const prices = visible.length && dishRows.length
    ? await db
        .selectFrom("store_dish_prices")
        .select(["store_id", "dish_id", "channel", "price", "is_available"])
        .where("store_id", "in", [...new Set(visible.map((r) => r.storeId))])
        .where("dish_id", "in", dishRows.map((r) => r.id))
        .execute()
    : [];
  const saved = new Map(prices.map((p) => [`${p.dish_id}:${p.store_id}:${p.channel}`, p]));
  const places = new Map<string, Map<string, number>>();
  const counts = new Map<string, number>();
  for (const row of placed) {
    const next = (counts.get(row.category_id) ?? 0) + 1;
    counts.set(row.category_id, next);
    places.set(row.dish_id, (places.get(row.dish_id) ?? new Map()).set(row.category_id, next));
  }
  const rows: MenuTableRow[] = dishRows.map((dish) => {
    const positions = Object.fromEntries(places.get(dish.id) ?? []);
    return {
      id: dish.id,
      name: dish.name,
      nameEn: dish.name_en,
      basePrice: Number(dish.base_price),
      isActive: dish.is_active,
      sku: dish.sku,
      plu: dish.plu,
      categoryIds: Object.keys(positions),
      positions,
      stores: visible.map((v) => {
        const row = saved.get(`${dish.id}:${v.storeId}:${v.channel}`);
        return { storeId: v.storeId, channel: v.channel, price: row?.price == null ? null : Number(row.price), isAvailable: row?.is_available ?? true };
      }),
    };
  });
  const editable = Object.fromEntries((Object.keys(COLUMN_PERMISSION) as BulkColumn[]).map((column) => [column, canEditColumn(column, scope)])) as Record<BulkColumn, boolean>;
  return { rows, categories, stores, editable };
}

/** Header cells for the copy-out text: the same titles `parsePaste` understands. */
export function storeColumnTitles(table: MenuTable): { price: string[]; available: string[] } {
  const titles = table.stores.flatMap((s) => s.channels.map((channel) => `${s.name} ${channel}`));
  return { price: titles.map((t) => `Harga ${t}`), available: titles.map((t) => `Tersedia ${t}`) };
}

/** The table as tab-separated text to paste into a spreadsheet. Every text cell goes through `guardFormula`. */
export function tableToText(table: MenuTable): string {
  const titles = storeColumnTitles(table);
  const header = ["id", "Nama", "Nama (English)", "Harga dasar", "Aktif", "Kategori", "SKU", "PLU", ...titles.price, ...titles.available];
  const categoryName = new Map(table.categories.map((c) => [c.id, c.name]));
  const cell = (value: string) => guardFormula(value).replace(/[\t\r\n]+/g, " ");
  const lines = table.rows.map((row) =>
    [
      row.id,
      cell(row.name),
      cell(row.nameEn ?? ""),
      String(row.basePrice),
      row.isActive ? "ya" : "tidak",
      cell(row.categoryIds.map((id) => categoryName.get(id) ?? "").join(" | ")),
      cell(row.sku ?? ""),
      cell(row.plu ?? ""),
      ...row.stores.map((s) => (s.price === null ? "-" : String(s.price))),
      ...row.stores.map((s) => (s.isAvailable ? "ya" : "tidak")),
    ].join("\t"),
  );
  return [header.join("\t"), ...lines].join("\n");
}
