import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { createMerchantAccount } from "@/server/onboarding/service";

vi.mock("server-only", () => ({}));

const { listOnlinePayments, countActivePayments, parsePaymentStatus } = await import("@/server/platform/payments");
const { FINANCE_ACTIONS, listPlatformActivity, platformAudit } = await import("@/server/platform/audit");

describe("parsePaymentStatus", () => {
  it("accepts the known statuses only", () => {
    expect(parsePaymentStatus("paid")).toBe("paid");
    for (const bad of ["", "refunded", undefined]) expect(parsePaymentStatus(bad)).toBeNull();
  });
});

describe("finance actions", () => {
  it("name the money steps and nothing else", () => {
    expect(FINANCE_ACTIONS).toContain("commission_approved");
    expect(FINANCE_ACTIONS).toContain("invoice_issued");
    expect(FINANCE_ACTIONS).toContain("platform_setting_changed");
    expect(FINANCE_ACTIONS).not.toContain("user_disabled");
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("platform payments list against PostgreSQL", () => {
  let db: Kysely<DB>;
  let merchantId: string;
  let adminId: string;

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });
    const made = await createMerchantAccount(db, { businessName: "Kopi Bayar", fullName: "A", email: "a@bayar.test", password: "pemilik-rahasia-1" });
    if (!made.ok) throw new Error("sign-up failed");
    merchantId = made.merchantId;
    adminId = made.userId;
    const store = await db.selectFrom("stores").select("id").where("merchant_id", "=", merchantId).executeTakeFirstOrThrow();
    const integration = await db.insertInto("integrations").values({ merchant_id: merchantId, provider_code: "midtrans" }).returning("id").executeTakeFirstOrThrow();
    const qris = await db.updateTable("merchant_payment_methods").set({ integration_id: integration.id }).where("merchant_id", "=", merchantId).where("payment_method_code", "=", "qris").returning("id").executeTakeFirstOrThrow();
    const cash = await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", merchantId).where("integration_id", "is", null).executeTakeFirstOrThrow();
    const pay = async (no: string, status: string, online: boolean, test = false) => {
      const order = await db
        .insertInto("orders")
        .values({ merchant_id: merchantId, store_id: store.id, source: "qr_table", channel: "dine_in", rounding_mode: "none", business_date: "2026-11-13", order_no: no, subtotal: 10_000, grand_total: 10_000, status: "placed", payment_status: "pending", is_test: test, test_expires_at: test ? new Date(Date.now() + 86_400_000) : null })
        .returning("id")
        .executeTakeFirstOrThrow();
      await db
        .insertInto("payments")
        .values({ order_id: order.id, amount: 10_000, status, idempotency_key: `k-${no}`, merchant_payment_method_id: online ? qris.id : cash.id, integration_id: online ? integration.id : null, paid_at: status === "paid" ? new Date() : null, expires_at: status === "pending" ? new Date(Date.now() + 600_000) : null })
        .execute();
    };
    await pay("P-1", "paid", true);
    await pay("P-2", "pending", true);
    await pay("P-3", "expired", true);
    await pay("C-1", "paid", false); // cash: not listed
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it("lists online payments of real orders, filters by status, and counts the ones still waiting", async () => {
    const all = await listOnlinePayments(db, {});
    expect(all.map((row) => row.order_no).sort()).toEqual(["P-1", "P-2", "P-3"]);
    expect(all[0].amount).toBe(10_000);
    expect((await listOnlinePayments(db, { status: "paid" })).map((row) => row.order_no)).toEqual(["P-1"]);
    expect(await listOnlinePayments(db, { merchantId: "00000000-0000-0000-0000-000000000000" })).toEqual([]);
    expect(await countActivePayments(db)).toBe(1);
    expect(await countActivePayments(db, merchantId)).toBe(1);
    expect(await countActivePayments(db, "00000000-0000-0000-0000-000000000000")).toBe(0);
  });

  it("filters the activity list to finance actions", async () => {
    await platformAudit(db, adminId, { action: "commission_proposed", merchantId });
    await platformAudit(db, adminId, { action: "user_disabled", merchantId });
    const finance = await listPlatformActivity(db, { actions: FINANCE_ACTIONS });
    expect(finance.map((item) => item.action)).toEqual(["commission_proposed"]);
  });
});
