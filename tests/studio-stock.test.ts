import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { MenuError, addGroupWithOptions, createDish, getDishDetail, type Actor } from "@/server/menu/service";
import {
  dishStockByStore,
  listStockMovements,
  listStoreStock,
  recordStockChange,
  saveStockSettings,
  setDishTracksStock,
  stockState,
} from "@/server/menu/stock";

vi.mock("server-only", () => ({}));

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const item = (name: string, basePrice: number) => ({ name, description: null, kind: "item" as const, basePrice, sku: null, plu: null, isActive: true });

describe("stock states", () => {
  it("reads as out at zero only when the dish sells out by itself", () => {
    expect(stockState(0, null, true)).toBe("out");
    expect(stockState(0, null, false)).toBe("low");
    expect(stockState(4, 5, true)).toBe("low");
    expect(stockState(6, 5, true)).toBe("ok");
    expect(stockState(1, null, true)).toBe("ok");
  });
});

describe.skipIf(!testDatabaseUrl)("Studio stock and one-step customization groups against PostgreSQL", () => {
  let db: Kysely<DB>;
  let owner: Actor;
  let other: Actor;
  let tebet: string;
  let kemang: string;
  let foreignStore: string;
  let canele: string;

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
    owner = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
    const stores = await db
      .insertInto("stores")
      .values([
        { merchant_id: a.id, code: "TBT", name: "Tebet" },
        { merchant_id: a.id, code: "KMG", name: "Kemang" },
        { merchant_id: b.id, code: "X", name: "Toko B" },
      ])
      .returning("id")
      .execute();
    [tebet, kemang, foreignStore] = stores.map((s) => s.id);
    canele = await createDish(db, owner, item("Canelé", 18_000), []);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("refuses stock changes until counting is turned on", async () => {
    await expect(recordStockChange(db, owner, { storeId: tebet, dishId: canele, action: "in", qty: 5 })).rejects.toThrow(MenuError);
    await setDishTracksStock(db, owner, canele, true);
    expect((await getDishDetail(db, owner.merchantId, canele))?.trackStock).toBe(true);
    // Counting starts at zero, so the dish reads as sold out until goods come in.
    expect(await listStoreStock(db, owner, tebet)).toEqual([
      { dishId: canele, name: "Canelé", qtyOnHand: 0, lowStockAt: null, autoSoldOut: true, state: "out" },
    ]);
  });

  it("records goods in, goods out with a reason, and a shelf count as the difference", async () => {
    expect(await recordStockChange(db, owner, { storeId: tebet, dishId: canele, action: "in", qty: 12, note: "Kiriman pagi" })).toBe(12);
    expect(await recordStockChange(db, owner, { storeId: tebet, dishId: canele, action: "out", qty: 1, outReason: "waste" })).toBe(11);
    expect(await recordStockChange(db, owner, { storeId: tebet, dishId: canele, action: "out", qty: 2, outReason: "own_use", note: "Dicicip" })).toBe(9);
    expect(await recordStockChange(db, owner, { storeId: tebet, dishId: canele, action: "count", qty: 10 })).toBe(10);
    // A count that matches records nothing.
    expect(await recordStockChange(db, owner, { storeId: tebet, dishId: canele, action: "count", qty: 10 })).toBe(10);

    const history = await listStockMovements(db, owner, tebet);
    expect(history.map((m) => [m.type, m.qty, m.reason])).toEqual([
      ["opname", 1, "Hitung ulang"],
      ["stock_out", -2, "Dipakai sendiri atau dicicip: Dicicip"],
      ["waste", -1, "Rusak atau basi"],
      ["stock_in", 12, "Kiriman pagi"],
    ]);
    const [row] = await listStoreStock(db, owner, tebet);
    expect(row).toMatchObject({ qtyOnHand: 10, state: "ok" });
    // Other stores keep their own count.
    expect(await dishStockByStore(db, owner, canele)).toEqual([
      { storeId: kemang, storeName: "Kemang", qtyOnHand: 0, state: "out" },
      { storeId: tebet, storeName: "Tebet", qtyOnHand: 10, state: "ok" },
    ]);
  });

  it("refuses what cannot be true on the shelf", async () => {
    const change = { storeId: tebet, dishId: canele };
    await expect(recordStockChange(db, owner, { ...change, action: "out", qty: 11, outReason: "waste" })).rejects.toThrow("Stok tinggal 10");
    await expect(recordStockChange(db, owner, { ...change, action: "out", qty: 1, outReason: "other" })).rejects.toThrow("alasan");
    await expect(recordStockChange(db, owner, { ...change, action: "in", qty: 0 })).rejects.toThrow(MenuError);
    await expect(recordStockChange(db, owner, { ...change, action: "count", qty: -1 })).rejects.toThrow(MenuError);
  });

  it("marks low stock from the store's own threshold", async () => {
    await saveStockSettings(db, owner, { storeId: tebet, dishId: canele, lowStockAt: 10, autoSoldOut: true });
    const [row] = await listStoreStock(db, owner, tebet);
    expect(row).toMatchObject({ lowStockAt: 10, state: "low" });
  });

  it("keeps each merchant to its own stores and dishes", async () => {
    await expect(listStoreStock(db, other, tebet)).rejects.toThrow("Toko tidak ditemukan");
    await expect(recordStockChange(db, owner, { storeId: foreignStore, dishId: canele, action: "in", qty: 1 })).rejects.toThrow("Toko tidak ditemukan");
    await expect(recordStockChange(db, other, { storeId: foreignStore, dishId: canele, action: "in", qty: 1 })).rejects.toThrow("Item menu tidak ditemukan");
    await expect(setDishTracksStock(db, other, canele, false)).rejects.toThrow(MenuError);
  });

  it("limits a staff member assigned to one store to that store", async () => {
    const user = await db.insertInto("users").values({ email: "tebet@cafe-a.test", full_name: "Manajer Tebet" }).returning("id").executeTakeFirstOrThrow();
    const role = await db.insertInto("roles").values({ merchant_id: owner.merchantId, name: "Manajer toko" }).returning("id").executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: owner.merchantId, role_id: role.id, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db.insertInto("membership_stores").values({ membership_id: membership.id, merchant_id: owner.merchantId, store_id: tebet }).execute();
    const manager: Actor = { merchantId: owner.merchantId, membershipId: membership.id };

    await expect(recordStockChange(db, manager, { storeId: kemang, dishId: canele, action: "in", qty: 3 })).rejects.toThrow("Toko tidak ditemukan");
    expect(await recordStockChange(db, manager, { storeId: tebet, dishId: canele, action: "in", qty: 3 })).toBe(13);
    expect((await dishStockByStore(db, manager, canele)).map((r) => r.storeName)).toEqual(["Tebet"]);
    const [latest] = await listStockMovements(db, manager, tebet, { limit: 1 });
    expect(latest.byName).toBe("Manajer Tebet");
  });

  it("stops counting without losing the history", async () => {
    await setDishTracksStock(db, owner, canele, false);
    expect(await listStoreStock(db, owner, tebet)).toEqual([]);
    expect((await listStockMovements(db, owner, tebet)).length).toBeGreaterThan(0);
  });

  it("adds a group with its options and extra prices in one step", async () => {
    const coffee = await createDish(db, owner, item("Es Kopi Susu", 22_000), []);
    await addGroupWithOptions(
      db,
      owner,
      coffee,
      { name: "Topping", minSelect: 0, maxSelect: 2, options: [{ name: "Extra shot", priceDelta: 6_000 }, { name: "Oat milk", priceDelta: 8_000 }] },
      "studio",
    );
    const [group] = (await getDishDetail(db, owner.merchantId, coffee))!.groups;
    expect(group).toMatchObject({ name: "Topping", minSelect: 0, maxSelect: 2 });
    expect(group.options.map((o) => [o.childName, o.priceDelta, o.childKind])).toEqual([
      ["Extra shot", 6_000, "modifier"],
      ["Oat milk", 8_000, "modifier"],
    ]);
    // A required group needs enough options to be filled, or guests could never order the dish.
    const groupsBefore = (await getDishDetail(db, owner.merchantId, coffee))!.groups.length;
    await expect(
      addGroupWithOptions(db, owner, coffee, { name: "Level gula", minSelect: 1, maxSelect: 1, options: [] }, "studio"),
    ).rejects.toThrow("Grup wajib perlu minimal 1 pilihan");
    await expect(
      addGroupWithOptions(db, owner, coffee, { name: "Saus", minSelect: 2, maxSelect: 2, options: [{ name: "Sambal", priceDelta: 0 }] }, "studio"),
    ).rejects.toThrow("baru punya 1 pilihan");
    expect((await getDishDetail(db, owner.merchantId, coffee))!.groups).toHaveLength(groupsBefore);
    // An optional group may start empty.
    await addGroupWithOptions(db, owner, coffee, { name: "Catatan es", minSelect: 0, maxSelect: 1, options: [] }, "studio");

    const audit = await db.selectFrom("settings_audit_log").select("new_value").where("table_name", "=", "customization_groups").executeTakeFirstOrThrow();
    expect(audit.new_value).toMatchObject({ source: "studio" });
  });
});
