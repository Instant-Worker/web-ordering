import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/types";
import { parseOrderFilter, parseReportFilter } from "@/server/reports/filters";
import { exportStudioOrders, getStudioOrder, listStudioOrders } from "@/server/reports/orders";
import { salesReport } from "@/server/reports/sales";
import { listReportStores, todayFor, type ReportScope } from "@/server/reports/scope";
import { freshDatabase, testDatabaseUrl } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const DAY = "2026-10-01";
const NEXT = "2026-10-02";

/**
 * Orders shaped like a Nostro day at two stores (Jakarta and Bali time) plus a second merchant whose
 * orders share numbers and methods and must never show up.
 */
describe.skipIf(!testDatabaseUrl)("Studio order list and sales report against PostgreSQL", () => {
  let db: Kysely<DB>;
  const a = { merchant: "", tebet: "", bali: "", staff: "", qris: "", cash: "", kopi: "", large: "", croissant: "", americano: "", banana: "", matcha: "" };
  const b = { merchant: "", kemang: "", qris: "", kopi: "" };
  const orders: Record<string, string> = {};

  const insert = async <T,>(query: ReturnType<typeof sql<T>>) => (await query.execute(db)).rows[0];

  async function order(input: {
    key: string;
    merchant: string;
    store: string;
    no: string;
    date: string;
    placedAt: string;
    status: string;
    paymentStatus: string;
    channel?: string;
    subtotal: number;
    discount?: number;
    charge?: number;
    rounding?: number;
    customer?: string;
    tableSession?: string;
  }) {
    const grand = input.subtotal - (input.discount ?? 0) + (input.charge ?? 0) + (input.rounding ?? 0);
    const row = await insert(sql<{ id: string }>`
      INSERT INTO orders (merchant_id, store_id, channel, business_date, order_no, placed_at, status, payment_status,
                          subtotal, discount_total, charge_total, rounding_amount, grand_total, customer_name, guest_count, table_session_id)
      VALUES (${input.merchant}, ${input.store}, ${input.channel ?? "dine_in"}, ${input.date}::date, ${input.no}, ${input.placedAt}::timestamptz,
              ${input.status}, ${input.paymentStatus}, ${input.subtotal}, ${input.discount ?? 0}, ${input.charge ?? 0},
              ${input.rounding ?? 0}, ${grand}, ${input.customer ?? null}, 2, ${input.tableSession ?? null})
      RETURNING id`);
    orders[input.key] = row.id;
    return row.id;
  }

  async function item(orderId: string, dish: string, name: string, qty: number, unit: number, extra: { parent?: string; option?: string; voided?: boolean } = {}) {
    const row = await insert(sql<{ id: string }>`
      INSERT INTO order_items (order_id, parent_order_item_id, customization_option_id, depth, dish_id, name_snapshot,
                               group_name_snapshot, unit_price, qty, line_total, voided_at, voided_by, void_reason)
      VALUES (${orderId}, ${extra.parent ?? null}, ${extra.option ?? null}, ${extra.parent ? 1 : 0}, ${dish}, ${name},
              ${extra.parent ? "Ukuran" : null}, ${unit}, ${qty}, ${unit * qty},
              ${extra.voided ? sql`now()` : null}, ${extra.voided ? a.staff : null}, ${extra.voided ? "Salah input" : null})
      RETURNING id`);
    return row.id;
  }

  async function payment(orderId: string, method: string, amount: number, status = "paid") {
    return (
      await insert(sql<{ id: string }>`
        INSERT INTO payments (order_id, merchant_payment_method_id, amount, status, idempotency_key, paid_at)
        VALUES (${orderId}, ${method}, ${amount}, ${status}, ${randomUUID()}, ${status === "paid" ? sql`now()` : null})
        RETURNING id`)
    ).id;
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
    const dish = async (merchantId: string, name: string, price: number, kind = "item") =>
      (await insert(sql<{ id: string }>`INSERT INTO dishes (merchant_id, name, base_price, kind) VALUES (${merchantId}, ${name}, ${price}, ${kind}) RETURNING id`)).id;
    const method = async (merchantId: string, code: string) =>
      (await insert(sql<{ id: string }>`INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) VALUES (${merchantId}, ${code}) RETURNING id`)).id;

    a.merchant = await merchant("nostro-test");
    a.tebet = await store(a.merchant, "TEBET", "Nostro Tebet", "Asia/Jakarta");
    a.bali = await store(a.merchant, "CANGGU", "Nostro Canggu", "Asia/Makassar");
    a.qris = await method(a.merchant, "qris");
    a.cash = await method(a.merchant, "cash_at_counter");
    a.kopi = await dish(a.merchant, "Es Kopi Susu", 28000);
    const largeDish = await dish(a.merchant, "Large", 0, "modifier");
    a.croissant = await dish(a.merchant, "Croissant", 27000);
    a.americano = await dish(a.merchant, "Americano", 25000);
    a.banana = await dish(a.merchant, "Banana Bread", 25000);
    a.matcha = await dish(a.merchant, "Matcha Latte", 35000);
    const group = await insert(sql<{ id: string }>`
      INSERT INTO customization_groups (merchant_id, parent_dish_id, name, min_select) VALUES (${a.merchant}, ${a.kopi}, 'Ukuran', 1) RETURNING id`);
    a.large = (await insert(sql<{ id: string }>`
      INSERT INTO customization_options (merchant_id, group_id, child_dish_id, price_delta) VALUES (${a.merchant}, ${group.id}, ${largeDish}, 6000) RETURNING id`)).id;
    const user = await insert(sql<{ id: string }>`INSERT INTO users (email, full_name) VALUES ('rina@nostro.test', 'Rina Kasir') RETURNING id`);
    const role = await insert(sql<{ id: string }>`INSERT INTO roles (merchant_id, name) VALUES (${a.merchant}, 'Kasir') RETURNING id`);
    a.staff = (await insert(sql<{ id: string }>`
      INSERT INTO memberships (user_id, merchant_id, role_id, status) VALUES (${user.id}, ${a.merchant}, ${role.id}, 'active') RETURNING id`)).id;

    b.merchant = await merchant("kopi-lain");
    b.kemang = await store(b.merchant, "KEMANG", "Kopi Lain Kemang", "Asia/Jakarta");
    b.qris = await method(b.merchant, "qris");
    b.kopi = await dish(b.merchant, "Es Kopi Susu", 30000);

    // 23:30 in Jakarta on DAY: the last sale of the day at Tebet.
    const late = await order({
      key: "late", merchant: a.merchant, store: a.tebet, no: "TBT-0001", date: DAY, placedAt: "2026-10-01T16:30:00Z",
      status: "completed", paymentStatus: "paid", channel: "takeaway", subtotal: 95000, discount: 5000, charge: 9000, customer: "Rani",
    });
    const kopi = await item(late, a.kopi, "Es Kopi Susu", 2, 28000);
    await item(late, a.kopi, "Large", 2, 6000, { parent: kopi, option: a.large });
    await item(late, a.croissant, "Croissant", 1, 27000);
    await sql`INSERT INTO order_charges (order_id, type, name, sequence, base, rate, base_amount, amount, code, rounding)
              VALUES (${late}, 'tax', 'PB1', 1, 'subtotal', 10, 90000, 9000, 'pb1', 'round')`.execute(db);
    await sql`INSERT INTO order_discounts (order_id, name, amount, reason, applied_by) VALUES (${late}, 'Promo member', 5000, 'Member', ${a.staff})`.execute(db);
    await payment(late, a.qris, 99000);
    await sql`INSERT INTO order_status_history (order_id, to_status, actor_type, note) VALUES (${late}, 'placed', 'customer', 'Servana Order')`.execute(db);
    await sql`INSERT INTO order_status_history (order_id, from_status, to_status, actor_type, actor_id)
              VALUES (${late}, 'placed', 'completed', 'staff', ${a.staff})`.execute(db);

    // 10:00 in Jakarta, paid at the counter, one dish voided.
    const morning = await order({
      key: "morning", merchant: a.merchant, store: a.tebet, no: "TBT-0002", date: DAY, placedAt: "2026-10-01T03:00:00Z",
      status: "ready", paymentStatus: "paid", subtotal: 25000,
    });
    await item(morning, a.americano, "Americano", 1, 25000);
    await item(morning, a.banana, "Banana Bread", 1, 25000, { voided: true });
    await payment(morning, a.cash, 25000);

    const cancelled = await order({ key: "cancelled", merchant: a.merchant, store: a.tebet, no: "TBT-0003", date: DAY, placedAt: "2026-10-01T04:00:00Z", status: "cancelled", paymentStatus: "unpaid", subtotal: 35000 });
    await item(cancelled, a.matcha, "Matcha Latte", 1, 35000);
    const pending = await order({ key: "pending", merchant: a.merchant, store: a.tebet, no: "TBT-0004", date: DAY, placedAt: "2026-10-01T05:00:00Z", status: "pending_payment", paymentStatus: "pending", subtotal: 50000 });
    await item(pending, a.matcha, "Matcha Latte", 1, 50000);
    await payment(pending, a.qris, 50000, "pending");
    await order({ key: "expired", merchant: a.merchant, store: a.tebet, no: "TBT-0005", date: DAY, placedAt: "2026-10-01T05:30:00Z", status: "expired", paymentStatus: "unpaid", subtotal: 40000 });

    // Marked refunded after payment: it gave its money back, so it sold nothing (#372); the day close
    // still counts it, and its payment and refund stay on the money side as there.
    const refunded = await order({ key: "refunded", merchant: a.merchant, store: a.tebet, no: "TBT-0006", date: DAY, placedAt: "2026-10-01T06:00:00Z", status: "refunded", paymentStatus: "refunded", subtotal: 30000 });
    await item(refunded, a.croissant, "Croissant", 1, 30000);
    const refundedPayment = await payment(refunded, a.qris, 30000);
    await sql`INSERT INTO refunds (order_id, payment_id, amount, reason, status) VALUES (${refunded}, ${refundedPayment}, 30000, 'Pesanan salah', 'succeeded')`.execute(db);

    // The next business day at Tebet.
    const next = await order({ key: "next", merchant: a.merchant, store: a.tebet, no: "TBT-0001", date: NEXT, placedAt: "2026-10-02T02:00:00Z", status: "completed", paymentStatus: "paid", subtotal: 20000 });
    await item(next, a.americano, "Americano", 1, 20000);

    // A minute before "late" it is 00:29 in Bali: before the 04:00 cutoff, so still DAY there.
    const bali = await order({ key: "bali", merchant: a.merchant, store: a.bali, no: "CGU-0001", date: DAY, placedAt: "2026-10-01T16:29:00Z", status: "completed", paymentStatus: "paid", subtotal: 56000 });
    await item(bali, a.kopi, "Es Kopi Susu", 2, 28000);
    await payment(bali, a.qris, 56000);

    // Another merchant with the same order number and a larger sale.
    const other = await order({ key: "other", merchant: b.merchant, store: b.kemang, no: "TBT-0001", date: DAY, placedAt: "2026-10-01T09:00:00Z", status: "completed", paymentStatus: "paid", subtotal: 999000 });
    await item(other, b.kopi, "Es Kopi Susu", 33, 30000);
    await payment(other, b.qris, 999000);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  const owner = (): ReportScope => ({ merchantId: a.merchant, storeIds: null });
  const dayFilter = (extra: Record<string, string> = {}) => parseReportFilter({ from: DAY, to: DAY, ...extra }, DAY);
  const orderFilter = (extra: Record<string, string> = {}) => parseOrderFilter({ from: DAY, to: DAY, ...extra }, DAY);

  describe("sales report", () => {
    it("counts paid orders as sales and leaves out unpaid, expired, cancelled and refunded ones (#372)", async () => {
      const report = await salesReport(db, owner(), dayFilter());
      expect(report.summary).toEqual({
        orders: 3,
        cancelledOrders: 1,
        // TBT-0004, still waiting for its online payment: the order list's awaitingCount for DAY. The
        // cancelled, expired and refunded orders are in neither (#372).
        unpaidOrders: 1,
        guests: 6,
        gross: 95000 + 25000 + 56000,
        discounts: 5000,
        charges: 9000,
        rounding: 0,
        net: 99000 + 25000 + 56000,
        averageOrder: Math.round(180000 / 3),
        // The money side is the day close's: the refunded order's payment and its refund.
        paid: 99000 + 25000 + 30000 + 56000,
        refunds: 30000,
        compedOrders: 0,
        compedMenuValue: 0,
      });
      expect(report.daily).toEqual([{ date: DAY, orders: 3, net: 180000 }]);
      expect(report.stores).toEqual([
        { storeId: a.tebet, name: "Nostro Tebet", orders: 2, gross: 120000, discounts: 5000, charges: 9000, rounding: 0, net: 124000, averageOrder: 62000 },
        { storeId: a.bali, name: "Nostro Canggu", orders: 1, gross: 56000, discounts: 0, charges: 0, rounding: 0, net: 56000, averageOrder: 56000 },
      ]);
      // Each branch row adds up on its own (review of #205): gross − discount + tax & charges + rounding = net.
      for (const row of report.stores) expect(row.gross - row.discounts + row.charges + row.rounding).toBe(row.net);
      expect(report.channels).toEqual([
        { channel: "takeaway", orders: 1, net: 99000 },
        { channel: "dine_in", orders: 2, net: 81000 },
      ]);
      expect(report.payments).toEqual([
        { method: "qris", name: "QRIS", count: 3, amount: 185000, refunded: 30000 },
        { method: "cash_at_counter", name: "Tunai", count: 1, amount: 25000, refunded: 0 },
      ]);
      // Customization lines count toward their dish; the voided Banana Bread, the cancelled Matcha and the
      // refunded order's Croissant do not.
      expect(report.dishes).toEqual([
        { dishId: a.kopi, name: "Es Kopi Susu", qty: 4, amount: 68000 + 56000 },
        { dishId: a.croissant, name: "Croissant", qty: 1, amount: 27000 },
        { dishId: a.americano, name: "Americano", qty: 1, amount: 25000 },
      ]);
    });

    it("adds each branch row up when its totals were rounded (review of #264)", async () => {
      const ROUNDED = "2026-10-09";
      await order({ key: "r-tebet", merchant: a.merchant, store: a.tebet, no: "TBT-0901", date: ROUNDED, placedAt: "2026-10-09T05:00:00Z", status: "completed", paymentStatus: "paid", subtotal: 45000, discount: 1000, charge: 4840, rounding: -40 });
      await order({ key: "r-bali", merchant: a.merchant, store: a.bali, no: "CGU-0901", date: ROUNDED, placedAt: "2026-10-09T05:00:00Z", status: "completed", paymentStatus: "paid", subtotal: 30000, charge: 3330, rounding: 70 });
      const report = await salesReport(db, owner(), parseReportFilter({ from: ROUNDED, to: ROUNDED }, ROUNDED));
      expect(report.stores.map((r) => [r.name, r.gross, r.discounts, r.charges, r.rounding, r.net])).toEqual([
        ["Nostro Tebet", 45000, 1000, 4840, -40, 48800],
        ["Nostro Canggu", 30000, 0, 3330, 70, 33400],
      ]);
      for (const row of report.stores) expect(row.gross - row.discounts + row.charges + row.rounding).toBe(row.net);
      expect(report.summary.rounding).toBe(30);
    });

    it("puts each sale in the hour of its own store's clock", async () => {
      const report = await salesReport(db, owner(), dayFilter());
      expect(report.hours).toHaveLength(24);
      const busy = report.hours.filter((h) => h.orders > 0).map((h) => [h.hour, h.orders, h.net]);
      // Tebet (UTC+7): 10:00 cash sale, 23:30 takeaway (the 13:00 order was refunded). Canggu (UTC+8): 00:29.
      expect(busy).toEqual([
        [0, 1, 56000],
        [10, 1, 25000],
        [23, 1, 99000],
      ]);
    });

    it("matches Counter's day close for a store and day whose orders were all paid", async () => {
      const closing = await insert(sql<{ id: string }>`SELECT close_business_day(${a.bali}::uuid, ${DAY}::date, NULL, 'system') AS id`);
      const snapshot = await db.selectFrom("daily_closings").selectAll().where("id", "=", closing.id).executeTakeFirstOrThrow();
      const report = await salesReport(db, owner(), dayFilter({ store: a.bali }));
      expect({
        orders: report.summary.orders,
        cancelled: report.summary.cancelledOrders,
        gross: report.summary.gross,
        discounts: report.summary.discounts,
        charges: report.summary.charges,
        rounding: report.summary.rounding,
        net: report.summary.net,
        paid: report.summary.paid,
        refunds: report.summary.refunds,
      }).toEqual({
        orders: snapshot.order_count,
        cancelled: snapshot.cancelled_order_count,
        gross: Number(snapshot.gross_sales),
        discounts: Number(snapshot.discount_total),
        charges: Number(snapshot.charge_total),
        rounding: Number(snapshot.rounding_total),
        net: Number(snapshot.net_sales),
        paid: Number(snapshot.paid_total),
        refunds: Number(snapshot.refund_total),
      });
      const dishes = await db.selectFrom("daily_closing_dishes").selectAll().where("closing_id", "=", closing.id).execute();
      expect(report.dishes.map((d) => [d.dishId, d.qty, d.amount]).sort()).toEqual(dishes.map((d) => [d.dish_id, d.qty, Number(d.amount)]).sort());
      const methods = await db.selectFrom("daily_closing_payments").selectAll().where("closing_id", "=", closing.id).execute();
      expect(report.payments.map((p) => [p.method, p.count, p.amount, p.refunded]).sort()).toEqual(
        methods.map((m) => [m.payment_method_code, m.payment_count, Number(m.amount), Number(m.refund_amount)]).sort(),
      );
    });

    it("differs from the day close only by what did not sell: the day close counts the refunded order, the money matches (#372)", async () => {
      // DECISIONS.md, ADR-014 amendment (#372): Tutup hari keeps counting every order that reached the till.
      const closing = await insert(sql<{ id: string }>`SELECT close_business_day(${a.tebet}::uuid, ${DAY}::date, NULL, 'system') AS id`);
      const snapshot = await db.selectFrom("daily_closings").selectAll().where("id", "=", closing.id).executeTakeFirstOrThrow();
      const report = await salesReport(db, owner(), dayFilter({ store: a.tebet }));
      const refunded = await db.selectFrom("orders").select(["grand_total", "subtotal"]).where("id", "=", orders.refunded).executeTakeFirstOrThrow();
      expect(snapshot.order_count - report.summary.orders).toBe(1);
      expect(Number(snapshot.net_sales) - report.summary.net).toBe(Number(refunded.grand_total));
      expect(Number(snapshot.gross_sales) - report.summary.gross).toBe(Number(refunded.subtotal));
      expect([report.summary.paid, report.summary.refunds]).toEqual([Number(snapshot.paid_total), Number(snapshot.refund_total)]);
      const methods = await db.selectFrom("daily_closing_payments").selectAll().where("closing_id", "=", closing.id).execute();
      expect(report.payments.map((p) => [p.method, p.count, p.amount, p.refunded]).sort()).toEqual(
        methods.map((m) => [m.payment_method_code, m.payment_count, Number(m.amount), Number(m.refund_amount)]).sort(),
      );
    });

    it("reads a date range by business date and fills days without sales", async () => {
      const report = await salesReport(db, owner(), parseReportFilter({ from: "2026-09-30", to: NEXT, store: a.tebet }, NEXT));
      expect(report.daily).toEqual([
        { date: "2026-09-30", orders: 0, net: 0 },
        { date: DAY, orders: 2, net: 124000 },
        { date: NEXT, orders: 1, net: 20000 },
      ]);
    });

    it("never reads another merchant's orders, even with its store in the filter", async () => {
      const report = await salesReport(db, { merchantId: b.merchant, storeIds: null }, dayFilter());
      expect(report.summary.orders).toBe(1);
      expect(report.summary.net).toBe(999000);
      expect(report.payments).toEqual([{ method: "qris", name: "QRIS", count: 1, amount: 999000, refunded: 0 }]);
      const probing = await salesReport(db, owner(), dayFilter({ store: b.kemang }));
      expect(probing.summary.orders).toBe(0);
      expect(probing.payments).toEqual([]);
    });

    it("shows a store-limited member only their store, whatever store the filter names", async () => {
      const limited: ReportScope = { merchantId: a.merchant, storeIds: [a.bali] };
      const report = await salesReport(db, limited, dayFilter());
      expect(report.summary.orders).toBe(1);
      expect(report.stores.map((s) => s.name)).toEqual(["Nostro Canggu"]);
      const elsewhere = await salesReport(db, limited, dayFilter({ store: a.tebet }));
      expect(elsewhere.summary.orders).toBe(0);
      expect(elsewhere.dishes).toEqual([]);
      const none = await salesReport(db, { merchantId: a.merchant, storeIds: [] }, dayFilter());
      expect(none.summary.orders).toBe(0);
    });
  });

  describe("order list", () => {
    it("lists every status of the day, newest first, with paid methods", async () => {
      const result = await listStudioOrders(db, owner(), orderFilter());
      expect(result.total).toBe(7);
      expect(result.items.map((o) => o.orderNo)).toEqual(["TBT-0001", "CGU-0001", "TBT-0006", "TBT-0005", "TBT-0004", "TBT-0003", "TBT-0002"]);
      expect(result.items[0]).toMatchObject({ storeName: "Nostro Tebet", placedLocal: "2026-10-01 23:30", paymentMethods: "QRIS", grandTotal: 99000 });
      // A cashier's discount reads with its reason (#188); an order without one has no note.
      expect(result.items[0].discountNotes).toBe("Promo member: Member");
      expect(result.items[1].discountNotes).toBeNull();
      expect(result.items[1]).toMatchObject({ storeName: "Nostro Canggu", placedLocal: "2026-10-02 00:29", businessDate: DAY });
      expect(result.items.find((o) => o.orderNo === "TBT-0004")?.paymentMethods).toBeNull();
    });

    it("heads the list with what it sold, the same as the Laporan's penjualan bersih for the same date, store and channel filter (review 5566191809)", async () => {
      // The PM's call: "Rp X terjual" is the report's net sales. A cancelled order keeps its own total on its
      // row (ADR-057) but sold nothing; an order waiting for its online payment is its own line; an expired one is in neither.
      for (const extra of [{}, { store: a.tebet }, { store: a.bali }, { channel: "takeaway" }] as Record<string, string>[]) {
        const list = await listStudioOrders(db, owner(), orderFilter(extra));
        const report = await salesReport(db, owner(), dayFilter(extra));
        expect(list.soldAmount, JSON.stringify(extra)).toBe(report.summary.net);
        // "4 dari 7 order": the sold count is the Laporan's order count; the list's total counts every listed order (review 5566447248).
        expect(list.soldCount, JSON.stringify(extra)).toBe(report.summary.orders);
      }
      const result = await listStudioOrders(db, owner(), orderFilter());
      const byNo = (no: string) => result.items.find((o) => o.orderNo === no)!;
      expect(byNo("TBT-0003")).toMatchObject({ status: "cancelled" });
      expect(byNo("TBT-0003").grandTotal).toBeGreaterThan(0);
      // A refunded order gave its money back: listed, not sold (#372).
      expect(byNo("TBT-0006")).toMatchObject({ status: "refunded" });
      const paid = ["paid", "paid_by_partner", "partially_refunded"];
      const sold = result.items
        .filter((o) => !["pending_payment", "expired", "cancelled", "refunded"].includes(o.status) && paid.includes(o.paymentStatus))
        .reduce((sum, o) => sum + o.grandTotal, 0);
      expect(result.soldAmount).toBe(sold);
      expect([result.soldCount, result.total]).toEqual([3, 7]);
      expect(result).toMatchObject({ awaitingCount: 1, awaitingAmount: byNo("TBT-0004").grandTotal });
      // Picking a status that sold nothing still lists and counts its orders, at Rp0 sold.
      expect(await listStudioOrders(db, owner(), orderFilter({ status: "cancelled" }))).toMatchObject({ total: 1, soldCount: 0, soldAmount: 0, awaitingCount: 0 });
      expect(await listStudioOrders(db, owner(), orderFilter({ status: "expired" }))).toMatchObject({ total: 1, soldAmount: 0, awaitingAmount: 0, awaitingCount: 0 });
    });

    it("heads the list with the Laporan's net sales across paid, unpaid-counter, partly refunded, cancelled and test orders (#372)", async () => {
      const MIXED = "2026-10-12";
      const at = (hour: number) => `2026-10-12T0${hour}:00:00Z`;
      const mixed = (extra: Record<string, string> = {}) => ({
        list: () => listStudioOrders(db, owner(), parseOrderFilter({ from: MIXED, to: MIXED, ...extra }, MIXED)),
        report: () => salesReport(db, owner(), parseReportFilter({ from: MIXED, to: MIXED, ...extra }, MIXED)),
      });
      // Paid at the counter.
      const paid = await order({ key: "m-paid", merchant: a.merchant, store: a.tebet, no: "MIX-1", date: MIXED, placedAt: at(1), status: "completed", paymentStatus: "paid", subtotal: 40000 });
      await payment(paid, a.cash, 40000);
      // Taken at the counter, not paid yet: still to be paid, not sold.
      await order({ key: "m-counter", merchant: a.merchant, store: a.tebet, no: "MIX-2", date: MIXED, placedAt: at(2), status: "placed", paymentStatus: "pay_at_counter", subtotal: 30000 });
      // Paid 50.000, then a 20.000 line voided: Counter repriced it to 30.000 and gave 20.000 back.
      const partly = await order({ key: "m-partly", merchant: a.merchant, store: a.tebet, no: "MIX-3", date: MIXED, placedAt: at(3), status: "completed", paymentStatus: "partially_refunded", subtotal: 30000 });
      await item(partly, a.americano, "Americano", 1, 30000);
      await item(partly, a.banana, "Banana Bread", 1, 20000, { voided: true });
      const partlyPaid = await payment(partly, a.cash, 50000);
      await sql`INSERT INTO refunds (order_id, payment_id, amount, reason, status) VALUES (${partly}, ${partlyPaid}, 20000, 'Salah input', 'succeeded')`.execute(db);
      // Paid, then cancelled with everything given back.
      const undone = await order({ key: "m-cancelled", merchant: a.merchant, store: a.tebet, no: "MIX-4", date: MIXED, placedAt: at(4), status: "cancelled", paymentStatus: "refunded", subtotal: 35000 });
      const undonePaid = await payment(undone, a.cash, 35000);
      await sql`INSERT INTO refunds (order_id, payment_id, amount, reason, status) VALUES (${undone}, ${undonePaid}, 35000, 'Batal', 'succeeded')`.execute(db);
      // A test order (pesanan uji), marked paid: never in a report or the list.
      await sql`INSERT INTO orders (merchant_id, store_id, channel, business_date, order_no, placed_at, status, payment_status, subtotal, grand_total, is_test, test_expires_at)
                VALUES (${a.merchant}, ${a.tebet}, 'takeaway', ${MIXED}::date, 'MIX-UJI', ${at(5)}::timestamptz, 'completed', 'paid', 90000, 90000, true, now() + interval '1 day')`.execute(db);
      // Waiting for its online payment, and one whose payment time ran out.
      await order({ key: "m-online", merchant: a.merchant, store: a.tebet, no: "MIX-5", date: MIXED, placedAt: at(6), status: "pending_payment", paymentStatus: "pending", subtotal: 25000, channel: "takeaway" });
      await order({ key: "m-expired", merchant: a.merchant, store: a.tebet, no: "MIX-6", date: MIXED, placedAt: at(7), status: "expired", paymentStatus: "unpaid", subtotal: 15000, channel: "takeaway" });

      const list = await mixed().list();
      const report = await mixed().report();
      // X: the paid order and the partly refunded one at its repriced total, nothing subtracted twice.
      expect(list.soldAmount).toBe(40000 + 30000);
      expect(report.summary.net).toBe(list.soldAmount);
      expect([list.soldCount, report.summary.orders]).toEqual([2, 2]);
      // Net of refunds: what the sold orders' payments kept.
      expect(report.summary.paid - report.summary.refunds).toBe(list.soldAmount);
      // Y: the counter order not paid yet and the online one waiting; the expired one in neither.
      expect([list.awaitingAmount, list.awaitingCount]).toEqual([30000 + 25000, 2]);
      // Laporan names them when nothing is paid yet, with the order list's own count (review 5575218478 of #398).
      expect(report.summary.unpaidOrders).toBe(list.awaitingCount);
      // Every real order is listed; the test order is not.
      expect(list.total).toBe(6);
      expect(list.items.map((o) => o.orderNo)).not.toContain("MIX-UJI");
      // The same number for a store, a channel and a status filter.
      for (const extra of [{ store: a.tebet }, { store: a.bali }, { channel: "dine_in" }, { channel: "takeaway" }] as Record<string, string>[]) {
        expect((await mixed(extra).list()).soldAmount, JSON.stringify(extra)).toBe((await mixed(extra).report()).summary.net);
      }
      expect(await listStudioOrders(db, owner(), parseOrderFilter({ from: MIXED, to: MIXED, payment: "pay_at_counter" }, MIXED))).toMatchObject({
        total: 1,
        soldAmount: 0,
        awaitingAmount: 30000,
        awaitingCount: 1,
      });
    });

    it("filters by status, payment status, method, channel and order number", async () => {
      const numbers = async (extra: Record<string, string>) => (await listStudioOrders(db, owner(), orderFilter(extra))).items.map((o) => o.orderNo);
      expect(await numbers({ status: "cancelled" })).toEqual(["TBT-0003"]);
      expect(await numbers({ payment: "refunded" })).toEqual(["TBT-0006"]);
      expect(await numbers({ method: "cash_at_counter" })).toEqual(["TBT-0002"]);
      expect(await numbers({ method: "qris", store: a.tebet })).toEqual(["TBT-0001", "TBT-0006"]);
      expect(await numbers({ channel: "takeaway" })).toEqual(["TBT-0001"]);
      expect(await numbers({ q: "cgu" })).toEqual(["CGU-0001"]);
      expect(await numbers({ q: "%" })).toEqual([]);
      // "_" and "\\" are characters to find, not LIKE wildcards or escapes.
      expect(await numbers({ q: "TBT_0001" })).toEqual([]);
      expect(await numbers({ q: "\\" })).toEqual([]);
      expect(await numbers({ q: "BT-000" })).toHaveLength(6);
    });

    it("says when a cashier's discount was given without a reason (#188)", async () => {
      await sql`INSERT INTO order_discounts (order_id, name, amount, reason, applied_by) VALUES (${orders.bali}, 'Diskon kasir', 1000, '  ', ${a.staff})`.execute(db);
      const result = await listStudioOrders(db, owner(), orderFilter({ q: "CGU" }));
      expect(result.items[0].discountNotes).toBe("Diskon kasir: tanpa alasan");
    });

    it("names a per-line promo once in the note, in the list and the export (review of #205)", async () => {
      // A promo that applies per line writes one row per line, all with its name.
      const promo = async (name: string) =>
        (await sql<{ id: string }>`INSERT INTO promotions (merchant_id, name, type, value) VALUES (${a.merchant}, ${name}, 'amount', 1000) RETURNING id`.execute(db)).rows[0].id;
      const hemat = await promo("Promo hemat");
      for (const amount of [1000, 2000, 3000]) {
        await sql`INSERT INTO order_discounts (order_id, promotion_id, name, amount) VALUES (${orders.pending}, ${hemat}, 'Promo hemat', ${amount})`.execute(db);
      }
      await sql`INSERT INTO order_discounts (order_id, promotion_id, name, amount) VALUES (${orders.pending}, ${await promo("Voucher teman")}, 'Voucher teman', 500)`.execute(db);
      const listed = await listStudioOrders(db, owner(), orderFilter({ q: "TBT-0004" }));
      expect(listed.items.map((o) => o.discountNotes)).toEqual(["Promo hemat; Voucher teman"]);
      const exported = [];
      for await (const row of exportStudioOrders(db, owner(), orderFilter({ q: "TBT-0004" }))) exported.push(row.discountNotes);
      expect(exported).toEqual(["Promo hemat; Voucher teman"]);
      await sql`DELETE FROM order_discounts WHERE order_id = ${orders.pending}`.execute(db);
    });

    it("pages through the results", async () => {
      const second = await listStudioOrders(db, owner(), orderFilter(), 2, 3);
      expect(second.total).toBe(7);
      expect(second.items.map((o) => o.orderNo)).toEqual(["TBT-0005", "TBT-0004", "TBT-0003"]);
    });

    it("keeps other merchants' and other stores' orders out of the list, the detail and the export", async () => {
      const limited: ReportScope = { merchantId: a.merchant, storeIds: [a.bali] };
      expect((await listStudioOrders(db, limited, orderFilter())).items.map((o) => o.orderNo)).toEqual(["CGU-0001"]);
      expect((await listStudioOrders(db, limited, orderFilter({ store: a.tebet }))).total).toBe(0);
      expect(await getStudioOrder(db, limited, orders.late)).toBeNull();
      expect(await getStudioOrder(db, owner(), orders.other)).toBeNull();
      expect(await getStudioOrder(db, owner(), "not-a-uuid")).toBeNull();
      const exported = [];
      for await (const row of exportStudioOrders(db, owner(), orderFilter({ q: "TBT-0001" }))) exported.push(row);
      expect(exported.map((o) => [o.orderNo, o.businessDate])).toEqual([["TBT-0001", DAY]]);
    });

    it("exports the same rows as the list", async () => {
      const exported = [];
      for await (const row of exportStudioOrders(db, owner(), parseOrderFilter({ from: DAY, to: NEXT }, NEXT))) exported.push(row.orderNo);
      const listed = await listStudioOrders(db, owner(), parseOrderFilter({ from: DAY, to: NEXT }, NEXT), 1, 50);
      expect(exported).toEqual(listed.items.map((o) => o.orderNo));
      expect(exported).toHaveLength(8);
    });

    it("opens an order with its customizations, charges, discounts, payments and history", async () => {
      const order = await getStudioOrder(db, owner(), orders.late);
      expect(order).not.toBeNull();
      expect(order!.storeName).toBe("Nostro Tebet");
      expect(order!.items.map((i) => [i.name, i.qty, i.lineTotal, i.options.map((o) => [o.groupName, o.name, o.lineTotal])])).toEqual([
        ["Es Kopi Susu", 2, 56000, [["Ukuran", "Large", 12000]]],
        ["Croissant", 1, 27000, []],
      ]);
      expect(order!.charges).toMatchObject([{ name: "PB1", amount: 9000 }]);
      expect(order!.discounts).toMatchObject([{ name: "Promo member", amount: 5000, reason: "Member" }]);
      expect(order!.payments).toMatchObject([{ method: "qris", methodName: "QRIS", amount: 99000, status: "paid" }]);
      expect(order!.history.map((h) => [h.fromStatus, h.toStatus, h.actorType, h.actorName])).toEqual([
        [null, "placed", "customer", null],
        ["placed", "completed", "staff", "Rina Kasir"],
      ]);
    });
  });

  describe("payments counted like the day close, store by store", () => {
    const c = { merchant: "", x: "", y: "", qris: "" };

    beforeAll(async () => {
      c.merchant = (await insert(sql<{ id: string }>`INSERT INTO merchants (name, slug) VALUES ('Kopi Dua', 'kopi-dua') RETURNING id`)).id;
      await sql`INSERT INTO merchant_settings (merchant_id) VALUES (${c.merchant})`.execute(db);
      c.x = (await insert(sql<{ id: string }>`INSERT INTO stores (merchant_id, code, name) VALUES (${c.merchant}, 'X', 'Kopi Dua Senopati') RETURNING id`)).id;
      c.y = (await insert(sql<{ id: string }>`INSERT INTO stores (merchant_id, code, name) VALUES (${c.merchant}, 'Y', 'Kopi Dua Kemang') RETURNING id`)).id;
      c.qris = (await insert(sql<{ id: string }>`INSERT INTO merchant_payment_methods (merchant_id, payment_method_code) VALUES (${c.merchant}, 'qris') RETURNING id`)).id;
      const table = await insert(sql<{ id: string }>`INSERT INTO dining_tables (store_id, code, qr_token) VALUES (${c.x}, 'T1', ${randomUUID()}) RETURNING id`);
      const session = (await insert(sql<{ id: string }>`INSERT INTO table_sessions (store_id, table_id, status) VALUES (${c.x}, ${table.id}, 'paid') RETURNING id`)).id;

      // One table session with an order at X on DAY and one at Y on NEXT, paid once for the session.
      await order({ key: "c-x", merchant: c.merchant, store: c.x, no: "X-0001", date: DAY, placedAt: "2026-10-01T05:00:00Z", status: "completed", paymentStatus: "on_bill", subtotal: 50000, tableSession: session });
      await order({ key: "c-y", merchant: c.merchant, store: c.y, no: "Y-0001", date: NEXT, placedAt: "2026-10-02T05:00:00Z", status: "completed", paymentStatus: "on_bill", subtotal: 30000, tableSession: session });
      await sql`INSERT INTO payments (table_session_id, merchant_payment_method_id, amount, status, idempotency_key, paid_at)
                VALUES (${session}, ${c.qris}, 80000, 'paid', ${randomUUID()}, now())`.execute(db);
      // An order paid through a method row that belongs to another merchant: the day close still counts it.
      const own = await order({ key: "c-own", merchant: c.merchant, store: c.y, no: "Y-0002", date: NEXT, placedAt: "2026-10-02T06:00:00Z", status: "completed", paymentStatus: "paid", subtotal: 10000 });
      await payment(own, a.qris, 10000);
    });

    const scopeC = () => ({ merchantId: c.merchant, storeIds: null });
    const paidFor = async (extra: Record<string, string>, from = DAY, to = NEXT) =>
      (await salesReport(db, scopeC(), parseReportFilter({ from, to, ...extra }, to))).summary.paid;
    const closedPaid = async (store: string, date: string) => {
      const closing = await insert(sql<{ id: string }>`SELECT close_business_day(${store}::uuid, ${date}::date, NULL, 'system') AS id`);
      return Number((await db.selectFrom("daily_closings").select("paid_total").where("id", "=", closing.id).executeTakeFirstOrThrow()).paid_total);
    };

    it("adds up all stores to the stores one by one and to their day closes", async () => {
      const closes = (await closedPaid(c.x, DAY)) + (await closedPaid(c.x, NEXT)) + (await closedPaid(c.y, DAY)) + (await closedPaid(c.y, NEXT));
      expect(closes).toBe(80000 + 80000 + 10000);
      const x = await paidFor({ store: c.x });
      const y = await paidFor({ store: c.y });
      expect([x, y]).toEqual([80000, 90000]);
      expect(await paidFor({})).toBe(x + y);
      expect(await paidFor({})).toBe(closes);
    });

    it("dates a session's payment by its first order at each store", async () => {
      expect(await paidFor({}, NEXT, NEXT)).toBe((await closedPaid(c.x, NEXT)) + (await closedPaid(c.y, NEXT)));
      expect(await paidFor({}, NEXT, NEXT)).toBe(90000);
      expect(await paidFor({}, DAY, DAY)).toBe(80000);
    });

    it("keeps a payment whose method row belongs to another merchant, as the day close does", async () => {
      const report = await salesReport(db, scopeC(), parseReportFilter({ from: NEXT, to: NEXT, store: c.y }, NEXT));
      expect(report.payments).toEqual([{ method: "qris", name: "QRIS", count: 2, amount: 90000, refunded: 0 }]);
      const listed = await listStudioOrders(db, scopeC(), parseOrderFilter({ from: NEXT, to: NEXT, method: "qris" }, NEXT));
      expect(listed.items.map((o) => [o.orderNo, o.paymentMethods])).toEqual([
        ["Y-0002", "QRIS"],
        ["Y-0001", "QRIS"],
      ]);
    });
  });

  describe("stores and today", () => {
    it("lists only the viewer's stores and tells today's business date from the store's clock", async () => {
      expect((await listReportStores(db, owner())).map((s) => s.name)).toEqual(["Nostro Canggu", "Nostro Tebet"]);
      const limited = await listReportStores(db, { merchantId: a.merchant, storeIds: [a.tebet] });
      expect(limited.map((s) => [s.name, s.timezone, s.cutoff])).toEqual([["Nostro Tebet", "Asia/Jakarta", "04:00:00"]]);
      // 2026-10-05 21:30 UTC is 04:30 on the 6th in Jakarta (past the cutoff) and 05:30 in Bali.
      const stores = await listReportStores(db, owner());
      expect(todayFor(stores, a.tebet, new Date("2026-10-05T21:30:00Z"))).toBe("2026-10-06");
      // 17:30 UTC is 00:30 in Jakarta: still the 5th until the cutoff.
      expect(todayFor(stores, a.tebet, new Date("2026-10-05T17:30:00Z"))).toBe("2026-10-05");
      expect(todayFor([], null, new Date("2026-10-05T21:30:00Z"))).toBe("2026-10-06");
    });
  });
});
