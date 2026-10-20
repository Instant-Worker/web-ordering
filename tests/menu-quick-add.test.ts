import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { groupSetsPrice, optionPriceSpan, reusableGroups, type GroupRow } from "@/lib/menu/reusable-groups";
import type { ObjectStorage } from "@/server/storage/object-storage";

vi.mock("server-only", () => ({}));

const { MenuError, addDishesToCategory, addGroupWithOptions, addOption, createCategory, createDish, getDishDetail } = await import("@/server/menu/service");
const { listDishPhotos } = await import("@/server/menu/photos");
const { processDishPhoto } = await import("@/server/menu/photo");
const { loadPosMenu } = await import("@/server/pos/menu-jobs");
const { loadPosMappings } = await import("@/server/pos/jobs");
const { flattenMenu } = await import("@/server/pos/flatten");
const { copyGroupsToDish, dishShownAt, hideDish, lastUsedCategoryId, listReusableGroups, newItemPosStatus, quickAddDish } = await import("@/server/menu/quick-add");
const { getDishStorePrices, listStoreItemAvailability, setDishSoldOut } = await import("@/server/menu/store-prices");
const { dishNotSoldStores, sellDishAtStore } = await import("@/server/menu/not-sold");
const { addStarterRoles } = await import("@/server/staff/roles");
const { loadMenuSnapshot } = await import("@/server/order/menu");
const { isDishAvailable, loadCatalog, markedSoldOut, onCounterMenu } = await import("@/server/counter/catalog");
const { loadSummaryFacts } = await import("@/server/owner-summary/facts");
const { dishStockByStore, listStoreStock } = await import("@/server/menu/stock");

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
  options: options.map(([childDishId, priceDelta]) => ({ childDishId, name: childDishId, nameEn: null, priceDelta, maxQty: 1, isDefault: false, isActive: true, overrides: [] })),
});

describe("quick add success screen", () => {
  // #522: with null, a manager of some branches was told about branches outside their account.
  it("counts only the branches the account manages", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const root = path.join(process.cwd(), "src/app/admin/(app)/m/[merchant]/menu");
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const full = path.join(dir, name);
        return statSync(full).isDirectory() ? files(full) : full.endsWith(".tsx") || full.endsWith(".ts") ? [full] : [];
      });
    const offenders = files(root).filter((file) => /listStores\([^)]*,\s*null\s*\)/.test(readFileSync(file, "utf8")));
    expect(offenders.map((file) => path.relative(process.cwd(), file))).toEqual([]);
  });
});

describe("reusableGroups", () => {
  it("offers look-alike groups once, counting only the item an edit would reach", () => {
    const sugar = [["less", 0], ["normal", 0]] as [string, number][];
    const groups = reusableGroups([
      row("g1", "teh", "Level gula", sugar),
      row("g2", "kopi", "level gula ", sugar),
      row("g3", "kopi", "Topping", [["boba", 5000]], [0, 2]),
      row("g4", "latte", "Level gula", sugar),
    ]);
    // None of them is shared, so picking g1 links only Teh's group; Kopi and Latte keep their own.
    expect(groups.map((g) => [g.id, g.dishIds, g.presentOn])).toEqual([
      ["g1", ["teh"], ["teh", "kopi", "latte"]],
      ["g3", ["kopi"], ["kopi"]],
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

describe("reusableGroups identity and price", () => {
  it("keeps groups apart when only the English name differs, so a copy never takes the other one's", () => {
    const plain = row("g1", "teh", "Level gula", [["less", 0]]);
    const english = { ...row("g2", "kopi", "Level gula", [["less", 0]]), nameEn: "Sugar level" };
    expect(reusableGroups([plain, english]).map((g) => [g.id, g.nameEn])).toEqual([
      ["g1", null],
      ["g2", "Sugar level"],
    ]);
  });

  it("keeps groups apart when only a store price differs, and says what the option costs at its dearest store", () => {
    const base = row("g1", "teh", "Keju", [["keju", 0]], [0, 1]);
    const tebet = row("g2", "kopi", "Keju", [["keju", 0]], [0, 1]);
    tebet.options[0].overrides = [{ storeId: "s-tebet", channel: null, priceDelta: 7000 }];
    expect(reusableGroups([base, tebet]).map((g) => g.id).sort()).toEqual(["g1", "g2"]);
    expect(optionPriceSpan(tebet.options[0])).toEqual({ min: 0, max: 7000 });
    // A group free everywhere needs no price permission; one free only at its base price does.
    expect(groupSetsPrice(base)).toBe(false);
    expect(groupSetsPrice(tebet)).toBe(true);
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
      canChangePrice: true,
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
    // An active item with an active option of its own, so only the merchant filter keeps it out of A's picker.
    const theirGroup = await addGroupWithOptions(db, other, theirs, { name: "Ukuran B", minSelect: 1, maxSelect: 1, options: [{ name: "Regular B", priceDelta: 0 }] });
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
        canChangePrice: true,
      }),
    ).rejects.toThrow(MenuError);

    const after = await db.selectFrom("dishes").select((eb) => eb.fn.countAll<string>().as("n")).where("merchant_id", "=", actor.merchantId).executeTakeFirstOrThrow();
    expect(after.n).toBe(before.n);
    expect(await db.selectFrom("categories").select("id").where("name", "=", "Curian").execute()).toEqual([]);
    expect(storage.files.size).toBe(0);
    expect(await listReusableGroups(db, other.merchantId)).toContainEqual(expect.objectContaining({ id: theirGroup }));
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

    const base = { basePrice: 10000, categoryIds: [], newCategoryName: null, photo: null, tidy: false, canChangePrice: true };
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

    const mie = await quickAddDish(db, null, actor, { name: "ESB Mie", basePrice: 22000, categoryIds: [category], newCategoryName: null, groupIds: [saus], photo: null, tidy: false, canChangePrice: true });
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
    const dishId = await quickAddDish(db, null, actor, { name: "Roti Bakar", basePrice: 12000, categoryIds: [], newCategoryName: "Roti", groupIds: [], photo: null, tidy: false, canChangePrice: true });
    const dish = await getDishDetail(db, actor.merchantId, dishId);
    const category = await db.selectFrom("categories").select(["id", "merchant_id"]).where("name", "=", "Roti").executeTakeFirstOrThrow();
    expect(category.merchant_id).toBe(actor.merchantId);
    expect(dish!.categoryIds).toEqual([category.id]);
  });

  it("refuses a category of another merchant, and a photo when storage is off", async () => {
    const theirCategory = await createCategory(db, other, "Kopi B");
    await expect(
      quickAddDish(db, null, actor, { name: "Kopi", basePrice: 0, categoryIds: [theirCategory], newCategoryName: null, groupIds: [], photo: null, tidy: false, canChangePrice: true }),
    ).rejects.toThrow("Kategori tidak ditemukan.");
    await expect(
      quickAddDish(db, null, actor, { name: "Kopi", basePrice: 0, categoryIds: [], newCategoryName: null, groupIds: [], photo: await processDishPhoto(photo, { tidy: false }), tidy: false, canChangePrice: true }),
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
    const input = { name: "Es Jeruk", basePrice: 9000, categoryIds: [], newCategoryName: "Minuman Dobel", groupIds: [], photo: null, tidy: false, canChangePrice: true, requestId };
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
    await copyGroupsToDish(db, actor, pedas, [saus], { canChangePrice: true });
    const groups = (await getDishDetail(db, actor.merchantId, pedas))!.groups;
    expect(groups.map((g) => [g.name, g.options.map((o) => [o.childName, o.priceDelta])])).toEqual([
      ["Bagian", [["Dada", 0]]],
      ["Saus", [["Saus Keju", 3000], ["Sambal Bawang", 0]]],
    ]);
    await expect(copyGroupsToDish(db, other, pedas, [saus], { canChangePrice: true })).rejects.toThrow("Item menu tidak ditemukan.");
  });

  it("picks the category of the item added last, and hides a just-added item on undo", async () => {
    const pastry = await createCategory(db, actor, "Pastry");
    const id = await quickAddDish(db, null, actor, { name: "Beef Quiche", basePrice: 30000, categoryIds: [pastry], newCategoryName: null, groupIds: [], photo: null, tidy: false, canChangePrice: true });
    expect(await lastUsedCategoryId(db, actor.merchantId)).toBe(pastry);
    expect(await lastUsedCategoryId(db, other.merchantId)).not.toBe(pastry);

    await hideDish(db, actor, id);
    expect((await getDishDetail(db, actor.merchantId, id))!.isActive).toBe(false);
    await expect(hideDish(db, other, id)).rejects.toThrow("Menu tidak ditemukan.");
  });

  it("reports an item as not yet in the POS until a menu push made after it succeeds", async () => {
    const id = await quickAddDish(db, null, actor, { name: "Croissant", basePrice: 25000, categoryIds: [], newCategoryName: "Pastry Uji", groupIds: [], photo: null, tidy: false, canChangePrice: true });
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

    // The store switched the item off for the POS's price channel: the push left it out, so not "sent".
    await db.insertInto("store_dish_prices").values({ store_id: store.id, dish_id: id, channel: "takeaway", is_available: false }).execute();
    expect((await newItemPosStatus(db, actor.merchantId, id))[0].state).toBe("sent");
    await db.insertInto("store_dish_prices").values({ store_id: store.id, dish_id: id, channel: "dine_in", is_available: false }).execute();
    expect((await newItemPosStatus(db, actor.merchantId, id))[0].state).toBe("off");

    // Another merchant with its own active store and POS learns nothing about this merchant's item.
    const theirStore = await db.insertInto("stores").values({ merchant_id: other.merchantId, code: "BLK", name: "Blok M" }).returning("id").executeTakeFirstOrThrow();
    // Its merchant-wide ESB row from the POS mapping test, switched back on.
    const theirPos = await db.updateTable("integrations").set({ status: "active" }).where("merchant_id", "=", other.merchantId).where("store_id", "is", null).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("integration_jobs").values({ integration_id: theirPos.id, action: "push_menu", entity_type: "store", entity_id: theirStore.id, status: "succeeded", created_at: new Date(Date.now() + 5 * 60_000) }).execute();
    expect(await newItemPosStatus(db, other.merchantId, id)).toEqual([]);
  });

  it("refuses a priced group for an account without the price permission, base or store price alike", async () => {
    const roti = await createDish(db, actor, item("Roti Uji Harga", 15000), []);
    const keju = await addGroupWithOptions(db, actor, roti, { name: "Keju Uji", minSelect: 0, maxSelect: 1, options: [{ name: "Keju Uji Opsi", priceDelta: 5000 }] });
    const selai = await addGroupWithOptions(db, actor, roti, { name: "Selai Uji", minSelect: 0, maxSelect: 1, options: [{ name: "Selai Uji Opsi", priceDelta: 0 }] });
    const gratis = await addGroupWithOptions(db, actor, roti, { name: "Potong Uji", minSelect: 0, maxSelect: 1, options: [{ name: "Potong Dua", priceDelta: 0 }] });
    const selaiOption = (await db.selectFrom("customization_options").select("id").where("group_id", "=", selai).executeTakeFirstOrThrow()).id;
    await db.insertInto("option_price_overrides").values({ option_id: selaiOption, store_id: null, channel: "delivery", price_delta: 7000 }).execute();

    const target = await createDish(db, actor, item("Roti Target Harga", 15000), []);
    const noPrice = { canChangePrice: false };
    await expect(copyGroupsToDish(db, actor, target, [keju], noPrice)).rejects.toThrow("Grup Keju Uji punya pilihan berbayar.");
    await expect(copyGroupsToDish(db, actor, target, [selai], noPrice)).rejects.toThrow("Grup Selai Uji punya pilihan berbayar.");
    const base = { basePrice: 0, categoryIds: [], newCategoryName: "Roti Harga", photo: null, tidy: false };
    await expect(quickAddDish(db, null, actor, { ...base, name: "Roti Baru Harga", groupIds: [keju], canChangePrice: false })).rejects.toThrow("punya pilihan berbayar");
    expect(await db.selectFrom("dishes").select("id").where("name", "=", "Roti Baru Harga").execute()).toEqual([]);
    expect((await getDishDetail(db, actor.merchantId, target))!.groups).toEqual([]);

    // A group free everywhere is fine without it, and the price permission lets the priced one through.
    await copyGroupsToDish(db, actor, target, [gratis], noPrice);
    await copyGroupsToDish(db, actor, target, [keju], { canChangePrice: true });
    expect((await getDishDetail(db, actor.merchantId, target))!.groups.map((g) => g.name)).toEqual(["Potong Uji", "Keju Uji"]);
  });

  it("refuses to copy a group the dish already has, so a replayed form never stacks it twice", async () => {
    const teh = await createDish(db, actor, item("Teh Uji Ulang", 8000), []);
    const ukuran = await addGroupWithOptions(db, actor, teh, {
      name: "Ukuran Uji",
      minSelect: 1,
      maxSelect: 1,
      options: [
        { name: "Regular Uji", priceDelta: 0 },
        { name: "Large Uji", priceDelta: 6000 },
      ],
    });
    const target = await createDish(db, actor, item("Kopi Uji Ulang", 10000), []);
    await copyGroupsToDish(db, actor, target, [ukuran], { canChangePrice: true });
    await expect(copyGroupsToDish(db, actor, target, [ukuran], { canChangePrice: true })).rejects.toThrow("Item ini sudah punya grup Ukuran Uji dengan aturan dan pilihan yang sama.");
    // The copy on the target is the same group too, and a dish's own group is never copied onto it.
    const own = (await getDishDetail(db, actor.merchantId, target))!.groups[0].id;
    await expect(copyGroupsToDish(db, actor, target, [own], { canChangePrice: true })).rejects.toThrow("sudah punya grup Ukuran Uji");
    await expect(copyGroupsToDish(db, actor, teh, [ukuran], { canChangePrice: true })).rejects.toThrow("sudah punya grup Ukuran Uji");
    expect((await getDishDetail(db, actor.merchantId, target))!.groups).toHaveLength(1);
  });

  it("copies every group the picker offers for an item, and refuses only what it leaves out (one groupIdentity)", async () => {
    const kecil = await createDish(db, actor, item("Es Uji Identitas", 8000), []);
    const plain = await addGroupWithOptions(db, actor, kecil, { name: "Ukuran Identitas", minSelect: 1, maxSelect: 1, options: [{ name: "Reguler Identitas", priceDelta: 0 }] });
    const besar = await createDish(db, actor, item("Kopi Uji Identitas", 12000), []);
    // Same name and option dish, but +3.000: a different group for the picker, so also for the copy.
    const pricedSource = await addGroupWithOptions(db, actor, besar, { name: "Ukuran Identitas", minSelect: 1, maxSelect: 1, options: [{ name: "Besar Identitas", priceDelta: 0 }] });
    const reguler = (await db.selectFrom("dishes").select("id").where("name", "=", "Reguler Identitas").executeTakeFirstOrThrow()).id;
    await addOption(db, actor, pricedSource, { existingDishId: reguler }, { priceDelta: 3000, isDefault: false, maxQty: 1 });
    await db.deleteFrom("customization_options").where("group_id", "=", pricedSource).where("child_dish_id", "!=", reguler).execute();

    const offered = (await listReusableGroups(db, actor.merchantId)).filter((g) => g.name === "Ukuran Identitas");
    expect(offered.map((g) => [g.options.map((o) => o.priceDelta), g.dishIds.includes(kecil)])).toEqual([
      [[0], true],
      [[3000], false],
    ]);
    // What the picker hides for Es (its own group) is refused; what it shows is copied.
    await expect(copyGroupsToDish(db, actor, kecil, [plain], { canChangePrice: true })).rejects.toThrow("sudah punya grup Ukuran Identitas");
    await copyGroupsToDish(db, actor, kecil, [pricedSource], { canChangePrice: true });
    expect((await getDishDetail(db, actor.merchantId, kecil))!.groups.map((g) => g.options.map((o) => o.priceDelta))).toEqual([[0], [3000]]);

    // Two groups exactly alike, picked together (a stale page), name the cause.
    const ketiga = await createDish(db, actor, item("Teh Uji Identitas", 7000), []);
    const twin = await addGroupWithOptions(db, actor, ketiga, { name: "Ukuran Identitas", minSelect: 1, maxSelect: 1, options: [{ name: "Reguler Identitas", priceDelta: 0 }] });
    const target = await createDish(db, actor, item("Susu Uji Identitas", 9000), []);
    await expect(copyGroupsToDish(db, actor, target, [plain, twin], { canChangePrice: true })).rejects.toThrow("Grup Ukuran Identitas dipilih dua kali dengan isi yang sama.");
  });

  it("writes one audit row when undo is tapped twice, with the value the dish really had", async () => {
    const id = await quickAddDish(db, null, actor, { name: "Pain Uji", basePrice: 20000, categoryIds: [], newCategoryName: "Pain", groupIds: [], photo: null, tidy: false, canChangePrice: true });
    await hideDish(db, actor, id);
    await hideDish(db, actor, id);
    const rows = await db.selectFrom("settings_audit_log").select(["old_value", "new_value"]).where("table_name", "=", "dishes").where("record_id", "=", id).where("new_value", "@>", JSON.stringify({ source: "quick_add_undo" })).execute();
    expect(rows).toHaveLength(1);
    expect(rows[0].old_value).toEqual({ is_active: true });
  });

  // #421 (PM 20 Okt): not "Habis" at the other branches but not sold there at all. Guests and the
  // cashier there do not see it, Habis lists leave it out, and "Jual di cabang ini" brings it back.
  it("shows an item added at one branch only there; the other branches do not sell it (#421)", async () => {
    const [satu, dua] = await db
      .insertInto("stores")
      .values([
        { merchant_id: actor.merchantId, code: "QA1", name: "Cabang QA Satu" },
        { merchant_id: actor.merchantId, code: "QA2", name: "Cabang QA Dua" },
      ])
      .returning("id")
      .execute();
    await db
      .insertInto("store_channels")
      .values([satu, dua].flatMap((s) => ["dine_in", "takeaway"].map((channel) => ({ store_id: s.id, channel }))))
      .execute();
    const base = { basePrice: 18000, categoryIds: [], newCategoryName: "Cabang Uji", groupIds: [], photo: null, tidy: false, canChangePrice: true };
    // Earlier tests left other branches of this merchant (Tebet, ESB Tebet): these two are the ones looked at.
    const qa = (stores: { id: string; name: string }[]) => stores.filter((s) => s.name.startsWith("Cabang QA"));

    const id = await quickAddDish(db, null, actor, { ...base, name: "Kopi Cabang Satu", storeId: satu.id });
    // Not switched off per channel: that is "Habis". The branch does not sell it at all.
    const rows = await getDishStorePrices(db, actor.merchantId, id, null);
    expect(rows.map((r) => r.isAvailable)).toEqual([true, true, true, true]);
    expect(qa(await dishNotSoldStores(db, actor.merchantId, id, null))).toEqual([{ id: dua.id, name: "Cabang QA Dua" }]);
    expect((await dishShownAt(db, actor.merchantId, id)).map((s) => s.name)).toEqual(["Cabang QA Satu"]);

    // Guests at Dua do not see it, though this merchant shows sold-out items greyed out; at Satu they order it.
    expect((await loadMenuSnapshot(db, actor.merchantId, dua.id, "takeaway")).menuItems.find((i) => i.id === id)).toBeUndefined();
    expect((await loadMenuSnapshot(db, actor.merchantId, satu.id, "takeaway")).menuItems.find((i) => i.id === id)?.available).toBe(true);
    // Counter at Dua: off the till and refused, never "Habis".
    const till = (await loadCatalog(db, actor.merchantId, dua.id)).dishes.get(id)!;
    expect([onCounterMenu(till), isDishAvailable(till, "takeaway"), markedSoldOut(till, ["dine_in", "takeaway"])]).toEqual([false, false, false]);
    // Habis lists: Stok at Dua and the daily summary leave it out; the POS menu at Dua too.
    expect((await listStoreItemAvailability(db, actor, dua.id)).find((i) => i.dishId === id)).toBeUndefined();
    expect((await loadSummaryFacts(db, actor.merchantId, "2026-10-20", null)).soldOut.filter((f) => f.dish === "Kopi Cabang Satu")).toEqual([]);
    expect((await loadPosMenu(db, actor.merchantId, dua.id)).find((d) => d.id === id)).toBeUndefined();
    expect((await loadPosMenu(db, actor.merchantId, satu.id)).find((d) => d.id === id)).toBeDefined();
    // Counting stock, 0 left at Dua reads "Tidak dijual di cabang ini" on Stok, not "Habis".
    await db.updateTable("dishes").set({ track_stock: true }).where("id", "=", id).execute();
    expect((await listStoreStock(db, actor, dua.id)).find((r) => r.dishId === id)?.state).toBe("not_sold");
    expect((await dishStockByStore(db, actor, id)).filter((r) => r.storeId === dua.id || r.storeId === satu.id).map((r) => [r.storeName, r.state])).toEqual([
      ["Cabang QA Dua", "not_sold"],
      ["Cabang QA Satu", "out"],
    ]);
    expect((await listStoreStock(db, actor, satu.id)).find((r) => r.dishId === id)?.state).toBe("out");
    expect((await loadSummaryFacts(db, actor.merchantId, "2026-10-20", null)).soldOut.filter((f) => f.dish === "Kopi Cabang Satu")).toEqual([{ dish: "Kopi Cabang Satu", store: "Cabang QA Satu" }]);
    await db.updateTable("dishes").set({ track_stock: false }).where("id", "=", id).execute();

    // "Jual di cabang ini" at Dua: guests and the till there have it, available. A per-channel switch-off
    // left at Dua (an item quick-added before 0089) is cleared with it, so it is not back as Habis (Hermes on #533).
    await db.insertInto("store_dish_prices").values({ store_id: dua.id, dish_id: id, channel: "takeaway", price: null, is_available: false }).execute();
    await sellDishAtStore(db, actor, id, dua.id);
    expect((await db.selectFrom("store_dish_prices").select("is_available").where("store_id", "=", dua.id).where("dish_id", "=", id).execute()).map((r) => r.is_available)).toEqual([true]);
    expect((await loadMenuSnapshot(db, actor.merchantId, dua.id, "takeaway")).menuItems.find((i) => i.id === id)?.available).toBe(true);
    const sold = (await loadCatalog(db, actor.merchantId, dua.id)).dishes.get(id)!;
    expect([onCounterMenu(sold), isDishAvailable(sold, "takeaway")]).toEqual([true, true]);
    expect(qa(await dishNotSoldStores(db, actor.merchantId, id, null))).toEqual([]);
    expect((await dishShownAt(db, actor.merchantId, id)).map((s) => s.name)).toEqual(["Cabang QA Dua", "Cabang QA Satu"]);
    const audit = await db.selectFrom("settings_audit_log").select("new_value").where("table_name", "=", "store_dish_not_sold").where("record_id", "=", id).orderBy("id").execute();
    expect(audit.map((row) => row.new_value)).toEqual([
      { source: "quick_add", notSoldAt: expect.arrayContaining([dua.id]) },
      { soldAt: dua.id, habisCleared: ["takeaway"] },
    ]);
    expect((audit[0].new_value as { notSoldAt: string[] }).notSoldAt).not.toContain(satu.id);

    // A store of another merchant, or one that does not exist, is refused and adds nothing.
    const theirs = await db.insertInto("stores").values({ merchant_id: other.merchantId, code: "QAX", name: "Cabang Lain" }).returning("id").executeTakeFirstOrThrow();
    await expect(quickAddDish(db, null, actor, { ...base, name: "Kopi Curian Cabang", storeId: theirs.id })).rejects.toThrow("Cabang tidak ditemukan");
    expect(await db.selectFrom("dishes").select("id").where("name", "=", "Kopi Curian Cabang").execute()).toEqual([]);
  });

  it("keeps an item marked Habis on the guest menu as sold out, in Habis lists and on the till as Habis", async () => {
    const [store] = await db.selectFrom("stores").select("id").where("merchant_id", "=", actor.merchantId).where("code", "=", "QA2").execute();
    const base = { basePrice: 12000, categoryIds: [], newCategoryName: "Cabang Uji", groupIds: [], photo: null, tidy: false, canChangePrice: true };
    const id = await quickAddDish(db, null, actor, { ...base, name: "Teh Habis Uji", storeId: store.id });
    await setDishSoldOut(db, actor, store.id, id, true, { canChangeAvailability: true });

    expect((await loadMenuSnapshot(db, actor.merchantId, store.id, "takeaway")).menuItems.find((i) => i.id === id)?.available).toBe(false);
    expect((await listStoreItemAvailability(db, actor, store.id)).find((i) => i.dishId === id)?.soldOut).toBe(true);
    expect((await loadSummaryFacts(db, actor.merchantId, "2026-10-20", null)).soldOut).toContainEqual({ dish: "Teh Habis Uji", store: "Cabang QA Dua" });
    const till = (await loadCatalog(db, actor.merchantId, store.id)).dishes.get(id)!;
    expect([onCounterMenu(till), markedSoldOut(till, ["dine_in", "takeaway"])]).toEqual([true, true]);
    // Habis at Dua, and sold there: Dua is not among the branches that do not sell it.
    expect((await dishNotSoldStores(db, actor.merchantId, id, null)).map((s) => s.id)).not.toContain(store.id);
  });

  // PM, #421: selling or not selling at a branch is a menu change (Owner, or a role with menu.write).
  // Kasir keeps Habis/Tersedia (menu.availability) but cannot change where the item is sold.
  it("refuses Jual di cabang ini to a kasir, checked from the membership's role, and to another merchant's branch", async () => {
    const [satu, dua] = await db.selectFrom("stores").select(["id", "code"]).where("merchant_id", "=", actor.merchantId).where("code", "in", ["QA1", "QA2"]).orderBy("code").execute();
    const base = { basePrice: 9000, categoryIds: [], newCategoryName: "Cabang Uji", groupIds: [], photo: null, tidy: false, canChangePrice: true };
    const id = await quickAddDish(db, null, actor, { ...base, name: "Roti Izin Uji", storeId: satu.id });

    await addStarterRoles(db, actor.merchantId);
    const member = async (email: string, roleId: string) => {
      const user = await db.insertInto("users").values({ email, full_name: email }).returning("id").executeTakeFirstOrThrow();
      const row = await db.insertInto("memberships").values({ user_id: user.id, merchant_id: actor.merchantId, role_id: roleId, status: "active" }).returning("id").executeTakeFirstOrThrow();
      return { merchantId: actor.merchantId, membershipId: row.id };
    };
    const kasirRole = await db.selectFrom("roles").select("id").where("merchant_id", "=", actor.merchantId).where("name", "=", "Kasir").executeTakeFirstOrThrow();
    const kasir = await member("kasir-jual@qa.test", kasirRole.id);
    await expect(sellDishAtStore(db, kasir, id, dua.id)).rejects.toThrow("izin");
    expect((await dishNotSoldStores(db, actor.merchantId, id, null)).map((s) => s.id)).toContain(dua.id);
    // The same kasir still marks it Habis and Tersedia where it is sold.
    await setDishSoldOut(db, kasir, satu.id, id, true, { canChangeAvailability: true });
    await setDishSoldOut(db, kasir, satu.id, id, false, { canChangeAvailability: true });

    const editorRole = await db.insertInto("roles").values({ merchant_id: actor.merchantId, name: "Penyusun menu QA" }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("role_permissions").values([{ role_id: editorRole.id, permission_code: "menu.read" }, { role_id: editorRole.id, permission_code: "menu.write" }]).execute();
    const editor = await member("menu-jual@qa.test", editorRole.id);

    const theirs = await db.selectFrom("stores").select("id").where("merchant_id", "=", other.merchantId).where("code", "=", "QAX").executeTakeFirstOrThrow();
    await expect(sellDishAtStore(db, editor, id, theirs.id)).rejects.toThrow("Cabang tidak ditemukan");
    await expect(sellDishAtStore(db, other, id, dua.id)).rejects.toThrow("Item menu tidak ditemukan");
    expect((await dishNotSoldStores(db, actor.merchantId, id, null)).map((s) => s.id)).toContain(dua.id);

    await sellDishAtStore(db, editor, id, dua.id);
    expect((await dishNotSoldStores(db, actor.merchantId, id, null)).map((s) => s.id)).not.toContain(dua.id);
  });
});
