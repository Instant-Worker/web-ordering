import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));
const { buildMenuStatusTable } = await import("@/server/agent/tools/menu-status");
const { factsFromTable, narration } = await import("@/server/agent/slots");

/* The Onboarding table (AGT-04): counts of how ready the menu is, read-only, one merchant at a time. */
describe.skipIf(!testDatabaseUrl)("the menu status table against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  const rows = async (menu: Menu) => Object.fromEntries((await buildMenuStatusTable(db, menu.merchantId, "kedai")).rows.map((r) => [r.item as string, r.total as number]));

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "mnu-a");
    b = await seedMerchant(db, "mnu-b");
  });
  afterAll(async () => {
    await db.destroy();
  });

  it("counts only dishes, not customization choices, so the numbers match the Menu page", async () => {
    // The standard seed has 11 dishes and 2 customization choices ("Regular", "Large", price 0, no photo).
    const r = await rows(a);
    expect(r["Hidangan dijual"]).toBe(Object.keys(a.dishes).length);
    expect(r["Hidangan dijual tanpa harga"]).toBe(0);
    expect(r["Hidangan dijual tanpa foto"]).toBe(Object.keys(a.dishes).length);
  });

  it("counts categories, dishes on sale and switched off, and what the dishes on sale lack", async () => {
    const dishIds = Object.values(a.dishes).map((d) => d.id);
    const base = await rows(a);
    await db.updateTable("dishes").set({ is_active: false }).where("id", "=", dishIds[0]).execute();
    await db.updateTable("dishes").set({ base_price: 0 }).where("id", "=", dishIds[1]).execute();
    await sql`INSERT INTO dish_images (dish_id, url, is_primary) VALUES (${dishIds[2]}, 'https://example.com/a.jpg', true)`.execute(db);
    const r = await rows(a);
    expect(r["Hidangan dimatikan"]).toBe(base["Hidangan dimatikan"] + 1);
    expect(r["Hidangan dijual"]).toBe(base["Hidangan dijual"] - 1);
    expect(r["Hidangan dijual tanpa foto"]).toBe(base["Hidangan dijual tanpa foto"] - 2);
    expect(r["Hidangan dijual tanpa harga"]).toBe(base["Hidangan dijual tanpa harga"] + 1);
    expect(r["Kategori"]).toBeGreaterThan(0);
    await sql`DELETE FROM category_dishes WHERE dish_id = ${dishIds[3]}`.execute(db);
    expect((await rows(a))["Hidangan dijual tanpa kategori"]).toBe(base["Hidangan dijual tanpa kategori"] + 1);
  });

  it("does not count another merchant's menu, and a deleted dish is not a dish", async () => {
    const before = await rows(b);
    await db.updateTable("dishes").set({ deleted_at: new Date() }).where("merchant_id", "=", a.merchantId).execute();
    expect((await rows(a))["Hidangan dijual"]).toBe(0);
    expect(await rows(b)).toEqual(before);
  });

  it("fills slots and refuses a typed figure", async () => {
    const table = { ...(await buildMenuStatusTable(db, b.merchantId, "kedai")), ref: "t1" };
    const facts = factsFromTable(table, "t1");
    expect(narration("Ada {{fact:t1.rows.1.total}} hidangan dijual.", facts)).toMatch(/^Ada \d+ hidangan dijual\.$/);
    expect(() => narration("Ada 12 hidangan dijual.", facts)).toThrow();
  });
});
