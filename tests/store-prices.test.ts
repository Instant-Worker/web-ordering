import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { FREE_CONFIRM_MESSAGE } from "@/lib/menu/free-price";
import { MenuError, createDish, type Actor } from "@/server/menu/service";
import { getDishStorePrices, listStoreItemAvailability, saveDishStorePrices, setDishSoldOut } from "@/server/menu/store-prices";
import { queueAvailabilityNotices } from "@/server/counter/printing";

// Saving availability can queue a Counter print job; that module is marked server-only.
vi.mock("server-only", () => ({}));

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const all = { canChangePrice: true, canChangeAvailability: true, freeConfirmed: [] };

describe.skipIf(!testDatabaseUrl)("per-store dish prices against PostgreSQL", () => {
  let db: Kysely<DB>;
  let actor: Actor;
  let other: Actor;
  let tebet: string;
  let otherStore: string;
  let dishId: string;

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
    const stores = await db
      .insertInto("stores")
      .values([
        { merchant_id: a.id, code: "TBT", name: "Tebet" },
        { merchant_id: a.id, code: "OLD", name: "Tutup", is_active: false },
        { merchant_id: b.id, code: "X", name: "Toko B" },
      ])
      .returning("id")
      .execute();
    tebet = stores[0].id;
    otherStore = stores[2].id;
    await db
      .insertInto("store_channels")
      .values([
        { store_id: tebet, channel: "dine_in" },
        { store_id: tebet, channel: "takeaway" },
        { store_id: tebet, channel: "gofood", is_enabled: false },
        { store_id: stores[1].id, channel: "dine_in" },
        { store_id: otherStore, channel: "dine_in" },
      ])
      .execute();
    dishId = await createDish(
      db,
      actor,
      { name: "Kopi", description: null, kind: "item", basePrice: 20000, sku: null, plu: null, isActive: true },
      [],
    );
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("lists active stores with their enabled channels, defaulting to base price and available", async () => {
    expect(await getDishStorePrices(db, actor.merchantId, dishId, null)).toEqual([
      { storeId: tebet, storeName: "Tebet", channel: "dine_in", price: null, isAvailable: true },
      { storeId: tebet, storeName: "Tebet", channel: "takeaway", price: null, isAvailable: true },
    ]);
  });

  it("saves overrides and deletes a row that returns to the defaults", async () => {
    await saveDishStorePrices(
      db,
      actor,
      dishId,
      [
        { storeId: tebet, channel: "dine_in", price: 22000, isAvailable: true },
        { storeId: tebet, channel: "takeaway", price: null, isAvailable: false },
      ],
      all,
    );
    const saved = await getDishStorePrices(db, actor.merchantId, dishId, null);
    expect(saved.map((r) => [r.channel, r.price, r.isAvailable])).toEqual([
      ["dine_in", 22000, true],
      ["takeaway", null, false],
    ]);

    await saveDishStorePrices(db, actor, dishId, [{ storeId: tebet, channel: "dine_in", price: null, isAvailable: true }], all);
    const rows = await db.selectFrom("store_dish_prices").select("channel").where("dish_id", "=", dishId).execute();
    expect(rows.map((r) => r.channel)).toEqual(["takeaway"]);
  });

  it("checks price and availability permissions separately", async () => {
    const soldOut = [{ storeId: tebet, channel: "dine_in", price: null, isAvailable: false }];
    await expect(
      saveDishStorePrices(db, actor, dishId, soldOut, { canChangePrice: true, canChangeAvailability: false, freeConfirmed: [] }),
    ).rejects.toThrow(/ketersediaan/);
    await saveDishStorePrices(db, actor, dishId, soldOut, { canChangePrice: false, canChangeAvailability: true, freeConfirmed: [] });

    const repriced = [{ storeId: tebet, channel: "dine_in", price: 1, isAvailable: false }];
    await expect(
      saveDishStorePrices(db, actor, dishId, repriced, { canChangePrice: false, canChangeAvailability: true, freeConfirmed: [] }),
    ).rejects.toThrow(/harga/);
  });

  it("asks Gratis? before a store price becomes Rp0, like the item's own price (#433)", async () => {
    const make = (name: string, kind: "item" | "modifier", basePrice: number) =>
      createDish(db, actor, { name, description: null, kind, basePrice, sku: null, plu: null, isActive: true }, []);
    const water = await make("Air Mineral", "item", 5000);
    const free = [{ storeId: tebet, channel: "dine_in", price: 0, isAvailable: true }];
    const priceAt = async (dish: string) =>
      (await getDishStorePrices(db, actor.merchantId, dish, null)).find((r) => r.channel === "dine_in")!.price;

    // Without the tick the store keeps its price; with the store's tick Rp0 is saved.
    await expect(saveDishStorePrices(db, actor, water, free, all)).rejects.toThrow(FREE_CONFIRM_MESSAGE);
    expect(await priceAt(water)).toBeNull();
    // A tick for another store does not count.
    await expect(saveDishStorePrices(db, actor, water, free, { ...all, freeConfirmed: [`${otherStore}:dine_in`] })).rejects.toThrow(FREE_CONFIRM_MESSAGE);
    // Nor does the same store's tick for another channel: each row is confirmed on its own.
    await expect(saveDishStorePrices(db, actor, water, free, { ...all, freeConfirmed: [`${tebet}:takeaway`] })).rejects.toThrow(FREE_CONFIRM_MESSAGE);
    const both = [...free, { storeId: tebet, channel: "takeaway", price: 0, isAvailable: true }];
    await expect(saveDishStorePrices(db, actor, water, both, { ...all, freeConfirmed: [`${tebet}:dine_in`] })).rejects.toThrow(FREE_CONFIRM_MESSAGE);
    expect(await priceAt(water)).toBeNull();
    await saveDishStorePrices(db, actor, water, free, { ...all, freeConfirmed: [`${tebet}:dine_in`] });
    expect(await priceAt(water)).toBe(0);
    // Already Rp0 there: saving it again, or marking it sold out, asks nothing.
    await saveDishStorePrices(db, actor, water, [{ storeId: tebet, channel: "dine_in", price: 0, isAvailable: false }], all);
    await setDishSoldOut(db, actor, tebet, water, false, { canChangeAvailability: true });
    expect(await priceAt(water)).toBe(0);

    // An item whose base price is already Rp0 is not asked again, nor is a modifier.
    const sample = await make("Sampel", "item", 0);
    await saveDishStorePrices(db, actor, sample, free, all);
    expect(await priceAt(sample)).toBe(0);
    const extraShot = await make("Extra shot", "modifier", 8000);
    await saveDishStorePrices(db, actor, extraShot, free, all);
    expect(await priceAt(extraShot)).toBe(0);
  });

  it("refuses another merchant's store, a disabled channel, and another merchant's dish", async () => {
    const row = (storeId: string, channel: string) => [{ storeId, channel, price: 1000, isAvailable: true }];
    await expect(saveDishStorePrices(db, actor, dishId, row(otherStore, "dine_in"), all)).rejects.toThrow(MenuError);
    await expect(saveDishStorePrices(db, actor, dishId, row(tebet, "gofood"), all)).rejects.toThrow(MenuError);
    await expect(saveDishStorePrices(db, other, dishId, row(otherStore, "dine_in"), all)).rejects.toThrow(MenuError);
    expect(await getDishStorePrices(db, other.merchantId, dishId, null)).toEqual([
      { storeId: otherStore, storeName: "Toko B", channel: "dine_in", price: null, isAvailable: true },
    ]);
  });
  it("limits a staff member assigned to some stores to those stores", async () => {
    const [kemang] = await db
      .insertInto("stores")
      .values({ merchant_id: actor.merchantId, code: "KMG", name: "Kemang" })
      .returning("id")
      .execute();
    await db.insertInto("store_channels").values({ store_id: kemang.id, channel: "dine_in" }).execute();
    const user = await db
      .insertInto("users")
      .values({ email: "tebet@cafe-a.test", full_name: "Manajer Tebet" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const role = await db
      .insertInto("roles")
      .values({ merchant_id: actor.merchantId, name: "Manajer toko" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const membership = await db
      .insertInto("memberships")
      .values({ user_id: user.id, merchant_id: actor.merchantId, role_id: role.id, status: "active" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const manager: Actor = { merchantId: actor.merchantId, membershipId: membership.id };

    // No membership_stores rows yet: every store.
    const everyStore = await getDishStorePrices(db, actor.merchantId, dishId, membership.id);
    expect(new Set(everyStore.map((r) => r.storeName))).toEqual(new Set(["Kemang", "Tebet"]));

    await db
      .insertInto("membership_stores")
      .values({ membership_id: membership.id, merchant_id: actor.merchantId, store_id: tebet })
      .execute();
    const own = await getDishStorePrices(db, actor.merchantId, dishId, membership.id);
    expect(new Set(own.map((r) => r.storeName))).toEqual(new Set(["Tebet"]));

    const kemangRow = [{ storeId: kemang.id, channel: "dine_in", price: 1000, isAvailable: true }];
    await expect(saveDishStorePrices(db, manager, dishId, kemangRow, all)).rejects.toThrow(MenuError);
    await saveDishStorePrices(db, actor, dishId, kemangRow, all);
  });

  it("queues a notice at the kitchen printer when Studio really changes availability and the store asks for it (#122)", async () => {
    const [dapur] = await db
      .insertInto("printers")
      .values([
        { store_id: tebet, name: "Dapur", role: "kitchen", connection: "lan", address: "10.0.0.2" },
        { store_id: otherStore, name: "Struk B", role: "receipt", connection: "lan", address: "10.0.0.3" },
      ])
      .returning("id")
      .execute();
    const jobs = (storeId: string) =>
      db.selectFrom("print_jobs").select(["type", "printer_id", "document"]).where("store_id", "=", storeId).orderBy("created_at").execute();
    const both = (isAvailable: boolean) => [
      { storeId: tebet, channel: "dine_in", price: null, isAvailable },
      { storeId: tebet, channel: "takeaway", price: null, isAvailable },
    ];

    // Off by default: with a kitchen printer in place, a real change prints nothing.
    await saveDishStorePrices(db, actor, dishId, both(true), all);
    await saveDishStorePrices(db, actor, dishId, both(false), all);
    expect(await jobs(tebet)).toEqual([]);
    await db.updateTable("merchant_settings").set({ print_sold_out: true }).where("merchant_id", "=", actor.merchantId).execute();

    await saveDishStorePrices(db, actor, dishId, both(true), all);
    let queued = await jobs(tebet);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ type: "availability_notice", printer_id: dapur.id });
    expect(queued[0].document).toMatchObject({
      kind: "availability_notice",
      available: true,
      dishName: "Kopi",
      storeName: "Tebet",
      channels: null,
      changedBy: null,
      via: "studio",
    });

    // Saving what is already there prints nothing.
    await saveDishStorePrices(db, actor, dishId, both(true), all);
    expect(await jobs(tebet)).toHaveLength(1);

    // One channel sold out names that channel.
    await saveDishStorePrices(db, actor, dishId, [{ storeId: tebet, channel: "dine_in", price: null, isAvailable: false }], all);
    queued = await jobs(tebet);
    expect(queued).toHaveLength(2);
    expect(queued[1].document).toMatchObject({ available: false, channels: ["dine_in"], storeName: "Tebet" });

    // Nothing reaches the other merchant's printer, and this merchant cannot queue at a store it does not own.
    expect(await jobs(otherStore)).toEqual([]);
    const change = { dishName: "Kopi", changes: [{ channel: "dine_in", isAvailable: false }], storeChannels: ["dine_in"], membershipId: null, deviceId: null, via: "studio" as const, at: new Date() };
    await expect(queueAvailabilityNotices(db, { ...change, merchantId: other.merchantId, storeId: tebet })).rejects.toThrow();
    expect(await queueAvailabilityNotices(db, { ...change, merchantId: other.merchantId, storeId: otherStore })).toEqual([]);
    expect(await queueAvailabilityNotices(db, { ...change, changes: [], merchantId: actor.merchantId, storeId: tebet })).toEqual([]);

    // Turned off again: a real change prints nothing.
    await db.updateTable("merchant_settings").set({ print_sold_out: false }).where("merchant_id", "=", actor.merchantId).execute();
    await saveDishStorePrices(db, actor, dishId, both(true), all);
    expect(await jobs(tebet)).toHaveLength(2);
  });
  it("marks an item sold out on every enabled channel of one store from Stok, keeping its prices (#188)", async () => {
    const tea = await createDish(
      db,
      actor,
      { name: "Teh", description: null, kind: "item", basePrice: 15000, sku: null, plu: null, isActive: true },
      [],
    );
    await saveDishStorePrices(db, actor, tea, [{ storeId: tebet, channel: "dine_in", price: 16000, isAvailable: true }], all);
    const teaAt = async () => (await listStoreItemAvailability(db, actor, tebet)).find((row) => row.dishId === tea);
    expect(await teaAt()).toEqual({ dishId: tea, name: "Teh", soldOut: false, mixed: false });

    await setDishSoldOut(db, actor, tebet, tea, true, { canChangeAvailability: true });
    const atTebet = async (dish: string) => (await getDishStorePrices(db, actor.merchantId, dish, null)).filter((r) => r.storeId === tebet);
    expect((await atTebet(tea)).map((r) => [r.channel, r.price, r.isAvailable])).toEqual([
      ["dine_in", 16000, false],
      ["takeaway", null, false],
    ]);
    expect(await teaAt()).toMatchObject({ soldOut: true, mixed: false });
    // Kemang, another store of the same merchant, is left as it was.
    const elsewhere = (await getDishStorePrices(db, actor.merchantId, tea, null)).filter((r) => r.storeId !== tebet);
    expect(elsewhere.length).toBeGreaterThan(0);
    expect(elsewhere.every((r) => r.isAvailable)).toBe(true);

    await saveDishStorePrices(db, actor, tea, [{ storeId: tebet, channel: "takeaway", price: null, isAvailable: true }], all);
    expect(await teaAt()).toMatchObject({ soldOut: false, mixed: true });

    await setDishSoldOut(db, actor, tebet, tea, false, { canChangeAvailability: true });
    expect((await atTebet(tea)).map((r) => [r.channel, r.price, r.isAvailable])).toEqual([
      ["dine_in", 16000, true],
      ["takeaway", null, true],
    ]);
  });

  it("refuses Stok's sold-out switch without permission, for another merchant's store or item", async () => {
    const juice = await createDish(
      db,
      actor,
      { name: "Jus", description: null, kind: "item", basePrice: 18000, sku: null, plu: null, isActive: true },
      [],
    );
    await expect(setDishSoldOut(db, actor, tebet, juice, true, { canChangeAvailability: false })).rejects.toThrow(/ketersediaan/);
    expect((await getDishStorePrices(db, actor.merchantId, juice, null)).every((r) => r.isAvailable)).toBe(true);
    await expect(setDishSoldOut(db, actor, otherStore, dishId, true, { canChangeAvailability: true })).rejects.toThrow(MenuError);
    await expect(setDishSoldOut(db, other, tebet, dishId, true, { canChangeAvailability: true })).rejects.toThrow(MenuError);
    expect(await listStoreItemAvailability(db, other, tebet)).toEqual([]);
    expect((await listStoreItemAvailability(db, actor, otherStore)).length).toBe(0);
  });
});
