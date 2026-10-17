import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "@/server/db/migrations";

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const migrationsDir = path.join(process.cwd(), "db/migrations");

/** Migration 0051: a promo's category target must be a category of the promo's own merchant. */
describe.skipIf(!testDatabaseUrl)("migration 0051 on promotion targets", () => {
  let client: Client;
  const one = async <T>(text: string, values: unknown[] = []) => (await client.query(text, values)).rows[0] as T;
  const ids = { a: "", b: "", promoA: "", catA: "", catB: "", own: "", crossed: "" };

  beforeAll(async () => {
    client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    const before = await mkdtemp(path.join(os.tmpdir(), "migrations-"));
    try {
      for (const name of await readdir(migrationsDir)) {
        if (name.endsWith(".sql") && name < "0051") await cp(path.join(migrationsDir, name), path.join(before, name));
      }
      await migrate(client, before);
    } finally {
      await rm(before, { recursive: true, force: true });
    }
    const merchant = async (slug: string) => (await one<{ id: string }>("INSERT INTO merchants (name, slug) VALUES ($1, $1) RETURNING id", [slug])).id;
    const category = async (merchantId: string) => (await one<{ id: string }>("INSERT INTO categories (merchant_id, name) VALUES ($1, 'Kopi') RETURNING id", [merchantId])).id;
    ids.a = await merchant("kopi-a");
    ids.b = await merchant("kopi-b");
    ids.catA = await category(ids.a);
    ids.catB = await category(ids.b);
    ids.promoA = (await one<{ id: string }>("INSERT INTO promotions (merchant_id, name, type, value, kind) VALUES ($1, 'Promo', 'percent', 10, 'dish_discount') RETURNING id", [ids.a])).id;
    const target = async (categoryId: string) =>
      (await one<{ id: string }>("INSERT INTO promotion_targets (promotion_id, merchant_id, category_id) VALUES ($1, $2, $3) RETURNING id", [ids.promoA, ids.a, categoryId])).id;
    ids.own = await target(ids.catA);
    // Before 0051 the database accepts merchant A's promo on merchant B's category.
    ids.crossed = await target(ids.catB);
    await migrate(client, migrationsDir);
  });

  afterAll(async () => {
    await client?.end();
  });

  it("keeps a target on the promo's own category and removes one on another merchant's", async () => {
    const { rows } = await client.query<{ id: string }>("SELECT id FROM promotion_targets ORDER BY id");
    expect(rows.map((r) => r.id)).toEqual([ids.own]);
  });

  it("refuses a new target on another merchant's category", async () => {
    await expect(
      client.query("INSERT INTO promotion_targets (promotion_id, merchant_id, category_id) VALUES ($1, $2, $3)", [ids.promoA, ids.a, ids.catB]),
    ).rejects.toMatchObject({ code: "23503", constraint: "promotion_targets_category_merchant_fk" });
  });

  it("still removes a category's targets when the category is deleted", async () => {
    await client.query("DELETE FROM categories WHERE id = $1", [ids.catA]);
    expect((await client.query("SELECT 1 FROM promotion_targets")).rowCount).toBe(0);
  });
});
