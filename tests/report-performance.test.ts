import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { formatChange, percentChange } from "@/lib/reports/change";
import type { DB } from "@/server/db/types";
import { parseReportFilter } from "@/server/reports/filters";
import { daySales, homePerformance, performancePeriods, weeklyPerformance } from "@/server/reports/performance";
import { salesReport } from "@/server/reports/sales";
import { listReportStores, type ReportScope } from "@/server/reports/scope";
import { freshDatabase, testDatabaseUrl } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

describe("percent change between two periods", () => {
  it("rounds to a whole percent, half away from zero in both directions", () => {
    expect(percentChange(150, 100)).toEqual({ kind: "change", percent: 50 });
    expect(percentChange(1005, 1000)).toEqual({ kind: "change", percent: 1 });
    expect(percentChange(995, 1000)).toEqual({ kind: "change", percent: -1 });
    expect(percentChange(1004, 1000)).toEqual({ kind: "change", percent: 0 });
    expect(percentChange(2, 3)).toEqual({ kind: "change", percent: -33 });
    expect(percentChange(66000, 60000)).toEqual({ kind: "change", percent: 10 });
  });

  it("reports a fall, including to nothing", () => {
    expect(percentChange(40, 100)).toEqual({ kind: "change", percent: -60 });
    expect(percentChange(0, 100)).toEqual({ kind: "change", percent: -100 });
  });

  it("calls sales after an empty previous period new instead of dividing by zero", () => {
    expect(percentChange(330000, 0)).toEqual({ kind: "new" });
    expect(percentChange(0, 0)).toEqual({ kind: "none" });
  });

  it("writes each kind for the card", () => {
    expect(formatChange({ kind: "change", percent: 175 })).toBe("+175%");
    expect(formatChange({ kind: "change", percent: -60 })).toBe("−60%");
    expect(formatChange({ kind: "change", percent: 0 })).toBe("0%");
    expect(formatChange({ kind: "new" })).toBe("baru");
    expect(formatChange({ kind: "none" })).toBe("tidak berubah");
  });
});

describe("performance periods", () => {
  it("compares the 7 business days before today with the 7 before them", () => {
    expect(performancePeriods("2026-10-08")).toEqual({
      current: { from: "2026-10-01", to: "2026-10-07" },
      previous: { from: "2026-09-24", to: "2026-09-30" },
    });
  });

  it("crosses a year boundary", () => {
    expect(performancePeriods("2026-01-03")).toEqual({
      current: { from: "2025-12-27", to: "2026-01-02" },
      previous: { from: "2025-12-20", to: "2025-12-26" },
    });
  });
});

describe("home performance without report.read", () => {
  it("returns nothing and never touches the database", async () => {
    const untouchable = new Proxy({} as Kysely<DB>, {
      get() {
        throw new Error("no query may run without report.read");
      },
    });
    const access = { merchantId: "00000000-0000-4000-8000-000000000001", membershipId: null, permissions: new Set(["menu.read", "store.read"]) };
    const reach = vi.fn(async () => null);
    await expect(homePerformance(untouchable, access, reach)).resolves.toBeNull();
    expect(reach).not.toHaveBeenCalled();
  });
});

const TODAY = "2026-10-08";

/**
 * Two weeks of a Nostro-shaped merchant with two stores (Jakarta and Bali time), sales that must not
 * count (cancelled, unpaid, expired, voided, today, before the window), and a second merchant.
 */
describe.skipIf(!testDatabaseUrl)("weekly performance against PostgreSQL", () => {
  let db: Kysely<DB>;
  const a = { merchant: "", tebet: "", canggu: "", kopi: "", croissant: "", americano: "", banana: "", matcha: "", limited: "" };
  const b = { merchant: "", kemang: "", kopi: "" };
  const c = { merchant: "", store: "" };

  const insert = async <T,>(query: ReturnType<typeof sql<T>>) => (await query.execute(db)).rows[0];
  let orderNo = 0;

  async function order(
    merchant: string,
    store: string,
    date: string,
    status: string,
    channel: string,
    grand: number,
    items: [string, string, number, boolean?][] = [],
    paymentStatus = status === "completed" ? "paid" : "unpaid",
    tableSession: string | null = null,
  ) {
    orderNo += 1;
    const { id } = await insert(sql<{ id: string }>`
      INSERT INTO orders (merchant_id, store_id, channel, business_date, order_no, placed_at, status, payment_status, subtotal, grand_total, table_session_id)
      VALUES (${merchant}, ${store}, ${channel}, ${date}::date, ${`NO-${orderNo}`}, ${`${date}T05:00:00Z`}::timestamptz, ${status},
              ${paymentStatus}, ${grand}, ${grand}, ${tableSession})
      RETURNING id`);
    for (const [dish, name, qty, voided] of items) {
      await sql`INSERT INTO order_items (order_id, depth, dish_id, name_snapshot, unit_price, qty, line_total, voided_at, voided_by, void_reason)
                VALUES (${id}, 0, ${dish}, ${name}, 1000, ${qty}, ${qty * 1000}, ${voided ? sql`now()` : null}, ${voided ? a.limited : null},
                        ${voided ? "Salah input" : null})`.execute(db);
    }
    return id;
  }

  beforeAll(async () => {
    db = await freshDatabase();
    const merchant = async (slug: string) => {
      const id = (await insert(sql<{ id: string }>`INSERT INTO merchants (name, slug) VALUES (${slug}, ${slug}) RETURNING id`)).id;
      await sql`INSERT INTO merchant_settings (merchant_id) VALUES (${id})`.execute(db);
      return id;
    };
    const store = async (merchantId: string, code: string, name: string, timezone: string) =>
      (await insert(sql<{ id: string }>`INSERT INTO stores (merchant_id, code, name, timezone) VALUES (${merchantId}, ${code}, ${name}, ${timezone}) RETURNING id`)).id;
    const dish = async (merchantId: string, name: string, price: number) =>
      (await insert(sql<{ id: string }>`INSERT INTO dishes (merchant_id, name, base_price) VALUES (${merchantId}, ${name}, ${price}) RETURNING id`)).id;

    a.merchant = await merchant("nostro-test");
    a.tebet = await store(a.merchant, "TEBET", "Nostro Tebet", "Asia/Jakarta");
    a.canggu = await store(a.merchant, "CANGGU", "Nostro Canggu", "Asia/Makassar");
    a.kopi = await dish(a.merchant, "Es Kopi Susu", 28000);
    a.croissant = await dish(a.merchant, "Croissant", 27000);
    a.americano = await dish(a.merchant, "Americano", 25000);
    a.banana = await dish(a.merchant, "Banana Bread", 25000);
    a.matcha = await dish(a.merchant, "Matcha Latte", 35000);

    // A store manager limited to Canggu.
    const user = await insert(sql<{ id: string }>`INSERT INTO users (email, full_name) VALUES ('made@nostro.test', 'Made Manajer') RETURNING id`);
    const role = await insert(sql<{ id: string }>`INSERT INTO roles (merchant_id, name) VALUES (${a.merchant}, 'Manajer toko') RETURNING id`);
    a.limited = (await insert(sql<{ id: string }>`
      INSERT INTO memberships (user_id, merchant_id, role_id, status) VALUES (${user.id}, ${a.merchant}, ${role.id}, 'active') RETURNING id`)).id;
    await sql`INSERT INTO membership_stores (merchant_id, membership_id, store_id) VALUES (${a.merchant}, ${a.limited}, ${a.canggu})`.execute(db);

    // Current week at Tebet: four sales (one partly refunded after a void: it counts at its repriced total).
    await order(a.merchant, a.tebet, "2026-10-01", "completed", "dine_in", 100000, [[a.kopi, "Es Kopi Susu", 2], [a.croissant, "Croissant", 1]]);
    await order(a.merchant, a.tebet, "2026-10-03", "completed", "takeaway", 60000, [[a.americano, "Americano", 3], [a.banana, "Banana Bread", 5, true]]);
    await order(a.merchant, a.tebet, "2026-10-04", "completed", "dine_in", 30000, [], "partially_refunded");
    await order(a.merchant, a.tebet, "2026-10-07", "completed", "gofood", 50000, [[a.croissant, "Croissant", 1]]);
    // Not sales: cancelled, waiting for payment, expired, refunded, and taken at the counter but not paid yet (#372).
    await order(a.merchant, a.tebet, "2026-10-04", "refunded", "dine_in", 30000, [], "refunded");
    await order(a.merchant, a.tebet, "2026-10-05", "placed", "dine_in", 45000, [[a.americano, "Americano", 9]], "pay_at_counter");
    await order(a.merchant, a.tebet, "2026-10-05", "cancelled", "dine_in", 200000, [[a.matcha, "Matcha Latte", 9]]);
    await order(a.merchant, a.tebet, "2026-10-06", "pending_payment", "takeaway", 300000, [[a.matcha, "Matcha Latte", 9]]);
    await order(a.merchant, a.tebet, "2026-10-06", "expired", "takeaway", 300000);
    // Today is still running, and 2026-09-23 is before the previous week.
    await order(a.merchant, a.tebet, TODAY, "completed", "dine_in", 500000, [[a.banana, "Banana Bread", 20]]);
    await order(a.merchant, a.tebet, "2026-09-23", "completed", "dine_in", 900000);
    // Previous week at Tebet.
    await order(a.merchant, a.tebet, "2026-09-24", "completed", "dine_in", 80000, [[a.kopi, "Es Kopi Susu", 4]]);
    await order(a.merchant, a.tebet, "2026-09-30", "completed", "takeaway", 40000);
    // Canggu opened this week.
    await order(a.merchant, a.canggu, "2026-10-02", "completed", "dine_in", 90000, [[a.matcha, "Matcha Latte", 2]]);


    b.merchant = await merchant("kopi-lain");
    b.kemang = await store(b.merchant, "KEMANG", "Kopi Lain Kemang", "Asia/Jakarta");
    b.kopi = await dish(b.merchant, "Es Kopi Susu", 30000);
    await order(b.merchant, b.kemang, "2026-10-02", "completed", "dine_in", 999000, [[b.kopi, "Es Kopi Susu", 33]]);

    c.merchant = await merchant("baru-buka");
    c.store = await store(c.merchant, "PUSAT", "Baru Buka Pusat", "Asia/Jakarta");
    await order(c.merchant, c.store, "2026-10-03", "cancelled", "dine_in", 45000);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const performanceOf = async (scope: ReportScope) => weeklyPerformance(db, scope, await listReportStores(db, scope), TODAY);

  it("compares this week with last week for every store of the merchant", async () => {
    const p = await performanceOf({ merchantId: a.merchant, storeIds: null });
    expect(p.empty).toBe(false);
    expect(p.current).toEqual({ from: "2026-10-01", to: "2026-10-07" });
    expect(p.totals).toEqual({
      current: { orders: 5, net: 330000, averageOrder: 66000 },
      previous: { orders: 2, net: 120000, averageOrder: 60000 },
    });
    expect(p.change).toEqual({
      net: { kind: "change", percent: 175 },
      orders: { kind: "change", percent: 150 },
      averageOrder: { kind: "change", percent: 10 },
    });
    expect(p.daily).toEqual([
      { date: "2026-10-01", orders: 1, net: 100000 },
      { date: "2026-10-02", orders: 1, net: 90000 },
      { date: "2026-10-03", orders: 1, net: 60000 },
      { date: "2026-10-04", orders: 1, net: 30000 },
      { date: "2026-10-05", orders: 0, net: 0 },
      { date: "2026-10-06", orders: 0, net: 0 },
      { date: "2026-10-07", orders: 1, net: 50000 },
    ]);
    // The voided Banana Bread, the cancelled and unpaid Matcha and today's sale are not counted.
    expect(p.topDish).toEqual({ dishId: a.americano, name: "Americano", qty: 3 });
    expect(p.topChannel).toEqual({ channel: "dine_in", orders: 3, net: 220000 });
    expect(p.stores).toEqual([
      {
        storeId: a.tebet,
        name: "Nostro Tebet",
        current: { orders: 4, net: 240000, averageOrder: 60000 },
        previous: { orders: 2, net: 120000, averageOrder: 60000 },
        change: { kind: "change", percent: 100 },
      },
      {
        storeId: a.canggu,
        name: "Nostro Canggu",
        current: { orders: 1, net: 90000, averageOrder: 90000 },
        previous: { orders: 0, net: 0, averageOrder: 0 },
        change: { kind: "new" },
      },
    ]);
  });

  it("counts the same orders as the sales report for the same range", async () => {
    const scope = { merchantId: a.merchant, storeIds: null };
    const p = await performanceOf(scope);
    const report = await salesReport(db, scope, parseReportFilter({ ...p.current }, TODAY));
    expect(p.totals.current.orders).toBe(report.summary.orders);
    expect(p.totals.current.net).toBe(report.summary.net);
    expect(p.daily).toEqual(report.daily);
    const topByQty = [...report.dishes].sort((x, y) => y.qty - x.qty || x.name.localeCompare(y.name))[0];
    expect(p.topDish).toEqual({ dishId: topByQty.dishId, name: topByQty.name, qty: topByQty.qty });
  });

  it("shows a store-limited member only their store", async () => {
    const p = await performanceOf({ merchantId: a.merchant, storeIds: [a.canggu] });
    expect(p.totals.current).toEqual({ orders: 1, net: 90000, averageOrder: 90000 });
    expect(p.totals.previous).toEqual({ orders: 0, net: 0, averageOrder: 0 });
    expect(p.change.net).toEqual({ kind: "new" });
    expect(p.topDish).toEqual({ dishId: a.matcha, name: "Matcha Latte", qty: 2 });
    expect(p.stores.map((s) => s.storeId)).toEqual([a.canggu]);
  });

  it("finds the store-limited member's stores through their membership", async () => {
    const p = await homePerformance(db, { merchantId: a.merchant, membershipId: a.limited, permissions: new Set(["report.read"]) }, undefined, new Date("2026-10-08T05:00:00Z"));
    expect(p?.stores.map((s) => s.name)).toEqual(["Nostro Canggu"]);
    expect(p?.totals.current.net).toBe(90000);
  });

  it("counts today's sales so far like the sales report for today, within the viewer's stores (#188)", async () => {
    await order(a.merchant, a.tebet, TODAY, "cancelled", "dine_in", 70000);
    await order(a.merchant, a.tebet, TODAY, "pending_payment", "takeaway", 40000);
    // An Rp0 order has nothing to pay, so it is never "belum dibayar" (#534). The rule reads the total,
    // so one at the till stands for one on a bill too.
    await order(a.merchant, a.tebet, TODAY, "placed", "takeaway", 0, [], "pay_at_counter");
    const scope = { merchantId: a.merchant, storeIds: null };
    const today = await daySales(db, scope, TODAY);
    // The takeaway order still waiting for its online payment is unpaid, as the order list's "masih menunggu
    // pembayaran" counts it; the cancelled one is in neither (#372), and neither is an Rp0 one (#534).
    expect(today).toEqual({ date: TODAY, orders: 1, net: 500000, unpaidOrders: 1, compedOrders: 0, compedMenuValue: 0 });
    const report = await salesReport(db, scope, parseReportFilter({ from: TODAY, to: TODAY }, TODAY));
    expect({ orders: today.orders, net: today.net, unpaidOrders: today.unpaidOrders }).toEqual({
      orders: report.summary.orders,
      net: report.summary.net,
      unpaidOrders: report.summary.unpaidOrders,
    });
    expect(await daySales(db, { merchantId: a.merchant, storeIds: [a.canggu] }, TODAY)).toEqual({ date: TODAY, orders: 0, net: 0, unpaidOrders: 0, compedOrders: 0, compedMenuValue: 0 });
    expect(await daySales(db, { merchantId: b.merchant, storeIds: [a.tebet] }, TODAY)).toEqual({ date: TODAY, orders: 0, net: 0, unpaidOrders: 0, compedOrders: 0, compedMenuValue: 0 });
    const home = await homePerformance(db, { merchantId: a.merchant, membershipId: null, permissions: new Set(["report.read"]) }, async () => null, new Date(`${TODAY}T05:00:00Z`));
    expect(home?.today).toEqual({ date: TODAY, orders: 1, net: 500000, unpaidOrders: 1, datesDiffer: false, compedOrders: 0, compedMenuValue: 0 });
  });

  it("counts each store's sales on its own business date for 'Penjualan hari ini' (review of #204)", async () => {
    // 20:30 UTC: 03:30 in Jakarta, still TODAY before the 04:00 cut-off; 04:30 in Makassar, already the next day.
    const home = await homePerformance(db, { merchantId: a.merchant, membershipId: null, permissions: new Set(["report.read"]) }, async () => null, new Date(`${TODAY}T20:30:00Z`));
    // Tebet's sale of TODAY counts, although Canggu, listed first, has moved on.
    expect(home?.today).toMatchObject({ orders: 1, net: 500000 });
    // No single date describes that total, so the card's link must not claim one (#262).
    expect(home?.today.datesDiffer).toBe(true);
  });

  it("reads each store's week on its own business date when the stores' days differ (#140)", async () => {
    // 20:30 UTC: 03:30 in Jakarta, still TODAY before the 04:00 cut-off; 04:30 in Makassar, already the next day.
    // Canggu (Makassar) is listed first, so the card's dates are its; Tebet's week still ends at its own yesterday.
    const home = await homePerformance(db, { merchantId: a.merchant, membershipId: null, permissions: new Set(["report.read"]) }, async () => null, new Date(`${TODAY}T20:30:00Z`));
    expect(home!.current).toEqual({ from: "2026-10-02", to: "2026-10-08" });
    // The same totals as with one clock on TODAY: Tebet's sale of TODAY (still running there) is not in its week,
    // and its 2026-10-01 sale is in its current week, not its previous one.
    expect(home!.totals).toEqual({
      current: { orders: 5, net: 330000, averageOrder: 66000 },
      previous: { orders: 2, net: 120000, averageOrder: 60000 },
    });
    expect(home!.stores.map((s) => [s.name, s.current.net, s.previous.net])).toEqual([
      ["Nostro Tebet", 240000, 120000],
      ["Nostro Canggu", 90000, 0],
    ]);
    // Tebet's days are drawn on Canggu's calendar: its yesterday (2026-10-07) is the card's yesterday (2026-10-08).
    expect(home!.daily).toEqual([
      { date: "2026-10-02", orders: 2, net: 190000 },
      { date: "2026-10-03", orders: 0, net: 0 },
      { date: "2026-10-04", orders: 1, net: 60000 },
      { date: "2026-10-05", orders: 1, net: 30000 },
      { date: "2026-10-06", orders: 0, net: 0 },
      { date: "2026-10-07", orders: 0, net: 0 },
      { date: "2026-10-08", orders: 1, net: 50000 },
    ]);
    expect(home!.topDish).toEqual({ dishId: a.americano, name: "Americano", qty: 3 });
    expect(home!.topChannel).toEqual({ channel: "dine_in", orders: 3, net: 220000 });
    // Each store matches the sales report for that store on its own dates.
    const tebet = await salesReport(db, { merchantId: a.merchant, storeIds: null }, parseReportFilter({ store: a.tebet, from: "2026-10-01", to: "2026-10-07" }, TODAY));
    expect(tebet.summary.net).toBe(home!.stores.find((s) => s.storeId === a.tebet)!.current.net);
  });

  it("keeps a store whose day is ahead of the first store's, with cut-offs 04:00 and 00:00 at 00:30 WIB (review of #294)", async () => {
    const d = (await insert(sql<{ id: string }>`INSERT INTO merchants (name, slug) VALUES ('dua-cutoff', 'dua-cutoff') RETURNING id`)).id;
    await sql`INSERT INTO merchant_settings (merchant_id) VALUES (${d})`.execute(db);
    const store = async (code: string, name: string, cutoff: string) => {
      const id = (await insert(sql<{ id: string }>`INSERT INTO stores (merchant_id, code, name, timezone) VALUES (${d}, ${code}, ${name}, 'Asia/Jakarta') RETURNING id`)).id;
      await sql`INSERT INTO store_settings (store_id, business_day_cutoff) VALUES (${id}, ${cutoff}::time)`.execute(db);
      return id;
    };
    // Alpha sorts first, so it is the card's anchor; its day still is TODAY at 00:30 (cut-off 04:00).
    const alpha = await store("ALPHA", "Alpha", "04:00");
    // Beta's day turned at midnight, so it is a day ahead of Alpha.
    const beta = await store("BETA", "Beta", "00:00");
    await order(d, alpha, "2026-10-07", "completed", "dine_in", 10000);
    // Beta's yesterday, and the first day of its window: both belong in its week.
    await order(d, beta, TODAY, "completed", "dine_in", 70000);
    await order(d, beta, "2026-10-02", "completed", "dine_in", 5000);
    // Beta's own today, still running: not in the card.
    await order(d, beta, "2026-10-09", "completed", "dine_in", 900000);
    // 00:30 WIB on 2026-10-09.
    const home = await homePerformance(db, { merchantId: d, membershipId: null, permissions: new Set(["report.read"]) }, async () => null, new Date("2026-10-08T17:30:00Z"));
    expect(home!.current).toEqual({ from: "2026-10-01", to: "2026-10-07" });
    expect(home!.stores.map((s) => [s.name, s.current.net])).toEqual([
      ["Beta", 75000],
      ["Alpha", 10000],
    ]);
    expect(home!.totals.current).toMatchObject({ orders: 3, net: 85000 });
    // Beta's yesterday is drawn on the card's yesterday, next to Alpha's.
    expect(home!.daily.at(-1)).toEqual({ date: "2026-10-07", orders: 2, net: 80000 });
    expect(home!.daily.reduce((sum, day) => sum + day.net, 0)).toBe(85000);
    const own = await salesReport(db, { merchantId: d, storeIds: null }, parseReportFilter({ store: beta, from: "2026-10-02", to: TODAY }, "2026-10-09"));
    expect(own.summary.net).toBe(75000);
  });

  it("reads the card's 14 days through an index on merchant and business date (#140)", async () => {
    const index = await sql<{ indexdef: string }>`SELECT indexdef FROM pg_indexes WHERE indexname = 'orders_merchant_business_date'`.execute(db);
    expect(index.rows.map((r) => r.indexdef)).toEqual(["CREATE INDEX orders_merchant_business_date ON public.orders USING btree (merchant_id, business_date)"]);
    // The planner may still pick a scan on a table this small, so seq scans are switched off for the check.
    const plan = await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL enable_seqscan = off`.execute(trx);
      return sql<{ "QUERY PLAN": string }>`
        EXPLAIN SELECT o.business_date, count(*) FROM orders o
         WHERE o.merchant_id = ${a.merchant}::uuid AND o.business_date BETWEEN '2026-09-24'::date AND '2026-10-07'::date
         GROUP BY 1`.execute(trx);
    });
    expect(plan.rows.map((r) => r["QUERY PLAN"]).join("\n")).toContain("orders_merchant_business_date");
  });

  it("never mixes in another merchant's sales", async () => {
    const p = await performanceOf({ merchantId: b.merchant, storeIds: null });
    expect(p.totals.current).toEqual({ orders: 1, net: 999000, averageOrder: 999000 });
    expect(p.topDish).toEqual({ dishId: b.kopi, name: "Es Kopi Susu", qty: 33 });
    expect(p.stores.map((s) => s.name)).toEqual(["Kopi Lain Kemang"]);
    // A store id of merchant A in merchant B's scope matches nothing.
    const crossed = await weeklyPerformance(db, { merchantId: b.merchant, storeIds: [a.tebet] }, [], TODAY);
    expect(crossed.empty).toBe(true);
  });

  it("is empty for a merchant whose only order was cancelled, with every store at zero", async () => {
    const p = await performanceOf({ merchantId: c.merchant, storeIds: null });
    expect(p.empty).toBe(true);
    expect(p.totals.current).toEqual({ orders: 0, net: 0, averageOrder: 0 });
    expect(p.change.net).toEqual({ kind: "none" });
    expect(p.topDish).toBeNull();
    expect(p.topChannel).toBeNull();
    expect(p.daily.every((d) => d.orders === 0 && d.net === 0)).toBe(true);
    expect(p.stores).toEqual([
      {
        storeId: c.store,
        name: "Baru Buka Pusat",
        current: { orders: 0, net: 0, averageOrder: 0 },
        previous: { orders: 0, net: 0, averageOrder: 0 },
        change: { kind: "none" },
      },
    ]);
  });

  // Review 5572836877 of #398: sales are paid orders only (#372), but a merchant whose orders are still
  // on a table bill or unpaid at the counter has traded, so the card is not "Belum ada penjualan".
  it("is not empty for a merchant whose only orders are still unpaid at the till, and counts no sale", async () => {
    // An order on a table bill needs its open table session (orders_check1).
    const table = await insert(sql<{ id: string }>`INSERT INTO dining_tables (store_id, code, qr_token) VALUES (${c.store}, 'T1', gen_random_uuid()::text) RETURNING id`);
    const session = await insert(sql<{ id: string }>`INSERT INTO table_sessions (store_id, table_id, status) VALUES (${c.store}, ${table.id}, 'open') RETURNING id`);
    const bill = await order(c.merchant, c.store, "2026-10-04", "placed", "dine_in", 60000, [], "on_bill", session.id);
    const counter = await order(c.merchant, c.store, "2026-10-05", "placed", "takeaway", 30000, [], "pay_at_counter");
    try {
      const p = await performanceOf({ merchantId: c.merchant, storeIds: null });
      expect(p.empty).toBe(false);
      expect(p.totals.current).toEqual({ orders: 0, net: 0, averageOrder: 0 });
      expect(p.topDish).toBeNull();
      // "Penjualan hari ini" names them too, with no sale counted (review 5575155018 of #398).
      expect(await daySales(db, { merchantId: c.merchant, storeIds: null }, "2026-10-04")).toEqual({ date: "2026-10-04", orders: 0, net: 0, unpaidOrders: 1, compedOrders: 0, compedMenuValue: 0 });
    } finally {
      await sql`DELETE FROM orders WHERE id IN (${bill}, ${counter})`.execute(db);
      await sql`DELETE FROM table_sessions WHERE id = ${session.id}`.execute(db);
      await sql`DELETE FROM dining_tables WHERE id = ${table.id}`.execute(db);
    }
  });

  it("is empty for a member limited to no store", async () => {
    const p = await performanceOf({ merchantId: a.merchant, storeIds: [] });
    expect(p.empty).toBe(true);
    expect(p.stores).toEqual([]);
  });
});
