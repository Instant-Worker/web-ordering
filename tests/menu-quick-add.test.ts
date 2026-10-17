import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { reusableGroups, type GroupRow } from "@/lib/menu/reusable-groups";
import type { ObjectStorage } from "@/server/storage/object-storage";

vi.mock("server-only", () => ({}));

const { MenuError, addGroupWithOptions, createCategory, createDish, getDishDetail } = await import("@/server/menu/service");
const { listDishPhotos } = await import("@/server/menu/photos");
const { processDishPhoto } = await import("@/server/menu/photo");
const { listReusableGroups, quickAddDish } = await import("@/server/menu/quick-add");

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

class MemoryStorage implements ObjectStorage {
  files = new Map<string, Uint8Array>();
  async put(key: string, body: Uint8Array) {
    this.files.set(key, body);
  }
  async delete(key: string) {
    this.files.delete(key);
  }
  async read() {
    return null;
  }
  publicUrl(key: string) {
    return `https://img.test/${key}`;
  }
  keyFromUrl(url: string) {
    return url.startsWith("https://img.test/") ? url.slice("https://img.test/".length) : null;
  }
}

const row = (id: string, dishId: string, name: string, options: [string, number][], rule: [number, number] = [1, 1]): GroupRow => ({
  id,
  dishId,
  name,
  nameEn: null,
  minSelect: rule[0],
  maxSelect: rule[1],
  options: options.map(([childDishId, priceDelta]) => ({ childDishId, name: childDishId, nameEn: null, priceDelta, isActive: true })),
});

describe("reusableGroups", () => {
  it("offers a group shared by several dishes once, the most used first", () => {
    const sugar = [["less", 0], ["normal", 0]] as [string, number][];
    const groups = reusableGroups([
      row("g1", "teh", "Level gula", sugar),
      row("g2", "kopi", "level gula ", sugar),
      row("g3", "kopi", "Topping", [["boba", 5000]], [0, 2]),
      row("g4", "latte", "Level gula", sugar),
    ]);
    expect(groups.map((g) => [g.id, g.dishCount])).toEqual([
      ["g1", 3],
      ["g3", 1],
    ]);
  });

  it("keeps groups apart when the rule, an option or its price differs, and drops empty groups", () => {
    const groups = reusableGroups([
      row("g1", "a", "Ukuran", [["reg", 0], ["large", 5000]]),
      row("g2", "b", "Ukuran", [["reg", 0], ["large", 6000]]),
      row("g3", "c", "Ukuran", [["reg", 0], ["large", 5000]], [0, 1]),
      row("g4", "d", "Kosong", []),
    ]);
    expect(groups.map((g) => g.id).sort()).toEqual(["g1", "g2", "g3"]);
  });
});

describe.skipIf(!testDatabaseUrl)("quick add against PostgreSQL", () => {
  let db: Kysely<DB>;
  let actor: { merchantId: string; membershipId: string | null };
  let other: { merchantId: string; membershipId: string | null };
  let photo: Uint8Array;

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
    photo = new Uint8Array(await sharp({ create: { width: 900, height: 600, channels: 3, background: "#b07830" } }).jpeg().toBuffer());
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const item = (name: string, basePrice = 0) => ({ name, description: null, kind: "item" as const, basePrice, sku: null, plu: null, isActive: true });

  it("adds a dish with its category, a copied group and a photo in one step", async () => {
    const category = await createCategory(db, actor, "Teh");
    const tea = await createDish(db, actor, item("Es Teh", 8000), [category]);
    const sugar = await addGroupWithOptions(db, actor, tea, {
      name: "Level gula",
      nameEn: "Sugar",
      minSelect: 1,
      maxSelect: 1,
      options: [
        { name: "Less", priceDelta: 0 },
        { name: "Normal", priceDelta: 0 },
      ],
    });
    const topping = await addGroupWithOptions(db, actor, tea, {
      name: "Topping",
      minSelect: 0,
      maxSelect: 2,
      options: [{ name: "Boba", priceDelta: 5000 }],
    });
    const boba = (await db.selectFrom("customization_options").select("id").where("group_id", "=", topping).executeTakeFirstOrThrow()).id;
    await db.insertInto("option_price_overrides").values({ option_id: boba, store_id: null, channel: null, price_delta: 6000 }).execute();

    const storage = new MemoryStorage();
    const dishId = await quickAddDish(db, storage, actor, {
      name: "Teh Tarik",
      basePrice: 15000,
      categoryIds: [category],
      groupIds: [topping, sugar],
      photo: await processDishPhoto(photo, { tidy: true }),
      tidy: true,
    });

    const dish = await getDishDetail(db, actor.merchantId, dishId);
    expect(dish).toMatchObject({ name: "Teh Tarik", basePrice: 15000, kind: "item", isActive: true, categoryIds: [category] });
    expect(dish!.groups.map((g) => [g.name, g.nameEn, g.minSelect, g.maxSelect, g.options.map((o) => [o.childName, o.priceDelta])])).toEqual([
      ["Topping", null, 0, 2, [["Boba", 5000]]],
      ["Level gula", "Sugar", 1, 1, [["Less", 0], ["Normal", 0]]],
    ]);
    // The copy shares the child dishes and keeps the option's store price; the source is untouched.
    const copiedBoba = dish!.groups[0].options[0];
    const override = await db.selectFrom("option_price_overrides").select("price_delta").where("option_id", "=", copiedBoba.id).executeTakeFirst();
    expect(Number(override?.price_delta)).toBe(6000);
    expect((await getDishDetail(db, actor.merchantId, tea))!.groups).toHaveLength(2);

    const photos = await listDishPhotos(db, actor.merchantId, dishId);
    expect(photos).toHaveLength(1);
    expect(photos[0].isPrimary).toBe(true);
    expect(photos[0].url).toContain(`/dishes/${dishId}/`);
    expect(storage.files.size).toBe(1);

    // Tea and Teh Tarik now carry the same groups, so the picker offers each once, used by both.
    const offered = await listReusableGroups(db, actor.merchantId);
    expect(offered.map((g) => [g.name, g.dishCount])).toEqual([
      ["Level gula", 2],
      ["Topping", 2],
    ]);
  });

  it("refuses a group of another merchant and leaves no dish and no file behind", async () => {
    const theirs = await createDish(db, other, item("Kopi B"), []);
    const theirGroup = await addGroupWithOptions(db, other, theirs, { name: "Ukuran", minSelect: 1, maxSelect: 1, options: [{ name: "Regular", priceDelta: 0 }] });
    const storage = new MemoryStorage();
    const before = await db.selectFrom("dishes").select((eb) => eb.fn.countAll<string>().as("n")).where("merchant_id", "=", actor.merchantId).executeTakeFirstOrThrow();

    await expect(
      quickAddDish(db, storage, actor, {
        name: "Kopi Curian",
        basePrice: 0,
        categoryIds: [],
        groupIds: [theirGroup],
        photo: await processDishPhoto(photo, { tidy: false }),
        tidy: false,
      }),
    ).rejects.toThrow(MenuError);

    const after = await db.selectFrom("dishes").select((eb) => eb.fn.countAll<string>().as("n")).where("merchant_id", "=", actor.merchantId).executeTakeFirstOrThrow();
    expect(after.n).toBe(before.n);
    expect(storage.files.size).toBe(0);
    expect(await listReusableGroups(db, actor.merchantId)).not.toContainEqual(expect.objectContaining({ id: theirGroup }));
  });

  it("refuses a category of another merchant, and a photo when storage is off", async () => {
    const theirCategory = await createCategory(db, other, "Kopi B");
    await expect(
      quickAddDish(db, null, actor, { name: "Kopi", basePrice: 0, categoryIds: [theirCategory], groupIds: [], photo: null, tidy: false }),
    ).rejects.toThrow("Kategori tidak ditemukan.");
    await expect(
      quickAddDish(db, null, actor, { name: "Kopi", basePrice: 0, categoryIds: [], groupIds: [], photo: await processDishPhoto(photo, { tidy: false }), tidy: false }),
    ).rejects.toThrow("Upload foto belum diaktifkan");
  });
});
