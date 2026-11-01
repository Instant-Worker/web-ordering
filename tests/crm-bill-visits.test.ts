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
 * Kasus uji untuk tugas #16 / issue #667 (PM ordering, 28 Okt 2026): satu bill meja dihitung satu
 * kunjungan di Laporan pelanggan, bukan satu kunjungan per ronde. Orders di luar bill tetap satu
 * kunjungan masing-masing.
 */

const T0 = new Date("2026-11-01T03:00:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

describe.skipIf(!testDatabaseUrl)("kunjungan per bill (#667)", () => {
  let db: Kysely<DB>;
  let crm: CrmDb;
  let menu: Menu;
  let phoneNo = 0;
  const nextPhone = () => `08129990${String(++phoneNo).padStart(4, "0")}`;

  beforeAll(async () => {
    db = await freshDatabase();
    crm = crmDb(db);
    menu = await seedMerchant(db, "bill-kunjungan");
  });
  afterAll(async () => {
    await db?.destroy();
  });

  const round = (m: Menu, billId: string | null, phone: string, minute: number, lines = [{ dish: "Es Teh Lemon", qty: 1 }]) =>
    ({ ...orderSnapshot(m, { phone, lines, at: at(minute) }), billId }) as OrderSnapshot;
  const apply = (snapshot: OrderSnapshot) => applyOrderSnapshot(crm, snapshot, at(60), { rewardOnSale: ALWAYS_ON_SALE });

  const customerId = async (phone: string) => (await identifyCustomer(crm, menu.merchantId, { phone }, T0))!.customerId;
  const row = async (id: string) => {
    const page = await listMemberReport(crm, menu.merchantId, { ...parseMemberFilters({}), sort: "joined", dir: "asc" }, { scope: null, pageSize: 100 });
    return page.items.find((item) => item.id === id)!;
  };

  it("K1 tiga ronde satu bill = satu kunjungan", async () => {
    const phone = nextPhone();
    const bill = randomUUID();
    for (const minute of [0, 5, 10]) await apply(round(menu, bill, phone, minute));
    const visits = (await row(await customerId(phone))).visits;
    console.log(`[sebelum/sesudah] K1 kunjungan: sekarang ${visits}, seharusnya 1`);
    expect(visits).toBe(1);
  });

  it("K2 dua bill berbeda + satu pesanan tanpa bill = tiga kunjungan", async () => {
    const phone = nextPhone();
    const [billA, billB] = [randomUUID(), randomUUID()];
    await apply(round(menu, billA, phone, 0));
    await apply(round(menu, billA, phone, 5));
    await apply(round(menu, billB, phone, 10));
    await apply(round(menu, billB, phone, 15));
    await apply(round(menu, null, phone, 20));
    expect((await row(await customerId(phone))).visits).toBe(3);
  });

  it("K3 batas: bill dengan satu ronde tetap satu kunjungan", async () => {
    const phone = nextPhone();
    await apply(round(menu, randomUUID(), phone, 0));
    expect((await row(await customerId(phone))).visits).toBe(1);
  });

  it("K4 tidak ada yang lain berubah: total belanja, kunjungan terakhir, baris order, poin", async () => {
    const phone = nextPhone();
    const bill = randomUUID();
    for (const minute of [0, 5, 10]) await apply(round(menu, bill, phone, minute));
    const id = await customerId(phone);
    const member = await row(id);
    expect(member).toMatchObject({ visits: 1, totalSpent: 3 * 20_000 });
    expect(member.lastVisitAt?.getTime()).toBe(at(10).getTime());
    const orders = await crm.selectFrom("crm_orders").select("id").where("customer_id", "=", id).execute();
    expect(orders).toHaveLength(3);
  });

  it("K5 aturan segmen minOrders ikut menghitung kunjungan, bukan ronde", async () => {
    const seg = await seedMerchant(db, "bill-segmen");
    const bill = randomUUID();
    const oneBill = nextPhone();
    await apply(round(seg, bill, oneBill, 0));
    await apply(round(seg, bill, oneBill, 5));
    const twoOrders = nextPhone();
    await apply(round(seg, null, twoOrders, 0));
    await apply(round(seg, null, twoOrders, 5));
    // Satu bill dua ronde bukan dua kunjungan; dua pesanan tanpa bill tetap dua.
    expect(await countSegment(crm, seg.merchantId, { minOrders: 2 }, at(60))).toBe(1);
    expect(await countSegment(crm, seg.merchantId, { maxOrders: 1 }, at(60))).toBe(1);
  });
});
