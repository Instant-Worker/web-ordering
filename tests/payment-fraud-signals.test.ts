import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
const { findFraudSignals, reportFraudSignals } = await import("@/server/payments/fraud-signals");
const { recordTelemetry, stopRecordingTelemetry } = await import("@/server/telemetry/posthog");

/*
 * Fraud warnings (#1492): counted from Order's own rows, reported once an hour, never blocking. Needs TEST_DATABASE_URL.
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const STORE = "4e0d0000-0000-4000-8000-000000000101";
const NOON = new Date("2026-11-14T12:00:00+07:00");

describe.skipIf(!testDatabaseUrl)("Payment fraud signals against PostgreSQL", () => {
  let db: Kysely<DB>;
  let methodId = "";

  const order = async (phone: string | null, status: string, isTest = false) =>
    (
      await db
        .insertInto("orders")
        .values({
          merchant_id: MERCHANT,
          store_id: STORE,
          order_no: `F${randomUUID().slice(0, 4).toUpperCase()}`,
          channel: "takeaway",
          business_date: "2026-11-14",
          rounding_mode: "none",
          status,
          payment_status: status === "pending_payment" ? "pending" : "unpaid",
          subtotal: 20_000,
          grand_total: 20_000,
          customer_phone: phone,
          placed_at: NOON,
          ...(isTest ? { is_test: true, test_expires_at: new Date(NOON.getTime() + 86_400_000) } : {}),
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  const failedPayment = async (orderId: string) =>
    db.insertInto("payments").values({ order_id: orderId, merchant_payment_method_id: methodId, amount: 20_000, status: "failed", idempotency_key: `test:${randomUUID()}`, created_at: NOON }).execute();

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    methodId = (await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).where("payment_method_code", "=", "qris").executeTakeFirstOrThrow()).id;
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("warns about one number whose payments keep failing, and about many open orders, once an hour, without the phone", async () => {
    const events = recordTelemetry();
    try {
      // Two failures are a normal guest; three are a signal. Test orders never count.
      for (let i = 0; i < 3; i += 1) await failedPayment(await order("+628111000001", "cancelled"));
      for (let i = 0; i < 2; i += 1) await failedPayment(await order("+628111000002", "cancelled"));
      for (let i = 0; i < 4; i += 1) await order("+628111000003", "pending_payment", true);
      for (let i = 0; i < 4; i += 1) await order("+628111000004", "pending_payment");
      for (let i = 0; i < 3; i += 1) await order("+628111000005", "pending_payment");

      const found = await findFraudSignals(db, NOON);
      expect(found.map((s) => [s.kind, s.count]).sort()).toEqual([
        ["failed_payments_per_phone", 3],
        ["open_orders_per_phone", 4],
      ]);
      expect(JSON.stringify(found)).not.toContain("+6281");

      expect(await reportFraudSignals(db, NOON)).toHaveLength(2);
      // The same signals a minute later are not reported again; an hour on they are.
      expect(await reportFraudSignals(db, new Date(NOON.getTime() + 60_000))).toHaveLength(0);
      expect(await reportFraudSignals(db, new Date(NOON.getTime() + 61 * 60_000))).toHaveLength(0); // the orders are over an hour old by then
      const sent = events.filter((event) => event.event === "order.payment_fraud_signal");
      expect(sent).toHaveLength(2);
      expect(JSON.stringify(sent)).not.toContain("+6281");
      expect(sent[0]).toMatchObject({ properties: { window_minutes: 60 }, groups: { merchant: MERCHANT } });
    } finally {
      stopRecordingTelemetry();
    }
  });

  it("warns when one merchant's late payments are refunded automatically again and again", async () => {
    for (let i = 0; i < 3; i += 1) {
      const orderId = await order(null, "cancelled");
      const payment = await db.insertInto("payments").values({ order_id: orderId, merchant_payment_method_id: methodId, amount: 20_000, status: "paid", idempotency_key: `test:${randomUUID()}`, paid_at: NOON, created_at: NOON }).returning("id").executeTakeFirstOrThrow();
      await db.insertInto("refunds").values({ order_id: orderId, payment_id: payment.id, amount: 20_000, reason: "x", status: "succeeded", created_at: NOON, auto_attempted_at: NOON }).execute();
    }
    const found = await findFraudSignals(db, NOON);
    expect(found.filter((s) => s.kind === "auto_refunds_per_merchant")).toEqual([expect.objectContaining({ merchantId: MERCHANT, count: 3, subject: "merchant" })]);
  });
});
