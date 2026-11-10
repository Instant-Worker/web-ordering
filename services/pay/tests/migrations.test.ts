import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "../src/migrate.ts";

const base = process.env.TEST_DATABASE_URL;
const dir = path.join(import.meta.dirname, "../db/migrations");

// Each test file owns one database next to the one given, so it can drop and rebuild freely.
describe.skipIf(!base)("migrations", () => {
  let admin: Client;
  let db: Client;
  const name = `pay_test_migrations_${process.pid}`;

  beforeAll(async () => {
    admin = new Client({ connectionString: base });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name}`);
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(base!);
    url.pathname = `/${name}`;
    db = new Client({ connectionString: url.toString() });
    await db.connect();
  });

  afterAll(async () => {
    await db?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${name}`);
    await admin?.end();
  });

  it("applies on an empty database, and a second run applies nothing", async () => {
    expect((await migrate(db, dir)).length).toBeGreaterThan(0);
    expect(await migrate(db, dir)).toEqual([]);
  });

  it("allows only one succeeded attempt per payment", async () => {
    await db.query("INSERT INTO merchants (merchant_id, slug, name) VALUES ('00000000-0000-0000-0000-0000000000a1','m','M')");
    await db.query("INSERT INTO clients (client_id, name, secret_hash) VALUES ('00000000-0000-0000-0000-0000000000c1','order','x')");
    await db.query(`INSERT INTO payments (payment_id, merchant_id, client_id, reference, amount, expires_at, accept_until)
      VALUES ('00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000c1','r1',1000, now(), now())`);
    const attempt = (id: string, ref: string) =>
      db.query(`INSERT INTO attempts (attempt_id, payment_id, merchant_id, provider, provider_ref, method, status)
        VALUES ($1,'00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000a1','fake',$2,'qris','succeeded')`, [id, ref]);
    await attempt("00000000-0000-0000-0000-0000000000d1", "p1");
    await expect(attempt("00000000-0000-0000-0000-0000000000d2", "p2")).rejects.toThrow(/attempts_one_success/);
  });

  it("refuses to change or delete an event, a ledger entry or an audit row", async () => {
    await db.query("INSERT INTO events (merchant_id, seq, event_id, type, livemode, data) VALUES ('00000000-0000-0000-0000-0000000000a1',1,'00000000-0000-0000-0000-0000000000e1','payment.created',false,'{}')");
    await expect(db.query("UPDATE events SET type = 'x'")).rejects.toThrow(/append-only/);
    await expect(db.query("DELETE FROM events")).rejects.toThrow(/append-only/);
    await db.query("INSERT INTO ledger_entries (ledger_entry_id, merchant_id, payment_id, entry_type, amount, source) VALUES ('00000000-0000-0000-0000-0000000000f1','00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000b1','charge',1000,'webhook')");
    await expect(db.query("UPDATE ledger_entries SET amount = 1")).rejects.toThrow(/append-only/);
    await db.query("INSERT INTO audit_log (audit_id, actor, action, object_type) VALUES ('00000000-0000-0000-0000-0000000000f2','t','x','y')");
    await expect(db.query("DELETE FROM audit_log")).rejects.toThrow(/append-only/);
  });

  it("rejects a non-positive amount and a non-IDR currency", async () => {
    const insert = (amount: number, currency: string, ref: string) =>
      db.query(`INSERT INTO payments (payment_id, merchant_id, client_id, reference, amount, currency, expires_at, accept_until)
        VALUES (gen_random_uuid(),'00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000c1',$3,$1,$2, now(), now())`, [amount, currency, ref]);
    await expect(insert(0, "IDR", "z1")).rejects.toThrow();
    await expect(insert(1000, "USD", "z2")).rejects.toThrow();
  });
});
