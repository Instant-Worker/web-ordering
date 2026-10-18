import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "@/server/db/migrations";

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const migrationsDir = path.join(process.cwd(), "db/migrations");

/** Migration 0054: Nostro Cafe asks guests for their name again; other merchants and the default stay as 0053 left them. */
describe.skipIf(!testDatabaseUrl)("migration 0054 restores require_name for Nostro Cafe", () => {
  let client: Client;
  const ids = { nostro: "", other: "" };
  const requireName = async (merchantId: string) =>
    (await client.query<{ require_name: boolean }>("SELECT require_name FROM merchant_settings WHERE merchant_id = $1", [merchantId])).rows[0].require_name;

  beforeAll(async () => {
    client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    const before = await mkdtemp(path.join(os.tmpdir(), "migrations-"));
    try {
      for (const name of await readdir(migrationsDir)) {
        if (name.endsWith(".sql") && name < "0054") await cp(path.join(migrationsDir, name), path.join(before, name));
      }
      await migrate(client, before);
    } finally {
      await rm(before, { recursive: true, force: true });
    }
    const merchant = async (slug: string) => {
      const id = (await client.query<{ id: string }>("INSERT INTO merchants (name, slug) VALUES ($1, $1) RETURNING id", [slug])).rows[0].id;
      await client.query("INSERT INTO merchant_settings (merchant_id) VALUES ($1)", [id]);
      return id;
    };
    ids.nostro = await merchant("nostro-cafe");
    ids.other = await merchant("kopi-lain");
    await migrate(client, migrationsDir);
  });

  afterAll(async () => {
    await client?.end();
  });

  it("turns require_name back on for nostro-cafe only", async () => {
    expect(await requireName(ids.nostro)).toBe(true);
    expect(await requireName(ids.other)).toBe(false);
  });

  it("keeps the column default off for new merchants", async () => {
    const id = (await client.query<{ id: string }>("INSERT INTO merchants (name, slug) VALUES ('baru', 'baru') RETURNING id")).rows[0].id;
    await client.query("INSERT INTO merchant_settings (merchant_id) VALUES ($1)", [id]);
    expect(await requireName(id)).toBe(false);
  });
});
