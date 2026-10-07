import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import seedFile from "../db/seeds/nostro-esb.json";
import { verifyPassword } from "@/server/auth/password";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";

vi.mock("server-only", () => ({}));

const { checkEsbMenuSeed, copyEsbPhotos, dumpDatabase, readDump, resetAndSeedEsbMenu, verifyDump } = await import("@/server/seed/esb-menu");
type Seed = import("@/server/seed/esb-menu").EsbMenuSeed;
const seed = seedFile as Seed;

describe("ESB menu seed file", () => {
  it("is consistent: unique stores and dishes, whole-rupiah prices, categories that point at dishes", () => {
    expect(() => checkEsbMenuSeed(seed)).not.toThrow();
    expect(seed.stores.map((store) => store.code)).toEqual(["TBT", "BTR", "RSPI"]);
    expect(seed.dishes).toHaveLength(165);
    // Every dish is on some category, once per category.
    const listed = new Set(seed.categories.flatMap((category) => category.dishes));
    expect(listed.size).toBe(seed.dishes.length);
    // ESB showed 28 store/dish pairs sold out, 26 of them at the base price.
    const soldOut = seed.dishes.flatMap((dish) => Object.values(dish.prices).filter((p) => p.soldOut).map((p) => p.price === dish.basePrice));
    expect([soldOut.length, soldOut.filter(Boolean).length]).toEqual([28, 26]);
  });

  it("refuses a seed that would sell something for a fraction of a rupiah or for an unknown store", () => {
    const dish = seed.dishes[0];
    expect(() => checkEsbMenuSeed({ ...seed, dishes: [{ ...dish, basePrice: 1.5 }, ...seed.dishes.slice(1)] })).toThrow(/whole rupiah/);
    expect(() => checkEsbMenuSeed({ ...seed, dishes: [{ ...dish, prices: { XX: { price: 1 } } }, ...seed.dishes.slice(1)] })).toThrow(/unknown store/);
    expect(() => checkEsbMenuSeed({ ...seed, categories: [{ name: "X", dishes: ["999999"] }] })).toThrow(/unknown dish/);
  });
});

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("ESB menu reset against PostgreSQL", () => {
  let db: Kysely<DB>;
  let seeded: Awaited<ReturnType<typeof resetAndSeedEsbMenu>>;
  let referenceBefore: Record<string, number>;

  type ReferenceTable = "permissions" | "channels" | "payment_methods" | "integration_providers";
  const count = async (table: ReferenceTable) =>
    Number((await db.selectFrom(table).select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n);

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    // Data the reset must remove: another merchant with a store, a dish and a user.
    const old = await db.insertInto("merchants").values({ name: "Lama", slug: "lama" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("stores").values({ merchant_id: old.id, code: "X", name: "Lama" }).execute();
    await db.insertInto("dishes").values({ merchant_id: old.id, name: "Kopi lama", base_price: 1000 }).execute();
    await db.insertInto("users").values({ email: "lama@contoh.id", full_name: "Lama" }).execute();
    referenceBefore = Object.fromEntries(
      await Promise.all((["permissions", "channels", "payment_methods", "integration_providers"] as const).map(async (t) => [t, await count(t)])),
    );

    // The same order as the job: a backup first, then a reset that may empty only what the backup holds.
    const { counts } = await dumpDatabase(db);
    seeded = await resetAndSeedEsbMenu(db, seed, "serv4n42026-test", Object.keys(counts));
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("removes every earlier merchant, user and dish and keeps the migrations' reference rows", async () => {
    expect(await db.selectFrom("merchants").select("slug").execute()).toEqual([{ slug: "nostro-cafe" }]);
    expect(await db.selectFrom("dishes").select("id").where("name", "=", "Kopi lama").execute()).toEqual([]);
    for (const [table, n] of Object.entries(referenceBefore)) expect(await count(table as ReferenceTable)).toBe(n);
  });

  it("deletes nothing when a table to empty is not in the backup", async () => {
    await expect(resetAndSeedEsbMenu(db, seed, "serv4n42026-test", ["merchants"])).rejects.toThrow(/Not in the backup: .*nothing was deleted/);
    expect(await db.selectFrom("merchants").select("id").execute()).toEqual([{ id: seeded.merchantId }]);
    expect(await db.selectFrom("users").select("id").execute()).toHaveLength(5);
  });

  it("creates the three stores with their address, location and hours", async () => {
    const stores = await db.selectFrom("stores").select(["code", "name", "lat", "lng"]).orderBy("code").execute();
    expect(stores.map((s) => [s.code, s.name])).toEqual([
      ["BTR", "Nostro Cafe Indy Bintaro"],
      ["RSPI", "Nostro Cafe RSPI Bintaro"],
      ["TBT", "Nostro Cafe Tebet"],
    ]);
    expect(Number(stores[2].lat)).toBeCloseTo(-6.2245503, 5);
    const hours = await db.selectFrom("store_hours").select(["store_id", "open_time", "close_time"]).where("store_id", "=", seeded.storeIds.BTR).execute();
    expect(hours).toHaveLength(7);
    expect(hours[0]).toMatchObject({ open_time: "08:00:00", close_time: "17:00:00" });
    // ESB lists no hours for RSPI, so it keeps none.
    expect(await db.selectFrom("store_hours").select("id").where("store_id", "=", seeded.storeIds.RSPI).execute()).toEqual([]);
  });

  it("creates the five logins with the given password: platform admin, brand owner, and one manager per store", async () => {
    const users = await db
      .selectFrom("users as u")
      .leftJoin("memberships as m", "m.user_id", "u.id")
      .leftJoin("roles as r", "r.id", "m.role_id")
      .leftJoin("membership_stores as ms", "ms.membership_id", "m.id")
      .select(["u.email", "u.is_platform_admin", "u.password_hash", "r.name as role", "ms.store_id"])
      .orderBy("u.email")
      .execute();
    expect(users.map((u) => [u.email, u.is_platform_admin, u.role, u.store_id])).toEqual([
      ["brandnostro@servana.dev", false, "Owner", null],
      ["jamal@servana.dev", true, null, null],
      ["storebintaro@servana.dev", false, "Manajer toko", seeded.storeIds.BTR],
      ["storerspi@servana.dev", false, "Manajer toko", seeded.storeIds.RSPI],
      ["storetebet@servana.dev", false, "Manajer toko", seeded.storeIds.TBT],
    ]);
    for (const user of users) expect(await verifyPassword("serv4n42026-test", user.password_hash!)).toBe(true);
  });

  it("prices each store's menu as ESB does and leaves a dish off a store that does not sell it", async () => {
    const pasta = seed.dishes.find((d) => d.name === "Fettucini Alfredo with Chicken")!;
    expect(pasta.prices.RSPI).toBeUndefined();
    const rows = await db
      .selectFrom("store_dish_prices")
      .select(["store_id", "channel", "price", "is_available"])
      .where("dish_id", "=", seeded.dishIds[String(pasta.esbId)])
      .where("store_id", "=", seeded.storeIds.RSPI)
      .orderBy("channel")
      .execute();
    expect(rows.map((r) => [r.channel, r.is_available])).toEqual([
      ["dine_in", false],
      ["takeaway", false],
    ]);

    // A dish priced differently at Indy Bintaro gets Indy's own price there.
    const differing = seed.dishes.find((d) => d.prices.BTR && d.prices.TBT && d.prices.BTR.price !== d.prices.TBT.price)!;
    const indy = await db
      .selectFrom("store_dish_prices")
      .select(["price", "is_available"])
      .where("dish_id", "=", seeded.dishIds[String(differing.esbId)])
      .where("store_id", "=", seeded.storeIds.BTR)
      .where("channel", "=", "takeaway")
      .executeTakeFirstOrThrow();
    expect(indy).toEqual({ price: String(differing.prices.BTR.price), is_available: true });

    expect(await db.selectFrom("merchant_settings").select("sold_out_display").executeTakeFirstOrThrow()).toEqual({ sold_out_display: "hide" });
  });

  it("marks a dish ESB shows sold out unavailable at that store, also at the base price", async () => {
    const pricesAt = async (esbId: number, code: string) =>
      db
        .selectFrom("store_dish_prices")
        .select(["channel", "price", "is_available"])
        .where("dish_id", "=", seeded.dishIds[String(esbId)])
        .where("store_id", "=", seeded.storeIds[code])
        .orderBy("channel")
        .execute();
    const soldOut = seed.dishes.find((d) => d.prices.TBT?.soldOut && d.prices.TBT.price === d.basePrice)!;
    expect(await pricesAt(soldOut.esbId, "TBT")).toEqual([
      { channel: "dine_in", price: null, is_available: false },
      { channel: "takeaway", price: null, is_available: false },
    ]);
    // On sale at the base price: no row, so the menu shows the dish at its base price.
    const onSale = seed.dishes.find((d) => d.prices.TBT && !d.prices.TBT.soldOut && d.prices.TBT.price === d.basePrice)!;
    expect(await pricesAt(onSale.esbId, "TBT")).toEqual([]);
    // Every pair ESB shows sold out is unavailable on both channels.
    const unavailable = await db.selectFrom("store_dish_prices").select(["store_id", "dish_id"]).where("is_available", "=", false).execute();
    for (const dish of seed.dishes) {
      for (const [code, price] of Object.entries(dish.prices)) {
        if (!price.soldOut) continue;
        const rows = unavailable.filter((row) => row.store_id === seeded.storeIds[code] && row.dish_id === seeded.dishIds[String(dish.esbId)]);
        expect(rows, `${dish.name} at ${code}`).toHaveLength(2);
      }
    }
  });

  it("files every dish under its ESB categories, in ESB's order", async () => {
    const rows = await db
      .selectFrom("categories as c")
      .innerJoin("category_dishes as cd", "cd.category_id", "c.id")
      .innerJoin("dishes as d", "d.id", "cd.dish_id")
      .select(["c.name", "d.plu"])
      .orderBy("c.sort_order")
      .orderBy("cd.sort_order")
      .execute();
    expect(rows.map((row) => [row.name, row.plu])).toEqual(seed.categories.flatMap((c) => c.dishes.map((id) => [c.name, id])));
  });

  it("copies dish photos and store banners into storage and reports any that fail", async () => {
    const put = vi.fn(async () => undefined);
    const storage = { put, delete: vi.fn(), read: vi.fn(), publicUrl: (key: string) => `https://media.test/${key}`, keyFromUrl: () => null };
    const broken = seed.dishes.find((d) => d.image)!.image!;
    const result = await copyEsbPhotos(db, storage, seed, seeded, async (url) => {
      if (url === broken) throw new Error("HTTP 404");
      return new Uint8Array(4);
    });
    const withPhoto = seed.dishes.filter((d) => d.image).length;
    expect(result.copied).toBe(withPhoto - 1 + seed.stores.filter((s) => s.banner).length);
    expect(result.failed).toEqual([expect.stringMatching(/HTTP 404$/)]);
    const images = await db.selectFrom("dish_images").select(["url", "is_primary"]).execute();
    expect(images).toHaveLength(withPhoto - 1);
    expect(images[0].url).toMatch(new RegExp(`^https://media\\.test/merchants/${seeded.merchantId}/dishes/[0-9a-f-]+/[0-9a-f-]+\\.webp$`));
    const covers = await db.selectFrom("stores").select("cover_key").where("cover_key", "is not", null).execute();
    expect(covers).toHaveLength(seed.stores.filter((s) => s.banner).length);
  });

  it("backs up every table as gzipped JSON that reads back whole, bytea included", async () => {
    const raster = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await db.insertInto("receipt_images").values({ merchant_id: seeded.merchantId, source: "upload", width: 64, height: 1, raster }).execute();
    try {
      const { body, counts } = await dumpDatabase(db);
      expect(counts.dishes).toBe(165);
      expect(counts.users).toBe(5);
      expect(() => verifyDump(body, counts)).not.toThrow();
      const { tables } = readDump(body);
      expect(Buffer.isBuffer(tables.receipt_images[0].raster)).toBe(true);
      expect((tables.receipt_images[0].raster as Buffer).equals(raster)).toBe(true);
      // A json value that happens to look like a tag comes back as it was, not as bytes.
      const lookalike = { $bytea: "deadbeef" };
      await db.insertInto("settings_audit_log").values({ merchant_id: seeded.merchantId, table_name: "test", record_id: "x", new_value: JSON.stringify(lookalike) }).execute();
      const again = readDump((await dumpDatabase(db)).body).tables.settings_audit_log;
      expect(again.find((row) => row.table_name === "test")?.new_value).toEqual(lookalike);
      // A copy with a table or a row missing is not a backup.
      expect(() => verifyDump(body, { ...counts, users: 6 })).toThrow(/users/);
      expect(() => verifyDump(body, { ...counts, extra_table: 0 })).toThrow(/same tables/);
    } finally {
      await db.deleteFrom("receipt_images").execute();
      await db.deleteFrom("settings_audit_log").where("table_name", "=", "test").execute();
    }
  });
});
