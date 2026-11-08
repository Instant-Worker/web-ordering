/**
 * Bulk menu edit, operation types and their boundary check (ORD2-09, plan 2026-11-08-1098).
 * `parseBulkOps` reads untrusted input and returns clean operations; `checkBulkPermissions` decides per column
 * whether the actor may change it. Both run when a draft is made and again when it is applied.
 */
import { PRICE_MAX_RUPIAH } from "@/lib/menu/price-input";
import { BULK_MAX_CATEGORIES_PER_ROW, BULK_MAX_CHANGES, BULK_MAX_ROWS, BULK_MAX_STORES_PER_ROW } from "./limits";
import { isUuid, parseCode, parseName, parseOptionalName, type Parsed } from "../validation";

export type BulkSource = "table" | "paste" | "csv" | "ai";
export type BulkStatus = "draft" | "applied" | "discarded" | "undone";
export type RowStatus = "ready" | "check" | "error" | "skipped";

export interface DishPatch {
  name?: string;
  nameEn?: string | null;
  /** Integer rupiah. */
  basePrice?: number;
  isActive?: boolean;
  categoryIds?: string[];
  /** 1-based place inside one category. */
  position?: { categoryId: string; index: number };
  /** «Kode kasir». Null removes it. */
  sku?: string | null;
  plu?: string | null;
}

export interface StorePatch {
  storeId: string;
  channel: string;
  /** Null follows the base price. */
  price?: number | null;
  isAvailable?: boolean;
}

export interface BulkRowOp {
  rowRef: string;
  dishId: string;
  dish?: DishPatch;
  stores?: StorePatch[];
  /** "dish" or "<storeId>:<channel>" whose Rp0 the owner confirmed. */
  freeConfirmed?: string[];
  checkConfirmed?: boolean;
}

export interface RowIssue {
  rowRef: string;
  column: string | null;
  code:
    | "not_found" | "ambiguous_name" | "bad_value" | "price_uncertain" | "free_unconfirmed" | "unknown_category"
    | "unknown_store" | "no_permission" | "duplicate_row" | "stale" | "duplicate_code" | "price_unchanged" | "unchanged";
  message: string;
  conflict?: { by: string | null; at: string };
}

/** Column key to the permission that guards it. */
export const COLUMN_PERMISSION = {
  name: "menu.write",
  nameEn: "menu.write",
  isActive: "menu.write",
  categoryIds: "menu.write",
  position: "menu.write",
  sku: "menu.write",
  plu: "menu.write",
  basePrice: "menu.price",
  storePrice: "menu.price",
  isAvailable: "menu.availability",
} as const;
export type BulkColumn = keyof typeof COLUMN_PERMISSION;

/** Columns that change every store at once: only an actor without a store limit may touch them. */
const MERCHANT_COLUMNS: readonly BulkColumn[] = ["name", "nameEn", "isActive", "categoryIds", "position", "sku", "plu", "basePrice"];

const COLUMN_LABEL: Record<BulkColumn, string> = {
  name: "Nama",
  nameEn: "Nama (English)",
  isActive: "Status aktif",
  categoryIds: "Kategori",
  position: "Urutan",
  sku: "Kode kasir",
  plu: "Kode kasir",
  basePrice: "Harga dasar",
  storePrice: "Harga cabang",
  isAvailable: "Ketersediaan",
};

const DISH_KEYS = ["name", "nameEn", "basePrice", "isActive", "categoryIds", "position", "sku", "plu"];
const STORE_KEYS = ["storeId", "channel", "price", "isAvailable"];
const OP_KEYS = ["rowRef", "dishId", "dish", "stores", "freeConfirmed", "checkConfirmed"];
const SOURCES: readonly string[] = ["table", "paste", "csv", "ai"];
const CHANNEL = /^[A-Za-z0-9_-]{1,40}$/;
const REF_MAX = 80;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const bad = <T>(error: string): Parsed<T> => ({ ok: false, error });
const good = <T>(value: T): Parsed<T> => ({ ok: true, value });

function price(value: unknown, label: string, allowNull: boolean): Parsed<number | null> {
  if (value === null && allowNull) return good(null);
  if (typeof value !== "number" || !Number.isInteger(value)) return bad(`${label}: harus rupiah bulat, tanpa pecahan.`);
  if (value < 0) return bad(`${label}: tidak boleh negatif.`);
  if (value > PRICE_MAX_RUPIAH) return bad(`${label}: terlalu besar.`);
  return good(value);
}

function parseDishPatch(raw: unknown): Parsed<DishPatch> {
  if (!isRecord(raw)) return bad("Perubahan item tidak dikenali.");
  const unknown = Object.keys(raw).find((key) => !DISH_KEYS.includes(key));
  if (unknown) return bad(`Kolom ${unknown} tidak bisa diubah.`);
  const out: DishPatch = {};
  if (raw.name !== undefined) {
    const name = typeof raw.name === "string" ? parseName(raw.name) : bad<string>("Nama harus teks.");
    if (!name.ok) return name;
    out.name = name.value;
  }
  if (raw.nameEn !== undefined) {
    if (raw.nameEn !== null && typeof raw.nameEn !== "string") return bad("Nama (English) harus teks.");
    const nameEn = parseOptionalName(raw.nameEn ?? "", "Nama (English)");
    if (!nameEn.ok) return nameEn;
    out.nameEn = nameEn.value;
  }
  if (raw.basePrice !== undefined) {
    const value = price(raw.basePrice, "Harga dasar", false);
    if (!value.ok) return value;
    out.basePrice = value.value as number;
  }
  if (raw.isActive !== undefined) {
    if (typeof raw.isActive !== "boolean") return bad("Status aktif harus ya atau tidak.");
    out.isActive = raw.isActive;
  }
  if (raw.categoryIds !== undefined) {
    const ids = raw.categoryIds;
    if (!Array.isArray(ids) || ids.length > BULK_MAX_CATEGORIES_PER_ROW || !ids.every((id) => typeof id === "string" && isUuid(id))) {
      return bad("Kategori tidak dikenali.");
    }
    out.categoryIds = [...new Set(ids as string[])];
  }
  if (raw.position !== undefined) {
    const pos = raw.position;
    if (!isRecord(pos) || typeof pos.categoryId !== "string" || !isUuid(pos.categoryId)) return bad("Urutan tidak dikenali.");
    if (typeof pos.index !== "number" || !Number.isInteger(pos.index) || pos.index < 1 || pos.index > 10_000) {
      return bad("Urutan harus angka bulat mulai dari 1.");
    }
    out.position = { categoryId: pos.categoryId, index: pos.index };
  }
  for (const key of ["sku", "plu"] as const) {
    const value = raw[key];
    if (value === undefined) continue;
    if (value === null) {
      out[key] = null;
      continue;
    }
    if (typeof value !== "string" || !value.trim()) return bad("Kode kasir kosong tidak dikirim. Pakai null untuk menghapus.");
    const code = parseCode(value, COLUMN_LABEL[key]);
    if (!code.ok) return code;
    out[key] = code.value;
  }
  return good(out);
}

function parseStorePatch(raw: unknown): Parsed<StorePatch> {
  if (!isRecord(raw)) return bad("Perubahan cabang tidak dikenali.");
  const unknown = Object.keys(raw).find((key) => !STORE_KEYS.includes(key));
  if (unknown) return bad(`Kolom ${unknown} tidak bisa diubah.`);
  if (typeof raw.storeId !== "string" || !isUuid(raw.storeId)) return bad("Cabang tidak dikenali.");
  if (typeof raw.channel !== "string" || !CHANNEL.test(raw.channel)) return bad("Kanal tidak dikenali.");
  const out: StorePatch = { storeId: raw.storeId, channel: raw.channel };
  if (raw.price !== undefined) {
    const value = price(raw.price, "Harga cabang", true);
    if (!value.ok) return value;
    out.price = value.value;
  }
  if (raw.isAvailable !== undefined) {
    if (typeof raw.isAvailable !== "boolean") return bad("Ketersediaan harus ya atau tidak.");
    out.isAvailable = raw.isAvailable;
  }
  if (out.price === undefined && out.isAvailable === undefined) return bad("Perubahan cabang kosong.");
  return good(out);
}

/** Number of single changes in one operation (a category set or a place counts once). */
export function countChanges(op: BulkRowOp): number {
  let n = op.dish ? Object.keys(op.dish).length : 0;
  for (const store of op.stores ?? []) n += (store.price !== undefined ? 1 : 0) + (store.isAvailable !== undefined ? 1 : 0);
  return n;
}

/** Columns an operation touches, for the permission check. */
export function columnsOf(op: BulkRowOp): Set<BulkColumn> {
  const columns = new Set<BulkColumn>();
  for (const key of Object.keys(op.dish ?? {})) columns.add(key as BulkColumn);
  for (const store of op.stores ?? []) {
    if (store.price !== undefined) columns.add("storePrice");
    if (store.isAvailable !== undefined) columns.add("isAvailable");
  }
  return columns;
}

const validFreeKey = (value: unknown): boolean =>
  typeof value === "string" && (value === "dish" || (value.length > 37 && value[36] === ":" && isUuid(value.slice(0, 36)) && CHANNEL.test(value.slice(37))));

/**
 * Reads untrusted operations. A malformed row fails the whole call with the row named, so nothing is cut
 * silently. Plan rule: an AI suggestion may only change availability and categories.
 */
export function parseBulkOps(raw: unknown, source: BulkSource): Parsed<BulkRowOp[]> {
  if (!SOURCES.includes(source)) return bad("Sumber perubahan tidak dikenali.");
  if (!Array.isArray(raw)) return bad("Format perubahan tidak dikenali.");
  if (raw.length === 0) return bad("Tidak ada perubahan.");
  if (raw.length > BULK_MAX_ROWS) return bad(`Terlalu panjang. Maksimal ${BULK_MAX_ROWS} baris sekali tempel. Pecah jadi beberapa tempel.`);
  const ops: BulkRowOp[] = [];
  const seenDishes = new Set<string>();
  let changes = 0;
  for (const item of raw) {
    if (!isRecord(item)) return bad("Format perubahan tidak dikenali.");
    const ref = typeof item.rowRef === "string" ? item.rowRef.trim() : "";
    if (!ref) return bad("Ada baris tanpa penanda.");
    if (ref.length > REF_MAX) return bad(`Penanda baris terlalu panjang (maksimal ${REF_MAX} karakter): ${ref.slice(0, 20)}...`);
    const fail = (message: string) => bad<BulkRowOp[]>(`${ref}: ${message}`);
    const unknown = Object.keys(item).find((key) => !OP_KEYS.includes(key));
    if (unknown) return fail(`kolom ${unknown} tidak dikenali.`);
    if (typeof item.dishId !== "string" || !isUuid(item.dishId)) return fail("item menu tidak dikenali.");
    const dishId = item.dishId.toLowerCase();
    if (seenDishes.has(dishId)) return fail("item yang sama muncul dua kali.");
    seenDishes.add(dishId);
    const op: BulkRowOp = { rowRef: ref, dishId };
    if (item.dish !== undefined) {
      const dish = parseDishPatch(item.dish);
      if (!dish.ok) return fail(dish.error);
      op.dish = dish.value;
    }
    if (item.stores !== undefined) {
      if (!Array.isArray(item.stores) || item.stores.length > BULK_MAX_STORES_PER_ROW) return fail("daftar cabang tidak dikenali.");
      const stores: StorePatch[] = [];
      const seen = new Set<string>();
      for (const entry of item.stores) {
        const store = parseStorePatch(entry);
        if (!store.ok) return fail(store.error);
        const key = `${store.value.storeId}:${store.value.channel}`;
        if (seen.has(key)) return fail("cabang dan kanal yang sama muncul dua kali.");
        seen.add(key);
        stores.push(store.value);
      }
      op.stores = stores;
    }
    if (item.freeConfirmed !== undefined) {
      const list = item.freeConfirmed;
      if (!Array.isArray(list) || list.length > BULK_MAX_STORES_PER_ROW + 1 || !list.every(validFreeKey)) return fail("konfirmasi Rp0 tidak dikenali.");
      op.freeConfirmed = [...new Set(list as string[])];
    }
    if (item.checkConfirmed !== undefined) {
      if (typeof item.checkConfirmed !== "boolean") return fail("konfirmasi tidak dikenali.");
      op.checkConfirmed = item.checkConfirmed;
    }
    const n = countChanges(op);
    if (n === 0) return fail("tidak ada yang diubah.");
    changes += n;
    if (changes > BULK_MAX_CHANGES) {
      return bad(`Terlalu banyak perubahan. Maksimal ${BULK_MAX_CHANGES} perubahan sekali tinjau. Pecah jadi beberapa bagian.`);
    }
    if (source === "ai") {
      const extra = [...columnsOf(op)].find((column) => column !== "isAvailable" && column !== "categoryIds");
      if (extra) return fail(`saran AI hanya boleh mengubah ketersediaan dan kategori, bukan ${COLUMN_LABEL[extra].toLowerCase()}.`);
    }
    ops.push(op);
  }
  return good(ops);
}

export interface BulkActor {
  /** Permission codes of the actor's role. */
  permissions: ReadonlySet<string>;
  /** `accessibleStoreIds` of the actor: null means every store. */
  storeScope: ReadonlySet<string> | null;
}

/**
 * The one answer to "may this actor change this column?". The permission check below and the table's
 * `editable` flags (unit 3) both read it, so the screen never offers what the server would refuse.
 */
export function canEditColumn(column: BulkColumn, actor: BulkActor): boolean {
  if (!actor.permissions.has(COLUMN_PERMISSION[column])) return false;
  return actor.storeScope === null || !MERCHANT_COLUMNS.includes(column);
}

/**
 * Per-column permission check, run when a draft is made and again when it is applied (the applier may be someone
 * else). Merchant-wide columns need no store limit; store columns need the store to be inside the limit.
 */
export function checkBulkPermissions(ops: readonly BulkRowOp[], actor: BulkActor): Parsed<true> {
  const columns = new Set<BulkColumn>();
  for (const op of ops) for (const column of columnsOf(op)) columns.add(column);
  for (const column of columns) {
    if (!actor.permissions.has(COLUMN_PERMISSION[column])) return bad(`Akun Anda tidak punya izin mengubah ${COLUMN_LABEL[column].toLowerCase()}.`);
    if (!canEditColumn(column, actor)) {
      return bad(`Kolom ${COLUMN_LABEL[column].toLowerCase()} berlaku untuk semua cabang. Hanya akun tanpa batas cabang yang boleh mengubahnya.`);
    }
  }
  if (actor.storeScope !== null) {
    for (const op of ops) {
      for (const store of op.stores ?? []) {
        if (!actor.storeScope.has(store.storeId)) return bad("Akun Anda tidak punya akses ke salah satu cabang di perubahan ini.");
      }
    }
  }
  return good(true);
}
