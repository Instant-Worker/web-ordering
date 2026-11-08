import { readFileSync } from "node:fs";
import path from "node:path";
import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PB1_NOTICE, PB1_NOTICE_TITLE } from "@/lib/reports/labels";
import type { DB } from "@/server/db/types";
import { pb1CsvLines } from "@/server/reports/export";
import { parseReportFilter } from "@/server/reports/filters";
import { pb1Rate, pb1Report, type Pb1Report } from "@/server/reports/pb1";
import type { ReportScope } from "@/server/reports/scope";
import { freshDatabase, testDatabaseUrl } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

const FILTER = parseReportFilter({ from: "2026-10-01", to: "2026-10-31" }, "2026-10-31");

describe("PB1 rate text", () => {
  it("drops the zeros Postgres adds", () => {
    expect(pb1Rate("10.000")).toBe("10");
    expect(pb1Rate("7.500")).toBe("7.5");
    expect(pb1Rate("11")).toBe("11");
    expect(pb1Rate(null)).toBeNull();
  });
});

describe("PB1 CSV (#1100)", () => {
  const report: Pb1Report = {
    lines: [
      { storeId: "s1", storeName: "Nostro Tebet", code: "pb1", name: "PB1", base: "after_discount", rate: "10", isInclusive: false, orders: 12, baseAmount: 1_200_000, taxAmount: 120_000 },
      { storeId: "s1", storeName: "Nostro Tebet", code: "pb1", name: "=HYPERLINK(\"x\")", base: "subtotal", rate: "7.5", isInclusive: true, orders: 2, baseAmount: 100_000, taxAmount: 7_500 },
    ],
    soldOrders: 20,
    taxedOrders: 14,
    baseAmount: 1_300_000,
    taxAmount: 127_500,
    activeTaxRules: 1,
  };
  const csv = [...pb1CsvLines(report, FILTER, "Semua toko")].join("");

  it("opens with the unconfirmed-basis notice, so a forwarded file carries it", () => {
    expect(csv.startsWith(`"${PB1_NOTICE_TITLE}. ${PB1_NOTICE}"`)).toBe(true);
    expect(csv).toContain("bukan angka resmi dan bukan nasihat pajak");
    expect(csv).toContain("Periode 2026-10-01 s/d 2026-10-31. Toko: Semua toko. Cara pesan: Semua.");
  });

  it("writes one row per line and a total, amounts as plain integer rupiah", () => {
    const rows = csv.split("\r\n");
    expect(rows).toContain("Toko,Aturan pajak,Kode,Tarif (%),Dasar hitung,Cara hitung,Pesanan (per aturan),Dasar pajak (Rp),Pajak (Rp)");
    expect(rows).toContain("Nostro Tebet,PB1,pb1,10,Setelah diskon,Ditambahkan ke total,12,1200000,120000");
    expect(rows).toContain("Jumlah,,,,,,14,1300000,127500");
  });

  it("keeps a typed rule name from running as a formula", () => {
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
  });

  it("refuses a fractional rupiah amount", () => {
    expect(() => [...pb1CsvLines({ ...report, lines: [{ ...report.lines[0], taxAmount: 10.5 }] }, FILTER, "x")]).toThrow("integer rupiah");
  });
});

describe("PB1 page and export", () => {
  const root = path.join(process.cwd(), "src/app/admin/(app)/m/[merchant]/pb1");
  it.each(["page.tsx", "export/route.ts"])("%s checks report access itself", (file) => {
    expect(readFileSync(path.join(root, file), "utf8")).toContain("requireReportAccess(slug)");
  });

  it("shows the unconfirmed-basis notice above the figures", () => {
    const page = readFileSync(path.join(root, "page.tsx"), "utf8");
    expect(page.indexOf("PB1_NOTICE_TITLE")).toBeGreaterThan(-1);
    expect(page.indexOf("<ReportFilters")).toBeGreaterThan(page.indexOf("{PB1_NOTICE}"));
  });
});

describe.skipIf(!testDatabaseUrl)("PB1 report against PostgreSQL", () => {
  let db: Kysely<DB>;
  const a = { merchant: "", tebet: "", bintaro: "" };
  const b = { merchant: "", kemang: "" };
  const all = (): ReportScope => ({ merchantId: a.merchant, storeIds: null });

  async function order(input: { merchant: string; store: string; no: string; date: string; status?: string; paymentStatus?: string; test?: boolean; tax?: { rate: string | null; base: string; baseAmount: number; amount: number; inclusive?: boolean; name?: string } }) {
    const status = input.status ?? "completed";
    const id = (
      await sql<{ id: string }>`
        INSERT INTO orders (merchant_id, store_id, channel, business_date, order_no, placed_at, status, payment_status,
                            subtotal, discount_total, charge_total, rounding_amount, grand_total, guest_count, is_test, test_expires_at)
        VALUES (${input.merchant}, ${input.store}, 'dine_in', ${input.date}::date, ${input.no}, ${`${input.date}T05:00:00Z`}::timestamptz,
                ${status}, ${input.paymentStatus ?? "paid"}, 100000, 0, ${input.tax?.amount ?? 0}, 0, ${100000 + (input.tax?.amount ?? 0)}, 2, ${input.test ?? false}, ${input.test ? "2026-11-09T00:00:00Z" : null}::timestamptz)
        RETURNING id`.execute(db)
    ).rows[0].id;
    if (input.tax) {
      await sql`INSERT INTO order_charges (order_id, type, name, sequence, base, rate, base_amount, amount, code, rounding, is_inclusive)
                VALUES (${id}, 'tax', ${input.tax.name ?? "PB1"}, 1, ${input.tax.base}, ${input.tax.rate}, ${input.tax.baseAmount}, ${input.tax.amount}, 'pb1', 'round', ${input.tax.inclusive ?? false})`.execute(db);
      // A service charge is not PB1 and must never be added to it.
      await sql`INSERT INTO order_charges (order_id, type, name, sequence, base, rate, base_amount, amount, code, rounding)
                VALUES (${id}, 'service', 'Servis', 2, 'subtotal', 5, 100000, 5000, 'servis', 'round')`.execute(db);
    }
    return id;
  }

  beforeAll(async () => {
    db = await freshDatabase();
    const merchant = async (slug: string) => {
      const id = (await sql<{ id: string }>`INSERT INTO merchants (name, slug) VALUES (${slug}, ${slug}) RETURNING id`.execute(db)).rows[0].id;
      await sql`INSERT INTO merchant_settings (merchant_id) VALUES (${id})`.execute(db);
      return id;
    };
    const store = async (merchantId: string, code: string, name: string) =>
      (await sql<{ id: string }>`INSERT INTO stores (merchant_id, code, name, timezone) VALUES (${merchantId}, ${code}, ${name}, 'Asia/Jakarta') RETURNING id`.execute(db)).rows[0].id;
    a.merchant = await merchant("nostro-pb1");
    a.tebet = await store(a.merchant, "TEBET", "Nostro Tebet");
    a.bintaro = await store(a.merchant, "BINTARO", "Nostro Bintaro");
    b.merchant = await merchant("kopi-lain-pb1");
    b.kemang = await store(b.merchant, "KEMANG", "Kopi Lain Kemang");

    const tax = (base: string, baseAmount: number, amount: number, extra: { rate?: string | null; inclusive?: boolean } = {}) => ({ rate: extra.rate === undefined ? "10" : extra.rate, base, baseAmount, amount, inclusive: extra.inclusive });
    // Tebet: two orders at 10% after discount, one at 11% (rate changed), all paid.
    await order({ merchant: a.merchant, store: a.tebet, no: "T-1", date: "2026-10-05", tax: tax("after_discount", 90_000, 9_000) });
    await order({ merchant: a.merchant, store: a.tebet, no: "T-2", date: "2026-10-06", tax: tax("after_discount", 50_000, 5_000) });
    await order({ merchant: a.merchant, store: a.tebet, no: "T-3", date: "2026-10-20", tax: tax("after_discount", 100_000, 11_000, { rate: "11" }) });
    // Bintaro: one order whose rule used the subtotal; one paid order with no tax line at all.
    await order({ merchant: a.merchant, store: a.bintaro, no: "B-1", date: "2026-10-07", tax: tax("subtotal", 100_000, 10_000) });
    await order({ merchant: a.merchant, store: a.bintaro, no: "B-2", date: "2026-10-08" });
    // Never counted: cancelled, refunded, unpaid, expired, a test order, outside the dates.
    await order({ merchant: a.merchant, store: a.tebet, no: "T-X1", date: "2026-10-09", status: "cancelled", paymentStatus: "unpaid", tax: tax("after_discount", 100_000, 10_000) });
    await order({ merchant: a.merchant, store: a.tebet, no: "T-X2", date: "2026-10-09", status: "refunded", paymentStatus: "refunded", tax: tax("after_discount", 100_000, 10_000) });
    await order({ merchant: a.merchant, store: a.tebet, no: "T-X3", date: "2026-10-09", status: "placed", paymentStatus: "pay_at_counter", tax: tax("after_discount", 100_000, 10_000) });
    await order({ merchant: a.merchant, store: a.tebet, no: "T-X4", date: "2026-10-10", test: true, tax: tax("after_discount", 100_000, 10_000) });
    await order({ merchant: a.merchant, store: a.tebet, no: "T-X5", date: "2026-11-02", tax: tax("after_discount", 100_000, 10_000) });
    // Another merchant with the same shape.
    await order({ merchant: b.merchant, store: b.kemang, no: "K-1", date: "2026-10-05", tax: tax("after_discount", 400_000, 40_000) });

    await sql`INSERT INTO charge_rules (merchant_id, type, code, name, sequence, base, rate, rounding) VALUES (${a.merchant}, 'tax', 'pb1', 'PB1', 1, 'after_discount', 10, 'round')`.execute(db);
    await sql`INSERT INTO charge_rules (merchant_id, store_id, type, code, name, sequence, base, rate, rounding, is_active)
              VALUES (${a.merchant}, ${a.bintaro}, 'tax', 'pb1', 'PB1', 1, 'subtotal', 10, 'round', false)`.execute(db);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("adds the stored tax of paid orders per store, rule and rate, and nothing else", async () => {
    const report = await pb1Report(db, all(), FILTER);
    expect(report.lines.map((l) => [l.storeName, l.rate, l.base, l.orders, l.baseAmount, l.taxAmount])).toEqual([
      ["Nostro Bintaro", "10", "subtotal", 1, 100_000, 10_000],
      ["Nostro Tebet", "10", "after_discount", 2, 140_000, 14_000],
      ["Nostro Tebet", "11", "after_discount", 1, 100_000, 11_000],
    ]);
    expect(report.taxAmount).toBe(35_000);
    expect(report.baseAmount).toBe(340_000);
    expect(report.taxedOrders).toBe(4);
    // Paid orders in the period, with or without tax: T-1 to T-3, B-1 and B-2.
    expect(report.soldOrders).toBe(5);
    expect(Number.isInteger(report.taxAmount)).toBe(true);
  });

  it("never reads another merchant's orders or rules", async () => {
    const other = await pb1Report(db, { merchantId: b.merchant, storeIds: null }, FILTER);
    expect(other.lines.map((l) => [l.storeName, l.taxAmount])).toEqual([["Kopi Lain Kemang", 40_000]]);
    expect(other.activeTaxRules).toBe(0);
  });

  it("narrows to the stores the viewer manages, and to one store when chosen", async () => {
    const bintaroOnly: ReportScope = { merchantId: a.merchant, storeIds: [a.bintaro] };
    expect((await pb1Report(db, bintaroOnly, FILTER)).taxAmount).toBe(10_000);
    // Asking for a store outside the viewer's reach returns nothing, not that store's figures.
    expect((await pb1Report(db, bintaroOnly, { ...FILTER, storeId: a.tebet })).lines).toEqual([]);
    expect((await pb1Report(db, { merchantId: a.merchant, storeIds: [] }, FILTER)).lines).toEqual([]);
    expect((await pb1Report(db, all(), { ...FILTER, storeId: a.tebet })).taxAmount).toBe(25_000);
  });

  it("follows the date range and tells whether PB1 is set up", async () => {
    const narrow = await pb1Report(db, all(), { ...FILTER, from: "2026-10-06", to: "2026-10-06" });
    expect(narrow.taxAmount).toBe(5_000);
    const empty = await pb1Report(db, all(), { ...FILTER, from: "2026-09-01", to: "2026-09-30" });
    expect(empty.lines).toEqual([]);
    expect(empty.soldOrders).toBe(0);
    // The merchant rule is active everywhere; Bintaro's own row is switched off but the merchant rule still applies.
    expect((await pb1Report(db, all(), FILTER)).activeTaxRules).toBe(1);
    expect((await pb1Report(db, { merchantId: a.merchant, storeIds: [] }, FILTER)).activeTaxRules).toBe(0);
  });
});
