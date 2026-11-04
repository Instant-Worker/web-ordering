// @vitest-environment happy-dom
/**
 * Kasus uji #659 — baris "Digratiskan: N pesanan · nilai menu Rp X" di Laporan dan Ringkasan hari ini.
 *
 * Diukur di origin/main, 3 Nov 2026: kata "Digratiskan" tidak ada sama sekali di Laporan
 * (`src/app/admin/(app)/m/[merchant]/sales/page.tsx`) maupun di Ringkasan hari ini
 * (`_home/TodayCard.tsx`, kartu "Penjualan hari ini"), dan tidak ada satu pun query yang menghitung pesanan Rp0: pesanan Rp0 keluar
 * dari `SOLD` maupun dari `AWAITING_PAYMENT` (`src/server/reports/sales.ts`), jadi sehari penuh pesanan
 * yang digratiskan tidak terlihat di mana pun (#564 butir 3). K1, K2 dan K4 merah di main hari ini;
 * K3 dan K5 hijau dan harus tetap hijau.
 *
 * Kontrak yang dikunci di sini, apa adanya dari keputusan PM ordering (#564, komentar 6474935555):
 * N = pesanan Rp0 (`grand_total = 0`) yang selesai, tidak dibatalkan, dan bukan pesanan uji; nilai menu =
 * harga menu sebelum voucher, hadiah, atau diskon — diukur sebagai jumlah `subtotal`, satu-satunya harga
 * menu di baris pesanan (tanpa biaya tambahan `grand_total = subtotal - discount_total`, jadi di pesanan
 * Rp0 harga menunya sama dengan diskonnya); baris tampil hanya kalau N > 0; "Rp X terjual" dan aturan
 * `nothingDue` tidak berubah; nilai menu yang digratiskan sudah masuk baris potongan "Diskon" di laba rugi,
 * tanpa baris baru.
 *
 * Yang diukur adalah teks yang dirender, bukan nama fungsi atau field di dalamnya: engineer bebas memilih
 * berkas, fungsi, dan bentuk datanya, dan tes ini tidak ikut mengunci pilihan itu. Kartu Ringkasan
 * dirender sendiri dengan angka yang server berikan (`todaySales`), karena halaman berandanya memuat
 * komponen async yang tidak bisa ditunggu oleh render sinkron — halaman itu bukan yang diuji di sini. Rincian per
 * penyebab (voucher/hadiah CRM vs diskon kasir) dan daftar pesanannya belum punya nama rute, jadi yang
 * dikunci hanya bahwa tidak ada tautan yang menuju rute yang belum ada (K6).
 *
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { sql, type Kysely } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { nothingDue } from "@/lib/ordering/nothing-due";
import { businessDateAt } from "@/server/counter/time";
import type { DB } from "@/server/db/types";
import { pnlRows, profitAndLoss } from "@/server/pnl/report";
import { addDays, parseOrderFilter } from "@/server/reports/filters";
import { listStudioOrders } from "@/server/reports/orders";
import { salesReport } from "@/server/reports/sales";
import { todaySales } from "@/server/reports/performance";
import { listReportStores, type ReportScope } from "@/server/reports/scope";
import { freshDatabase, testDatabaseUrl } from "./crm-fixtures";

const state = vi.hoisted(() => ({
  db: null as unknown,
  scope: null as unknown,
  stores: [] as unknown,
  access: null as unknown,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect: ${url}`);
  },
  notFound: () => {
    throw new Error("notFound");
  },
}));
vi.mock("@/server/db/client", () => ({ getDb: () => state.db }));
vi.mock("@/server/auth/session", () => ({ requireMerchant: async () => ({ access: state.access }) }));
vi.mock("@/server/stores/reach", () => ({ storeReach: async () => null }));
vi.mock("@/app/admin/(app)/m/[merchant]/_reports/access", () => ({
  requireReportAccess: async () => ({ db: state.db, scope: state.scope, stores: state.stores, access: state.access }),
}));

const { default: SalesReportPage } = await import("@/app/admin/(app)/m/[merchant]/sales/page");
const { TodayCard } = await import("@/app/admin/(app)/m/[merchant]/_home/TodayCard");

const SLUG = "nostro-gratis";

/** The page's text with runs of whitespace collapsed, so an element split does not read as a missing space. */
const textOf = (html: string) => (new DOMParser().parseFromString(html, "text/html").body.textContent ?? "").replace(/\s+/g, " ");

/**
 * The line as PM wrote it: "Digratiskan: 2 pesanan · nilai menu Rp55.000". `formatIdr` drops the space
 * after "Rp" (`src/lib/ordering/cart.ts`), and `\s*` in place of every space keeps the assertion honest
 * whether the implementation writes the line in one element or in several.
 */
const compedLine = (orders: number, value: string) => new RegExp(`Digratiskan:\\s*${orders}\\s*pesanan\\s*·\\s*nilai menu\\s*${value.replaceAll(".", "\\.")}`);

describe.skipIf(!testDatabaseUrl)("baris Digratiskan di Laporan dan Ringkasan hari ini (#659)", () => {
  let db: Kysely<DB>;
  let scope: ReportScope;
  let merchant: string;
  let store: string;
  let membership: string;
  let day: string;
  let quietDay: string;
  const orders: Record<string, string> = {};

  const first = async <T,>(query: ReturnType<typeof sql<T>>) => (await query.execute(db)).rows[0];

  /** An order as the till writes it: totals only, no items, with the discount row a comp leaves behind. */
  async function order(input: {
    key: string;
    date: string;
    status: string;
    paymentStatus: string;
    subtotal: number;
    discount?: number;
    isTest?: boolean;
    discountName?: string;
    reason?: string;
  }) {
    const discount = input.discount ?? 0;
    const row = await first(sql<{ id: string }>`
      INSERT INTO orders (merchant_id, store_id, channel, business_date, order_no, placed_at, status, payment_status,
                          subtotal, discount_total, grand_total, is_test, test_expires_at)
      VALUES (${merchant}, ${store}, 'dine_in', ${input.date}::date, ${`NO-${input.key}`}, ${`${input.date}T05:00:00Z`}::timestamptz,
              ${input.status}, ${input.paymentStatus}, ${input.subtotal}, ${discount}, ${input.subtotal - discount},
              ${input.isTest ?? false}, ${input.isTest ? sql`now() + interval '1 hour'` : null})
      RETURNING id`);
    orders[input.key] = row.id;
    if (discount) {
      await sql`
        INSERT INTO order_discounts (order_id, name, amount, applied_by, reason)
        VALUES (${row.id}, ${input.discountName ?? "Diskon kasir"}, ${discount}, ${membership}, ${input.reason ?? null})`.execute(db);
    }
    return row.id;
  }

  const filterOf = (date: string) => ({ storeId: null, channel: null, from: date, to: date });
  const renderSales = async (date: string) =>
    renderToStaticMarkup(await SalesReportPage({ params: Promise.resolve({ merchant: SLUG }), searchParams: Promise.resolve({ from: date, to: date }) }));
  // The card itself, with the figures the server hands it: the whole Studio home page renders async
  // children that a synchronous render cannot wait for, and that is not what this case is about.
  const renderHome = async () =>
    renderToStaticMarkup(createElement(TodayCard, { slug: SLUG, today: await todaySales(db, scope, state.stores as Parameters<typeof todaySales>[2], new Date()) }));

  beforeAll(async () => {
    db = await freshDatabase();
    merchant = (await first(sql<{ id: string }>`INSERT INTO merchants (name, slug) VALUES ('Nostro Gratis', ${SLUG}) RETURNING id`)).id;
    await sql`INSERT INTO merchant_settings (merchant_id) VALUES (${merchant})`.execute(db);
    store = (await first(sql<{ id: string }>`
      INSERT INTO stores (merchant_id, code, name, timezone) VALUES (${merchant}, 'TEBET', 'Nostro Tebet', 'Asia/Jakarta') RETURNING id`)).id;
    const user = (await first(sql<{ id: string }>`INSERT INTO users (email, full_name) VALUES ('andi@nostro.test', 'Andi Pemilik') RETURNING id`)).id;
    const role = (await first(sql<{ id: string }>`INSERT INTO roles (merchant_id, name) VALUES (${merchant}, 'Owner') RETURNING id`)).id;
    membership = (await first(sql<{ id: string }>`
      INSERT INTO memberships (user_id, merchant_id, role_id, status) VALUES (${user}, ${merchant}, ${role}, 'active') RETURNING id`)).id;

    day = businessDateAt(new Date(), "Asia/Jakarta", "04:00");
    quietDay = addDays(day, -1);

    // One paid day: a normal order, two comped to Rp0, and the noise a comped line must not count.
    await order({ key: "sold", date: day, status: "completed", paymentStatus: "paid", subtotal: 58000 });
    await order({ key: "comp-voucher", date: day, status: "completed", paymentStatus: "paid", subtotal: 28000, discount: 28000, discountName: "Voucher CRM", reason: "Voucher ulang tahun" });
    await order({ key: "comp-cashier", date: day, status: "completed", paymentStatus: "paid", subtotal: 27000, discount: 27000, reason: "Komplain tamu" });
    // Dibatalkan, belum selesai, dan pesanan uji: ketiganya bukan "digratiskan".
    await order({ key: "comp-cancelled", date: day, status: "cancelled", paymentStatus: "unpaid", subtotal: 25000, discount: 25000 });
    await order({ key: "comp-open", date: day, status: "placed", paymentStatus: "pay_at_counter", subtotal: 32000, discount: 32000 });
    await order({ key: "comp-test", date: day, status: "completed", paymentStatus: "paid", subtotal: 40000, discount: 40000, isTest: true });
    // Belum dibayar dan tidak Rp0: satu-satunya yang boleh dihitung "belum dibayar".
    await order({ key: "unpaid", date: day, status: "placed", paymentStatus: "pay_at_counter", subtotal: 45000 });
    // Sehari sebelumnya hanya ada penjualan biasa, tanpa satu pun pesanan digratiskan.
    await order({ key: "sold-today-1", date: quietDay, status: "completed", paymentStatus: "paid", subtotal: 60000 });

    scope = { merchantId: merchant, storeIds: null };
    state.db = db;
    state.scope = scope;
    state.stores = await listReportStores(db, scope);
    state.access = {
      merchantId: merchant,
      merchantName: "Nostro Gratis",
      merchantSlug: SLUG,
      merchantStatus: "active",
      membershipId: membership,
      roleName: "Owner",
      permissions: new Set(["report.read"]),
      viaPlatform: false,
    };
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it("K1 merah — Laporan hari ini menampilkan barisnya, N pesanan dengan nilai menunya", async () => {
    const html = await renderSales(day);
    // Dua pesanan Rp0 yang selesai dan bukan pesanan uji: Rp28.000 + Rp27.000.
    expect(textOf(html)).toMatch(compedLine(2, "Rp55.000"));
  });

  it("K2 merah — Ringkasan hari ini menampilkan baris yang sama", async () => {
    const html = await renderHome();
    expect(textOf(html)).toMatch(compedLine(2, "Rp55.000"));
  });

  it("K3 hijau — tidak ada pesanan digratiskan: barisnya tidak tampil, sisanya tetap laporan biasa", async () => {
    const html = await renderSales(quietDay);
    const text = textOf(html);
    expect(text).not.toContain("Digratiskan");
    // Lapornya benar-benar dirender: hari itu ada penjualan Rp60.000.
    expect(text).toContain("Rp60.000");
  });

  it("K4 merah — N hanya pesanan Rp0 yang selesai dan bukan pesanan uji (batal, belum selesai, dan uji tidak ikut)", async () => {
    const text = textOf(await renderSales(day));
    // Satu baris saja, dan angkanya 2: pesanan Rp0 yang dibatalkan, yang belum selesai (masih di bill/
    // belum dibayar di kasir), dan pesanan uji tidak boleh menambah hitungan.
    expect(text.match(/Digratiskan:\s*\d+\s*pesanan/g) ?? []).toEqual(["Digratiskan: 2 pesanan"]);
  });

  it("K5 hijau — tidak ada yang lain berubah: Rp X terjual dan angka Laporan tetap pesanan berbayar, laba rugi tetap satu baris Diskon", async () => {
    const sales = await salesReport(db, scope, filterOf(day));
    // Tiga pesanan berbayar hari itu: satu Rp58.000 dan dua digratiskan ke Rp0. Nilai uangnya tidak
    // bergeser (Rp58.000); yang belum dibayar hanya pesanan Rp45.000 — pesanan Rp0 tidak pernah dihitung
    // "belum dibayar" (`nothingDue`).
    expect({ orders: sales.summary.orders, net: sales.summary.net, unpaidOrders: sales.summary.unpaidOrders }).toEqual({ orders: 3, net: 58000, unpaidOrders: 1 });

    // "Rp X terjual" di daftar Pesanan tetap Rp58.000: pesanan Rp0 ikut terhitung pesanan, tanpa menambah rupiah.
    const list = await listStudioOrders(db, scope, parseOrderFilter({ from: day, to: day }, day));
    expect({ soldCount: list.soldCount, soldAmount: list.soldAmount, total: list.total }).toEqual({ soldCount: 3, soldAmount: 58000, total: 6 });

    // Laba rugi sudah memuat nilai menu yang digratiskan di baris "Diskon" yang ada (Rp55.000 dari dua
    // pesanan digratiskan, plus Rp32.000 dari pesanan Rp0 yang masih menunggu bayar di kasir), dan tidak
    // menambah baris baru untuk itu.
    const pnl = await profitAndLoss(db, scope, filterOf(day));
    expect(pnl.stores.map((column) => column.discounts)).toEqual([87000]);
    expect(pnlRows(pnl).map((row) => row.label)).not.toContain("Digratiskan");

    // Aturan nothingDue tidak berubah: pesanan Rp0 tidak pernah "belum dibayar".
    expect(nothingDue({ grandTotal: 0, paymentStatus: "pay_at_counter" })).toBe(true);
    expect(nothingDue({ grandTotal: 0, paymentStatus: "paid" })).toBe(true);
    expect(nothingDue({ grandTotal: 0, paymentStatus: "pending" })).toBe(false);
  });

  it("K6 — barisnya tidak menuju rute yang belum ada: Laporan teks biasa, Ringkasan hanya lewat tautan kartu ke Laporan", async () => {
    const hrefs = [await renderSales(day), await renderHome()].flatMap((html) =>
      Array.from(new DOMParser().parseFromString(html, "text/html").querySelectorAll("a[href]"), (a) => a.getAttribute("href") ?? ""),
    );
    // Setiap tautan ke Studio punya halaman atau route handler di app/: tidak ada link ke 404 (review #806).
    const base = path.join(process.cwd(), "src/app/admin/(app)/m/[merchant]");
    for (const href of hrefs.filter((h) => h.startsWith(`/admin/m/${SLUG}`))) {
      const rest = href.slice(`/admin/m/${SLUG}`.length).split("?")[0].replace(/^\//, "");
      if (rest.split("/").length > 2) continue; // halaman dinamis (mis. detail pesanan) dicek di berkasnya sendiri
      expect(existsSync(path.join(base, rest, "page.tsx")) || existsSync(path.join(base, rest, "route.ts")), href).toBe(true);
    }
    expect(hrefs.some((h) => h.includes("/comped"))).toBe(false);
    // Kartu Ringkasan memuat barisnya di dalam satu tautan ke Laporan, bukan tautan kedua di dalamnya (anchor bersarang).
    const home = new DOMParser().parseFromString(await renderHome(), "text/html");
    expect(home.querySelectorAll("a a").length).toBe(0);
  });
});
