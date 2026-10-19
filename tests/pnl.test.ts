import { readFile } from "node:fs/promises";
import path from "node:path";
import { Kysely, PostgresDialect } from "kysely";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "@/server/db/migrations";
import type { DB } from "@/server/db/types";
import { formatIdr } from "@/lib/ordering/cart";

vi.mock("server-only", () => ({}));

const { CostAccessError, createCost, deleteCost, listCosts, parseCostInput, updateCost } = await import("@/server/pnl/costs");
const { parsePnlFilter, pnlCsvLines, pnlNotes, pnlRows, profitAndLoss } = await import("@/server/pnl/report");

/*
 * Profit and loss per store against PostgreSQL (ADR-052, migration 0042): sales rows as the approved
 * design defines them, food cost and its coverage from ADR-051, prorated costs, head-office costs only
 * for staff who see every store, and nothing from another merchant.
 *
 * Runs only with a disposable database: TEST_DATABASE_URL=postgres://... npm test
 */
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

const MERCHANT = "4e0d0000-0000-4000-8000-000000000001";
const TEBET = "4e0d0000-0000-4000-8000-000000000101";
const DAY = "2026-10-10";
const full = { merchantId: MERCHANT, storeIds: null };
const october = { storeId: null, from: "2026-10-01", to: "2026-10-15", channel: null };

describe.skipIf(!testDatabaseUrl)("profit and loss against PostgreSQL (migration 0042)", () => {
  let db: Kysely<DB>;
  let kemang = "";
  let otherStore = "";
  let otherMerchant = "";
  let latte = "";
  let croissant = "";
  let coffee = "";
  let method = "";
  let orderNo = 0;

  async function order(input: {
    store?: string;
    merchant?: string;
    date?: string;
    status?: string;
    subtotal: number;
    discount?: number;
    charge?: number;
    session?: string;
    items?: { dish: string; amount: number; foodCost?: number }[];
  }) {
    const merchant = input.merchant ?? MERCHANT;
    const grand = input.subtotal - (input.discount ?? 0) + (input.charge ?? 0);
    const row = await db
      .insertInto("orders")
      .values({
        merchant_id: merchant,
        store_id: input.store ?? TEBET,
        channel: "dine_in",
        order_no: `PL-${++orderNo}`,
        business_date: input.date ?? DAY,
        rounding_mode: "none",
        status: input.status ?? "completed",
        payment_status: input.session ? "on_bill" : "paid",
        table_session_id: input.session ?? null,
        subtotal: input.subtotal,
        discount_total: input.discount ?? 0,
        charge_total: input.charge ?? 0,
        grand_total: grand,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    for (const item of input.items ?? []) {
      const line = await db
        .insertInto("order_items")
        .values({ order_id: row.id, dish_id: item.dish, name_snapshot: "Item", unit_price: item.amount, qty: 1, line_total: item.amount })
        .returning("id")
        .executeTakeFirstOrThrow();
      if (item.foodCost !== undefined) {
        await db
          .insertInto("ingredient_movements")
          .values({
            merchant_id: merchant,
            store_id: input.store ?? TEBET,
            ingredient_id: coffee,
            type: "sale",
            qty_milli: -1_000,
            value: -item.foodCost,
            order_id: row.id,
            order_item_id: line.id,
          })
          .execute();
      }
    }
    return { id: row.id, grand };
  }

  async function pay(target: { order?: string; session?: string }, amount: number, refunds: number[] = []) {
    const payment = await db
      .insertInto("payments")
      .values({
        order_id: target.order ?? null,
        table_session_id: target.session ?? null,
        merchant_payment_method_id: method,
        amount,
        status: "paid",
        idempotency_key: `pl-pay-${++orderNo}`,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    for (const refund of refunds) {
      await db.insertInto("refunds").values({ order_id: target.order ?? null, table_session_id: target.session ?? null, payment_id: payment.id, amount: refund, reason: "Uji", status: "succeeded" }).execute();
    }
  }

  beforeAll(async () => {
    const client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, path.join(process.cwd(), "db/migrations"));
    await client.query(await readFile(path.join(process.cwd(), "db/seeds/dev_nostro.sql"), "utf8"));
    await client.end();
    db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testDatabaseUrl }) }) });

    kemang = (await db.insertInto("stores").values({ merchant_id: MERCHANT, code: "KMG", name: "Nostro Cafe Kemang" }).returning("id").executeTakeFirstOrThrow()).id;
    latte = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Cafe Latte", base_price: 80_000 }).returning("id").executeTakeFirstOrThrow()).id;
    croissant = (await db.insertInto("dishes").values({ merchant_id: MERCHANT, name: "Croissant", base_price: 30_000 }).returning("id").executeTakeFirstOrThrow()).id;
    coffee = (
      await db.insertInto("ingredients").values({ merchant_id: MERCHANT, name: "Biji kopi", unit: "g", pack_cost: 250_000, pack_qty_milli: 1_000_000 }).returning("id").executeTakeFirstOrThrow()
    ).id;
    method = (await db.selectFrom("merchant_payment_methods").select("id").where("merchant_id", "=", MERCHANT).executeTakeFirstOrThrow()).id;

    // Tebet. A: Rp110.000 with PB1 Rp10.000 inside the prices, Rp10.000 discount, Rp5.000 service on
    // top; paid Rp105.000 and Rp21.000 refunded. The latte took Rp30.000 of ingredients, the croissant none.
    const a = await order({
      subtotal: 110_000,
      discount: 10_000,
      charge: 5_000,
      items: [
        { dish: latte, amount: 80_000, foodCost: 30_000 },
        { dish: croissant, amount: 30_000 },
      ],
    });
    await db
      .insertInto("order_charges")
      .values([
        { order_id: a.id, type: "tax", code: "pb1", rounding: "round", name: "PB1", sequence: 1, base: "after_discount", base_amount: 100_000, amount: 10_000, is_inclusive: true },
        { order_id: a.id, type: "service", code: "service", rounding: "round", name: "Service", sequence: 2, base: "after_discount", base_amount: 100_000, amount: 5_000, is_inclusive: false },
      ])
      .execute();
    await pay({ order: a.id }, a.grand, [21_000]);
    // B: paid Rp50.000, refunded in full, then cancelled: stays as sale and refund. A cancel keeps the
    // order's totals (review of #312; void-refunds.test.ts cancels one through Counter).
    const b = await order({ status: "cancelled", subtotal: 50_000 });
    await pay({ order: b.id }, 50_000, [50_000]);
    // Never sales: cancelled before paying, still waiting for payment, outside the period.
    await order({ status: "cancelled", subtotal: 70_000 });
    await order({ status: "pending_payment", subtotal: 80_000 });
    await order({ date: "2026-10-16", subtotal: 90_000 });

    // Kemang: one uncosted Rp40.000 sale, and an open-bill session of two rounds (Rp20.000 + Rp30.000)
    // whose Rp10.000 refund is on the session's payment.
    await order({ store: kemang, subtotal: 40_000, items: [{ dish: croissant, amount: 40_000 }] });
    const table = await db.insertInto("dining_tables").values({ store_id: kemang, code: "K1", qr_token: "pl-k1" }).returning("id").executeTakeFirstOrThrow();
    const session = await db.insertInto("table_sessions").values({ store_id: kemang, table_id: table.id, status: "paid" }).returning("id").executeTakeFirstOrThrow();
    await order({ store: kemang, subtotal: 20_000, session: session.id });
    await order({ store: kemang, subtotal: 30_000, session: session.id });
    await pay({ session: session.id }, 50_000, [10_000]);

    // Another merchant's sale and cost never show.
    otherMerchant = (await db.insertInto("merchants").values({ name: "Kafe Lain", slug: "kafe-lain-pl" }).returning("id").executeTakeFirstOrThrow()).id;
    otherStore = (await db.insertInto("stores").values({ merchant_id: otherMerchant, code: "X", name: "Toko Lain" }).returning("id").executeTakeFirstOrThrow()).id;
    await order({ merchant: otherMerchant, store: otherStore, subtotal: 999_000 });
    await db.insertInto("operating_costs").values({ merchant_id: otherMerchant, store_id: otherStore, category: "rent", amount: 9_000_000, recurrence: "monthly", starts_on: "2026-01-01" }).execute();

    const cost = (fields: Record<string, string>) => {
      const parsed = parseCostInput(fields);
      if (!parsed.ok) throw new Error(parsed.error);
      return parsed.value;
    };
    await createCost(db, full, null, cost({ store: TEBET, category: "rent", recurrence: "monthly", amount: "6.000.000", startsOn: "2026-01-01" }));
    await createCost(db, full, null, cost({ store: kemang, category: "salaries", recurrence: "monthly", amount: "3100000", startsOn: "2026-10-01" }));
    await createCost(db, full, null, cost({ store: "", category: "marketing", recurrence: "once", amount: "1000000", startsOn: "2026-10-05", description: "Iklan" }));
    await createCost(db, full, null, cost({ store: TEBET, category: "utilities", recurrence: "once", amount: "1250000", startsOn: "2026-11-01" }));
    await createCost(db, full, null, cost({ store: TEBET, category: "other", recurrence: "monthly", amount: "500000", startsOn: "2026-01-01", endsOn: "2026-09-30" }));
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("adds up each store's rows as the approved design defines them", async () => {
    const report = await profitAndLoss(db, full, october);
    const tebet = report.stores.find((s) => s.storeId === TEBET)!;
    // Gross: 110.000 − 10.000 PB1 inside + 50.000 cancelled after refund. Refunds in sales terms:
    // 21.000 × 90.000 / 105.000 = 18.000, plus the whole 50.000.
    expect(tebet).toMatchObject({ gross: 150_000, discounts: 10_000, refunds: 68_000, net: 72_000, foodCost: 30_000, grossProfit: 42_000 });
    // Rent 6.000.000 for 15 of 31 days; November and the ended cost do not count.
    expect(tebet.costs).toEqual({ rent: 2_903_226, salaries: 0, utilities: 0, marketing: 0, other: 0 });
    expect(tebet).toMatchObject({ opex: 2_903_226, operatingProfit: 42_000 - 2_903_226 });
    // Coverage: Rp80.000 of Rp110.000 item sales took ingredients.
    expect(tebet).toMatchObject({ costedSales: 80_000, itemSales: 110_000, coverageBp: 7_273 });

    const kemangCol = report.stores.find((s) => s.storeId === kemang)!;
    // 40.000 + 20.000 + 30.000; the session's 10.000 refund (no charges) is 10.000 in sales terms.
    expect(kemangCol).toMatchObject({ gross: 90_000, discounts: 0, refunds: 10_000, net: 80_000, foodCost: 0, coverageBp: 0 });
    expect(kemangCol.costs.salaries).toBe(1_500_000);
    expect(report.uncostedDishes).toBe(1);
    expect(report.months).toEqual([{ month: "2026-10", days: 15, of: 31 }]);
  });

  it("makes Semua the sum of the stores plus head-office costs, for staff who see every store", async () => {
    const report = await profitAndLoss(db, full, october);
    const all = report.all!;
    expect(all).toMatchObject({ gross: 240_000, discounts: 10_000, refunds: 78_000, net: 152_000, foodCost: 30_000, grossProfit: 122_000 });
    expect(all.costs).toEqual({ rent: 2_903_226, salaries: 1_500_000, utilities: 0, marketing: 1_000_000, other: 0 });
    expect(all.opex).toBe(5_403_226);
    expect(all.operatingProfit).toBe(122_000 - 5_403_226);
    expect(report.headOffice).toEqual({ costs: { rent: 0, salaries: 0, utilities: 0, marketing: 1_000_000, other: 0 }, total: 1_000_000 });
    for (const key of ["gross", "discounts", "refunds", "net", "foodCost", "opex"] as const) {
      const stores = report.stores.reduce((sum, s) => sum + s[key], 0);
      expect(all[key]).toBe(key === "opex" ? stores + 1_000_000 : stores);
    }
    // No other merchant's numbers anywhere.
    expect(report.stores.map((s) => s.storeId).sort()).toEqual([TEBET, kemang].sort());
  });

  it("shows store-limited staff only their stores, never head-office costs", async () => {
    const one = await profitAndLoss(db, { merchantId: MERCHANT, storeIds: [kemang] }, october);
    expect(one.stores.map((s) => s.storeId)).toEqual([kemang]);
    expect(one.all).toBeNull();
    expect(one.headOffice).toBeNull();
    // Asking for another store by URL gives nothing.
    const other = await profitAndLoss(db, { merchantId: MERCHANT, storeIds: [kemang] }, { ...october, storeId: TEBET });
    expect(other.stores).toEqual([]);

    const both = await profitAndLoss(db, { merchantId: MERCHANT, storeIds: [TEBET, kemang] }, october);
    expect(both.headOffice).toBeNull();
    expect(both.all!.opex).toBe(2_903_226 + 1_500_000);
    // A store filter by an owner shows that store, without head office.
    const filtered = await profitAndLoss(db, full, { ...october, storeId: TEBET });
    expect(filtered.stores.map((s) => s.storeId)).toEqual([TEBET]);
    expect(filtered.all).toBeNull();
    expect(filtered.headOffice).toBeNull();
  });

  it("counts a bill split across two business dates once, in the period of its first round (review of #203)", async () => {
    // An open bill at Kemang across midnight: Rp100.000 on 5 Nov, Rp100.000 on 6 Nov, Rp80.000 refunded.
    const table = await db.insertInto("dining_tables").values({ store_id: kemang, code: "K9", qr_token: "pl-k9" }).returning("id").executeTakeFirstOrThrow();
    const session = await db.insertInto("table_sessions").values({ store_id: kemang, table_id: table.id, status: "paid" }).returning("id").executeTakeFirstOrThrow();
    await order({ store: kemang, date: "2026-11-05", subtotal: 100_000, session: session.id });
    await order({ store: kemang, date: "2026-11-06", subtotal: 100_000, session: session.id });
    await pay({ session: session.id }, 200_000, [80_000]);
    const column = async (from: string, to: string) => (await profitAndLoss(db, full, { storeId: kemang, from, to, channel: null })).stores[0];
    expect(await column("2026-11-05", "2026-11-05")).toMatchObject({ gross: 100_000, refunds: 80_000, net: 20_000 });
    expect(await column("2026-11-06", "2026-11-06")).toMatchObject({ gross: 100_000, refunds: 0, net: 100_000 });
    expect(await column("2026-11-05", "2026-11-06")).toMatchObject({ gross: 200_000, refunds: 80_000, net: 120_000 });
  });

  it("leaves a test order out of the P&L, as its note says (ADR-058)", async () => {
    const before = (await profitAndLoss(db, full, { storeId: TEBET, from: "2026-11-10", to: "2026-11-10", channel: null })).stores[0];
    await db
      .insertInto("orders")
      .values({
        merchant_id: MERCHANT, store_id: TEBET, channel: "dine_in", order_no: `PL-${++orderNo}`, business_date: "2026-11-10", rounding_mode: "none",
        status: "completed", payment_status: "unpaid", subtotal: 75_000, discount_total: 0, charge_total: 0, grand_total: 75_000,
        is_test: true, test_expires_at: new Date("2026-11-11T00:00:00Z"),
      })
      .execute();
    const after = (await profitAndLoss(db, full, { storeId: TEBET, from: "2026-11-10", to: "2026-11-10", channel: null })).stores[0];
    expect(after?.gross ?? 0).toBe(before?.gross ?? 0);
  });

  it("names head-office costs once, with the amount, only when Semua holds some (review of #203 and #217)", async () => {
    const notes = pnlNotes(await profitAndLoss(db, full, october));
    expect(notes.filter((note) => note.includes("Biaya pusat"))).toEqual([`Biaya pusat periode ini ${formatIdr(1_000_000)}, hanya masuk kolom Semua.`]);
    // Test orders are named as left out only because ordersWhere leaves them out (ADR-058).
    expect(notes.join(" ")).toContain("Pesanan uji tidak dihitung");
    // A period without head-office money: no note and no CSV row, although the viewer may see every store.
    const november = await profitAndLoss(db, full, { storeId: null, from: "2026-11-20", to: "2026-11-25", channel: null });
    expect(november.headOffice).toMatchObject({ total: 0 });
    expect(pnlNotes(november).join(" ")).not.toContain("Biaya pusat");
    expect([...pnlCsvLines(november)].join("")).not.toContain("Biaya pusat");
    // A store-limited viewer is told they do not see them.
    const limited = await profitAndLoss(db, { merchantId: MERCHANT, storeIds: [TEBET] }, october);
    expect(pnlNotes(limited)).toContain("Biaya pusat tidak ditampilkan untuk akses per cabang.");
    // The owner filtered to one store: told where head-office costs are, not that they may not see them.
    const filtered = pnlNotes(await profitAndLoss(db, full, { ...october, storeId: TEBET }));
    expect(filtered).toContain("Biaya pusat hanya masuk kolom Semua, tanpa filter cabang.");
    expect(filtered.join(" ")).not.toContain("akses per cabang");
  });

  it("writes the CSV with the screen's numbers in whole rupiah", async () => {
    const report = await profitAndLoss(db, full, october);
    const csv = [...pnlCsvLines(report)].join("");
    const net = pnlRows(report).find((r) => r.key === "net")!;
    expect(csv).toContain(`Penjualan bersih,${net.values.join(",")}\r\n`);
    // Stores by name (Kemang, Tebet), then Semua.
    expect(csv).toContain("Sewa,0,-2903226,-2903226\r\n");
    // Kemang sold nothing with a recipe: no food cost is invented for it.
    expect(csv).toContain("Food cost,Belum ada resep,-30000,-30000\r\n");
    expect(csv).toContain("Biaya pusat (dalam Semua),,,-1000000\r\n");
    expect(csv).toContain('Cakupan resep,"0,0%","72,7%","53,3%"\r\n');
    // Figures are whole rupiah without separators; only a note, written for people, may say "Rp1.000.000".
    expect(csv.split("\r\n").filter((line) => !line.startsWith("Catatan,")).join("\n")).not.toMatch(/\d\.\d/);
  });

  it("records costs only for the staff member's stores, and head-office costs only with every store", async () => {
    const manager = { merchantId: MERCHANT, storeIds: [kemang] };
    const input = { storeId: kemang, category: "utilities" as const, description: "", amount: 750_000, recurrence: "once" as const, startsOn: "2026-10-02", endsOn: null };
    const id = await createCost(db, manager, null, input);
    await expect(createCost(db, manager, null, { ...input, storeId: TEBET })).rejects.toBeInstanceOf(CostAccessError);
    await expect(createCost(db, manager, null, { ...input, storeId: null })).rejects.toBeInstanceOf(CostAccessError);
    await expect(createCost(db, full, null, { ...input, storeId: otherStore })).rejects.toBeInstanceOf(CostAccessError);

    const listed = await listCosts(db, manager);
    expect(listed.map((c) => c.storeId)).toEqual([kemang, kemang]);
    expect((await listCosts(db, full)).some((c) => c.storeId === null)).toBe(true);
    expect((await listCosts(db, full, { from: "2026-11-01", to: "2026-11-30" })).map((c) => c.category).sort()).toEqual(["rent", "salaries", "utilities"]);

    // Moving it to another store, or changing a Tebet cost, is refused for a Kemang manager.
    await expect(updateCost(db, manager, null, id, { ...input, storeId: TEBET })).rejects.toBeInstanceOf(CostAccessError);
    const tebetRent = (await listCosts(db, full)).find((c) => c.storeId === TEBET && c.category === "rent")!;
    await expect(updateCost(db, manager, null, tebetRent.id, { ...input })).rejects.toBeInstanceOf(CostAccessError);
    expect(await deleteCost(db, manager, null, tebetRent.id)).toBe(false);
    expect(await deleteCost(db, { merchantId: otherMerchant, storeIds: null }, null, id)).toBe(false);

    await updateCost(db, manager, null, id, { ...input, amount: 800_000 });
    expect((await listCosts(db, manager)).find((c) => c.id === id)?.amount).toBe(800_000);
    expect(await deleteCost(db, manager, null, id)).toBe(true);
    expect(await deleteCost(db, manager, null, id)).toBe(false);
    expect((await listCosts(db, manager)).some((c) => c.id === id)).toBe(false);
  });

  it("refuses a cost on another merchant's store or with bad values in the database too", async () => {
    await expect(
      db.insertInto("operating_costs").values({ merchant_id: MERCHANT, store_id: otherStore, category: "rent", amount: 1, recurrence: "monthly", starts_on: DAY }).execute(),
    ).rejects.toThrow(/foreign key/);
    await expect(
      db.insertInto("operating_costs").values({ merchant_id: MERCHANT, store_id: TEBET, category: "rent", amount: 1, recurrence: "once", starts_on: DAY, ends_on: DAY }).execute(),
    ).rejects.toThrow(/check constraint/);
    await expect(
      db.insertInto("operating_costs").values({ merchant_id: MERCHANT, store_id: TEBET, category: "rent", amount: 0, recurrence: "once", starts_on: DAY }).execute(),
    ).rejects.toThrow(/check constraint/);
  });

  it("checks the cost form", () => {
    expect(parseCostInput({ store: "", category: "rent", recurrence: "monthly", amount: "Rp 6.000.000", startsOn: "2026-10-01" })).toMatchObject({
      ok: true,
      value: { storeId: null, amount: 6_000_000, endsOn: null },
    });
    expect(parseCostInput({ category: "rent", recurrence: "monthly", amount: "6000000,5", startsOn: "2026-10-01" }).ok).toBe(false);
    expect(parseCostInput({ category: "rent", recurrence: "monthly", amount: "0", startsOn: "2026-10-01" }).ok).toBe(false);
    expect(parseCostInput({ category: "pajak", recurrence: "monthly", amount: "1", startsOn: "2026-10-01" }).ok).toBe(false);
    expect(parseCostInput({ category: "rent", recurrence: "monthly", amount: "1", startsOn: "2026-02-30" }).ok).toBe(false);
    expect(parseCostInput({ category: "rent", recurrence: "monthly", amount: "1", startsOn: "2026-10-01", endsOn: "2026-09-30" }).ok).toBe(false);
    expect(parseCostInput({ store: "x", category: "rent", recurrence: "monthly", amount: "1", startsOn: "2026-10-01" }).ok).toBe(false);
    // A one-off cost drops an end date.
    expect(parseCostInput({ category: "other", recurrence: "once", amount: "1", startsOn: "2026-10-01", endsOn: "2026-12-01" })).toMatchObject({ ok: true, value: { endsOn: null } });
  });

  it("prices a cancelled order with a discount and a charge on top like any order: sales, discount, and its refund (review of #312)", async () => {
    // Kota: subtotal 110.000 with PB1 10.000 inside, a 10.000 discount and 5.000 service on top, paid
    // 105.000, then cancelled and refunded in full. Its sales are 100.000 − 10.000; the service is never sales.
    const kota = (await db.insertInto("stores").values({ merchant_id: MERCHANT, code: "KTA", name: "Nostro Cafe Kota" }).returning("id").executeTakeFirstOrThrow()).id;
    const c = await order({ store: kota, status: "cancelled", subtotal: 110_000, discount: 10_000, charge: 5_000 });
    await db
      .insertInto("order_charges")
      .values([
        { order_id: c.id, type: "tax", code: "pb1", rounding: "round", name: "PB1", sequence: 1, base: "after_discount", base_amount: 100_000, amount: 10_000, is_inclusive: true },
        { order_id: c.id, type: "service", code: "service", rounding: "round", name: "Service", sequence: 2, base: "after_discount", base_amount: 100_000, amount: 5_000, is_inclusive: false },
      ])
      .execute();
    await pay({ order: c.id }, c.grand, [c.grand]);
    const report = await profitAndLoss(db, full, { ...october, storeId: kota });
    expect(report.stores.find((s) => s.storeId === kota)).toMatchObject({ gross: 100_000, discounts: 10_000, refunds: 90_000, net: 0 });
  });

  it("reads an older cancelled order whose totals were already 0 from its refunds, so a past period keeps them (Hermes 6256763978)", async () => {
    // Before #312 a cancel repriced the order to 0. Paid 50.000 and refunded in full, it is read as a
    // sale of the money refunded and the same refund: in gross and refunds, net 0. No row is changed.
    const lama = (await db.insertInto("stores").values({ merchant_id: MERCHANT, code: "LMA", name: "Nostro Cafe Lama" }).returning("id").executeTakeFirstOrThrow()).id;
    const c = await order({ store: lama, status: "cancelled", subtotal: 0 });
    await pay({ order: c.id }, 50_000, [50_000]);
    const report = await profitAndLoss(db, full, { ...october, storeId: lama });
    expect(report.stores.find((s) => s.storeId === lama)).toMatchObject({ gross: 50_000, discounts: 0, refunds: 50_000, net: 0 });
  });
});

describe("the P&L period from the query string", () => {
  it("opens on this month so far, keeps given dates and a store, and never a channel", () => {
    expect(parsePnlFilter({}, "2026-10-17")).toEqual({ storeId: null, from: "2026-10-01", to: "2026-10-17", channel: null });
    const store = "4e0d0000-0000-4000-8000-000000000101";
    expect(parsePnlFilter(new URLSearchParams({ from: "2026-09-01", to: "2026-09-30", store, channel: "dine_in" }), "2026-10-17")).toEqual({
      storeId: store,
      from: "2026-09-01",
      to: "2026-09-30",
      channel: null,
    });
    // A hand-edited URL falls back instead of reaching a query.
    expect(parsePnlFilter({ from: "kemarin", store: "x" }, "2026-10-17")).toMatchObject({ storeId: null, from: "2026-10-11", to: "2026-10-17" });
  });
});
