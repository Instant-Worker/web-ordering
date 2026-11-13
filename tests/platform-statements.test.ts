import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { createMerchantAccount } from "@/server/onboarding/service";

vi.mock("server-only", () => ({}));

const { commissionFor, parseMonth, monthlyStatements, draftInvoice, moveInvoice, listInvoices } = await import("@/server/platform/statements");
const { rateOn } = await import("@/server/platform/commission");

describe("commissionFor", () => {
  it("applies each day's rate to that day's net and rounds half up once", () => {
    const days = [
      { date: "2026-11-01", gross: 100_000, refunds: 0 },
      { date: "2026-11-20", gross: 100_000, refunds: 20_000 },
    ];
    // 100.000 at 2% = 2.000; 80.000 at 1,5% = 1.200
    expect(commissionFor(days, (date) => (date < "2026-11-15" ? 200 : 150))).toBe(3_200);
    expect(commissionFor([{ date: "2026-11-01", gross: 25, refunds: 0 }], () => 200)).toBe(1); // 0,5 rounds up
    expect(commissionFor([{ date: "2026-11-01", gross: 0, refunds: 5_000 }], () => 200)).toBe(0); // never negative
  });

  it("reads a month and refuses anything else", () => {
    expect(parseMonth("2026-11")).toBe("2026-11");
    for (const bad of ["2026-13", "2026-1", "november", undefined]) expect(parseMonth(bad)).toBeNull();
  });
});

describe("rateOn", () => {
  const a = { rateBps: 150, effectiveFrom: "2026-12-01", decidedAt: new Date("2026-11-01") };
  const b = { rateBps: 100, effectiveFrom: "2026-12-01", decidedAt: new Date("2026-11-05") };
  it("takes the latest agreement up to the date, the later decision on a tie, else the default", () => {
    expect(rateOn([a, b], "2026-11-30", 200)).toEqual({ rateBps: 200, agreed: false });
    expect(rateOn([a, b], "2026-12-01", 200)).toEqual({ rateBps: 100, agreed: true });
  });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDatabaseUrl)("statements and invoices against PostgreSQL", () => {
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
    const made = await createMerchantAccount(db, { businessName: "Kopi Tagih", fullName: "A", email: "a@tagih.test", password: "pemilik-rahasia-1" });
    if (!made.ok) throw new Error("sign-up failed");
    merchantId = made.merchantId;
    adminId = made.userId;
    const store = await db.selectFrom("stores").select("id").where("merchant_id", "=", merchantId).executeTakeFirstOrThrow();
    const integration = await db.insertInto("integrations").values({ merchant_id: merchantId, provider_code: "midtrans" }).returning("id").executeTakeFirstOrThrow();
    const method = await db.updateTable("merchant_payment_methods").set({ integration_id: integration.id }).where("merchant_id", "=", merchantId).where("payment_method_code", "=", "qris").returning("id").executeTakeFirstOrThrow();
    const pay = async (no: string, amount: number, paidAt: string) => {
      const order = await db
        .insertInto("orders")
        .values({ merchant_id: merchantId, store_id: store.id, source: "qr_table", channel: "dine_in", rounding_mode: "none", business_date: "2026-11-10", order_no: no, subtotal: amount, grand_total: amount, status: "completed", payment_status: "paid", placed_at: paidAt })
        .returning("id")
        .executeTakeFirstOrThrow();
      return db.insertInto("payments").values({ order_id: order.id, amount, status: "paid", paid_at: paidAt, idempotency_key: `k-${no}`, merchant_payment_method_id: method.id, integration_id: integration.id }).returning("id").executeTakeFirstOrThrow();
    };
    await pay("A-1", 100_000, "2026-11-01T05:00:00Z");
    const late = await pay("A-2", 100_000, "2026-11-20T05:00:00Z");
    await pay("OUT", 999_000, "2026-12-01T05:00:00Z"); // another month
    await db.insertInto("refunds").values({ payment_id: late.id, amount: 20_000, reason: "uji", status: "succeeded", completed_at: "2026-11-21T05:00:00Z" }).execute();
    await db.insertInto("refunds").values({ payment_id: late.id, amount: 7_000, reason: "uji", status: "failed" }).execute();
    // An approved agreement (decided by someone else): 1,5% from 15 Nov.
    const other = await createMerchantAccount(db, { businessName: "Kopi Lain", fullName: "B", email: "b@lain.test", password: "pemilik-rahasia-1" });
    if (!other.ok) throw new Error("sign-up failed");
    await db.insertInto("commission_agreements").values({ merchant_id: merchantId, rate_bps: 150, effective_from: "2026-11-15", status: "approved", proposed_by: adminId, decided_by: other.userId, decided_at: "2026-11-10T00:00:00Z" }).execute();
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it("counts the month's online payments and succeeded refunds, with the rate of each day", async () => {
    const [row] = await monthlyStatements(db, "2026-11");
    expect(row).toMatchObject({ merchantId, gross: 200_000, refunds: 20_000, base: 180_000 });
    // 100.000 on 1 Nov at the default 2% (2.000) and 80.000 on 20 Nov at the agreed 1,5% (1.200).
    expect(row.commission).toBe(3_200);
    expect(await monthlyStatements(db, "2026-10")).toEqual([]);
  });

  it("names a merchant whose month holds only refunds of an earlier sale, and does not bill it", async () => {
    const made = await createMerchantAccount(db, { businessName: "Kopi Susulan", fullName: "C", email: "c@susulan.test", password: "pemilik-rahasia-1" });
    if (!made.ok) throw new Error("sign-up failed");
    const store = await db.selectFrom("stores").select("id").where("merchant_id", "=", made.merchantId).executeTakeFirstOrThrow();
    const integration = await db.insertInto("integrations").values({ merchant_id: made.merchantId, provider_code: "midtrans" }).returning("id").executeTakeFirstOrThrow();
    const method = await db.updateTable("merchant_payment_methods").set({ integration_id: integration.id }).where("merchant_id", "=", made.merchantId).where("payment_method_code", "=", "qris").returning("id").executeTakeFirstOrThrow();
    const order = await db.insertInto("orders").values({ merchant_id: made.merchantId, store_id: store.id, source: "qr_table", channel: "dine_in", rounding_mode: "none", business_date: "2026-10-10", order_no: "OCT-1", subtotal: 50_000, grand_total: 50_000, status: "completed", payment_status: "paid", placed_at: "2026-10-10T05:00:00Z" }).returning("id").executeTakeFirstOrThrow();
    const payment = await db.insertInto("payments").values({ order_id: order.id, amount: 50_000, status: "paid", paid_at: "2026-10-10T05:00:00Z", idempotency_key: "k-oct", merchant_payment_method_id: method.id, integration_id: integration.id }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("refunds").values({ payment_id: payment.id, amount: 50_000, reason: "uji", status: "succeeded", completed_at: "2026-11-05T05:00:00Z" }).execute();
    const row = (await monthlyStatements(db, "2026-11")).find((r) => r.merchantId === made.merchantId);
    expect(row).toMatchObject({ merchantName: "Kopi Susulan", gross: 0, refunds: 50_000, commission: 0 });
    await expect(draftInvoice(db, adminId, made.merchantId, "2026-11")).rejects.toThrow("tidak punya pembayaran");
  });

  it("makes a draft again until issued, then fixes it, and moves along to paid", async () => {
    await draftInvoice(db, adminId, merchantId, "2026-11");
    await draftInvoice(db, adminId, merchantId, "2026-11");
    const [invoice] = await listInvoices(db, "2026-11");
    expect(invoice).toMatchObject({ status: "draft", commission: 3_200, period: "2026-11-01" });
    await moveInvoice(db, adminId, invoice.id, "issue");
    await expect(draftInvoice(db, adminId, merchantId, "2026-11")).rejects.toThrow("sudah terbit");
    await expect(moveInvoice(db, adminId, invoice.id, "issue")).rejects.toThrow("Status tagihan");
    await moveInvoice(db, adminId, invoice.id, "pay");
    await expect(moveInvoice(db, adminId, invoice.id, "void")).rejects.toThrow("Status tagihan");
    expect((await listInvoices(db, "2026-11"))[0].status).toBe("paid");
    const audit = await db.selectFrom("platform_audit_log").select("action").where("merchant_id", "=", merchantId).execute();
    expect(audit.filter((a) => a.action === "invoice_drafted")).toHaveLength(2);
  });
});
