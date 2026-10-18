import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildSummary } from "@/lib/owner-summary/content";
import type { DB } from "@/server/db/types";
import { isoWeekday } from "@/lib/owner-summary/schedule";
import { loadSummaryFacts, merchantClock } from "@/server/owner-summary/facts";
import { salesReport } from "@/server/reports/sales";
import { freshDatabase, testDatabaseUrl } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const DAY = "2026-10-15"; // a Thursday
const LAST_WEEK = "2026-10-08";
const ENV = { NODE_ENV: "test", STUDIO_BASE_URL: "https://studio.servana.test" };

/**
 * Nostro on a Thursday at three stores: Tebet steady, RSPI Bintaro down a third, Kemang marked closed,
 * a voided croissant, a cancelled order, one flagged shift whose cashier is named Rina, a sold-out
 * dish and a low ingredient. A second merchant has bigger sales the summary must never count.
 */
describe.skipIf(!testDatabaseUrl)("daily summary against PostgreSQL", () => {
  let db: Kysely<DB>;
  const a = { merchant: "", tebet: "", rspi: "", kemang: "", owner: "", cashier: "", kopi: "", croissant: "" };
  const b = { merchant: "", store: "", kopi: "" };
  let seq = 0;

  const one = async <T,>(query: ReturnType<typeof sql<T>>) => (await query.execute(db)).rows[0];

  async function order(merchant: string, store: string, date: string, subtotal: number, status = "completed") {
    seq++;
    return (
      await one(sql<{ id: string }>`
        INSERT INTO orders (merchant_id, store_id, channel, business_date, order_no, placed_at, status, payment_status, subtotal, grand_total)
        VALUES (${merchant}, ${store}, 'dine_in', ${date}::date, ${`N-${seq}`}, ${`${date}T05:00:00Z`}::timestamptz, ${status},
                ${status === "cancelled" ? "unpaid" : "paid"}, ${subtotal}, ${subtotal})
        RETURNING id`)
    ).id;
  }

  async function item(orderId: string, dish: string, name: string, price: number, voided = false) {
    await sql`
      INSERT INTO order_items (order_id, depth, dish_id, name_snapshot, unit_price, qty, line_total, voided_at, voided_by, void_reason)
      VALUES (${orderId}, 0, ${dish}, ${name}, ${price}, 1, ${price}, ${voided ? sql`now()` : null}, ${voided ? a.cashier : null}, ${voided ? "Salah input" : null})`.execute(db);
  }

  async function member(merchant: string, name: string) {
    const user = await one(sql<{ id: string }>`INSERT INTO users (email, full_name) VALUES (${`${name.toLowerCase()}-${merchant.slice(0, 6)}@nostro.test`}, ${name}) RETURNING id`);
    const role = await one(sql<{ id: string }>`INSERT INTO roles (merchant_id, name) VALUES (${merchant}, ${`Peran ${name}`}) RETURNING id`);
    return (await one(sql<{ id: string }>`INSERT INTO memberships (user_id, merchant_id, role_id, status) VALUES (${user.id}, ${merchant}, ${role.id}, 'active') RETURNING id`)).id;
  }

  beforeAll(async () => {
    db = await freshDatabase();
    const merchant = async (name: string, slug: string) => {
      const id = (await one(sql<{ id: string }>`INSERT INTO merchants (name, slug) VALUES (${name}, ${slug}) RETURNING id`)).id;
      await sql`INSERT INTO merchant_settings (merchant_id) VALUES (${id})`.execute(db);
      return id;
    };
    const store = async (merchantId: string, code: string, name: string, at: string) =>
      (await one(sql<{ id: string }>`INSERT INTO stores (merchant_id, code, name, created_at) VALUES (${merchantId}, ${code}, ${name}, ${at}::timestamptz) RETURNING id`)).id;
    const dish = async (merchantId: string, name: string, price: number, trackStock = false) =>
      (await one(sql<{ id: string }>`INSERT INTO dishes (merchant_id, name, base_price, track_stock) VALUES (${merchantId}, ${name}, ${price}, ${trackStock}) RETURNING id`)).id;

    a.merchant = await merchant("Nostro Cafe", "nostro-test");
    a.tebet = await store(a.merchant, "TBT", "Nostro Tebet", "2026-01-01T00:00:00Z");
    a.rspi = await store(a.merchant, "RSPI", "RSPI Bintaro", "2026-02-01T00:00:00Z");
    a.kemang = await store(a.merchant, "KMG", "Nostro Kemang", "2026-03-01T00:00:00Z");
    a.owner = await member(a.merchant, "Jamal");
    a.cashier = await member(a.merchant, "Rina");
    a.kopi = await dish(a.merchant, "Es Kopi Susu", 28000);
    a.croissant = await dish(a.merchant, "Almond Croissant", 32000, true);

    b.merchant = await merchant("Kopi Lain", "kopi-lain");
    b.store = await store(b.merchant, "KMG", "Kopi Lain Kemang", "2026-01-01T00:00:00Z");
    b.kopi = await dish(b.merchant, "Es Kopi Susu", 30000);

    // Last Thursday: Tebet 1.0 jt, RSPI 0.9 jt.
    for (let i = 0; i < 10; i++) await item(await order(a.merchant, a.tebet, LAST_WEEK, 100_000), a.kopi, "Es Kopi Susu", 100_000);
    for (let i = 0; i < 9; i++) await item(await order(a.merchant, a.rspi, LAST_WEEK, 100_000), a.kopi, "Es Kopi Susu", 100_000);
    // This Thursday: Tebet 1.05 jt (+5%), RSPI 0.6 jt (-33%), Kemang closed.
    for (let i = 0; i < 7; i++) await item(await order(a.merchant, a.tebet, DAY, 150_000), a.kopi, "Es Kopi Susu", 150_000);
    for (let i = 0; i < 6; i++) await item(await order(a.merchant, a.rspi, DAY, 100_000), a.kopi, "Es Kopi Susu", 100_000);
    const withVoid = await order(a.merchant, a.tebet, DAY, 28_000);
    await item(withVoid, a.kopi, "Es Kopi Susu", 28_000);
    await item(withVoid, a.croissant, "Almond Croissant", 32_000, true);
    await order(a.merchant, a.rspi, DAY, 56_000, "cancelled");
    await sql`INSERT INTO store_closures (store_id, closed_on, reason) VALUES (${a.kemang}, ${DAY}::date, 'Renovasi')`.execute(db);
    // The other merchant sells much more and has its own closure; none of it may show.
    for (let i = 0; i < 5; i++) await item(await order(b.merchant, b.store, DAY, 900_000), b.kopi, "Es Kopi Susu", 900_000);

    // A closed shift at Tebet, already scored and flagged; its cashier is Rina.
    const shift = await one(sql<{ id: string }>`
      INSERT INTO cashier_shifts (store_id, opened_by, closed_by, status, opened_at, closed_at, business_date, expected_cash, counted_cash)
      VALUES (${a.tebet}, ${a.cashier}, ${a.cashier}, 'closed', '2026-10-15T08:00:00Z', '2026-10-15T15:00:00Z', ${DAY}::date, 500000, 300000)
      RETURNING id`);
    await sql`
      INSERT INTO shift_anomalies (shift_id, merchant_id, store_id, cashier_id, business_date, closed_at, metrics, reasons, score, flagged, rules_version)
      VALUES (${shift.id}, ${a.merchant}, ${a.tebet}, ${a.cashier}, ${DAY}::date, '2026-10-15T15:00:00Z', '{}'::jsonb,
              ${JSON.stringify([{ signal: "cash_difference", short: "selisih kas Rp200.000", text: "Selisih kas Rp200.000." }])}::jsonb, 40, true, 2)`.execute(db);
    // Low ingredient at RSPI.
    const milk = await one(sql<{ id: string }>`
      INSERT INTO ingredients (merchant_id, name, unit, pack_qty_milli, pack_cost, low_stock_milli) VALUES (${a.merchant}, 'Susu UHT', 'ml', 1000000, 20000, 2000000) RETURNING id`);
    await sql`INSERT INTO ingredient_stock (merchant_id, store_id, ingredient_id, qty_on_hand_milli) VALUES (${a.merchant}, ${a.rspi}, ${milk.id}, 500000)`.execute(db);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("reads the same figures as Laporan, for this merchant only, and never a cashier's name", async () => {
    const facts = await loadSummaryFacts(db, a.merchant, DAY, ENV.STUDIO_BASE_URL);
    const report = await salesReport(db, { merchantId: a.merchant, storeIds: null }, { storeId: null, from: DAY, to: DAY, channel: null });
    expect(facts.totals.net).toBe(report.summary.net);
    expect(facts.totals).toEqual({ orders: 14, net: 1_678_000, lastWeekOrders: 19, lastWeekNet: 1_900_000 });
    expect(facts.stores.map((s) => [s.name, s.closed, s.net, s.lastWeekNet])).toEqual([
      ["Nostro Kemang", true, 0, 0],
      ["Nostro Tebet", false, 1_078_000, 1_000_000],
      ["RSPI Bintaro", false, 600_000, 900_000],
    ]);
    expect(facts.cancelledOrders).toBe(1);
    expect(facts).toMatchObject({ voidedItems: 1, voidedValue: 32_000 });
    expect(facts.flaggedShifts).toEqual([{ storeName: "Nostro Tebet", openedAt: "15.00" }]);
    expect(facts.soldOut).toEqual([
      { dish: "Almond Croissant", store: "Nostro Kemang" },
      { dish: "Almond Croissant", store: "Nostro Tebet" },
      { dish: "Almond Croissant", store: "RSPI Bintaro" },
    ]);
    expect(facts.lowIngredients).toEqual([{ ingredient: "Susu UHT", store: "RSPI Bintaro" }]);

    const body = buildSummary(facts).body;
    expect(body).toContain("Penjualan bersih Rp1,7 jt dari 14 pesanan, turun 12% dari Kamis lalu.");
    expect(body).toContain("RSPI Bintaro turun 33%; Nostro Kemang tutup hari ini.");
    expect(body).toContain("1 shift perlu dilihat: Nostro Tebet 15.00.");
    expect(body).not.toMatch(/Rina|Kopi Lain/);
    // Every link opens a Studio page of this merchant, which asks for a login.
    for (const link of body.match(/https?:\/\/\S+/g) ?? []) expect(link.startsWith("https://studio.servana.test/admin/m/nostro-test/")).toBe(true);
  });

  it("counts the voids of an order Counter cancelled by voiding its last item", async () => {
    // Counter cancels an order once its last item is voided (src/server/counter/orders.ts): the
    // order is cancelled and unpaid, its one item voided.
    const gone = await order(a.merchant, a.tebet, DAY, 56_000, "cancelled");
    await item(gone, a.croissant, "Almond Croissant", 56_000, true);
    // An order still waiting for an online payment never reached the till: its void is not counted.
    const waiting = await order(a.merchant, a.tebet, DAY, 40_000, "pending_payment");
    await item(waiting, a.kopi, "Kopi Susu Gula", 40_000, true);
    const facts = await loadSummaryFacts(db, a.merchant, DAY, ENV.STUDIO_BASE_URL);
    expect(facts).toMatchObject({ cancelledOrders: 2, voidedItems: 2, voidedValue: 32_000 + 56_000 });
    expect(buildSummary(facts).body).toContain("Batal: 2 pesanan dibatalkan, 2 item dibatalkan (Rp88 rb).");
    await sql`DELETE FROM orders WHERE id IN (${gone}, ${waiting})`.execute(db);
  });

  it("sets the automatic send time from the stores' own hours, not a channel's", async () => {
    const thursday = isoWeekday(DAY);
    await sql`INSERT INTO store_hours (store_id, day_of_week, open_time, close_time, channel) VALUES (${a.tebet}, ${thursday}, '08:00', '21:00', NULL)`.execute(db);
    expect((await merchantClock(db, a.merchant, null)).offsetFor(DAY)).toBe(21 * 60 + 30);
    // A takeaway-only row that closes later must not move the summary.
    await sql`INSERT INTO store_hours (store_id, day_of_week, open_time, close_time, channel) VALUES (${a.tebet}, ${thursday}, '08:00', '23:00', 'takeaway')`.execute(db);
    expect((await merchantClock(db, a.merchant, null)).offsetFor(DAY)).toBe(21 * 60 + 30);
    await sql`DELETE FROM store_hours WHERE store_id = ${a.tebet}`.execute(db);
  });
});
