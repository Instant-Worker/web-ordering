/*
 * The item editor's "Riwayat perubahan": settings_audit_log rows of one item, its choice groups and
 * their options, said in the words staff use. Prices are integer rupiah throughout.
 */

import { formatIdr } from "@/lib/ordering/cart";

export interface HistoryRow {
  id: string;
  tableName: string;
  oldValue: unknown;
  newValue: unknown;
}

type Values = Record<string, unknown>;
const record = (value: unknown): Values | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Values) : null);

/** The item's fields from either audit spelling: the snapshot read before a change (snake_case) or the input saved (camelCase). */
export interface DishSnapshot {
  name: string;
  description: string | null;
  /** Undefined when the save left the English field alone; null when it was cleared or empty. */
  nameEn: string | null | undefined;
  descriptionEn: string | null | undefined;
  kind: "item" | "modifier";
  basePrice: number;
  sku: string | null;
  plu: string | null;
  isActive: boolean;
  /** Missing on rows written before the editor kept them. */
  categoryIds: string[] | null;
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** A full snapshot of the item, or null when the row does not hold one (a create, a hide, a counter setting). */
export function dishSnapshot(value: unknown): DishSnapshot | null {
  const v = record(value);
  if (!v) return null;
  const pick = (camel: string, snake: string) => (camel in v ? v[camel] : v[snake]);
  // A save that left a field alone does not carry its key; a cleared field carries null.
  const optional = (camel: string, snake: string) => (camel in v || snake in v ? text(pick(camel, snake)) : undefined);
  const price = pick("basePrice", "base_price");
  const name = text(v.name);
  const active = pick("isActive", "is_active");
  const kind = v.kind;
  if (name === null || (typeof price !== "number" && typeof price !== "string") || typeof active !== "boolean" || (kind !== "item" && kind !== "modifier")) {
    return null;
  }
  const basePrice = Number(price);
  if (!Number.isSafeInteger(basePrice)) return null;
  const categories = v.categoryIds;
  return {
    name,
    description: text(v.description),
    nameEn: optional("nameEn", "name_en"),
    descriptionEn: optional("descriptionEn", "description_en"),
    kind,
    basePrice,
    sku: text(v.sku),
    plu: text(v.plu),
    isActive: active,
    categoryIds: Array.isArray(categories) && categories.every((c) => typeof c === "string") ? (categories as string[]) : null,
  };
}

const sameList = (a: string[] | null, b: string[] | null) => a === null || b === null || [...a].sort().join() === [...b].sort().join();

/** What one item save changed, e.g. ["Harga Rp25.000 jadi Rp28.000", "Disembunyikan dari menu"]. */
export function dishChanges(before: DishSnapshot, after: DishSnapshot): string[] {
  const changes: string[] = [];
  if (before.name !== after.name) changes.push(`Nama ${before.name} jadi ${after.name}`);
  if (before.basePrice !== after.basePrice) changes.push(`Harga ${formatIdr(before.basePrice)} jadi ${formatIdr(after.basePrice)}`);
  if (before.isActive !== after.isActive) changes.push(after.isActive ? "Ditampilkan di menu" : "Disembunyikan dari menu");
  if (!sameList(before.categoryIds, after.categoryIds)) changes.push("Kategori diubah");
  if ((before.description ?? "") !== (after.description ?? "")) changes.push("Deskripsi diubah");
  // Undefined in a save leaves English alone; null clears it, which is a change too.
  if (after.nameEn !== undefined && (before.nameEn ?? "") !== (after.nameEn ?? "")) changes.push(after.nameEn ? "Nama English diubah" : "Nama English dihapus");
  if (after.descriptionEn !== undefined && (before.descriptionEn ?? "") !== (after.descriptionEn ?? "")) {
    changes.push(after.descriptionEn ? "Deskripsi English diubah" : "Deskripsi English dihapus");
  }
  if ((before.sku ?? "") !== (after.sku ?? "") || (before.plu ?? "") !== (after.plu ?? "")) changes.push("Kode kasir diubah");
  if (before.kind !== after.kind) changes.push(after.kind === "item" ? "Dijual sebagai menu sendiri" : "Dijadikan pilihan di menu lain");
  return changes;
}

/** One line for a history row. */
export function describeHistoryRow(row: HistoryRow): string {
  const before = record(row.oldValue);
  const after = record(row.newValue);
  if (row.tableName === "dishes") {
    if (!before) return "Item dibuat";
    const a = dishSnapshot(before);
    const b = dishSnapshot(after);
    if (a && b) return dishChanges(a, b).join(", ") || "Disimpan tanpa perubahan";
    if (after && after.is_active === false) return "Disembunyikan dari menu";
    return "Pengaturan item diubah";
  }
  if (row.tableName === "customization_groups") {
    const name = text(after?.name) ?? text(before?.name) ?? "pilihan";
    if (!before && after?.copiedFrom) return "Grup pilihan dipakai dari item lain";
    if (!before) return `Grup ${name} ditambah`;
    if (!after) return `Grup ${name} dihapus`;
    if ("sharedGroupId" in after && after.sharedGroupId === null) return "Grup dilepas dari grup bersama";
    return `Grup ${name} diubah`;
  }
  if (row.tableName === "customization_options") {
    if (!before) return "Pilihan ditambah";
    // Rows written before #268 have no name.
    if (!after) return text(before?.name) ? `${text(before?.name)} dikeluarkan dari grup` : "Pilihan dikeluarkan";
    return "Pilihan diubah";
  }
  if (row.tableName === "menu_bulk_edit") {
    const rows = typeof after?.rowCount === "number" ? ` (${after.rowCount} item)` : "";
    return after?.source === "undo" ? `Perubahan massal dibatalkan${rows}` : `Diubah massal${rows}`;
  }
  return "Diubah";
}
