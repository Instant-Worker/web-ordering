import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import type { OrderSnapshot } from "@/server/crm/contracts";
import { crmDb, type CrmDb } from "@/server/crm/db";
import { identifyCustomer } from "@/server/crm/customers";
import { listMemberReport, parseMemberFilters } from "@/server/crm/member-report";
import { applyOrderSnapshot } from "@/server/crm/orders";
import { countSegment } from "@/server/crm/segments";
import { ALWAYS_ON_SALE, freshDatabase, orderSnapshot, seedMerchant, testDatabaseUrl, type Menu } from "./crm-fixtures";

vi.mock("server-only", () => ({}));

/*
 * Satu bill meja dihitung satu kunjungan di Laporan pelanggan (#667, keputusan PM ordering 28 Okt 2026;
 * `crm_orders.bill_ref` dari #652/ADR-081). `refreshCustomerTotals` today counts every order, so the
 * "sebelum" numbers below are what origin/main shows. A case marked "sebelum" must fail until the fix.
 */

const T0 = new Date("2026-10-28T05:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const NOW = at(24 * 60);

describe.skipIf(!testDatabaseUrl)("satu bill meja = satu kunjungan di laporan pelanggan (#667)", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let phoneNo = 0;
  const nextPhone = () => `08127771${String(++phoneNo).padStart(4, "0")}`;

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
  });
  afterAll(async () => {
    await db?.destroy();
  });

  const apply = (snapshot: OrderSnapshot, when: Date) => applyOrderSnapshot(crm, snapshot, when, { rewardOnSale: ALWAYS_ON_SALE });
  /** One round of Rp20.000: one Es Teh Lemon. */
  const round = (menu: Menu, billId: string | null, phone: string, minute: number) => ({
    ...orderSnapshot(menu, { phone, lines: [{ dish: "Es Teh Lemon", qty: 1 }], at: at(minute) }),
    billId,
  });
  const customerOf = async (menu: Menu, phone: string) => (await identifyCustomer(crm, menu.merchantId, { phone }, T0))!.customerId;
  const totals = async (menu: Menu, phone: string) =>
    crm
      .selectFrom("crm_customers")
      .select(["order_count", "total_spent", "first_order_at", "last_order_at"])
      .where("id", "=", await customerOf(menu, phone))
      .executeTakeFirstOrThrow();

  it("bill tiga ronde = 1 kunjungan, bukan 3 (sebelum: 3)", async () => {
    const menu = await seedMerchant(db, "kunjungan-bill");
    const phone = nextPhone();
    const bill = randomUUID();
    for (const minute of [0, 5, 10]) await apply(round(menu, bill, phone, minute), at(40));
    const row = await totals(menu, phone);
    expect(row.order_count).toBe(1);
    // The spend and the dates still tell the whole truth: Rp60.000 on the bill, first to last round.
    expect(Number(row.total_spent)).toBe(60_000);
    expect(row.first_order_at).toEqual(at(0));
    expect(row.last_order_at).toEqual(at(10));
  });

  it("batas bawah: bill satu ronde tetap 1 kunjungan, tiap pesanan lepas tetap 1 (sebelum: 2)", async () => {
    const menu = await seedMerchant(db, "kunjungan-batas-bawah");
    const phone = nextPhone();
    await apply(round(menu, randomUUID(), phone, 0), at(40));
    await apply(round(menu, null, phone, 5), at(40));
    const row = await totals(menu, phone);
    // A bill must not fall to 0, and a loose order must not disappear: 1 + 1.
    expect(row.order_count).toBe(2);
    expect(Number(row.total_spent)).toBe(40_000);
  });

  it("batas atas: dua bill terpisah tetap 2 kunjungan walau tiap bill dua ronde (sebelum: 4)", async () => {
    const menu = await seedMerchant(db, "kunjungan-batas-atas");
    const phone = nextPhone();
    const first = randomUUID();
    const second = randomUUID();
    for (const minute of [0, 5]) await apply(round(menu, first, phone, minute), at(40));
    for (const minute of [10, 15]) await apply(round(menu, second, phone, minute), at(40));
    const row = await totals(menu, phone);
    expect(row.order_count).toBe(2);
    expect(Number(row.total_spent)).toBe(80_000);
  });

  it("ronde batal di bill yang sama tidak menambah kunjungan (sebelum: 2)", async () => {
    const menu = await seedMerchant(db, "kunjungan-bill-batal");
    const phone = nextPhone();
    const bill = randomUUID();
    await apply(round(menu, bill, phone, 0), at(40));
    await apply(round(menu, bill, phone, 5), at(40));
    await apply({ ...round(menu, bill, phone, 10), status: "cancelled" }, at(40));
    const row = await totals(menu, phone);
    expect(row.order_count).toBe(1);
    expect(Number(row.total_spent)).toBe(40_000);
  });

  it("Laporan pelanggan menampilkan kunjungan yang sama dengan total pelanggan (sebelum: 3)", async () => {
    const menu = await seedMerchant(db, "kunjungan-laporan");
    const phone = nextPhone();
    const bill = randomUUID();
    for (const minute of [0, 5, 10]) await apply(round(menu, bill, phone, minute), at(40));
    const page = await listMemberReport(crm, menu.merchantId, parseMemberFilters({}), { scope: null });
    const row = page.items.find((item) => item.phone === `+62${phone.slice(1)}`) ?? page.items[0];
    expect(page.items).toHaveLength(1);
    expect(row).toMatchObject({ visits: 1, totalSpent: 60_000 });
  });

  it("aturan segmen minOrders membaca kunjungan, bukan jumlah pesanan (sebelum: 2)", async () => {
    const menu = await seedMerchant(db, "kunjungan-segmen");
    const billPhone = nextPhone();
    const bill = randomUUID();
    for (const minute of [0, 5, 10]) await apply(round(menu, bill, billPhone, minute), at(40));
    const repeatPhone = nextPhone();
    await apply(round(menu, randomUUID(), repeatPhone, 0), at(40));
    await apply(round(menu, randomUUID(), repeatPhone, 5), at(40));
    // Both sides of the rule: the bill customer counts as 1 visit, so it is the only one a
    // "paling banyak 1 kunjungan" rule may pick (sebelum: 0, karena ia masih 3 pesanan).
    expect(await countSegment(crm, menu.merchantId, { maxOrders: 1 }, NOW)).toBe(1);
    // Only the customer with two separate bills reaches "minimal 2 kunjungan".
    expect(await countSegment(crm, menu.merchantId, { minOrders: 2 }, NOW)).toBe(1);
  });

  it("tidak ada yang lain berubah: mengulang snapshot bill yang sama tidak menambah kunjungan", async () => {
    const menu = await seedMerchant(db, "kunjungan-idempoten");
    const phone = nextPhone();
    const bill = randomUUID();
    const rounds = [0, 5, 10].map((minute) => round(menu, bill, phone, minute));
    for (const snapshot of rounds) await apply(snapshot, at(40));
    for (const snapshot of rounds) await apply(snapshot, at(41));
    const row = await totals(menu, phone);
    expect(row.order_count).toBe(1);
    expect(Number(row.total_spent)).toBe(60_000);
    expect(await crm.selectFrom("crm_orders").select((eb) => eb.fn.countAll<string>().as("n")).where("merchant_id", "=", menu.merchantId).executeTakeFirstOrThrow()).toEqual({ n: "3" });
  });
});
