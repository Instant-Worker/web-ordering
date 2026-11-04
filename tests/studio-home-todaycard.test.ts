import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { businessDateAt } from "@/server/counter/time";
import { todaySales, weeklyPerformance } from "@/server/reports/performance";
import { listReportStores, type ReportScope, type ReportStore } from "@/server/reports/scope";
import { freshDatabase, testDatabaseUrl } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

// FIXED_NOW: 2026-10-01T20:00:00Z
// Jakarta (UTC+7): 2026-10-02 03:00 -> before 04:00 cutoff -> business date 2026-10-01
// Bali (UTC+8): 2026-10-02 04:00 -> at 04:00 cutoff -> business date 2026-10-02
// Different business dates!
const FIXED_NOW = new Date("2026-10-01T20:00:00Z");

describe.skipIf(!testDatabaseUrl)("Studio home TodayCard: multi-date stores", () => {
  let db: Kysely<DB>;
  let merchantId: string;
  let storeJakarta: string;
  let storeBali: string;
  let qris: string;
  let dish: string;

  const insert = async <T,>(query: ReturnType<typeof sql<T>>) => (await query.execute(db)).rows[0];

  beforeAll(async () => {
    db = await freshDatabase();
    
    merchantId = (await insert(sql<{ id: string }>`INSERT INTO merchants (name, slug) VALUES ('Test Merchant', 'test-merchant') RETURNING id`)).id;
    // Use default business_day_cutoff (04:00)
    await sql`INSERT INTO merchant_settings (merchant_id) VALUES (${merchantId})`.execute(db);

    // Store 1: Jakarta timezone (UTC+7) - cutoff 04:00 (from merchant settings)
    storeJakarta = (await insert(sql<{ id: string }>`
      INSERT INTO stores (merchant_id, code, name, timezone)
      VALUES (${merchantId}, 'JKT', 'Jakarta Store', 'Asia/Jakarta')
      RETURNING id
    `)).id;

    // Store 2: Bali timezone (UTC+8) - cutoff 04:00 (from merchant settings)
    storeBali = (await insert(sql<{ id: string }>`
      INSERT INTO stores (merchant_id, code, name, timezone)
      VALUES (${merchantId}, 'BAL', 'Bali Store', 'Asia/Makassar')
      RETURNING id
    `)).id;

    await sql`INSERT INTO store_settings (store_id) VALUES (${storeJakarta}), (${storeBali})`.execute(db);

    qris = (await insert(sql<{ id: string }>`
      INSERT INTO merchant_payment_methods (merchant_id, payment_method_code)
      VALUES (${merchantId}, 'qris')
      RETURNING id
    `)).id;

    dish = (await insert(sql<{ id: string }>`
      INSERT INTO dishes (merchant_id, name, base_price, kind)
      VALUES (${merchantId}, 'Test Coffee', 30000, 'item')
      RETURNING id
    `)).id;

    // Order at Jakarta store: business date 2026-10-01
    const orderJkt = (await insert(sql<{ id: string }>`
      INSERT INTO orders (merchant_id, store_id, channel, business_date, order_no, placed_at, status, payment_status, subtotal, grand_total)
      VALUES (${merchantId}, ${storeJakarta}, 'dine_in', '2026-10-01', 'JKT-001', ${FIXED_NOW.toISOString()}, 'completed', 'paid', 30000, 30000)
      RETURNING id
    `)).id;

    await sql`INSERT INTO order_items (order_id, dish_id, name_snapshot, depth, unit_price, qty, line_total) VALUES (${orderJkt}, ${dish}, 'Test Coffee', 0, 30000, 1, 30000)`.execute(db);
    await sql`INSERT INTO payments (order_id, merchant_payment_method_id, amount, status, idempotency_key, paid_at) VALUES (${orderJkt}, ${qris}, 30000, 'paid', ${randomUUID()}, now())`.execute(db);

    // Order at Bali store: business date 2026-10-02
    const orderBali = (await insert(sql<{ id: string }>`
      INSERT INTO orders (merchant_id, store_id, channel, business_date, order_no, placed_at, status, payment_status, subtotal, grand_total)
      VALUES (${merchantId}, ${storeBali}, 'dine_in', '2026-10-02', 'BAL-001', ${FIXED_NOW.toISOString()}, 'completed', 'paid', 40000, 40000)
      RETURNING id
    `)).id;

    await sql`INSERT INTO order_items (order_id, dish_id, name_snapshot, depth, unit_price, qty, line_total) VALUES (${orderBali}, ${dish}, 'Test Coffee', 0, 40000, 1, 40000)`.execute(db);
    await sql`INSERT INTO payments (order_id, merchant_payment_method_id, amount, status, idempotency_key, paid_at) VALUES (${orderBali}, ${qris}, 40000, 'paid', ${randomUUID()}, now())`.execute(db);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("todaySales returns datesDiffer=true when stores are on different business dates", async () => {
    const scope: ReportScope = { merchantId, storeIds: null };
    const stores = await listReportStores(db, scope);
    
    const sales = await todaySales(db, scope, stores, FIXED_NOW);
    
    expect(sales.datesDiffer).toBe(true);
    expect(sales.orders).toBe(2); // 1 from each store
    expect(sales.net).toBe(70000); // 30000 + 40000
    // The date returned should be the first store's business date (anchor)
    const anchor = todayFor(stores, null, FIXED_NOW);
    expect(sales.date).toBe(anchor);
  });

  it("weeklyPerformance anchor date is the first store's business date", async () => {
    const scope: ReportScope = { merchantId, storeIds: null };
    const stores = await listReportStores(db, scope);
    
    const weekly = await weeklyPerformance(db, scope, stores, FIXED_NOW);
    
    // The anchor should be the first store's business date
    const anchor = todayFor(stores, null, FIXED_NOW);
    const { current, previous } = performancePeriods(anchor);
    expect(weekly.current.from).toBe(current.from);
    expect(weekly.current.to).toBe(current.to);
    expect(weekly.previous.from).toBe(previous.from);
    expect(weekly.previous.to).toBe(previous.to);
  });
});

function todayFor(stores: readonly ReportStore[], storeId: string | null | undefined, now = new Date()): string {
  const store = stores.find((s) => s.id === storeId) ?? stores[0];
  return businessDateAt(now, store?.timezone ?? "Asia/Jakarta", store?.cutoff ?? "04:00");
}

function performancePeriods(today: string) {
  const PERIOD_DAYS = 7;
  const addDays = (date: string, days: number) => {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };
  const end = addDays(today, -1);
  return {
    current: { from: addDays(end, -(PERIOD_DAYS - 1)), to: end },
    previous: { from: addDays(end, -(2 * PERIOD_DAYS - 1)), to: addDays(end, -PERIOD_DAYS) },
  };
}
