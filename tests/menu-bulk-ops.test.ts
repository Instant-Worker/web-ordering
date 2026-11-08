import { describe, expect, it } from "vitest";
import { BULK_MAX_CHANGES, BULK_MAX_ROWS } from "@/server/menu/bulk/limits";
import { canEditColumn, checkBulkPermissions, parseBulkOps, type BulkRowOp } from "@/server/menu/bulk/ops";

const dishId = "11111111-1111-4111-8111-111111111111";
const storeA = "22222222-2222-4222-8222-222222222222";
const storeB = "33333333-3333-4333-8333-333333333333";
const categoryId = "44444444-4444-4444-8444-444444444444";
const op = (extra: Record<string, unknown> = {}, id = dishId) => ({ rowRef: "baris 2", dishId: id, ...extra });
const error = (raw: unknown, source: "table" | "ai" = "table") => {
  const parsed = parseBulkOps(raw, source);
  return parsed.ok ? null : parsed.error;
};

describe("parseBulkOps", () => {
  it("accepts a clean operation and keeps integer rupiah", () => {
    const parsed = parseBulkOps(
      [op({ dish: { name: "  Es  Teh ", basePrice: 8000, sku: "ET-01", nameEn: null }, stores: [{ storeId: storeA, channel: "dine_in", price: null, isAvailable: false }] })],
      "table",
    );
    expect(parsed).toEqual({
      ok: true,
      value: [{ rowRef: "baris 2", dishId, dish: { name: "Es Teh", basePrice: 8000, sku: "ET-01", nameEn: null }, stores: [{ storeId: storeA, channel: "dine_in", price: null, isAvailable: false }] }],
    });
  });

  it("refuses fractions, negatives, strings and prices above the limit", () => {
    expect(error([op({ dish: { basePrice: 8000.5 } })])).toContain("rupiah bulat");
    expect(error([op({ dish: { basePrice: -1 } })])).toContain("negatif");
    expect(error([op({ dish: { basePrice: "8000" } })])).toContain("rupiah bulat");
    expect(error([op({ dish: { basePrice: 100_000_001 } })])).toContain("terlalu besar");
    expect(error([op({ stores: [{ storeId: storeA, channel: "dine_in", price: 0.1 }] })])).toContain("rupiah bulat");
    expect(error([op({ dish: { basePrice: 0 } })])).toBeNull();
  });

  it("refuses ids that are not uuids and columns it does not know (no merchant_id smuggling)", () => {
    expect(error([op({ dish: { name: "x" } }, "bukan-uuid")])).toContain("item menu tidak dikenali");
    expect(error([op({ dish: { name: "x", merchantId: storeB } })])).toContain("merchantId tidak bisa diubah");
    expect(error([{ ...op({ dish: { name: "x" } }), merchantId: storeB }])).toContain("merchantId tidak dikenali");
    expect(error([op({ dish: { categoryIds: ["x"] } })])).toContain("Kategori");
    expect(error([op({ stores: [{ storeId: "x", channel: "dine_in", price: 1 }] })])).toContain("Cabang tidak dikenali");
  });

  it("refuses empty rows, duplicates, empty codes and bad codes", () => {
    expect(error([op({ dish: {} })])).toContain("tidak ada yang diubah");
    expect(error([op({ dish: { name: "a" } }), op({ dish: { name: "b" } })])).toContain("dua kali");
    expect(error([op({ dish: { sku: "  " } })])).toContain("null");
    expect(error([op({ dish: { sku: "a b" } })])).toContain("hanya boleh");
    expect(parseBulkOps([op({ dish: { plu: null } })], "table").ok).toBe(true);
    expect(error([])).toBe("Tidak ada perubahan.");
    expect(error("x")).toContain("Format");
  });

  it("refuses a long row mark instead of cutting it, and sees the same dish in upper and lower case", () => {
    expect(error([{ ...op({ dish: { name: "a" } }), rowRef: "x".repeat(81) }])).toContain("terlalu panjang");
    const upper = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
    expect(error([op({ dish: { name: "a" } }, upper), op({ dish: { name: "b" } }, upper.toLowerCase())])).toContain("dua kali");
  });

  it("refuses too many rows and too many changes instead of cutting them", () => {
    const rows = Array.from({ length: BULK_MAX_ROWS + 1 }, (_, i) => op({ dish: { isActive: true } }, `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`));
    expect(error(rows)).toContain("Maksimal 500 baris");
    const wide = Array.from({ length: BULK_MAX_CHANGES / 8 + 1 }, (_, i) =>
      op({ dish: { name: "a", nameEn: "b", basePrice: 1, isActive: true, categoryIds: [], sku: "a", plu: "b", position: { categoryId, index: 1 } } }, `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`),
    );
    expect(error(wide)).toContain("Terlalu banyak perubahan");
  });

  it("lets an AI suggestion change only availability and categories, never a price, name or order", () => {
    expect(parseBulkOps([op({ dish: { categoryIds: [categoryId] }, stores: [{ storeId: storeA, channel: "dine_in", isAvailable: false }] })], "ai").ok).toBe(true);
    expect(error([op({ dish: { basePrice: 1000 } })], "ai")).toContain("hanya boleh mengubah ketersediaan dan kategori");
    expect(error([op({ stores: [{ storeId: storeA, channel: "dine_in", price: 5000 }] })], "ai")).toContain("harga cabang");
    expect(error([op({ dish: { name: "Baru" } })], "ai")).toContain("nama");
    expect(error([op({ dish: { position: { categoryId, index: 1 } } })], "ai")).toContain("urutan");
    expect(error([op({ dish: { sku: "X1" } })], "ai")).toContain("kode kasir");
    expect(error([op({ dish: { isActive: false } })], "ai")).toContain("status aktif");
    expect(parseBulkOps([op({ dish: { name: "a" } })], "bogus" as never).ok).toBe(false);
  });
});

describe("checkBulkPermissions", () => {
  const price: BulkRowOp[] = [{ rowRef: "1", dishId, dish: { basePrice: 1000 } }];
  const stock: BulkRowOp[] = [{ rowRef: "1", dishId, stores: [{ storeId: storeA, channel: "dine_in", isAvailable: false }] }];
  const all = new Set(["menu.write", "menu.price", "menu.availability"]);

  it("checks each column against its own permission", () => {
    expect(checkBulkPermissions(price, { permissions: all, storeScope: null }).ok).toBe(true);
    expect(checkBulkPermissions(price, { permissions: new Set(["menu.write", "menu.availability"]), storeScope: null })).toEqual({
      ok: false,
      error: "Akun Anda tidak punya izin mengubah harga dasar.",
    });
    expect(checkBulkPermissions(stock, { permissions: new Set(["menu.price"]), storeScope: null }).ok).toBe(false);
    expect(checkBulkPermissions([{ rowRef: "1", dishId, dish: { sku: "A" } }], { permissions: new Set(["menu.price"]), storeScope: null }).ok).toBe(false);
  });

  it("keeps merchant-wide columns away from an actor limited to some stores, and keeps them inside their stores", () => {
    const limited = { permissions: all, storeScope: new Set([storeA]) };
    expect(checkBulkPermissions(price, limited).ok).toBe(false);
    expect(checkBulkPermissions([{ rowRef: "1", dishId, dish: { name: "x" } }], limited).ok).toBe(false);
    expect(checkBulkPermissions(stock, limited).ok).toBe(true);
    expect(checkBulkPermissions([{ rowRef: "1", dishId, stores: [{ storeId: storeB, channel: "dine_in", price: 9000 }] }], limited).ok).toBe(false);
  });

  it("shares one answer with the table's editable flags (canEditColumn)", () => {
    const stockOnly = { permissions: new Set(["menu.availability"]), storeScope: null };
    expect(canEditColumn("isAvailable", stockOnly)).toBe(true);
    expect(canEditColumn("basePrice", stockOnly)).toBe(false);
    const limited = { permissions: all, storeScope: new Set([storeA]) };
    expect(canEditColumn("storePrice", limited)).toBe(true);
    expect(canEditColumn("basePrice", limited)).toBe(false);
    expect(canEditColumn("name", limited)).toBe(false);
  });
});
