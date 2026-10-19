import path from "node:path";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { describeHistoryRow, dishChanges, dishSnapshot } from "@/lib/menu/history";
import { leaveLosesWork, overallSave } from "@/components/admin/AutoSave";
import { fillDraft } from "@/components/admin/AiDishHelpers";

vi.mock("server-only", () => ({}));

const { MenuError, addDishesToCategory, addGroupWithOptions, addOption, audit, createCategory, createDish, getDishDetail, removeOption, updateDish, updateGroup } = await import("@/server/menu/service");
const { copyGroupsToDish } = await import("@/server/menu/quick-add");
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

describe("nothing typed is lost (Codex review of #189)", () => {
  it("counts an edit still waiting for its save as unsaved work", () => {
    const saved = { kind: "saved" as const, at: 1, undoable: false };
    expect(leaveLosesWork(0, 0, [saved])).toBe(false);
    // Typed less than a moment ago: the save has not started, but leaving would lose it.
    expect(leaveLosesWork(0, 1, [saved])).toBe(true);
    expect(leaveLosesWork(1, 0, [saved])).toBe(true);
    expect(leaveLosesWork(0, 0, [{ kind: "invalid", message: "x" }])).toBe(true);
  });

  it("says an AI draft changed the description, so the form that saves itself saves it", () => {
    const events: string[] = [];
    const textarea = { value: "lama", dispatchEvent: (event: Event) => (events.push(`${event.type}:${event.bubbles}`), true), focus: () => events.push("focus") };
    fillDraft(textarea, "Draf baru");
    expect(textarea.value).toBe("Draf baru");
    expect(events).toEqual(["input:true", "focus"]);
  });

  it("names a cleared English field as a change, and leaves alone one the save did not send", () => {
    const base = { name: "Es Teh", description: null, kind: "item", basePrice: 8000, sku: null, plu: null, isActive: true, categoryIds: [] };
    const before = { ...base, name_en: "Iced Tea", description_en: "Sweet" };
    expect(describeHistoryRow({ id: "1", tableName: "dishes", oldValue: before, newValue: { ...base, nameEn: null, descriptionEn: null } })).toBe(
      "Nama English dihapus, Deskripsi English dihapus",
    );
    expect(describeHistoryRow({ id: "1", tableName: "dishes", oldValue: before, newValue: base })).toBe("Disimpan tanpa perubahan");
    expect(describeHistoryRow({ id: "1", tableName: "dishes", oldValue: before, newValue: { ...base, nameEn: "Tea" } })).toBe("Nama English diubah");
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
    // So staff who may not change prices are not offered it; a save that kept the price still is.
    expect(await undoableDishChange(db, actor.merchantId, dish, { canChangePrice: false })).toBeNull();
    await updateDish(db, actor, dish, item("Kopi Susu", 20000), [], may);
    expect(await undoableDishChange(db, actor.merchantId, dish, { canChangePrice: false })).toMatchObject({ summary: "Nama Kopi Hitam jadi Kopi Susu" });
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

  /** Resolves once some statement in this database is waiting on a row lock. */
  async function untilSomeoneWaits() {
    for (let i = 0; i < 200; i++) {
      const { rows } = await db.executeQuery<{ n: string }>(
        sql`select count(*)::text as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.compile(db),
      );
      if (Number(rows[0].n) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("nothing waited on a lock");
  }

  it("refuses an undo once the item was put in another category from the Categories screen", async () => {
    const food = await createCategory(db, actor, "Makanan H2");
    const promo = await createCategory(db, actor, "Promo H2");
    const dish = await createDish(db, actor, item("Nasi H2", 20000), [food]);
    await updateDish(db, actor, dish, item("Nasi H2", 9000), [food], may);
    const last = (await undoableDishChange(db, actor.merchantId, dish))!;
    await addDishesToCategory(db, actor, promo, [dish]);
    expect(await undoableDishChange(db, actor.merchantId, dish)).toBeNull();
    await expect(undoLastDishChange(db, actor, dish, last.id, may)).rejects.toThrow("sudah berubah lagi");
    expect([...(await getDishDetail(db, actor.merchantId, dish))!.categoryIds].sort()).toEqual([food, promo].sort());
  });

  it("refuses an undo when a save commits while the undo waits for the item", async () => {
    const dish = await createDish(db, actor, item("Kopi H3", 15000), []);
    await updateDish(db, actor, dish, item("Kopi H3", 18000), [], may);
    const last = (await undoableDishChange(db, actor.merchantId, dish))!;
    const other = new Client({ connectionString: testDatabaseUrl });
    await other.connect();
    try {
      // Another save holds the item: the undo passes its first check, then waits for the row.
      await other.query("BEGIN");
      await other.query("SELECT id FROM dishes WHERE id = $1 FOR UPDATE", [dish]);
      const undo = undoLastDishChange(db, actor, dish, last.id, may);
      const settled = undo.then(
        () => "saved",
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      await untilSomeoneWaits();
      await other.query("UPDATE dishes SET name = 'Kopi H3 Hitam' WHERE id = $1", [dish]);
      await other.query(
        `INSERT INTO settings_audit_log (merchant_id, table_name, record_id, old_value, new_value)
         VALUES ($1, 'dishes', $2, $3, $4)`,
        [
          actor.merchantId,
          dish,
          JSON.stringify({ name: "Kopi H3", kind: "item", base_price: 18000, is_active: true, categoryIds: [] }),
          JSON.stringify({ name: "Kopi H3 Hitam", kind: "item", basePrice: 18000, isActive: true, categoryIds: [] }),
        ],
      );
      await other.query("COMMIT");
      expect(await settled).toContain("sudah berubah lagi");
    } finally {
      await other.end();
    }
    expect((await getDishDetail(db, actor.merchantId, dish))!).toMatchObject({ name: "Kopi H3 Hitam", basePrice: 18000 });
  });

  it("keeps offering the undo after a stock toggle, and stops after a hide", async () => {
    const dish = await createDish(db, actor, item("Teh H5", 8000), []);
    await updateDish(db, actor, dish, item("Teh H5", 9000), [], may);
    const last = (await undoableDishChange(db, actor.merchantId, dish))!;
    await audit(db, actor, "dishes", dish, { trackStock: false }, { trackStock: true });
    expect(await undoableDishChange(db, actor.merchantId, dish)).toMatchObject({ id: last.id });
    await audit(db, actor, "dishes", dish, { is_active: true }, { is_active: false, source: "quick_add_undo" });
    expect(await undoableDishChange(db, actor.merchantId, dish)).toBeNull();
  });

  it("lists a removed choice, and a shared-group edit made from the other item", async () => {
    const nasi = await createDish(db, actor, item("Nasi H4", 25000), []);
    const topping = await addGroupWithOptions(db, actor, nasi, { name: "Topping H4", minSelect: 0, maxSelect: 2, options: [{ name: "Telur H4", priceDelta: 0 }] });
    const keju = await addOption(db, actor, topping, { newModifier: { name: "Keju H4", basePrice: 0 } }, { priceDelta: 3000, isDefault: false, maxQty: 1 });
    await removeOption(db, actor, keju);
    expect((await dishHistory(db, actor.merchantId, nasi)).map((entry) => entry.summary).slice(0, 2)).toEqual(["Keju H4 dikeluarkan dari grup", "Pilihan ditambah"]);

    const mie = await createDish(db, actor, item("Mie H4", 22000), []);
    await copyGroupsToDish(db, actor, mie, [topping], { canChangePrice: true });
    const copy = (await getDishDetail(db, actor.merchantId, mie))!.groups[0].id;
    await updateGroup(db, actor, copy, { name: "Tambahan H4", minSelect: 0, maxSelect: 2 });
    expect((await dishHistory(db, actor.merchantId, nasi))[0].summary).toBe("Grup Tambahan H4 diubah");
  });
});
