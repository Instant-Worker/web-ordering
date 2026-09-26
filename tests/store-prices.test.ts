import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { MenuError, createDish, type Actor } from "@/server/menu/service";
import { getDishStorePrices, saveDishStorePrices } from "@/server/menu/store-prices";

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const all = { canChangePrice: true, canChangeAvailability: true };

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
      saveDishStorePrices(db, actor, dishId, soldOut, { canChangePrice: true, canChangeAvailability: false }),
    ).rejects.toThrow(/ketersediaan/);
    await saveDishStorePrices(db, actor, dishId, soldOut, { canChangePrice: false, canChangeAvailability: true });

    const repriced = [{ storeId: tebet, channel: "dine_in", price: 1, isAvailable: false }];
    await expect(
      saveDishStorePrices(db, actor, dishId, repriced, { canChangePrice: false, canChangeAvailability: true }),
    ).rejects.toThrow(/harga/);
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
});
