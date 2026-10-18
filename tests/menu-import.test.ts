import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { importMenuDraft } from "@/server/menu/import";
import { getDishDetail, getMenuOverview, type Actor } from "@/server/menu/service";

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const size = {
  name: "Ukuran",
  minSelect: 1,
  maxSelect: 1,
  options: [
    { name: "Regular", priceDelta: 0 },
    { name: "Large", priceDelta: 5000 },
  ],
};

const prices = { canSetPrices: true };

describe.skipIf(!testDatabaseUrl)("menu import against PostgreSQL", () => {
  let db: Kysely<DB>;
  let actor: Actor;

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const merchant = await db.insertInto("merchants").values({ name: "Cafe", slug: "cafe" }).returning("id").executeTakeFirstOrThrow();
    actor = { merchantId: merchant.id, membershipId: null };
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("saves dishes, categories and customizations, and keeps unpriced dishes inactive", async () => {
    const summary = await importMenuDraft(db, actor, {
      dishes: [
        { category: "Kopi", name: "Es Kopi Susu", description: null, price: 25000, groups: [size] },
        { category: "Kopi", name: "Americano", description: "Double shot", price: 22000, groups: [size] },
        { category: "Makanan", name: "Roti Bakar", description: null, price: null, groups: [] },
      ],
    }, prices);
    expect(summary).toEqual({ categories: 2, dishes: 3, withoutPrice: 1, groups: 2 });

    const menu = await getMenuOverview(db, actor.merchantId);
    expect(menu.categories.map((c) => [c.name, c.dishes.map((d) => [d.name, d.basePrice, d.isActive])])).toEqual([
      ["Kopi", [["Es Kopi Susu", 25000, true], ["Americano", 22000, true]]],
      ["Makanan", [["Roti Bakar", 0, false]]],
    ]);
    // "Regular" and "Large" are one modifier each, shared by both coffees.
    expect(menu.modifiers.map((m) => m.name).sort()).toEqual(["Large", "Regular"]);

    const coffee = await getDishDetail(db, actor.merchantId, menu.categories[0].dishes[0].id);
    expect(coffee?.groups[0]).toMatchObject({ name: "Ukuran", minSelect: 1, maxSelect: 1 });
    expect(coffee?.groups[0].options.map((o) => [o.childName, o.priceDelta])).toEqual([
      ["Regular", 0],
      ["Large", 5000],
    ]);
  });

  it("reuses categories and choices by name on a second import", async () => {
    const summary = await importMenuDraft(db, actor, {
      dishes: [{ category: "kopi", name: "Latte", description: null, price: 28000, groups: [size] }],
    }, prices);
    expect(summary.categories).toBe(0);
    const menu = await getMenuOverview(db, actor.merchantId);
    expect(menu.categories.find((c) => c.name === "Kopi")?.dishes.map((d) => d.name)).toContain("Latte");
    expect(menu.modifiers).toHaveLength(2);
    const audit = await db.selectFrom("settings_audit_log").select("table_name").where("table_name", "=", "menu_import").execute();
    expect(audit).toHaveLength(2);
  });

  it("keeps a dish inactive when an option's extra price could not be read", async () => {
    const cheese = { name: "Tambahan", minSelect: 0, maxSelect: 1, options: [{ name: "Keju", priceDelta: null }] };
    const summary = await importMenuDraft(
      db,
      actor,
      { dishes: [{ category: "Makanan", name: "Roti Keju", description: null, price: 18000, groups: [cheese] }] },
      prices,
    );
    expect(summary.withoutPrice).toBe(1);
    const menu = await getMenuOverview(db, actor.merchantId);
    const dish = menu.categories.find((c) => c.name === "Makanan")?.dishes.find((d) => d.name === "Roti Keju");
    expect(dish).toMatchObject({ basePrice: 18000, isActive: false });
  });

  it("saves no prices for staff without the price permission", async () => {
    const summary = await importMenuDraft(
      db,
      actor,
      { dishes: [{ category: "Kopi", name: "Mocha", description: null, price: 30000, groups: [size] }] },
      { canSetPrices: false },
    );
    expect(summary.withoutPrice).toBe(1);
    const menu = await getMenuOverview(db, actor.merchantId);
    const mocha = menu.categories.find((c) => c.name === "Kopi")?.dishes.find((d) => d.name === "Mocha");
    expect(mocha).toMatchObject({ basePrice: 0, isActive: false });
    const detail = await getDishDetail(db, actor.merchantId, mocha!.id);
    expect(detail?.groups[0].options.map((o) => o.priceDelta)).toEqual([0, 0]);
  });

  it("saves an uncertain price inactive until the owner confirmed it (#159)", async () => {
    const summary = await importMenuDraft(
      db,
      actor,
      {
        dishes: [
          { category: "Pasta", name: "Agio Olio Salmon", description: null, price: 75000, priceAlternatives: [15000], groups: [] },
          { category: "Pasta", name: "Agio Olio Tuna", description: null, price: 65000, priceAlternatives: [55000], priceConfirmed: true, groups: [] },
          // "25" on the photo, posted without its alternatives: still unconfirmed.
          { category: "Pasta", name: "Garlic Bread", description: null, price: 25, groups: [] },
        ],
      },
      prices,
    );
    expect(summary.withoutPrice).toBe(2);
    const pasta = (await getMenuOverview(db, actor.merchantId)).categories.find((c) => c.name === "Pasta")!;
    expect(pasta.dishes.map((d) => [d.name, d.isActive])).toEqual([
      ["Agio Olio Salmon", false],
      ["Agio Olio Tuna", true],
      ["Garlic Bread", false],
    ]);
  });
});
