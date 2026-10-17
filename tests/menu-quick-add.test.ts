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

const { MenuError, addDishesToCategory, addGroupWithOptions, createCategory, createDish, getDishDetail } = await import("@/server/menu/service");
const { listDishPhotos } = await import("@/server/menu/photos");
const { processDishPhoto } = await import("@/server/menu/photo");
const { loadPosMenu } = await import("@/server/pos/menu-jobs");
const { loadPosMappings } = await import("@/server/pos/jobs");
const { flattenMenu } = await import("@/server/pos/flatten");
const { copyGroupsToDish, hideDish, lastUsedCategoryId, listReusableGroups, newItemPosStatus, quickAddDish } = await import("@/server/menu/quick-add");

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
  sharedGroupId: null,
  name,
  nameEn: null,
  minSelect: rule[0],
  maxSelect: rule[1],
  options: options.map(([childDishId, priceDelta]) => ({ childDishId, name: childDishId, nameEn: null, priceDelta, maxQty: 1, isDefault: false, isActive: true })),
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
    expect(groups.map((g) => [g.id, g.dishIds.length])).toEqual([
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

  it("keeps groups apart when an option's limit or default differs, so a copy never changes the limit", () => {
    const limited = row("g1", "teh", "Topping", [["boba", 5000]], [0, 2]);
    const platter = row("g2", "platter", "Topping", [["boba", 5000]], [0, 2]);
    platter.options[0].maxQty = 3;
    const preset = row("g3", "kopi", "Topping", [["boba", 5000]], [0, 2]);
    preset.options[0].isDefault = true;
    expect(reusableGroups([limited, platter, preset]).map((g) => [g.id, g.dishIds])).toEqual([
      ["g1", ["teh"]],
      ["g2", ["platter"]],
      ["g3", ["kopi"]],
    ]);
  });

  it("leaves out switched-off options and does not offer a group left with too few to pick", () => {
    const tea = row("g1", "teh", "Topping", [["boba", 5000], ["jelly", 4000]], [0, 2]);
    tea.options[1].isActive = false;
    const onlyOff = row("g2", "kopi", "Sirup", [["vanila", 3000]], [0, 1]);
    onlyOff.options[0].isActive = false;
    const short = row("g3", "latte", "Susu", [["oat", 8000], ["almond", 8000]], [2, 2]);
    short.options[0].isActive = false;
    const groups = reusableGroups([tea, onlyOff, short]);
    expect(groups.map((g) => [g.id, g.options.map((o) => o.childDishId)])).toEqual([["g1", ["boba"]]]);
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
      newCategoryName: null,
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
    // The audit row says where the copy came from (a shadowed variable once logged the source group instead).
    const copies = await db.selectFrom("settings_audit_log").select("new_value").where("table_name", "=", "customization_groups").where("record_id", "in", dish!.groups.map((g) => g.id)).execute();
    expect(copies.map((row) => (row.new_value as { source?: unknown }).source)).toEqual(["quick_add", "quick_add"]);

    const photos = await listDishPhotos(db, actor.merchantId, dishId);
    expect(photos).toHaveLength(1);
    expect(photos[0].isPrimary).toBe(true);
    expect(photos[0].url).toContain(`/dishes/${dishId}/`);
    expect(storage.files.size).toBe(1);

    // Tea and Teh Tarik now carry the same groups, so the picker offers each once, used by both.
    const offered = await listReusableGroups(db, actor.merchantId);
    expect(offered.map((g) => [g.name, g.dishIds.length])).toEqual([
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
        newCategoryName: "Curian",
        groupIds: [theirGroup],
        photo: await processDishPhoto(photo, { tidy: false }),
        tidy: false,
      }),
    ).rejects.toThrow(MenuError);

    const after = await db.selectFrom("dishes").select((eb) => eb.fn.countAll<string>().as("n")).where("merchant_id", "=", actor.merchantId).executeTakeFirstOrThrow();
    expect(after.n).toBe(before.n);
    expect(await db.selectFrom("categories").select("id").where("name", "=", "Curian").execute()).toEqual([]);
    expect(storage.files.size).toBe(0);
    expect(await listReusableGroups(db, actor.merchantId)).not.toContainEqual(expect.objectContaining({ id: theirGroup }));
  });

  it("does not offer or copy a group whose option dishes are switched off, and skips a hidden dish's groups", async () => {
    const tea = await createDish(db, actor, item("Teh Susu", 9000), []);
    const topping = await addGroupWithOptions(db, actor, tea, { name: "Topping Uji", minSelect: 0, maxSelect: 2, options: [{ name: "Boba Uji", priceDelta: 5000 }] });
    const sweet = await addGroupWithOptions(db, actor, tea, {
      name: "Manis Uji",
      minSelect: 0,
      maxSelect: 1,
      options: [
        { name: "Madu Uji", priceDelta: 2000 },
        { name: "Gula Uji", priceDelta: 0 },
      ],
    });
    await db.updateTable("dishes").set({ is_active: false }).where("merchant_id", "=", actor.merchantId).where("name", "in", ["Boba Uji", "Madu Uji"]).execute();

    const offered = await listReusableGroups(db, actor.merchantId);
    expect(offered.find((g) => g.id === topping)).toBeUndefined();
    expect(offered.find((g) => g.id === sweet)?.options.map((o) => o.name)).toEqual(["Gula Uji"]);

    const base = { basePrice: 10000, categoryIds: [], newCategoryName: null, photo: null, tidy: false };
    await expect(quickAddDish(db, null, actor, { ...base, name: "Teh Boba", groupIds: [topping] })).rejects.toThrow("Grup Topping Uji hanya berisi pilihan yang nonaktif.");
    expect(await db.selectFrom("dishes").select("id").where("name", "=", "Teh Boba").execute()).toEqual([]);

    const copied = await quickAddDish(db, null, actor, { ...base, name: "Teh Manis", groupIds: [sweet] });
    expect((await getDishDetail(db, actor.merchantId, copied))!.groups[0].options.map((o) => o.childName)).toEqual(["Gula Uji"]);

    // A hidden dish's groups are not offered.
    await db.updateTable("dishes").set({ is_active: false }).where("id", "in", [tea, copied]).execute();
    expect((await listReusableGroups(db, actor.merchantId)).find((g) => g.name === "Manis Uji")).toBeUndefined();
  });

  it("gives a copied option the POS code of the option it was copied from, so the ESB menu push still flattens", async () => {
    const category = await createCategory(db, actor, "ESB Uji");
    const nasi = await createDish(db, actor, item("ESB Nasi", 20000), [category]);
    const saus = await addGroupWithOptions(db, actor, nasi, {
      name: "ESB Saus",
      minSelect: 1,
      maxSelect: 1,
      options: [
        { name: "ESB Sambal", priceDelta: 0 },
        { name: "ESB Kecap", priceDelta: 0 },
      ],
    });
    const store = await db.insertInto("stores").values({ merchant_id: actor.merchantId, code: "ESB1", name: "ESB Tebet" }).returning("id").executeTakeFirstOrThrow();
    const pos = await db.insertInto("integrations").values({ merchant_id: actor.merchantId, provider_code: "esb", status: "active", store_id: store.id }).returning("id").executeTakeFirstOrThrow();
    const theirPos = await db.insertInto("integrations").values({ merchant_id: other.merchantId, provider_code: "esb", status: "active", store_id: null }).returning("id").executeTakeFirstOrThrow();
    const sourceOptions = (await getDishDetail(db, actor.merchantId, nasi))!.groups[0].options;
    await db
      .insertInto("external_mappings")
      .values([
        { integration_id: pos.id, entity_type: "store", entity_id: store.id, external_code: "TBT" },
        { integration_id: pos.id, entity_type: "dish", entity_id: nasi, external_code: "NG01" },
        ...sourceOptions.map((o, i) => ({ integration_id: pos.id, entity_type: "customization_option", entity_id: o.id, external_code: `SAUS${i}`, send_as: "extra" })),
        // Another merchant's integration holding a row for the same option id is never copied.
        { integration_id: theirPos.id, entity_type: "customization_option", entity_id: sourceOptions[0].id, external_code: "THEIRS" },
      ])
      .execute();

    const mie = await quickAddDish(db, null, actor, { name: "ESB Mie", basePrice: 22000, categoryIds: [category], newCategoryName: null, groupIds: [saus], photo: null, tidy: false });
    await db.insertInto("external_mappings").values({ integration_id: pos.id, entity_type: "dish", entity_id: mie, external_code: "MG01" }).execute();
    const copied = (await getDishDetail(db, actor.merchantId, mie))!.groups[0].options.map((o) => o.id);
    const rows = await db.selectFrom("external_mappings").select(["integration_id", "external_code"]).where("entity_id", "in", copied).orderBy("external_code").execute();
    expect(rows).toEqual([
      { integration_id: pos.id, external_code: "SAUS0" },
      { integration_id: pos.id, external_code: "SAUS1" },
    ]);

    const menu = (await loadPosMenu(db, actor.merchantId, store.id)).filter((dish) => [nasi, mie].includes(dish.id));
    const flat = flattenMenu(menu, await loadPosMappings(db, pos.id));
    expect(flat.items.map((i) => [i.code, i.groups.map((g) => g.options.map((o) => o.code))]).sort()).toEqual([
      ["MG01", [["SAUS0", "SAUS1"]]],
      ["NG01", [["SAUS0", "SAUS1"]]],
    ]);

    // Later tests start with no POS.
    await db.updateTable("integrations").set({ status: "paused" }).where("id", "in", [pos.id, theirPos.id]).execute();
    await db.updateTable("stores").set({ is_active: false }).where("id", "=", store.id).execute();
  });

  it("puts the dish in a new category typed in the same form", async () => {
    const dishId = await quickAddDish(db, null, actor, { name: "Roti Bakar", basePrice: 12000, categoryIds: [], newCategoryName: "Roti", groupIds: [], photo: null, tidy: false });
    const dish = await getDishDetail(db, actor.merchantId, dishId);
    const category = await db.selectFrom("categories").select(["id", "merchant_id"]).where("name", "=", "Roti").executeTakeFirstOrThrow();
    expect(category.merchant_id).toBe(actor.merchantId);
    expect(dish!.categoryIds).toEqual([category.id]);
  });

  it("refuses a category of another merchant, and a photo when storage is off", async () => {
    const theirCategory = await createCategory(db, other, "Kopi B");
    await expect(
      quickAddDish(db, null, actor, { name: "Kopi", basePrice: 0, categoryIds: [theirCategory], newCategoryName: null, groupIds: [], photo: null, tidy: false }),
    ).rejects.toThrow("Kategori tidak ditemukan.");
    await expect(
      quickAddDish(db, null, actor, { name: "Kopi", basePrice: 0, categoryIds: [], newCategoryName: null, groupIds: [], photo: await processDishPhoto(photo, { tidy: false }), tidy: false }),
    ).rejects.toThrow("Upload foto belum diaktifkan");
  });

  it("puts dishes that are in no category into one from the category card, once", async () => {
    const category = await createCategory(db, actor, "Makanan");
    const nasi = await createDish(db, actor, item("Nasi Goreng", 22000), []);
    const mie = await createDish(db, actor, item("Mie Goreng", 20000), []);
    await addDishesToCategory(db, actor, category, [nasi, mie]);
    await addDishesToCategory(db, actor, category, [nasi]);
    const rows = await db.selectFrom("category_dishes").select(["dish_id", "sort_order"]).where("category_id", "=", category).orderBy("sort_order").execute();
    expect(rows.map((r) => r.dish_id)).toEqual([nasi, mie]);

    const theirs = await createDish(db, other, item("Kopi B"), []);
    await expect(addDishesToCategory(db, actor, category, [theirs])).rejects.toThrow(MenuError);
    const theirCategory = await createCategory(db, other, "Lain");
    await expect(addDishesToCategory(db, actor, theirCategory, [nasi])).rejects.toThrow("Kategori tidak ditemukan.");
  });

  it("makes one dish for a double tap or a retry of the same form", async () => {
    const requestId = "5f0c2a8e-7d1b-4c3a-9e2f-1a2b3c4d5e6f";
    const input = { name: "Es Jeruk", basePrice: 9000, categoryIds: [], newCategoryName: "Minuman Dobel", groupIds: [], photo: null, tidy: false, requestId };
    const [a, b] = await Promise.all([quickAddDish(db, null, actor, input), quickAddDish(db, null, actor, input)]);
    expect(await quickAddDish(db, null, actor, input)).toBe(requestId);
    expect([a, b]).toEqual([requestId, requestId]);
    const made = await db.selectFrom("dishes").select("id").where("merchant_id", "=", actor.merchantId).where("name", "=", "Es Jeruk").execute();
    expect(made).toHaveLength(1);
    expect(await db.selectFrom("categories").select("id").where("name", "=", "Minuman Dobel").execute()).toHaveLength(1);
    // The same id from another merchant's form never reaches this merchant's dish.
    await expect(quickAddDish(db, null, other, { ...input, newCategoryName: null })).rejects.toThrow(MenuError);
  });

  it("puts an existing group on a dish from the editor, after the dish's own groups", async () => {
    const ayam = await createDish(db, actor, item("Ayam Krispi Original", 18000), []);
    const saus = await addGroupWithOptions(db, actor, ayam, {
      name: "Saus",
      minSelect: 0,
      maxSelect: 2,
      options: [
        { name: "Saus Keju", priceDelta: 3000 },
        { name: "Sambal Bawang", priceDelta: 0 },
      ],
    });
    const pedas = await createDish(db, actor, item("Ayam Krispi Pedas", 19000), []);
    await addGroupWithOptions(db, actor, pedas, { name: "Bagian", minSelect: 1, maxSelect: 1, options: [{ name: "Dada", priceDelta: 0 }] });
    await copyGroupsToDish(db, actor, pedas, [saus]);
    const groups = (await getDishDetail(db, actor.merchantId, pedas))!.groups;
    expect(groups.map((g) => [g.name, g.options.map((o) => [o.childName, o.priceDelta])])).toEqual([
      ["Bagian", [["Dada", 0]]],
      ["Saus", [["Saus Keju", 3000], ["Sambal Bawang", 0]]],
    ]);
    await expect(copyGroupsToDish(db, other, pedas, [saus])).rejects.toThrow("Dish tidak ditemukan.");
  });

  it("picks the category of the item added last, and hides a just-added item on undo", async () => {
    const pastry = await createCategory(db, actor, "Pastry");
    const id = await quickAddDish(db, null, actor, { name: "Beef Quiche", basePrice: 30000, categoryIds: [pastry], newCategoryName: null, groupIds: [], photo: null, tidy: false });
    expect(await lastUsedCategoryId(db, actor.merchantId)).toBe(pastry);
    expect(await lastUsedCategoryId(db, other.merchantId)).not.toBe(pastry);

    await hideDish(db, actor, id);
    expect((await getDishDetail(db, actor.merchantId, id))!.isActive).toBe(false);
    await expect(hideDish(db, other, id)).rejects.toThrow("Menu tidak ditemukan.");
  });

  it("reports an item as not yet in the POS until a menu push made after it succeeds", async () => {
    const id = await quickAddDish(db, null, actor, { name: "Croissant", basePrice: 25000, categoryIds: [], newCategoryName: "Pastry Uji", groupIds: [], photo: null, tidy: false });
    expect(await newItemPosStatus(db, actor.merchantId, id)).toEqual([]);

    const store = await db.insertInto("stores").values({ merchant_id: actor.merchantId, code: "TBT", name: "Tebet" }).returning("id").executeTakeFirstOrThrow();
    const pos = await db.insertInto("integrations").values({ merchant_id: actor.merchantId, provider_code: "esb", status: "active", store_id: null }).returning("id").executeTakeFirstOrThrow();
    const push = (status: string, minutes: number) =>
      db
        .insertInto("integration_jobs")
        .values({ integration_id: pos.id, action: "push_menu", entity_type: "store", entity_id: store.id, status, created_at: new Date(Date.now() + minutes * 60_000) })
        .execute();
    await push("succeeded", -60);
    expect((await newItemPosStatus(db, actor.merchantId, id)).map((r) => [r.storeName, r.state])).toEqual([["Tebet", "not_sent"]]);
    await push("failed", 1);
    expect((await newItemPosStatus(db, actor.merchantId, id))[0].state).toBe("retrying");
    await push("succeeded", 2);
    expect((await newItemPosStatus(db, actor.merchantId, id))[0].state).toBe("sent");
    expect(await newItemPosStatus(db, other.merchantId, id)).toEqual([]);
  });
});
