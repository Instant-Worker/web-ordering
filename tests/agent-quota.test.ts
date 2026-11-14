import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { freshDatabase, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));
const { DEFAULT_AGENT_QUOTA, chargeAgentQuestion, refundAgentQuestion } = await import("@/server/agent/quota");
const { buildSalesTable } = await import("@/server/agent/tools/sales");
const { rateRule } = await import("@/server/limits");

/*
 * The per-persona monthly pool and the agent's tables against PostgreSQL (AGT-00 unit 6). Runs only with a disposable
 * database: TEST_DATABASE_URL=postgres://... npm test
 */
describe("the CSV download limit", () => {
  it("is 60 an hour per merchant", () => {
    expect(rateRule("agent_export")).toEqual({ limit: 60, windowMs: 60 * 60 * 1000 });
  });
});

describe.skipIf(!testDatabaseUrl)("agent quota and two merchants against PostgreSQL", () => {
  let db: Kysely<DB>;
  let a: Menu;
  let b: Menu;
  const NOV = new Date("2026-11-10T05:00:00Z");
  const row = (merchant: string, persona = "keuangan") => db.selectFrom("agent_quota").selectAll().where("merchant_id", "=", merchant).where("persona", "=", persona).executeTakeFirstOrThrow();
  const setPool = (merchant: string, used: number, period = "2026-11-01", quota = DEFAULT_AGENT_QUOTA) =>
    sql`INSERT INTO agent_quota (merchant_id, persona, period_start, quota, used) VALUES (${merchant}, 'keuangan', ${period}::date, ${quota}, ${used})
        ON CONFLICT (merchant_id, persona) DO UPDATE SET period_start = ${period}::date, quota = ${quota}, used = ${used}`.execute(db);

  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "agq-a");
    b = await seedMerchant(db, "agq-b");
  });
  afterAll(async () => {
    await db.destroy();
  });

  it("makes the row on the first question and counts one", async () => {
    expect(await chargeAgentQuestion(db, a.merchantId, "keuangan", NOV)).toBe("2026-11-01");
    expect(await row(a.merchantId)).toMatchObject({ used: 1, quota: DEFAULT_AGENT_QUOTA });
  });

  it("keeps merchants and personas apart", async () => {
    await setPool(a.merchantId, 1);
    await chargeAgentQuestion(db, a.merchantId, "pajak", NOV);
    await chargeAgentQuestion(db, b.merchantId, "keuangan", NOV);
    expect((await row(a.merchantId)).used).toBe(1);
    expect((await row(a.merchantId, "pajak")).used).toBe(1);
    expect((await row(b.merchantId)).used).toBe(1);
  });

  it("refuses the question after the last unit, also when many arrive together", async () => {
    await setPool(a.merchantId, 0, "2026-11-01", 3);
    const results = await Promise.all(Array.from({ length: 8 }, () => chargeAgentQuestion(db, a.merchantId, "keuangan", NOV)));
    expect(results.filter((r) => r !== null)).toHaveLength(3);
    expect((await row(a.merchantId)).used).toBe(3);
  });

  it("gives a unit back for a failed model call, but not below zero or into another month", async () => {
    await setPool(a.merchantId, 2);
    await refundAgentQuestion(db, a.merchantId, "keuangan", "2026-11-01", NOV);
    expect((await row(a.merchantId)).used).toBe(1);
    await refundAgentQuestion(db, a.merchantId, "keuangan", "2026-10-01", NOV);
    expect((await row(a.merchantId)).used).toBe(1);
    await setPool(a.merchantId, 0);
    await refundAgentQuestion(db, a.merchantId, "keuangan", "2026-11-01", NOV);
    expect((await row(a.merchantId)).used).toBe(0);
  });

  it("starts the new month at one", async () => {
    await setPool(a.merchantId, 3, "2026-10-01", 3);
    expect(await chargeAgentQuestion(db, a.merchantId, "keuangan", NOV)).toBe("2026-11-01");
    expect(await row(a.merchantId)).toMatchObject({ used: 1, period_start: expect.anything() });
  });

  it("builds the sales table from the merchant's own orders only", async () => {
    const place = (m: Menu, no: string, total: number) =>
      sql`INSERT INTO orders (merchant_id, store_id, channel, business_date, order_no, placed_at, status, payment_status,
                              subtotal, discount_total, charge_total, rounding_amount, grand_total, guest_count)
          VALUES (${m.merchantId}, ${m.storeIds[0]}, 'dine_in', '2026-11-10'::date, ${no}, '2026-11-10T05:00:00Z'::timestamptz, 'placed', 'paid',
                  ${total}, 0, 0, 0, ${total}, 2)`.execute(db);
    await place(a, "A-1", 100_000);
    await place(b, "B-1", 777_000);
    const filter = { from: "2026-11-10", to: "2026-11-10" } as Parameters<typeof buildSalesTable>[3];
    const forA = await buildSalesTable(db, { merchantId: a.merchantId, storeIds: null }, "agq-a", filter, NOV);
    const forB = await buildSalesTable(db, { merchantId: b.merchantId, storeIds: null }, "agq-b", filter, NOV);
    expect(forA.totals).toMatchObject({ orders: 1, net: 100_000 });
    expect(forB.totals).toMatchObject({ orders: 1, net: 777_000 });
    // One store of a staff member with a limited reach: the other store's order is not in the table.
    await sql`INSERT INTO orders (merchant_id, store_id, channel, business_date, order_no, placed_at, status, payment_status,
                              subtotal, discount_total, charge_total, rounding_amount, grand_total, guest_count)
          VALUES (${a.merchantId}, ${a.storeIds[1]}, 'dine_in', '2026-11-10'::date, 'A-2', '2026-11-10T05:00:00Z'::timestamptz, 'placed', 'paid', 50000, 0, 0, 0, 50000, 2)`.execute(db);
    const limited = await buildSalesTable(db, { merchantId: a.merchantId, storeIds: [a.storeIds[0]] }, "agq-a", filter, NOV);
    expect(limited.totals).toMatchObject({ orders: 1, net: 100_000 });
  });
});

describe.skipIf(!testDatabaseUrl)("the pool as the panel reads it", () => {
  let db: Kysely<DB>;
  let a: Menu;
  const NOV = new Date("2026-11-10T05:00:00Z");
  beforeAll(async () => {
    db = await freshDatabase();
    a = await seedMerchant(db, "agq-status");
  });
  afterAll(async () => {
    await db.destroy();
  });

  it("is full for a merchant with no row, reads without writing, and counts an earlier month as unused", async () => {
    const { getAgentQuotaStatus } = await import("@/server/agent/quota");
    expect(await getAgentQuotaStatus(db, a.merchantId, "keuangan", NOV)).toEqual({ quota: 1000, used: 0, remaining: 1000, percent: 0, state: "ok", resetsOn: "2026-12-01" });
    expect(await db.selectFrom("agent_quota").select("persona").where("merchant_id", "=", a.merchantId).execute()).toEqual([]);
    await sql`INSERT INTO agent_quota (merchant_id, persona, period_start, quota, used) VALUES (${a.merchantId}, 'keuangan', '2026-11-01'::date, 1000, 850)`.execute(db);
    expect(await getAgentQuotaStatus(db, a.merchantId, "keuangan", NOV)).toMatchObject({ used: 850, remaining: 150, percent: 85, state: "near" });
    expect(await getAgentQuotaStatus(db, a.merchantId, "pajak", NOV)).toMatchObject({ used: 0, state: "ok" });
    expect(await getAgentQuotaStatus(db, a.merchantId, "keuangan", new Date("2026-12-02T05:00:00Z"))).toMatchObject({ used: 0, state: "ok" });
  });
});
