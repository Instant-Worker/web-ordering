import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import {
  MenuError,
  addGroupWithOptions,
  addOption,
  createCategory,
  createDish,
  createGroup,
  deleteCategory,
  deleteDish,
  getDishDetail,
  getMenuOverview,
  moveCategory,
  removeOption,
  renameCategory,
  updateDish,
  updateGroup,
  updateOption,
  type Actor,
  type DishInput,
} from "@/server/menu/service";
import { FREE_CONFIRM_MESSAGE } from "@/lib/menu/free-price";
import { readEnglishField } from "@/server/menu/validation";

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const dish = (name: string, overrides: Partial<DishInput> = {}): DishInput => ({
  name,
  description: null,
  kind: "item",
  basePrice: 0,
  sku: null,
  plu: null,
  isActive: true,
  ...overrides,
});
const noPrice = { canChangePrice: false };
const option = { priceDelta: 0, isDefault: false, maxQty: 1 };

describe.skipIf(!testDatabaseUrl)("menu service against PostgreSQL", () => {
  let db: Kysely<DB>;
  let actor: Actor;
  let other: Actor;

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

  it("builds a nested customization: Pizza Bundle > Coca Cola > Size > Less ice", async () => {
    const category = await createCategory(db, actor, "Paket");
    const bundle = await createDish(db, actor, dish("Pizza Bundle", { basePrice: 120000 }), [category]);
    const cola = await createDish(db, actor, dish("Coca Cola", { basePrice: 15000 }), []);

    const drinkGroup = await createGroup(db, actor, bundle, { name: "Minuman", minSelect: 1, maxSelect: 1 });
    await addOption(db, actor, drinkGroup, { existingDishId: cola }, option);
    const sizeGroup = await createGroup(db, actor, cola, { name: "Ukuran", minSelect: 1, maxSelect: 1 });
    await addOption(db, actor, sizeGroup, { newModifier: { name: "Big", basePrice: 0 } }, { ...option, priceDelta: 5000 });
    const big = (await getDishDetail(db, actor.merchantId, cola))!.groups[0].options[0].childDishId;
    const iceGroup = await createGroup(db, actor, big, { name: "Es", minSelect: 0, maxSelect: 1 });
    await addOption(db, actor, iceGroup, { newModifier: { name: "Less ice", basePrice: 0 } }, option);

    const detail = await getDishDetail(db, actor.merchantId, bundle);
    expect(detail?.groups[0].options[0]).toMatchObject({ childName: "Coca Cola", childGroupCount: 1 });
    const colaDetail = await getDishDetail(db, actor.merchantId, cola);
    expect(colaDetail?.groups[0].options[0]).toMatchObject({ childName: "Big", priceDelta: 5000, childKind: "modifier" });
    expect(colaDetail?.usedIn).toEqual([{ dishId: bundle, dishName: "Pizza Bundle", groupName: "Minuman" }]);

    const overview = await getMenuOverview(db, actor.merchantId);
    expect(overview.categories[0].dishes.map((d) => d.name)).toEqual(["Pizza Bundle"]);
    expect(overview.uncategorized.map((d) => d.name)).toEqual(["Coca Cola"]);
    expect(overview.modifiers.map((d) => d.name).sort()).toEqual(["Big", "Less ice"]);
  });

  it("refuses a dish that would contain itself", async () => {
    const coffee = await createDish(db, actor, dish("Kopi"), []);
    const shot = await createDish(db, actor, dish("Shot", { kind: "modifier" }), []);
    const g1 = await createGroup(db, actor, coffee, { name: "Tambahan", minSelect: 0, maxSelect: 2 });
    await addOption(db, actor, g1, { existingDishId: shot }, option);
    const g2 = await createGroup(db, actor, shot, { name: "Balik", minSelect: 0, maxSelect: 1 });

    await expect(addOption(db, actor, g2, { existingDishId: coffee }, option)).rejects.toThrow(MenuError);
    await expect(addOption(db, actor, g1, { existingDishId: coffee }, option)).rejects.toThrow(MenuError);
  });

  it("refuses nesting beyond the merchant's depth limit", async () => {
    await db.updateTable("merchant_settings").set({ max_modifier_depth: 2 }).where("merchant_id", "=", actor.merchantId).execute();
    const a = await createDish(db, actor, dish("Level 0"), []);
    const b = await createDish(db, actor, dish("Level 1", { kind: "modifier" }), []);
    const c = await createDish(db, actor, dish("Level 2", { kind: "modifier" }), []);
    const d = await createDish(db, actor, dish("Level 3", { kind: "modifier" }), []);
    await addOption(db, actor, await createGroup(db, actor, a, { name: "g", minSelect: 0, maxSelect: 1 }), { existingDishId: b }, option);
    await addOption(db, actor, await createGroup(db, actor, b, { name: "g", minSelect: 0, maxSelect: 1 }), { existingDishId: c }, option);
    const deep = await createGroup(db, actor, c, { name: "g", minSelect: 0, maxSelect: 1 });
    await expect(addOption(db, actor, deep, { existingDishId: d }, option)).rejects.toThrow(/dibatasi 2 tingkat/);
    await db.updateTable("merchant_settings").set({ max_modifier_depth: 5 }).where("merchant_id", "=", actor.merchantId).execute();
  });

  it("keeps one default in a pick-one group", async () => {
    const tea = await createDish(db, actor, dish("Teh"), []);
    const group = await createGroup(db, actor, tea, { name: "Gula", minSelect: 1, maxSelect: 1 });
    await addOption(db, actor, group, { newModifier: { name: "Normal", basePrice: 0 } }, { ...option, isDefault: true });
    await addOption(db, actor, group, { newModifier: { name: "Sedikit", basePrice: 0 } }, { ...option, isDefault: true });
    const options = (await getDishDetail(db, actor.merchantId, tea))!.groups[0].options;
    expect(options.map((o) => [o.childName, o.isDefault])).toEqual([
      ["Normal", false],
      ["Sedikit", true],
    ]);
  });

  it("refuses price changes without the price permission, but saves other fields", async () => {
    const toast = await createDish(db, actor, dish("Roti", { basePrice: 20000 }), []);
    await expect(updateDish(db, actor, toast, dish("Roti", { basePrice: 1 }), [], noPrice)).rejects.toThrow(/izin/);
    await updateDish(db, actor, toast, dish("Roti Bakar", { basePrice: 20000 }), [], noPrice);
    expect((await getDishDetail(db, actor.merchantId, toast))?.name).toBe("Roti Bakar");

    const group = await createGroup(db, actor, toast, { name: "Selai", minSelect: 0, maxSelect: 1 });
    const optionId = await addOption(db, actor, group, { newModifier: { name: "Coklat", basePrice: 0 } }, option);
    await expect(updateOption(db, actor, optionId, { ...option, priceDelta: 3000 }, noPrice)).rejects.toThrow(/izin/);
  });

  it("asks Gratis? in the full editor before an item's price becomes Rp0, as quick add does", async () => {
    const may = { canChangePrice: true };
    const kue = await createDish(db, actor, dish("Kue Lapis", { basePrice: 18000 }), []);
    const price = async () => (await getDishDetail(db, actor.merchantId, kue))?.basePrice;
    await expect(updateDish(db, actor, kue, dish("Kue Lapis", { basePrice: 0 }), [], { ...may, freeConfirmed: false })).rejects.toThrow(
      FREE_CONFIRM_MESSAGE,
    );
    expect(await price()).toBe(18000);
    await updateDish(db, actor, kue, dish("Kue Lapis", { basePrice: 0 }), [], { ...may, freeConfirmed: true });
    expect(await price()).toBe(0);
    // Already free: renaming it does not ask again.
    await updateDish(db, actor, kue, dish("Kue Lapis Legit", { basePrice: 0 }), [], { ...may, freeConfirmed: false });
    // A modifier's own price is usually Rp0, so it is never asked.
    const shot = await createDish(db, actor, dish("Extra shot", { kind: "modifier", basePrice: 8000 }), []);
    await updateDish(db, actor, shot, dish("Extra shot", { kind: "modifier", basePrice: 0 }), [], { ...may, freeConfirmed: false });
  });

  it("refuses to delete a dish that is still an option, then deletes it once removed", async () => {
    const bowl = await createDish(db, actor, dish("Rice Bowl"), []);
    const egg = await createDish(db, actor, dish("Telur", { kind: "modifier" }), []);
    const group = await createGroup(db, actor, bowl, { name: "Topping", minSelect: 0, maxSelect: 3 });
    const optionId = await addOption(db, actor, group, { existingDishId: egg }, option);

    await expect(deleteDish(db, actor, egg)).rejects.toThrow(/Rice Bowl/);
    await removeOption(db, actor, optionId);
    await deleteDish(db, actor, egg);
    expect(await getDishDetail(db, actor.merchantId, egg)).toBeNull();
  });

  it("removes a deleted dish's own choice groups, featured spot and time window", async () => {
    const toast = await createDish(db, actor, dish("Roti Tawar"), []);
    const jam = await createDish(db, actor, dish("Selai Stroberi", { kind: "modifier" }), []);
    const group = await createGroup(db, actor, toast, { name: "Olesan", minSelect: 0, maxSelect: 1 });
    await addOption(db, actor, group, { existingDishId: jam }, option);
    await db.insertInto("featured_dishes").values({ merchant_id: actor.merchantId, dish_id: toast }).execute();
    await db.insertInto("menu_schedules").values({ dish_id: toast, day_of_week: 1, start_time: "07:00", end_time: "11:00" }).execute();

    await deleteDish(db, actor, toast);
    expect(await db.selectFrom("customization_groups").select("id").where("parent_dish_id", "=", toast).execute()).toEqual([]);
    expect(await db.selectFrom("featured_dishes").select("dish_id").where("dish_id", "=", toast).execute()).toEqual([]);
    expect(await db.selectFrom("menu_schedules").select("id").where("dish_id", "=", toast).execute()).toEqual([]);
    // The modifier is free again and can be deleted on its own.
    await deleteDish(db, actor, jam);
  });

  it("gives a friendly error for a duplicate SKU", async () => {
    await createDish(db, actor, dish("Latte", { sku: "LATTE" }), []);
    await expect(createDish(db, actor, dish("Latte 2", { sku: "LATTE" }), [])).rejects.toThrow(/SKU sudah dipakai/);
  });

  it("keeps merchants apart", async () => {
    const mine = await createDish(db, actor, dish("Milik A"), []);
    const theirCategory = await createCategory(db, other, "Kategori B");
    const theirs = await createDish(db, other, dish("Milik B"), []);

    expect(await getDishDetail(db, other.merchantId, mine)).toBeNull();
    await expect(updateDish(db, other, mine, dish("Dibajak"), [], noPrice)).rejects.toThrow(MenuError);
    await expect(createGroup(db, other, mine, { name: "x", minSelect: 0, maxSelect: 1 })).rejects.toThrow(MenuError);
    await expect(createDish(db, actor, dish("Salah kategori"), [theirCategory])).rejects.toThrow(MenuError);
    await expect(deleteCategory(db, actor, theirCategory)).rejects.toThrow(MenuError);

    const group = await createGroup(db, actor, mine, { name: "g", minSelect: 0, maxSelect: 1 });
    await expect(addOption(db, actor, group, { existingDishId: theirs }, option)).rejects.toThrow(MenuError);
    expect((await getMenuOverview(db, other.merchantId)).uncategorized.map((d) => d.name)).toEqual(["Milik B"]);
  });

  it("reorders categories", async () => {
    const drinks = await createCategory(db, other, "Minuman");
    const names = async () => (await getMenuOverview(db, other.merchantId)).categories.map((c) => c.name);
    expect(await names()).toEqual(["Kategori B", "Minuman"]);
    await moveCategory(db, other, drinks, "up");
    expect(await names()).toEqual(["Minuman", "Kategori B"]);
    await moveCategory(db, other, drinks, "up");
    expect(await names()).toEqual(["Minuman", "Kategori B"]);
  });

  it("adds a suggested group, reusing a choice with the same name", async () => {
    const soda = await createDish(db, other, dish("Soda"), []);
    const lemon = await createDish(db, other, dish("lemon", { kind: "modifier" }), []);
    await addGroupWithOptions(db, other, soda, { name: "Rasa", minSelect: 1, maxSelect: 1, options: [{ name: "Lemon", priceDelta: 0 }, { name: "Leci", priceDelta: 0 }] });
    const group = (await getDishDetail(db, other.merchantId, soda))!.groups[0];
    expect(group.options.map((o) => [o.childName, o.priceDelta])).toEqual([
      ["lemon", 0],
      ["Leci", 0],
    ]);
    expect(group.options[0].childDishId).toBe(lemon);
    await expect(
      addGroupWithOptions(db, actor, soda, { name: "x", minSelect: 0, maxSelect: 1, options: [{ name: "a", priceDelta: 0 }] }),
    ).rejects.toThrow(MenuError);
  });

  it("keeps the category's sample-picture kind, changes it by rename, and refuses a kind outside the list (ORD2-15b)", async () => {
    const category = await createCategory(db, actor, "Kopi Pagi");
    const kind = async () => (await getMenuOverview(db, actor.merchantId)).categories.find((c) => c.id === category)?.artKind;
    expect(await kind()).toBe("umum");
    await renameCategory(db, actor, category, "Kopi Pagi", undefined, "minuman_panas");
    expect(await kind()).toBe("minuman_panas");
    // Left out, the kind stays.
    await renameCategory(db, actor, category, "Kopi Pagi 2");
    expect(await kind()).toBe("minuman_panas");
    await expect(renameCategory(db, actor, category, "Kopi Pagi", undefined, "bakso" as never)).rejects.toThrow(MenuError);
    // The database refuses it too.
    await expect(db.updateTable("categories").set({ art_kind: "bakso" }).where("id", "=", category).execute()).rejects.toThrow(/categories_art_kind_check/);
    // Another merchant cannot change it.
    await expect(renameCategory(db, other, category, "Kopi Pagi", undefined, "paket")).rejects.toThrow(MenuError);
    expect(await kind()).toBe("minuman_panas");
  });

  it("saves English names and descriptions beside the Indonesian ones, and reports dishes without English", async () => {
    const category = await createCategory(db, actor, "Kopi Susu");
    await renameCategory(db, actor, category, "Kopi Susu", "Milk Coffee");
    const latte = await createDish(
      db,
      actor,
      dish("Es Kopi Susu Gula Aren", { nameEn: "Iced Palm Sugar Latte", descriptionEn: "Espresso, fresh milk, palm sugar." }),
      [category],
    );
    const plain = await createDish(db, actor, dish("Kopi Tubruk"), [category]);
    const group = await createGroup(db, actor, latte, { name: "Ukuran", nameEn: "Size", minSelect: 1, maxSelect: 1 });
    await addOption(db, actor, group, { newModifier: { name: "Besar", nameEn: "Large", basePrice: 0 } }, option);
    await addOption(db, actor, group, { newModifier: { name: "Sedang", basePrice: 0 } }, option);

    const detail = (await getDishDetail(db, actor.merchantId, latte))!;
    expect(detail).toMatchObject({ name: "Es Kopi Susu Gula Aren", nameEn: "Iced Palm Sugar Latte", descriptionEn: "Espresso, fresh milk, palm sugar." });
    expect(detail.groups[0]).toMatchObject({ name: "Ukuran", nameEn: "Size" });
    expect(detail.groups[0].options.map((o) => [o.childName, o.childNameEn])).toEqual([
      ["Besar", "Large"],
      ["Sedang", null],
    ]);

    const overview = await getMenuOverview(db, actor.merchantId);
    const listed = overview.categories.find((c) => c.id === category)!;
    expect(listed.nameEn).toBe("Milk Coffee");
    expect(listed.dishes.map((d) => [d.name, d.hasEnglish])).toEqual([
      ["Es Kopi Susu Gula Aren", true],
      ["Kopi Tubruk", false],
    ]);
    expect(plain).toBeTruthy();
  });

  it("keeps English fields that a save does not send, and clears them when sent empty", async () => {
    const tea = await createDish(db, actor, dish("Teh Tarik", { nameEn: "Pulled Tea", descriptionEn: "Black tea, condensed milk." }), []);
    await updateDish(db, actor, tea, dish("Teh Tarik Panas"), [], noPrice);
    expect(await getDishDetail(db, actor.merchantId, tea)).toMatchObject({ name: "Teh Tarik Panas", nameEn: "Pulled Tea" });
    await updateDish(db, actor, tea, dish("Teh Tarik Panas", { nameEn: null, descriptionEn: "Hot black tea." }), [], noPrice);
    expect(await getDishDetail(db, actor.merchantId, tea)).toMatchObject({ nameEn: null, descriptionEn: "Hot black tea." });

    const group = await createGroup(db, actor, tea, { name: "Gula", nameEn: "Sugar", minSelect: 0, maxSelect: 1 });
    await updateGroup(db, actor, group, { name: "Level gula", minSelect: 0, maxSelect: 1 });
    expect((await getDishDetail(db, actor.merchantId, tea))!.groups[0]).toMatchObject({ name: "Level gula", nameEn: "Sugar" });
    await updateGroup(db, actor, group, { name: "Level gula", nameEn: "Sugar level", minSelect: 0, maxSelect: 1 });

    const optionId = await addOption(db, actor, group, { newModifier: { name: "Sedikit", basePrice: 0 } }, option);
    await updateOption(db, actor, optionId, { ...option, childNameEn: "Less sugar" }, noPrice);
    const options = (await getDishDetail(db, actor.merchantId, tea))!.groups[0].options;
    expect(options[0]).toMatchObject({ childName: "Sedikit", childNameEn: "Less sugar" });
    // The option's English name lives on its dish, so it shows on that dish's own page too.
    expect(await getDishDetail(db, actor.merchantId, options[0].childDishId)).toMatchObject({ nameEn: "Less sugar" });
    const dishAudit = () =>
      db.selectFrom("settings_audit_log").select(["old_value", "new_value"]).where("record_id", "=", options[0].childDishId).orderBy("id").execute();
    const logged = await dishAudit();
    await updateOption(db, actor, optionId, { ...option, childNameEn: "Less sugar" }, noPrice);
    expect(await dishAudit()).toHaveLength(logged.length);
    expect(logged.at(-1)).toMatchObject({ old_value: { nameEn: null }, new_value: { nameEn: "Less sugar" } });
  });

  it("keeps another merchant away from English fields", async () => {
    const mine = await createDish(db, actor, dish("Pisang Goreng", { nameEn: "Banana Fritters" }), []);
    const category = await createCategory(db, actor, "Camilan");
    const group = await createGroup(db, actor, mine, { name: "Saus", nameEn: "Sauce", minSelect: 0, maxSelect: 1 });
    const optionId = await addOption(db, actor, group, { newModifier: { name: "Keju", nameEn: "Cheese", basePrice: 0 } }, option);

    await expect(updateDish(db, other, mine, dish("Pisang Goreng", { nameEn: "Hijacked" }), [], noPrice)).rejects.toThrow(MenuError);
    await expect(renameCategory(db, other, category, "Camilan", "Hijacked")).rejects.toThrow(MenuError);
    await expect(updateGroup(db, other, group, { name: "Saus", nameEn: "Hijacked", minSelect: 0, maxSelect: 1 })).rejects.toThrow(MenuError);
    await expect(updateOption(db, other, optionId, { ...option, childNameEn: "Hijacked" }, noPrice)).rejects.toThrow(MenuError);

    const detail = (await getDishDetail(db, actor.merchantId, mine))!;
    expect(detail.nameEn).toBe("Banana Fritters");
    expect(detail.groups[0].nameEn).toBe("Sauce");
    expect(detail.groups[0].options[0].childNameEn).toBe("Cheese");
    expect((await getMenuOverview(db, actor.merchantId)).categories.find((c) => c.id === category)?.nameEn).toBeNull();
  });

  // What a Studio form posts: the English field and, beside it, what the form showed (`<name>Shown`).
  const studioForm = (fields: Record<string, string>) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    return form;
  };
  const englishFrom = (form: FormData, name: string) => {
    const parsed = readEnglishField(form, name, "Nama (English)");
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.value;
  };

  it("keeps an option dish's English name when an option form is saved without touching it, from any parent", async () => {
    const cheese = await createDish(db, actor, dish("Keju Parut", { kind: "modifier", nameEn: "Grated Cheese" }), []);
    const toast = await createDish(db, actor, dish("Roti Bakar Coklat"), []);
    const fries = await createDish(db, actor, dish("Kentang Goreng"), []);
    const onToast = await addOption(db, actor, await createGroup(db, actor, toast, { name: "Topping", minSelect: 0, maxSelect: 1 }), { existingDishId: cheese }, option);
    const onFries = await addOption(db, actor, await createGroup(db, actor, fries, { name: "Taburan", minSelect: 0, maxSelect: 1 }), { existingDishId: cheese }, option);
    const englishOfCheese = async () => (await getDishDetail(db, actor.merchantId, cheese))!.nameEn;

    // A form rendered before the English name was saved posts the field empty, and the marker empty too.
    await updateOption(db, actor, onFries, { ...option, maxQty: 2, childNameEn: englishFrom(studioForm({ childNameEn: "", childNameEnShown: "" }), "childNameEn") }, noPrice);
    expect(await englishOfCheese()).toBe("Grated Cheese");
    // A form that showed the name and was saved as it was.
    await updateOption(db, actor, onToast, { ...option, childNameEn: englishFrom(studioForm({ childNameEn: "Grated Cheese", childNameEnShown: "Grated Cheese" }), "childNameEn") }, noPrice);
    expect(await englishOfCheese()).toBe("Grated Cheese");
    // Emptying the field the form showed filled is the way to remove it.
    await updateOption(db, actor, onToast, { ...option, childNameEn: englishFrom(studioForm({ childNameEn: "", childNameEnShown: "Grated Cheese" }), "childNameEn") }, noPrice);
    expect(await englishOfCheese()).toBeNull();
  });

  it("clears a dish's English name when the merchant empties the field, and keeps it when the field is left as shown", async () => {
    const soup = await createDish(db, actor, dish("Sop Buntut", { nameEn: "Oxtail Soup", descriptionEn: "Beef oxtail broth." }), []);
    const save = (fields: Record<string, string>) => {
      const form = studioForm(fields);
      return updateDish(db, actor, soup, dish("Sop Buntut", { nameEn: englishFrom(form, "nameEn"), descriptionEn: englishFrom(form, "descriptionEn") }), [], noPrice);
    };
    await save({ nameEn: "Oxtail Soup", nameEnShown: "Oxtail Soup", descriptionEn: "Beef oxtail broth.", descriptionEnShown: "Beef oxtail broth." });
    expect(await getDishDetail(db, actor.merchantId, soup)).toMatchObject({ nameEn: "Oxtail Soup", descriptionEn: "Beef oxtail broth." });
    await save({ nameEn: "", nameEnShown: "Oxtail Soup", descriptionEn: "Beef oxtail broth.", descriptionEnShown: "Beef oxtail broth." });
    expect(await getDishDetail(db, actor.merchantId, soup)).toMatchObject({ nameEn: null, descriptionEn: "Beef oxtail broth." });
  });
});
