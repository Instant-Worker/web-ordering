import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { contrast } from "@/lib/brand/palette";
import { TAG_COLORS, TAG_PALETTE } from "@/lib/menu/tag-palette";
import { filterByTag, tagName, tagsOf } from "@/lib/ordering/tags";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import type { MenuItem, MenuSnapshot } from "@/types/ordering";

vi.mock("server-only", () => ({}));

const tags = await import("@/server/menu/tags");
const service = await import("@/server/menu/service");
const config = await import("@/server/stores/config");
const { loadMenuSnapshot } = await import("@/server/order/menu");

describe("label palette", () => {
  it("keeps every label's text at WCAG AA on its background", () => {
    for (const color of TAG_COLORS) {
      expect(contrast(TAG_PALETTE[color].text, TAG_PALETTE[color].background), color).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("matches the colours the database accepts", async () => {
    const { readFile } = await import("node:fs/promises");
    const sql = await readFile(path.join(process.cwd(), "db/migrations/0035_menu_tags.sql"), "utf8");
    const allowed = /color IN \(([^)]*)\)/.exec(sql)?.[1].match(/'([a-z]+)'/g)?.map((v) => v.slice(1, -1));
    expect(allowed).toEqual([...TAG_COLORS]);
  });
});

describe("parseTagInput", () => {
  it("trims and accepts a label with or without an English name", () => {
    expect(tags.parseTagInput({ name: "  Best   Seller ", nameEn: "", color: "red" })).toEqual({
      ok: true,
      value: { name: "Best Seller", nameEn: null, color: "red" },
    });
    expect(tags.parseTagInput({ name: "Pedas", nameEn: " Spicy ", color: "orange" })).toEqual({
      ok: true,
      value: { name: "Pedas", nameEn: "Spicy", color: "orange" },
    });
  });

  it("refuses an empty or long name and a colour outside the palette", () => {
    expect(tags.parseTagInput({ name: " ", nameEn: "", color: "red" })).toEqual({ ok: false, error: "Nama label wajib diisi." });
    expect(tags.parseTagInput({ name: "x".repeat(25), nameEn: "", color: "red" })).toMatchObject({ ok: false, error: expect.stringMatching(/24/) });
    expect(tags.parseTagInput({ name: "Pedas", nameEn: "y".repeat(25), color: "red" })).toMatchObject({ ok: false, error: expect.stringMatching(/Inggris/) });
    expect(tags.parseTagInput({ name: "Pedas", nameEn: "", color: "#ff0000" })).toEqual({ ok: false, error: "Pilih warna label." });
  });
});

describe("guest label helpers", () => {
  const item = (id: string, tagIds?: string[]) => ({ id, tagIds }) as Pick<MenuItem, "tagIds"> & { id: string };
  const items = [item("a", ["pedas"]), item("b", ["pedas", "baru"]), item("c", []), item("d")];

  it("filters to dishes with the chosen label, or every dish without one", () => {
    expect(filterByTag(items, "pedas").map((i) => i.id)).toEqual(["a", "b"]);
    expect(filterByTag(items, "baru").map((i) => i.id)).toEqual(["b"]);
    expect(filterByTag(items, null).map((i) => i.id)).toEqual(["a", "b", "c", "d"]);
    expect(filterByTag(items, "gone")).toEqual([]);
  });

  it("names a label in the guest's language and orders a dish's labels like the menu", () => {
    const pedas = { id: "pedas", name: "Pedas", nameEn: "Spicy", color: "red" as const };
    const baru = { id: "baru", name: "Baru", nameEn: null, color: "green" as const };
    expect(tagName(pedas, "id")).toBe("Pedas");
    expect(tagName(pedas, "en")).toBe("Spicy");
    expect(tagName(baru, "en")).toBe("Baru");
    const menu = { tags: [baru, pedas] } as MenuSnapshot;
    expect(tagsOf(menu, { tagIds: ["pedas", "baru"] } as MenuItem).map((t) => t.id)).toEqual(["baru", "pedas"]);
    expect(tagsOf(menu, {} as MenuItem)).toEqual([]);
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("dish labels against PostgreSQL", () => {
  let db: Kysely<DB>;
  let owner: { merchantId: string; membershipId: string | null };
  let other: { merchantId: string; membershipId: string | null };
  let tebet: string;
  const dish: Record<string, string> = {};
  let otherDish: string;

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
        { name: "Nostro", slug: "nostro", status: "active" },
        { name: "Lain", slug: "lain", status: "active" },
      ])
      .returning("id")
      .execute();
    await db.insertInto("merchant_settings").values([{ merchant_id: a.id }, { merchant_id: b.id }]).execute();
    owner = { merchantId: a.id, membershipId: null };
    other = { merchantId: b.id, membershipId: null };
    tebet = await config.createStore(db, owner, config.parseStoreInput({ code: "TBT", name: "Tebet", address: "", phone: "", timezone: "", isActive: true }));
    const makanan = await service.createCategory(db, owner, "Makanan");
    const kopi = await service.createCategory(db, owner, "Kopi");
    const add = async (merchant: typeof owner, name: string, price: number, categoryIds: string[], kind: "item" | "modifier" = "item") =>
      service.createDish(db, merchant, { name, description: null, kind, basePrice: price, sku: null, plu: null, isActive: true }, categoryIds);
    dish["Nasi Goreng Kampung"] = await add(owner, "Nasi Goreng Kampung", 42000, [makanan]);
    dish["Mie Nyemek"] = await add(owner, "Mie Nyemek", 38000, [makanan]);
    dish["Kopi Susu Nostro"] = await add(owner, "Kopi Susu Nostro", 25000, [kopi]);
    dish["Iga Bakar"] = await add(owner, "Iga Bakar", 98000, [makanan]);
    dish["Extra Shot"] = await add(owner, "Extra Shot", 8000, [], "modifier");
    otherDish = await add(other, "Soto Betawi", 35000, [await service.createCategory(db, other, "Kuah")]);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("creates, edits, orders and deletes labels, and refuses a duplicate name", async () => {
    const best = await tags.createTag(db, owner, { name: "Best Seller", nameEn: null, color: "red" });
    const pedas = await tags.createTag(db, owner, { name: "Pedas", nameEn: "Spicy", color: "orange" });
    const baru = await tags.createTag(db, owner, { name: "Baru", nameEn: "New", color: "green" });
    expect((await tags.listTags(db, owner.merchantId)).map((t) => t.name)).toEqual(["Best Seller", "Pedas", "Baru"]);

    await tags.updateTag(db, owner, pedas, { name: "Pedas", nameEn: "Hot", color: "purple" });
    await tags.moveTag(db, owner, baru, "up");
    const listed = await tags.listTags(db, owner.merchantId);
    expect(listed.map((t) => [t.name, t.nameEn, t.color])).toEqual([
      ["Best Seller", null, "red"],
      ["Baru", "New", "green"],
      ["Pedas", "Hot", "purple"],
    ]);

    await expect(tags.createTag(db, owner, { name: "best seller", nameEn: null, color: "blue" })).rejects.toThrow(/Sudah ada label/);
    await expect(tags.updateTag(db, owner, baru, { name: "PEDAS", nameEn: null, color: "blue" })).rejects.toThrow(/Sudah ada label/);
    // Another merchant may use the same name.
    const otherBest = await tags.createTag(db, other, { name: "Best Seller", nameEn: null, color: "blue" });

    // Every change is audited with what it was and what it became.
    const audit = await db
      .selectFrom("settings_audit_log")
      .select(["old_value", "new_value"])
      .where("table_name", "=", "menu_tags")
      .where("record_id", "=", pedas)
      .orderBy("id")
      .execute();
    expect(audit.map((row) => [row.old_value, row.new_value])).toEqual([
      [null, { name: "Pedas", nameEn: "Spicy", color: "orange" }],
      [{ name: "Pedas", nameEn: "Spicy", color: "orange" }, { name: "Pedas", nameEn: "Hot", color: "purple" }],
    ]);

    await tags.deleteTag(db, owner, best);
    expect((await tags.listTags(db, owner.merchantId)).map((t) => t.name)).toEqual(["Baru", "Pedas"]);
    await tags.deleteTag(db, other, otherBest);
  });

  it("keeps labels inside their merchant", async () => {
    const [pedas] = (await tags.listTags(db, owner.merchantId)).filter((t) => t.name === "Pedas");
    const lain = await tags.createTag(db, other, { name: "Kuah", nameEn: null, color: "blue" });

    await expect(tags.setDishTags(db, owner, dish["Mie Nyemek"], [lain])).rejects.toThrow(/Label tidak ditemukan/);
    await expect(tags.setDishTags(db, other, otherDish, [pedas.id])).rejects.toThrow(/Label tidak ditemukan/);
    await expect(tags.setDishTags(db, other, dish["Mie Nyemek"], [lain])).rejects.toThrow(/Item menu tidak ditemukan/);
    await expect(tags.updateTag(db, other, pedas.id, { name: "Diambil", nameEn: null, color: "red" })).rejects.toThrow(/Label tidak ditemukan/);
    await expect(tags.deleteTag(db, other, pedas.id)).rejects.toThrow(/Label tidak ditemukan/);
    await expect(tags.moveTag(db, other, pedas.id, "up")).rejects.toThrow(/Label tidak ditemukan/);
    expect((await tags.listTags(db, other.merchantId)).map((t) => t.name)).toEqual(["Kuah"]);

    // The database refuses it too, whatever the application sends.
    await expect(
      db.insertInto("dish_tags").values({ merchant_id: owner.merchantId, dish_id: dish["Mie Nyemek"], tag_id: lain }).execute(),
    ).rejects.toThrow(/foreign key/);
    await expect(
      db.insertInto("dish_tags").values({ merchant_id: other.merchantId, dish_id: dish["Mie Nyemek"], tag_id: lain }).execute(),
    ).rejects.toThrow(/foreign key/);
    expect(await tags.getDishTagIds(db, owner.merchantId, dish["Mie Nyemek"])).toEqual([]);
  });

  it("puts up to three labels on a menu dish", async () => {
    const all = await tags.listTags(db, owner.merchantId);
    const id = (name: string) => all.find((t) => t.name === name)!.id;
    const best = await tags.createTag(db, owner, { name: "Best Seller", nameEn: null, color: "red" });
    const vegan = await tags.createTag(db, owner, { name: "Vegetarian", nameEn: null, color: "green" });

    await tags.setDishTags(db, owner, dish["Nasi Goreng Kampung"], [id("Pedas"), best]);
    // Shown in the merchant's label order, not the order they were ticked.
    expect(await tags.getDishTagIds(db, owner.merchantId, dish["Nasi Goreng Kampung"])).toEqual([id("Pedas"), best]);
    await tags.moveTag(db, owner, best, "up");
    await tags.moveTag(db, owner, best, "up");
    expect(await tags.getDishTagIds(db, owner.merchantId, dish["Nasi Goreng Kampung"])).toEqual([best, id("Pedas")]);

    await expect(tags.setDishTags(db, owner, dish["Mie Nyemek"], [id("Baru"), id("Pedas"), best, vegan])).rejects.toThrow(/Paling banyak 3/);
    await expect(tags.setDishTags(db, owner, dish["Mie Nyemek"], [best, best])).rejects.toThrow(/Label tidak ditemukan/);
    await expect(tags.setDishTags(db, owner, dish["Extra Shot"], [best])).rejects.toThrow(/bukan pilihan seperti topping/);
    await expect(tags.setDishTags(db, owner, "not-a-uuid", [best])).rejects.toThrow(/Item menu tidak ditemukan/);

    await tags.setDishTags(db, owner, dish["Mie Nyemek"], [id("Pedas"), id("Baru"), best]);
    await tags.setDishTags(db, owner, dish["Kopi Susu Nostro"], [best]);
    const listed = await tags.listTags(db, owner.merchantId);
    expect(listed.find((t) => t.id === best)!.dishes.map((d) => [d.name, d.shown])).toEqual([
      ["Kopi Susu Nostro", true],
      ["Mie Nyemek", true],
      ["Nasi Goreng Kampung", true],
    ]);
    expect(listed.find((t) => t.id === vegan)!.dishes).toEqual([]);

    // Clearing works, and deleting a label takes it off its dishes.
    await tags.setDishTags(db, owner, dish["Kopi Susu Nostro"], []);
    expect(await tags.getDishTagIds(db, owner.merchantId, dish["Kopi Susu Nostro"])).toEqual([]);
    await tags.deleteTag(db, owner, id("Baru"));
    expect(await tags.getDishTagIds(db, owner.merchantId, dish["Mie Nyemek"])).toEqual([best, id("Pedas")]);
  });

  it("gives guests each dish's labels and only labels a shown dish carries", async () => {
    const all = await tags.listTags(db, owner.merchantId);
    const id = (name: string) => all.find((t) => t.name === name)!.id;
    const menu = await loadMenuSnapshot(db, owner.merchantId, tebet, "takeaway");
    const byName = new Map(menu.menuItems.map((item) => [item.name, item.tagIds]));
    expect(byName.get("Nasi Goreng Kampung")).toEqual([id("Best Seller"), id("Pedas")]);
    expect(byName.get("Mie Nyemek")).toEqual([id("Best Seller"), id("Pedas")]);
    expect(byName.get("Iga Bakar")).toEqual([]);
    // Vegetarian is on no dish, so guests are not offered it.
    expect(menu.tags).toEqual([
      { id: id("Best Seller"), name: "Best Seller", nameEn: null, color: "red" },
      { id: id("Pedas"), name: "Pedas", nameEn: "Hot", color: "purple" },
    ]);
    expect(filterByTag(menu.menuItems, id("Pedas")).map((item) => item.name)).toEqual(["Nasi Goreng Kampung", "Mie Nyemek"]);

    // A store that hides sold-out dishes hides a label whose dishes are all sold out there.
    await db.insertInto("store_settings").values({ store_id: tebet, sold_out_display: "hide" }).execute();
    await db
      .insertInto("store_dish_prices")
      .values({ store_id: tebet, dish_id: dish["Mie Nyemek"], channel: "takeaway", price: null, is_available: false })
      .execute();
    const hidden = await loadMenuSnapshot(db, owner.merchantId, tebet, "takeaway");
    expect(hidden.menuItems.map((item) => item.name)).not.toContain("Mie Nyemek");
    expect(hidden.tags?.map((t) => t.name)).toEqual(["Best Seller", "Pedas"]);
    await db
      .insertInto("store_dish_prices")
      .values({ store_id: tebet, dish_id: dish["Nasi Goreng Kampung"], channel: "takeaway", price: null, is_available: false })
      .execute();
    expect((await loadMenuSnapshot(db, owner.merchantId, tebet, "takeaway")).tags).toEqual([]);
    // Shown greyed out instead, the dishes keep their labels and so does the filter.
    await db.updateTable("store_settings").set({ sold_out_display: "show_disabled" }).where("store_id", "=", tebet).execute();
    expect((await loadMenuSnapshot(db, owner.merchantId, tebet, "takeaway")).tags?.map((t) => t.name)).toEqual(["Best Seller", "Pedas"]);

    // A label whose only dishes are off the menu disappears with them.
    await service.updateDish(
      db,
      owner,
      dish["Mie Nyemek"],
      { name: "Mie Nyemek", description: null, kind: "item", basePrice: 38000, sku: null, plu: null, isActive: false },
      [],
      { canChangePrice: false },
    );
    await service.updateDish(
      db,
      owner,
      dish["Nasi Goreng Kampung"],
      { name: "Nasi Goreng Kampung", description: null, kind: "item", basePrice: 42000, sku: null, plu: null, isActive: false },
      [],
      { canChangePrice: false },
    );
    const after = await loadMenuSnapshot(db, owner.merchantId, tebet, "takeaway");
    expect(after.tags).toEqual([]);
    // Studio still lists the dishes, marked as not on the menu.
    expect((await tags.listTags(db, owner.merchantId)).find((t) => t.name === "Pedas")!.dishes).toEqual([
      { id: dish["Mie Nyemek"], name: "Mie Nyemek", shown: false },
      { id: dish["Nasi Goreng Kampung"], name: "Nasi Goreng Kampung", shown: false },
    ]);

    // The other merchant's menu never carries this merchant's labels.
    const otherStore = await config.createStore(db, other, config.parseStoreInput({ code: "LN1", name: "Lain", address: "", phone: "", timezone: "", isActive: true }));
    await tags.setDishTags(db, other, otherDish, [(await tags.listTags(db, other.merchantId))[0].id]);
    const otherMenu = await loadMenuSnapshot(db, other.merchantId, otherStore, "takeaway");
    expect(otherMenu.tags?.map((t) => t.name)).toEqual(["Kuah"]);
  });

  describe("at the same time", () => {
    // A second connection holds a lock so two changes interleave the same way on every run.
    let gate: Client;
    const blocked = async () =>
      Number(
        (
          await gate.query<{ n: string }>(
            // Row waits are on a transaction id, which pg_locks lists with no database, so match the backend's.
            "SELECT count(*)::text AS n FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE NOT l.granted AND l.pid <> pg_backend_pid() AND a.datname = current_database()",
          )
        ).rows[0].n,
      );
    const parked = async (count: number, what: string) => {
      for (let i = 0; i < 400; i++) {
        if ((await blocked()) >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`timed out waiting for ${what} to wait on a lock`);
    };

    beforeAll(async () => {
      gate = new Client({ connectionString: testDatabaseUrl });
      await gate.connect();
    });

    afterAll(async () => {
      await gate?.query("ROLLBACK").catch(() => undefined);
      await gate?.end();
    });

    it("numbers the first labels of a new merchant one after another", async () => {
      const [fresh] = await db.insertInto("merchants").values({ name: "Kopi Baru", slug: "kopi-baru", status: "active" }).returning("id").execute();
      await db.insertInto("merchant_settings").values({ merchant_id: fresh.id }).execute();
      const actor = { merchantId: fresh.id, membershipId: null };

      // Holding the audit log parks each create after it has picked its sort_order and inserted its label.
      await gate.query("BEGIN");
      await gate.query("LOCK TABLE settings_audit_log IN EXCLUSIVE MODE");
      const first = tags.createTag(db, actor, { name: "Best Seller", nameEn: null, color: "red" });
      await parked(1, "the first create");
      const second = tags.createTag(db, actor, { name: "Pedas", nameEn: null, color: "orange" });
      await parked(2, "the second create");
      await gate.query("COMMIT");
      await Promise.all([first, second]);

      const rows = await db.selectFrom("menu_tags").select(["name", "sort_order"]).where("merchant_id", "=", fresh.id).orderBy("sort_order").execute();
      expect(rows.map((row) => [row.name, row.sort_order])).toEqual([
        ["Best Seller", 0],
        ["Pedas", 1],
      ]);
    });

    it("refuses a label deleted while a dish's labels are being saved", async () => {
      const seasonal = await tags.createTag(db, owner, { name: "Musiman", nameEn: null, color: "blue" });

      await gate.query("BEGIN");
      await gate.query("DELETE FROM menu_tags WHERE merchant_id = $1 AND id = $2", [owner.merchantId, seasonal]);
      const saving = tags.setDishTags(db, owner, dish["Iga Bakar"], [seasonal]);
      const outcome = saving.then(
        () => null,
        (error: unknown) => error,
      );
      await parked(1, "the label save");
      await gate.query("COMMIT");

      const error = await outcome;
      expect(error).toBeInstanceOf(tags.TagError);
      expect((error as Error).message).toBe("Label tidak ditemukan. Muat ulang halaman.");
      expect(await tags.getDishTagIds(db, owner.merchantId, dish["Iga Bakar"])).toEqual([]);
    });
  });
});
