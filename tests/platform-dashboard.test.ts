import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { createMerchantAccount } from "@/server/onboarding/service";

vi.mock("server-only", () => ({}));

const { servanaDashboard, startOfJakartaDay } = await import("@/server/platform/dashboard");

describe("Jakarta day", () => {
  it("starts the day at midnight WIB, which is 17:00 UTC the day before", () => {
    expect(startOfJakartaDay(new Date("2026-11-13T05:00:00Z")).toISOString()).toBe("2026-11-12T17:00:00.000Z");
    expect(startOfJakartaDay(new Date("2026-11-13T18:00:00Z")).toISOString()).toBe("2026-11-13T17:00:00.000Z");
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("Servana dashboard against PostgreSQL", () => {
  let db: Kysely<DB>;
  const NOW = new Date("2026-11-13T05:00:00Z"); // 12:00 WIB
  const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it("counts orders, sales and online payments, leaves test orders out, and lists busy and quiet merchants", async () => {
    const busy = await createMerchantAccount(db, { businessName: "Kopi Ramai", fullName: "A", email: "a@ramai.test", password: "pemilik-rahasia-1" });
    const quiet = await createMerchantAccount(db, { businessName: "Kopi Sepi", fullName: "B", email: "b@sepi.test", password: "pemilik-rahasia-1" });
    if (!busy.ok || !quiet.ok) throw new Error("sign-up failed");
    const store = await db.selectFrom("stores").select("id").where("merchant_id", "=", busy.merchantId).executeTakeFirstOrThrow();

    const order = async (no: string, status: string, total: number, placedAt: Date, isTest = false) =>
      (
        await db
          .insertInto("orders")
          .values({
            merchant_id: busy.merchantId,
            store_id: store.id,
            source: "qr_table",
            channel: "dine_in",
            rounding_mode: "none",
            business_date: "2026-11-13",
            order_no: no,
            subtotal: total,
            grand_total: total,
            status,
            payment_status: status === "pending_payment" ? "pending" : "paid",
            placed_at: placedAt,
            is_test: isTest,
            test_expires_at: isTest ? hoursAgo(-24) : null,
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;

    const today = await order("T-1", "preparing", 40_000, hoursAgo(1));
    await order("T-2", "completed", 60_000, hoursAgo(2));
    await order("W-1", "completed", 100_000, hoursAgo(48));
    await order("X-1", "cancelled", 999_000, hoursAgo(1));
    await order("X-2", "pending_payment", 888_000, hoursAgo(1));
    await order("X-3", "completed", 777_000, hoursAgo(1), true);
    await order("OLD", "completed", 555_000, hoursAgo(24 * 20));

    // One order paid online through a gateway; the cash one has no integration.
    const integration = await db.insertInto("integrations").values({ merchant_id: busy.merchantId, provider_code: "midtrans" }).returning("id").executeTakeFirstOrThrow();
    const method = await db
      .updateTable("merchant_payment_methods")
      .set({ integration_id: integration.id })
      .where("merchant_id", "=", busy.merchantId)
      .where("payment_method_code", "=", "qris")
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("payments")
      .values({ order_id: today, amount: 40_000, status: "paid", paid_at: hoursAgo(1), idempotency_key: "k-online", merchant_payment_method_id: method.id, integration_id: integration.id })
      .execute();
    const cash = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", busy.merchantId).where("payment_method_code", "=", "cash").executeTakeFirst();
    if (cash) {
      await db.insertInto("payments").values({ order_id: today, amount: 1_000, status: "paid", paid_at: hoursAgo(1), idempotency_key: "k-cash", merchant_payment_method_id: cash.id }).execute();
    }

    const data = await servanaDashboard(db, NOW);
    expect(data.merchants).toEqual({ active: 2, suspended: 0 });
    expect(data.stores.active).toBe(2);
    expect(data.ordersInProgress).toBe(1);
    expect(data.today).toEqual({ orders: 2, sales: 100_000, onlineSales: 40_000, onlinePayments: 1 });
    expect(data.week).toEqual({ orders: 3, sales: 200_000, onlineSales: 40_000, onlinePayments: 1 });
    expect(data.topMerchants.map((m) => [m.slug, m.orders7d])).toEqual([[busy.merchantSlug, 3]]);
    expect(data.quietMerchants.map((m) => m.slug)).toEqual([quiet.merchantSlug]);
  });
});
