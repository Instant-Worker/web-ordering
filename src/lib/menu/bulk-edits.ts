/**
 * What the owner has typed into the bulk menu table, kept in the browser until «Tinjau perubahan» (ORD2-09).
 * Pure functions: turn cell edits into operations for the server, read a price the way the table's cells do, and say
 * a change in words. Nothing here saves anything.
 */
import { formatIdr } from "@/lib/ordering/cart";
import { PRICE_MAX_RUPIAH } from "@/lib/menu/price-input";
import type { BulkRowOp } from "@/server/menu/bulk/ops";
import type { BulkChange, ChangeField } from "@/server/menu/bulk/service";
import type { MenuTableRow } from "@/server/menu/bulk/table";

export interface CellEdit {
  price?: number | null;
  isAvailable?: boolean;
}

/** One item's unsaved edits. A field is present only while it differs from what is saved. */
export interface RowEdit {
  name?: string;
  basePrice?: number;
  isActive?: boolean;
  /** The one category the item is moved to. */
  categoryId?: string;
  sku?: string | null;
  plu?: string | null;
  /** By `${storeId}:${channel}`. */
  stores?: Record<string, CellEdit>;
}

export type Edits = Record<string, RowEdit>;

export const storeKey = (storeId: string, channel: string) => `${storeId}:${channel}`;

/** A price cell as whole rupiah, or null when it is not one. Accepts "25000", "Rp 25.000", "25rb", "25k". */
export function parsePriceText(text: string): number | null {
  const cell = text.trim().toLowerCase().replace(/^rp\.?\s*/, "").replace(/\s+/g, "");
  if (!cell) return null;
  const thousands = /^(\d+)(rb|k|ribu)$/.exec(cell);
  const value = thousands ? Number(thousands[1]) * 1000 : /^\d{1,3}(\.\d{3})+$/.test(cell) ? Number(cell.replace(/\./g, "")) : /^\d+$/.test(cell) ? Number(cell) : null;
  return value !== null && Number.isSafeInteger(value) && value <= PRICE_MAX_RUPIAH ? value : null;
}

/** Drops the edits that put a cell back to what is saved, and the rows left with nothing. */
export function tidy(edits: Edits, rows: ReadonlyMap<string, MenuTableRow>): Edits {
  const out: Edits = {};
  for (const [id, edit] of Object.entries(edits)) {
    const row = rows.get(id);
    if (!row) continue;
    const next: RowEdit = {};
    if (edit.name !== undefined && edit.name !== row.name) next.name = edit.name;
    if (edit.basePrice !== undefined && edit.basePrice !== row.basePrice) next.basePrice = edit.basePrice;
    if (edit.isActive !== undefined && edit.isActive !== row.isActive) next.isActive = edit.isActive;
    if (edit.categoryId !== undefined && !(row.categoryIds.length === 1 && row.categoryIds[0] === edit.categoryId)) next.categoryId = edit.categoryId;
    if (edit.sku !== undefined && (edit.sku || null) !== row.sku) next.sku = edit.sku;
    if (edit.plu !== undefined && (edit.plu || null) !== row.plu) next.plu = edit.plu;
    for (const [key, cell] of Object.entries(edit.stores ?? {})) {
      const saved = row.stores.find((s) => storeKey(s.storeId, s.channel) === key);
      if (!saved) continue;
      const kept: CellEdit = {};
      if (cell.price !== undefined && cell.price !== saved.price) kept.price = cell.price;
      if (cell.isAvailable !== undefined && cell.isAvailable !== saved.isAvailable) kept.isAvailable = cell.isAvailable;
      if (Object.keys(kept).length) (next.stores ??= {})[key] = kept;
    }
    if (Object.keys(next).length) out[id] = next;
  }
  return out;
}

export const countEdited = (edits: Edits): number => Object.keys(edits).length;

/** The operations for the server: only what differs, one per item, in the order of the table. */
export function editsToOps(edits: Edits, rows: readonly MenuTableRow[], confirmed: { free: ReadonlySet<string>; checked: ReadonlySet<string> } = { free: new Set(), checked: new Set() }): BulkRowOp[] {
  const ops: BulkRowOp[] = [];
  for (const row of rows) {
    const edit = edits[row.id];
    if (!edit) continue;
    const dish: NonNullable<BulkRowOp["dish"]> = {};
    if (edit.name !== undefined) dish.name = edit.name;
    if (edit.basePrice !== undefined) dish.basePrice = edit.basePrice;
    if (edit.isActive !== undefined) dish.isActive = edit.isActive;
    if (edit.categoryId !== undefined) dish.categoryIds = [edit.categoryId];
    if (edit.sku !== undefined) dish.sku = edit.sku || null;
    if (edit.plu !== undefined) dish.plu = edit.plu || null;
    const stores = Object.entries(edit.stores ?? {}).map(([key, cell]) => {
      const [storeId, channel] = [key.slice(0, 36), key.slice(37)];
      return { storeId, channel, ...(cell.price !== undefined ? { price: cell.price } : {}), ...(cell.isAvailable !== undefined ? { isAvailable: cell.isAvailable } : {}) };
    });
    const free = [...(confirmed.free.has(`${row.id}|dish`) ? ["dish"] : []), ...stores.filter((s) => confirmed.free.has(`${row.id}|${storeKey(s.storeId, s.channel)}`)).map((s) => storeKey(s.storeId, s.channel))];
    ops.push({
      rowRef: row.name.slice(0, 70),
      dishId: row.id,
      ...(Object.keys(dish).length ? { dish } : {}),
      ...(stores.length ? { stores } : {}),
      ...(free.length ? { freeConfirmed: free } : {}),
      ...(confirmed.checked.has(row.id) ? { checkConfirmed: true } : {}),
    });
  }
  return ops;
}

/** Merges operations from the bulk bar or a suggestion into the edits, replacing the cells they name. */
export function opsToEdits(ops: readonly BulkRowOp[], edits: Edits): Edits {
  const out: Edits = { ...edits };
  for (const op of ops) {
    const edit: RowEdit = { ...out[op.dishId] };
    const d = op.dish ?? {};
    if (d.name !== undefined) edit.name = d.name;
    if (d.basePrice !== undefined) edit.basePrice = d.basePrice;
    if (d.isActive !== undefined) edit.isActive = d.isActive;
    if (d.categoryIds?.length === 1) edit.categoryId = d.categoryIds[0];
    if (d.sku !== undefined) edit.sku = d.sku;
    if (d.plu !== undefined) edit.plu = d.plu;
    for (const s of op.stores ?? []) {
      edit.stores = { ...edit.stores, [storeKey(s.storeId, s.channel)]: { ...edit.stores?.[storeKey(s.storeId, s.channel)], ...(s.price !== undefined ? { price: s.price } : {}), ...(s.isAvailable !== undefined ? { isAvailable: s.isAvailable } : {}) } };
    }
    out[op.dishId] = edit;
  }
  return out;
}

export const FIELD_LABEL: Record<ChangeField, string> = {
  name: "Nama",
  nameEn: "Nama (English)",
  basePrice: "Harga dasar",
  isActive: "Tampil di menu",
  categoryIds: "Kategori",
  position: "Urutan",
  sku: "SKU",
  plu: "PLU",
  storePrice: "Harga cabang",
  isAvailable: "Ketersediaan",
};

export interface Names {
  categories: ReadonlyMap<string, string>;
  /** `${storeId}` to the store's name. */
  stores: ReadonlyMap<string, string>;
}

/** A saved or new value as the owner reads it. */
export function formatValue(field: ChangeField, value: unknown, names: Names): string {
  if (value === null || value === undefined || value === "") return field === "storePrice" ? "ikut harga dasar" : "kosong";
  switch (field) {
    case "basePrice":
    case "storePrice":
      return typeof value === "number" ? formatIdr(value) : String(value);
    case "isActive":
      return value ? "Tampil" : "Disembunyikan";
    case "isAvailable":
      return value ? "Tersedia" : "Habis";
    case "categoryIds":
      return Array.isArray(value) && value.length ? value.map((id) => names.categories.get(String(id)) ?? "kategori lain").join(", ") : "tanpa kategori";
    case "position": {
      const place = value as { categoryId?: string; index?: number };
      return `nomor ${place.index ?? "?"} di ${names.categories.get(place.categoryId ?? "") ?? "kategori"}`;
    }
    default:
      return String(value);
  }
}

/** «Harga Latte Reguler diubah dari Rp35.000 menjadi Rp38.500»: also what a screen reader is told. */
export function describeChange(dishName: string, change: Pick<BulkChange, "field" | "storeId" | "channel" | "before" | "after">, names: Names): string {
  const where = change.storeId ? ` ${names.stores.get(change.storeId) ?? "cabang"} ${change.channel ?? ""}`.trimEnd() : "";
  return `${FIELD_LABEL[change.field]}${where} ${dishName} diubah dari ${formatValue(change.field, change.before, names)} menjadi ${formatValue(change.field, change.after, names)}`;
}

/** Marks the operations of the confirmed items as checked, and their Rp0 as meant (the owner ticked «Saya sudah memeriksa»). */
export function confirmOps(ops: readonly BulkRowOp[], confirmed: ReadonlySet<string>): BulkRowOp[] {
  return ops.map((op) =>
    confirmed.has(op.dishId) ? { ...op, checkConfirmed: true, freeConfirmed: ["dish", ...(op.stores ?? []).map((s) => storeKey(s.storeId, s.channel))] } : op,
  );
}

/** «10» or «10,5» percent as basis points (1000 and 1050), or null when it is not a plain percentage. */
export function parsePercent(text: string): number | null {
  const m = /^(\d{1,4})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1]) * 100 + (m[2] ? Number(m[2].padEnd(2, "0")) : 0);
}
