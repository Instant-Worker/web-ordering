import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "@/server/db/migrations";

// Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const migrationsDir = path.join(process.cwd(), "db/migrations");

const printer = (n: number) => `aaaaaaaa-0000-0000-0000-00000000000${n}`;

/**
 * Migrations 0021 and 0022 on a database that already holds rows they have to repair, and on
 * inserts from the version still serving traffic, which does not know its new columns (ADR-031).
 */
describe.skipIf(!testDatabaseUrl)("migration 0021 on existing data", () => {
  let client: Client;
  const ids = { merchant: "", other: "", store: "", segment: "", rule: "", dish: "", tax: "" };

  const one = async <T>(text: string, values: unknown[] = []) => (await client.query(text, values)).rows[0] as T;

  beforeAll(async () => {
    client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");

    // Everything before 0021, as a live database has it.
    const before = await mkdtemp(path.join(os.tmpdir(), "migrations-"));
    try {
      for (const name of await readdir(migrationsDir)) {
        if (name.endsWith(".sql") && name < "0021") await cp(path.join(migrationsDir, name), path.join(before, name));
      }
      await migrate(client, before);
    } finally {
      await rm(before, { recursive: true, force: true });
    }

    ids.merchant = (await one<{ id: string }>("INSERT INTO merchants (name, slug) VALUES ('Nostro', 'nostro') RETURNING id")).id;
    ids.other = (await one<{ id: string }>("INSERT INTO merchants (name, slug) VALUES ('Lain', 'lain') RETURNING id")).id;
    ids.store = (await one<{ id: string }>("INSERT INTO stores (merchant_id, code, name) VALUES ($1, 'TEBET', 'Tebet') RETURNING id", [ids.merchant])).id;

    // "Dapur 2" is the name the app tells staff to use, so renaming "dapur" to it would collide.
    await client.query(
      `INSERT INTO printers (id, store_id, name, role, connection) VALUES
         ($1, $5, 'Dapur', 'kitchen', 'lan'), ($2, $5, 'dapur', 'kitchen', 'lan'),
         ($3, $5, 'Dapur 2', 'kitchen', 'lan'), ($4, $5, 'dapur ', 'kitchen', 'lan'),
         ($6, $5, ' Kasir ', 'receipt', 'lan')`,
      [printer(1), printer(2), printer(3), printer(4), ids.store, printer(5)],
    );

    ids.segment = (await one<{ id: string }>("INSERT INTO crm_segments (merchant_id, name, member_count) VALUES ($1, 'Sering datang', 2) RETURNING id", [ids.merchant])).id;
    const own = await one<{ id: string }>("INSERT INTO crm_customers (merchant_id) VALUES ($1) RETURNING id", [ids.merchant]);
    const foreign = await one<{ id: string }>("INSERT INTO crm_customers (merchant_id) VALUES ($1) RETURNING id", [ids.other]);
    await client.query("INSERT INTO crm_segment_members (segment_id, customer_id) VALUES ($1, $2), ($1, $3)", [ids.segment, own.id, foreign.id]);

    await migrate(client, migrationsDir);

    await client.query("INSERT INTO merchant_rounding (merchant_id, store_id, mode) VALUES ($1, $2, 'up_100')", [ids.merchant, ids.store]);
    ids.rule = (
      await one<{ id: string }>(
        `INSERT INTO charge_rules (merchant_id, type, code, name, sequence, base, fixed_amount, rounding)
         VALUES ($1, 'packaging', 'pack', 'Kemasan', 1, 'subtotal', 2000, 'ceil') RETURNING id`,
        [ids.merchant],
      )
    ).id;
    ids.tax = (await one<{ id: string }>("INSERT INTO tax_categories (merchant_id, code, name) VALUES ($1, 'bebas', 'Bebas pajak') RETURNING id", [ids.merchant])).id;
    ids.dish = (await one<{ id: string }>("INSERT INTO dishes (merchant_id, name, base_price, tax_category_id) VALUES ($1, 'Kopi', 20000, $2) RETURNING id", [ids.merchant, ids.tax])).id;
  });

  afterAll(async () => {
    await client?.end();
  });

  it("gives duplicate printer names the lowest free number and trims every name (0021, 0022)", async () => {
    const { rows } = await client.query<{ id: string; name: string }>("SELECT id, name FROM printers ORDER BY id");
    expect(rows).toEqual([
      { id: printer(1), name: "Dapur" },
      { id: printer(2), name: "dapur 3" },
      { id: printer(3), name: "Dapur 2" },
      { id: printer(4), name: "dapur 4" },
      { id: printer(5), name: "Kasir" },
    ]);
  });

  it("recounts a segment after dropping another merchant's customer", async () => {
    const segment = await one<{ member_count: number }>("SELECT member_count FROM crm_segments WHERE id = $1", [ids.segment]);
    expect(segment.member_count).toBe(1);
  });

  it("fills the snapshots on rows written by the previous version", async () => {
    // The previous version's inserts: no rounding_mode, no charge snapshot, no tax category snapshot.
    const order = await one<{ id: string; rounding_mode: string }>(
      `INSERT INTO orders (merchant_id, store_id, channel, business_date, order_no, subtotal, grand_total, status, payment_status)
       VALUES ($1, $2, 'takeaway', '2026-09-27', 'OLD-1', 20000, 22000, 'placed', 'unpaid') RETURNING id, rounding_mode`,
      [ids.merchant, ids.store],
    );
    expect(order.rounding_mode).toBe("up_100");

    const charge = await one<{ code: string; fixed_amount: string; rounding: string }>(
      `INSERT INTO order_charges (order_id, charge_rule_id, type, name, sequence, base, base_amount, amount)
       VALUES ($1, $2, 'packaging', 'Kemasan', 1, 'subtotal', 20000, 2000) RETURNING code, fixed_amount, rounding`,
      [order.id, ids.rule],
    );
    expect(charge).toEqual({ code: "pack", fixed_amount: "2000", rounding: "ceil" });

    const item = await one<{ tax_category_id_snapshot: string }>(
      `INSERT INTO order_items (order_id, dish_id, name_snapshot, unit_price, qty, line_total)
       VALUES ($1, $2, 'Kopi', 20000, 1, 20000) RETURNING tax_category_id_snapshot`,
      [order.id, ids.dish],
    );
    expect(item.tax_category_id_snapshot).toBe(ids.tax);
  });
});
