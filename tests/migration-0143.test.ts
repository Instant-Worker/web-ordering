import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "@/server/db/migrations";

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

/** Migration 0143 (ORD2-15b): a category picks the kind of sample picture; every category starts on 'umum'. */
describe.skipIf(!testDatabaseUrl)("migration 0143 category art kind", () => {
  let client: Client;
  let merchantId = "";

  beforeAll(async () => {
    client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    merchantId = (await client.query<{ id: string }>("INSERT INTO merchants (name, slug) VALUES ('Kopi', 'kopi-art') RETURNING id")).rows[0].id;
  });
  afterAll(async () => {
    await client?.end();
  });

  const artKind = async (id: string) => (await client.query<{ art_kind: string }>("SELECT art_kind FROM categories WHERE id = $1", [id])).rows[0].art_kind;

  it("starts a category without a choice on 'umum'", async () => {
    const id = (await client.query<{ id: string }>("INSERT INTO categories (merchant_id, name) VALUES ($1, 'Kopi') RETURNING id", [merchantId])).rows[0].id;
    expect(await artKind(id)).toBe("umum");
  });

  it("accepts each listed kind", async () => {
    for (const kind of ["umum", "makanan", "minuman_panas", "minuman_dingin", "pastry", "paket"]) {
      const id = (await client.query<{ id: string }>("INSERT INTO categories (merchant_id, name, art_kind) VALUES ($1, $2, $2) RETURNING id", [merchantId, kind])).rows[0].id;
      expect(await artKind(id)).toBe(kind);
    }
  });

  it("refuses a kind outside the list and an empty one", async () => {
    for (const bad of ["bakso", "", "Makanan"]) {
      await expect(client.query("INSERT INTO categories (merchant_id, name, art_kind) VALUES ($1, 'X', $2)", [merchantId, bad])).rejects.toThrow(/categories_art_kind_check/);
    }
    await expect(client.query("INSERT INTO categories (merchant_id, name, art_kind) VALUES ($1, 'X', NULL)", [merchantId])).rejects.toThrow(/null value/);
  });
});
