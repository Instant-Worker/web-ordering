import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { describeHistoryRow, dishChanges, dishSnapshot } from "@/lib/menu/history";
import { overallSave } from "@/components/admin/AutoSave";

vi.mock("server-only", () => ({}));

const { MenuError, addGroupWithOptions, createCategory, createDish, getDishDetail, updateDish, updateGroup } = await import("@/server/menu/service");
const { dishHistory, undoLastDishChange, undoableDishChange } = await import("@/server/menu/history");

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe("item history in words", () => {
  const saved = { name: "Es Teh", description: null, name_en: null, description_en: null, kind: "item", base_price: "8000", sku: null, plu: null, is_active: true, categoryIds: ["a"] };
  const input = { name: "Es Teh Manis", description: null, kind: "item", basePrice: 9000, sku: null, plu: null, isActive: false, categoryIds: ["a", "b"] };

  it("reads both audit spellings into one snapshot and names what changed", () => {
    const before = dishSnapshot(saved)!;
    const after = dishSnapshot(input)!;
    expect(before).toMatchObject({ name: "Es Teh", basePrice: 8000, isActive: true, categoryIds: ["a"] });
    expect(dishChanges(before, after)).toEqual(["Nama Es Teh jadi Es Teh Manis", "Harga Rp8.000 jadi Rp9.000", "Disembunyikan dari menu", "Kategori diubah"]);
    expect(describeHistoryRow({ id: "1", tableName: "dishes", oldValue: saved, newValue: { ...input, name: "Es Teh", basePrice: 8000, isActive: true, categoryIds: ["a"] } })).toBe(
      "Disimpan tanpa perubahan",
    );
  });

  it("says a create, a hide, a group and an option change plainly, and refuses a broken snapshot", () => {
    expect(describeHistoryRow({ id: "1", tableName: "dishes", oldValue: null, newValue: input })).toBe("Item dibuat");
    expect(describeHistoryRow({ id: "1", tableName: "dishes", oldValue: { is_active: true }, newValue: { is_active: false, source: "quick_add_undo" } })).toBe("Disembunyikan dari menu");
    expect(describeHistoryRow({ id: "1", tableName: "customization_groups", oldValue: null, newValue: { dishId: "d", name: "Saus" } })).toBe("Grup Saus ditambah");
    expect(describeHistoryRow({ id: "1", tableName: "customization_groups", oldValue: null, newValue: { dishId: "d", copiedFrom: "g" } })).toBe("Grup pilihan dipakai dari item lain");
    expect(describeHistoryRow({ id: "1", tableName: "customization_groups", oldValue: { name: "Saus" }, newValue: null })).toBe("Grup Saus dihapus");
    expect(describeHistoryRow({ id: "1", tableName: "customization_options", oldValue: { price_delta: 0 }, newValue: { priceDelta: 1000 } })).toBe("Pilihan diubah");
    expect(dishSnapshot({ ...saved, base_price: "8000.5" })).toBeNull();
    expect(dishSnapshot({ ...saved, kind: "combo" })).toBeNull();
  });
});

describe("the editor's save status", () => {
  it("shows a problem before a save in progress, and the newest save otherwise", () => {
    const retry = () => {};
    expect(overallSave([])).toBeNull();
    expect(overallSave([{ kind: "saved", at: 1, undoable: false }, { kind: "saved", at: 2, undoable: true }])).toEqual({ kind: "saved", at: 2, undoable: true });
    expect(overallSave([{ kind: "saved", at: 2, undoable: true }, { kind: "saving" }])).toEqual({ kind: "saving" });
    expect(overallSave([{ kind: "saving" }, { kind: "invalid", message: "Isi harga." }])).toEqual({ kind: "invalid", message: "Isi harga." });
    expect(overallSave([{ kind: "invalid", message: "x" }, { kind: "error", message: "Koneksi", retry }])?.kind).toBe("error");
  });
});

describe.skipIf(!testDatabaseUrl)("undo in the item editor against PostgreSQL", () => {
  let db: Kysely<DB>;
  let actor: { merchantId: string; membershipId: string | null };
  let other: { merchantId: string; membershipId: string | null };

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const [a, b] = await db
      .insertInto("merchants")
      .values([
        { name: "Cafe A", slug: "cafe-a" },
        { name: "Cafe B", slug: "cafe-b" },
      ])
      .returning("id")
      .execute();
    await db.insertInto("merchant_settings").values([{ merchant_id: a.id }, { merchant_id: b.id }]).execute();
    actor = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const item = (name: string, basePrice: number, isActive = true) => ({ name, description: null, kind: "item" as const, basePrice, sku: null, plu: null, isActive });
  const may = { canChangePrice: true };

  it("puts back the last save (price, name, visibility, categories), and undoing again brings it back", async () => {
    const drinks = await createCategory(db, actor, "Minuman");
    const promo = await createCategory(db, actor, "Promo");
    const dish = await createDish(db, actor, item("Es Teh", 8000), [drinks]);
    expect(await undoableDishChange(db, actor.merchantId, dish)).toBeNull();

    await updateDish(db, actor, dish, item("Es Teh Manis", 9000, false), [promo], may);
    const last = (await undoableDishChange(db, actor.merchantId, dish))!;
    expect(last.summary).toBe("Nama Es Teh jadi Es Teh Manis, Harga Rp8.000 jadi Rp9.000, Disembunyikan dari menu, Kategori diubah");

    await undoLastDishChange(db, actor, dish, last.id, may);
    expect(await getDishDetail(db, actor.merchantId, dish)).toMatchObject({ name: "Es Teh", basePrice: 8000, isActive: true, categoryIds: [drinks] });

    const redo = (await undoableDishChange(db, actor.merchantId, dish))!;
    await undoLastDishChange(db, actor, dish, redo.id, may);
    expect(await getDishDetail(db, actor.merchantId, dish)).toMatchObject({ name: "Es Teh Manis", basePrice: 9000, isActive: false, categoryIds: [promo] });
  });

  it("refuses an undo when the item changed after the save it would undo, and a price undo without price permission", async () => {
    const dish = await createDish(db, actor, item("Kopi", 15000), []);
    await updateDish(db, actor, dish, item("Kopi", 18000), [], may);
    const stale = (await undoableDishChange(db, actor.merchantId, dish))!;
    await updateDish(db, actor, dish, item("Kopi Hitam", 18000), [], may);
    await expect(undoLastDishChange(db, actor, dish, stale.id, may)).rejects.toThrow(MenuError);
    expect((await getDishDetail(db, actor.merchantId, dish))!.name).toBe("Kopi Hitam");

    await updateDish(db, actor, dish, item("Kopi Hitam", 20000), [], may);
    const priced = (await undoableDishChange(db, actor.merchantId, dish))!;
    await expect(undoLastDishChange(db, actor, dish, priced.id, { canChangePrice: false })).rejects.toThrow("izin mengubah harga");
  });

  it("keeps history and undo to the item's own merchant", async () => {
    const dish = await createDish(db, actor, item("Roti", 12000), []);
    await updateDish(db, actor, dish, item("Roti Bakar", 12000), [], may);
    const last = (await undoableDishChange(db, actor.merchantId, dish))!;
    expect(await undoableDishChange(db, other.merchantId, dish)).toBeNull();
    expect(await dishHistory(db, other.merchantId, dish)).toEqual([]);
    await expect(undoLastDishChange(db, other, dish, last.id, may)).rejects.toThrow(MenuError);
    expect((await getDishDetail(db, actor.merchantId, dish))!.name).toBe("Roti Bakar");
  });

  it("lists the item's own changes and its choice groups, newest first", async () => {
    const dish = await createDish(db, actor, item("Nasi Goreng", 25000), []);
    const group = await addGroupWithOptions(db, actor, dish, { name: "Pedas", minSelect: 1, maxSelect: 1, options: [{ name: "Sedang", priceDelta: 0 }] });
    await updateGroup(db, actor, group, { name: "Level pedas", minSelect: 1, maxSelect: 1 });
    await updateDish(db, actor, dish, item("Nasi Goreng", 27000), [], may);
    const other = await createDish(db, actor, item("Mie Goreng", 22000), []);
    await updateDish(db, actor, other, item("Mie Goreng", 23000), [], may);

    expect((await dishHistory(db, actor.merchantId, dish)).map((entry) => entry.summary)).toEqual([
      "Harga Rp25.000 jadi Rp27.000",
      "Grup Level pedas diubah",
      "Grup Pedas ditambah",
      "Item dibuat",
    ]);
  });
});
