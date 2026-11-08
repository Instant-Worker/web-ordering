import { randomUUID } from "node:crypto";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "@/server/db/migrations";

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("menu_bulk_batches (migration 0160)", () => {
  let client: Client;
  let merchantId: string;
  let otherMerchantId: string;

  const insert = (overrides: Record<string, unknown> = {}, merchant = merchantId) => {
    const row = {
      merchant_id: merchant,
      source: "table",
      status: "applied",
      idempotency_key: randomUUID(),
      ops: "[]",
      applied_ops: "[]",
      applied_at: new Date(),
      ...overrides,
    };
    const keys = Object.keys(row);
    return client.query(
      `INSERT INTO menu_bulk_batches (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
      keys.map((key) => (row as Record<string, unknown>)[key]),
    );
  };

  beforeAll(async () => {
    client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    const merchants = await client.query<{ id: string }>("SELECT id FROM merchants LIMIT 2");
    merchantId = merchants.rows[0]?.id ?? (await client.query<{ id: string }>("INSERT INTO merchants (slug, name) VALUES ('m1', 'M1') RETURNING id")).rows[0].id;
    otherMerchantId =
      merchants.rows[1]?.id ?? (await client.query<{ id: string }>("INSERT INTO merchants (slug, name) VALUES ('m2', 'M2') RETURNING id")).rows[0].id;
  });

  afterAll(async () => {
    await client?.end();
  });

  it("starts empty", async () => {
    const { rows } = await client.query("SELECT count(*)::int AS n FROM menu_bulk_batches");
    expect(rows[0].n).toBe(0);
  });

  it("keeps one batch per merchant and idempotency key, and lets another merchant reuse the key", async () => {
    await insert({ idempotency_key: "k1" });
    await expect(insert({ idempotency_key: "k1" })).rejects.toThrow(/menu_bulk_batches_idempotency_uq/);
    await expect(insert({ idempotency_key: "k1" }, otherMerchantId)).resolves.toBeTruthy();
  });

  it("refuses an unknown status or source", async () => {
    await expect(insert({ status: "pending" })).rejects.toThrow(/status_check/);
    await expect(insert({ source: "api" })).rejects.toThrow(/source_check/);
  });

  it("refuses an applied batch without applied_at or applied_ops", async () => {
    await expect(insert({ applied_at: null })).rejects.toThrow(/menu_bulk_batches_applied_check/);
    await expect(insert({ applied_ops: null })).rejects.toThrow(/menu_bulk_batches_applied_check/);
  });

  it("allows a draft only for an AI suggestion that expires", async () => {
    const expires = new Date(Date.now() + 7 * 864e5);
    await expect(insert({ status: "draft", source: "ai", applied_at: null, applied_ops: null, expires_at: expires })).resolves.toBeTruthy();
    await expect(insert({ status: "draft", source: "table", applied_at: null, applied_ops: null, expires_at: expires })).rejects.toThrow(/draft_ai_check/);
    await expect(insert({ status: "draft", source: "ai", applied_at: null, applied_ops: null })).rejects.toThrow(/draft_ai_check/);
  });

  it("allows one undo per batch and ties source 'undo' to the batch it undoes", async () => {
    const original = (await insert()).rows[0].id as string;
    await expect(insert({ source: "undo", undoes_batch_id: original })).resolves.toBeTruthy();
    await expect(insert({ source: "undo", undoes_batch_id: original })).rejects.toThrow(/menu_bulk_batches_undoes_uq/);
    await expect(insert({ source: "undo" })).rejects.toThrow(/undo_check/);
    await expect(insert({ source: "table", undoes_batch_id: original })).rejects.toThrow(/undo_check/);
  });

  it("refuses an undone batch without undone_at", async () => {
    await expect(insert({ status: "undone", undone_at: null })).rejects.toThrow(/menu_bulk_batches_undone_check/);
    await expect(insert({ status: "undone", undone_at: new Date() })).resolves.toBeTruthy();
  });

  it("refuses ops that are not an array", async () => {
    await expect(insert({ ops: "{}" })).rejects.toThrow(/ops_check/);
  });
});
