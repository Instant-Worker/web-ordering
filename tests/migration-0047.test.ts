import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "@/server/db/migrations";

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const migrationsDir = path.join(process.cwd(), "db/migrations");

/**
 * Migration 0047 adds `ingredient_movements_order_item_check` NOT VALID (review of #213): no scan of the
 * ledger while the previous app version serves, and a row the 0041 check allowed cannot stop the deploy.
 * Every new write is checked.
 */
describe.skipIf(!testDatabaseUrl)("migration 0047 adds the ingredient movement check without scanning old rows", () => {
  let client: Client;

  // Only the CHECK constraints matter here: replica mode skips the foreign keys and the stock trigger,
  // so a movement needs no merchant, store, ingredient or order rows behind it.
  const insertMovement = async (type: string, qtyMilli: number) => {
    await client.query("SET session_replication_role = replica");
    try {
      await client.query(
        `INSERT INTO ingredient_movements (merchant_id, store_id, ingredient_id, type, qty_milli, value, order_item_id)
         VALUES ($1, $2, $3, $4, $5, 0, $6)`,
        [randomUUID(), randomUUID(), randomUUID(), type, qtyMilli, randomUUID()],
      );
    } finally {
      await client.query("SET session_replication_role = origin");
    }
  };

  beforeAll(async () => {
    client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    const before = await mkdtemp(path.join(os.tmpdir(), "migrations-"));
    try {
      for (const name of await readdir(migrationsDir)) {
        if (name.endsWith(".sql") && name < "0047") await cp(path.join(migrationsDir, name), path.join(before, name));
      }
      await migrate(client, before);
    } finally {
      await rm(before, { recursive: true, force: true });
    }
    // 0041's check allowed a waste row naming an order item without its order; 0047's does not.
    await insertMovement("waste", -1000);
  });

  afterAll(async () => {
    await client?.end();
  });

  it("applies over a row the new check would refuse, and still checks every new write", async () => {
    await expect(migrate(client, migrationsDir)).resolves.toContain("0047_manager_pin_refund_waste.sql");
    const { rows } = await client.query<{ convalidated: boolean }>(
      "SELECT convalidated FROM pg_constraint WHERE conname = 'ingredient_movements_order_item_check'",
    );
    expect(rows).toEqual([{ convalidated: false }]);
    await expect(insertMovement("waste", -1000)).rejects.toMatchObject({ code: "23514", constraint: "ingredient_movements_order_item_check" });
  });
});
