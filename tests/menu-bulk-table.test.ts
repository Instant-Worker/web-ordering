import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { createCategory, createDish } = await import("@/server/menu/service");
const { listMenuTable, tableToText } = await import("@/server/menu/bulk/table");
const { parsePaste } = await import("@/server/menu/bulk/paste");
const { previewBulk } = await import("@/server/menu/bulk/service");
const { buildCopyToStoreOps, buildMoveCategoryOps, buildPriceRuleOps, buildSoldOutOps } = await import("@/server/menu/bulk/price-rule");
type Actor = import("@/server/menu/service").Actor;

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const ALL = { permissions: new Set(["menu.read", "menu.write", "menu.price", "menu.availability"]) };

describe.skipIf(!testDatabaseUrl)("the menu table, pasted rows and the bulk bar against PostgreSQL", () => {
  let db: Kysely<DB>;
  let actor: Actor;
  let other: Actor;
  let limited: Actor;
  let tebet: string;
  let kemang: string;
  let drinks: string;
  let food: string;
  let teh: string;
  let kopi: string;
  let nasi: string;

  const item = (name: string, basePrice: number, extra: Record<string, unknown> = {}) => ({ name, description: null, kind: "item" as const, basePrice, sku: null, plu: null, isActive: true, ...extra });

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl, max: 4 }) }) });
    const [a, b] = await db.insertInto("merchants").values([{ name: "Cafe A", slug: "cafe-a" }, { name: "Cafe B", slug: "cafe-b" }]).returning("id").execute();
    await db.insertInto("merchant_settings").values([{ merchant_id: a.id }, { merchant_id: b.id }]).execute();
    actor = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
    const stores = await db
      .insertInto("stores")
      .values([{ merchant_id: a.id, code: "TBT", name: "Tebet" }, { merchant_id: a.id, code: "KMG", name: "Kemang" }, { merchant_id: b.id, code: "ZZ", name: "Toko B" }])
      .returning("id")
      .execute();
    [tebet, kemang] = [stores[0].id, stores[1].id];
    await db
      .insertInto("store_channels")
      .values([{ store_id: tebet, channel: "dine_in" }, { store_id: tebet, channel: "takeaway" }, { store_id: kemang, channel: "dine_in" }, { store_id: stores[2].id, channel: "dine_in" }])
      .execute();
    drinks = await createCategory(db, actor, "Minuman");
    food = await createCategory(db, actor, "Makanan");
    teh = await createDish(db, actor, item("Es Teh", 8000, { sku: "ET" }), [drinks]);
    kopi = await createDish(db, actor, item("Kopi", 15000), [drinks]);
    nasi = await createDish(db, actor, item("Nasi Goreng", 25000), [food]);
    await createDish(db, actor, item("Nasi Goreng", 26000), [food]);
    await createDish(db, other, item("Punya B", 1000), []);
    await db.insertInto("store_dish_prices").values({ store_id: tebet, dish_id: kopi, channel: "dine_in", price: 16000, is_available: true }).execute();
    const user = await db.insertInto("users").values({ email: "tebet@cafe-a.test", full_name: "Manajer Tebet" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: a.id, name: "Manajer toko" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db.insertInto("memberships").values({ user_id: user.id, merchant_id: a.id, role_id: role.id, status: "active" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ merchant_id: a.id, membership_id: membership.id, store_id: tebet }).execute();
    limited = { merchantId: a.id, membershipId: membership.id };
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("lists this merchant's items with places and store rows, and nothing of another merchant", async () => {
    const table = await listMenuTable(db, actor, ALL);
    expect(table.rows.map((r) => r.name)).toEqual(["Es Teh", "Kopi", "Nasi Goreng", "Nasi Goreng"]);
    const kopiRow = table.rows.find((r) => r.id === kopi)!;
    expect(kopiRow).toMatchObject({ basePrice: 15000, positions: { [drinks]: 2 }, categoryIds: [drinks] });
    expect(kopiRow.stores).toEqual([
      { storeId: kemang, channel: "dine_in", price: null, isAvailable: true },
      { storeId: tebet, channel: "dine_in", price: 16000, isAvailable: true },
      { storeId: tebet, channel: "takeaway", price: null, isAvailable: true },
    ]);
    expect(table.stores.map((s) => s.name)).toEqual(["Kemang", "Tebet"]);
    expect(table.editable).toMatchObject({ basePrice: true, name: true, isAvailable: true });
    expect(await listMenuTable(db, other, ALL).then((t) => t.rows.map((r) => r.name))).toEqual(["Punya B"]);
  });

  it("shows a member limited to some stores only those stores, and marks merchant-wide columns read only", async () => {
    const table = await listMenuTable(db, limited, ALL);
    expect(table.stores.map((s) => s.name)).toEqual(["Tebet"]);
    expect(table.rows[0].stores.every((s) => s.storeId === tebet)).toBe(true);
    expect(table.editable).toMatchObject({ basePrice: false, name: false, categoryIds: false, storePrice: true, isAvailable: true });
    const stockOnly = await listMenuTable(db, actor, { permissions: new Set(["menu.read", "menu.availability"]) });
    expect(stockOnly.editable).toMatchObject({ isAvailable: true, basePrice: false, name: false, storePrice: false });
  });

  it("copies the table out as text a spreadsheet will not run, and reads it back", async () => {
    const hostile = await createDish(db, actor, item("=HYPERLINK(\"x\")", 1000), []);
    const text = tableToText(await listMenuTable(db, actor, ALL));
    expect(text).toContain("\t'=HYPERLINK");
    expect(text.split("\n")[0]).toContain("Harga Tebet dine_in");
    const back = await parsePaste(db, actor, ALL, { text });
    expect(back.rows.filter((r) => r.status === "error")).toEqual([]);
    const preview = await previewBulk(db, actor, ALL, { source: "paste", ops: back.ops });
    // Copy out and paste back changes nothing.
    expect(preview.rows.filter((r) => r.status === "ready")).toEqual([]);
    await db.deleteFrom("dishes").where("id", "=", hostile).execute();
  });

  it("reads a pasted sheet: tabs, quotes, 'Rp 25.000,-', '25', blank cells and a title it does not know", async () => {
    const text = ["id\tHarga dasar\tTersedia Tebet dine_in\tCatatan", `${teh}\tRp 9.000,-\ttidak\tabaikan`, `${kopi}\t25\t\t`, `${nasi}\t\t\t`].join("\n");
    const pasted = await parsePaste(db, actor, ALL, { text });
    expect(pasted.warnings).toEqual(['Kolom "Catatan" tidak dikenali dan dilewati.']);
    expect(pasted.ops).toEqual([
      { rowRef: "baris 2", dishId: teh, dish: { basePrice: 9000 }, stores: [{ storeId: tebet, channel: "dine_in", isAvailable: false }] },
      { rowRef: "baris 3", dishId: kopi, dish: { basePrice: 25 } },
    ]);
    expect(pasted.rows[2]).toMatchObject({ rowRef: "baris 4", status: "skipped", issues: [{ code: "unchanged" }] });
    const preview = await previewBulk(db, actor, ALL, { source: "paste", ops: pasted.ops });
    expect(preview.rows.map((r) => r.status)).toEqual(["ready", "check"]);
    expect(preview.rows[1].issues[0].code).toBe("price_uncertain");
  });

  it("matches by name without case, flags a name that two items share, an unknown item, a twice-pasted item and an unknown category", async () => {
    const text = ["Nama\tHarga\tKategori", "es teh\t9000\t", "Nasi Goreng\t30000\t", "Tidak Ada\t1000\t", "Kopi\t16000\tMinuman", "Kopi\t17000\t", "Kopi\t17000\tPesta"].join("\n");
    const { rows, ops } = await parsePaste(db, actor, ALL, { text });
    expect(rows.map((r) => [r.sheetRow, r.status, r.issues[0]?.code])).toEqual([
      [2, "ready", undefined],
      [3, "error", "ambiguous_name"],
      [4, "skipped", "not_found"],
      [5, "ready", undefined],
      [6, "error", "duplicate_row"],
      [7, "error", "duplicate_row"],
    ]);
    expect(ops.map((o) => o.rowRef)).toEqual(["baris 2", "baris 5"]);
    const unknown = await parsePaste(db, actor, ALL, { text: `id\tKategori\n${teh}\tPesta` });
    expect(unknown.rows[0]).toMatchObject({ status: "error", issues: [{ code: "unknown_category" }] });
    expect(unknown.ops).toEqual([]);
  });

  it("never reads another merchant's id as an item, and keeps a formula in a cell as plain text", async () => {
    const theirs = (await listMenuTable(db, other, ALL)).rows[0].id;
    const { rows } = await parsePaste(db, actor, ALL, { text: `id\tHarga\n${theirs}\t5000` });
    expect(rows[0]).toMatchObject({ status: "skipped", dishId: null, issues: [{ code: "not_found" }] });
    const named = await parsePaste(db, actor, ALL, { text: `id\tNama\n${teh}\t=1+1` });
    expect(named.ops[0].dish).toEqual({ name: "=1+1" });
  });

  it("lists bad cells with the sheet row and leaves the good rows alone", async () => {
    const text = ["Nama\tHarga\tAktif\tSKU", "Es Teh\t9.5\tmungkin\tab c", "Kopi\t9000\tya\tKP-1"].join("\n");
    const { rows, ops } = await parsePaste(db, actor, ALL, { text });
    expect(rows[0].status).toBe("error");
    expect(rows[0].issues.map((i) => [i.column, i.code])).toEqual([["basePrice", "bad_value"], ["isActive", "bad_value"], ["sku", "bad_value"]]);
    expect(rows[1].status).toBe("ready");
    expect(ops).toHaveLength(1);
  });

  it("refuses a paste that is too long or has no way to find the item, instead of cutting it", async () => {
    const many = ["Nama\tHarga", ...Array.from({ length: 501 }, (_, n) => `Item ${n}\t1000`)].join("\n");
    await expect(parsePaste(db, actor, ALL, { text: many })).rejects.toThrow("Maksimal 500 baris");
    await expect(parsePaste(db, actor, ALL, { text: "x".repeat(257 * 1024) })).rejects.toThrow("256 KB");
    await expect(parsePaste(db, actor, ALL, { text: "Harga\n1000\n2000" })).rejects.toThrow('kolom "id" atau "nama"');
    await expect(parsePaste(db, actor, ALL, { text: "Nama" })).rejects.toThrow("judul kolom");
  });

  it("builds a price rule for the base price and for a store, skipping what follows the base price", async () => {
    const dishIds = [teh, kopi];
    const base = await buildPriceRuleOps(db, actor, ALL, { dishIds, rule: { mode: "percent_up", value: 1000, round: { to: 500, direction: "nearest" }, target: { kind: "base" } } });
    expect(base.ops.map((o) => o.dish?.basePrice)).toEqual([9000, 16500]);
    const store = await buildPriceRuleOps(db, actor, ALL, { dishIds, rule: { mode: "percent_down", value: 500, target: { kind: "store", storeId: tebet, channel: "dine_in" } } });
    expect(store.ops).toEqual([{ rowRef: "Kopi", dishId: kopi, stores: [{ storeId: tebet, channel: "dine_in", price: 15200 }] }]);
    expect(store.skipped).toMatchObject([{ rowRef: "Es Teh", code: "price_unchanged" }]);
    const same = await buildPriceRuleOps(db, actor, ALL, { dishIds: [teh], rule: { mode: "set", value: 8000, target: { kind: "base" } } });
    expect(same).toMatchObject({ ops: [], skipped: [{ code: "price_unchanged" }] });
    await expect(buildPriceRuleOps(db, actor, ALL, { dishIds: [], rule: { mode: "set", value: 1, target: { kind: "base" } } })).rejects.toThrow("Pilih item");
    const preview = await previewBulk(db, actor, ALL, { source: "table", ops: base.ops });
    expect(preview.summary).toMatchObject({ ready: 2, changes: 2 });
  });

  it("builds sold out, move to a category and copy to a store", async () => {
    const out = await buildSoldOutOps(db, actor, ALL, { dishIds: [teh, kopi], storeId: tebet, soldOut: true });
    expect(out.ops.map((o) => o.stores?.map((s) => s.channel))).toEqual([["dine_in", "takeaway"], ["dine_in", "takeaway"]]);
    const again = await buildSoldOutOps(db, actor, ALL, { dishIds: [teh], storeId: tebet, soldOut: false });
    expect(again).toMatchObject({ ops: [], skipped: [{ code: "unchanged" }] });
    const move = await buildMoveCategoryOps(db, actor, ALL, { dishIds: [teh, nasi], categoryId: food });
    expect(move.ops.map((o) => o.dishId)).toEqual([teh]);
    expect(move.skipped).toMatchObject([{ code: "unchanged" }]);
    await expect(buildMoveCategoryOps(db, actor, ALL, { dishIds: [teh], categoryId: "00000000-0000-4000-8000-000000000000" })).rejects.toThrow("Kategori tidak ditemukan");
    const copy = await buildCopyToStoreOps(db, actor, ALL, { dishIds: [kopi], fromStoreId: tebet, toStoreId: kemang, fields: ["price"] });
    expect(copy.ops).toEqual([{ rowRef: "Kopi", dishId: kopi, stores: [{ storeId: kemang, channel: "dine_in", price: 16000 }] }]);
    expect(copy.skipped).toMatchObject([{ code: "unknown_store", message: expect.stringContaining("takeaway") }]);
    await expect(buildCopyToStoreOps(db, actor, ALL, { dishIds: [kopi], fromStoreId: tebet, toStoreId: tebet, fields: ["price"] })).rejects.toThrow("dua cabang");
    await expect(buildCopyToStoreOps(db, limited, ALL, { dishIds: [kopi], fromStoreId: tebet, toStoreId: kemang, fields: ["price"] })).rejects.toThrow("Cabang tidak ditemukan");
  });
});
