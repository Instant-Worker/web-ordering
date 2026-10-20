import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { reusableGroups, type GroupRow } from "@/lib/menu/reusable-groups";

vi.mock("server-only", () => ({}));

const service = await import("@/server/menu/service");
const { MenuError, addGroupWithOptions, addOption, createCategory, createDish, deleteDish, deleteGroup, getDishDetail, leaveSharedGroup, moveOption, removeOption, updateGroup, updateOption } = service;
const { copyGroupsToDish, listReusableGroups, quickAddDish } = await import("@/server/menu/quick-add");
const { loadPosMenu } = await import("@/server/pos/menu-jobs");
const { loadPosMappings } = await import("@/server/pos/jobs");
const { flattenMenu } = await import("@/server/pos/flatten");
const { PosMappingError } = await import("@/server/pos/types");

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe("reusableGroups with shared groups", () => {
  const row = (id: string, dishId: string, sharedGroupId: string | null): GroupRow => ({
    id,
    dishId,
    sharedGroupId,
    name: "Saus",
    nameEn: null,
    minSelect: 1,
    maxSelect: 1,
    options: [{ childDishId: "sambal", name: "Sambal", nameEn: null, priceDelta: 0, maxQty: 1, isDefault: false, isActive: true, overrides: [] }],
  });

  it("offers a shared group once and picks a shared copy, so a new item joins it", () => {
    const groups = reusableGroups([row("g1", "nasi", null), row("g2", "mie", "fam"), row("g3", "kwetiau", "fam")]);
    // Nasi's look-alike is not linked, so an edit would not reach it: it is not counted, only left out of Nasi's picker.
    expect(groups.map((g) => [g.id, g.dishIds, g.presentOn])).toEqual([["g2", ["mie", "kwetiau"], ["mie", "kwetiau", "nasi"]]]);
  });

  it("keeps two shared groups that look alike apart, so the count is the items an edit reaches", () => {
    const groups = reusableGroups([row("g1", "teh", "fam-a"), row("g2", "kopi", "fam-b"), row("g3", "susu", "fam-b")]);
    expect(groups.map((g) => [g.id, g.dishIds])).toEqual([
      ["g2", ["kopi", "susu"]],
      ["g1", ["teh"]],
    ]);
  });
});

describe.skipIf(!testDatabaseUrl)("shared choice groups against PostgreSQL (ADR-056)", () => {
  let db: Kysely<DB>;
  let actor: { merchantId: string; membershipId: string | null };
  let other: { merchantId: string; membershipId: string | null };
  let category: string;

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
    category = await createCategory(db, actor, "Makanan");
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const item = (name: string, basePrice = 20000) => ({ name, description: null, kind: "item" as const, basePrice, sku: null, plu: null, isActive: true });
  const groupOf = async (dishId: string, name: string) => (await getDishDetail(db, actor.merchantId, dishId))!.groups.find((g) => g.name === name)!;
  const options = async (dishId: string, name: string) => (await groupOf(dishId, name)).options.map((o) => [o.childName, o.priceDelta, o.isDefault, o.maxQty]);

  /** Nasi Goreng with "Saus" (Sambal, Kecap), and Mie Goreng made by quick add with that group. */
  async function sharedSaus(prefix: string) {
    const nasi = await createDish(db, actor, item(`${prefix} Nasi`), [category]);
    const saus = await addGroupWithOptions(db, actor, nasi, {
      name: `${prefix} Saus`,
      minSelect: 1,
      maxSelect: 1,
      options: [
        { name: `${prefix} Sambal`, priceDelta: 0 },
        { name: `${prefix} Kecap`, priceDelta: 0 },
      ],
    });
    const mie = await quickAddDish(db, null, actor, { name: `${prefix} Mie`, basePrice: 22000, categoryIds: [category], newCategoryName: null, groupIds: [saus], photo: null, tidy: false, canChangePrice: true });
    return { nasi, mie, saus, name: `${prefix} Saus`, copy: (await groupOf(mie, `${prefix} Saus`)).id };
  }

  it("links the copy to its source and names the other items in the editor", async () => {
    const { nasi, mie, saus, copy, name } = await sharedSaus("A");
    const rows = await db.selectFrom("customization_groups").select(["id", "shared_group_id"]).where("id", "in", [saus, copy]).execute();
    expect(rows[0].shared_group_id).not.toBeNull();
    expect(rows[0].shared_group_id).toBe(rows[1].shared_group_id);
    expect((await groupOf(nasi, name)).sharedWith).toEqual([{ dishId: mie, dishName: "A Mie" }]);
    expect((await groupOf(mie, name)).sharedWith).toEqual([{ dishId: nasi, dishName: "A Nasi" }]);

    // A third item joins the same shared group instead of starting another one.
    const kwetiau = await createDish(db, actor, item("A Kwetiau"), [category]);
    const offered = (await listReusableGroups(db, actor.merchantId)).find((g) => g.name === name)!;
    expect(offered.dishIds).toHaveLength(2);
    await copyGroupsToDish(db, actor, kwetiau, [offered.id], { canChangePrice: true });
    expect((await groupOf(kwetiau, name)).sharedWith.map((d) => d.dishName)).toEqual(["A Mie", "A Nasi"]);
  });

  it("applies a rename, a rule and every option edit to all copies, matched by option dish", async () => {
    const { nasi, mie, saus, copy, name } = await sharedSaus("B");
    await updateGroup(db, actor, copy, { name: `${name} Pilihan`, nameEn: "Sauce", minSelect: 0, maxSelect: 2 });
    for (const dish of [nasi, mie]) expect(await groupOf(dish, `${name} Pilihan`)).toMatchObject({ nameEn: "Sauce", minSelect: 0, maxSelect: 2 });

    // #449: two tabs that loaded the same values; the second rename is refused, its rule change is kept.
    const loaded = { name: `${name} Pilihan`, nameEn: "Sauce", minSelect: 0, maxSelect: 2 };
    await updateGroup(db, actor, saus, { ...loaded, name: `${name} X` }, loaded);
    await expect(updateGroup(db, actor, copy, { ...loaded, name: `${name} Y` }, loaded)).rejects.toThrow(`menjadi “${name} X”`);
    await updateGroup(db, actor, copy, { ...loaded, maxSelect: 3 }, loaded);
    expect(await groupOf(mie, `${name} X`)).toMatchObject({ minSelect: 0, maxSelect: 3 });
    await updateGroup(db, actor, copy, { ...loaded, name: `${name} Pilihan`, maxSelect: 2 });

    const keju = await addOption(db, actor, saus, { newModifier: { name: "B Keju", basePrice: 0 } }, { priceDelta: 5000, isDefault: false, maxQty: 2 });
    expect(await options(mie, `${name} Pilihan`)).toEqual([
      ["B Sambal", 0, false, 1],
      ["B Kecap", 0, false, 1],
      ["B Keju", 5000, false, 2],
    ]);

    await updateOption(db, actor, keju, { priceDelta: 6000, isDefault: true, maxQty: 1 }, { canChangePrice: true });
    await moveOption(db, actor, keju, "up");
    const expected = [
      ["B Sambal", 0, false, 1],
      ["B Keju", 6000, true, 1],
      ["B Kecap", 0, false, 1],
    ];
    expect(await options(nasi, `${name} Pilihan`)).toEqual(expected);
    expect(await options(mie, `${name} Pilihan`)).toEqual(expected);

    // Taking a choice out is per item (ADR-056): Nasi keeps Kecap.
    const kecapOnMie = (await groupOf(mie, `${name} Pilihan`)).options.find((o) => o.childName === "B Kecap")!;
    await removeOption(db, actor, kecapOnMie.id);
    expect((await options(mie, `${name} Pilihan`)).map((o) => o[0])).toEqual(["B Sambal", "B Keju"]);
    expect((await options(nasi, `${name} Pilihan`)).map((o) => o[0])).toEqual(["B Sambal", "B Keju", "B Kecap"]);
  });

  it("takes a choice out of one item even when a copy's choice is on a past order, and says so when its own is", async () => {
    const { nasi, mie, name } = await sharedSaus("H");
    const store = await db.insertInto("stores").values({ merchant_id: actor.merchantId, code: "H1", name: "H Tebet" }).returning("id").executeTakeFirstOrThrow();
    const sambalOnMie = (await groupOf(mie, name)).options.find((o) => o.childName === "H Sambal")!;
    const order = await db
      .insertInto("orders")
      .values({ merchant_id: actor.merchantId, store_id: store.id, channel: "takeaway", business_date: "2026-10-17", rounding_mode: "none", order_no: "H-1", subtotal: 22000, grand_total: 22000, status: "completed", payment_status: "paid" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const line = await db
      .insertInto("order_items")
      .values({ order_id: order.id, dish_id: mie, name_snapshot: "H Mie", unit_price: 22000, qty: 1, line_total: 22000 })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("order_items")
      .values({ order_id: order.id, parent_order_item_id: line.id, depth: 1, dish_id: sambalOnMie.childDishId, customization_option_id: sambalOnMie.id, name_snapshot: "H Sambal", unit_price: 0, qty: 1, line_total: 0 })
      .execute();
    // A store price on the copy's option survives an edit made from the other item.
    await db.insertInto("option_price_overrides").values({ option_id: sambalOnMie.id, store_id: store.id, channel: null, price_delta: 1000 }).execute();

    const sambalOnNasi = (await groupOf(nasi, name)).options.find((o) => o.childName === "H Sambal")!;
    await removeOption(db, actor, sambalOnNasi.id);
    expect((await options(nasi, name)).map((o) => o[0])).toEqual(["H Kecap"]);
    expect((await options(mie, name)).map((o) => o[0])).toEqual(["H Sambal", "H Kecap"]);
    expect(await db.selectFrom("option_price_overrides").select("price_delta").where("option_id", "=", sambalOnMie.id).execute()).toHaveLength(1);

    const refused = removeOption(db, actor, sambalOnMie.id);
    await expect(refused).rejects.toThrow(MenuError);
    await expect(refused).rejects.toThrow("sudah ada di pesanan lama");
  });

  it("refuses a diverged family instead of letting one item's price overwrite another's (review of #180)", async () => {
    const { nasi, mie, saus, name } = await sharedSaus("L");
    await addOption(db, actor, saus, { newModifier: { name: "L Keju", basePrice: 0 } }, { priceDelta: 5000, isDefault: false, maxQty: 1 });
    // Removal is per item, so Nasi can be left without Keju while Mie still offers it at 5000.
    const kejuOnNasi = (await groupOf(nasi, name)).options.find((o) => o.childName === "L Keju")!;
    await removeOption(db, actor, kejuOnNasi.id);
    // Re-adding it on Nasi at a different price must not be fanned over Mie, which still says 5000.
    await expect(
      addOption(db, actor, saus, { existingDishId: kejuOnNasi.childDishId }, { priceDelta: 3000, isDefault: false, maxQty: 1 }),
    ).rejects.toThrow("Pilihan ini sudah ada di L Mie dengan harga lain");
    expect((await groupOf(nasi, name)).options.find((o) => o.childName === "L Keju")).toBeUndefined();
    expect((await groupOf(mie, name)).options.find((o) => o.childName === "L Keju")!.priceDelta).toBe(5000);

    // A staff member without menu.price cannot move a sibling's price by saving an unchanged option.
    const kejuOnMie = (await groupOf(mie, name)).options.find((o) => o.childName === "L Keju")!;
    await expect(
      updateOption(db, actor, kejuOnMie.id, { priceDelta: 9000, isDefault: false, maxQty: 1 }, { canChangePrice: false }),
    ).rejects.toThrow(/izin mengubah harga/);
    expect((await groupOf(mie, name)).options.find((o) => o.childName === "L Keju")!.priceDelta).toBe(5000);

    // With permission the fan-out still works: every copy moves to the new price together.
    await updateOption(db, actor, kejuOnMie.id, { priceDelta: 7000, isDefault: false, maxQty: 1 }, { canChangePrice: true });
    expect((await groupOf(mie, name)).options.find((o) => o.childName === "L Keju")!.priceDelta).toBe(7000);
  });

  it("brings a family that disagrees back to one price, but only from an account that may change prices", async () => {
    const { nasi, mie, saus, name } = await sharedSaus("P");
    await addOption(db, actor, saus, { newModifier: { name: "P Keju", basePrice: 0 } }, { priceDelta: 5000, isDefault: false, maxQty: 1 });
    const kejuOn = async (dish: string) => (await groupOf(dish, name)).options.find((o) => o.childName === "P Keju")!;
    const prices = async () => [(await kejuOn(nasi)).priceDelta, (await kejuOn(mie)).priceDelta];
    // Hermes's probe state, reached anyway (an old container's write): Nasi 3000, Mie 5000. Nasi's
    // option is on a past order, so removing and re-adding it is no way out.
    await db.updateTable("customization_options").set({ price_delta: 3000 }).where("id", "=", (await kejuOn(nasi)).id).execute();

    // Without menu.price, saving Mie's option unchanged would move Nasi to 5000: refused, saying what to do.
    const refused = updateOption(db, actor, (await kejuOn(mie)).id, { priceDelta: 5000, isDefault: false, maxQty: 2 }, { canChangePrice: false });
    await expect(refused).rejects.toThrow("Harga pilihan ini berbeda di P Nasi");
    await expect(refused).rejects.toThrow("Minta akun yang boleh mengubah harga");
    await expect(updateOption(db, actor, (await kejuOn(nasi)).id, { priceDelta: 3000, isDefault: false, maxQty: 1 }, { canChangePrice: false })).rejects.toThrow("berbeda di P Mie");
    expect(await prices()).toEqual([3000, 5000]);

    // With menu.price, one save from either item writes one price to every copy.
    await updateOption(db, actor, (await kejuOn(mie)).id, { priceDelta: 4000, isDefault: false, maxQty: 2 }, { canChangePrice: true });
    expect(await prices()).toEqual([4000, 4000]);
    expect([(await kejuOn(nasi)).maxQty, (await kejuOn(mie)).maxQty]).toEqual([2, 2]);
    const trail = await db.selectFrom("settings_audit_log").select("new_value").where("record_id", "=", (await kejuOn(mie)).id).orderBy("created_at", "desc").executeTakeFirstOrThrow();
    const written = typeof trail.new_value === "string" ? JSON.parse(trail.new_value) : trail.new_value;
    expect((written as { alignedFrom?: unknown }).alignedFrom).toEqual([{ id: (await kejuOn(nasi)).id, priceDelta: 3000 }]);

    // Once they agree, an unchanged save without menu.price goes through, and a price change does not.
    await updateOption(db, actor, (await kejuOn(nasi)).id, { priceDelta: 4000, isDefault: false, maxQty: 1 }, { canChangePrice: false });
    await expect(updateOption(db, actor, (await kejuOn(nasi)).id, { priceDelta: 4500, isDefault: false, maxQty: 1 }, { canChangePrice: false })).rejects.toThrow(/izin/);
    expect(await prices()).toEqual([4000, 4000]);
  });

  it("counts only the options guests can see when guarding a required group", async () => {
    const { nasi, mie, saus, name } = await sharedSaus("Q");
    const onNasi = (await groupOf(nasi, name)).options;
    const kecap = onNasi.find((o) => o.childName === "Q Kecap")!;
    await addOption(db, actor, saus, { newModifier: { name: "Q Keju", basePrice: 0 } }, { priceDelta: 0, isDefault: false, maxQty: 1 });
    const keju = (await groupOf(nasi, name)).options.find((o) => o.childName === "Q Keju")!;
    // Keju's dish is switched off: guests see two options on each item, so "wajib pilih 3" would hide both items.
    await db.updateTable("dishes").set({ is_active: false }).where("id", "=", keju.childDishId).execute();
    await expect(updateGroup(db, actor, saus, { name, minSelect: 3, maxSelect: 3 })).rejects.toThrow("Q Nasi (2 pilihan), Q Mie (2 pilihan)");
    // Removing the hidden option changes nothing guests see, so it is allowed even at the limit.
    await updateGroup(db, actor, saus, { name, minSelect: 2, maxSelect: 2 });
    await removeOption(db, actor, keju.id);
    // Removing a visible one would leave Nasi with one of the two it requires.
    await expect(removeOption(db, actor, kecap.id)).rejects.toThrow("wajib dipilih 2");
    expect((await groupOf(mie, name)).options).toHaveLength(3);
  });

  it("keeps saving a new required group's name while it has no options yet", async () => {
    const dish = await createDish(db, actor, item("N Teh"), [category]);
    const group = await service.createGroup(db, actor, dish, { name: "N Gula", minSelect: 1, maxSelect: 1 });
    await updateGroup(db, actor, group, { name: "N Level gula", minSelect: 1, maxSelect: 1 });
    expect((await groupOf(dish, "N Level gula")).minSelect).toBe(1);
  });

  it("refuses a rule that a copy cannot satisfy, and removing a required group's last option", async () => {
    const { nasi, mie, name } = await sharedSaus("M");
    // Mie loses Kecap, so it holds one option while Nasi holds two.
    const kecapOnMie = (await groupOf(mie, name)).options.find((o) => o.childName === "M Kecap")!;
    await removeOption(db, actor, kecapOnMie.id);
    // Raising the rule to 2 would make Mie unsellable, so it is refused and nothing is written.
    await expect(updateGroup(db, actor, (await groupOf(nasi, name)).id, { name, minSelect: 2, maxSelect: 2 })).rejects.toThrow(/lebih sedikit pilihan/);
    expect(await groupOf(mie, name)).toMatchObject({ minSelect: 1, maxSelect: 1 });
    // An optional rule is always fine.
    await updateGroup(db, actor, (await groupOf(nasi, name)).id, { name, minSelect: 0, maxSelect: 2 });
    expect(await groupOf(mie, name)).toMatchObject({ minSelect: 0, maxSelect: 2 });

    // Back to required, then the last option of a required group cannot be removed.
    await updateGroup(db, actor, (await groupOf(nasi, name)).id, { name, minSelect: 1, maxSelect: 2 });
    const sambalOnMie = (await groupOf(mie, name)).options.find((o) => o.childName === "M Sambal")!;
    await expect(removeOption(db, actor, sambalOnMie.id)).rejects.toThrow(/wajib dipilih/);
    expect((await groupOf(mie, name)).options).toHaveLength(1);
  });

  it("takes a deleted item's groups out of their shared group and clears one left on one item", async () => {
    const { nasi, mie, name } = await sharedSaus("I");
    await deleteDish(db, actor, nasi);
    const left = await db.selectFrom("customization_groups").select("shared_group_id").where("merchant_id", "=", actor.merchantId).where("parent_dish_id", "=", mie).execute();
    expect(left.map((g) => g.shared_group_id)).toEqual([null]);
    // An edit on Mie no longer reaches anything of the deleted item.
    await updateGroup(db, actor, (await groupOf(mie, name)).id, { name: `${name} Baru`, minSelect: 1, maxSelect: 1 });
    expect(await db.selectFrom("customization_groups").select("id").where("parent_dish_id", "=", nasi).where("name", "=", `${name} Baru`).execute()).toEqual([]);
  });

  it("lets two staff edit two copies of one shared group at once without a deadlock or a duplicate order", async () => {
    const second = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    try {
      for (let run = 0; run < 5; run++) {
        const { nasi, mie, saus, copy, name } = await sharedSaus(`J${run}`);
        await Promise.all([
          updateGroup(db, actor, saus, { name, minSelect: 1, maxSelect: 1 }),
          updateGroup(second, actor, copy, { name, minSelect: 0, maxSelect: 1 }),
        ]);
        const onNasi = (await groupOf(nasi, name)).options;
        const onMie = (await groupOf(mie, name)).options;
        await Promise.all([moveOption(db, actor, onNasi[1].id, "up"), moveOption(second, actor, onMie[0].id, "down")]);
        await Promise.all([
          addOption(db, actor, saus, { newModifier: { name: `J${run} Mayo`, basePrice: 0 } }, { priceDelta: 0, isDefault: false, maxQty: 1 }),
          addOption(second, actor, copy, { newModifier: { name: `J${run} Keju`, basePrice: 0 } }, { priceDelta: 0, isDefault: false, maxQty: 1 }),
        ]);
        for (const groupId of [saus, copy]) {
          const orders = await db.selectFrom("customization_options").select("sort_order").where("group_id", "=", groupId).orderBy("sort_order").execute();
          expect(orders.map((o) => o.sort_order)).toEqual([0, 1, 2, 3]);
        }
      }
    } finally {
      await second.destroy();
    }
  });

  it("never puts a second member of a shared group on an item, even when its copy's store prices differ", async () => {
    const { mie, saus, copy, name } = await sharedSaus("K");
    const sambal = (await db.selectFrom("customization_options").select("id").where("group_id", "=", copy).orderBy("sort_order").executeTakeFirstOrThrow()).id;
    await db.insertInto("option_price_overrides").values({ option_id: sambal, store_id: null, channel: "delivery", price_delta: 2000 }).execute();
    // The picker leaves the shared group out for Mie, and the copy refuses it the same way.
    const offered = (await listReusableGroups(db, actor.merchantId)).filter((g) => g.name === name);
    expect(offered.every((g) => g.presentOn.includes(mie))).toBe(true);
    await expect(copyGroupsToDish(db, actor, mie, [saus], { canChangePrice: true })).rejects.toThrow(`Item ini sudah punya grup ${name}`);
  });

  it("stops syncing a copy that left, and clears a shared group left on one item", async () => {
    const { nasi, mie, copy, name } = await sharedSaus("C");
    await leaveSharedGroup(db, actor, copy);
    await updateGroup(db, actor, copy, { name: `${name} Mie`, minSelect: 1, maxSelect: 1 });
    expect((await groupOf(nasi, name)).sharedWith).toEqual([]);
    expect((await getDishDetail(db, actor.merchantId, nasi))!.groups.map((g) => g.name)).toEqual([name]);
    expect((await groupOf(mie, `${name} Mie`)).sharedWith).toEqual([]);
    const rows = await db.selectFrom("customization_groups").select("shared_group_id").where("name", "like", `${name}%`).execute();
    expect(rows.map((r) => r.shared_group_id)).toEqual([null, null]);
  });

  it("deletes a group from one item only", async () => {
    const { nasi, mie, copy, name } = await sharedSaus("D");
    await deleteGroup(db, actor, copy);
    expect((await getDishDetail(db, actor.merchantId, mie))!.groups).toEqual([]);
    expect((await groupOf(nasi, name)).sharedWith).toEqual([]);
    expect((await groupOf(nasi, name)).options).toHaveLength(2);
  });

  it("never touches another merchant's group, even one given the same shared id", async () => {
    const { saus, name } = await sharedSaus("E");
    const family = (await db.selectFrom("customization_groups").select("shared_group_id").where("id", "=", saus).executeTakeFirstOrThrow()).shared_group_id;
    const theirs = await createDish(db, other, item("E Theirs"), []);
    const theirGroup = await service.createGroup(db, other, theirs, { name, minSelect: 1, maxSelect: 1 });
    await db.updateTable("customization_groups").set({ shared_group_id: family }).where("id", "=", theirGroup).execute();

    await updateGroup(db, actor, saus, { name: `${name} Baru`, minSelect: 0, maxSelect: 1 });
    expect((await getDishDetail(db, other.merchantId, theirs))!.groups[0]).toMatchObject({ name, minSelect: 1, sharedWith: [] });

    // The two edits that detach or destroy a family refuse another merchant's group outright.
    await expect(deleteGroup(db, other, saus)).rejects.toThrow("Grup kustomisasi tidak ditemukan.");
    await expect(leaveSharedGroup(db, other, saus)).rejects.toThrow("Grup kustomisasi tidak ditemukan.");
    await expect(deleteGroup(db, actor, theirGroup)).rejects.toThrow("Grup kustomisasi tidak ditemukan.");
    await expect(leaveSharedGroup(db, actor, theirGroup)).rejects.toThrow("Grup kustomisasi tidak ditemukan.");
    expect(await db.selectFrom("customization_groups").select("shared_group_id").where("id", "in", [saus, theirGroup]).execute()).toEqual([
      { shared_group_id: family },
      { shared_group_id: family },
    ]);
  });

  it("reaches a copy linked while a rule edit waited for the family's locks", async () => {
    const { saus, copy, name } = await sharedSaus("W");
    const family = (await db.selectFrom("customization_groups").select("shared_group_id").where("id", "=", saus).executeTakeFirstOrThrow()).shared_group_id;
    const kwetiau = await createDish(db, actor, item("W Kwetiau"), [category]);
    const linker = new Client({ connectionString: testDatabaseUrl });
    await linker.connect();
    try {
      // A copy being linked holds the source group, as copyGroups does.
      await linker.query("BEGIN");
      await linker.query("SELECT id FROM customization_groups WHERE id = $1 FOR UPDATE", [saus]);
      const edit = updateGroup(db, actor, copy, { name: `${name} Baru`, minSelect: 0, maxSelect: 1 });
      for (let i = 0; ; i++) {
        const waiting = await linker.query("select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'");
        if (waiting.rows[0].n > 0) break;
        if (i > 200) throw new Error("the edit never waited");
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      const added = await linker.query(
        "INSERT INTO customization_groups (merchant_id, parent_dish_id, name, min_select, max_select, sort_order, shared_group_id) VALUES ($1, $2, $3, 1, 1, 0, $4) RETURNING id",
        [actor.merchantId, kwetiau, name, family],
      );
      await linker.query("COMMIT");
      await edit;
      const rows = await db.selectFrom("customization_groups").select(["id", "name"]).where("shared_group_id", "=", family!).execute();
      expect(rows.map((r) => r.name)).toEqual([`${name} Baru`, `${name} Baru`, `${name} Baru`]);
      expect(rows.map((r) => r.id)).toContain(added.rows[0].id);
    } finally {
      await linker.end();
    }
  });

  it("keeps the ESB flattening right: copies carry the POS codes, and a new unmapped option stops the push", async () => {
    const { nasi, mie, saus, copy, name } = await sharedSaus("F");
    const store = await db.insertInto("stores").values({ merchant_id: actor.merchantId, code: "F01", name: "Tebet" }).returning("id").executeTakeFirstOrThrow();
    const pos = await db.insertInto("integrations").values({ merchant_id: actor.merchantId, provider_code: "esb", status: "active", store_id: null }).returning("id").executeTakeFirstOrThrow();
    // A second merchant's mapping of an unrelated id must never be copied in.
    const theirPos = await db.insertInto("integrations").values({ merchant_id: other.merchantId, provider_code: "esb", status: "active", store_id: null }).returning("id").executeTakeFirstOrThrow();

    // Only this test's items reach the POS menu.
    await db.updateTable("dishes").set({ is_active: false }).where("merchant_id", "=", actor.merchantId).where("kind", "=", "item").where("id", "not in", [nasi, mie]).execute();
    const sourceOptions = (await groupOf(nasi, name)).options;
    await db
      .insertInto("external_mappings")
      .values([
        { integration_id: pos.id, entity_type: "dish", entity_id: nasi, external_code: "NG01" },
        { integration_id: pos.id, entity_type: "dish", entity_id: mie, external_code: "MG01" },
        ...sourceOptions.map((o, i) => ({ integration_id: pos.id, entity_type: "customization_option", entity_id: o.id, external_code: `SAUS${i}`, send_as: "extra" })),
        { integration_id: theirPos.id, entity_type: "customization_option", entity_id: sourceOptions[0].id, external_code: "THEIRS" },
      ])
      .execute();

    // Mie's copy was made before the codes existed and is dropped here; a copy made now carries them.
    const kwetiau = await createDish(db, actor, item("F Kwetiau"), [category]);
    await copyGroupsToDish(db, actor, kwetiau, [saus], { canChangePrice: true });
    await db.insertInto("external_mappings").values({ integration_id: pos.id, entity_type: "dish", entity_id: kwetiau, external_code: "KW01" }).execute();
    await db.deleteFrom("customization_groups").where("id", "=", copy).execute();

    const flat = flattenMenu(await loadPosMenu(db, actor.merchantId, store.id), await loadPosMappings(db, pos.id));
    const codes = (code: string) => flat.items.find((i) => i.code === code)!.groups.map((g) => [g.name, g.minSelect, g.maxSelect, g.options.map((o) => o.code)]);
    expect(codes("NG01")).toEqual([[name, 1, 1, ["SAUS0", "SAUS1"]]]);
    expect(codes("KW01")).toEqual(codes("NG01"));
    const copied = await db
      .selectFrom("external_mappings")
      .select("integration_id")
      .where("entity_type", "=", "customization_option")
      .where("entity_id", "in", (await groupOf(kwetiau, name)).options.map((o) => o.id))
      .execute();
    expect(copied.map((m) => m.integration_id)).toEqual([pos.id, pos.id]);

    // A rule edit on one copy reaches every flattened item.
    await updateGroup(db, actor, (await groupOf(kwetiau, name)).id, { name, minSelect: 0, maxSelect: 2 });
    const after = flattenMenu(await loadPosMenu(db, actor.merchantId, store.id), await loadPosMappings(db, pos.id));
    for (const code of ["NG01", "KW01"]) {
      expect(after.items.find((i) => i.code === code)!.groups.map((g) => [g.minSelect, g.maxSelect])).toEqual([[0, 2]]);
    }

    // An option added to the shared group has no POS code yet on any item: the push names it rather than sending a menu without it.
    await addOption(db, actor, saus, { newModifier: { name: "F Keju", basePrice: 0 } }, { priceDelta: 5000, isDefault: false, maxQty: 1 });
    const menu = await loadPosMenu(db, actor.merchantId, store.id);
    const mappings = await loadPosMappings(db, pos.id);
    expect(() => flattenMenu(menu, mappings)).toThrow(PosMappingError);
    try {
      flattenMenu(menu, mappings);
    } catch (error) {
      expect((error as InstanceType<typeof PosMappingError>).missing.filter((m) => m.includes("F Keju"))).toHaveLength(2);
    }
  });
});
